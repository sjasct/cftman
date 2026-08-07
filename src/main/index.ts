import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell, Tray } from 'electron'
import { join } from 'node:path'
import { z } from 'zod'
import {
  configureSchema,
  createTunnelSchema,
  updateTunnelConfigSchema,
  type BootstrapData,
  type CloudflaredInstall,
  type PublicSettings,
  type SetupProgress,
  type TunnelSummary
} from '../shared/contracts'
import { CloudflareClient, type RemoteTunnel } from './cloudflare-client'
import { inspectCloudflared, locateCloudflared } from './cloudflared-locator'
import { ProfileStore } from './profile-store'
import { TunnelProcessManager, type ProcessSnapshot } from './tunnel-process-manager'
import { NetworkLogger } from './network-logger'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let shutdownComplete = false

function currentWindow(): BrowserWindow | null {
  if (!mainWindow || mainWindow.isDestroyed()) return null
  return mainWindow
}

function sendToRenderer(channel: string, payload: unknown): void {
  const window = currentWindow()
  if (!window || window.webContents.isDestroyed()) return
  window.webContents.send(channel, payload)
}

function showMainWindow(): void {
  const window = currentWindow()
  if (window) {
    window.show()
    window.focus()
    return
  }
  if (app.isReady() && !isQuitting) createWindow()
}

class AppController {
  readonly store = new ProfileStore()
  readonly processes = new TunnelProcessManager()
  readonly networkLogger = new NetworkLogger()
  private remoteTunnels: RemoteTunnel[] = []
  private connectorCounts = new Map<string, number>()
  private zones: BootstrapData['zones'] = []

  async initialize(): Promise<void> {
    await this.store.load()
    this.processes.on('state', (snapshot: ProcessSnapshot) => {
      const summary = this.summaryFor(snapshot.tunnelId)
      if (summary) sendToRenderer('tunnel:changed', summary)
      rebuildTray(this)
    })
    this.processes.on('log', (entry) => sendToRenderer('tunnel:log', entry))
    if (this.store.publicSettings.configured) {
      app.setLoginItemSettings({ openAtLogin: this.store.launchAtLogin })
    }
  }

  client(): CloudflareClient {
    if (!this.store.publicSettings.configured) throw new Error('Complete setup before connecting to Cloudflare.')
    return new CloudflareClient(this.store.accountId, this.store.apiToken, fetch, (event) => this.networkLogger.log(event))
  }

  async bootstrap(refreshRemote = true): Promise<BootstrapData> {
    const install = await locateCloudflared(this.store.cloudflaredPath)
    let apiError: string | undefined
    if (this.store.publicSettings.configured && refreshRemote) {
      try {
        await this.refreshRemote()
      } catch (error) {
        apiError = (error as Error).message
      }
    }
    return {
      settings: this.store.publicSettings,
      install,
      tunnels: this.summaries(),
      zones: this.zones,
      apiError
    }
  }

  async configure(input: z.infer<typeof configureSchema>): Promise<BootstrapData> {
    const parsed = configureSchema.parse(input)
    this.setupProgress('runtime', 'Checking the cloudflared executable…')
    const install = await inspectCloudflared(parsed.cloudflaredPath)
    if (!install.found) throw new Error(install.message ?? 'cloudflared could not be started.')
    const client = new CloudflareClient(
      parsed.accountId,
      parsed.apiToken,
      fetch,
      (event) => this.networkLogger.log(event)
    )
    this.setupProgress('token', 'Verifying the API token with Cloudflare…')
    await client.verifyToken()
    this.setupProgress('tunnels', 'Checking tunnel and DNS-zone access…')
    const [tunnels, zones] = await Promise.all([client.listTunnels(), client.listZones()])
    this.setupProgress('storage', 'Encrypting credentials on this machine…')
    await this.store.configure(parsed)
    this.remoteTunnels = tunnels
    this.zones = zones
    app.setLoginItemSettings({ openAtLogin: parsed.launchAtLogin })
    rebuildTray(this)
    void this.refreshConnectorCounts(client, tunnels)
    this.setupProgress('complete', 'Connected. Opening the dashboard…')
    return {
      settings: this.store.publicSettings,
      install,
      tunnels: this.summaries(),
      zones: this.zones
    }
  }

  private setupProgress(stage: SetupProgress['stage'], message: string): void {
    sendToRenderer('setup:progress', { stage, message, timestamp: new Date().toISOString() } satisfies SetupProgress)
  }

  async refreshRemote(): Promise<void> {
    const client = this.client()
    const [tunnels, zones] = await Promise.all([client.listTunnels(), client.listZones()])
    this.remoteTunnels = tunnels
    this.zones = zones
    rebuildTray(this)
    void this.refreshConnectorCounts(client, tunnels)
  }

  private async refreshConnectorCounts(client: CloudflareClient, tunnels: RemoteTunnel[]): Promise<void> {
    const queue = [...tunnels]
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length) {
        const tunnel = queue.shift()
        if (!tunnel) return
        try {
          this.connectorCounts.set(tunnel.id, (await client.getConnections(tunnel.id)).connectorCount)
        } catch {
          this.connectorCounts.set(tunnel.id, 0)
        }
        const summary = this.summaryFor(tunnel.id)
        if (summary) sendToRenderer('tunnel:changed', summary)
        rebuildTray(this)
      }
    })
    await Promise.all(workers)
  }

  summaries(): TunnelSummary[] {
    const attachedIds = new Set(this.store.profiles.map((profile) => profile.tunnelId))
    const summaries = this.remoteTunnels.map((tunnel) => this.toSummary(tunnel))
    for (const profile of this.store.profiles) {
      if (!summaries.some((summary) => summary.id === profile.tunnelId)) {
        const snapshot = this.processes.snapshot(profile.tunnelId)
        summaries.push({
          id: profile.tunnelId,
          name: `Unavailable tunnel ${profile.tunnelId.slice(0, 8)}`,
          configSource: 'cloudflare',
          remoteState: 'unknown',
          localState: snapshot.state,
          attached: attachedIds.has(profile.tunnelId),
          autoStart: profile.autoStart,
          connectorCount: 0,
          lastError: snapshot.lastError
        })
      }
    }
    return summaries.sort((left, right) => Number(right.attached) - Number(left.attached) || left.name.localeCompare(right.name))
  }

  summaryFor(tunnelId: string): TunnelSummary | undefined {
    return this.summaries().find((summary) => summary.id === tunnelId)
  }

  async attach(tunnelId: string): Promise<void> {
    const tunnel = this.remoteTunnels.find((item) => item.id === tunnelId)
    if (!tunnel) throw new Error('Refresh the tunnel list and try again.')
    if (tunnel.config_src !== 'cloudflare') throw new Error('Locally managed tunnels are read-only in this version.')
    const token = await this.client().getTunnelToken(tunnelId)
    await this.store.attach(tunnelId, token)
    rebuildTray(this)
  }

  async detach(tunnelId: string): Promise<void> {
    await this.processes.stop(tunnelId)
    await this.store.detach(tunnelId)
    rebuildTray(this)
  }

  async start(tunnelId: string): Promise<void> {
    if (!this.store.profiles.some((profile) => profile.tunnelId === tunnelId)) throw new Error('Attach this tunnel first.')
    const install = await inspectCloudflared(this.store.cloudflaredPath)
    if (!install.found || !install.path) throw new Error(install.message ?? 'cloudflared is unavailable.')
    let token = this.store.getTunnelToken(tunnelId)
    if (!token) {
      token = await this.client().getTunnelToken(tunnelId)
      await this.store.attach(tunnelId, token)
    }
    await this.processes.start(tunnelId, install.path, token)
  }

  async stop(tunnelId: string): Promise<void> {
    await this.processes.stop(tunnelId)
  }

  async startAutomaticTunnels(): Promise<void> {
    for (const profile of this.store.profiles.filter((item) => item.autoStart)) {
      await this.start(profile.tunnelId).catch(() => undefined)
    }
  }

  async setAutoStart(tunnelId: string, enabled: boolean): Promise<void> {
    await this.store.setAutoStart(tunnelId, enabled)
    const summary = this.summaryFor(tunnelId)
    if (summary) sendToRenderer('tunnel:changed', summary)
    rebuildTray(this)
  }

  async createTunnel(input: z.infer<typeof createTunnelSchema>): Promise<TunnelSummary> {
    const parsed = createTunnelSchema.parse(input)
    const tunnel = await this.client().createTunnel({ name: parsed.name, rules: parsed.rules, zones: this.zones })
    this.remoteTunnels.push(tunnel)
    const token = await this.client().getTunnelToken(tunnel.id)
    await this.store.attach(tunnel.id, token)
    if (parsed.autoStart) await this.store.setAutoStart(tunnel.id, true)
    if (parsed.startAfterCreate) await this.start(tunnel.id)
    return this.summaryFor(tunnel.id) as TunnelSummary
  }

  async updateSettings(input: { cloudflaredPath?: string; launchAtLogin?: boolean }): Promise<PublicSettings> {
    if (input.cloudflaredPath !== undefined) {
      const install = await inspectCloudflared(input.cloudflaredPath)
      if (!install.found) throw new Error(install.message ?? 'Invalid cloudflared executable.')
    }
    await this.store.setSettings(input)
    if (input.launchAtLogin !== undefined) app.setLoginItemSettings({ openAtLogin: input.launchAtLogin })
    return this.store.publicSettings
  }

  async clearCredentials(): Promise<void> {
    await this.processes.stopAll()
    await this.store.clear()
    this.remoteTunnels = []
    this.zones = []
    this.connectorCounts.clear()
    app.setLoginItemSettings({ openAtLogin: false })
  }

  private toSummary(tunnel: RemoteTunnel): TunnelSummary {
    const profile = this.store.profiles.find((item) => item.tunnelId === tunnel.id)
    const snapshot = this.processes.snapshot(tunnel.id)
    return {
      id: tunnel.id,
      name: tunnel.name,
      configSource: tunnel.config_src,
      remoteState: tunnel.status ?? 'unknown',
      localState: snapshot.state,
      attached: Boolean(profile),
      autoStart: profile?.autoStart ?? false,
      connectorCount: this.connectorCounts.get(tunnel.id) ?? 0,
      createdAt: tunnel.created_at,
      lastError: snapshot.lastError
    }
  }
}

const controller = new AppController()

function registerIpc(): void {
  ipcMain.handle('app:bootstrap', () => controller.bootstrap())
  ipcMain.handle('cloudflared:locate', () => locateCloudflared(controller.store.cloudflaredPath))
  ipcMain.handle('cloudflared:choose', async (): Promise<CloudflaredInstall | null> => {
    const window = currentWindow()
    const result = window
      ? await dialog.showOpenDialog(window, { properties: ['openFile'] })
      : await dialog.showOpenDialog({ properties: ['openFile'] })
    if (result.canceled || !result.filePaths[0]) return null
    return inspectCloudflared(result.filePaths[0])
  })
  ipcMain.handle('app:configure', (_event, input) => controller.configure(input))
  ipcMain.handle('app:refresh', () => controller.bootstrap(true))
  ipcMain.handle('tunnel:create', (_event, input) => controller.createTunnel(input))
  ipcMain.handle('tunnel:attach', (_event, id) => controller.attach(z.string().uuid().parse(id)))
  ipcMain.handle('tunnel:detach', (_event, id) => controller.detach(z.string().uuid().parse(id)))
  ipcMain.handle('tunnel:start', (_event, id) => controller.start(z.string().uuid().parse(id)))
  ipcMain.handle('tunnel:stop', (_event, id) => controller.stop(z.string().uuid().parse(id)))
  ipcMain.handle('tunnel:auto-start', (_event, id, enabled) =>
    controller.setAutoStart(z.string().uuid().parse(id), z.boolean().parse(enabled))
  )
  ipcMain.handle('tunnel:configuration', (_event, id) => controller.client().getConfiguration(z.string().uuid().parse(id)))
  ipcMain.handle('tunnel:update-configuration', async (_event, input) => {
    const parsed = updateTunnelConfigSchema.parse(input)
    return controller.client().updateConfigurationWithDns(
      parsed.tunnelId,
      parsed.rules,
      (await controller.bootstrap(false)).zones,
      parsed.previousVersion
    )
  })
  ipcMain.handle('tunnel:logs', (_event, id) => controller.processes.getLogs(z.string().uuid().parse(id)))
  ipcMain.handle('diagnostics:network-log', () => controller.networkLogger.read())
  ipcMain.handle('settings:update', (_event, input) =>
    controller.updateSettings(
      z.object({ cloudflaredPath: z.string().optional(), launchAtLogin: z.boolean().optional() }).parse(input)
    )
  )
  ipcMain.handle('settings:clear', () => controller.clearCredentials())
  ipcMain.handle('external:open', (_event, url) => {
    const parsed = z.string().url().parse(url)
    if (!parsed.startsWith('https://')) throw new Error('Only secure external links are allowed.')
    return shell.openExternal(parsed)
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 620,
    title: 'Cloudflare Tunnel Manager',
    show: false,
    backgroundColor: '#f5f2ec',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  const window = mainWindow
  window.once('ready-to-show', () => {
    if (!window.isDestroyed()) window.show()
  })
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      if (!window.isDestroyed()) window.hide()
    }
  })
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
  })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env.ELECTRON_RENDERER_URL) void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
}

function trayImage(): Electron.NativeImage {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path fill="#F48120" d="M9.2 23.7h16.1a5 5 0 0 0 .7-9.9 8.1 8.1 0 0 0-15.4-2.1A6.1 6.1 0 0 0 9.2 23.7Z"/><path fill="#fff" d="M7 23.7h12.4a3.8 3.8 0 0 0 .5-7.5 6.2 6.2 0 0 0-11.7-1.6A4.7 4.7 0 0 0 7 23.7Z" opacity=".9"/></svg>`
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`).resize({ width: 18, height: 18 })
}

function rebuildTray(appController: AppController): void {
  if (!tray || tray.isDestroyed()) return
  const attached = appController.summaries().filter((tunnel) => tunnel.attached)
  const items: Electron.MenuItemConstructorOptions[] = attached.length
    ? attached.flatMap((tunnel) => [
        {
          label: `${tunnel.localState === 'running' ? '●' : '○'} ${tunnel.name}`,
          submenu: [
            tunnel.localState === 'running'
              ? { label: 'Stop', click: () => void appController.stop(tunnel.id) }
              : { label: 'Start', click: () => void appController.start(tunnel.id) },
            { label: 'Open dashboard', click: showMainWindow }
          ]
        }
      ])
    : [{ label: 'No attached tunnels', enabled: false }]
  tray.setContextMenu(
    Menu.buildFromTemplate([
      ...items,
      { type: 'separator' },
      { label: 'Open Cloudflare Tunnel Manager', click: showMainWindow },
      { label: 'Stop all', enabled: attached.some((item) => item.localState === 'running'), click: () => void appController.processes.stopAll() },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => app.quit()
      }
    ])
  )
}

app.whenReady().then(async () => {
  await controller.initialize()
  registerIpc()
  createWindow()
  tray = new Tray(trayImage())
  tray.setToolTip('Cloudflare Tunnel Manager')
  tray.on('click', () => {
    const window = currentWindow()
    if (!window) showMainWindow()
    else if (window.isVisible()) window.hide()
    else showMainWindow()
  })
  rebuildTray(controller)
  await controller.startAutomaticTunnels()
})

app.on('activate', showMainWindow)
app.on('before-quit', (event) => {
  isQuitting = true
  if (shutdownComplete) return
  event.preventDefault()
  void controller.processes.stopAll(true).finally(() => {
    shutdownComplete = true
    app.quit()
  })
})
app.on('window-all-closed', () => {
  // Keep the tray application alive when its window is closed.
})

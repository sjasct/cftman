import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, safeStorage } from 'electron'

export interface StoredProfile {
  tunnelId: string
  autoStart: boolean
  attachedAt: string
  encryptedTunnelToken?: string
}

interface StoredState {
  accountId: string
  cloudflaredPath: string
  encryptedApiToken: string
  launchAtLogin: boolean
  profiles: StoredProfile[]
}

const emptyState = (): StoredState => ({
  accountId: '',
  cloudflaredPath: '',
  encryptedApiToken: '',
  launchAtLogin: false,
  profiles: []
})

export class ProfileStore {
  private state: StoredState = emptyState()
  private readonly path: string

  constructor(path = join(app.getPath('userData'), 'state.json')) {
    this.path = path
  }

  async load(): Promise<void> {
    try {
      this.state = { ...emptyState(), ...JSON.parse(await fs.readFile(this.path, 'utf8')) }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  get publicSettings() {
    return {
      configured: Boolean(this.state.accountId && this.state.encryptedApiToken && this.state.cloudflaredPath),
      accountId: this.state.accountId,
      cloudflaredPath: this.state.cloudflaredPath,
      launchAtLogin: this.state.launchAtLogin,
      hasApiToken: Boolean(this.state.encryptedApiToken)
    }
  }

  get profiles(): StoredProfile[] {
    return this.state.profiles.map((profile) => ({ ...profile }))
  }

  get accountId(): string {
    return this.state.accountId
  }

  get cloudflaredPath(): string {
    return this.state.cloudflaredPath
  }

  get apiToken(): string {
    return this.decrypt(this.state.encryptedApiToken)
  }

  get launchAtLogin(): boolean {
    return this.state.launchAtLogin
  }

  getTunnelToken(tunnelId: string): string {
    const value = this.state.profiles.find((profile) => profile.tunnelId === tunnelId)?.encryptedTunnelToken
    return value ? this.decrypt(value) : ''
  }

  async configure(input: { accountId: string; apiToken: string; cloudflaredPath: string; launchAtLogin: boolean }): Promise<void> {
    this.state.accountId = input.accountId
    this.state.encryptedApiToken = this.encrypt(input.apiToken)
    this.state.cloudflaredPath = input.cloudflaredPath
    this.state.launchAtLogin = input.launchAtLogin
    await this.save()
  }

  async setSettings(input: { cloudflaredPath?: string; launchAtLogin?: boolean }): Promise<void> {
    if (input.cloudflaredPath !== undefined) this.state.cloudflaredPath = input.cloudflaredPath
    if (input.launchAtLogin !== undefined) this.state.launchAtLogin = input.launchAtLogin
    await this.save()
  }

  async attach(tunnelId: string, token?: string): Promise<void> {
    const existing = this.state.profiles.find((profile) => profile.tunnelId === tunnelId)
    if (existing) {
      if (token) existing.encryptedTunnelToken = this.encrypt(token)
    } else {
      this.state.profiles.push({
        tunnelId,
        autoStart: false,
        attachedAt: new Date().toISOString(),
        encryptedTunnelToken: token ? this.encrypt(token) : undefined
      })
    }
    await this.save()
  }

  async detach(tunnelId: string): Promise<void> {
    this.state.profiles = this.state.profiles.filter((profile) => profile.tunnelId !== tunnelId)
    await this.save()
  }

  async setAutoStart(tunnelId: string, enabled: boolean): Promise<void> {
    const profile = this.state.profiles.find((item) => item.tunnelId === tunnelId)
    if (!profile) throw new Error('Attach this tunnel before enabling automatic startup.')
    profile.autoStart = enabled
    await this.save()
  }

  async clear(): Promise<void> {
    this.state = emptyState()
    try {
      await fs.unlink(this.path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  private encrypt(value: string): string {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure credential storage is unavailable on this machine.')
    return safeStorage.encryptString(value).toString('base64')
  }

  private decrypt(value: string): string {
    if (!value) return ''
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure credential storage is unavailable on this machine.')
    return safeStorage.decryptString(Buffer.from(value, 'base64'))
  }

  private async save(): Promise<void> {
    await fs.mkdir(dirname(this.path), { recursive: true })
    const temporaryPath = `${this.path}.tmp`
    await fs.writeFile(temporaryPath, `${JSON.stringify(this.state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await fs.rename(temporaryPath, this.path)
  }
}

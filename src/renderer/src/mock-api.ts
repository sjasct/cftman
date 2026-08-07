import type {
  BootstrapData,
  CreateTunnelInput,
  LogEntry,
  TunnelConfiguration,
  TunnelManagerAPI,
  TunnelSummary
} from '../../shared/contracts'

let tunnels: TunnelSummary[] = [
  {
    id: '8f697800-7f0f-4cf5-8613-a6c2dd20f120',
    name: 'studio-services',
    configSource: 'cloudflare',
    remoteState: 'healthy',
    localState: 'running',
    attached: true,
    autoStart: true,
    connectorCount: 1,
    createdAt: '2026-07-22T12:10:00Z'
  },
  {
    id: 'b788f11f-2d87-46ac-9ec1-25925df90d3d',
    name: 'dev-preview',
    configSource: 'cloudflare',
    remoteState: 'down',
    localState: 'stopped',
    attached: true,
    autoStart: false,
    connectorCount: 0,
    createdAt: '2026-06-04T09:00:00Z'
  },
  {
    id: '8b21a11d-bfc2-447f-b3fd-3df79bb6d414',
    name: 'home-lab',
    configSource: 'cloudflare',
    remoteState: 'healthy',
    localState: 'stopped',
    attached: false,
    autoStart: false,
    connectorCount: 2,
    createdAt: '2026-01-14T17:45:00Z'
  }
]

const configs = new Map<string, TunnelConfiguration>([
  [tunnels[0]!.id, { version: 6, ingress: [
    { hostname: 'studio.example.com', service: 'http://localhost:3000' },
    { hostname: 'api.example.com', service: 'http://localhost:8787' },
    { service: 'http_status:404' }
  ] }],
  [tunnels[1]!.id, { version: 2, ingress: [
    { hostname: 'preview.example.com', service: 'http://localhost:5173' },
    { service: 'http_status:404' }
  ] }]
])

const data = (): BootstrapData => ({
  settings: {
    configured: true,
    accountId: '1234567890abcdef1234567890abcdef',
    cloudflaredPath: '/opt/homebrew/bin/cloudflared',
    launchAtLogin: true,
    hasApiToken: true
  },
  install: { found: true, path: '/opt/homebrew/bin/cloudflared', version: '2026.7.3', supported: true },
  tunnels: [...tunnels],
  zones: [{ id: 'zone-1', name: 'example.com', status: 'active' }]
})

const listeners = new Set<(summary: TunnelSummary) => void>()

export const mockApi: TunnelManagerAPI = {
  bootstrap: async () => data(),
  locateCloudflared: async () => data().install,
  chooseCloudflared: async () => data().install,
  configure: async () => data(),
  refresh: async () => data(),
  createTunnel: async (input: CreateTunnelInput) => {
    const tunnel: TunnelSummary = {
      id: crypto.randomUUID(), name: input.name, configSource: 'cloudflare', remoteState: 'inactive',
      localState: input.startAfterCreate ? 'starting' : 'stopped', attached: true,
      autoStart: input.autoStart, connectorCount: 0, createdAt: new Date().toISOString()
    }
    tunnels = [tunnel, ...tunnels]
    configs.set(tunnel.id, { version: 1, ingress: [...input.rules, { service: 'http_status:404' }] })
    return tunnel
  },
  attach: async (id) => { tunnels = tunnels.map((t) => t.id === id ? { ...t, attached: true } : t) },
  detach: async (id) => { tunnels = tunnels.map((t) => t.id === id ? { ...t, attached: false, localState: 'stopped' } : t) },
  start: async (id) => {
    tunnels = tunnels.map((t) => t.id === id ? { ...t, localState: 'running', remoteState: 'healthy' } : t)
    const tunnel = tunnels.find((t) => t.id === id)
    if (tunnel) listeners.forEach((listener) => listener(tunnel))
  },
  stop: async (id) => {
    tunnels = tunnels.map((t) => t.id === id ? { ...t, localState: 'stopped', remoteState: 'down' } : t)
    const tunnel = tunnels.find((t) => t.id === id)
    if (tunnel) listeners.forEach((listener) => listener(tunnel))
  },
  setAutoStart: async (id, enabled) => { tunnels = tunnels.map((t) => t.id === id ? { ...t, autoStart: enabled } : t) },
  getConfiguration: async (id) => configs.get(id) ?? { ingress: [{ service: 'http_status:404' }] },
  updateConfiguration: async (input) => {
    const next = { version: (input.previousVersion ?? 0) + 1, ingress: [...input.rules, { service: 'http_status:404' }] }
    configs.set(input.tunnelId, next)
    return next
  },
  getLogs: async (id): Promise<LogEntry[]> => [
    { id: '1', tunnelId: id, timestamp: new Date(Date.now() - 62000).toISOString(), level: 'info', message: 'Starting tunnel connector' },
    { id: '2', tunnelId: id, timestamp: new Date(Date.now() - 60000).toISOString(), level: 'info', message: 'Initial protocol quic' },
    { id: '3', tunnelId: id, timestamp: new Date(Date.now() - 58000).toISOString(), level: 'info', message: 'Registered tunnel connection connIndex=0 colo=LHR' }
  ],
  getNetworkLog: async () => ({ path: '/tmp/network.log', content: '' }),
  updateSettings: async (input) => ({ ...data().settings, ...input }),
  clearCredentials: async () => undefined,
  onTunnelChanged: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
  onLog: () => () => undefined,
  onSetupProgress: () => () => undefined
}

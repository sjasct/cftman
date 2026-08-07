import { z } from 'zod'

export type LocalProcessState =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'retrying'
  | 'error'

export type CloudflareTunnelState = 'inactive' | 'down' | 'degraded' | 'healthy' | 'unknown'

export interface CloudflaredInstall {
  found: boolean
  path: string | null
  version: string | null
  supported: boolean
  message?: string
}

export interface IngressRule {
  hostname?: string
  service: string
  path?: string
  originRequest?: Record<string, unknown>
}

export interface TunnelConfiguration {
  ingress: IngressRule[]
  originRequest?: Record<string, unknown>
  version?: number
}

export interface TunnelSummary {
  id: string
  name: string
  configSource: 'local' | 'cloudflare'
  remoteState: CloudflareTunnelState
  localState: LocalProcessState
  attached: boolean
  autoStart: boolean
  connectorCount: number
  createdAt?: string
  lastError?: string
}

export interface ZoneSummary {
  id: string
  name: string
  status: string
}

export interface LogEntry {
  id: string
  tunnelId: string
  timestamp: string
  level: 'debug' | 'info' | 'warn' | 'error'
  message: string
}

export interface PublicSettings {
  configured: boolean
  accountId: string
  cloudflaredPath: string
  launchAtLogin: boolean
  hasApiToken: boolean
}

export interface BootstrapData {
  settings: PublicSettings
  install: CloudflaredInstall
  tunnels: TunnelSummary[]
  zones: ZoneSummary[]
  apiError?: string
}

export interface SetupProgress {
  stage: 'runtime' | 'token' | 'tunnels' | 'storage' | 'complete'
  message: string
  timestamp: string
}

export const configureSchema = z.object({
  accountId: z.string().trim().regex(/^[a-fA-F0-9]{32}$/, 'Account ID must be 32 hexadecimal characters.'),
  apiToken: z.string().trim().min(20, 'Enter a valid Cloudflare API token.'),
  cloudflaredPath: z.string().trim().min(1),
  launchAtLogin: z.boolean().default(false)
})

export type ConfigureInput = z.infer<typeof configureSchema>

export const ingressRuleSchema = z.object({
  hostname: z.string().trim().min(1),
  service: z.string().trim().regex(/^(https?|tcp|ssh|rdp):\/\/.+$/, 'Enter a supported service URL.'),
  path: z.string().trim().optional(),
  originRequest: z.record(z.string(), z.unknown()).optional()
})

export const createTunnelSchema = z.object({
  name: z.string().trim().min(1).max(100),
  rules: z.array(ingressRuleSchema).min(1),
  startAfterCreate: z.boolean().default(true),
  autoStart: z.boolean().default(false)
})

export type CreateTunnelInput = z.infer<typeof createTunnelSchema>

export const updateTunnelConfigSchema = z.object({
  tunnelId: z.string().uuid(),
  rules: z.array(ingressRuleSchema).min(1),
  previousVersion: z.number().optional()
})

export type UpdateTunnelConfigInput = z.infer<typeof updateTunnelConfigSchema>

export interface TunnelManagerAPI {
  bootstrap(): Promise<BootstrapData>
  locateCloudflared(): Promise<CloudflaredInstall>
  chooseCloudflared(): Promise<CloudflaredInstall | null>
  configure(input: ConfigureInput): Promise<BootstrapData>
  refresh(): Promise<BootstrapData>
  createTunnel(input: CreateTunnelInput): Promise<TunnelSummary>
  attach(tunnelId: string): Promise<void>
  detach(tunnelId: string): Promise<void>
  start(tunnelId: string): Promise<void>
  stop(tunnelId: string): Promise<void>
  setAutoStart(tunnelId: string, enabled: boolean): Promise<void>
  getConfiguration(tunnelId: string): Promise<TunnelConfiguration>
  updateConfiguration(input: UpdateTunnelConfigInput): Promise<TunnelConfiguration>
  getLogs(tunnelId: string): Promise<LogEntry[]>
  getNetworkLog(): Promise<{ path: string; content: string }>
  updateSettings(input: { cloudflaredPath?: string; launchAtLogin?: boolean }): Promise<PublicSettings>
  clearCredentials(): Promise<void>
  onTunnelChanged(listener: (summary: TunnelSummary) => void): () => void
  onLog(listener: (entry: LogEntry) => void): () => void
  onSetupProgress(listener: (progress: SetupProgress) => void): () => void
}

declare global {
  interface Window {
    tunnelManager: TunnelManagerAPI
  }
}

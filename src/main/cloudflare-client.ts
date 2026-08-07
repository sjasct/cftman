import type { CloudflareTunnelState, IngressRule, TunnelConfiguration, ZoneSummary } from '../shared/contracts'
import { randomUUID } from 'node:crypto'
import type { NetworkLogEvent } from './network-logger'

interface Envelope<T> {
  success: boolean
  result: T
  errors?: Array<{ code: number; message: string }>
  result_info?: { page?: number; per_page?: number; count?: number; total_count?: number; total_pages?: number }
}

export interface RemoteTunnel {
  id: string
  name: string
  config_src: 'local' | 'cloudflare'
  status: CloudflareTunnelState
  created_at?: string
}

export interface TunnelConnections {
  connectorCount: number
}

interface DnsRecord {
  id: string
  name: string
  type: string
  content: string
}

const API_ROOT = 'https://api.cloudflare.com/client/v4'

export class CloudflareClient {
  constructor(
    private readonly accountId: string,
    private readonly apiToken: string,
    private readonly fetcher: typeof fetch = fetch,
    private readonly networkLog?: (event: NetworkLogEvent) => void
  ) {}

  async verifyToken(): Promise<void> {
    let userTokenError: Error | undefined
    try {
      const result = await this.request<{ status: 'active' | 'disabled' | 'expired' }>('/user/tokens/verify')
      if (result.status !== 'active') throw new Error(`The API token is ${result.status}.`)
      return
    } catch (error) {
      userTokenError = error as Error
    }

    try {
      const result = await this.request<{ status: 'active' | 'disabled' | 'expired' }>(
        `/accounts/${this.accountId}/tokens/verify`
      )
      if (result.status !== 'active') throw new Error(`The API token is ${result.status}.`)
    } catch (accountTokenError) {
      const accountMessage = (accountTokenError as Error).message
      throw new Error(
        `Cloudflare could not verify this as a user or account API token. ${accountMessage || userTokenError.message}`
      )
    }
  }

  async listTunnels(): Promise<RemoteTunnel[]> {
    return this.paginate<RemoteTunnel>(`/accounts/${this.accountId}/cfd_tunnel?is_deleted=false&per_page=100`)
  }

  async listZones(): Promise<ZoneSummary[]> {
    const zones = await this.paginate<{ id: string; name: string; status: string }>(
      `/zones?account.id=${this.accountId}&per_page=50`
    )
    return zones.map(({ id, name, status }) => ({ id, name, status }))
  }

  async getConfiguration(tunnelId: string): Promise<TunnelConfiguration> {
    const result = await this.request<{
      config?: { ingress?: IngressRule[]; originRequest?: Record<string, unknown> }
      version?: number
    }>(`/accounts/${this.accountId}/cfd_tunnel/${tunnelId}/configurations`)
    return {
      ingress: result.config?.ingress ?? [],
      originRequest: result.config?.originRequest,
      version: result.version
    }
  }

  async putConfiguration(tunnelId: string, configuration: TunnelConfiguration): Promise<TunnelConfiguration> {
    const result = await this.request<{
      config?: { ingress?: IngressRule[]; originRequest?: Record<string, unknown> }
      version?: number
    }>(`/accounts/${this.accountId}/cfd_tunnel/${tunnelId}/configurations`, {
      method: 'PUT',
      body: JSON.stringify({ config: { ingress: withCatchAll(configuration.ingress), originRequest: configuration.originRequest } })
    })
    return {
      ingress: result.config?.ingress ?? withCatchAll(configuration.ingress),
      originRequest: result.config?.originRequest,
      version: result.version
    }
  }

  async getTunnelToken(tunnelId: string): Promise<string> {
    return this.request<string>(`/accounts/${this.accountId}/cfd_tunnel/${tunnelId}/token`)
  }

  async getConnections(tunnelId: string): Promise<TunnelConnections> {
    const clients = await this.request<Array<{ conns?: Array<{ is_pending_reconnect?: boolean }> }>>(
      `/accounts/${this.accountId}/cfd_tunnel/${tunnelId}/connections`
    )
    return {
      connectorCount: clients.filter((client) => client.conns?.some((connection) => !connection.is_pending_reconnect)).length
    }
  }

  async createTunnel(input: { name: string; rules: IngressRule[]; zones: ZoneSummary[] }): Promise<RemoteTunnel> {
    let tunnel: RemoteTunnel | undefined
    const createdRecords: Array<{ zoneId: string; recordId: string }> = []
    try {
      await this.assertHostnamesAvailable(input.rules, input.zones)
      tunnel = await this.request<RemoteTunnel>(`/accounts/${this.accountId}/cfd_tunnel`, {
        method: 'POST',
        body: JSON.stringify({ name: input.name, config_src: 'cloudflare' })
      })
      await this.putConfiguration(tunnel.id, { ingress: input.rules })
      for (const rule of input.rules) {
        if (!rule.hostname) continue
        const zone = findZone(rule.hostname, input.zones)
        if (!zone) throw new Error(`No accessible Cloudflare zone contains ${rule.hostname}.`)
        const record = await this.createDnsRecord(zone.id, rule.hostname, `${tunnel.id}.cfargotunnel.com`)
        createdRecords.push({ zoneId: zone.id, recordId: record.id })
      }
      return tunnel
    } catch (error) {
      for (const record of createdRecords.reverse()) {
        await this.deleteDnsRecord(record.zoneId, record.recordId).catch(() => undefined)
      }
      if (tunnel) await this.deleteTunnel(tunnel.id).catch(() => undefined)
      throw error
    }
  }

  async updateConfigurationWithDns(
    tunnelId: string,
    rules: IngressRule[],
    zones: ZoneSummary[],
    expectedVersion?: number
  ): Promise<TunnelConfiguration> {
    const previous = await this.getConfiguration(tunnelId)
    if (expectedVersion !== undefined && previous.version !== expectedVersion) {
      throw new Error('This tunnel changed in Cloudflare after you opened it. Refresh before saving.')
    }

    const existingHostnames = new Set(previous.ingress.map((rule) => rule.hostname).filter(Boolean))
    const newHostnames = rules.map((rule) => rule.hostname).filter((name): name is string => Boolean(name))
    const additions = newHostnames.filter((hostname) => !existingHostnames.has(hostname))
    await this.assertHostnamesAvailable(rules.filter((rule) => additions.includes(rule.hostname ?? '')), zones)

    const updated = await this.putConfiguration(tunnelId, {
      ingress: rules,
      originRequest: previous.originRequest
    })
    const createdRecords: Array<{ zoneId: string; recordId: string }> = []
    try {
      for (const hostname of additions) {
        const zone = findZone(hostname, zones)
        if (!zone) throw new Error(`No accessible Cloudflare zone contains ${hostname}.`)
        const record = await this.createDnsRecord(zone.id, hostname, `${tunnelId}.cfargotunnel.com`)
        createdRecords.push({ zoneId: zone.id, recordId: record.id })
      }
      return updated
    } catch (error) {
      for (const record of createdRecords.reverse()) {
        await this.deleteDnsRecord(record.zoneId, record.recordId).catch(() => undefined)
      }
      await this.putConfiguration(tunnelId, previous).catch(() => undefined)
      throw error
    }
  }

  private async assertHostnamesAvailable(rules: IngressRule[], zones: ZoneSummary[]): Promise<void> {
    for (const rule of rules) {
      if (!rule.hostname) continue
      const zone = findZone(rule.hostname, zones)
      if (!zone) throw new Error(`No accessible Cloudflare zone contains ${rule.hostname}.`)
      const records = await this.request<DnsRecord[]>(
        `/zones/${zone.id}/dns_records?name=${encodeURIComponent(rule.hostname)}&per_page=100`
      )
      if (records.some((record) => ['A', 'AAAA', 'CNAME'].includes(record.type))) {
        throw new Error(`A DNS record already exists for ${rule.hostname}. No Cloudflare resources were changed.`)
      }
    }
  }

  private createDnsRecord(zoneId: string, hostname: string, target: string): Promise<DnsRecord> {
    return this.request<DnsRecord>(`/zones/${zoneId}/dns_records`, {
      method: 'POST',
      body: JSON.stringify({ type: 'CNAME', name: hostname, content: target, proxied: true, ttl: 1 })
    })
  }

  private async deleteDnsRecord(zoneId: string, recordId: string): Promise<void> {
    await this.request(`/zones/${zoneId}/dns_records/${recordId}`, { method: 'DELETE' })
  }

  private async deleteTunnel(tunnelId: string): Promise<void> {
    await this.request(`/accounts/${this.accountId}/cfd_tunnel/${tunnelId}`, { method: 'DELETE' })
  }

  private async paginate<T>(path: string): Promise<T[]> {
    const all: T[] = []
    let page = 1
    const perPage = Number(new URL(`${API_ROOT}${path}`).searchParams.get('per_page')) || 50
    while (page <= 100) {
      const separator = path.includes('?') ? '&' : '?'
      const envelope = await this.envelope<T[]>(`${path}${separator}page=${page}`)
      all.push(...envelope.result)
      const info = envelope.result_info
      if (!envelope.result.length) break
      if (typeof info?.total_pages === 'number') {
        if (page >= info.total_pages) break
        page += 1
        continue
      }
      if (typeof info?.total_count === 'number' && all.length >= info.total_count) break
      if (typeof info?.count === 'number' && info.count < (info.per_page ?? perPage)) break
      if (envelope.result.length < (info?.per_page ?? perPage)) break
      page += 1
    }
    if (page > 100) throw new Error('Cloudflare pagination exceeded 100 pages; stopping to avoid an unbounded request loop.')
    return all
  }

  private async request<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
    return (await this.envelope<T>(path, init)).result
  }

  private async envelope<T>(path: string, init: RequestInit = {}): Promise<Envelope<T>> {
    const url = `${API_ROOT}${path}`
    const method = init.method ?? 'GET'
    const requestId = randomUUID()
    const startedAt = Date.now()
    this.networkLog?.({ requestId, phase: 'request', method, url, timestamp: new Date(startedAt).toISOString() })
    let response: Response
    try {
      response = await this.fetcher(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          'Content-Type': 'application/json',
          ...init.headers
        },
        signal: init.signal ?? AbortSignal.timeout(15_000)
      })
    } catch (error) {
      this.networkLog?.({
        requestId,
        phase: 'error',
        method,
        url,
        timestamp: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        message: (error as Error).message
      })
      throw new Error(`Could not reach Cloudflare: ${(error as Error).message}`)
    }

    const payload = (await response.json().catch(() => null)) as Envelope<T> | null
    const errorMessage = payload?.errors?.map((item) => item.message).join('; ')
    this.networkLog?.({
      requestId,
      phase: response.ok && payload?.success ? 'response' : 'error',
      method,
      url,
      timestamp: new Date().toISOString(),
      status: response.status,
      durationMs: Date.now() - startedAt,
      message: errorMessage
    })
    if (!response.ok || !payload?.success) {
      throw new Error(errorMessage || `Cloudflare returned HTTP ${response.status}.`)
    }
    return payload
  }
}

export function withCatchAll(rules: IngressRule[]): IngressRule[] {
  const withoutCatchAll = rules.filter((rule) => rule.hostname || !rule.service.startsWith('http_status:'))
  return [...withoutCatchAll, { service: 'http_status:404' }]
}

export function findZone(hostname: string, zones: ZoneSummary[]): ZoneSummary | undefined {
  const normalized = hostname.toLowerCase().replace(/\.$/, '')
  return zones
    .filter((zone) => normalized === zone.name.toLowerCase() || normalized.endsWith(`.${zone.name.toLowerCase()}`))
    .sort((left, right) => right.name.length - left.name.length)[0]
}

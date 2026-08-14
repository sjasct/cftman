import { describe, expect, it, vi } from 'vitest'
import { CloudflareClient, findZone, withCatchAll } from '../src/main/cloudflare-client'

function response(result: unknown, options: { ok?: boolean; errors?: Array<{ code: number; message: string }>; resultInfo?: unknown } = {}) {
  return new Response(JSON.stringify({
    success: options.ok ?? true,
    result,
    errors: options.errors ?? [],
    result_info: options.resultInfo
  }), { status: options.ok === false ? 400 : 200, headers: { 'content-type': 'application/json' } })
}

describe('CloudflareClient helpers', () => {
  it('normalizes ingress rules to one final catch-all', () => {
    expect(withCatchAll([
      { hostname: 'app.example.com', service: 'http://localhost:3000' },
      { service: 'http_status:503' }
    ])).toEqual([
      { hostname: 'app.example.com', service: 'http://localhost:3000' },
      { service: 'http_status:404' }
    ])
  })

  it('selects the longest matching zone', () => {
    expect(findZone('app.dev.example.com', [
      { id: 'root', name: 'example.com', status: 'active' },
      { id: 'dev', name: 'dev.example.com', status: 'active' }
    ])?.id).toBe('dev')
  })
})

describe('CloudflareClient API operations', () => {
  it('paginates tunnel listings', async () => {
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      const page = new URL(String(url)).searchParams.get('page')
      return page === '1'
        ? response([{ id: 'one', name: 'One', config_src: 'cloudflare', status: 'healthy' }], { resultInfo: { page: 1, total_pages: 2 } })
        : response([{ id: 'two', name: 'Two', config_src: 'cloudflare', status: 'down' }], { resultInfo: { page: 2, total_pages: 2 } })
    }) as unknown as typeof fetch
    const client = new CloudflareClient('account', 'token', fetcher)
    expect((await client.listTunnels()).map((tunnel) => tunnel.id)).toEqual(['one', 'two'])
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('stops pagination when result_info omits total_pages', async () => {
    const fetcher = vi.fn(async () => response(
      [{ id: 'one', name: 'One', config_src: 'cloudflare', status: 'healthy' }],
      { resultInfo: { page: 1, count: 1 } }
    )) as unknown as typeof fetch
    const client = new CloudflareClient('account', 'token', fetcher)
    expect(await client.listTunnels()).toHaveLength(1)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('logs request and response metadata without authentication headers', async () => {
    const events: unknown[] = []
    const fetcher = vi.fn(async () => response({ id: 'token-id', status: 'active' })) as unknown as typeof fetch
    const client = new CloudflareClient('account', 'token', fetcher, (event) => events.push(event))
    await client.verifyToken()
    expect(events).toHaveLength(2)
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'request', method: 'GET' }),
      expect.objectContaining({ phase: 'response', status: 200 })
    ]))
    expect(JSON.stringify(events)).not.toContain('Authorization')
    expect(JSON.stringify(events)).not.toContain('Bearer')
  })

  it('creates a remote tunnel, configuration, and proxied DNS record', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = []
    const fetcher = vi.fn(async (urlValue: string | URL | Request, init?: RequestInit) => {
      const url = String(urlValue)
      const method = init?.method ?? 'GET'
      calls.push({ url, method, body: init?.body as string | undefined })
      if (url.includes('/dns_records?')) return response([])
      if (url.endsWith('/cfd_tunnel')) return response({ id: '11111111-1111-4111-8111-111111111111', name: 'studio', config_src: 'cloudflare', status: 'inactive' })
      if (url.endsWith('/configurations')) return response({ config: { ingress: [] }, version: 1 })
      if (url.endsWith('/dns_records')) return response({ id: 'record-1', name: 'studio.example.com', type: 'CNAME' })
      throw new Error(`Unexpected request ${method} ${url}`)
    }) as unknown as typeof fetch
    const client = new CloudflareClient('account', 'token', fetcher)
    await client.createTunnel({
      name: 'studio',
      rules: [{ hostname: 'studio.example.com', service: 'http://localhost:3000' }],
      zones: [{ id: 'zone-1', name: 'example.com', status: 'active' }]
    })
    expect(calls.map((call) => call.method)).toEqual(['GET', 'POST', 'PUT', 'POST'])
    expect(calls.at(-1)?.body).toContain('cfargotunnel.com')
  })

  it('sends per-route origin request overrides in tunnel configuration', async () => {
    let configurationBody = ''
    const fetcher = vi.fn(async (urlValue: string | URL | Request, init?: RequestInit) => {
      const url = String(urlValue)
      if (url.includes('/dns_records?')) return response([])
      if (url.endsWith('/cfd_tunnel')) return response({ id: '11111111-1111-4111-8111-111111111111', name: 'studio', config_src: 'cloudflare', status: 'inactive' })
      if (url.endsWith('/configurations')) {
        configurationBody = init?.body as string
        return response({ config: { ingress: [] }, version: 1 })
      }
      if (url.endsWith('/dns_records')) return response({ id: 'record-1', name: 'studio.example.com', type: 'CNAME' })
      throw new Error(`Unexpected request ${url}`)
    }) as unknown as typeof fetch
    const client = new CloudflareClient('account', 'token', fetcher)
    await client.createTunnel({
      name: 'studio',
      rules: [{
        hostname: 'studio.example.com',
        service: 'http://localhost:3000',
        originRequest: { httpHostHeader: 'localhost:3000' }
      }],
      zones: [{ id: 'zone-1', name: 'example.com', status: 'active' }]
    })

    expect(JSON.parse(configurationBody).config.ingress[0].originRequest).toEqual({
      httpHostHeader: 'localhost:3000'
    })
  })

  it('does not mutate when a hostname already has DNS', async () => {
    const fetcher = vi.fn(async () => response([{ id: 'existing', type: 'A', name: 'studio.example.com', content: '192.0.2.1' }])) as unknown as typeof fetch
    const client = new CloudflareClient('account', 'token', fetcher)
    await expect(client.createTunnel({
      name: 'studio',
      rules: [{ hostname: 'studio.example.com', service: 'http://localhost:3000' }],
      zones: [{ id: 'zone-1', name: 'example.com', status: 'active' }]
    })).rejects.toThrow('already exists')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('reports Cloudflare API error messages', async () => {
    const fetcher = vi.fn(async () => response(null, { ok: false, errors: [{ code: 10000, message: 'Authentication failed' }] })) as unknown as typeof fetch
    const client = new CloudflareClient('account', 'bad-token', fetcher)
    await expect(client.verifyToken()).rejects.toThrow('Authentication failed')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('falls back to account-token verification', async () => {
    const fetcher = vi.fn(async (urlValue: string | URL | Request) => String(urlValue).includes('/user/tokens/verify')
      ? response(null, { ok: false, errors: [{ code: 10000, message: 'Invalid API Token' }] })
      : response({ id: 'token-id', status: 'active' })) as unknown as typeof fetch
    const client = new CloudflareClient('1234567890abcdef1234567890abcdef', 'account-token', fetcher)
    await expect(client.verifyToken()).resolves.toBeUndefined()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})

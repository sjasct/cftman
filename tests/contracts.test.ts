import { describe, expect, it } from 'vitest'
import { configureSchema, createTunnelSchema } from '../src/shared/contracts'
import { redact } from '../src/main/tunnel-process-manager'

describe('IPC contracts', () => {
  it('accepts a least-privilege onboarding payload shape', () => {
    expect(configureSchema.parse({
      accountId: '1234567890abcdef1234567890abcdef',
      apiToken: 'cfut_abcdefghijklmnopqrstuvwxyz',
      cloudflaredPath: '/opt/homebrew/bin/cloudflared',
      launchAtLogin: true
    }).launchAtLogin).toBe(true)
  })

  it('rejects malformed service URLs', () => {
    expect(() => createTunnelSchema.parse({
      name: 'studio',
      rules: [{ hostname: 'studio.example.com', service: 'localhost:3000' }]
    })).toThrow()
  })
})

describe('log redaction', () => {
  it('removes API tokens, bearer credentials, and tunnel JWTs', () => {
    const output = redact('cfut_abcdefghijk Authorization Bearer abc.def.ghi token eyJabcdefghijklmnoqrstuvwxyz.abc.def')
    expect(output).not.toContain('cfut_')
    expect(output).not.toContain('abc.def.ghi')
    expect(output).not.toContain('eyJabcdefgh')
    expect(output).toContain('[REDACTED')
  })
})

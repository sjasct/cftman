import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { LocalProcessState, LogEntry } from '../shared/contracts'

interface ManagedProcess {
  child?: ChildProcessWithoutNullStreams
  state: LocalProcessState
  desiredRunning: boolean
  retries: number[]
  retryTimer?: NodeJS.Timeout
  lastError?: string
  stopping?: boolean
}

export interface ProcessSnapshot {
  tunnelId: string
  state: LocalProcessState
  lastError?: string
}

export class TunnelProcessManager extends EventEmitter {
  private readonly processes = new Map<string, ManagedProcess>()
  private readonly logs = new Map<string, LogEntry[]>()
  private quitting = false

  snapshot(tunnelId: string): ProcessSnapshot {
    const process = this.processes.get(tunnelId)
    return { tunnelId, state: process?.state ?? 'stopped', lastError: process?.lastError }
  }

  getLogs(tunnelId: string): LogEntry[] {
    return [...(this.logs.get(tunnelId) ?? [])]
  }

  async start(tunnelId: string, executable: string, token: string): Promise<void> {
    let managed = this.processes.get(tunnelId)
    if (managed?.child && !managed.child.killed) return
    if (!managed) {
      managed = { state: 'stopped', desiredRunning: true, retries: [] }
      this.processes.set(tunnelId, managed)
    }
    if (managed.state === 'error' || managed.state === 'stopped') managed.retries = []
    managed.desiredRunning = true
    managed.stopping = false
    managed.lastError = undefined
    await this.spawn(tunnelId, executable, token, managed)
  }

  async stop(tunnelId: string): Promise<void> {
    const managed = this.processes.get(tunnelId)
    if (!managed) return
    managed.desiredRunning = false
    managed.stopping = true
    if (managed.retryTimer) clearTimeout(managed.retryTimer)
    if (!managed.child || managed.child.killed) {
      this.setState(tunnelId, managed, 'stopped')
      return
    }
    this.setState(tunnelId, managed, 'stopping')
    const child = managed.child
    child.kill('SIGTERM')
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        resolve()
      }, 10_000)
      child.once('exit', () => {
        clearTimeout(timeout)
        resolve()
      })
    })
    managed.child = undefined
    managed.stopping = false
    this.setState(tunnelId, managed, 'stopped')
  }

  async stopAll(permanent = false): Promise<void> {
    this.quitting = permanent
    await Promise.all([...this.processes.keys()].map((tunnelId) => this.stop(tunnelId)))
    if (!permanent) this.quitting = false
  }

  private async spawn(tunnelId: string, executable: string, token: string, managed: ManagedProcess): Promise<void> {
    this.setState(tunnelId, managed, managed.retries.length ? 'retrying' : 'starting')
    const child = spawn(executable, ['tunnel', '--no-autoupdate', '--output', 'json', 'run'], {
      windowsHide: true,
      detached: false,
      env: { ...process.env, TUNNEL_TOKEN: token }
    })
    managed.child = child
    let settled = false

    const onData = (level: LogEntry['level']) => (data: Buffer) => {
      for (const line of data.toString('utf8').split(/\r?\n/).filter(Boolean)) this.addLog(tunnelId, line, level)
      if (!settled) {
        settled = true
        this.setState(tunnelId, managed, 'running')
      }
    }
    child.stdout.on('data', onData('info'))
    child.stderr.on('data', onData('warn'))
    child.on('error', (error) => {
      managed.lastError = error.message
      this.addLog(tunnelId, error.message, 'error')
    })
    child.on('exit', (code, signal) => {
      managed.child = undefined
      if (managed.stopping || !managed.desiredRunning || this.quitting) {
        this.setState(tunnelId, managed, 'stopped')
        return
      }
      const message = `cloudflared exited unexpectedly (${signal ?? `code ${code ?? 'unknown'}`}).`
      managed.lastError = message
      this.addLog(tunnelId, message, 'error')
      this.scheduleRetry(tunnelId, executable, token, managed)
    })
  }

  private scheduleRetry(tunnelId: string, executable: string, token: string, managed: ManagedProcess): void {
    const now = Date.now()
    managed.retries = managed.retries.filter((timestamp) => now - timestamp < 5 * 60_000)
    if (managed.retries.length >= 5) {
      managed.desiredRunning = false
      this.setState(tunnelId, managed, 'error')
      return
    }
    const delay = [1, 2, 4, 8, 16][managed.retries.length] ?? 16
    managed.retries.push(now)
    this.setState(tunnelId, managed, 'retrying')
    managed.retryTimer = setTimeout(() => void this.spawn(tunnelId, executable, token, managed), delay * 1_000)
  }

  private setState(tunnelId: string, managed: ManagedProcess, state: LocalProcessState): void {
    managed.state = state
    this.emit('state', this.snapshot(tunnelId))
  }

  private addLog(tunnelId: string, raw: string, fallbackLevel: LogEntry['level']): void {
    let message = raw
    let level = fallbackLevel
    let timestamp = new Date().toISOString()
    try {
      const parsed = JSON.parse(raw) as { message?: string; level?: string; time?: string }
      message = parsed.message ?? raw
      timestamp = parsed.time ?? timestamp
      if (['debug', 'info', 'warn', 'error'].includes(parsed.level ?? '')) level = parsed.level as LogEntry['level']
    } catch {
      // cloudflared can emit a small amount of non-JSON output during startup.
    }
    message = redact(message)
    const entry: LogEntry = { id: randomUUID(), tunnelId, timestamp, level, message }
    const entries = this.logs.get(tunnelId) ?? []
    entries.push(entry)
    if (entries.length > 1_000) entries.splice(0, entries.length - 1_000)
    this.logs.set(tunnelId, entries)
    this.emit('log', entry)
  }
}

export function redact(value: string): string {
  return value
    .replace(/cfut_[A-Za-z0-9_-]+/g, '[REDACTED_API_TOKEN]')
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+){0,2}/g, '[REDACTED_TOKEN]')
}

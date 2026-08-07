import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'

export interface NetworkLogEvent {
  requestId: string
  phase: 'request' | 'response' | 'error'
  method: string
  url: string
  timestamp: string
  status?: number
  durationMs?: number
  message?: string
}

export class NetworkLogger {
  readonly path: string
  private queue: Promise<void> = Promise.resolve()

  constructor(path = join(app.getPath('userData'), 'network.log')) {
    this.path = path
  }

  log(event: NetworkLogEvent): void {
    const safeEvent = {
      ...event,
      message: event.message?.replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [REDACTED]')
    }
    this.queue = this.queue
      .then(async () => {
        await fs.mkdir(dirname(this.path), { recursive: true })
        await this.rotateIfNeeded()
        await fs.appendFile(this.path, `${JSON.stringify(safeEvent)}\n`, { encoding: 'utf8', mode: 0o600 })
      })
      .catch(() => undefined)
  }

  async read(): Promise<{ path: string; content: string }> {
    await this.queue
    try {
      return { path: this.path, content: await fs.readFile(this.path, 'utf8') }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { path: this.path, content: '' }
      throw error
    }
  }

  private async rotateIfNeeded(): Promise<void> {
    try {
      const stats = await fs.stat(this.path)
      if (stats.size < 2 * 1024 * 1024) return
      await fs.rename(this.path, `${this.path}.1`).catch(async () => {
        await fs.unlink(`${this.path}.1`).catch(() => undefined)
        await fs.rename(this.path, `${this.path}.1`)
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}

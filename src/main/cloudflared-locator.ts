import { execFile } from 'node:child_process'
import { access, realpath } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { CloudflaredInstall } from '../shared/contracts'

const execFileAsync = promisify(execFile)

export async function inspectCloudflared(candidate: string): Promise<CloudflaredInstall> {
  try {
    if (!candidate || !isAbsolute(candidate)) throw new Error('Choose an absolute executable path.')
    const resolved = await realpath(candidate)
    await access(resolved)
    const { stdout, stderr } = await execFileAsync(resolved, ['--version'], { timeout: 5_000 })
    const output = `${stdout}${stderr}`.trim()
    const match = output.match(/cloudflared version ([\w.-]+)/i)
    if (!match?.[1]) throw new Error('The selected file did not report a cloudflared version.')
    return { found: true, path: resolved, version: match[1], supported: true }
  } catch (error) {
    return { found: false, path: candidate || null, version: null, supported: false, message: (error as Error).message }
  }
}

export async function locateCloudflared(preferred?: string): Promise<CloudflaredInstall> {
  const executable = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
  const candidates = [
    preferred,
    ...String(process.env.PATH ?? '').split(delimiter).map((directory) => join(directory, executable)),
    ...(process.platform === 'darwin' ? ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared'] : []),
    ...(process.platform === 'win32'
      ? [
          join(process.env.ProgramFiles ?? 'C:\\Program Files', 'cloudflared', 'cloudflared.exe'),
          'C:\\Cloudflared\\bin\\cloudflared.exe'
        ]
      : [])
  ].filter((candidate): candidate is string => Boolean(candidate))

  for (const candidate of [...new Set(candidates)]) {
    const result = await inspectCloudflared(candidate)
    if (result.found) return result
  }
  return {
    found: false,
    path: null,
    version: null,
    supported: false,
    message: 'cloudflared was not found. Install it or choose the executable manually.'
  }
}

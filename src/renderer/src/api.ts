import type { TunnelManagerAPI } from '../../shared/contracts'
import { mockApi } from './mock-api'

const unavailable = new Proxy({}, {
  get: (_target, key) => key === 'onTunnelChanged' || key === 'onLog' || key === 'onSetupProgress'
    ? () => () => undefined
    : () => Promise.reject(new Error('The secure Electron bridge is unavailable. Restart the desktop app.'))
}) as TunnelManagerAPI

export const api: TunnelManagerAPI = window.tunnelManager ?? (import.meta.env.DEV ? mockApi : unavailable)

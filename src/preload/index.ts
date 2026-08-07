import { contextBridge, ipcRenderer } from 'electron'
import type { TunnelManagerAPI } from '../shared/contracts'

const api: TunnelManagerAPI = {
  bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  locateCloudflared: () => ipcRenderer.invoke('cloudflared:locate'),
  chooseCloudflared: () => ipcRenderer.invoke('cloudflared:choose'),
  configure: (input) => ipcRenderer.invoke('app:configure', input),
  refresh: () => ipcRenderer.invoke('app:refresh'),
  createTunnel: (input) => ipcRenderer.invoke('tunnel:create', input),
  attach: (tunnelId) => ipcRenderer.invoke('tunnel:attach', tunnelId),
  detach: (tunnelId) => ipcRenderer.invoke('tunnel:detach', tunnelId),
  start: (tunnelId) => ipcRenderer.invoke('tunnel:start', tunnelId),
  stop: (tunnelId) => ipcRenderer.invoke('tunnel:stop', tunnelId),
  setAutoStart: (tunnelId, enabled) => ipcRenderer.invoke('tunnel:auto-start', tunnelId, enabled),
  getConfiguration: (tunnelId) => ipcRenderer.invoke('tunnel:configuration', tunnelId),
  updateConfiguration: (input) => ipcRenderer.invoke('tunnel:update-configuration', input),
  getLogs: (tunnelId) => ipcRenderer.invoke('tunnel:logs', tunnelId),
  getNetworkLog: () => ipcRenderer.invoke('diagnostics:network-log'),
  updateSettings: (input) => ipcRenderer.invoke('settings:update', input),
  clearCredentials: () => ipcRenderer.invoke('settings:clear'),
  onTunnelChanged: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value)
    ipcRenderer.on('tunnel:changed', wrapped)
    return () => ipcRenderer.removeListener('tunnel:changed', wrapped)
  },
  onLog: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value)
    ipcRenderer.on('tunnel:log', wrapped)
    return () => ipcRenderer.removeListener('tunnel:log', wrapped)
  },
  onSetupProgress: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value)
    ipcRenderer.on('setup:progress', wrapped)
    return () => ipcRenderer.removeListener('setup:progress', wrapped)
  }
}

contextBridge.exposeInMainWorld('tunnelManager', api)

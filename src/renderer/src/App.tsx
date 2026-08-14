import { useEffect, useMemo, useState } from 'react'
import {
  Activity, AlertTriangle, ArrowLeft, ArrowUpRight, Check, ChevronRight, CircleStop,
  Cloud, CloudCog, Copy, Download, Link2, LoaderCircle, Menu, MoreHorizontal,
  Network, Play, Plus, RefreshCw, Search, Settings, ShieldCheck, SquareTerminal,
  Trash2, Unplug, X, Zap
} from 'lucide-react'
import type {
  BootstrapData, CloudflaredInstall, IngressRule, LogEntry, SetupProgress, TunnelConfiguration, TunnelSummary
} from '../../shared/contracts'
import { api } from './api'

type View = 'tunnels' | 'available' | 'activity' | 'settings'

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  const raw = String(error)
  return raw.replace(/^Error invoking remote method '[^']+': Error: /, '')
}

function localServiceHost(service: string): string {
  try {
    const url = new URL(service)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.host : ''
  } catch {
    return ''
  }
}

function hostHeaderOf(rule: IngressRule): string {
  return typeof rule.originRequest?.httpHostHeader === 'string' ? rule.originRequest.httpHostHeader : ''
}

function withHostHeader(rule: IngressRule, httpHostHeader: string): IngressRule {
  const originRequest = { ...rule.originRequest }
  if (httpHostHeader) originRequest.httpHostHeader = httpHostHeader
  else delete originRequest.httpHostHeader
  return Object.keys(originRequest).length ? { ...rule, originRequest } : { ...rule, originRequest: undefined }
}

function routeForService(service = 'http://localhost:3000'): IngressRule {
  const host = localServiceHost(service)
  return withHostHeader({ hostname: '', service }, host)
}

function App() {
  const [data, setData] = useState<BootstrapData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [view, setView] = useState<View>('tunnels')
  const [selected, setSelected] = useState<TunnelSummary | null>(null)
  const [creating, setCreating] = useState(false)
  const [search, setSearch] = useState('')

  const load = async (refresh = false) => {
    setLoading(true)
    setError('')
    try { setData(refresh ? await api.refresh() : await api.bootstrap()) }
    catch (caught) { setError(messageOf(caught)) }
    finally { setLoading(false) }
  }

  useEffect(() => {
    void load()
    const offState = api.onTunnelChanged((summary) => {
      setData((current) => current ? { ...current, tunnels: current.tunnels.map((item) => item.id === summary.id ? summary : item) } : current)
      setSelected((current) => current?.id === summary.id ? summary : current)
    })
    return offState
  }, [])

  if (loading && !data) return <Splash />
  if (!data?.settings.configured) {
    return <Onboarding install={data?.install} initialError={error} onComplete={setData} />
  }

  const attached = data.tunnels.filter((tunnel) => tunnel.attached)
  const available = data.tunnels.filter((tunnel) => !tunnel.attached)
  const list = (view === 'available' ? available : attached).filter((tunnel) =>
    tunnel.name.toLowerCase().includes(search.toLowerCase())
  )

  const runAction = async (action: () => Promise<void>) => {
    setError('')
    try { await action(); await load(true) }
    catch (caught) { setError(messageOf(caught)) }
  }

  return (
    <div className="app-shell">
      <Sidebar view={view} onView={setView} attached={attached.length} available={available.length} />
      <main className="main-area">
        <header className="topbar">
          <div className="topbar-title">
            <button className="mobile-menu" aria-label="Open navigation"><Menu size={19} /></button>
            <div>
              <h1>{view === 'available' ? 'Available tunnels' : view === 'settings' ? 'Settings' : view === 'activity' ? 'Activity' : 'Tunnels'}</h1>
              <p>{view === 'available' ? 'Cloud-managed tunnels not yet attached to this machine' : view === 'settings' ? 'Application and Cloudflare account configuration' : view === 'activity' ? 'Current connector state on this machine' : 'Cloudflare Tunnel connectors on this machine'}</p>
            </div>
          </div>
          <div className="top-actions">
            <button className="icon-button" onClick={() => void load(true)} title="Refresh"><RefreshCw size={17} className={loading ? 'spin' : ''} /></button>
            {view !== 'settings' && <button className="primary-button" onClick={() => setCreating(true)}><Plus size={17} /> Create tunnel</button>}
          </div>
        </header>

        {error && <div className="error-banner"><AlertTriangle size={17} /><span>{error}</span><button onClick={() => setError('')}><X size={15} /></button></div>}
        {data.apiError && <div className="warning-banner"><Unplug size={17} /><span>Cloudflare data may be stale: {data.apiError}</span></div>}

        {view === 'settings' ? (
          <SettingsView data={data} onSaved={(settings) => setData({ ...data, settings })} onReset={() => setData({ ...data, settings: { ...data.settings, configured: false } })} />
        ) : view === 'activity' ? (
          <ActivityView tunnels={attached} onSelect={setSelected} />
        ) : (
          <>
            <section className="content-section">
              <div className="section-toolbar">
                <div>
                  <h2>{view === 'available' ? 'Cloudflare account' : 'Managed on this machine'}</h2>
                  <p>{view === 'available' ? 'Attach a cloud-managed tunnel to run it here.' : `${attached.length} tunnel${attached.length === 1 ? '' : 's'} attached`}</p>
                </div>
                <label className="search-box"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search tunnels" /></label>
              </div>
              {list.length ? (
                <div className="tunnel-list">
                  <div className="list-heading"><span>Tunnel</span><span>Cloudflare</span><span>Local process</span><span>Auto-start</span><span /></div>
                  {list.map((tunnel) => (
                    <TunnelRow key={tunnel.id} tunnel={tunnel} onOpen={() => setSelected(tunnel)} onAction={(action) => void runAction(action)} />
                  ))}
                </div>
              ) : <EmptyState available={view === 'available'} onCreate={() => setCreating(true)} />}
            </section>
          </>
        )}
      </main>

      {creating && <CreateTunnelModal zones={data.zones.map((zone) => zone.name)} onClose={() => setCreating(false)} onCreated={async () => { setCreating(false); await load(true) }} />}
      {selected && <TunnelDrawer tunnel={selected} onClose={() => setSelected(null)} onChanged={() => load(true)} />}
    </div>
  )
}

function Splash() {
  return <div className="splash"><BrandMark /><LoaderCircle className="spin" size={22} /><span>Finding your tunnels…</span></div>
}

function BrandMark() {
  return <div className="brand-mark"><Cloud size={24} strokeWidth={2.3} /></div>
}

function Sidebar({ view, onView, attached, available }: { view: View; onView: (view: View) => void; attached: number; available: number }) {
  const items: Array<{ id: View; label: string; icon: typeof Cloud; count?: number }> = [
    { id: 'tunnels', label: 'Tunnels', icon: Network, count: attached },
    { id: 'available', label: 'Available', icon: CloudCog, count: available },
    { id: 'activity', label: 'Activity', icon: Activity },
    { id: 'settings', label: 'Settings', icon: Settings }
  ]
  return <aside className="sidebar">
    <div className="brand"><BrandMark /><div><strong>Cloudflare Tunnels</strong><span>Local manager</span></div></div>
    <nav>
      {items.map((item) => <button key={item.id} className={view === item.id ? 'active' : ''} onClick={() => onView(item.id)}><item.icon size={18} /><span>{item.label}</span>{item.count !== undefined && <b>{item.count}</b>}</button>)}
    </nav>
    <div className="sidebar-foot">
      <div className="connection-label"><i /><span>Cloudflare API connected</span></div>
      <span className="version">v0.1.0</span>
    </div>
  </aside>
}

function TunnelRow({ tunnel, onOpen, onAction }: { tunnel: TunnelSummary; onOpen: () => void; onAction: (action: () => Promise<void>) => void }) {
  const busy = ['starting', 'stopping', 'retrying'].includes(tunnel.localState)
  const toggle = async () => tunnel.attached
    ? tunnel.localState === 'running' ? api.stop(tunnel.id) : api.start(tunnel.id)
    : api.attach(tunnel.id)
  return <div className="tunnel-row" onDoubleClick={onOpen}>
    <div className="tunnel-name"><div className={`tunnel-glyph ${tunnel.localState === 'running' ? 'live' : ''}`}><Link2 size={19} /></div><div><strong>{tunnel.name}</strong><span className="mono">{tunnel.id.slice(0, 8)}…</span></div></div>
    <StatusPill value={tunnel.remoteState} />
    <div className="local-state"><span className={`state-dot ${tunnel.localState}`} />{tunnel.localState}</div>
    <Toggle checked={tunnel.autoStart} disabled={!tunnel.attached} onChange={(value) => onAction(() => api.setAutoStart(tunnel.id, value))} label={`Auto-start ${tunnel.name}`} />
    <div className="row-actions">
      <button className={tunnel.attached && tunnel.localState === 'running' ? 'stop-button' : 'start-button'} disabled={busy} onClick={() => onAction(toggle)}>
        {busy ? <LoaderCircle className="spin" size={15} /> : !tunnel.attached ? <Download size={15} /> : tunnel.localState === 'running' ? <CircleStop size={15} /> : <Play size={15} fill="currentColor" />}
        {!tunnel.attached ? 'Attach' : tunnel.localState === 'running' ? 'Stop' : 'Start'}
      </button>
      <button className="more-button" onClick={onOpen} aria-label={`Open ${tunnel.name}`}><ChevronRight size={18} /></button>
    </div>
  </div>
}

function StatusPill({ value }: { value: TunnelSummary['remoteState'] }) {
  return <span className={`status-pill ${value}`}><i />{value}</span>
}

function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange: (value: boolean) => void; disabled?: boolean; label: string }) {
  return <button role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={`toggle ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}><span /></button>
}

function EmptyState({ available, onCreate }: { available: boolean; onCreate: () => void }) {
  return <div className="empty-state"><div className="empty-illustration"><Cloud size={30} /><Plus size={16} /></div><h3>{available ? 'No more tunnels to attach' : 'Create your first tunnel'}</h3><p>{available ? 'Every supported cloud-managed tunnel is already attached.' : 'Connect a local service without opening an inbound port.'}</p>{!available && <button className="primary-button" onClick={onCreate}><Plus size={16} /> Create tunnel</button>}</div>
}

function ActivityView({ tunnels, onSelect }: { tunnels: TunnelSummary[]; onSelect: (tunnel: TunnelSummary) => void }) {
  return <section className="content-section activity-page"><div className="section-toolbar"><div><h2>Connector activity</h2><p>Live and recent state across this machine</p></div></div><div className="timeline">
    {tunnels.map((tunnel) => <button key={tunnel.id} onClick={() => onSelect(tunnel)}><span className={`timeline-node ${tunnel.localState}`} /><div><strong>{tunnel.name}</strong><p>{tunnel.localState === 'running' ? `Connected to Cloudflare with ${tunnel.connectorCount} active connector${tunnel.connectorCount === 1 ? '' : 's'}.` : `Local connector is ${tunnel.localState}.`}</p><span>{tunnel.remoteState} · {tunnel.id.slice(0, 8)}</span></div><ChevronRight size={18} /></button>)}
  </div></section>
}

function Onboarding({ install, initialError, onComplete }: { install?: CloudflaredInstall; initialError: string; onComplete: (data: BootstrapData) => void }) {
  const [step, setStep] = useState(1)
  const [detected, setDetected] = useState<CloudflaredInstall | undefined>(install)
  const [form, setForm] = useState({ accountId: '', apiToken: '', cloudflaredPath: install?.path ?? '', launchAtLogin: true })
  const [error, setError] = useState(initialError)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<SetupProgress | null>(null)
  const [logNotice, setLogNotice] = useState('')

  useEffect(() => { if (!detected) void api.locateCloudflared().then((value) => { setDetected(value); if (value.path) setForm((current) => ({ ...current, cloudflaredPath: value.path! })) }) }, [])
  useEffect(() => api.onSetupProgress(setProgress), [])
  const choose = async () => { const value = await api.chooseCloudflared(); if (value) { setDetected(value); if (value.path) setForm({ ...form, cloudflaredPath: value.path }) } }
  const submit = async () => {
    setBusy(true); setError(''); setProgress({ stage: 'runtime', message: 'Starting secure connection…', timestamp: new Date().toISOString() })
    try { onComplete(await api.configure(form)) }
    catch (caught) { setError(messageOf(caught)) }
    finally { setBusy(false) }
  }
  return <div className="onboarding"><div className="onboard-card">
    <div className="onboard-brand"><BrandMark /><span>Cloudflare Tunnel Manager</span></div>
    <div className="stepper"><span className={step >= 1 ? 'active' : ''}>1</span><i /><span className={step >= 2 ? 'active' : ''}>2</span><i /><span className={step >= 3 ? 'active' : ''}>3</span></div>
    {step === 1 && <div className="onboard-content"><h1>Set up Tunnel Manager</h1><p>Connect your Cloudflare account and select the local cloudflared executable. You can then attach, start, and stop tunnels from this machine.</p><button className="primary-button wide" onClick={() => setStep(2)}>Continue <ChevronRight size={17} /></button></div>}
    {step === 2 && <div className="onboard-content"><button className="text-button back" onClick={() => setStep(1)}><ArrowLeft size={15} /> Back</button><span className="eyebrow">LOCAL RUNTIME</span><h2>Find cloudflared</h2><p>The app uses your existing installation. It will never replace or update it.</p><div className={`detected-box ${detected?.found ? 'success' : 'missing'}`}><SquareTerminal size={23} /><div><strong>{detected?.found ? 'cloudflared detected' : 'cloudflared not found'}</strong><span className="mono">{detected?.path ?? 'Choose the executable manually'}</span>{detected?.version && <b>v{detected.version}</b>}</div>{detected?.found && <Check size={18} />}</div><button className="secondary-button wide" onClick={() => void choose()}>Choose another executable</button><button className="primary-button wide" disabled={!detected?.found} onClick={() => setStep(3)}>Continue <ChevronRight size={17} /></button></div>}
    {step === 3 && <div className="onboard-content"><button className="text-button back" onClick={() => setStep(2)}><ArrowLeft size={15} /> Back</button><span className="eyebrow">CLOUDFLARE ACCESS</span><h2>Connect your account</h2><p>Use a token scoped to Tunnel Write, Zone Read, and DNS Write.</p>{error && <div className="inline-error"><AlertTriangle size={16} />{error}</div>}<label className="field"><span>Account ID</span><input value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })} placeholder="32-character account ID" /></label><label className="field"><span>API token</span><input type="password" value={form.apiToken} onChange={(e) => setForm({ ...form, apiToken: e.target.value })} placeholder="Paste your least-privilege token" /></label><label className="check-row"><input type="checkbox" checked={form.launchAtLogin} onChange={(e) => setForm({ ...form, launchAtLogin: e.target.checked })} /><span><strong>Launch at login</strong><small>Only tunnels marked Auto-start will run.</small></span></label><button className="primary-button wide" disabled={busy || !form.accountId || !form.apiToken} onClick={() => void submit()}>{busy ? <LoaderCircle className="spin" size={17} /> : <ShieldCheck size={17} />} Verify and connect</button>{busy && progress && <div className="setup-progress"><span><LoaderCircle className="spin" size={13} />{progress.message}</span><small>Network requests time out after 15 seconds.</small></div>}<button className="diagnostic-link" onClick={async () => { const log = await api.getNetworkLog(); await navigator.clipboard.writeText(log.content || 'No network requests logged yet.'); setLogNotice(`Copied ${log.path}`) }}><SquareTerminal size={14} /> Copy network diagnostics</button>{logNotice && <span className="log-notice">{logNotice}</span>}</div>}
  </div></div>
}

function CreateTunnelModal({ zones, onClose, onCreated }: { zones: string[]; onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState('')
  const [rules, setRules] = useState<IngressRule[]>([routeForService()])
  const [start, setStart] = useState(true)
  const [autoStart, setAutoStart] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const updateRule = (index: number, patch: Partial<IngressRule>) => setRules(rules.map((rule, current) => current === index ? { ...rule, ...patch } : rule))
  const updateService = (index: number, service: string) => setRules(rules.map((rule, current) => {
    if (current !== index) return rule
    const previousDefaultHost = localServiceHost(rule.service)
    const currentHostHeader = hostHeaderOf(rule)
    const nextDefaultHost = localServiceHost(service)
    const nextRule = { ...rule, service }
    return currentHostHeader && currentHostHeader !== previousDefaultHost
      ? nextRule
      : withHostHeader(nextRule, nextDefaultHost)
  }))
  const submit = async () => {
    setBusy(true); setError('')
    try { await api.createTunnel({ name, rules: rules as Required<Pick<IngressRule, 'hostname' | 'service'>>[], startAfterCreate: start, autoStart }); onCreated() }
    catch (caught) { setError(messageOf(caught)); setBusy(false) }
  }
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><div className="modal create-modal"><div className="modal-header"><div><span className="eyebrow">NEW CONNECTOR</span><h2>Create a tunnel</h2><p>Publish one or more services through Cloudflare.</p></div><button className="icon-button" onClick={onClose}><X size={18} /></button></div><div className="modal-body">
    {error && <div className="inline-error"><AlertTriangle size={16} />{error}</div>}
    <label className="field"><span>Tunnel name</span><input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. studio-services" /></label>
    <div className="form-section"><div className="form-section-title"><div><strong>Public hostnames</strong><span>Each hostname maps to a service on this machine.</span></div><button className="text-button" onClick={() => setRules([...rules, routeForService()])}><Plus size={15} /> Add route</button></div>
      {rules.map((rule, index) => <div className="route-editor" key={index}><span className="route-number">{index + 1}</span><label className="field"><span>Hostname</span><input value={rule.hostname ?? ''} onChange={(e) => updateRule(index, { hostname: e.target.value })} placeholder={zones[0] ? `app.${zones[0]}` : 'app.example.com'} /></label><span className="route-arrow">→</span><label className="field"><span>Local service</span><input className="mono" value={rule.service} onChange={(e) => updateService(index, e.target.value)} placeholder="http://localhost:3000" /></label><label className="field host-header-field"><span>Host header</span><input className="mono" value={hostHeaderOf(rule)} onChange={(e) => updateRule(index, withHostHeader(rule, e.target.value))} placeholder={localServiceHost(rule.service) || 'localhost:3000'} /></label>{rules.length > 1 && <button className="remove-route" onClick={() => setRules(rules.filter((_, current) => current !== index))}><X size={16} /></button>}</div>)}
    </div>
    <div className="option-stack"><label className="check-row"><input type="checkbox" checked={start} onChange={(e) => setStart(e.target.checked)} /><span><strong>Start after creation</strong><small>Launch the connector as soon as DNS and configuration are ready.</small></span></label><label className="check-row"><input type="checkbox" checked={autoStart} onChange={(e) => setAutoStart(e.target.checked)} /><span><strong>Auto-start at login</strong><small>Starts when the tray app launches at user login.</small></span></label></div>
  </div><div className="modal-footer"><button className="secondary-button" onClick={onClose}>Cancel</button><button className="primary-button" disabled={busy || !name || rules.some((rule) => !rule.hostname || !rule.service)} onClick={() => void submit()}>{busy ? <LoaderCircle className="spin" size={17} /> : <Plus size={17} />} Create tunnel</button></div></div></div>
}

function TunnelDrawer({ tunnel, onClose, onChanged }: { tunnel: TunnelSummary; onClose: () => void; onChanged: () => Promise<void> }) {
  const [config, setConfig] = useState<TunnelConfiguration | null>(null)
  const [draftRules, setDraftRules] = useState<IngressRule[]>([])
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [error, setError] = useState('')
  const [tab, setTab] = useState<'routes' | 'logs'>('routes')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (tunnel.attached || tunnel.configSource === 'cloudflare') void api.getConfiguration(tunnel.id).then((value) => {
      setConfig(value)
      setDraftRules(value.ingress.filter((rule) => rule.hostname))
    }).catch((caught) => setError(messageOf(caught)))
    void api.getLogs(tunnel.id).then(setLogs)
    return api.onLog((entry) => { if (entry.tunnelId === tunnel.id) setLogs((current) => [...current.slice(-999), entry]) })
  }, [tunnel.id])
  const action = async () => { setBusy(true); setError(''); try { if (!tunnel.attached) await api.attach(tunnel.id); else if (tunnel.localState === 'running') await api.stop(tunnel.id); else await api.start(tunnel.id); await onChanged() } catch (caught) { setError(messageOf(caught)) } finally { setBusy(false) } }
  const updateDraftHostHeader = (index: number, httpHostHeader: string) => setDraftRules(draftRules.map((rule, current) => current === index ? withHostHeader(rule, httpHostHeader) : rule))
  const routesChanged = config ? JSON.stringify(draftRules) !== JSON.stringify(config.ingress.filter((rule) => rule.hostname)) : false
  const saveRoutes = async () => {
    if (!config) return
    setBusy(true); setError('')
    try {
      const updated = await api.updateConfiguration({
        tunnelId: tunnel.id,
        rules: draftRules as Required<Pick<IngressRule, 'hostname' | 'service'>>[],
        previousVersion: config.version
      })
      setConfig(updated)
      setDraftRules(updated.ingress.filter((rule) => rule.hostname))
      await onChanged()
    } catch (caught) { setError(messageOf(caught)) }
    finally { setBusy(false) }
  }
  return <div className="drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><aside className="drawer"><div className="drawer-head"><button className="icon-button" onClick={onClose}><X size={18} /></button><div className="drawer-title"><div className={`tunnel-glyph ${tunnel.localState === 'running' ? 'live' : ''}`}><Link2 size={20} /></div><div><span className="eyebrow">TUNNEL DETAILS</span><h2>{tunnel.name}</h2></div></div><button className="more-button"><MoreHorizontal size={19} /></button></div>
    <div className="drawer-body">{error && <div className="inline-error"><AlertTriangle size={16} />{error}</div>}<div className="detail-status"><div><span>Cloudflare</span><StatusPill value={tunnel.remoteState} /></div><div><span>Local process</span><strong className="local-state"><i className={`state-dot ${tunnel.localState}`} />{tunnel.localState}</strong></div><div><span>Connectors</span><strong>{tunnel.connectorCount}</strong></div></div>
      {tunnel.connectorCount > 0 && tunnel.localState !== 'running' && <div className="replica-note"><AlertTriangle size={17} /><div><strong>This tunnel has another active connector</strong><span>Starting it here creates a replica. Cloudflare may route traffic to either machine.</span></div></div>}
      <div className="tabs"><button className={tab === 'routes' ? 'active' : ''} onClick={() => setTab('routes')}>Routes</button><button className={tab === 'logs' ? 'active' : ''} onClick={() => setTab('logs')}>Session logs <b>{logs.length}</b></button></div>
      {tab === 'routes' ? <div className="routes-list">{config ? draftRules.map((rule, index) => <div className="route-card editable" key={`${rule.hostname}-${index}`}><div className="route-icon"><ArrowUpRight size={18} /></div><div><strong>{rule.hostname}</strong><span className="mono">{rule.service}</span>{rule.path && <small>Path: {rule.path}</small>}<label className="field compact-field"><span>Host header</span><input className="mono" value={hostHeaderOf(rule)} onChange={(event) => updateDraftHostHeader(index, event.target.value)} placeholder={localServiceHost(rule.service) || 'localhost:3000'} /></label></div></div>) : <div className="loading-line"><LoaderCircle className="spin" size={18} /> Loading configuration…</div>}{config && !draftRules.length && <p className="muted">No public hostnames configured.</p>}{config && draftRules.length > 0 && <div className="routes-actions"><button className="secondary-button" disabled={!routesChanged || busy} onClick={() => setDraftRules(config.ingress.filter((rule) => rule.hostname))}>Reset</button><button className="primary-button" disabled={!routesChanged || busy} onClick={() => void saveRoutes()}>{busy ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />} Save routes</button></div>}</div> : <LogViewer logs={logs} />}
      <div className="info-grid"><div><span>Tunnel ID</span><code>{tunnel.id}</code><button onClick={() => void navigator.clipboard.writeText(tunnel.id)}><Copy size={14} /></button></div><div><span>Configuration</span><strong>{tunnel.configSource === 'cloudflare' ? 'Cloud-managed' : 'Local'}</strong></div><div><span>Auto-start</span><strong>{tunnel.autoStart ? 'Enabled' : 'Disabled'}</strong></div></div>
    </div><div className="drawer-footer"><button className="danger-text" disabled={!tunnel.attached} onClick={async () => { if (confirm('Detach this tunnel from this machine? Cloudflare resources will not be deleted.')) { await api.detach(tunnel.id); onClose(); await onChanged() } }}><Trash2 size={15} /> Detach</button><button className={tunnel.localState === 'running' ? 'stop-button large' : 'primary-button'} disabled={busy} onClick={() => void action()}>{busy ? <LoaderCircle className="spin" size={17} /> : !tunnel.attached ? <Download size={17} /> : tunnel.localState === 'running' ? <CircleStop size={17} /> : <Play size={17} fill="currentColor" />}{!tunnel.attached ? 'Attach here' : tunnel.localState === 'running' ? 'Stop connector' : 'Start connector'}</button></div>
  </aside></div>
}

function LogViewer({ logs }: { logs: LogEntry[] }) {
  return <div className="log-viewer">{logs.length ? logs.map((entry) => <div key={entry.id}><time>{new Date(entry.timestamp).toLocaleTimeString([], { hour12: false })}</time><span className={`log-level ${entry.level}`}>{entry.level.slice(0, 3).toUpperCase()}</span><p>{entry.message}</p></div>) : <div className="log-empty"><SquareTerminal size={24} /><span>No logs for this session yet.</span></div>}</div>
}

function SettingsView({ data, onSaved, onReset }: { data: BootstrapData; onSaved: (settings: BootstrapData['settings']) => void; onReset: () => void }) {
  const [path, setPath] = useState(data.settings.cloudflaredPath)
  const [launch, setLaunch] = useState(data.settings.launchAtLogin)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const choose = async () => { const install = await api.chooseCloudflared(); if (install?.path) setPath(install.path) }
  const save = async () => { setError(''); try { onSaved(await api.updateSettings({ cloudflaredPath: path, launchAtLogin: launch })); setSaved(true); setTimeout(() => setSaved(false), 1800) } catch (caught) { setError(messageOf(caught)) } }
  return <section className="settings-page"><div className="settings-card"><div className="settings-heading"><div className="settings-icon"><SquareTerminal size={20} /></div><div><h2>Local runtime</h2><p>Choose the cloudflared executable used for new processes.</p></div></div>{error && <div className="inline-error"><AlertTriangle size={16} />{error}</div>}<label className="field"><span>Executable path</span><div className="input-action"><input className="mono" value={path} onChange={(e) => setPath(e.target.value)} /><button onClick={() => void choose()}>Choose…</button></div></label><div className="version-detail"><Check size={15} /><span>Detected version {data.install.version}</span></div></div>
    <div className="settings-card"><div className="settings-heading"><div className="settings-icon"><Zap size={20} /></div><div><h2>Startup</h2><p>Control when the tray app becomes available.</p></div></div><div className="setting-row"><div><strong>Launch at user login</strong><span>Only tunnels individually marked Auto-start will run.</span></div><Toggle checked={launch} onChange={setLaunch} label="Launch at login" /></div></div>
    <div className="settings-card"><div className="settings-heading"><div className="settings-icon"><ShieldCheck size={20} /></div><div><h2>Cloudflare account</h2><p>Your token is encrypted using the operating system credential service.</p></div></div><div className="account-detail"><div><span>Account ID</span><code>{data.settings.accountId}</code></div><div><span>API token</span><strong>••••••••••••••••</strong><b><ShieldCheck size={14} /> Encrypted</b></div></div><button className="danger-text reset-button" onClick={async () => { if (confirm('Stop all connectors and remove local credentials? Cloudflare resources will remain untouched.')) { await api.clearCredentials(); onReset() } }}><Trash2 size={15} /> Disconnect account and erase local data</button></div>
    <div className="settings-actions"><button className="primary-button" onClick={() => void save()}>{saved ? <Check size={17} /> : null}{saved ? 'Saved' : 'Save settings'}</button></div>
  </section>
}

export default App

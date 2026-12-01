import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, CheckCircle2, CircleAlert, LoaderCircle, RefreshCw, X } from 'lucide-react'
import type { DesktopBridge, UpdateState } from '../../../desktop/src/bridge-types'
import './desktop-updates.css'

type Action = 'check' | 'download' | 'install'

const titles: Record<UpdateState['status'], string> = {
  idle: '检查更新',
  checking: '正在检查更新',
  available: '发现新版本',
  'not-available': '已是最新版本',
  downloading: '正在下载更新',
  downloaded: '更新已就绪',
  error: '更新遇到问题',
}

const versionLabel = (version: string) => version.startsWith('v') ? version : 'v' + version
const errorText = (reason: unknown) => reason instanceof Error ? reason.message : '更新请求失败，请重试。'

function UpdateDialog({ state, pending, error, close, act }: {
  state: UpdateState | null; pending: Action | null; error: string; close: () => void; act: (action: Action) => void
}) {
  const element = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = element.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  const status = state?.status ?? 'idle'
  const checking = status === 'checking' || pending === 'check'
  const downloading = status === 'downloading' || pending === 'download'
  const installing = pending === 'install'
  const hasRelease = ['available', 'downloading', 'downloaded'].includes(status)
  const progress = Math.min(100, Math.max(0, Math.round(state?.progress ?? 0)))
  const Icon = checking || installing ? LoaderCircle : status === 'error' || error ? CircleAlert
    : status === 'not-available' || status === 'downloaded' ? CheckCircle2 : ArrowDownToLine
  const title = installing ? '正在重启工作台' : checking ? titles.checking : error ? titles.error : titles[status]
  const message = error || (!checking && status === 'error' ? state?.message || '无法完成更新，请重试。' : '')
  return <dialog ref={element} className="desktop-update-dialog" aria-labelledby="desktop-update-title"
    onCancel={event => { event.preventDefault(); close() }}>
    <header className="desktop-update-heading">
      <span className="desktop-update-icon"><Icon size={22} className={checking || installing ? 'du-spin' : undefined} aria-hidden="true" /></span>
      <div>
        <h2 id="desktop-update-title" aria-live="polite">{title}{hasRelease && state?.version && ' ' + versionLabel(state.version)}</h2>
        {state?.currentVersion && <p>当前版本 {versionLabel(state.currentVersion)}</p>}
      </div>
      <button type="button" className="desktop-update-close" onClick={close} aria-label="关闭更新窗口"><X size={18} aria-hidden="true" /></button>
    </header>
    {hasRelease && <section className="desktop-update-notes" aria-labelledby="desktop-update-notes-title">
      <h3 id="desktop-update-notes-title">更新说明</h3>
      <p>{state?.releaseNotes.trim() || '此版本未提供更新说明。'}</p>
    </section>}
    {downloading && <div className="desktop-update-progress">
      <label htmlFor="desktop-update-progress">下载进度 <b>{progress}%</b></label>
      <progress id="desktop-update-progress" value={progress} max={100} />
    </div>}
    {status === 'downloaded' && !installing && <p className="desktop-update-detail">更新已下载，重启工作台后即可安装。</p>}
    {message && <p className="desktop-update-error" role="alert">{message}</p>}
    <div className="desktop-update-actions">
      <button type="button" onClick={close}>
        {downloading ? '后台下载' : status === 'available' || status === 'downloaded' ? '稍后' : '关闭'}
      </button>
      {!checking && !downloading && !installing && (status !== 'not-available' || error) && <button className="du-primary" type="button"
        onClick={() => act(status === 'available' ? 'download' : status === 'downloaded' ? 'install' : 'check')}>
        {status === 'available' ? '下载更新' : status === 'downloaded' ? '重启并安装' : status === 'error' || error ? '重新检查' : '检查更新'}
      </button>}
    </div>
  </dialog>
}

export default function DesktopUpdates({ bridge }: { bridge: DesktopBridge }) {
  const [state, setState] = useState<UpdateState | null>(null)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState<Action | null>(null)
  const action = useRef<Action | null>(null)
  const latest = useRef(-1)
  const prompted = useRef('')

  const receive = useCallback((next: UpdateState) => {
    if (next.revision <= latest.current) return
    latest.current = next.revision
    setState(next)
    setError('')
    if (next.status === 'available' || next.status === 'downloaded') {
      const prompt = next.status + '/' + next.version
      if (prompt !== prompted.current) {
        prompted.current = prompt
        setOpen(true)
      }
    }
  }, [])

  useEffect(() => {
    let active = true
    const unsubscribe = bridge.onUpdateState(receive)
    bridge.getUpdateState().then(next => { if (active) receive(next) })
      .catch(reason => { if (active && latest.current < 0) setError(errorText(reason)) })
    return () => { active = false; unsubscribe() }
  }, [bridge, receive])

  async function act(next: Action) {
    if (action.current) return
    action.current = next
    setPending(next)
    setError('')
    try {
      if (next === 'check') receive(await bridge.checkForUpdates())
      else if (next === 'download') receive(await bridge.downloadUpdate())
      else await bridge.quitAndInstall()
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      action.current = null
      setPending(null)
    }
  }

  const status = state?.status ?? 'idle'
  const label = status === 'available' ? '查看新版本' : status === 'downloaded' ? '重启以更新'
    : status === 'downloading' ? '下载进度 ' + Math.round(state?.progress ?? 0) + '%' : status === 'checking' ? '正在检查更新' : '检查更新'
  function show() {
    setOpen(true)
    if (status === 'idle' || status === 'not-available' || status === 'error') void act('check')
  }
  return <>
    <button type="button" className="desktop-update-entry" onClick={show} aria-label={label} title={label} aria-haspopup="dialog">
      <span className="desktop-update-entry-icon"><RefreshCw size={17} aria-hidden="true" />
        {(status === 'available' || status === 'downloaded') && <i aria-hidden="true" />}</span>
      <span className="desktop-update-entry-label"><strong>{label}</strong>
        <span>{state?.currentVersion ? '桌面版 ' + versionLabel(state.currentVersion) : '桌面版'}</span>
      </span>
    </button>
    {open && <UpdateDialog state={state} pending={pending} error={error} close={() => setOpen(false)} act={act} />}
  </>
}

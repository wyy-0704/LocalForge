import { useEffect, useState } from 'react'
import type { HealthResponse } from '@localforge/contracts'
import { ChevronRight, HardDrive, Moon, PanelLeft, Sun } from 'lucide-react'
import { useToast } from './components/Toast'
import DesktopUpdates from './components/DesktopUpdates'
import ImageStudio from './pages/ImageStudio'
import PdfStudio from './pages/PdfStudio'
import MediaStudio from './pages/MediaStudio'
import HistoryCenter from './pages/HistoryCenter'
import { readWorkspace, workspaceIds, workspaces } from './workspaces'

const pages = { image: ImageStudio, pdf: PdfStudio, media: MediaStudio, history: HistoryCenter }

function LocalService() {
  const [status, setStatus] = useState<'checking' | 'ready' | 'offline'>('checking')
  useEffect(() => {
    const controller = new AbortController()
    let checking = false
    let nextCheck: number | undefined
    async function check() {
      if (checking) return
      checking = true
      window.clearTimeout(nextCheck)
      let delay = 2000
      try {
        const response = await fetch('/api/health', { signal: controller.signal, cache: 'no-store' })
        const info: HealthResponse | null = response.ok ? await response.json() : null
        const ready = info?.status === 'ok'
        if (!controller.signal.aborted) setStatus(ready ? 'ready' : 'offline')
        if (ready) delay = 20000
      } catch {
        if (!controller.signal.aborted) setStatus('offline')
      } finally {
        checking = false
        if (!controller.signal.aborted) nextCheck = window.setTimeout(check, delay)
      }
    }
    void check()
    window.addEventListener('focus', check)
    return () => {
      controller.abort()
      window.clearTimeout(nextCheck)
      window.removeEventListener('focus', check)
    }
  }, [])
  const label = { checking: '正在连接', ready: '已连接', offline: '未连接' }[status]
  return <div className={`service service--${status}`} title={`本地服务${label}`}>
    <div className="service-icon"><HardDrive size={18} aria-hidden="true" /></div>
    <div className="service-label"><strong>本地服务</strong><span><i aria-hidden="true" />{label}</span></div>
  </div>
}

export default function App() {
  const [active, setActive] = useState(readWorkspace)
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
  const notify = useToast()
  const Page = pages[active]

  useEffect(() => {
    const selectWorkspace = () => setActive(readWorkspace())
    const syncTheme = (event: StorageEvent) => {
      if (event.key !== 'localforge.theme' && event.key !== null) return
      const next = event.newValue === 'dark' ? 'dark' : 'light'
      document.documentElement.dataset.theme = next
      setTheme(next)
    }
    window.addEventListener('hashchange', selectWorkspace)
    window.addEventListener('storage', syncTheme)
    return () => {
      window.removeEventListener('hashchange', selectWorkspace)
      window.removeEventListener('storage', syncTheme)
    }
  }, [])

  useEffect(() => {
    document.title = `${workspaces[active].title} · LocalForge 本地全能媒体与文档工作台`
  }, [active])

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark'
    setTheme(next)
    document.documentElement.dataset.theme = next
    try {
      localStorage.setItem('localforge.theme', next)
    } catch {
      notify('主题已切换，浏览器未能保存此次设置', 'info')
      return
    }
    notify(`已切换至${next === 'dark' ? '深' : '浅'}色模式`, 'success')
  }

  const ThemeIcon = theme === 'dark' ? Sun : Moon
  const themeAction = theme === 'dark' ? '切换至浅色模式' : '切换至深色模式'
  return <div className="app-shell">
    <aside className="sidebar" aria-label="工作台侧栏">
      <div className="brand">
        <img src={`${import.meta.env.BASE_URL}localforge.svg`} alt="" width="42" height="42" />
        <div className="brand-type"><b>LocalForge</b><span>本地媒体与文档工作台</span></div>
      </div>
      <div className="nav-area">
        <p className="nav-label">工作空间</p>
        <nav aria-label="工作空间">
          {workspaceIds.map(id => {
            const { title, icon: Icon } = workspaces[id]
            return <a className={`nav-link${id === active ? ' active' : ''}`} key={id}
              href={`#/${id}`} aria-label={title} title={title} aria-current={id === active ? 'page' : undefined}>
              <Icon size={20} aria-hidden="true" /><span>{title}</span>
              {id === active && <i className="active-mark" aria-hidden="true" />}
            </a>
          })}
        </nav>
      </div>
      <div className="sidebar-bottom">
        {window.localforgeDesktop && <DesktopUpdates bridge={window.localforgeDesktop} />}
        <LocalService />
      </div>
    </aside>
    <div className="main-column">
      <header className="topbar">
        <div className="breadcrumb" aria-label={`工作台 / ${workspaces[active].title}`}>
          <PanelLeft size={17} strokeWidth={1.65} aria-hidden="true" />
          <span>工作台</span><ChevronRight size={14} aria-hidden="true" /><strong>{workspaces[active].title}</strong>
        </div>
        <button className="theme-button" type="button" onClick={toggleTheme} aria-label={themeAction} title={themeAction}>
          <ThemeIcon size={16} /><span>{theme === 'dark' ? '浅色模式' : '深色模式'}</span>
        </button>
      </header>
      <main className="main-content"><Page /></main>
    </div>
  </div>
}

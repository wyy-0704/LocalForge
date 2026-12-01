import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, FileText, FolderSearch, History, Image, Search, Trash2, Video } from 'lucide-react'
import type { TaskModule, TaskStatus } from '@localforge/contracts'
import { apiRoot, formatBytes, useResource, type HistoryPage, type HistoryTask } from './api'

const pageSize = 20
const moduleLabels = { image: '图片', pdf: 'PDF', media: '音视频' }
const moduleIcons = { image: Image, pdf: FileText, media: Video }
const statusLabels: Record<TaskStatus, string> = {
  queued: '排队中', running: '处理中', success: '成功', failed: '失败', cancelled: '已取消',
}
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
})
const percentFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })

function formatDuration(ms: number | null) {
  if (ms === null) return '—'
  if (ms < 1000) return `${ms} 毫秒`
  if (ms < 60000) return `${Number((ms / 1000).toFixed(2))} 秒`
  return `${Math.floor(ms / 60000)} 分 ${Math.floor(ms % 60000 / 1000)} 秒`
}

function TaskRow({ task, onDelete }: { task: HistoryTask; onDelete: (task: HistoryTask) => void }) {
  const Icon = moduleIcons[task.module]
  return <tr>
    <td className="hc-file-cell"><div className="hc-file">
      <span className={`hc-file-icon hc-file-icon--${task.module}`}><Icon size={17} aria-hidden="true" /></span>
      <div><strong title={task.filename}>{task.filename}</strong><small>{moduleLabels[task.module]}</small></div>
    </div></td>
    <td data-label="状态"><span className={`hc-status hc-status--${task.status}`}>{statusLabels[task.status]}</span></td>
    <td data-label="原始体积">{formatBytes(task.inputSize)}</td>
    <td data-label="输出体积">{formatBytes(task.outputSize)}</td>
    <td data-label="节省率">{task.savingsPercent === null ? '—' : `${percentFormat.format(task.savingsPercent)}%`}</td>
    <td data-label="耗时">{formatDuration(task.durationMs)}</td>
    <td data-label="时间"><time dateTime={task.createdAt}>{dateFormat.format(new Date(task.createdAt))}</time></td>
    <td className="hc-actions-cell"><div className="hc-row-actions">
      {task.downloadable
        ? <a className="hc-icon-button" href={`${apiRoot}/tasks/${encodeURIComponent(task.id)}/download`} download
            aria-label={`重新下载 ${task.filename}`} title="重新下载"><Download size={16} /></a>
        : <button type="button" className="hc-icon-button" disabled aria-label="无可下载文件" title="无可下载文件"><Download size={16} /></button>}
      <button className="hc-icon-button hc-remove" type="button" disabled={!task.deletable} onClick={() => onDelete(task)}
        aria-label={`删除 ${task.filename}`} title={task.deletable ? '删除记录' : '任务结束后可删除'}><Trash2 size={16} /></button>
    </div></td>
  </tr>
}

interface Props {
  revision: number
  onDelete: (task: HistoryTask) => void
  onRefresh: () => void
}

export default function TaskList({ revision, onDelete, onRefresh }: Props) {
  const [draft, setDraft] = useState('')
  const [search, setSearch] = useState('')
  const [module, setModule] = useState<TaskModule | ''>('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (search !== draft.trim()) {
        setSearch(draft.trim())
        setPage(1)
      }
    }, 200)
    return () => window.clearTimeout(timer)
  }, [draft, search])
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
  if (module) params.set('module', module)
  if (status) params.set('status', status)
  if (search) params.set('search', search)
  const { data, error } = useResource<HistoryPage>(`/tasks?${params}`, revision)
  const pages = data && Math.max(1, Math.ceil(data.total / pageSize))
  useEffect(() => {
    if (pages && page > pages) setPage(pages)
  }, [pages, page])
  const filtered = Boolean(draft || module || status)
  function reset() {
    setDraft('')
    setSearch('')
    setModule('')
    setStatus('')
    setPage(1)
  }
  return <section className="workspace-card hc-panel" aria-labelledby="hc-records">
    <header className="hc-panel-header">
      <h2 id="hc-records"><History size={19} aria-hidden="true" />任务记录</h2>
      {data && <span className="hc-note" aria-live="polite">共 {data.total} 条</span>}
    </header>
    <div className="hc-filters" role="group" aria-label="筛选历史任务">
      <label className="hc-search"><Search size={16} aria-hidden="true" />
        <input type="search" aria-label="按文件名搜索" placeholder="按文件名搜索" value={draft}
          onChange={event => setDraft(event.target.value)} />
      </label>
      <select aria-label="筛选模块" value={module} onChange={event => { setModule(event.target.value as TaskModule | ''); setPage(1) }}>
        <option value="">全部模块</option>{Object.entries(moduleLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      <select aria-label="筛选状态" value={status} onChange={event => { setStatus(event.target.value); setPage(1) }}>
        <option value="">全部状态</option><option value="success">成功</option><option value="failed">失败</option>
      </select>
      {filtered && <button type="button" className="hc-text-button" onClick={reset}>重置筛选</button>}
    </div>
    {data?.items.length ? <>
      <div className="hc-table-wrap"><table className="hc-table" aria-label="任务记录">
        <thead><tr>{['文件名 / 模块', '状态', '原始体积', '输出体积', '节省率', '耗时', '时间', '操作'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{data.items.map(task => <TaskRow key={task.id} task={task} onDelete={onDelete} />)}</tbody>
      </table></div>
      <div className="hc-pagination">
        <span>第 {page} / {pages} 页</span>
        <button type="button" className="hc-icon-button" aria-label="上一页" title="上一页" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={18} /></button>
        <button type="button" className="hc-icon-button" aria-label="下一页" title="下一页" disabled={!pages || page >= pages} onClick={() => setPage(page + 1)}><ChevronRight size={18} /></button>
      </div>
    </> : <div className="hc-empty" role={error ? 'alert' : 'status'}>
      <FolderSearch size={28} strokeWidth={1.5} aria-hidden="true" />
      <strong>{error ? '读取任务失败' : !data ? '正在读取任务…' : filtered ? '没有匹配的任务' : '暂无任务记录'}</strong>
      <span>{error || (data && (filtered ? '可以调整文件名、模块或状态。' : '图片、PDF 和音视频工坊的处理记录会显示在这里。'))}</span>
      {error && <button type="button" className="hc-text-button" onClick={onRefresh}>重试</button>}
    </div>}
  </section>
}

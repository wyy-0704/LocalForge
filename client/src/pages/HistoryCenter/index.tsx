import { useEffect, useRef, useState } from 'react'
import { RefreshCw, Trash2 } from 'lucide-react'
import { useToast } from '../../components/Toast'
import TaskList from './TaskList'
import CachePanel, { type ClearMode } from './CachePanel'
import { formatBytes, request, type FileUsage, type HistoryTask } from './api'
import './history.css'

type Action = { kind: 'delete'; task: HistoryTask } | { kind: 'clear'; mode: ClearMode; days: number }

function Confirmation({ action, onClose, onChanged }: {
  action: Action
  onClose: () => void
  onChanged: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [error, setError] = useState('')
  const notify = useToast()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  const title = action.kind === 'delete' ? '删除任务记录' : action.mode === 'all' ? '清理全部缓存' : '清理过期缓存'
  const description = action.kind === 'delete'
    ? `将删除「${action.task.filename}」的历史记录及对应输出文件。`
    : `${action.mode === 'all' ? '将删除上传和输出目录中的全部缓存文件' : `将删除上传和输出目录中最后修改已满 ${action.days} 天的缓存文件`}。已清理的输出文件无法再次下载。`
  async function confirm() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      if (action.kind === 'delete') {
        await request(`/tasks/${encodeURIComponent(action.task.id)}`, { method: 'DELETE' })
        notify('已删除任务记录', 'success')
      } else {
        const response = await request('/cache/clear', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: action.mode, confirmed: true }),
        })
        const { removed }: { removed: FileUsage } = await response.json()
        notify(`已清理 ${removed.files} 个文件，释放 ${formatBytes(removed.bytes)}`, 'success')
      }
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '操作失败，请重试。')
    } finally {
      onChanged()
      pending.current = false
      setBusy(false)
    }
  }
  return <dialog ref={dialog} className="hc-dialog" aria-labelledby="hc-confirm-title" aria-describedby="hc-confirm-detail"
    onCancel={event => { event.preventDefault(); if (!pending.current) onClose() }}>
    <span className="hc-dialog-icon"><Trash2 size={22} aria-hidden="true" /></span>
    <h2 id="hc-confirm-title">确认{title}？</h2>
    <p id="hc-confirm-detail">{description}</p>
    {error && <p className="hc-dialog-error" role="alert">{error}</p>}
    <div className="hc-buttons">
      <button className="hc-button" type="button" autoFocus disabled={busy} onClick={onClose}>取消</button>
      <button className="hc-button hc-danger-button" type="button" disabled={busy}
        onClick={() => void confirm()}>{busy ? '正在处理…' : `确认${action.kind === 'delete' ? '删除' : '清理'}`}</button>
    </div>
  </dialog>
}

export default function HistoryCenter() {
  const [revision, setRevision] = useState(0)
  const [action, setAction] = useState<Action | null>(null)
  const refresh = () => setRevision(current => current + 1)
  return <section className="workspace hc-page" aria-labelledby="page-title">
    <header className="workspace-heading hc-heading">
      <div><h1 id="page-title">任务历史</h1><p>查看各工坊的处理记录，重新下载输出文件或清理本地缓存。</p></div>
      <button className="hc-button" type="button" onClick={refresh}><RefreshCw size={15} aria-hidden="true" />刷新</button>
    </header>
    <TaskList revision={revision} onRefresh={refresh} onDelete={task => setAction({ kind: 'delete', task })} />
    <CachePanel revision={revision} onRefresh={refresh} onClear={(mode, days) => setAction({ kind: 'clear', mode, days })} />
    {action && <Confirmation action={action} onChanged={refresh} onClose={() => setAction(null)} />}
  </section>
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { AudioLines, Download, Film, History, Images, RefreshCw } from 'lucide-react'
import type { ApiError, TaskRecord } from '@localforge/contracts'

export const api = '/api/media'
export type MediaTask = Pick<TaskRecord, 'id' | 'filename' | 'params' | 'status' | 'createdAt' | 'inputSize' | 'outputSize' | 'durationMs'> & {
  progress: number
  message: string
  downloadUrl: string | null
}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(api + path, { cache: 'no-store', ...options })
  if (!response.ok) {
    const detail: ApiError | null = await response.json().catch(() => null)
    throw new Error(detail?.error?.message || `本地服务请求失败（HTTP ${response.status}）`)
  }
  return response.json()
}

export function errorText(error: unknown) {
  if (error instanceof TypeError) return '无法连接本地服务，请检查服务后重试。'
  return error instanceof Error ? error.message : '请求失败，请重试。'
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`
}

function active(task: MediaTask) {
  return task.status === 'queued' || task.status === 'running'
}

// List refreshes, cancellation replies and SSE frames can arrive in any order.
function merge(latest: MediaTask[], updates: MediaTask[]) {
  const all = new Map(latest.map(task => [task.id, task]))
  for (const task of updates) {
    const old = all.get(task.id)
    if (old && (!active(old) && active(task) ||
      old.status === 'running' && task.status === 'queued' ||
      old.status === 'running' && task.status === 'running' && old.progress > task.progress)) continue
    all.set(task.id, task)
  }
  return [...all.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function useTasks() {
  const [tasks, setTasks] = useState<MediaTask[]>([])
  const latest = useRef(tasks)
  useEffect(() => { latest.current = tasks }, [tasks])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  const update = useCallback((task: MediaTask) => setTasks(previous => merge(previous, [task])), [])

  useEffect(() => {
    const controller = new AbortController()
    const knownAtStart = new Set(latest.current.map(task => task.id))
    setLoading(true)
    request<{ tasks: MediaTask[] }>('/tasks', { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return
        const listed = new Set(result.tasks.map(task => task.id))
        setTasks(previous => merge(previous.filter(task => listed.has(task.id) || !knownAtStart.has(task.id)), result.tasks))
        setError('')
      })
      .catch(reason => { if (!controller.signal.aborted) setError(errorText(reason)) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision])

  useEffect(() => {
    window.addEventListener('focus', refresh)
    window.addEventListener('localforge:media-task', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener('localforge:media-task', refresh)
    }
  }, [refresh])
  return { tasks, loading, error, refresh, update }
}

const labels = { queued: '排队中', running: '转码中', success: '已完成', failed: '失败', cancelled: '已取消' }
const presets: Record<string, string> = { high: '高清', balanced: '均衡', small: '极小体积' }
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' })

function taskFormat(task: MediaTask) {
  const { operation, preset, format, start, end } = task.params
  if (operation === 'mp4') return ['MP4', presets[String(preset)]].filter(Boolean).join(' · ')
  if (operation === 'gif') return `GIF · ${start}–${end} 秒`
  return String(format || '音频').toUpperCase()
}

function TaskRow({ task, stream, update }: { task: MediaTask; stream: boolean; update: (task: MediaTask) => void }) {
  const { id, status } = task
  const running = active(task)
  const [cancelPending, setCancelPending] = useState(false)
  const [cancelError, setCancelError] = useState('')
  const [disconnected, setDisconnected] = useState(false)
  useEffect(() => {
    if (!running) return
    const path = '/tasks/' + encodeURIComponent(id)
    const controller = new AbortController()
    let timer: number | undefined
    let checking = false
    const poll = async () => {
      if (checking) return
      checking = true
      try {
        const snapshot = await request<MediaTask>(path, { signal: controller.signal })
        if (!controller.signal.aborted) { update(snapshot); setDisconnected(false) }
      } catch {
        if (!controller.signal.aborted) setDisconnected(true)
      } finally { checking = false }
    }
    const startPolling = () => {
      if (timer === undefined) {
        void poll()
        timer = window.setInterval(poll, 4000)
      }
    }
    const source = stream && typeof EventSource !== 'undefined' ? new EventSource(api + path + '/events') : null
    if (source) {
      source.onmessage = event => {
        try {
          const snapshot: MediaTask = JSON.parse(event.data)
          if (snapshot.id !== id || controller.signal.aborted) return
          update(snapshot)
          setDisconnected(false)
          window.clearInterval(timer)
          timer = undefined
          if (!active(snapshot)) source.close()
        } catch { startPolling() }
      }
      source.onerror = startPolling
    } else { startPolling() }
    return () => {
      source?.close()
      controller.abort()
      window.clearInterval(timer)
    }
  }, [id, running, stream, update])

  async function cancel() {
    setCancelPending(true)
    setCancelError('')
    try {
      update(await request<MediaTask>('/tasks/' + encodeURIComponent(id), { method: 'DELETE' }))
    } catch (reason) {
      setCancelError(errorText(reason))
    } finally { setCancelPending(false) }
  }

  const Icon = task.params.operation === 'audio' ? AudioLines : task.params.operation === 'gif' ? Images : Film
  return <li className="ms-task">
    <span className="ms-task-icon" aria-hidden="true"><Icon size={19} /></span>
    <div className="ms-task-main">
      <strong className="ms-filename">{task.filename}</strong>
      <div className="ms-task-meta">
        <span>{taskFormat(task)}</span>
        <span>{fileSize(task.inputSize)}{task.outputSize !== null && ' → ' + fileSize(task.outputSize)}</span>
        <time dateTime={task.createdAt}>{dateFormat.format(new Date(task.createdAt))}</time>
      </div>
      {running && <progress aria-label={task.filename + ' 转码进度'} value={task.progress} max={100} />}
      {running && disconnected && <small role="status">连接中断，正在重新连接…</small>}
      {status === 'failed' && <small className="ms-error-text">{task.message}</small>}
      {running && cancelError && <small className="ms-error-text" role="alert">{cancelError}</small>}
    </div>
    <div className="ms-task-actions">
      <span className={'ms-status ms-status-' + status} role="status">{labels[status]}{running && ' ' + Math.round(task.progress) + '%'}</span>
      {running && <button className="ms-link" type="button" disabled={cancelPending} onClick={cancel} aria-label={'取消 ' + task.filename}>{cancelPending ? '正在取消…' : '取消'}</button>}
      {status === 'success' && task.downloadUrl && <a className="ms-link" href={task.downloadUrl} download aria-label={'下载 ' + task.filename + ' 的处理结果'}><Download size={15} />下载</a>}
      {status === 'success' && !task.downloadUrl && <span className="ms-status">结果已清理</span>}
    </div>
  </li>
}

export function TaskList({ tasks, loading, error, refresh, update }: ReturnType<typeof useTasks>) {
  // Keep HTTP/1.1 connections available for uploads, downloads and cancellation.
  const live = [...tasks.filter(task => task.status === 'running'), ...tasks.filter(task => task.status === 'queued')]
  const streamed = new Set(live.slice(0, 3).map(task => task.id))
  return <section className="workspace-card ms-history" aria-labelledby="ms-history-title">
    <header className="ms-history-head">
      <h2 id="ms-history-title"><History size={18} aria-hidden="true" />最近任务</h2>
      <button className="ms-link" type="button" onClick={refresh} disabled={loading}><RefreshCw size={14} aria-hidden="true" />刷新</button>
    </header>
    {error && <p className="ms-history-message ms-error-text" role="alert">{error}</p>}
    {tasks.length > 0 ? <ul>{tasks.map(task => <TaskRow key={task.id} task={task} stream={streamed.has(task.id)} update={update} />)}</ul>
      : !error && <p className="ms-history-message">{loading ? '正在读取任务…' : '暂无音视频处理记录'}</p>}
  </section>
}

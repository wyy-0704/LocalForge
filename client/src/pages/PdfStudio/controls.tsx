import { useEffect, useRef, useState, type DragEvent } from 'react'
import { CheckCircle2, CircleAlert, Download, FileUp, LoaderCircle, Plus } from 'lucide-react'
import WorkspaceArt from '../../components/WorkspaceArt'

type Endpoint = 'inspect' | 'merge' | 'extract' | 'split' | 'edit'
type ExportResult = { filename: string; downloadUrl: string; outputSize: number }

export class PdfRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function requestPdf<T>(endpoint: string, options: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch('/api/pdf/' + endpoint, { cache: 'no-store', ...options })
  } catch (error) {
    if (options.signal?.aborted) throw error
    throw new Error('无法连接本地服务，请检查连接后重试。')
  }
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload) throw new PdfRequestError(payload?.error?.message || '本地服务未能完成请求，请重试。', response.status)
  return payload
}

export function postPdf<T>(endpoint: Endpoint, body: FormData, signal: AbortSignal): Promise<T> {
  return requestPdf<T>(endpoint, { method: 'POST', body, signal })
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 ** 2).toFixed(1) + ' MB'
}

export function usePdfExport() {
  const request = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<ExportResult | null>(null)
  useEffect(() => () => { request.current?.abort() }, [])

  function reset() {
    setError('')
    setResult(null)
  }

  async function run(endpoint: Exclude<Endpoint, 'inspect'>, body: FormData) {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    reset()
    setBusy(true)
    try {
      const output = await postPdf<ExportResult>(endpoint, body, controller.signal)
      if (!controller.signal.aborted) setResult(output)
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '导出失败，请重试。')
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return { busy, error, result, reset, setError, run }
}

export type PdfExport = ReturnType<typeof usePdfExport>

export function Notice({ message }: { message: string }) {
  return <p className="pdf-notice" role="alert"><CircleAlert size={17} aria-hidden="true" />{message}</p>
}

export function Result({ task }: { task: PdfExport }) {
  if (task.error) return <Notice message={task.error} />
  if (!task.result) return null
  const { filename, downloadUrl, outputSize } = task.result
  return <div className="pdf-result" role="status">
    <CheckCircle2 size={21} aria-hidden="true" />
    <div className="pdf-file-details"><strong>导出完成</strong><span>{filename} · {fileSize(outputSize)}</span></div>
    <a className="pdf-button pdf-primary" href={downloadUrl} download={filename}><Download size={16} />下载文件</a>
  </div>
}

export function ExportBar({ task, enabled, summary, label, onSubmit }: {
  task: PdfExport; enabled: boolean; summary: string; label: string; onSubmit: () => void
}) {
  return <div className="pdf-export-bar">
    <span>{summary}</span>
    <button className="pdf-button pdf-primary" type="button" disabled={!enabled || task.busy} onClick={onSubmit}>
      {task.busy ? <LoaderCircle size={16} className="pdf-spin" /> : <FileUp size={16} />}
      {task.busy ? '正在导出…' : label}
    </button>
  </div>
}

export function FilePicker({ multiple = false, compact = false, disabled, title, detail, onFiles }: {
  multiple?: boolean; compact?: boolean; disabled: boolean; title: string; detail: string; onFiles: (files: File[]) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const dragDepth = useRef(0)
  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files')
  function drop(event: DragEvent) {
    event.preventDefault()
    dragDepth.current = 0
    setOver(false)
    if (!disabled && event.dataTransfer.files.length) onFiles(Array.from(event.dataTransfer.files))
  }

  return <div className={['pdf-picker', compact && 'pdf-compact', over && !disabled && 'pdf-over'].filter(Boolean).join(' ')}
    onDragEnter={event => { if (hasFiles(event)) { event.preventDefault(); dragDepth.current++; setOver(true) } }}
    onDragOver={event => { if (hasFiles(event)) { event.preventDefault(); event.dataTransfer.dropEffect = disabled ? 'none' : 'copy' } }}
    onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setOver(false) }}
    onDrop={drop}>
    {!compact && <div className="pdf-picker-art"><WorkspaceArt kind="pdf" /></div>}
    <div className="pdf-file-details"><strong>{title}</strong><span>{detail}</span></div>
    <input ref={input} hidden type="file" accept=".pdf,application/pdf" multiple={multiple} disabled={disabled}
      onChange={event => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        if (files.length) onFiles(files)
      }} />
    <button type="button" className="pdf-button" disabled={disabled} onClick={() => input.current?.click()}>
      <Plus size={16} aria-hidden="true" />{compact ? (multiple ? '添加文件' : '更换文件') : '选择 PDF 文件'}
    </button>
  </div>
}

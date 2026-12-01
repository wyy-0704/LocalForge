import { useEffect, useRef, useState } from 'react'
import { Check, Download, FileArchive, ImageOff, Images, LoaderCircle, Upload, X } from 'lucide-react'
import WorkspaceArt from '../../components/WorkspaceArt'
import { useToast } from '../../components/Toast'
import Comparison from './Comparison'
import SettingsPanel from './SettingsPanel'
import { bytes, defaults, encodeOptions, errorMessage, responseError, settingsError, type QueueItem, type Result } from './model'
import './studio.css'

const accepted = 'image/png,image/jpeg,image/webp,image/avif,.png,.jpg,.jpeg,.webp,.avif'
const maxBytes = 64 * 1024 * 1024

function statusText(item: QueueItem, options: string) {
  if (item.status === 'processing') return '处理中'
  if (item.status === 'failed') return '处理失败'
  if (item.result) return item.processedWith === options ? '已完成' : '设置已更改'
  return '待处理'
}

export default function ImageStudio() {
  const [settings, setSettings] = useState(defaults)
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [selected, select] = useState('')
  const [dragging, setDragging] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [zipping, setZipping] = useState(false)
  const filePicker = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)
  const request = useRef<AbortController | null>(null)
  const urls = useRef(new Set<string>())
  const notify = useToast()
  const busy = !!progress || zipping
  const options = encodeOptions(settings)
  const error = settingsError(settings)
  const pending = queue.filter(item => !item.result || item.processedWith !== options)
  const results = queue.flatMap(item => item.result ? [item.result] : [])
  const current = queue.find(item => item.key === selected) ?? queue[0]
  const totalSize = queue.reduce((total, item) => total + item.file.size, 0)

  useEffect(() => {
    const ownedUrls = urls.current
    return () => {
      request.current?.abort()
      ownedUrls.forEach(url => URL.revokeObjectURL(url))
      ownedUrls.clear()
    }
  }, [])

  function update(key: string, patch: Partial<QueueItem>) {
    setQueue(items => items.map(item => item.key === key ? { ...item, ...patch } : item))
  }

  function addFiles(files: FileList | null) {
    if (!files?.length || request.current) return
    const additions: QueueItem[] = []
    let unsupported = 0
    let oversized = 0
    for (const file of Array.from(files)) {
      if (!/\.(png|jpe?g|webp|avif)$/i.test(file.name) && !/^image\/(png|jpeg|webp|avif)$/i.test(file.type)) {
        unsupported++
      } else if (file.size > maxBytes) {
        oversized++
      } else {
        const url = URL.createObjectURL(file)
        urls.current.add(url)
        additions.push({ key: url, file, url, status: 'ready' })
      }
    }
    if (additions.length) setQueue(items => [...items, ...additions])
    const skipped = [
      unsupported ? `${unsupported} 个文件格式不支持` : '',
      oversized ? `${oversized} 张图片超过 64 MiB` : '',
    ].filter(Boolean)
    if (skipped.length) notify(skipped.join('，'), 'error')
  }

  function remove(item: QueueItem) {
    if (request.current) return
    setQueue(items => items.filter(row => row.key !== item.key))
    urls.current.delete(item.url)
    URL.revokeObjectURL(item.url)
  }

  async function run() {
    if (request.current || !pending.length || error) return
    const controller = new AbortController()
    request.current = controller
    const total = pending.length
    let successes = 0
    let done = 0
    setProgress({ done, total })
    try {
      for (const item of pending) {
        if (controller.signal.aborted) return
        update(item.key, { status: 'processing', result: undefined, processedWith: undefined, error: undefined })
        try {
          const body = new FormData()
          body.append('file', item.file)
          body.append('options', options)
          const response = await fetch('/api/image/process', { method: 'POST', body, signal: controller.signal })
          if (!response.ok) throw await responseError(response)
          const result: Result = await response.json()
          if (controller.signal.aborted) return
          update(item.key, { status: 'done', result, processedWith: options })
          successes++
        } catch (cause) {
          if (controller.signal.aborted) return
          update(item.key, { status: 'failed', error: errorMessage(cause) })
        }
        setProgress({ done: ++done, total })
      }
      const failed = total - successes
      notify(failed ? `处理完成，${successes} 张成功，${failed} 张失败。` : `已完成 ${successes} 张图片。`, failed ? 'error' : 'success')
    } finally {
      request.current = null
      if (!controller.signal.aborted) setProgress(null)
    }
  }

  async function downloadZip() {
    if (request.current || !results.length) return
    const controller = new AbortController()
    request.current = controller
    setZipping(true)
    try {
      const response = await fetch('/api/image/zip', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ ids: results.map(result => result.id) }),
      })
      if (!response.ok) throw await responseError(response)
      const blob = await response.blob()
      if (controller.signal.aborted) return
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = 'LocalForge-图片.zip'
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (cause) {
      if (!controller.signal.aborted) notify(errorMessage(cause), 'error')
    } finally {
      request.current = null
      if (!controller.signal.aborted) setZipping(false)
    }
  }

  return <div className="workspace image-studio">
    <header className="workspace-heading">
      <h1>图片批处理工坊</h1><p>批量调整画质、尺寸与水印，逐张对比并导出图片。</p>
    </header>
    <div className="is-layout">
      <div className="is-workarea">
        <section className="is-card" aria-label="图片队列">
          <div className="is-card-head">
            <h2><Images size={19} />图片队列</h2><span className="is-count">{queue.length} 张 · {bytes(totalSize)}</span>
          </div>
          <div className="is-import">
            <input type="file" ref={filePicker} multiple accept={accepted} hidden disabled={busy}
              onChange={event => { addFiles(event.currentTarget.files); event.currentTarget.value = '' }} />
            <button type="button" disabled={busy} aria-label="选择图片"
              className={'is-drop ' + (queue.length ? 'is-drop-compact' : 'is-drop-empty') + (dragging ? ' is-dragging' : '')}
              onClick={() => filePicker.current?.click()}
              onDragEnter={event => {
                event.preventDefault()
                if (event.dataTransfer.types.includes('Files')) { dragDepth.current++; setDragging(true) }
              }}
              onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = busy ? 'none' : 'copy' }}
              onDragLeave={event => { event.preventDefault(); if (--dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false) } }}
              onDrop={event => {
                event.preventDefault(); dragDepth.current = 0; setDragging(false); addFiles(event.dataTransfer.files)
              }}>
              {queue.length ? <><Upload size={18} /><strong>{dragging ? '松开添加图片' : '拖入或点击添加图片'}</strong></> :
                <><WorkspaceArt kind="image" /><span className="is-drop-content">
                  <strong>{dragging ? '松开添加图片' : '将图片拖拽到这里'}</strong>
                  <small>PNG、JPG、WebP、AVIF · 每张最大 64 MiB</small>
                  <span className="is-choose"><Upload size={16} />选择图片</span>
                </span></>}
            </button>
          </div>
          {!!queue.length && <ul className="is-list">
            {queue.map(item => <li key={item.key} className={current?.key === item.key ? 'is-file is-selected' : 'is-file'}>
              <div className="is-file-row">
                <button type="button" className="is-file-pick" aria-label={`预览 ${item.file.name}`}
                  aria-pressed={current?.key === item.key} onClick={() => select(item.key)}>
                  <span className="is-thumb">{item.unreadable ? <ImageOff size={18} /> :
                    <img src={item.url} alt="" loading="lazy" onLoad={event => {
                      const img = event.currentTarget
                      update(item.key, { width: img.naturalWidth, height: img.naturalHeight })
                    }} onError={() => update(item.key, { unreadable: true })} />}</span>
                  <span className="is-file-data">
                    <strong title={item.file.name}>{item.file.name}</strong>
                    <small>{item.width && item.height ? `${item.width} × ${item.height}` : item.unreadable ? '无法读取尺寸' : '正在读取尺寸'} · {bytes(item.file.size)}</small>
                    <span className={'is-status is-status-' + item.status}>
                      {item.status === 'processing' && <LoaderCircle size={12} className="is-spin" />}
                      {item.result && item.status === 'done' && item.processedWith === options && <Check size={12} />}
                      {statusText(item, options)}
                    </span>
                  </span>
                </button>
                {item.result && <a className="is-icon-action" href={item.result.downloadUrl} download={item.result.outputName}
                  aria-label={`下载 ${item.result.outputName}`} title={`下载 ${item.result.outputName}`}><Download size={16} /></a>}
                <button type="button" disabled={busy} className="is-icon-action" onClick={() => remove(item)}
                  aria-label={`移除 ${item.file.name}`} title="移除图片"><X size={15} /></button>
              </div>
              {item.error && <p className="is-file-error">{item.error}</p>}
            </li>)}
          </ul>}
          {!!results.length && <div className="is-exports">
            <span>已生成 {results.length} 张</span>
            <button type="button" className="is-zip" disabled={busy} onClick={downloadZip}>
              {zipping ? <LoaderCircle className="is-spin" size={16} /> : <FileArchive size={16} />}{zipping ? '正在打包' : '下载 ZIP'}</button>
          </div>}
        </section>
        {current && <Comparison key={current.key + (current.result?.id ?? '')} item={current} />}
      </div>
      <SettingsPanel settings={settings} setSettings={setSettings} busy={busy} progress={progress}
        count={pending.length} hasFiles={!!queue.length} error={error} onRun={run} />
    </div>
  </div>
}

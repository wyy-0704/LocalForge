import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AudioLines, Check, CircleAlert, Clapperboard, Film, Images, Play, Upload, X } from 'lucide-react'
import WorkspaceArt from '../../components/WorkspaceArt'
import { TaskList, errorText, fileSize, request, useTasks, type MediaTask } from './tasks'
import './studio.css'

const operations = [
  { value: 'mp4', title: '转 MP4', icon: Film },
  { value: 'audio', title: '提取音频', icon: AudioLines },
  { value: 'gif', title: '生成 GIF', icon: Images },
] as const
const presets = [
  { value: 'high', title: '高清', detail: '保留更多画面细节' },
  { value: 'balanced', title: '均衡', detail: '兼顾画质与体积' },
  { value: 'small', title: '极小体积', detail: '缩小分辨率和文件' },
] as const
const audioFormats = [
  { value: 'mp3', title: 'MP3', detail: '体积较小，便于分享' },
  { value: 'wav', title: 'WAV', detail: 'PCM 音频，便于剪辑' },
] as const
type Operation = typeof operations[number]['value']
type Environment = { available: boolean; message: string }
const gifFields = [
  { key: 'start', label: '开始（秒）', min: 0, max: undefined, step: 'any' },
  { key: 'end', label: '结束（秒）', min: 0, max: undefined, step: 'any' },
  { key: 'fps', label: '帧率（FPS）', min: 1, max: 60, step: 1 },
  { key: 'width', label: '宽度（像素）', min: 16, max: 1920, step: 1 },
] as const

export default function MediaStudio() {
  const jobs = useTasks()
  const [env, setEnv] = useState<Environment | null>(null)
  const [check, setCheck] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState('')
  const [unsupportedPreview, setUnsupportedPreview] = useState(false)
  const [duration, setDuration] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const [operation, setOperation] = useState<Operation>('mp4')
  const [preset, setPreset] = useState<string>('balanced')
  const [format, setFormat] = useState<string>('mp3')
  const [gif, setGif] = useState({ start: '0', end: '3', fps: '15', width: '640' })
  const [error, setError] = useState('')
  const [uploading, setUploading] = useState(false)
  const sending = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    setEnv(null)
    request<Environment>('/environment', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setEnv(result) })
      .catch(reason => {
        if (!controller.signal.aborted) setEnv({ available: false, message: errorText(reason) })
      })
    return () => controller.abort()
  }, [check])

  useEffect(() => {
    if (!file) { setPreview(''); return }
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  function selectFile(next: File | null) {
    if (sending.current) return
    if (next?.size === 0) {
      setError('所选文件为空，请重新选择。')
      return
    }
    setError('')
    setPreview('')
    setUnsupportedPreview(false)
    setDuration(null)
    setFile(next)
    setGif(previous => ({ ...previous, start: '0', end: '3' }))
    if (next?.type.startsWith('audio/')) setOperation('audio')
  }

  function readDuration(seconds: number) {
    if (!Number.isFinite(seconds) || seconds <= 0) return
    setDuration(seconds)
    if (seconds < 3) setGif(previous => previous.end === '3'
      ? { ...previous, end: String(Math.floor(seconds * 1000) / 1000 || seconds) } : previous)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || !env?.available || sending.current) return
    if (operation === 'gif' && Number(gif.end) <= Number(gif.start)) {
      setError('结束时间必须大于开始时间。')
      return
    }
    setError('')
    sending.current = true
    setUploading(true)
    const body = new FormData()
    body.set('operation', operation)
    if (operation === 'mp4') body.set('preset', preset)
    if (operation === 'audio') body.set('format', format)
    if (operation === 'gif') for (const [name, value] of Object.entries(gif)) body.set(name, value)
    body.set('file', file, file.name)
    try {
      jobs.update(await request<MediaTask>('/tasks', { method: 'POST', body }))
      window.dispatchEvent(new Event('localforge:media-task'))
    } catch (reason) {
      setError(errorText(reason))
      jobs.refresh()
    } finally {
      sending.current = false
      setUploading(false)
    }
  }

  const audioFile = file?.type.startsWith('audio/')
  const outputChoices = operation === 'mp4' ? presets : audioFormats
  const Media = audioFile ? 'audio' : 'video'
  return <section className="workspace ms" aria-labelledby="ms-title">
    <header className="workspace-heading ms-heading">
      <h1 id="ms-title">音视频轻量工坊</h1>
      <span className={'ms-env' + (env?.available ? ' ms-env-ready' : '')} role="status">
        <i aria-hidden="true" />{env ? env.available ? 'FFmpeg 已就绪' : '转码不可用' : '正在检测 FFmpeg…'}
      </span>
    </header>
    {env && !env.available && <div className="ms-notice" role="alert">
      <CircleAlert size={17} aria-hidden="true" /><span>{env.message}</span>
      <button className="ms-link" type="button" onClick={() => setCheck(previous => previous + 1)}>重新检测</button>
    </div>}
    <form className="workspace-card ms-editor" onSubmit={submit}>
      <section className={'ms-source' + (dragging ? ' ms-dragging' : '')} aria-label="源文件"
        onDragOver={event => { event.preventDefault(); if (!uploading) setDragging(true) }}
        onDragLeave={event => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false)
        }}
        onDrop={event => {
          event.preventDefault()
          setDragging(false)
          if (uploading) return
          if (event.dataTransfer.files.length !== 1) { setError('请一次拖入一个音视频文件。'); return }
          selectFile(event.dataTransfer.files[0])
        }}>
        <input ref={input} type="file" hidden accept="video/*,audio/*,.mkv,.avi,.mov,.m4v,.flv,.ts,.mts,.m2ts,.webm,.wmv,.vob,.asf,.m4a,.flac,.wma,.ac3,.opus,.aiff"
          aria-label="选择源文件" disabled={uploading} onChange={event => {
            const next = event.target.files?.[0]
            if (next) selectFile(next)
            event.target.value = ''
          }} />
        {!file && <>
          <WorkspaceArt kind="media" />
          <div className="ms-picker">
            <button className="ms-pick" type="button" onClick={() => input.current?.click()}><Upload size={16} />选择媒体文件</button>
            <p>或将一个音视频文件拖到这里</p>
          </div>
        </>}
        {file && <>
          <div className={'ms-preview' + (audioFile ? ' ms-preview-audio' : '')}>
            {audioFile && <AudioLines size={44} aria-hidden="true" />}
            {preview && !unsupportedPreview && <Media key={preview} src={preview} controls preload="metadata"
              aria-label="源文件预览" onLoadedMetadata={event => readDuration(event.currentTarget.duration)}
              onError={() => setUnsupportedPreview(true)} />}
            {unsupportedPreview && <span>浏览器无法预览此文件，可直接开始处理。</span>}
          </div>
          <div className="ms-source-details">
            <div><strong className="ms-filename" title={file.name}>{file.name}</strong>
              <p>{fileSize(file.size)}{duration !== null && ' · ' + Number(duration.toFixed(2)) + ' 秒'}</p>
            </div>
            <button className="ms-icon-button" type="button" title="移除文件" aria-label="移除文件" disabled={uploading} onClick={() => selectFile(null)}><X size={17} /></button>
          </div>
        </>}
      </section>
      <div className="ms-controls">
        <fieldset disabled={uploading} className="ms-fieldset">
          <legend>处理方式</legend>
          <div className="ms-modes">{operations.map(({ value, title, icon: Icon }) =>
            <label className="ms-choice" key={value}>
              <input type="radio" name="media-operation" value={value} checked={operation === value} onChange={() => { setOperation(value); setError('') }} />
              <span><Icon size={17} aria-hidden="true" />{title}</span>
            </label>)}</div>
        </fieldset>
        {operation !== 'gif' ? <fieldset disabled={uploading} className="ms-fieldset">
          <legend>{operation === 'mp4' ? '压缩预设' : '音频格式'}</legend>
          <div className="ms-options">{outputChoices.map(choice =>
            <label className="ms-choice ms-option" key={choice.value}>
              <input type="radio" name="media-output" value={choice.value} checked={(operation === 'mp4' ? preset : format) === choice.value}
                onChange={() => operation === 'mp4' ? setPreset(choice.value) : setFormat(choice.value)} />
              <span><b>{choice.title}</b><small>{choice.detail}</small><i aria-hidden="true"><Check size={12} /></i></span>
            </label>)}</div>
        </fieldset> : <fieldset className="ms-fieldset" disabled={uploading}>
          <legend>GIF 片段</legend>
          <div className="ms-numbers">{gifFields.map(field => <label key={field.key}>
            {field.label}<input type="number" value={gif[field.key]} required min={field.min}
              max={field.max} step={field.step}
              onChange={event => { setGif({ ...gif, [field.key]: event.target.value }); setError('') }} />
          </label>)}</div>
        </fieldset>}
        {error && <p className="ms-form-error ms-error-text" role="alert">{error}</p>}
        <button className="ms-submit" type="submit" disabled={!file || !env?.available || uploading}>
          {uploading ? <Clapperboard size={16} /> : <Play size={15} fill="currentColor" />}
          {uploading ? '正在提交文件…' : operation === 'mp4' ? '开始转码' : operation === 'audio' ? '提取音频文件' : '导出 GIF'}
        </button>
      </div>
    </form>
    <TaskList {...jobs} />
  </section>
}

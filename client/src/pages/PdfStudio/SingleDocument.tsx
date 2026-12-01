import { useEffect, useRef, useState } from 'react'
import { Archive, FileOutput, LoaderCircle } from 'lucide-react'
import { ExportBar, FilePicker, fileSize, Notice, postPdf, type PdfExport } from './controls'
import PageEditor from './PageEditor'

type Inspection = { pageCount: number; rotations: number[] }
type SingleMode = 'split' | 'edit'

function SplitTool({ file, pageCount, task }: { file: File; pageCount: number; task: PdfExport }) {
  const [method, setMethod] = useState<'extract' | 'split'>('extract')
  const [range, setRange] = useState('')
  function submit() {
    const body = new FormData()
    body.append('file', file)
    if (method === 'extract') body.append('range', range.trim().replace(/，/g, ','))
    void task.run(method, body)
  }
  return <>
    <div className="pdf-panel-body pdf-settings">
      <fieldset className="pdf-methods" disabled={task.busy}>
        <legend>拆分方式</legend>
        {([{ value: 'extract', title: '按范围提取', detail: '将指定页面导出为一个 PDF', icon: FileOutput },
          { value: 'split', title: '逐页拆分', detail: '每页一个 PDF，打包为 ZIP', icon: Archive }] as const)
          .map(({ value, title, detail, icon: Icon }) => <label key={value} className={method === value ? 'pdf-method pdf-method-active' : 'pdf-method'}>
            <input type="radio" name="pdf-split-method" checked={method === value} onChange={() => { task.reset(); setMethod(value) }} />
            <Icon size={18} aria-hidden="true" />
            <span className="pdf-file-details"><strong>{title}</strong><span>{detail}</span></span>
          </label>)}
      </fieldset>
      {method === 'extract' && <div className="pdf-range">
        <label htmlFor="pdf-range-input">提取页码</label>
        <input id="pdf-range-input" value={range} disabled={task.busy} autoComplete="off"
          placeholder="例如 1-3, 5, 8-10" aria-describedby="pdf-range-hint"
          onChange={event => { task.reset(); setRange(event.currentTarget.value) }} />
        <small id="pdf-range-hint">可选第 1 至 {pageCount} 页。以逗号分隔，按输入顺序导出，重复页码仅保留一次。</small>
      </div>}
    </div>
    <ExportBar task={task} enabled={method === 'split' || Boolean(range.trim())}
      summary={method === 'split' ? 'ZIP 将包含 ' + pageCount + ' 个 PDF 文件' : '输出格式 · PDF'}
      label={method === 'split' ? '拆分为 ZIP' : '提取为 PDF'} onSubmit={submit} />
  </>
}

function DocumentSettings({ mode, file, task }: { mode: SingleMode; file: File; task: PdfExport }) {
  const [info, setInfo] = useState<Inspection | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const body = new FormData()
    body.append('file', file)
    postPdf<Inspection>('inspect', body, controller.signal).then(result => {
      if (!controller.signal.aborted) setInfo(result)
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '无法读取这份 PDF。')
    })
    return () => controller.abort()
  }, [file, attempt])

  if (error) return <div className="pdf-panel-body pdf-inspection"><Notice message={error} />
    <button type="button" className="pdf-button" onClick={() => { setError(''); setAttempt(value => value + 1) }}>重新读取</button></div>
  if (!info) return <p className="pdf-read-status" role="status"><LoaderCircle size={16} className="pdf-spin" />正在读取文档页数…</p>
  return <>
    <p className="pdf-page-count">文档共 <strong>{info.pageCount}</strong> 页</p>
    <div hidden={mode !== 'split'}><SplitTool file={file} pageCount={info.pageCount} task={task} /></div>
    <div hidden={mode !== 'edit'}><PageEditor file={file} angles={info.rotations} task={task} /></div>
  </>
}

export default function SingleDocument({ mode, task }: { mode: SingleMode; task: PdfExport }) {
  const [source, setSource] = useState<{ file: File; id: number } | null>(null)
  const nextId = useRef(1)
  function choose(files: File[]) {
    task.reset()
    if (files.length !== 1) {
      task.setError('请为此操作选择一个 PDF 文件。')
      return
    }
    setSource({ file: files[0], id: nextId.current++ })
  }
  return <>
    <div className="pdf-panel-body">
      <FilePicker compact={source !== null} disabled={task.busy} onFiles={choose}
        title={source?.file.name ?? (mode === 'edit' ? '添加要整理的 PDF' : '添加要拆分的 PDF')}
        detail={source ? fileSize(source.file.size) : '将一个 PDF 文件拖到这里，或从本机选择。'} />
    </div>
    {source && <DocumentSettings key={source.id} file={source.file} task={task} mode={mode} />}
  </>
}

import { useState, type FormEvent } from 'react'
import { CheckCircle2, Download, FileOutput, LoaderCircle } from 'lucide-react'
import { FilePicker, fileSize, Notice } from './controls'
import useDocumentTask from './useDocumentTask'

const modes = [
  { value: 'auto', name: '智能自动', hint: '逐页提取文字，文字过少时自动使用 OCR。' },
  { value: 'ocr', name: '强制 OCR', hint: '将所选页面逐页渲染为图片，再识别文字。' },
  { value: 'extract', name: '仅提取文字', hint: '只读取 PDF 的文字层，扫描页可能为空白。' },
]

export default function DocumentConverter() {
  const job = useDocumentTask()
  const [file, setFile] = useState<File | null>(null)
  const [format, setFormat] = useState('docx')
  const [mode, setMode] = useState('auto')
  const [language, setLanguage] = useState('chi_sim+eng')
  const [range, setRange] = useState('')
  const [pageBreaks, setPageBreaks] = useState(true)
  const { task, running } = job
  const busy = running || job.action !== null
  const resumed = running && !file

  function selectFile(files: File[]) {
    job.reset()
    if (files.length !== 1 || !files[0].size || !(/\.pdf$/i.test(files[0].name) || files[0].type === 'application/pdf')) {
      setFile(null)
      job.setError('请选择一个非空的 PDF 文件。')
      return
    }
    setFile(files[0])
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!file || busy) return
    const body = new FormData()
    body.set('file', file)
    body.set('format', format)
    body.set('mode', mode)
    body.set('language', language)
    body.set('range', range.trim().replace(/，/g, ','))
    body.set('preservePageBreaks', String(pageBreaks))
    void job.submit(body)
  }

  return <form onSubmit={submit}>
    <div className="pdf-panel-body">
      {resumed ? <div className="pdf-file-details"><strong>{task?.filename || '正在读取转换任务…'}</strong></div> : <FilePicker compact={Boolean(file)} disabled={busy} onFiles={selectFile}
        title={file?.name ?? '添加要转为文档的 PDF'}
        detail={file ? fileSize(file.size) : '拖入或选择一个电子版、扫描版或混合 PDF。'} />}
      {!resumed && <div className="pdf-converter-options" onChange={job.reset}>
        <div className="pdf-range">
          <label htmlFor="pdf-document-format">输出格式</label>
          <select id="pdf-document-format" value={format} disabled={busy} onChange={e => setFormat(e.target.value)}>
            <option value="docx">Word (.docx)</option><option value="txt">纯文本 (.txt)</option>
          </select>
          {format === 'docx' && <label className="pdf-page-breaks">
            <input type="checkbox" role="switch" checked={pageBreaks} disabled={busy} onChange={e => setPageBreaks(e.target.checked)} />
            保留分页符
          </label>}
        </div>
        <div className="pdf-range">
          <label htmlFor="pdf-document-range">页码范围</label>
          <input id="pdf-document-range" value={range} disabled={busy} autoComplete="off"
            placeholder="全部页面" aria-describedby="pdf-document-range-hint" onChange={e => setRange(e.target.value)} />
          <small id="pdf-document-range-hint">例如 1-3, 5, 8-10，留空转换全部页面。</small>
        </div>
        <div className="pdf-range">
          <label htmlFor="pdf-document-mode">识别模式</label>
          <select id="pdf-document-mode" value={mode} disabled={busy} aria-describedby="pdf-document-mode-hint" onChange={e => setMode(e.target.value)}>
            {modes.map(option => <option key={option.value} value={option.value}>{option.name}</option>)}
          </select>
          <small id="pdf-document-mode-hint">{modes.find(option => option.value === mode)?.hint}</small>
        </div>
        <div className="pdf-range">
          <label htmlFor="pdf-document-language">OCR 语言</label>
          <select id="pdf-document-language" value={language} disabled={busy || mode === 'extract'} onChange={e => setLanguage(e.target.value)}>
            <option value="chi_sim+eng">中英混合 (chi_sim+eng)</option><option value="eng">仅英文 (eng)</option>
          </select>
          {mode !== 'extract' && <small>首次识别时下载所选语言模型，之后可离线使用。</small>}
        </div>
      </div>}
      <p className="pdf-ocr-note">本地离线 OCR 适合合同、公文、书籍等文字类扫描件。复杂表格与手写体转换后可能需要手动微调。</p>
      {job.error && <Notice message={job.error} />}
      {task?.status === 'failed' && <Notice message={task.message} />}
    </div>
    {running ? <div className="pdf-export-bar">
      <div className="pdf-progress-body">
        <strong role="status">{task?.message || '正在连接任务…'}</strong>
        <progress aria-label="PDF 转文档进度" value={task?.progress ?? 0} max={100} />
        <small>
          {Math.round(task?.progress ?? 0)}%
          {task && task.totalPages > 0 && ` · 已处理 ${task.processedPages} / ${task.totalPages} 页`}
          {task?.currentPage != null && ` · 原文第 ${task.currentPage} 页`}
          {task?.method && (task.method === 'ocr' ? ' · OCR 识别' : ' · 直接提取')}
        </small>
        {job.disconnected && <small role="status">连接中断，正在重新连接本地服务…</small>}
      </div>
      <button className="pdf-button" type="button" disabled={job.action === 'cancel'} onClick={() => void job.cancel()}>
        {job.action === 'cancel' ? '正在取消…' : '取消任务'}
      </button>
    </div> : <div className="pdf-export-bar">
      <span role="status">{task?.status === 'cancelled' ? '转换已取消' : job.action === 'submit' ? '正在提交 PDF…' : '输出格式 · ' + (format === 'docx' ? 'Word (.docx)' : '纯文本 (.txt)')}</span>
      <button type="submit" className="pdf-button pdf-primary" disabled={!file || busy}>
        {job.action === 'submit' ? <LoaderCircle size={16} className="pdf-spin" /> : <FileOutput size={16} />}
        {job.action === 'submit' ? '正在提交…' : '开始转换'}
      </button>
    </div>}
    {task?.status === 'success' && <div className="pdf-result pdf-convert-result" role="status">
      <CheckCircle2 size={21} aria-hidden="true" />
      <div className="pdf-file-details">
        <strong>转换完成 · {task.filename}</strong>
        <span>共 {task.totalPages} 页 · 直接提取 {task.extractedPages} 页 · OCR 识别 {task.ocrPages} 页
          {task.durationMs !== null && ` · 耗时 ${(task.durationMs / 1000).toLocaleString('zh-CN')} 秒`}</span>
        {!task.downloadUrl && <span>{task.message}</span>}
      </div>
      {task.downloadUrl && <a className="pdf-button pdf-primary" href={task.downloadUrl} download={task.filename}><Download size={16} />下载文件</a>}
    </div>}
  </form>
}

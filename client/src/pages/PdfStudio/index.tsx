import { useState } from 'react'
import { Files, FileText, RotateCw, Scissors } from 'lucide-react'
import { Result, usePdfExport } from './controls'
import MergeTool from './MergeTool'
import SingleDocument from './SingleDocument'
import DocumentConverter from './DocumentConverter'
import './studio.css'

const tools = [
  { id: 'merge', label: '合并文档', icon: Files },
  { id: 'split', label: '拆分与提取', icon: Scissors },
  { id: 'edit', label: '旋转与删页', icon: RotateCw },
  { id: 'document', label: 'PDF 转文档', icon: FileText },
] as const

export default function PdfStudio() {
  const [mode, setMode] = useState<typeof tools[number]['id']>('merge')
  const task = usePdfExport()
  return <section className="workspace pdf-studio" aria-labelledby="page-title">
    <header className="workspace-heading">
      <h1 id="page-title">PDF 文档工坊</h1>
      <p>合并、提取或整理 PDF 页面，也可将电子文档和扫描件转为可编辑文字。</p>
    </header>
    <div className="workspace-card">
      <div className="pdf-tools" role="group" aria-label="PDF 工具">
        {tools.map(({ id, label, icon: Icon }) => <button type="button" key={id} aria-pressed={mode === id} disabled={task.busy}
          onClick={() => { if (mode !== id) { task.reset(); setMode(id) } }}>
          <Icon size={18} aria-hidden="true" /><span>{label}</span>
        </button>)}
      </div>
      <div hidden={mode !== 'merge'}><MergeTool task={task} /></div>
      <div hidden={mode !== 'split' && mode !== 'edit'}><SingleDocument task={task} mode={mode === 'edit' ? 'edit' : 'split'} /></div>
      <div hidden={mode !== 'document'}><DocumentConverter /></div>
    </div>
    {mode !== 'document' && <Result task={task} />}
  </section>
}

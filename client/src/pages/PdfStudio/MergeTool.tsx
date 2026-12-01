import { useRef, useState } from 'react'
import { ArrowDown, ArrowUp, FileText, GripVertical, X } from 'lucide-react'
import { ExportBar, FilePicker, fileSize, type PdfExport } from './controls'

type Entry = { id: number; file: File }
const dragType = 'application/x-localforge-pdf-order'

export default function MergeTool({ task }: { task: PdfExport }) {
  const [entries, setEntries] = useState<Entry[]>([])
  const [target, setTarget] = useState<number | null>(null)
  const nextId = useRef(1)
  function add(files: File[]) {
    task.reset()
    const added = files.map(file => ({ id: nextId.current++, file }))
    setEntries(previous => [...previous, ...added])
  }
  function move(id: number, index: number) {
    task.reset()
    setEntries(previous => {
      const from = previous.findIndex(entry => entry.id === id)
      if (from < 0 || index < 0 || index >= previous.length || from === index) return previous
      const ordered = [...previous]
      const [entry] = ordered.splice(from, 1)
      ordered.splice(index, 0, entry)
      return ordered
    })
  }
  function submit() {
    const body = new FormData()
    entries.forEach(({ file }) => body.append('files', file))
    void task.run('merge', body)
  }
  return <>
    <div className="pdf-panel-body">
      <FilePicker multiple compact={entries.length > 0} disabled={task.busy} onFiles={add}
        title={entries.length ? '合并顺序' : '添加待合并的 PDF'}
        detail={entries.length ? '拖动文件行，或使用箭头调整顺序。' : '将两个或更多文件拖到这里，按列表顺序合并。'} />
      {entries.length > 0 && <ol className="pdf-queue" aria-label="待合并文件"
        onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
        onDrop={event => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault()
            if (!task.busy && event.dataTransfer.files.length) add(Array.from(event.dataTransfer.files))
          }
        }}>
        {entries.map(({ file, id }, index) => <li key={id} className={target === id ? 'pdf-drag-target' : ''}
          draggable={!task.busy} onDragStart={event => {
            event.dataTransfer.setData(dragType, String(id))
            event.dataTransfer.effectAllowed = 'move'
          }} onDragOver={event => {
            if (!task.busy && event.dataTransfer.types.includes(dragType)) {
              event.preventDefault()
              event.dataTransfer.dropEffect = 'move'
              setTarget(id)
            }
          }} onDrop={event => {
            if (!event.dataTransfer.types.includes(dragType)) return
            event.preventDefault()
            setTarget(null)
            if (!task.busy) move(Number(event.dataTransfer.getData(dragType)), index)
          }} onDragEnd={() => setTarget(null)}>
          <GripVertical size={16} className="pdf-grip" aria-hidden="true" />
          <span className="pdf-order" aria-label={'顺序 ' + (index + 1)}>{index + 1}</span>
          <FileText size={20} className="pdf-file-icon" aria-hidden="true" />
          <div className="pdf-file-details"><strong>{file.name}</strong><span>{fileSize(file.size)}</span></div>
          <div className="pdf-row-actions">
            <button type="button" className="pdf-icon-button" disabled={task.busy || index === 0} onClick={() => move(id, index - 1)}
              title="上移" aria-label={'上移第 ' + (index + 1) + ' 个文件'}><ArrowUp size={16} /></button>
            <button type="button" className="pdf-icon-button" disabled={task.busy || index + 1 === entries.length} onClick={() => move(id, index + 1)}
              title="下移" aria-label={'下移第 ' + (index + 1) + ' 个文件'}><ArrowDown size={16} /></button>
            <button type="button" className="pdf-icon-button" disabled={task.busy} onClick={() => {
              task.reset()
              setEntries(previous => previous.filter(entry => entry.id !== id))
            }} title="移除文件" aria-label={'移除第 ' + (index + 1) + ' 个文件'}><X size={16} /></button>
          </div>
        </li>)}
      </ol>}
    </div>
    <ExportBar task={task} enabled={entries.length >= 2} label="合并为 PDF" onSubmit={submit}
      summary={entries.length ? entries.length + ' 个文件 · ' + fileSize(entries.reduce((size, entry) => size + entry.file.size, 0)) : '至少需要 2 个 PDF 文件'} />
  </>
}

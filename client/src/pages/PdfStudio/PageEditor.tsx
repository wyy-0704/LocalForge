import { useState } from 'react'
import { Check, ChevronLeft, ChevronRight, FileText, RotateCcw, RotateCw, Trash2, Undo2 } from 'lucide-react'
import { ExportBar, type PdfExport } from './controls'

const perPage = 36

export default function PageEditor({ file, angles, task }: { file: File; angles: number[]; task: PdfExport }) {
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [deleted, setDeleted] = useState<Set<number>>(new Set())
  const [rotations, setRotations] = useState<Record<number, number>>({})
  const [section, setSection] = useState(0)
  const remaining = angles.length - deleted.size
  const changed = deleted.size > 0 || Object.keys(rotations).length > 0
  const allSelected = remaining === selected.size
  const start = section * perPage
  function toggle(page: number) {
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(page)) next.delete(page)
      else next.add(page)
      return next
    })
  }
  function rotate(delta: number) {
    task.reset()
    setRotations(previous => {
      const next = { ...previous }
      selected.forEach(page => {
        const angle = ((next[page] ?? 0) + delta) % 360
        if (angle) next[page] = angle
        else delete next[page]
      })
      return next
    })
  }
  function remove() {
    task.reset()
    setDeleted(previous => new Set([...previous, ...selected]))
    setSelected(new Set())
  }
  function restore(page: number) {
    task.reset()
    setDeleted(previous => {
      const next = new Set(previous)
      next.delete(page)
      return next
    })
  }
  function submit() {
    const body = new FormData()
    body.append('file', file)
    const retainedRotations = Object.fromEntries(Object.entries(rotations).filter(([page]) => !deleted.has(Number(page))))
    body.append('rotations', JSON.stringify(retainedRotations))
    body.append('deletedPages', JSON.stringify([...deleted]))
    void task.run('edit', body)
  }
  return <>
    <div className="pdf-panel-body pdf-settings">
      <div className="pdf-section-heading"><h2>页面列表</h2>
        <button type="button" className="pdf-text-button" disabled={!changed || task.busy} onClick={() => {
          task.reset()
          setRotations({})
          setDeleted(new Set())
          setSelected(new Set())
        }}><RotateCcw size={14} />重置更改</button>
      </div>
      <div className="pdf-edit-actions" role="group" aria-label="批量页面操作">
        <button type="button" className="pdf-button" disabled={task.busy}
          onClick={() => setSelected(allSelected ? new Set() : new Set(angles.map((_, i) => i + 1).filter(page => !deleted.has(page))))}>
          {allSelected ? '取消全选' : '全选'}
        </button>
        {[90, 180, 270].map(angle => <button key={angle} type="button" className="pdf-button" disabled={task.busy || !selected.size}
          aria-label={'顺时针旋转 ' + angle + '°'} title={'顺时针旋转 ' + angle + '°'} onClick={() => rotate(angle)}>
          <RotateCw size={14} />{angle}°
        </button>)}
        <button type="button" className="pdf-button" disabled={task.busy || !selected.size || allSelected} onClick={remove}><Trash2 size={14} />删除所选</button>
        <span aria-live="polite">已选 {selected.size} 页{allSelected && ' · 至少保留 1 页'}</span>
      </div>
      <div className="pdf-pages" role="group" aria-label="按原始页码选择页面">
        {angles.slice(start, start + perPage).map((initialAngle, index) => {
          const page = start + index + 1
          const removed = deleted.has(page)
          const angle = ((initialAngle + (rotations[page] ?? 0)) % 360 + 360) % 360
          return <button key={page} type="button" disabled={task.busy}
            className={'pdf-page' + (removed ? ' pdf-page-removed' : '')}
            aria-pressed={removed ? undefined : selected.has(page)}
            aria-label={removed ? '恢复第 ' + page + ' 页' : '第 ' + page + ' 页，方向 ' + angle + '°'}
            onClick={() => removed ? restore(page) : toggle(page)}>
            <span className="pdf-page-mark" aria-hidden="true">{selected.has(page) && <Check size={11} />}</span>
            {removed ? <Undo2 size={20} /> : <FileText size={22} style={{ transform: 'rotate(' + angle + 'deg)' }} />}
            <strong>第 {page} 页</strong>
            <small>{removed ? '已删除 · 恢复' : angle + '°'}</small>
          </button>
        })}
      </div>
      {angles.length > perPage && <div className="pdf-pagination">
        <button type="button" className="pdf-icon-button" disabled={section === 0} onClick={() => setSection(section - 1)}
          aria-label="上一组页面"><ChevronLeft size={16} /></button>
        <span>{start + 1}–{Math.min(start + perPage, angles.length)} / {angles.length} 页</span>
        <button type="button" className="pdf-icon-button" disabled={start + perPage >= angles.length} onClick={() => setSection(section + 1)}
          aria-label="下一组页面"><ChevronRight size={16} /></button>
      </div>}
    </div>
    <ExportBar task={task} enabled={changed} label="导出 PDF" onSubmit={submit}
      summary={'保留 ' + remaining + ' 页 · 删除 ' + deleted.size + ' 页'} />
  </>
}

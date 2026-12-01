import { useState } from 'react'
import { ChevronsLeftRight, Image as ImageIcon, ScanLine } from 'lucide-react'
import { bytes, sizeChange, type QueueItem } from './model'

export default function Comparison({ item }: { item: QueueItem }) {
  const [split, setSplit] = useState(50)
  const [outputError, setOutputError] = useState(false)
  const { result } = item
  const original = item.unreadable
    ? <span className="is-no-preview"><ImageIcon size={24} />浏览器无法预览这张原图</span>
    : <img src={item.url} alt={`原图 ${item.file.name}`} draggable={false} />

  return <section className="is-card is-preview" aria-label={result ? '处理前后对比' : '原图预览'}>
    <div className="is-card-head">
      <h2><ScanLine size={19} />{result ? '处理前后对比' : '原图预览'}</h2>
      {result && <span className={'is-saving' + (result.outputSize > result.inputSize ? ' is-growth' : '')}>{sizeChange(result)}</span>}
    </div>
    <div className="is-stage">
      {result && <div className="is-layer">{outputError
        ? <span className="is-no-preview"><ImageIcon size={24} />浏览器无法预览此格式，可下载查看</span>
        : <img src={result.previewUrl} alt={`处理后 ${result.outputName}`} onError={() => setOutputError(true)} draggable={false} />}
      </div>}
      <div className="is-layer" style={result ? { clipPath: `inset(0 ${100 - split}% 0 0)` } : undefined}>{original}</div>
      {result && <>
        <span className="is-before-tag">处理前</span><span className="is-after-tag">处理后</span>
        <div aria-hidden="true" className="is-divider" style={{ left: split + '%' }}>
          <i><ChevronsLeftRight size={18} /></i>
        </div>
        <input type="range" className="is-split-input" aria-label="处理前后对比滑块" aria-valuetext={`原图 ${split}%`}
          min="0" max="100" value={split} onChange={event => setSplit(Number(event.target.value))} />
      </>}
    </div>
    <div className="is-preview-caption">
      <div><strong title={item.file.name}>{item.file.name}</strong><span>原图 · {item.width && item.height ? `${item.width} × ${item.height} · ` : ''}{bytes(item.file.size)}</span></div>
      {result && <div><strong title={result.outputName}>{result.outputName}</strong><span>输出 · {result.width} × {result.height} · {bytes(result.outputSize)}</span></div>}
    </div>
  </section>
}

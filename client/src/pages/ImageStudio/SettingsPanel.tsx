import { LoaderCircle, Play, SlidersHorizontal } from 'lucide-react'
import { formats, positions, type Settings } from './model'

interface Props {
  settings: Settings
  setSettings: (settings: Settings) => void
  busy: boolean
  progress: { done: number; total: number } | null
  count: number
  hasFiles: boolean
  error: string
  onRun: () => void
}

export default function SettingsPanel({ settings, setSettings, busy, progress, count, hasFiles, error, onRun }: Props) {
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => setSettings({ ...settings, [key]: value })
  return <form className="is-card is-settings" onSubmit={event => { event.preventDefault(); onRun() }}>
    <div className="is-card-head"><h2><SlidersHorizontal size={19} />处理设置</h2></div>
    <fieldset className="is-fields" disabled={busy} aria-label="批量处理设置">
      <div>
        <span className="is-label" id="is-format-label">输出格式</span>
        <div className="is-formats" role="group" aria-labelledby="is-format-label">
          {(Object.keys(formats) as (keyof typeof formats)[]).map(id =>
            <button type="button" key={id} aria-pressed={settings.format === id} onClick={() => set('format', id)}>{formats[id]}</button>
          )}
        </div>
      </div>
      <div>
        <label className="is-pair" htmlFor="is-quality"><span>输出画质</span><output>{settings.quality}</output></label>
        <input id="is-quality" className="is-range" type="range" min="1" max="100"
          value={settings.quality} onChange={event => set('quality', Number(event.target.value))} />
        <div className="is-range-ends" aria-hidden="true"><span>更小体积</span><span>更高画质</span></div>
      </div>
      <div className="is-section-start">
        <label className="is-label" htmlFor="is-size-mode">输出尺寸</label>
        <select id="is-size-mode" value={settings.mode} onChange={event => set('mode', event.target.value as Settings['mode'])}>
          <option value="none">保持原尺寸</option><option value="fit">等比缩放</option><option value="crop">居中裁剪</option>
        </select>
        {settings.mode !== 'none' && <>
          <div className="is-dimensions">
            <label>宽度（px）<input type="number" min="1" max="16383" step="1" value={settings.width}
              placeholder={settings.mode === 'fit' ? '自动' : '宽度'} onChange={event => set('width', event.target.value)} /></label>
            <label>高度（px）<input type="number" min="1" max="16383" step="1" value={settings.height}
              placeholder={settings.mode === 'fit' ? '自动' : '高度'} onChange={event => set('height', event.target.value)} /></label>
          </div>
          {settings.mode === 'fit' && <small className="is-hint">两边都填写时，图片按比例缩放至框内。</small>}
        </>}
      </div>
      <div className="is-section-start">
        <label className="is-switch"><span>文字水印</span><input type="checkbox" checked={settings.watermark}
          onChange={event => set('watermark', event.target.checked)} /><i aria-hidden="true" /></label>
        {settings.watermark && <div className="is-watermark">
          <label>水印文字<input type="text" value={settings.text} placeholder="输入水印内容"
            onChange={event => set('text', event.target.value)} /></label>
          <div className="is-dimensions">
            <label>字号（px）<input type="number" min="1" max="512" step="1" value={settings.fontSize}
              onChange={event => set('fontSize', event.target.value)} /></label>
            <label>水印位置<select value={settings.position} onChange={event => set('position', event.target.value as Settings['position'])}>
              {Object.entries(positions).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>
          </div>
          <div>
            <label htmlFor="is-opacity" className="is-pair"><span>不透明度</span><output>{settings.opacity}%</output></label>
            <input id="is-opacity" className="is-range" type="range" min="0" max="100" value={settings.opacity}
              onChange={event => set('opacity', Number(event.target.value))} />
          </div>
        </div>}
      </div>
    </fieldset>
    <div className="is-run">
      {error && <p className="is-error" role="status">{error}</p>}
      {progress && <progress value={progress.done} max={progress.total} aria-label="批量处理进度" />}
      <button type="submit" className="is-primary" disabled={busy || !count || !!error}>
        {progress ? <><LoaderCircle size={16} className="is-spin" />处理进度 {progress.done} / {progress.total}</> :
          <><Play size={16} />{count ? `开始处理（${count} 张）` : hasFiles ? '处理已完成' : '开始处理'}</>}
      </button>
    </div>
  </form>
}

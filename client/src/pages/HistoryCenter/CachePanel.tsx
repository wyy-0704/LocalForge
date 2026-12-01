import { Brush, FolderDown, FolderUp, HardDrive, Trash2 } from 'lucide-react'
import { formatBytes, useResource, type CacheUsage } from './api'

export type ClearMode = 'expired' | 'all'
interface Props {
  revision: number
  onClear: (mode: ClearMode, days: number) => void
  onRefresh: () => void
}

export default function CachePanel({ revision, onClear, onRefresh }: Props) {
  const { data, error } = useResource<CacheUsage>('/cache', revision, 30000)
  return <section className="workspace-card hc-panel hc-cache" aria-labelledby="hc-cache-title">
    <header className="hc-panel-header">
      <h2 id="hc-cache-title"><HardDrive size={19} aria-hidden="true" />缓存管理</h2>
      {data && <span className="hc-note">共占用 {formatBytes(data.uploads.bytes + data.outputs.bytes)}</span>}
    </header>
    {data ? <>
      <div className="hc-usage-grid">
        {(['uploads', 'outputs'] as const).map(kind => {
          const Icon = kind === 'uploads' ? FolderUp : FolderDown
          const usage = data[kind]
          return <div className="hc-usage" key={kind}>
            <div className="hc-usage-heading"><Icon size={18} aria-hidden="true" />
              <strong>{kind === 'uploads' ? '上传缓存' : '输出缓存'}</strong></div>
            <div className="hc-usage-values"><b>{formatBytes(usage.bytes)}</b><span>{usage.files} 个文件</span></div>
            <code>data/{kind}/</code>
          </div>
        })}
      </div>
      <footer className="hc-cache-footer">
        <span className="hc-note">清理过期缓存将删除最后修改已满 {data.retentionDays} 天的文件。</span>
        <div className="hc-buttons">
          <button type="button" className="hc-button" onClick={() => onClear('expired', data.retentionDays)}><Brush size={15} />清理过期缓存</button>
          <button type="button" className="hc-button hc-remove" onClick={() => onClear('all', data.retentionDays)}><Trash2 size={15} />清理全部缓存</button>
        </div>
      </footer>
    </> : <div className="hc-feedback" role={error ? 'alert' : 'status'}>
      {error || '正在统计缓存…'} {error && <button className="hc-text-button" type="button" onClick={onRefresh}>重试</button>}
    </div>}
  </section>
}

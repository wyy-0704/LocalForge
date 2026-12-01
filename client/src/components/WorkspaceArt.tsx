import { Check, Clock3, Film, Image as ImageIcon, Music2, Play } from 'lucide-react'
import type { WorkspaceId } from '../workspaces'

function PrintArt() {
  return <div className="print-collection">
    <div className="print-back"><div className="scatter-pattern" /></div>
    <div className="photo-mount">
      <div className="landscape">
        <i className="sun" /><i className="peak peak-far" /><i className="peak peak-near" />
        <i className="peak peak-shadow" /><i className="photo-grain" />
      </div>
      <div className="print-footer"><i /><span /><span /><span /></div>
    </div>
    <div className="art-chip print-chip"><ImageIcon size={24} /></div>
  </div>
}

function DocumentArt() {
  return <div className="document-collection">
    <div className="document-back"><div className="document-stamp" /></div>
    <div className="document-front">
      <div className="document-heading" /><div className="document-subtitle" />
      <div className="document-graph"><i /><i /><i /><i /><i /><i /><i /></div>
      <div className="paper-line" /><div className="paper-line short" />
    </div>
    <div className="paperclip" />
  </div>
}

function MediaArt() {
  return <div className="media-collection">
    <div className="audio-leaf">
      {[13, 25, 37, 20, 44, 57, 32, 17, 39, 50, 26, 37, 17].map((height, i) =>
        <i key={i} style={{ height }} />)}
    </div>
    <div className="film-frame">
      <div className="film-teeth" />
      <div className="film-scene"><span /><Play size={32} fill="currentColor" /></div>
      <div className="film-teeth" />
    </div>
    <div className="art-chip media-chip"><Music2 size={22} /></div>
  </div>
}

function HistoryArt() {
  return <div className="history-collection">
    <div className="folder-back" /><div className="ledger">
      <div className="ledger-title" />
      {[ImageIcon, Film, Check].map((Icon, i) => <div className="ledger-line" key={i}>
        <Icon size={13} /><i /><i />
      </div>)}
    </div>
    <div className="folder-front"/><div className="art-chip history-chip"><Clock3 size={23} /></div>
  </div>
}

const illustrations = { image: PrintArt, pdf: DocumentArt, media: MediaArt, history: HistoryArt }

export default function WorkspaceArt({ kind }: { kind: WorkspaceId }) {
  const Illustration = illustrations[kind]
  return <div className={`art-canvas art-canvas--${kind}`} aria-hidden="true">
    <i className="registration top-left" /><i className="registration top-right" />
    <i className="registration bottom-left" /><i className="registration bottom-right" />
    <div className="art-construction"><div className="art-orbit" /><div className="art-orbit orbit-inner" /></div>
    <div className="art-object"><Illustration /></div>
  </div>
}

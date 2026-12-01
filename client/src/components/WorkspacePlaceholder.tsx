import WorkspaceArt from './WorkspaceArt'
import { workspaces, type WorkspaceId } from '../workspaces'

type Props = { kind: WorkspaceId; message: string; detail: string }

export default function WorkspacePlaceholder({ kind, message, detail }: Props) {
  const { icon: Icon, title, intro } = workspaces[kind]
  return <section className="workspace" aria-labelledby="page-title" key={kind}>
    <header className="workspace-heading">
      <h1 id="page-title">{title}</h1>
      <p>{intro}</p>
    </header>
    <div className="workspace-card">
      <WorkspaceArt kind={kind} />
      <div className="empty-message">
        <div className={`module-emblem module-emblem--${kind}`}><Icon size={23} aria-hidden="true" /></div>
        <div><h2>{message}</h2><p>{detail}</p></div>
      </div>
    </div>
  </section>
}

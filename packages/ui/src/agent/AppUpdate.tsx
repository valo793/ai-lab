import { Icon } from '../conversation'
import { Popover } from '../controls'
import type { AppUpdateState } from './useAppUpdate'

const warnings = {
  draft: 'O texto e os anexos que você ainda não enviou serão perdidos.',
  unsaved: 'As conversas abertas não estão guardadas e serão perdidas.',
}

/** What changed, how the download is going and what to do next. */
export function UpdateDetails({ state, onLater }: { state: AppUpdateState; onLater?: () => void }) {
  const { update, phase, percent, problem, risk, download, restart } = state
  if (!update) return null
  const working = phase === 'downloading' || phase === 'restarting'
  const hint = phase === 'downloading' ? 'Pode continuar usando enquanto baixa.'
    : phase === 'restarting' ? 'O app já volta.'
      : risk === 'task' ? phase === 'ready' ? 'A versão nova está pronta. Espere a tarefa terminar para reabrir.' : 'Há uma tarefa em andamento. Dá para baixar agora e reabrir depois.'
        : phase === 'ready' ? 'A versão nova está pronta para usar.' : 'O app fecha e abre de novo sozinho.'
  return <div className="update-details">
    <p>{update.version}, você usa a {update.current}</p>
    {update.notes.length > 0 && <ul>{update.notes.map(note => <li key={note}>{note}</li>)}</ul>}
    {phase === 'downloading' && <progress aria-label="Download" max={100} value={percent} />}
    <p className="update-hint" role="status">{hint}</p>
    {!working && (risk === 'draft' || risk === 'unsaved') && <p className="update-risk"><Icon name="alert" /><span>{warnings[risk]}</span></p>}
    {problem && <p className="update-problem" role="alert">{problem}</p>}
    {!working && <div className="update-actions">
      {onLater && <button type="button" onClick={onLater}>Depois</button>}
      {phase === 'ready' ? <button type="button" className="primary" disabled={risk === 'task'} onClick={() => void restart()}>Reabrir agora</button>
        : <button type="button" className="primary" onClick={() => void download()}>{problem ? 'Tentar de novo' : 'Atualizar'}</button>}
    </div>}
  </div>
}

/** Shows up only when there is a newer version. */
export function AppUpdate({ state }: { state: AppUpdateState }) {
  const { update, phase, percent, open, setOpen } = state
  if (!update) return null
  const label = phase === 'downloading' ? `Baixando ${percent}%` : phase === 'restarting' ? 'Reabrindo' : phase === 'ready' ? 'Reabrir' : 'Atualizar'
  return <div className="app-update">
    <Popover label="Versão nova do AI Lab" side="bottom" align="end" className="update-trigger" panelClass="update-panel" open={open} onOpenChange={setOpen}
      trigger={<><Icon name="arrow" /><span>{label}</span></>}>
      <h2>Versão nova do AI Lab</h2>
      <UpdateDetails state={state} onLater={() => setOpen(false)} />
    </Popover>
  </div>
}

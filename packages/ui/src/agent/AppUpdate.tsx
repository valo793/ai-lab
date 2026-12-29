import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '../conversation'
import { Popover } from '../controls'
import type { AppUpdater, AvailableUpdate, RestartRisk } from './contract'

const EVERY = 4 * 60 * 60 * 1000
const warnings = {
  draft: 'O texto e os anexos que você ainda não enviou serão perdidos.',
  unsaved: 'As conversas abertas não estão guardadas e serão perdidas.',
}
const reason = (error: unknown) => (error as { message?: string } | null)?.message || 'Não foi possível atualizar. Tente de novo.'

/** Shows up only when there is a newer version. The app restarts by itself only if the user would lose nothing they were not told about. */
export function AppUpdate({ updater, risk }: { updater: AppUpdater; risk: RestartRisk }) {
  const [update, setUpdate] = useState<AvailableUpdate | null>(null)
  const [phase, setPhase] = useState<'found' | 'downloading' | 'ready' | 'restarting'>('found')
  const [percent, setPercent] = useState(0)
  const [problem, setProblem] = useState('')
  const [open, setOpen] = useState(false)
  const latest = useRef({ risk, phase })
  useEffect(() => { latest.current = { risk, phase } })

  useEffect(() => {
    let active = true
    const look = async () => {
      if (latest.current.phase !== 'found') return
      try {
        const found = await updater.check()
        if (active && latest.current.phase === 'found') setUpdate(found)
      } catch { /* No internet is not a problem to report: the next look may work. */ }
    }
    void look()
    const timer = setInterval(() => void look(), EVERY)
    return () => { active = false; clearInterval(timer) }
  }, [updater])

  const restart = useCallback(async () => {
    setProblem('')
    setPhase('restarting')
    try { await updater.restart() } catch (error) {
      setProblem(reason(error))
      setPhase('ready')
    }
  }, [updater])

  async function download() {
    const accepted = risk
    setProblem('')
    setPercent(0)
    setPhase('downloading')
    try {
      await updater.download(setPercent)
    } catch (error) {
      setProblem(reason(error))
      setPhase('found')
      return
    }
    const now = latest.current.risk
    if (now === null || (now !== 'task' && now === accepted)) await restart()
    else {
      setPhase('ready')
      setOpen(true)
    }
  }

  if (!update) return null
  const working = phase === 'downloading' || phase === 'restarting'
  const label = phase === 'downloading' ? `Baixando ${percent}%` : phase === 'restarting' ? 'Reabrindo' : phase === 'ready' ? 'Reabrir' : 'Atualizar'
  const hint = phase === 'downloading' ? 'Pode continuar usando enquanto baixa.'
    : phase === 'restarting' ? 'O app já volta.'
      : risk === 'task' ? phase === 'ready' ? 'A versão nova está pronta. Espere a tarefa terminar para reabrir.' : 'Há uma tarefa em andamento. Dá para baixar agora e reabrir depois.'
        : phase === 'ready' ? 'A versão nova está pronta para usar.' : 'O app fecha e abre de novo sozinho.'
  return <div className="app-update">
    <Popover label="Versão nova do AI Lab" side="bottom" align="end" className="update-trigger" panelClass="update-panel" open={open} onOpenChange={setOpen}
      trigger={<><Icon name="arrow" /><span>{label}</span></>}>
      <h2>Versão nova do AI Lab</h2>
      <p className="update-version">{update.version}, você usa a {update.current}</p>
      {update.notes.length > 0 && <ul>{update.notes.map(note => <li key={note}>{note}</li>)}</ul>}
      {phase === 'downloading' && <progress aria-label="Download" max={100} value={percent} />}
      <p className="update-hint" role="status">{hint}</p>
      {!working && (risk === 'draft' || risk === 'unsaved') && <p className="update-risk"><Icon name="alert" /><span>{warnings[risk]}</span></p>}
      {problem && <p className="update-problem" role="alert">{problem}</p>}
      {!working && <div className="update-actions">
        <button type="button" onClick={() => setOpen(false)}>Depois</button>
        {phase === 'ready' ? <button type="button" className="primary" disabled={risk === 'task'} onClick={() => void restart()}>Reabrir agora</button>
          : <button type="button" className="primary" onClick={() => void download()}>{problem ? 'Tentar de novo' : 'Atualizar'}</button>}
      </div>}
    </Popover>
  </div>
}

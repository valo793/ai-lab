import { useCallback, useEffect, useRef, useState } from 'react'
import { LetterStar } from '../Star'
import { FULL_DETAIL } from '../starDrawing'
import { Icon } from '../conversation'
import { seconds } from './Activity'
import { modelOption } from './models'
import type { Stage } from './useStartup'

/** How refined the star gets in each stage. While the model loads it slows down, never reaching the end: the time is unknown. */
function useDetail(stage: Stage) {
  const state = useRef({ stage, since: 0, last: 0, detail: .1 })
  return useCallback(() => {
    const now = performance.now() / 1000, it = state.current
    if (!it.last || it.stage !== stage) { it.stage = stage; it.since = now }
    const waited = now - it.since
    const goal = stage === 'ready' ? FULL_DETAIL + .2 : stage === 'connecting' ? .9 * (1 - 1 / (1 + waited)) : stage === 'preparing' ? .9 + 1.5 * (1 - 1 / (1 + waited / 6)) : it.detail
    it.detail += Math.min(Math.max(0, goal - it.detail), 3 * Math.min(.1, now - (it.last || now)))
    it.last = now
    return it.detail
  }, [stage])
}

/** Covers the window while the server answers and the model loads. The app is already usable behind it. */
export function Startup({ stage, model, message, problem, onEnter, onRetry, onConnections }: {
  stage: Stage; model?: string; message?: string; /** Why the server does not answer, when the app knows. */ problem?: string; onEnter: () => void; onRetry: () => void; onConnections?: () => void
}) {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const since = Date.now()
    const timer = setInterval(() => setElapsed(Date.now() - since), 500)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    if (stage !== 'ready') return
    const timer = setTimeout(onEnter, 1400)
    return () => clearTimeout(timer)
  }, [stage, onEnter])

  const detail = useDetail(stage)
  const name = model ? modelOption(model).label : 'o modelo'
  const title = { connecting: problem ? 'Sem conexão' : 'Conectando', preparing: `Preparando ${name}`, ready: 'Tudo pronto', failed: 'O modelo não carregou' }[stage]
  const hint = {
    connecting: problem ? problem : elapsed < 15_000 ? 'Procurando o seu servidor.' : 'O servidor ainda não respondeu. Continuo tentando.',
    preparing: elapsed < 12_000 ? 'Só um instante.' : 'Ele estava descansando. Pode levar uns 3 minutos.',
    ready: 'Bom trabalho.', failed: message || 'O servidor respondeu com erro.',
  }[stage]
  const at = stage === 'connecting' ? 0 : stage === 'ready' ? 2 : 1

  return <section className="startup" data-tauri-drag-region data-stage={stage} aria-label="Abrindo o AI Lab">
    <LetterStar rows={32} detail={detail} />
    <div role="status"><h2 key={title}>{title}</h2><p key={hint}>{hint}</p></div>
    <ol className="startup-steps">{['Servidor', 'Modelo'].map((step, index) => {
      const state = index < at ? 'done' : index > at ? 'next' : stage === 'failed' ? 'failed' : 'now'
      return <li key={step} data-state={state}><span className="startup-line" />
        <span className="startup-step">{state === 'done' && <Icon name="check" />}{state === 'failed' && <Icon name="close" />}{step}</span></li>
    })}</ol>
    <div className="startup-foot">{stage === 'failed' ? <>
      <button type="button" className="button-outline" onClick={onEnter}>Entrar assim mesmo</button>
      <button type="button" className="primary" onClick={onRetry}>Tentar de novo</button>
    </> : problem && stage === 'connecting' ? <>
      <button type="button" className="button-outline" onClick={onEnter}>Entrar assim mesmo</button>
      <button type="button" className="primary" onClick={onConnections}>Ver conexões</button>
    </> : stage !== 'ready' && elapsed >= 3000 && <button type="button" className="button-quiet" onClick={onEnter}>
      Entrar enquanto carrega <span className="elapsed" aria-hidden="true">{seconds(Math.floor(elapsed / 1000) * 1000)}</span></button>}</div>
  </section>
}

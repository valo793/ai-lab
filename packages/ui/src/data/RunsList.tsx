import { count, lasted, readAt } from './format'
import type { PipelineRun } from './contract'

const states = {
  rodando: { dot: 'running', name: 'Rodando' }, certo: { dot: 'ok', name: 'Deu certo' }, aviso: { dot: 'waiting', name: 'Pede atenção' }, falhou: { dot: 'failed', name: 'Falhou' }
} as const
export const Situation = ({ run }: { run: PipelineRun }) => <span className="dot" data-state={states[run.situacao].dot} role="img" aria-label={states[run.situacao].name} title={states[run.situacao].name} />

const time = (run: PipelineRun) => (run.fim ? Date.parse(run.fim) : Date.now()) - Date.parse(run.inicio)

function summary({ situacao, motivo, novidades, registro }: PipelineRun) {
  if (situacao === 'rodando') return 'Rodando agora'
  if (situacao !== 'certo') return motivo ?? registro.at(-1)?.texto ?? states[situacao].name
  if (!novidades.length) return 'Nada novo'
  const names = novidades.slice(0, 2).map(({ nome }) => nome).join(', ')
  return novidades.length > 2 ? `${names} e mais ${novidades.length - 2}` : names
}

function Run({ run }: { run: PipelineRun }) {
  return <details className="run"><summary><Situation run={run} /><span>{readAt(run.inicio)}</span><span data-quiet={quiet(run) || undefined}>{summary(run)}</span><small>{lasted(time(run))}</small></summary>
    <div>
      {run.novidades.length > 0 && <ul>{run.novidades.map(({ nome, texto }, at) => <li key={at}><span>{nome}</span><small>{texto}</small></li>)}</ul>}
      {run.registro.length ? <pre>{run.registro.map(({ texto }) => texto).join('\n')}</pre> : <p className="muted">{run.situacao === 'rodando' ? 'Ainda não escreveu nada.' : 'Esta execução não escreveu nada.'}</p>}
    </div></details>
}

const quiet = ({ situacao, novidades }: PipelineRun) => situacao === 'certo' && !novidades.length

/** Most runs find nothing to do: those in a row become one line, so the ones that matter stand out. The newest is always alone. */
export function together(runs: PipelineRun[]) {
  const groups: PipelineRun[][] = []
  runs.forEach((run, at) => {
    const last = groups.at(-1)
    if (at > 1 && last && quiet(run) && quiet(last[0])) last.push(run)
    else groups.push([run])
  })
  return groups
}

const DAY = 48
function Strip({ runs }: { runs: PipelineRun[] }) {
  const shown = runs.slice(0, DAY).reverse()
  const longest = Math.max(...shown.map(time))
  const bad = shown.filter(({ situacao }) => situacao === 'falhou' || situacao === 'aviso').length
  const fresh = shown.filter(({ novidades }) => novidades.length).length
  return <figure className="runs-strip"><div role="img" aria-label={`Últimas ${shown.length} execuções: ${fresh} com novidade e ${bad} com problema`}>{shown.map(run =>
    <i key={run.id} data-kind={run.situacao === 'certo' ? run.novidades.length ? 'novidade' : undefined : run.situacao} style={{ height: `${Math.max(14, 100 * time(run) / longest)}%` }} title={`${readAt(run.inicio)} · ${summary(run)} · ${lasted(time(run))}`} />)}</div>
    <figcaption><span>{shown.length === 1 ? 'Última execução' : `Últimas ${shown.length} execuções`}</span>{fresh > 0 && <span><i data-kind="novidade" />{count(fresh, 'trouxe novidade', 'trouxeram novidade')}</span>}
      {bad > 0 && <span><i data-kind="falhou" />{count(bad, 'com problema', 'com problema')}</span>}</figcaption></figure>
}

export function RunsList({ runs }: { runs: PipelineRun[] }) {
  if (!runs.length) return <p className="muted">Nenhuma execução nos últimos 7 dias.</p>
  return <><Strip runs={runs} />
    <div className="runs">{together(runs).map(group => group.length === 1 ? <Run key={group[0].id} run={group[0]} /> :
      <details className="run" key={group.at(-1)!.id}><summary><span className="dot" /><span>{readAt(group[0].inicio)}</span><span data-quiet>{group.length} execuções sem novidade</span></summary>
        <div className="runs">{group.map(run => <Run key={run.id} run={run} />)}</div></details>)}</div></>
}

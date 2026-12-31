import { Notice } from '../controls'
import { Icon } from '../conversation'
import { SchemaIcon, isMedal } from './CatalogTree'
import type { DataPort, PipelineRuns } from './contract'
import { readAt } from './format'
import { RunsList, Situation } from './RunsList'
import { StagePane } from './StagePane'
import type { PipelinesState } from './usePipelines'

function Now({ runs: { agenda, itens: [last] }, waiting }: { runs: PipelineRuns; waiting: boolean }) {
  const words = { rodando: 'Rodando agora', certo: 'Deu certo', aviso: 'Pede atenção', falhou: 'Falhou' }
  return <p className="pipe-now" role="status">
    {waiting ? <><span className="dot" data-state="running" />Começando…</> : last ? <><Situation run={last} />{words[last.situacao]}{last.situacao !== 'rodando' && <span className="muted">{readAt(last.inicio)}</span>}</> : null}
    <span className="muted">{!agenda.ligada ? 'Agenda desligada' : agenda.proxima && `Próxima ${readAt(agenda.proxima)}`}</span></p>
}

export function PipelinePane({ state, port, onTable }: { state: PipelinesState; port: DataPort; onTable: (id: string) => void }) {
  const { pipelines, pipeline, stage, runs, failure, waiting, running } = state
  const nothing = pipelines && !pipeline
  return <section className="data-pane" aria-label="Pipeline" aria-busy={!pipelines && !failure}>
    <div className="data-column" key={pipeline?.id}>
      {pipeline && <>
        <div className="data-title"><h1>{pipeline.nome}</h1>
          {pipeline.execucoes?.pode_rodar && <button type="button" className="button-outline" disabled={!runs || waiting || running} onClick={() => void state.start()}><Icon name="play" />Rodar agora</button>}</div>
        {pipeline.descricao && <p className="data-lead">{pipeline.descricao}</p>}
        {runs && <Now runs={runs} waiting={waiting} />}
        <div className="flow-scroll"><ol className="flow pipe-flow" aria-label="Etapas" data-running={running || undefined}>{pipeline.etapas.map(({ id, nome, descricao }) => <li key={id}>
          <button type="button" aria-pressed={id === stage?.id} onClick={() => state.look(id === stage?.id ? undefined : id)}>
            <strong className="flow-schema">{isMedal(id) && <SchemaIcon id={id} />}{nome}</strong><small>{descricao}</small></button></li>)}</ol></div>
      </>}
      {failure && <div className="data-failure pipe-failure"><Notice>{failure}</Notice>{!pipelines && <button type="button" className="button-outline" onClick={() => void state.retry()}>Tentar de novo</button>}</div>}
      {nothing && <div className="data-empty"><h1>Nenhuma pipeline ainda</h1><p className="data-lead">Quando uma fonte tiver uma automação, ela aparece aqui.</p></div>}
      {!pipelines && !failure && <p className="muted data-loading" role="status">Abrindo…</p>}
      {pipeline && (stage ? <section className="pipe-stage" aria-labelledby="pipe-stage" key={stage.id}>
        <div className="data-title"><h2 id="pipe-stage">{stage.nome}</h2>{pipeline.execucoes && <button type="button" className="button-quiet" onClick={() => state.look(undefined)}>Ver execuções</button>}</div>
        <StagePane port={port} source={pipeline.id} stage={stage} onTable={onTable} /></section>
        : pipeline.execucoes && <section className="pipe-stage" aria-labelledby="pipe-runs"><h2 id="pipe-runs">Execuções</h2>
          {runs ? <RunsList runs={runs.itens} /> : !failure && <p className="muted data-loading" role="status">Abrindo…</p>}</section>)}
    </div>
  </section>
}

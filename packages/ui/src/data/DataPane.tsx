import { useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Notice } from '../controls'
import type { DataConcept, DataField, DataItem, DataSummary, DataValue } from './contract'
import { count, isNumber, period, show, typeName } from './format'
import type { DataState } from './useData'

function Value({ value, field }: { value: DataValue; field: DataField }) {
  const text = show(value, field)
  return text === null || text === '' ? <span className="data-blank">vazio</span> : <>{text}</>
}

function Fields({ item }: { item: DataItem }) {
  return <table className="data-fields"><thead><tr><th scope="col">Campo</th><th scope="col">O que significa</th><th scope="col">Exemplo</th></tr></thead>
    <tbody>{item.campos.map(field => <tr key={field.nome}>
      <th scope="row"><code>{field.nome}</code><small>{typeName(field)}</small></th>
      <td>{field.descricao || <span className="data-blank">Sem descrição</span>}</td><td><Value value={field.exemplo} field={field} /></td></tr>)}</tbody></table>
}

function Sample({ item }: { item: DataItem }) {
  if (!item.amostra.length) return <p className="muted">Ainda não há linhas aqui.</p>
  return <><div className="data-scroll" role="region" aria-label="Amostra das linhas" tabIndex={0}><table>
    <thead><tr>{item.campos.map(field => <th scope="col" key={field.nome} data-number={isNumber(field) || undefined}><code>{field.nome}</code></th>)}</tr></thead>
    <tbody>{item.amostra.map((row, at) => <tr key={at}>{item.campos.map((field, column) =>
      <td key={field.nome} data-number={isNumber(field) || undefined}><Value value={row[column]} field={field} /></td>)}</tr>)}</tbody>
  </table></div>
  {item.linhas > item.amostra.length && <p className="data-note">Mostrando {item.amostra.length} de {count(item.linhas, 'linha', 'linhas')}.</p>}</>
}

function Links({ items, empty, onSelect }: { items: (DataSummary & { onde?: string })[]; empty: string; onSelect: (id: string) => void }) {
  if (!items.length) return <p className="muted">{empty}</p>
  return <ul className="data-links">{items.map(item => <li key={item.id}><button type="button" onClick={() => onSelect(item.id)}>
    <span><strong>{item.nome}</strong><small>{item.descricao}</small></span>{item.onde && <small>{item.onde}</small>}</button></li>)}</ul>
}

function Tabs({ tabs }: { tabs: { name: string; content: ReactNode }[] }) {
  const [at, setAt] = useState(0)
  const id = useId()
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]
    if (!step) return
    const next = (at + step + tabs.length) % tabs.length
    setAt(next)
    event.currentTarget.querySelectorAll('button')[next].focus()
  }
  return <><div className="data-tabs" role="tablist" onKeyDown={move}>{tabs.map((tab, index) => <button type="button" role="tab" key={tab.name}
    id={`${id}-${index}`} aria-controls={`${id}-panel`} aria-selected={index === at} tabIndex={index === at ? 0 : -1} onClick={() => setAt(index)}>{tab.name}</button>)}</div>
  <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${at}`} key={at}>{tabs[at].content}</div></>
}

function Decision({ item, data }: { item: DataConcept; data: DataState }) {
  const [changing, setChanging] = useState(false)
  const question = useId()
  const { decisao } = item
  if (!decisao) return null
  if (decisao.decidida && !changing) return <p className="data-decided"><span>{decisao.pergunta}</span>
    <strong>{decisao.opcoes.find(option => option.id === decisao.em_uso)?.nome}</strong>
    <button type="button" className="button-quiet" onClick={() => setChanging(true)}>Mudar</button></p>
  return <section className="data-decision" aria-labelledby={question} data-open={!decisao.decidida || undefined}>
    <div><h2 id={question}>{decisao.pergunta}</h2>
      <p>{decisao.decidida ? 'A mudança vale para tudo que usa este conceito.' : 'Só você pode decidir. Escolha uma opção para fechar esta definição.'}</p></div>
    {decisao.opcoes.map(option => <button type="button" key={option.id} disabled={data.deciding}
      onClick={() => void data.decide(item.id, option.id).then(() => setChanging(false))}>
      <strong>{option.nome}{option.id === decisao.em_uso && <em>{decisao.decidida ? 'sua escolha' : 'valendo agora'}</em>}</strong><span>{option.exemplo}</span></button>)}
  </section>
}

function Rules({ item }: { item: DataConcept }) {
  if (!item.entra.length && !item.fora.length) return null
  return <div className="data-rules">
    {item.entra.length > 0 && <section><h2>Entra na conta</h2><ul>{item.entra.map(text => <li key={text}>{text}</li>)}</ul></section>}
    {item.fora.length > 0 && <section><h2>Fica de fora</h2><ul>{item.fora.map(({ texto, linhas }) => <li key={texto}>{texto}<b>{linhas}</b></li>)}</ul></section>}
  </div>
}

export function DataPane({ data }: { data: DataState }) {
  const { item, catalog, failure } = data
  const open = (id: string) => void data.select(id)
  const nothing = catalog && !data.selected
  return <section className="data-pane" aria-label="Dados" aria-busy={!item && !failure && !nothing}>
    <div className="data-column" key={item?.id}>
      {failure && <div className="data-failure"><Notice>{failure}</Notice>
        {!item && <button type="button" className="button-outline" onClick={() => void data.retry()}>Tentar de novo</button>}</div>}
      {nothing && <p className="muted">Nenhuma fonte conectada ainda.</p>}
      {!item && !failure && !nothing && <p className="muted data-loading" role="status">Abrindo…</p>}
      {item && <>
        {item.tipo === 'tabela' && <p className="data-place">{item.onde}</p>}
        <h1>{item.nome}</h1>
        <p className="data-lead">{item.descricao || 'Esta tabela ainda não tem descrição.'}</p>
        <p className="muted">{count(item.linhas, 'linha', 'linhas')}{item.periodo && ` ${period(item.periodo)}`}</p>
        {item.tipo === 'conceito' && <><Decision item={item} data={data} /><Rules item={item} /></>}
        <Tabs tabs={[
          { name: 'Campos', content: <Fields item={item} /> },
          { name: 'Amostra', content: <Sample item={item} /> },
          ...item.tipo === 'conceito' ? [
            { name: 'De onde vem', content: <Links items={item.origem} empty="Este conceito não usa nenhuma tabela conhecida." onSelect={open} /> },
            { name: 'SQL', content: <pre className="data-sql">{item.sql}</pre> },
          ] : [{ name: 'Onde é usada', content: <Links items={item.usado_em} empty="Nenhum conceito usa esta tabela." onSelect={open} /> }],
        ]} />
      </>}
    </div>
  </section>
}

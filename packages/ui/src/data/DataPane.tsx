import { useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Notice } from '../controls'
import { Icon } from '../conversation'
import { Decoded } from '../Decoded'
import { FileBadge } from '../workspace/parts'
import { Code } from '../workspace/CodeEditor'
import { fileName } from '../workspace/useFiles'
import type { DataConcept, DataItem } from './contract'
import { copied, count, period, typeName } from './format'
import { Rows, Value } from './Rows'
import type { DataState } from './useData'

function Fields({ item }: { item: DataItem }) {
  return <table className="data-fields"><thead><tr><th scope="col">Coluna</th><th scope="col">O que significa</th><th scope="col">Exemplo</th></tr></thead>
    <tbody>{item.campos.map(field => <tr key={field.nome}>
      <th scope="row"><code>{field.nome}</code><small>{typeName(field)}</small></th>
      <td>{field.descricao || <span className="data-blank">Sem descrição</span>}</td><td><Value value={field.exemplo} field={field} /></td></tr>)}</tbody></table>
}

function Sample({ item }: { item: DataItem }) {
  if (!item.amostra.length) return <p className="muted">Ainda não há linhas aqui.</p>
  return <><Rows fields={item.campos} rows={item.amostra} />
  {item.linhas > item.amostra.length && <p className="data-note">Mostrando {item.amostra.length} de {count(item.linhas, 'linha', 'linhas')}.</p>}</>
}

const layer = /^(?:bronze|silver|gold)$/i
const schemaOf = (id: string) => id.split('.')[1]

function Lineage({ item, onSelect }: { item: DataItem; onSelect: (id: string) => void }) {
  if (item.linhagem.length < 2) return <p className="muted">Nada alimenta esta tabela, e nenhuma outra a usa.</p>
  return <div className="flow-scroll"><ol className="flow" aria-label="Linhagem">{item.linhagem.map((column, at) => <li key={at}>{column.map(step => {
    const schema = schemaOf(step.id)
    return <button type="button" key={step.id} aria-current={step.id === item.id ? 'true' : undefined} title={step.id} onClick={() => onSelect(step.id)}>
      <strong>{layer.test(schema) && <Icon name="schema" />}<span>{step.nome}</span></strong>
      <small>{schema}</small><small>{step.linhas === null ? 'Fora do ar' : count(step.linhas, 'linha', 'linhas')}</small></button>
  })}</li>)}</ol></div>
}

export type Uses = { onFile: (id: string) => void; onNotebook: (id: string) => void }
function Used({ item, onFile, onNotebook }: { item: DataItem } & Uses) {
  if (!item.arquivos.length && !item.notebooks.length) return null
  return <section className="data-used"><h2>Usada em</h2><ul className="data-links">
    {item.arquivos.map(file => <li key={file.id}><button type="button" onClick={() => onFile(file.id)}><FileBadge tipo={file.tipo} /><span>{fileName(file)}</span></button></li>)}
    {item.notebooks.map(notebook => <li key={notebook.id}><button type="button" onClick={() => onNotebook(notebook.id)}><Icon name="notebook" /><span>{notebook.nome}</span></button></li>)}
  </ul></section>
}

function Address({ id }: { id: string }) {
  const [done, setDone] = useState(false)
  return <p className="data-address"><code>{id}</code><button type="button" className="icon-button" aria-label="Copiar nome" title={done ? 'Copiado' : 'Copiar nome'}
    onClick={() => void navigator.clipboard?.writeText(id).then(() => setDone(true), () => {})}><Icon name={done ? 'check' : 'copy'} /></button></p>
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
      <p>{decisao.decidida ? 'A mudança vale para tudo que usa esta tabela.' : 'Só você pode decidir. Escolha uma opção para fechar esta definição.'}</p></div>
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

export function DataPane({ data, onQuery, ...uses }: { data: DataState; onQuery?: (item: DataItem) => void } & Uses) {
  const { item, catalog, failure } = data
  const open = (id: string) => void data.select(id)
  const nothing = catalog && !data.selected
  const copy = item?.atualizado_em && copied(item.atualizado_em)
  return <section className="data-pane" aria-label="Catálogo" aria-busy={!item && !failure && !nothing}>
    <div className="data-column" key={item?.id}>
      {failure && <div className="data-failure"><Notice>{failure}</Notice>
        {!item && <button type="button" className="button-outline" onClick={() => void data.retry()}>Tentar de novo</button>}</div>}
      {nothing && <div className="data-empty"><h1>Nenhum dado chegou ainda</h1>
        <p className="data-lead">O serviço está no ar, à espera da primeira cópia de uma fonte.</p>
        <button type="button" className="button-outline" onClick={() => void data.retry()}>Ver de novo</button></div>}
      {!item && !failure && !nothing && <p className="muted data-loading" role="status">Abrindo…</p>}
      {item && <>
        <div className="data-title"><h1><Decoded key={item.id} time={520}>{item.nome}</Decoded></h1>
          {onQuery && <button type="button" className="button-outline" onClick={() => onQuery(item)}><Icon name="query" />Consultar</button>}</div>
        <Address key={item.id} id={item.id} />
        {item.descricao && <p className="data-lead">{item.descricao}</p>}
        <p className="muted">{count(item.linhas, 'linha', 'linhas')}{item.periodo && ` ${period(item.periodo)}`}{copy && !copy.late && ` · atualizada ${copy.when}`}</p>
        {copy && copy.late && <p className="ws-late"><Icon name="alert" />Os dados pararam de chegar. Os últimos são de {copy.when}.</p>}
        {item.tipo === 'conceito' && <Decision item={item} data={data} />}
        <Tabs tabs={[
          { name: 'Amostra', content: <Sample item={item} /> },
          { name: 'Colunas', content: <Fields item={item} /> },
          { name: 'Linhagem', content: <><Lineage item={item} onSelect={open} /><Used item={item} {...uses} /></> },
          ...item.tipo === 'conceito' ? [{ name: 'Definição', content: <><Rules item={item} /><pre className="data-sql"><Code code={item.sql} language="sql" /></pre></> }] : [],
        ]} />
      </>}
    </div>
  </section>
}

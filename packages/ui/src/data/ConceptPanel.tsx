import { useId, useState } from 'react'
import { Notice, OptionList, Popover, Select, type Option } from '../controls'
import { Icon } from '../conversation'
import { Editable } from '../workspace/parts'
import { tableName } from './CatalogTree'
import type { Concept, ConceptDraft, ConceptField, ConceptLink, DataItem, DataPort, FilterOperator } from './contract'
import { Address, Tabs } from './DataPane'
import { count, show, typeName } from './format'
import { freeName, MoreMenu, tableFrom } from './LabPane'
import { Rows } from './Rows'
import { conceptAddress, type OntologiesState, type OntologyDoc } from './useOntologies'
import { useAnswer } from './usePipelines'

const operators: { value: FilterOperator; label: string }[] = [
  { value: 'igual', label: 'é' }, { value: 'diferente', label: 'não é' }, { value: 'contem', label: 'contém' }, { value: 'maior', label: 'é maior que' },
  { value: 'menor', label: 'é menor que' }, { value: 'preenchido', label: 'está preenchido' }, { value: 'vazio', label: 'está vazio' }]
const valueless = (operator: FilterOperator) => operator === 'vazio' || operator === 'preenchido'

/** Keeps what is being written and hands it over when the person leaves the field. */
function Written({ value, onSave, required = false, ...field }: { label: string; value: string; onSave: (value: string) => void; required?: boolean; placeholder?: string; className?: string; long?: boolean; start?: boolean; limit?: number }) {
  const [text, setText] = useState(value)
  return <Editable {...field} value={text} onChange={setText} onDone={() => {
    const next = text.trim()
    if (required && !next) return setText(value)
    if (next !== value) onSave(next)
  }} />
}

type Change = (change: Partial<ConceptDraft>) => void
function Fields({ concept, base, onChange }: { concept: ConceptDraft; base: DataItem; onChange: Change }) {
  const { campos, chave, ligacoes } = concept
  const known = new Map(base.campos.map(field => [field.nome, field]))
  // A column that left the table stays on the list, so the person can take it out.
  const columns = [...base.campos.map(({ nome }) => nome), ...campos.map(({ coluna }) => coluna).filter(name => !known.has(name))]
  const change = (coluna: string, next: Partial<ConceptField>) => onChange({ campos: campos.map(field => field.coluna === coluna ? { ...field, ...next } : field) })
  function toggle(coluna: string) {
    if (!campos.some(field => field.coluna === coluna)) return onChange({ campos: columns.flatMap(name => campos.filter(field => field.coluna === name).concat(name === coluna ? newField(known.get(name)!, campos) : [])) })
    onChange({ campos: campos.filter(field => field.coluna !== coluna) })
  }
  return <ul className="onto-fields">{columns.map(name => {
    const field = campos.find(({ coluna }) => coluna === name)
    const source = known.get(name)
    const used = name === chave ? 'É a chave deste conceito.' : ligacoes.some(({ coluna }) => coluna === name) ? 'Uma ligação usa esta coluna.' : campos.length === 1 && field ? 'O conceito precisa de uma coluna.' : ''
    return <li key={name} data-off={!field || undefined}>
      <input type="checkbox" aria-label={`Usar ${name}`} title={used || undefined} checked={Boolean(field)} disabled={Boolean(field && used)} onChange={() => toggle(name)} />
      <div>{field ? <Written key={field.nome} label={`Nome de ${name}`} className="onto-code" value={field.nome} required limit={60}
          onSave={nome => change(name, { nome: freeName(tableFrom(nome), campos.filter(other => other !== field).map(({ nome }) => nome)) })} /> : <code>{name}</code>}
        <small>{field && field.nome !== name && `${name} · `}{source ? typeName(source) : <span className="onto-late">saiu da tabela</span>}</small></div>
      {field ? <Written label={`O que significa ${name}`} value={field.descricao} long limit={500} placeholder={source?.exemplo != null ? `Ex.: ${show(source.exemplo, source)}` : 'O que significa'} onSave={descricao => change(name, { descricao })} /> : <span />}
    </li>
  })}</ul>
}
const newField = ({ nome, descricao }: DataItem['campos'][number], taken: ConceptField[]): ConceptField => ({ coluna: nome, nome: freeName(tableFrom(nome), taken.map(field => field.nome)), descricao })
export function newConcept(base: DataItem, id: string, nome: string, place: { x: number; y: number }): ConceptDraft {
  const campos = base.campos.reduce<ConceptField[]>((all, field) => [...all, newField(field, all)], [])
  const names = base.campos.map(field => field.nome)
  const chave = ['id', 'chave', 'key', 'codigo'].flatMap(wanted => names.filter(name => name.toLowerCase() === wanted))[0] ?? null
  return { id, nome, descricao: base.descricao, base: base.id, chave, campos, filtros: [], ligacoes: [], ...place }
}

function Filters({ concept, base, onChange }: { concept: ConceptDraft; base: DataItem; onChange: Change }) {
  const { filtros } = concept
  const list = useId()
  const columns: Option[] = base.campos.map(({ nome }) => ({ value: nome, label: nome }))
  const change = (at: number, next: Partial<ConceptDraft['filtros'][number]>) => onChange({ filtros: filtros.map((filter, index) => index === at ? { ...filter, ...next } : filter) })
  return <div className="onto-rules">
    <p className="muted">{filtros.length ? 'Só entram as linhas em que tudo isto vale.' : 'Entram todas as linhas da tabela.'}</p>
    <ul>{filtros.map((filter, at) => {
      const column = base.campos.findIndex(({ nome }) => nome === filter.coluna)
      const examples = [...new Set(base.amostra.map(row => row[column]).filter(value => value != null))].slice(0, 20)
      return <li key={`${at} ${filtros.length}`}>
        <Select label="Coluna" options={column < 0 ? [{ value: filter.coluna, label: filter.coluna }, ...columns] : columns} value={filter.coluna} onChange={coluna => change(at, { coluna, valor: '' })} />
        <Select label="Condição" options={operators} value={filter.operador} onChange={value => change(at, { operador: value as FilterOperator, ...valueless(value as FilterOperator) && { valor: '' } })} />
        {!valueless(filter.operador) && <Value key={filter.coluna} value={filter.valor} list={`${list}-${at}`} onSave={valor => change(at, { valor })} />}
        <datalist id={`${list}-${at}`}>{examples.map(value => <option key={String(value)} value={String(value)} />)}</datalist>
        <button type="button" className="icon-button" aria-label="Tirar filtro" title="Tirar" onClick={() => onChange({ filtros: filtros.filter((_, index) => index !== at) })}><Icon name="close" /></button></li>
    })}</ul>
    <button type="button" className="button-outline" disabled={filtros.length >= 20} onClick={() => onChange({ filtros: [...filtros, { coluna: base.campos[0].nome, operador: 'igual', valor: '' }] })}><Icon name="plus" />Filtro</button>
  </div>
}
function Value({ value, list, onSave }: { value: string; list: string; onSave: (value: string) => void }) {
  const [text, setText] = useState(value)
  const keep = () => { if (text !== value) onSave(text) }
  return <input aria-label="Valor" list={list} value={text} placeholder="valor" maxLength={500} spellCheck={false} autoFocus={!value} onChange={event => setText(event.target.value)} onBlur={keep} onKeyDown={event => { if (event.key === 'Enter') keep() }} />
}

const plain = (text: string) => tableFrom(text).replaceAll('_', '')
/** The column that looks like the other concept: `conta_id` for Conta. */
function guess(concept: ConceptDraft, target: ConceptDraft) {
  const words = [target.nome, target.id, tableName(target.base)].map(word => plain(word).slice(0, 5))
  const free = concept.campos.filter(({ coluna }) => coluna !== concept.chave && !concept.ligacoes.some(link => link.coluna === coluna))
  return (free.find(({ coluna, nome }) => words.some(word => plain(coluna).includes(word) || plain(nome).includes(word))) ?? free[0] ?? concept.campos[0]).coluna
}

function Links({ concept, ontology, fact, fresh, onFresh, onChange, onPick }: { concept: ConceptDraft; ontology: OntologyDoc; fact?: Concept; fresh?: string; onFresh: (id: string) => void; onChange: Change; onPick: (id: string) => void }) {
  const [adding, setAdding] = useState(false)
  const { ligacoes } = concept
  const targets: Option[] = ontology.conceitos.filter(({ chave }) => chave).map(({ id, nome, chave }) => ({ value: id, label: nome, hint: `pela chave ${chave}` }))
  const nameOf = (id: string) => ontology.conceitos.find(item => item.id === id)?.nome ?? id
  const columns: Option[] = concept.campos.map(({ coluna, nome }) => ({ value: coluna, label: nome }))
  const change = (id: string, next: Partial<ConceptLink>) => onChange({ ligacoes: ligacoes.map(link => link.id === id ? { ...link, ...next } : link) })
  const arriving = ontology.conceitos.filter(({ id }) => id !== concept.id).flatMap(from => from.ligacoes.filter(({ alvo }) => alvo === concept.id).map(link => ({ from, link })))
  function add(alvo: string) {
    setAdding(false)
    const id = crypto.randomUUID()
    onFresh(id)
    onChange({ ligacoes: [...ligacoes, { id, nome: '', coluna: guess(concept, ontology.conceitos.find(item => item.id === alvo)!), alvo }] })
  }
  return <div className="onto-rules">
    {!ligacoes.length && <p className="muted">{targets.length ? `Diga como ${concept.nome} se liga aos outros conceitos.` : 'Para ligar, o outro conceito precisa ter uma chave.'}</p>}
    <ul className="onto-links">{ligacoes.map(link => {
      const found = fact?.ligacoes.find(({ id, coluna, alvo }) => id === link.id && coluna === link.coluna && alvo === link.alvo)
      const lost = found?.preenchidas != null && found.encontradas !== null ? found.preenchidas - found.encontradas : null
      return <li key={link.id}>
        <div className="onto-sentence"><span>{concept.nome}</span>
          <Written label="Como se liga" value={link.nome} start={link.id === fresh} limit={120} placeholder="foi pago com" onSave={nome => change(link.id, { nome })} />
          <Select label="Conceito" options={targets} value={link.alvo} onChange={alvo => change(link.id, { alvo })} />
          <button type="button" className="icon-button" aria-label={`Tirar ligação com ${nameOf(link.alvo)}`} title="Tirar" onClick={() => onChange({ ligacoes: ligacoes.filter(({ id }) => id !== link.id) })}><Icon name="close" /></button></div>
        <p>pela coluna <Select label="Coluna" options={columns} value={link.coluna} onChange={coluna => change(link.id, { coluna })} />
          {lost !== null && <small className={lost ? 'onto-late' : undefined}>{lost ? `${count(lost, 'linha não acha', 'linhas não acham')} ${nameOf(link.alvo)}` : found!.preenchidas ? 'todas as linhas encontram' : 'nenhuma linha tem esse valor'}</small>}</p></li>
    })}</ul>
    <Popover label="Nova ligação" role="menu" side="bottom" className="button-outline" disabled={!targets.length} open={adding} onOpenChange={setAdding} trigger={<><Icon name="plus" />Ligação</>}>
      <p className="menu-title">{concept.nome} se liga a</p><OptionList options={targets} value="" onChoose={add} /></Popover>
    {arriving.length > 0 && <section className="data-used"><h2>Chegam aqui</h2><ul className="data-links">{arriving.map(({ from, link }) => <li key={from.id + link.id}><button type="button" onClick={() => onPick(from.id)}>
      <Icon name="ontology" /><span>{from.nome} {link.nome || 'se liga a'} {concept.nome}</span></button></li>)}</ul></section>}
  </div>
}

/** Keyed by the last save, so it always shows what the concept is now. */
function Sample({ port, address }: { port: DataPort; address: string }) {
  const { data, failure } = useAnswer(() => port.item(address), 'Não foi possível ler as linhas.', { of: port, as: `item ${address}` })
  if (failure) return <Notice>{failure}</Notice>
  if (!data) return <p className="muted data-loading" role="status">Abrindo…</p>
  return data.amostra.length ? <Rows fields={data.campos} rows={data.amostra} /> : <p className="muted">Nenhuma linha entra neste conceito.</p>
}

export function ConceptPanel({ state, port, ontology, concept, onTable, onQuery }: { state: OntologiesState; port: DataPort; ontology: OntologyDoc; concept: ConceptDraft; onTable: (id: string) => void; onQuery?: (id: string) => void }) {
  const address = conceptAddress(ontology.id, concept.id)
  const fact = state.facts[address] as Concept | undefined
  const { data: base, failure, retry } = useAnswer(() => port.item(concept.base), 'Não foi possível abrir a tabela deste conceito.', { of: port, as: `item ${concept.base}` })
  const [fresh, setFresh] = useState<string>()
  const change: Change = next => state.editConcept(ontology.id, concept.id, next)
  const keys: Option[] = concept.campos.map(({ coluna, nome }) => ({ value: coluna, label: nome }))
  const pointed = ontology.conceitos.some(({ ligacoes }) => ligacoes.some(({ alvo }) => alvo === concept.id))
  const waiting = <p className="muted data-loading" role="status">Abrindo…</p>
  return <section className="onto-panel" aria-label={concept.nome}>
    <header><Written label="Nome do conceito" className="onto-name" value={concept.nome} required onSave={nome => change({ nome })} />
      {onQuery && <button type="button" className="icon-button" aria-label="Consultar" title="Consultar" disabled={Boolean(fact?.erro)} onClick={() => onQuery(address)}><Icon name="query" /></button>}
      <MoreMenu label={`Opções de ${concept.nome}`} disabled={false} actions={[]} removal={{ label: 'Apagar conceito', confirm: 'Apagar conceito', warning: `${address} sai do catálogo${pointed ? ', e as ligações que chegam nele também' : ''}. A tabela ${tableName(concept.base)} continua igual.`,
        onConfirm: () => { state.pick(undefined); state.edit(ontology.id, ({ conceitos }) => ({ conceitos: conceitos.filter(({ id }) => id !== concept.id).map(item => ({ ...item, ligacoes: item.ligacoes.filter(({ alvo }) => alvo !== concept.id) })) })) } }} />
      <button type="button" className="icon-button" aria-label="Fechar painel" title="Fechar" onClick={() => state.pick(undefined)}><Icon name="close" /></button></header>
    <Written label="Descrição do conceito" className="muted" value={concept.descricao} long limit={500} placeholder="O que é isso, em uma frase" onSave={descricao => change({ descricao })} />
    <Address id={address} />
    {fact?.erro && <Notice>{fact.erro}</Notice>}
    <p className="onto-facts">{fact?.linhas != null && <>{count(fact.linhas, 'linha', 'linhas')} de </>}<button type="button" className="ws-link" onClick={() => onTable(concept.base)}><code>{concept.base}</code></button></p>
    <div className="onto-key">Cada linha se identifica por <Select label="Chave" options={pointed ? keys : [...keys, { value: '', label: 'nada', hint: 'Outros conceitos não podem se ligar a este.' }]} value={concept.chave ?? ''} onChange={chave => change({ chave: chave || null })} />
      {concept.chave && Boolean(fact?.repetidas) && fact?.chave === concept.chave && <small className="onto-late">{count(fact!.repetidas!, 'linha repete ou não tem', 'linhas repetem ou não têm')} esse valor</small>}</div>
    {failure && <div className="data-failure"><Notice>{failure}</Notice><button type="button" className="button-outline" onClick={retry}>Tentar de novo</button></div>}
    <Tabs tabs={[
      { name: 'Colunas', content: base ? <Fields concept={concept} base={base} onChange={change} /> : !failure && waiting },
      { name: 'Filtros', content: base ? <Filters concept={concept} base={base} onChange={change} /> : !failure && waiting },
      { name: 'Ligações', content: <Links concept={concept} ontology={ontology} fact={fact} fresh={fresh} onFresh={setFresh} onChange={change} onPick={state.pick} /> },
      { name: 'Amostra', content: <Sample key={ontology.revisao} port={port} address={address} /> },
    ]} />
  </section>
}

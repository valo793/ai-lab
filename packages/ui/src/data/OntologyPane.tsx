import { useState, type FormEvent } from 'react'
import { Notice, Popover } from '../controls'
import { Icon } from '../conversation'
import { FileName } from '../workspace/QueriesPane'
import { Split } from '../workspace/Split'
import { CatalogTree } from './CatalogTree'
import { ConceptMap, freePlace } from './ConceptMap'
import { ConceptPanel, newConcept } from './ConceptPanel'
import type { DataCatalog, DataItem, DataPort } from './contract'
import { count } from './format'
import { freeName, MoreMenu, tableFrom } from './LabPane'
import { reason } from './useData'
import { conceptAddress, type OntologiesState, type OntologyDoc } from './useOntologies'

function NewOntology({ state }: { state: OntologiesState }) {
  const [name, setName] = useState('')
  function start(event: FormEvent) {
    event.preventDefault()
    if (name.trim()) void state.create(name.trim())
  }
  return <section className="data-pane" aria-label="Ontologia"><form className="lab-new" onSubmit={start}>
    <h1>Nova ontologia</h1><p className="data-lead">Diz o que os seus dados significam: quais são os conceitos, de qual tabela cada um vem e como um se liga ao outro.</p>
    {state.failure && <Notice>{state.failure}</Notice>}
    <label>Nome<input autoFocus value={name} maxLength={100} placeholder="Finanças" onChange={event => setName(event.target.value)} /></label>
    <p className="onto-hint">Cada conceito vira uma tabela que você, seus notebooks e a IA podem consultar, como <code>ontologia.{name.trim() ? tableFrom(name) : 'financas'}.gasto</code>.</p>
    <button type="submit" className="primary" disabled={state.busy || !name.trim()}>Criar ontologia</button>
  </form></section>
}

/** First the table, then the name: the address of a concept comes from it and never changes. */
function NewConcept({ ontology, catalog, port, primary, onMade }: { ontology: OntologyDoc; catalog?: DataCatalog; port: DataPort; primary: boolean; onMade: (concept: ReturnType<typeof newConcept>) => void }) {
  const [open, setOpen] = useState(false)
  const [base, setBase] = useState<DataItem>()
  const [name, setName] = useState('')
  const [failure, setFailure] = useState('')
  const sources = catalog && { catalogos: catalog.catalogos.filter(({ id }) => id !== 'ontologia') }
  const id = freeName(tableFrom(name), ontology.conceitos.map(concept => concept.id))
  const show = (next: boolean) => { setOpen(next); setBase(undefined); setFailure('') }
  async function pick(table: string) {
    setFailure('')
    try {
      const item = await port.item(table)
      setName(item.nome.charAt(0).toLocaleUpperCase('pt-BR') + item.nome.slice(1).replaceAll('_', ' '))
      setBase(item)
    } catch (error) { setFailure(reason(error, 'Não foi possível abrir esta tabela.')) }
  }
  function create(event: FormEvent) {
    event.preventDefault()
    if (!base || !name.trim()) return
    onMade(newConcept(base, id, name.trim(), freePlace(ontology.conceitos)))
    show(false)
  }
  return <Popover label="Novo conceito" side="bottom" align="end" className={primary ? 'primary' : 'button-outline'} panelClass="onto-new" open={open} onOpenChange={show} trigger={<><Icon name="plus" />Novo conceito</>}>
    {failure && <Notice>{failure}</Notice>}
    {base ? <form className="lab-form" onSubmit={create}>
      <label>Como se chama cada linha de {base.nome}?<input autoFocus value={name} maxLength={100} onFocus={event => event.target.select()} onChange={event => setName(event.target.value)} /></label>
      <p>Para consultar: <code>{conceptAddress(ontology.id, id)}</code></p>
      <div className="onto-actions"><button type="button" className="button-quiet" onClick={() => setBase(undefined)}>Trocar tabela</button><button type="submit" className="primary" disabled={!name.trim()}>Criar</button></div>
    </form> : <><p className="menu-title">De qual tabela ele vem?</p><CatalogTree catalog={sources} onPick={table => void pick(table.id)} hint="Usar" /></>}
  </Popover>
}

export function OntologyPane({ state, port, catalog, onTable, onQuery }: { state: OntologiesState; port: DataPort; catalog?: DataCatalog; onTable: (id: string) => void; onQuery?: (id: string) => void }) {
  const { docs, ontology, concept, failure, saving } = state
  const [titling, setTitling] = useState(false)
  if (!docs) return <section className="data-pane" aria-label="Ontologia" aria-busy={!failure}><div className="data-column">
    {failure ? <div className="data-failure"><Notice>{failure}</Notice><button type="button" className="button-outline" onClick={() => void state.retry()}>Tentar de novo</button></div> : <p className="muted data-loading" role="status">Abrindo…</p>}</div></section>
  if (state.creating || !ontology) return <NewOntology state={state} />
  const { conceitos } = ontology
  const links = conceitos.reduce((sum, { ligacoes }) => sum + ligacoes.length, 0)
  const add = <NewConcept key={ontology.id} ontology={ontology} catalog={catalog} port={port} primary={!conceitos.length} onMade={made => { state.edit(ontology.id, doc => ({ conceitos: [...doc.conceitos, made] })); state.pick(made.id) }} />
  const map = <ConceptMap ontology={ontology} facts={state.facts} selected={concept?.id} onPick={state.pick} onMove={(id, place) => state.editConcept(ontology.id, id, place)} />
  return <section className="data-pane lab" aria-label="Ontologia">
    <header className="lab-top">
      <div>{titling ? <FileName file={{ nome: ontology.nome, tipo: 'sql' }} label="Nome da ontologia" onDone={nome => { setTitling(false); if (nome) state.edit(ontology.id, () => ({ nome })) }} /> : <h1>{ontology.nome}</h1>}
        <p className="pipe-now"><span className="muted">{conceitos.length ? `${count(conceitos.length, 'conceito', 'conceitos')} · ${count(links, 'ligação', 'ligações')}` : 'Sem conceitos ainda'}</span>
          {saving === 'saving' && <span className="muted" role="status">Guardando…</span>}</p></div>
      {conceitos.length > 0 && add}
      <MoreMenu label={`Opções de ${ontology.nome}`} disabled={state.busy} actions={[{ value: 'renomear', label: 'Mudar o nome', icon: 'edit', onChoose: () => setTitling(true) }]}
        removal={{ label: 'Apagar ontologia', confirm: 'Apagar de vez', warning: `${conceitos.length ? `${count(conceitos.length, 'conceito sai', 'conceitos saem')} do catálogo. ` : ''}As tabelas de onde eles vêm continuam iguais.`, onConfirm: () => void state.remove(ontology.id) }} />
    </header>
    {failure && <div className="queries-failure"><Notice>{failure}</Notice></div>}
    {!conceitos.length ? <div className="onto-board onto-empty"><div><h2>Comece por um conceito</h2><p className="muted">Escolha uma tabela e diga o que cada linha dela é: um gasto, uma conta, uma categoria.</p>{add}</div></div> :
      concept ? <Split beside name="divisao-ontologia" start={56} label="Dividir mapa e conceito">{map}<ConceptPanel key={`${ontology.id} ${concept.id}`} state={state} port={port} ontology={ontology} concept={concept} onTable={onTable} onQuery={onQuery} /></Split> : map}
  </section>
}

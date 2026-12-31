import { useState } from 'react'
import { Icon } from '../conversation'
import type { DataCatalog, DataEntry } from './contract'

const medals = ['bronze', 'silver', 'gold']
export const isMedal = (id: string) => medals.includes(id.toLowerCase())
/** The layers sign, in its own colour, belongs only to bronze, silver and gold. Any other schema is a folder. */
export const SchemaIcon = ({ id }: { id: string }) => {
  const medal = medals.find(name => name === id.toLowerCase())
  return <span className="schema-icon" data-layer={medal}><Icon name={medal ? 'schema' : 'folder'} /></span>
}

const lower = (text: string) => text.toLocaleLowerCase('pt-BR')
export const tableName = (id: string) => id.slice(id.lastIndexOf('.') + 1)

/** Catalog, schema and table. Used to look at a table and to write its name in a query. */
export function CatalogTree({ catalog, selected, onPick, hint }: { catalog?: DataCatalog; selected?: string; onPick: (entry: DataEntry) => void; /** What a click on a table does. */ hint?: string }) {
  const [query, setQuery] = useState('')
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const wanted = lower(query.trim())
  const catalogs = catalog?.catalogos ?? []
  const first = catalogs[0]
  // The way to the open table is visible; without one, the first schema shows how the tree works.
  const around = selected ? [selected.split('.')[0], selected.split('.').slice(0, 2).join('.')] : first ? [first.id, `${first.id}.${first.esquemas[0]?.id}`] : []
  const isOpen = (path: string) => Boolean(wanted) || (toggled[path] ?? around.includes(path))
  const toggle = (path: string) => setToggled(old => ({ ...old, [path]: !isOpen(path) }))
  const shown = catalogs.map(({ id, esquemas }) => ({ id, esquemas: esquemas
    .map(schema => ({ ...schema, tabelas: schema.tabelas.filter(({ id: table, nome }) => !wanted || lower(`${table} ${nome}`).includes(wanted)) }))
    .filter(schema => !wanted || schema.tabelas.length) })).filter(item => !wanted || item.esquemas.length)
  const waiting = <span className="dot" data-state="waiting" role="img" aria-label="Espera uma decisão sua" title="Espera uma decisão sua" />
  const total = (tables: number) => <small aria-label={tables === 1 ? '1 tabela' : `${tables} tabelas`}>{tables}</small>

  return <>
    <label className="sidebar-search"><Icon name="search" />
      <input type="search" aria-label="Buscar tabelas" placeholder="Buscar tabelas" value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div className="sidebar-lists tree"><ul>{shown.map(({ id, esquemas }) => <li key={id}>
      <button type="button" className="session" data-depth="0" aria-expanded={isOpen(id)} onClick={() => toggle(id)}><Icon name="chevron" /><span>{id}</span>
        {!isOpen(id) && (esquemas.some(schema => schema.tabelas.some(table => table.pendente)) ? waiting : total(esquemas.reduce((sum, schema) => sum + schema.tabelas.length, 0)))}</button>
      {isOpen(id) && <ul>{esquemas.map(schema => {
        const path = `${id}.${schema.id}`
        return <li key={path}>
          <button type="button" className="session" data-depth="1" aria-expanded={isOpen(path)} title={schema.descricao || undefined} onClick={() => toggle(path)}><Icon name="chevron" /><SchemaIcon id={schema.id} /><span>{schema.id}</span>
            {schema.erro ? <span className="dot" data-state="failed" role="img" aria-label={schema.erro} title={schema.erro} /> : !isOpen(path) && (schema.tabelas.some(table => table.pendente) ? waiting : total(schema.tabelas.length))}</button>
          {isOpen(path) && (schema.erro && !schema.tabelas.length ? <p className="sidebar-empty">{schema.erro}</p> : <ul>{schema.tabelas.map(table => <li key={table.id}>
            <button type="button" className="session" data-depth="2" aria-current={table.id === selected ? 'true' : undefined} title={hint ? `${hint}: ${table.id}` : table.id}
              onClick={() => onPick(table)}><Icon name="table" /><span>{tableName(table.id)}</span>{table.pendente && waiting}</button></li>)}</ul>)}
        </li>
      })}</ul>}
    </li>)}</ul>
    {wanted && catalog && !shown.length && <p className="sidebar-empty">Nada encontrado.</p>}</div>
  </>
}

import { useState } from 'react'
import { Icon } from '../conversation'
import { copied } from './format'
import type { DataState } from './useData'

function Copied({ at }: { at: string }) {
  const { late, when } = copied(at)
  return <p className="data-copied" data-late={late || undefined}>{late ? `Parada desde ${when}` : `Atualizada ${when}`}</p>
}

export function DataTree({ data, onSelect }: { data: DataState; onSelect: (id: string) => void }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<string[]>([])
  const wanted = query.trim().toLocaleLowerCase('pt-BR')
  const matches = (name: string) => name.toLocaleLowerCase('pt-BR').includes(wanted)
  const { catalog, selected } = data
  const concepts = catalog?.conceitos.filter(item => matches(item.nome)) ?? []
  const sources = catalog?.fontes.map(source => ({ ...source, camadas: source.camadas
    .map(layer => ({ ...layer, tabelas: matches(layer.nome) ? layer.tabelas : layer.tabelas.filter(table => matches(table.nome)) }))
    .filter(layer => !wanted || matches(layer.nome) || layer.tabelas.length) })).filter(source => source.camadas.length) ?? []

  return <>
    <label className="sidebar-search"><Icon name="search" />
      <input type="search" aria-label="Buscar nos dados" placeholder="Buscar nos dados" value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div className="sidebar-lists data-tree">
      {concepts.length > 0 && <><p className="sidebar-label">Conceitos</p>
        <ul>{concepts.map(item => <li key={item.id}><button type="button" className="session" aria-current={item.id === selected ? 'true' : undefined}
          onClick={() => onSelect(item.id)}>{item.nome}{item.pendente && <span className="dot" data-state="waiting" role="img" aria-label="Espera uma decisão sua" title="Espera uma decisão sua" />}</button></li>)}</ul></>}
      {sources.map(source => <section key={source.id} aria-label={source.nome}><p className="sidebar-label">{source.nome}</p>
        {source.atualizado_em && <Copied at={source.atualizado_em} />}
        <ul>{source.camadas.map(layer => {
          const shown = Boolean(wanted) || open.includes(layer.id)
          return <li key={layer.id}>
            <button type="button" className="session data-layer" aria-expanded={shown} title={layer.descricao}
              onClick={() => setOpen(items => shown ? items.filter(id => id !== layer.id) : [...items, layer.id])}>
              <Icon name="chevron" />{layer.nome}{layer.erro ? <span className="dot" data-state="failed" role="img" aria-label={layer.erro} title={layer.erro} /> :
                <small aria-label={layer.tabelas.length === 1 ? '1 tabela' : `${layer.tabelas.length} tabelas`}>{layer.tabelas.length}</small>}</button>
            {shown && (layer.erro ? <p className="sidebar-empty data-layer-empty">{layer.erro}</p> :
              <ul>{layer.tabelas.map(table => <li key={table.id}><button type="button" className="session data-table-link" aria-current={table.id === selected ? 'true' : undefined}
                onClick={() => onSelect(table.id)}>{table.nome}</button></li>)}</ul>)}
          </li>
        })}</ul></section>)}
      {wanted && catalog && !concepts.length && !sources.length && <p className="sidebar-empty data-none">Nada encontrado.</p>}
    </div>
  </>
}

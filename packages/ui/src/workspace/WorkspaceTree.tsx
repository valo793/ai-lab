import { useState } from 'react'
import { Icon } from '../conversation'
import { byName, trail } from './format'
import type { WorkspaceState } from './useWorkspace'

export function WorkspaceTree({ workspace, onPick }: { workspace: WorkspaceState; onPick: () => void }) {
  const [query, setQuery] = useState('')
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const { index, view, doc } = workspace
  const folders = index?.pastas ?? []
  const notebooks = index?.notebooks ?? []
  const folderAt = view.notebook !== undefined ? doc?.pasta ?? null : view.folder
  const around = new Set(trail(folders, folderAt).map(folder => folder.id))
  const wanted = query.trim().toLocaleLowerCase('pt-BR')

  const notebook = ({ id, titulo }: { id: string; titulo: string }, depth: number) => <li key={id}>
    <button type="button" className="session ws-leaf" style={{ paddingLeft: 8 + depth * 18 }} title={titulo} aria-current={view.notebook === id ? 'true' : undefined}
      onClick={() => { void workspace.openNotebook(id); onPick() }}><Icon name="notebook" /><span>{titulo}</span></button></li>

  const level = (parent: string | null, depth: number) => <ul>
    {byName(folders.filter(folder => folder.pai === parent), folder => folder.nome).map(folder => {
      const open = toggled[folder.id] ?? around.has(folder.id)
      const current = view.notebook === undefined && view.folder === folder.id
      return <li key={folder.id}><button type="button" className="session ws-leaf data-layer" style={{ paddingLeft: 8 + depth * 18 }} title={folder.nome}
        aria-expanded={open} aria-current={current ? 'true' : undefined}
        onClick={() => { setToggled(old => ({ ...old, [folder.id]: current ? !open : true })); if (!current) void workspace.openFolder(folder.id) }}>
        <Icon name="chevron" /><span>{folder.nome}</span></button>{open && level(folder.id, depth + 1)}</li>
    })}
    {byName(notebooks.filter(item => item.pasta === parent), item => item.titulo).map(item => notebook(item, depth))}
  </ul>
  const found = byName(notebooks.filter(item => item.titulo.toLocaleLowerCase('pt-BR').includes(wanted)), item => item.titulo)

  return <>
    <button type="button" className="sidebar-new" onMouseDown={event => event.preventDefault()} onClick={() => { void workspace.createNotebook({ pasta: folderAt }); onPick() }}><Icon name="plus" />Novo notebook</button>
    <label className="sidebar-search"><Icon name="search" />
      <input type="search" aria-label="Buscar notebooks" placeholder="Buscar notebooks" value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div className="sidebar-lists data-tree">
      <p className="sidebar-label">{wanted ? 'Encontrados' : 'Pastas'}</p>
      {wanted ? found.length ? <ul>{found.map(item => notebook(item, 0))}</ul> : <p className="sidebar-empty">Nada encontrado.</p> :
        folders.length || notebooks.length ? level(null, 0) : index && <p className="sidebar-empty">Suas pastas e notebooks aparecem aqui.</p>}
    </div>
  </>
}

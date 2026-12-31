import { useState, type ReactNode } from 'react'
import { OptionList, Popover, type Option } from '../controls'
import { Icon } from '../conversation'
import { CatalogTree } from '../data/CatalogTree'
import type { DataCatalog } from '../data/contract'
import { insert } from './CodeEditor'
import type { FileSummary, Folder } from './contract'
import { byName, trail } from './format'
import { Editable, FileBadge } from './parts'
import { FileName } from './QueriesPane'
import { fileName, type FilesState } from './useFiles'
import type { WorkspaceState } from './useWorkspace'

type Action = Option & { onChoose: () => void }

/** The menu of one row. Moving shows the folders in the same panel. */
function RowMenu({ name, actions, places }: { name: string; actions: Action[]; places?: { options: Option[]; value: string; onChoose: (pasta: string | null) => void } }) {
  const [step, setStep] = useState<'closed' | 'open' | 'moving'>('closed')
  const label = `Opções de ${name}`
  const all = places ? [...actions.slice(0, 1), { value: 'mover', label: 'Mover para…', icon: 'folder' as const, onChoose: () => setStep('moving') }, ...actions.slice(1)] : actions
  return <Popover floating label={label} role="menu" side="bottom" className="icon-button tree-more" title="Opções" open={step !== 'closed'} onOpenChange={open => setStep(open ? 'open' : 'closed')} trigger={<Icon name="more" />}>
    {step === 'moving' && places ? <><p className="menu-title">Mover para</p><OptionList key="places" options={places.options} value={places.value} onChoose={value => { setStep('closed'); places.onChoose(value || null) }} /></> :
      <OptionList key="actions" options={all} value="" onChoose={value => {
        if (value !== 'mover') setStep('closed')
        all.find(action => action.value === value)?.onChoose()
      }} />}
  </Popover>
}

function NewButton({ files, workspace }: { files: FilesState; workspace: WorkspaceState }) {
  const [open, setOpen] = useState(false)
  const options: Action[] = [
    { value: 'sql', label: 'Consulta SQL', icon: 'query', onChoose: () => void files.create('sql') },
    ...workspace.index?.python ? [{ value: 'python', label: 'Python', icon: 'file' as const, onChoose: () => void files.create('python') }] : [],
    { value: 'notebook', label: 'Notebook', icon: 'notebook', onChoose: () => void files.createNotebook() },
    { value: 'pasta', label: 'Pasta', icon: 'folder', onChoose: () => void workspace.createFolder(null) },
  ]
  return <Popover label="Novo arquivo" role="menu" side="bottom" className="sidebar-new" panelClass="tree-new" open={open} onOpenChange={setOpen} disabled={!workspace.index} trigger={<><Icon name="plus" />Novo arquivo</>}>
    <OptionList options={options} value="" onChoose={value => { setOpen(false); options.find(option => option.value === value)?.onChoose() }} /></Popover>
}

export function FilesTree({ files, workspace, catalog, tables, onTables, onPick }: {
  files: FilesState; workspace: WorkspaceState; catalog?: DataCatalog; /** Shows the tables in place of the files. */ tables: boolean; onTables: (show: boolean) => void; onPick: () => void
}) {
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const [renaming, setRenaming] = useState('')
  const [removing, setRemoving] = useState('')
  const { index } = workspace
  const folders = index?.pastas ?? []
  const current = files.at
  const file = current ? files.docs[current] : undefined
  const around = trail(folders, file?.pasta ?? index?.notebooks.find(({ id }) => id === current)?.pasta ?? null).map(({ id }) => id)
  const places: Option[] = [{ value: '', label: 'Fora das pastas' }, ...byName(folders.map(({ id }) => ({ value: id, label: trail(folders, id).map(({ nome }) => nome).join(' / ') })), ({ label }) => label)]
  const indent = (depth: number) => ({ paddingLeft: 8 + depth * 16 })
  const done = () => { setRenaming(''); workspace.setFresh('') }

  function row(id: string, name: string, onRemove: () => void, content: ReactNode, menu?: ReactNode) {
    return <div className="tree-row">{content}
      {removing === id ? <button type="button" className="button-quiet tree-confirm" autoFocus onBlur={() => setRemoving('')} aria-label={`Apagar ${name} de vez`} onClick={() => { setRemoving(''); onRemove() }}>Apagar?</button> : menu}</div>
  }

  const leaf = (item: FileSummary, depth: number) => {
    const name = fileName(item)
    if (renaming === item.id) return <li key={item.id}><div className="tree-naming" style={indent(depth)}><FileBadge tipo={item.tipo} /><FileName file={item} onDone={nome => { done(); if (nome) void files.rename(item.id, nome) }} /></div></li>
    return <li key={item.id}>{row(item.id, name, () => void files.remove(item.id),
      <button type="button" className="session" style={indent(depth)} title={name} aria-current={item.id === current ? 'true' : undefined} onClick={() => { void files.open(item.id); onPick() }}><FileBadge tipo={item.tipo} /><span>{name}</span></button>,
      <RowMenu name={name} places={{ options: places, value: item.pasta ?? '', onChoose: pasta => void files.move(item.id, pasta) }} actions={[
        { value: 'renomear', label: 'Mudar o nome', icon: 'edit', onChoose: () => setRenaming(item.id) },
        { value: 'apagar', label: 'Apagar', icon: 'trash', onChoose: () => setRemoving(item.id) }]} />)}</li>
  }

  const branch = (folder: Folder, depth: number) => {
    const open = toggled[folder.id] ?? around.includes(folder.id)
    const inside = (input: { pasta: string }) => { setToggled(old => ({ ...old, [folder.id]: true })); return input }
    return <li key={folder.id}>
      {renaming === folder.id || workspace.fresh === folder.id ? <FolderName folder={folder} style={indent(depth)} onDone={nome => { done(); if (nome) void workspace.updateFolder(folder.id, { nome, descricao: folder.descricao }) }} /> :
        row(folder.id, folder.nome, () => void workspace.deleteFolder(folder.id),
          <button type="button" className="session" style={indent(depth)} title={folder.descricao || folder.nome} aria-expanded={open} onClick={() => setToggled(old => ({ ...old, [folder.id]: !open }))}><Icon name="chevron" /><span>{folder.nome}</span></button>,
          <RowMenu name={folder.nome} actions={[
            { value: 'sql', label: 'Consulta SQL aqui', icon: 'query', onChoose: () => void files.create('sql', inside({ pasta: folder.id })) },
            ...index?.python ? [{ value: 'python', label: 'Python aqui', icon: 'file' as const, onChoose: () => void files.create('python', inside({ pasta: folder.id })) }] : [],
            { value: 'pasta', label: 'Pasta aqui', icon: 'folder', onChoose: () => { inside({ pasta: folder.id }); void workspace.createFolder(folder.id) } },
            { value: 'renomear', label: 'Mudar o nome', icon: 'edit', onChoose: () => setRenaming(folder.id) },
            { value: 'apagar', label: 'Apagar', icon: 'trash', onChoose: () => setRemoving(folder.id) }]} />)}
      {open && level(folder.id, depth + 1)}</li>
  }

  const level = (parent: string | null, depth: number): ReactNode => <ul>
    {byName(folders.filter(({ pai }) => pai === parent), ({ nome }) => nome).map(folder => branch(folder, depth))}
    {byName(index?.arquivos.filter(({ pasta }) => pasta === parent) ?? [], ({ nome }) => nome).map(item => leaf(item, depth))}
    {byName(index?.notebooks.filter(({ pasta }) => pasta === parent) ?? [], ({ titulo }) => titulo).map(({ id, titulo }) => <li key={id}>{row(id, titulo, () => void files.removeNotebook(id),
      <button type="button" className="session" style={indent(depth)} title={titulo} aria-current={id === current ? 'true' : undefined} onClick={() => { void files.openNotebook(id); onPick() }}><Icon name="notebook" /><span>{titulo}</span></button>,
      <RowMenu name={titulo} actions={[{ value: 'apagar', label: 'Apagar', icon: 'trash', onChoose: () => setRemoving(id) }]} />)}</li>)}
  </ul>

  function write(id: string) {
    onPick()
    if (file && files.field.current) insert(files.field.current, file.tipo === 'python' ? `ailab.tabela("${id}")` : id)
    else void files.create('sql', { texto: `SELECT *\nFROM ${id}\nLIMIT 100` })
  }

  return <>
    <NewButton files={files} workspace={workspace} />
    <div className="sidebar-switch" role="group" aria-label="Mostrar">{[false, true].map(kind =>
      <button type="button" key={String(kind)} aria-pressed={tables === kind} onClick={() => onTables(kind)}>{kind ? 'Tabelas' : 'Arquivos'}</button>)}</div>
    {tables ? <CatalogTree catalog={catalog} hint={file ? 'Escrever no arquivo' : 'Consultar'} onPick={({ id }) => write(id)} /> :
      <div className="sidebar-lists tree">{index && (folders.length + index.arquivos.length + index.notebooks.length ? level(null, 0) : <p className="sidebar-empty">Seus arquivos aparecem aqui.</p>)}</div>}
  </>
}

function FolderName({ folder, style, onDone }: { folder: Folder; style: { paddingLeft: number }; onDone: (nome?: string) => void }) {
  const [name, setName] = useState(folder.nome)
  return <div className="tree-naming" style={style}><Icon name="folder" /><Editable label="Nome da pasta" value={name} onChange={setName} start
    onDone={() => onDone(name.trim() && name.trim() !== folder.nome ? name.trim() : undefined)} /></div>
}

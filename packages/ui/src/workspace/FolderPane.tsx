import { useState } from 'react'
import { Notice } from '../controls'
import { Icon, narrowLayout } from '../conversation'
import type { Folder, NotebookSummary } from './contract'
import { byName, when } from './format'
import { Editable, Menu, Trail } from './parts'
import type { WorkspaceState } from './useWorkspace'

const plural = (total: number, one: string, many: string) => `${total} ${total === 1 ? one : many}`

function FolderHead({ folder, workspace }: { folder: Folder; workspace: WorkspaceState }) {
  const [name, setName] = useState(folder.nome)
  const [description, setDescription] = useState(folder.descricao)
  function save() {
    const nome = name.trim() || folder.nome
    setName(nome)
    if (nome !== folder.nome || description !== folder.descricao) void workspace.updateFolder(folder.id, { nome, descricao: description })
  }
  return <div className="ws-names">
    <Editable label="Nome da pasta" className="ws-title" value={name} onChange={setName} onDone={save} start={workspace.fresh === folder.id} />
    <Editable label="Descrição da pasta" className="ws-lead" value={description} onChange={setDescription} onDone={save} limit={500} long placeholder="Diga para que serve esta pasta" /></div>
}

function Details({ notebook, onOpen }: { notebook: NotebookSummary; onOpen: () => void }) {
  const sources = new Map<string, { nome: string; camada: string; tabelas: number }>()
  for (const source of notebook.usa.flatMap(item => item.fontes)) {
    const key = `${source.nome}/${source.camada}`
    sources.set(key, { ...source, tabelas: Math.max(source.tabelas, sources.get(key)?.tabelas ?? 0) })
  }
  return <aside className="ws-details" aria-label={`Sobre ${notebook.titulo}`}>
    <h2><Icon name="notebook" /><span>{notebook.titulo}</span></h2>
    <p className="muted">{notebook.descricao || 'Sem descrição ainda.'}</p>
    <button type="button" className="primary" onClick={onOpen}>Abrir notebook</button>
    {notebook.usa.length > 0 && <><h3>De onde vêm os dados</h3><ul className="ws-flow">
      {[...sources].map(([key, source]) => <li key={key}><Icon name="data" /><span>{source.nome}<small>{source.camada}</small></span></li>)}
      {notebook.usa.map(item => <li key={item.id}><Icon name="table" /><span>{item.nome}<small>{item.tipo === 'conceito' ? 'Conceito' : 'Tabela'}</small></span></li>)}
      <li><Icon name="notebook" /><span>Este notebook<small>{plural(notebook.perguntas.length, 'pergunta', 'perguntas')}</small></span></li></ul></>}
    {notebook.perguntas.length > 0 && <><h3>Perguntas dentro dele</h3><ol>{notebook.perguntas.map((question, at) => <li key={at}>{question}</li>)}</ol></>}
  </aside>
}

export function FolderPane({ workspace, at }: { workspace: WorkspaceState; at: string | null }) {
  const [picked, setPicked] = useState('')
  const { index, failure } = workspace
  if (!index) return <section className="data-pane" aria-label="Workspace" aria-busy={!failure}><div className="data-column">
    {failure ? <div className="data-failure"><Notice>{failure}</Notice><button type="button" className="button-outline" onClick={() => void workspace.refresh()}>Tentar de novo</button></div> :
      <p className="muted data-loading" role="status">Abrindo…</p>}</div></section>

  const folder = index.pastas.find(item => item.id === at)
  const folders = byName(index.pastas.filter(item => item.pai === at), item => item.nome)
  const notebooks = byName(index.notebooks.filter(item => item.pasta === at), item => item.titulo)
  const chosen = notebooks.find(item => item.id === picked) ?? notebooks[0]
  const inside = (id: string) => [
    plural(index.notebooks.filter(item => item.pasta === id).length, 'notebook', 'notebooks'),
    ...index.pastas.some(item => item.pai === id) ? [plural(index.pastas.filter(item => item.pai === id).length, 'pasta', 'pastas')] : []
  ].join(' e ')
  const empty = !folders.length && !notebooks.length

  return <section className="data-pane ws-folder" aria-label="Workspace">
    <div className="ws-list">
      {folder && <Trail folders={index.pastas} at={folder.pai} onOpen={id => void workspace.openFolder(id)} />}
      {failure && <Notice>{failure}</Notice>}
      <div className="ws-head">
        {folder ? <FolderHead key={folder.id} folder={folder} workspace={workspace} /> :
          <div className="ws-names"><h1>Workspace</h1><p className="ws-lead">Tudo que você criou, organizado em pastas.</p></div>}
        <Menu label="Novo" icon="plus" text="Novo" items={[
          { label: 'Notebook', icon: 'notebook', hint: 'Perguntas em SQL, texto e gráficos', onChoose: () => void workspace.createNotebook({ pasta: at }) },
          { label: 'Pasta', icon: 'folder', hint: 'Para juntar notebooks do mesmo assunto', onChoose: () => void workspace.createFolder(at) }]} />
        {folder && <Menu label="Mais opções da pasta" items={[
          { label: 'Apagar pasta', icon: 'trash', hint: empty ? undefined : 'Só dá para apagar uma pasta vazia', onChoose: () => void workspace.deleteFolder(folder) }]} />}
      </div>
      {empty ? <div className="ws-empty"><p>{folder ? 'Esta pasta está vazia.' : 'Seu workspace está vazio.'}</p>
        <button type="button" className="primary" onClick={() => void workspace.createNotebook({ pasta: at })}>Criar notebook</button></div> :
        <div className="ws-items">
          {notebooks.length > 0 && <div className="ws-item ws-labels" aria-hidden="true"><span /><span>Nome</span><span>Dados que usa</span><span>Alterado</span></div>}
          {folders.map(item => <button type="button" className="ws-item" key={item.id} onClick={() => void workspace.openFolder(item.id)}>
            <Icon name="folder" /><span><strong>{item.nome}</strong><small>{item.descricao || inside(item.id)}</small></span><span /><span /></button>)}
          {notebooks.map(item => <button type="button" className="ws-item" key={item.id} aria-pressed={item === chosen}
            onClick={() => { if (window.matchMedia(narrowLayout).matches) void workspace.openNotebook(item.id); else setPicked(item.id) }}
            onDoubleClick={() => void workspace.openNotebook(item.id)}>
            <Icon name="notebook" /><span><strong>{item.titulo}</strong><small>{item.descricao || 'Sem descrição ainda.'}</small></span>
            <span>{item.usa.map(used => used.nome).join(', ')}</span><span>{when(item.alterado_em)}</span></button>)}
        </div>}
    </div>
    {chosen && <Details notebook={chosen} onOpen={() => void workspace.openNotebook(chosen.id)} />}
  </section>
}

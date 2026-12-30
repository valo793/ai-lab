import { useEffect, useRef, useState } from 'react'
import { Notice, Select } from '../controls'
import { Icon } from '../conversation'
import { Markdown } from '../Markdown'
import { Rows } from '../data/Rows'
import { copied, count, isNumber } from '../data/format'
import type { Cell, Notebook, SqlCell, TextCell, UsedData } from './contract'
import { AskBar, Writing } from './AskBar'
import { Chart } from './Chart'
import { axes, model } from './chartModel'
import { byName, trail } from './format'
import { Editable, Menu, Trail, type MenuItem } from './parts'
import { SqlEditor } from './SqlEditor'
import { isSpare, type AskState } from './useAsk'
import { newSql, type CellResult, type WorkspaceState } from './useWorkspace'

const savingText = { saved: 'Salvo', saving: 'Salvando…', failed: 'Ainda não salvou. Tentando de novo…', conflict: 'Não salvo' }

function Counted({ data, onOpen }: { data: CellResult['data'] & object; onOpen: (id: string) => void }) {
  return <p>{data.cortado ? `Só as primeiras ${data.linhas.length} linhas` : count(data.linhas.length, 'linha', 'linhas')}
    {data.usa.length > 0 && <> de {data.usa.map((item, at) => <span key={item.id}>{at > 0 && ', '}<button type="button" className="ws-link" onClick={() => onOpen(item.id)}>{item.nome}</button></span>)}</>}</p>
}

function Result({ cell, result, onFix, onChange, onOpen }: { cell: SqlCell; result?: CellResult; /** Asks the AI to fix the query. */ onFix?: () => void; onChange: (change: Partial<SqlCell>) => void; onOpen: (id: string) => void }) {
  if (!result) return null
  if (result.error) return <div className="ws-error" role="alert"><strong>A consulta não rodou</strong><pre>{result.error}</pre>
    {onFix && result.sql === cell.sql && <button type="button" className="button-outline" onClick={onFix}>Corrigir com a IA</button>}</div>
  const { data } = result
  if (!data) return <p className="ws-running" role="status">Rodando…</p>
  const chart = cell.vista === 'grafico' ? model(data, cell.grafico) : undefined
  const chosen = axes(data, cell.grafico)
  const numbers = data.colunas.filter(isNumber)
  const pick = (change: Partial<{ x: string; y: string }>) => onChange({ grafico: { x: chosen!.x.nome, y: chosen!.y.nome, ...change } })
  const names = (columns: typeof data.colunas) => columns.map(({ nome }) => ({ value: nome, label: nome }))
  return <div className="ws-result" data-running={result.running || undefined}>
    {cell.vista === 'grafico' ? chart ? <><Chart chart={chart} title={cell.titulo} />{chart.hidden > 0 && <p className="data-note">O gráfico mostra os 20 primeiros. A tabela tem todos.</p>}</> :
      <p className="muted ws-none">Este resultado não tem um número e um nome para desenhar. Veja como tabela.</p> :
      data.linhas.length ? <Rows fields={data.colunas} rows={data.linhas} tall /> : <p className="muted ws-none">A consulta rodou e não encontrou nenhuma linha.</p>}
    {cell.leitura && <p className="ws-counted"><b>O que foi contado:</b> {cell.leitura}</p>}
    <footer>
      {result.sql !== cell.sql ? <p className="ws-stale">O SQL mudou depois deste resultado. Rode de novo.</p> : <Counted data={data} onOpen={onOpen} />}
      {chart && data.colunas.length > 2 && <div className="ws-axes">
        <Select label="Mostrar" options={names(numbers)} value={chart.y.nome} onChange={y => pick({ y, ...(y === chart.x.nome && { x: '' }) })} /><span>por</span>
        <Select label="Separar por" options={names(data.colunas.filter(column => column !== chart.y))} value={chart.x.nome} onChange={x => pick({ x })} /></div>}
      <div className="ws-switch" role="group" aria-label="Ver como">{(['grafico', 'tabela'] as const).map(kind =>
        <button type="button" key={kind} aria-pressed={cell.vista === kind} onClick={() => onChange({ vista: kind })}>{kind === 'grafico' ? 'Gráfico' : 'Tabela'}</button>)}</div>
    </footer>
  </div>
}

function Question({ cell, result, menu, workspace, ask, onOpen }: { cell: SqlCell; result?: CellResult; menu: MenuItem[]; workspace: WorkspaceState; ask: AskState; onOpen: (id: string) => void }) {
  const change = (next: Partial<SqlCell>) => workspace.editCell(cell.id, next)
  const run = () => void workspace.run(cell)
  const changing = ask.pending?.cell === cell.id
  return <article className="ws-cell" data-block={cell.id} aria-label={cell.titulo || 'Consulta'}>
    <div className="ws-cell-head">
      <Editable label="Pergunta" className="ws-question" value={cell.titulo} onChange={titulo => change({ titulo })} limit={200} placeholder="O que você quer saber?" />
      <button type="button" className="button-quiet" aria-expanded={!cell.recolhido} onClick={() => change({ recolhido: !cell.recolhido })}>{cell.recolhido ? 'Mostrar SQL' : 'Esconder SQL'}</button>
      <button type="button" className="button-quiet" disabled={!cell.sql.trim() || result?.running} title="Rodar (Ctrl+Enter)" onClick={run}><Icon name="play" />Rodar</button>
      <Menu label="Mais opções do bloco" items={menu} />
    </div>
    {!cell.recolhido && <SqlEditor value={cell.sql} onChange={sql => change({ sql, leitura: undefined })} onRun={run} />}
    {ask.before?.id === cell.id && <p className="ws-removed" role="status">A IA mudou esta consulta.<button type="button" className="ws-link" onClick={ask.undo}>Voltar à anterior</button></p>}
    {changing ? <Writing changing /> : <Result cell={cell} result={result} onChange={change} onOpen={onOpen}
      onFix={ask.enabled && ask.model && !ask.pending && result?.error ? () => void ask.ask('Corrija a consulta para ela rodar.', cell, result.error) : undefined} />}
  </article>
}

function Note({ cell, menu, workspace }: { cell: TextCell; menu: MenuItem[]; workspace: WorkspaceState }) {
  const [writing, setWriting] = useState(!cell.texto)
  return <article className="ws-note" aria-label="Texto">
    {writing ? <textarea aria-label="Texto" autoFocus value={cell.texto} placeholder="Escreva o que você descobriu ou quer lembrar"
      onChange={event => workspace.editCell(cell.id, { texto: event.target.value })} onBlur={() => setWriting(!cell.texto.trim())}
      onKeyDown={event => { if (event.key === 'Escape') event.currentTarget.blur() }} /> :
      <div className="answer"><Markdown>{cell.texto}</Markdown></div>}
    <div className="ws-note-tools">{!writing && <button type="button" className="icon-button" aria-label="Editar texto" title="Editar texto" onClick={() => setWriting(true)}><Icon name="edit" /></button>}
      <Menu label="Mais opções do bloco" items={menu} /></div>
  </article>
}

export function NotebookPane({ workspace, ask, doc, onOpenData }: { workspace: WorkspaceState; ask: AskState; doc: Notebook; onOpenData: (id: string) => void }) {
  const [asking, setAsking] = useState<'move' | 'delete'>()
  const [removed, setRemoved] = useState<{ cell: Cell; at: number }>()
  const { edit, results, saving, failure } = workspace
  const folders = workspace.index?.pastas ?? []
  const cells = doc.celulas
  const pane = useRef<HTMLElement>(null)
  const pending = ask.pending
  const waiting = useRef(false)
  // Follows the answer: first the block being written, then the finished one.
  useEffect(() => {
    if (!pending && !waiting.current) return
    waiting.current = Boolean(pending)
    const blocks = pane.current?.querySelectorAll('[data-block]')
    const block = pending?.cell ? pane.current?.querySelector(`[data-block="${pending.cell}"]`) : blocks?.[blocks.length - 1]
    if (pending || !ask.before) block?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [pending, ask.before])
  const insert = (cell: Cell, at: number) => edit(({ celulas }) => ({ celulas: celulas.toSpliced(at, 0, cell) }))
  const text = (): Cell => ({ id: crypto.randomUUID(), tipo: 'texto', texto: '' })
  const move = (at: number, to: number) => edit(({ celulas }) => ({ celulas: celulas.toSpliced(at, 1).toSpliced(to, 0, celulas[at]) }))
  const menu = (cell: Cell, at: number): MenuItem[] => [
    ...cell.tipo === 'sql' && cell.sql.trim() && ask.enabled && ask.model ? [{ label: 'Pedir mudança à IA', icon: 'edit' as const, onChoose: () => ask.aim(cell.id) }] : [],
    { label: 'Consulta abaixo', icon: 'plus', onChoose: () => insert(newSql(), at + 1) },
    { label: 'Texto abaixo', icon: 'plus', onChoose: () => insert(text(), at + 1) },
    ...at > 0 ? [{ label: 'Mover para cima', icon: 'send' as const, onChoose: () => move(at, at - 1) }] : [],
    ...at < cells.length - 1 ? [{ label: 'Mover para baixo', icon: 'arrow' as const, onChoose: () => move(at, at + 1) }] : [],
    { label: 'Apagar bloco', icon: 'trash', onChoose: () => { edit(({ celulas }) => ({ celulas: celulas.filter(item => item.id !== cell.id) })); setRemoved({ cell, at }) } }
  ]
  const used = new Map<string, UsedData>(cells.flatMap(cell => results[cell.id]?.data?.usa ?? []).map(item => [item.id, item]))
  const places = [{ value: '', label: 'Workspace' }, ...byName(folders.map(folder => ({ value: folder.id, label: trail(folders, folder.id).map(item => item.nome).join(' / ') })), item => item.label)]

  const oldest = cells.map(cell => results[cell.id]?.data?.atualizado_em).filter(at => at !== undefined).sort()[0]
  const copy = oldest && copied(oldest)
  return <section ref={pane} className="data-pane ws-pane" aria-label="Notebook"><div className="data-column ws-notebook">
    <div className="ws-top"><Trail folders={folders} at={doc.pasta} onOpen={id => void workspace.openFolder(id)} /><span role="status" data-state={saving}>{savingText[saving]}</span></div>
    <div className="ws-head">
      <div className="ws-names">
        <Editable label="Título do notebook" className="ws-title" value={doc.titulo} onChange={titulo => edit(() => ({ titulo }))} start={workspace.fresh === doc.id} placeholder="Sem título" />
        <Editable label="Descrição do notebook" className="ws-lead" value={doc.descricao} onChange={descricao => edit(() => ({ descricao }))} limit={500} long placeholder="Diga o que este notebook mostra" />
      </div>
      <button type="button" className="button-outline" onClick={() => void workspace.runAll()}><Icon name="play" />Rodar tudo</button>
      <Menu label="Mais opções do notebook" items={[
        { label: 'Mover para outra pasta', icon: 'folder', onChoose: () => setAsking('move') },
        { label: 'Apagar notebook', icon: 'trash', onChoose: () => setAsking('delete') }]} />
    </div>
    {copy && copy.late && <p className="ws-late"><Icon name="alert" />Os dados pararam de chegar. Estes números são de {copy.when}.</p>}
    {used.size > 0 && <p className="ws-uses"><Icon name="table" />Usa {[...used.values()].map(item => <button type="button" className="ws-link" key={item.id} onClick={() => onOpenData(item.id)}>{item.nome}</button>)}
      {[...used.values()].map(({ id, regra }) => regra && <span key={id} className="ws-rule">{regra.pergunta} <b>{regra.resposta}</b>
        <button type="button" className="ws-link" data-pending={regra.pendente || undefined} onClick={() => onOpenData(id)}>{regra.pendente ? 'decidir' : 'mudar'}</button></span>)}</p>}
    {failure && <Notice>{failure}</Notice>}
    {saving === 'conflict' && <div className="ws-ask" role="alert"><p><strong>Este notebook mudou ou foi apagado em outra janela.</strong> Escolha com qual versão ficar.</p>
      <button type="button" className="button-outline" onClick={() => void workspace.resolve(false)}>Usar a versão guardada</button>
      <button type="button" className="primary" onClick={() => void workspace.resolve(true)}>Guardar a minha como cópia</button></div>}
    {asking === 'move' && <div className="ws-ask"><p>Em qual pasta este notebook fica?</p>
      <Select label="Pasta" icon="folder" options={places} value={doc.pasta ?? ''} onChange={id => { edit(() => ({ pasta: id || null })); setAsking(undefined) }} />
      <button type="button" className="button-quiet" onClick={() => setAsking(undefined)}>Cancelar</button></div>}
    {asking === 'delete' && <div className="ws-ask" role="alertdialog" aria-label="Apagar notebook"><p><strong>Apagar este notebook?</strong> Não dá para desfazer.</p>
      <button type="button" className="button-quiet" onClick={() => setAsking(undefined)}>Cancelar</button>
      <button type="button" className="button-outline ws-danger" onClick={() => void workspace.deleteNotebook(doc.id, doc.pasta)}>Apagar</button></div>}
    {cells.map((cell, at) => pending && !pending.cell && at === cells.length - 1 && isSpare(cell) ? null : cell.tipo === 'sql' ?
      <Question key={cell.id} cell={cell} result={results[cell.id]} menu={menu(cell, at)} workspace={workspace} ask={ask} onOpen={onOpenData} /> :
      <Note key={cell.id} cell={cell} menu={menu(cell, at)} workspace={workspace} />)}
    {pending && !pending.cell && <article className="ws-cell" data-block="" aria-label="Resposta a caminho"><div className="ws-cell-head"><h2 className="ws-question">{pending.text}</h2></div><Writing /></article>}
    {removed && <p className="ws-removed" role="status">Bloco apagado.<button type="button" className="ws-link" onClick={() => { insert(removed.cell, removed.at); setRemoved(undefined) }}>Desfazer</button></p>}
    <div className="ws-add"><button type="button" className="button-outline" onClick={() => insert(newSql(), cells.length)}><Icon name="plus" />Consulta</button>
      <button type="button" className="button-outline" onClick={() => insert(text(), cells.length)}><Icon name="plus" />Texto</button></div>
  </div>{ask.enabled && <AskBar ask={ask} doc={doc} />}</section>
}

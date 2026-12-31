import { useState, type ReactNode } from 'react'
import { modelOption } from '../agent/models'
import { Notice, Select } from '../controls'
import { Icon } from '../conversation'
import { readAt, count } from '../data/format'
import { Writing } from './AskBar'
import { drawn } from './chartModel'
import { CodeEditor } from './CodeEditor'
import type { CodeFile, QueryResult } from './contract'
import { Download } from './Download'
import { NotebookPane } from './NotebookPane'
import { Editable, FileBadge } from './parts'
import { Split } from './Split'
import type { AskState } from './useAsk'
import type { FileAskState } from './useFileAsk'
import { fileName, type FilesState, type Tab } from './useFiles'
import type { WorkspaceState } from './useWorkspace'
import { View, ViewTools } from './Views'

const besideKey = 'ai-lab.resultado-ao-lado'
const savedBeside = () => { try { return localStorage.getItem(besideKey) === 'sim' } catch { return false } }
const seconds = (ms: number) => `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: ms < 1000 ? 2 : 1, minimumFractionDigits: ms < 1000 ? 2 : 1 }).format(Math.max(ms, 10) / 1000)} s`

/** A name that becomes a field. The file only changes when the person finishes. */
export function FileName({ file, label = 'Nome do arquivo', onDone }: { file: { nome: string; tipo: CodeFile['tipo'] }; label?: string; onDone: (nome?: string) => void }) {
  const [name, setName] = useState(file.nome)
  return <Editable label={label} value={name} onChange={setName} start limit={100}
    onDone={() => { const nome = name.trim().replace(/\.(?:sql|py)$/i, ''); onDone(nome && nome !== file.nome ? nome : undefined) }} />
}

function Tabs({ files, workspace }: { files: FilesState; workspace: WorkspaceState }) {
  const [renaming, setRenaming] = useState('')
  const title = ({ id, kind }: Tab) => kind === 'file' ? files.docs[id] && fileName(files.docs[id]) :
    (workspace.doc?.id === id ? workspace.doc : workspace.index?.notebooks.find(item => item.id === id))?.titulo
  return <div className="tabs" role="tablist" aria-label="Arquivos abertos">{files.tabs.map(tab => {
    const { id } = tab
    const file = files.docs[id]
    const name = title(tab) || 'Sem título'
    const current = id === files.at
    const naming = file && (renaming === id || workspace.fresh === id && current)
    return <div className="tab" key={id} data-on={current || undefined}>
      {naming ? <FileName file={file} onDone={nome => {
        setRenaming('')
        workspace.setFresh('')
        if (nome) void files.rename(id, nome)
        files.field.current?.focus()
      }} /> : <button type="button" role="tab" aria-selected={current} title={file && current ? 'Dois cliques mudam o nome' : name}
        onClick={() => void files.show(tab)} onDoubleClick={() => file && setRenaming(id)}
        onAuxClick={event => { if (event.button === 1) void files.close(tab) }}>
        {file ? <FileBadge tipo={file.tipo} /> : <Icon name="notebook" />}<span>{name}</span></button>}
      <button type="button" className="icon-button" aria-label={`Fechar ${name}`} title="Fechar" onClick={() => void files.close(tab)}><Icon name="close" /></button>
    </div>
  })}</div>
}

const pythonExample = `# com Spark
spark.table("catalogo.esquema.tabela")

# com pandas
import ailab
ailab.tabela("catalogo.esquema.tabela")`

function Origin({ data, onOpen }: { data: QueryResult; onOpen: (id: string) => void }) {
  return <p>{data.cortado ? `Só as primeiras ${count(data.linhas.length, 'linha', 'linhas')}` : count(data.linhas.length, 'linha', 'linhas')}{data.ms !== undefined && ` em ${seconds(data.ms)}`}
    {data.usa.length > 0 && <> de {data.usa.map((item, at) => <span key={item.id}>{at > 0 && ', '}<button type="button" className="ws-link" title={item.id} onClick={() => onOpen(item.id)}>{item.nome}</button></span>)}</>}
    {data.parada && data.atualizado_em && <span className="ws-stale"> · não foi possível ler a fonte agora, dados de {readAt(data.atualizado_em)}</span>}</p>
}

function Result({ file, files, ask, idle = 'Rode para ver o resultado aqui.', onOpenData }: { file: CodeFile; files: FilesState; ask: FileAskState; idle?: string; onOpenData: (id: string) => void }) {
  const output = files.outputs[file.id]
  const own = ask.of(file.id)
  if (own.pending) return <div className="output"><Writing language={file.tipo} changing={Boolean(file.texto.trim())} /></div>
  if (!output) return <div className="output output-idle"><p>{idle}</p></div>
  const { data, error, saida, running } = output
  const look = { vista: data && drawn(data) ? 'grafico' as const : 'tabela' as const, ...files.looks[file.id] }
  const stale = output.code !== file.texto
  return <div className="output" data-running={running || undefined} aria-busy={running}>
    {running && !data && !error && <p className="ws-running" role="status">Rodando…</p>}
    {data && (data.colunas.length > 0 || !saida) && <header>
      {data.colunas.length > 0 ? <Origin data={data} onOpen={onOpenData} /> : <p>Rodou{data.ms !== undefined && ` em ${seconds(data.ms)}`}. Termine com um valor para ver uma tabela.</p>}
      {data.linhas.length > 0 && <>
        <Download key={data.ms} download={files.download} name={file.nome} code={output.code} language={file.tipo} />
        <ViewTools data={data} look={look} onChange={change => files.look(file.id, change)} /></>}</header>}
    {stale && !running && <p className="ws-stale output-note">O código mudou depois deste resultado. Rode de novo.</p>}
    {!stale && data && own.reading?.code === file.texto && <p className="ws-counted output-note"><b>O que foi contado:</b> {own.reading.text}</p>}
    {saida && <pre className="output-print" aria-label="O que o código mostrou">{saida.trimEnd()}</pre>}
    {error && <div className="ws-error" role="alert"><strong>Não rodou</strong><pre>{error}</pre>
      {ask.enabled && ask.model && !stale && <button type="button" className="button-outline" onClick={() => void ask.ask(file.id, 'Corrija para rodar.', error)}>Corrigir com a IA</button>}</div>}
    {data && data.colunas.length > 0 && <View data={data} look={look} title={file.nome} />}
  </div>
}

function Ask({ file, ask }: { file: CodeFile; ask: FileAskState }) {
  const own = ask.of(file.id)
  return <form className="queries-ask" onSubmit={event => { event.preventDefault(); void ask.ask(file.id, own.text) }}>
    <input autoFocus aria-label="Pedido para a IA" value={own.text} maxLength={4000} disabled={own.pending}
      placeholder={file.texto.trim() ? 'O que mudar neste arquivo?' : `Diga o que quer saber e a IA escreve ${file.tipo === 'sql' ? 'o SQL' : 'o Python'}`} onChange={event => ask.write(file.id, event.target.value)} />
    <Select label="Modelo" icon="model" options={ask.models.map(id => modelOption(id))} value={ask.model} onChange={ask.choose} disabled={own.pending} empty="Sem modelo" />
    {/* The keys keep React from turning the clicked stop button into the send button, which would submit the form. */}
    {own.pending ? <button key="stop" type="button" className="icon-button" aria-label="Parar" title="Parar" onClick={ask.stop}><Icon name="stop" /></button> :
      <button key="send" type="submit" className="icon-button" aria-label="Pedir" title="Pedir" disabled={!own.text.trim() || !ask.model}><Icon name="send" /></button>}
  </form>
}

/** The code, its bar and its result. A pipeline step uses it too, with its own words and controls in the bar. */
export function FileEditor({ file, files, ask, onOpenData, step }: {
  file: CodeFile; files: FilesState; ask: FileAskState; onOpenData: (id: string) => void
  step?: { run: string; idle: string; /** After the run button. */ target: ReactNode; menu: ReactNode; note?: ReactNode }
}) {
  const [asking, setAsking] = useState(false)
  const [beside, setBeside] = useState(savedBeside)
  const own = ask.of(file.id)
  const saving = files.saving[file.id]
  const running = files.outputs[file.id]?.running
  const run = () => void files.run(file.id)
  const turn = beside ? 'Resultado embaixo' : 'Resultado ao lado'
  return <>
    <div className="queries-bar">
      <button type="button" className={step ? 'button-outline' : 'primary'} title={step && 'Ctrl + Enter'} disabled={!file.texto.trim() || running || own.pending} onClick={run}><Icon name="play" />{running ? 'Rodando…' : step?.run ?? 'Rodar'}</button>
      {step ? step.target : <small>Ctrl + Enter</small>}
      <span role="status" data-state={saving}>{saving === 'saving' ? 'Salvando…' : saving === 'failed' ? 'Ainda não salvou. Tentando de novo…' : saving === 'conflict' ? 'Não salvo' : 'Salvo'}</span>
      {ask.enabled && <button type="button" className="button-quiet" aria-expanded={asking} onClick={() => setAsking(!asking)}><Icon name="spark" />Pedir à IA</button>}
      <button type="button" className="icon-button" aria-label={turn} title={turn} onClick={() => {
        setBeside(!beside)
        try { localStorage.setItem(besideKey, beside ? 'nao' : 'sim') } catch { /* the choice still holds until the app closes */ }
      }}><Icon name={beside ? 'below' : 'beside'} /></button>
      {step?.menu}
    </div>
    {step?.note}
    {saving === 'conflict' && <div className="ws-ask queries-note" role="alert"><p><strong>Este arquivo mudou ou foi apagado em outra janela.</strong> Escolha com qual versão ficar.</p>
      <button type="button" className="button-outline" onClick={() => void files.resolve(file.id, false)}>Usar a versão guardada</button>
      <button type="button" className="primary" onClick={() => void files.resolve(file.id, true)}>Guardar a minha como cópia</button></div>}
    {asking && <Ask file={file} ask={ask} />}
    {own.notice && <p className="ws-notice queries-note" role="alert"><Icon name="alert" /><span>{own.notice}</span></p>}
    {own.before !== undefined && <p className="ws-removed queries-note" role="status">A IA {own.before.trim() ? 'mudou' : 'escreveu'} este arquivo.<button type="button" className="ws-link" onClick={() => ask.undo(file.id)}>Voltar ao que estava</button></p>}
    <Split beside={beside} label="Dividir código e resultado">
      <CodeEditor numbered language={file.tipo} label={fileName(file)} value={file.texto} field={files.field} onChange={texto => files.write(file.id, texto)} onRun={run}
        placeholder={file.tipo === 'sql' ? 'SELECT …' : pythonExample} />
      <Result file={file} files={files} ask={ask} idle={step?.idle} onOpenData={onOpenData} />
    </Split>
  </>
}

export function QueriesPane({ files, workspace, fileAsk, notebookAsk, onOpenData }: {
  files: FilesState; workspace: WorkspaceState; fileAsk: FileAskState; notebookAsk: AskState; onOpenData: (id: string) => void
}) {
  const tab = files.tabs.find(({ id }) => id === files.at)
  const file = tab && files.docs[tab.id]
  const notebook = tab?.kind === 'notebook' && workspace.doc?.id === tab.id ? workspace.doc : undefined
  const failure = files.failure || (notebook ? '' : workspace.failure)
  return <section className="queries" aria-label="Consultas">
    {files.tabs.length > 0 && <Tabs files={files} workspace={workspace} />}
    {failure && <div className="queries-failure"><Notice>{failure}</Notice>{!workspace.index && <button type="button" className="button-outline" onClick={() => void workspace.refresh()}>Tentar de novo</button>}</div>}
    {file ? <FileEditor key={file.id} file={file} files={files} ask={fileAsk} onOpenData={onOpenData} /> :
      notebook ? <NotebookPane key={notebook.id} workspace={workspace} ask={notebookAsk} doc={notebook} onOpenData={onOpenData} onDelete={() => void files.removeNotebook(notebook.id)} /> :
      workspace.index && !tab && <div className="queries-empty"><h2>Pergunte aos seus dados</h2><p>Abra um arquivo ao lado ou comece um novo.</p>
        <div><button type="button" className="button-outline" onClick={() => void files.create('sql')}><FileBadge tipo="sql" />Consulta SQL</button>
          {workspace.index.python && <button type="button" className="button-outline" onClick={() => void files.create('python')}><FileBadge tipo="python" />Python</button>}</div></div>}
  </section>
}

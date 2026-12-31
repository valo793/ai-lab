import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Notice, OptionList, Popover, type Option } from '../controls'
import { Icon } from '../conversation'
import type { Language } from '../workspace/contract'
import { FileBadge } from '../workspace/parts'
import { FileEditor, FileName } from '../workspace/QueriesPane'
import { Split } from '../workspace/Split'
import type { FileAskState } from '../workspace/useFileAsk'
import { fileName, type FilesState } from '../workspace/useFiles'
import type { WorkspaceState } from '../workspace/useWorkspace'
import { SchemaIcon } from './CatalogTree'
import type { LabPipeline, LabPort, LabRun, LabStep, LabStepDraft, Layer } from './contract'
import { count, lasted, readAt } from './format'
import type { LabState } from './useLab'
import { useAnswer } from './usePipelines'

const layers: Layer[] = ['bronze', 'silver', 'gold']
const address = ({ esquema, tabela }: Pick<LabStep, 'esquema' | 'tabela'>) => `lab.${esquema}.${tabela}`
const drafts = (steps: LabStep[]): LabStepDraft[] => steps.map(({ id, arquivo, esquema, tabela }) => ({ id, arquivo, esquema, tabela }))
/** A name a table can have, close to what the person wrote. */
export const tableFrom = (name: string) => {
  const plain = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60)
  return !plain ? 'tabela' : /^\d/.test(plain) ? `t_${plain}` : plain
}
export function freeName(base: string, taken: string[]) {
  for (let at = 1; ; at++) {
    const name = at === 1 ? base : `${base}_${at}`
    if (!taken.includes(name)) return name
  }
}

interface Props { lab: LabState; port: LabPort; files: FilesState; workspace: WorkspaceState; ask: FileAskState; onTable: (id: string) => void }

/** What a new step can be: a new file or one that already exists. */
function useStepChoices({ files, workspace }: Pick<Props, 'files' | 'workspace'>) {
  const { index } = workspace
  const existing: Option[] = (index?.arquivos ?? []).map(file => ({ value: file.id, label: fileName(file), icon: file.tipo === 'sql' ? 'query' as const : 'file' as const }))
    .sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'))
  /** The file of the step, made now when it is new. */
  async function file(choice: Language | { id: string }, pipeline: LabPipeline) {
    if (typeof choice !== 'string') return index?.arquivos.find(({ id }) => id === choice.id)
    const before = pipeline.passos.at(-1)
    const texto = !before ? '' : choice === 'sql' ? `SELECT *\nFROM ${address(before)}` : `spark.table("${address(before)}")`
    const nome = freeName(`passo_${pipeline.passos.length + 1}`, (index?.arquivos ?? []).filter(({ pasta }) => pasta === pipeline.pasta).map(({ nome }) => nome))
    const id = await files.create(choice, { nome, texto, pasta: pipeline.pasta, quiet: true })
    return id ? { id, nome } : undefined
  }
  return { existing, python: Boolean(index?.python), ready: Boolean(index), file }
}

/** Adds the step after the last one, one layer above it, and returns its id. */
async function addStep(lab: LabState, pipeline: LabPipeline, file: { id: string; nome: string }) {
  const last = pipeline.passos.at(-1)
  const esquema = last ? layers[Math.min(2, layers.indexOf(last.esquema) + 1)] : 'silver'
  const taken = (lab.pipelines ?? []).flatMap(({ passos }) => passos).filter(step => step.esquema === esquema).map(({ tabela }) => tabela)
  const next = await lab.save(pipeline, { passos: [...drafts(pipeline.passos), { arquivo: file.id, esquema, tabela: freeName(tableFrom(file.nome), taken) }] })
  return next?.passos.at(-1)?.id
}

function NewPipeline({ lab, files, workspace, onMade }: Props & { onMade: (made: { id: string; step?: string; fresh?: boolean }) => void }) {
  const [name, setName] = useState('')
  const [asked, setAsked] = useState(false)
  const [picking, setPicking] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const { existing, python, ready, file } = useStepChoices({ files, workspace })
  const missing = asked && !name.trim()
  async function start(choice: Language | { id: string }) {
    setPicking(false)
    const pipeline = await lab.create(name.trim())
    if (!pipeline) return
    await workspace.refresh()
    const made = await file(choice, pipeline)
    const step = made && await addStep(lab, pipeline, made)
    onMade({ id: pipeline.id, step, fresh: typeof choice === 'string' })
  }
  const named = () => {
    if (name.trim()) return true
    setAsked(true)
    field.current?.focus()
    return false
  }
  const off = lab.saving || !ready
  return <section className="data-pane" aria-label="Pipeline"><div className="lab-new">
    <h1>Nova pipeline</h1><p className="data-lead">Uma sequência de arquivos que roda no servidor. Cada passo grava uma tabela.</p>
    {lab.failure && <Notice>{lab.failure}</Notice>}
    <label>Nome<input ref={field} autoFocus value={name} maxLength={100} placeholder="Resumo do mês" aria-invalid={missing || undefined} aria-describedby={missing ? 'lab-name' : undefined} onChange={event => setName(event.target.value)} /></label>
    {missing && <p className="lab-missing" id="lab-name" role="alert">Dê um nome primeiro.</p>}
    <h2 id="lab-start">Por onde ela começa?</h2>
    <div className="lab-choices" role="group" aria-labelledby="lab-start">
      <button type="button" disabled={off} onClick={() => { if (named()) void start('sql') }}><span><FileBadge tipo="sql" /></span><strong>SQL</strong><small>Escreva uma consulta nova.</small></button>
      <button type="button" disabled={off || !python} onClick={() => { if (named()) void start('python') }}><span><FileBadge tipo="python" /></span><strong>Python</strong><small>{python || !ready ? 'Com Spark ou pandas.' : 'Desligado neste serviço.'}</small></button>
      <Popover label="Arquivo pronto" role="menu" side="bottom" open={picking} disabled={off || !existing.length} onOpenChange={open => setPicking(open && named())}
        trigger={<><span><Icon name="file" /></span><strong>Arquivo pronto</strong><small>{existing.length || !ready ? 'Um que já está em Consultas.' : 'Nenhum em Consultas ainda.'}</small></>}>
        <OptionList options={existing} value="" onChoose={id => void start({ id })} /></Popover>
    </div>
  </div></section>
}

function AddStep({ disabled, files, workspace, onChoose }: Pick<Props, 'files' | 'workspace'> & { disabled: boolean; onChoose: (choice: Language | { id: string }) => void }) {
  const [step, setStep] = useState<'closed' | 'open' | 'picking'>('closed')
  const { existing, python, ready } = useStepChoices({ files, workspace })
  const options: Option[] = [{ value: 'sql', label: 'SQL', icon: 'query' }, ...python ? [{ value: 'python', label: 'Python', icon: 'file' as const }] : [],
    ...existing.length ? [{ value: 'pronto', label: 'Arquivo pronto…', icon: 'folder' as const }] : []]
  const choose = (choice: Language | { id: string }) => { setStep('closed'); onChoose(choice) }
  return <Popover label="Novo passo" role="menu" side="bottom" className="lab-add" disabled={disabled || !ready} open={step !== 'closed'} onOpenChange={open => setStep(open ? 'open' : 'closed')} trigger={<><Icon name="plus" />Novo passo</>}>
    {step === 'picking' ? <><p className="menu-title">Arquivos de Consultas</p><OptionList key="files" options={existing} value="" onChoose={id => choose({ id })} /></> :
      <OptionList key="kinds" options={options} value="" onChoose={value => value === 'pronto' ? setStep('picking') : choose(value as Language)} />}
  </Popover>
}

type Action = Option & { onChoose: () => void }
/** A menu whose last item takes something away, and says what goes before doing it. */
export function MoreMenu({ label, actions, removal, disabled }: { label: string; actions: Action[]; removal: { label: string; warning: string; confirm: string; onConfirm: () => void }; disabled: boolean }) {
  const [step, setStep] = useState<'closed' | 'open' | 'removing'>('closed')
  return <Popover label={label} title={label} role={step === 'removing' ? 'dialog' : 'menu'} side="bottom" align="end" className="icon-button" disabled={disabled} open={step !== 'closed'} onOpenChange={open => setStep(open ? 'open' : 'closed')} trigger={<Icon name="more" />}>
    {step === 'removing' ? <div className="lab-confirm"><p>{removal.warning}</p><button type="button" className="button-outline" autoFocus onClick={() => { setStep('closed'); removal.onConfirm() }}><Icon name="trash" />{removal.confirm}</button></div> :
      <OptionList options={[...actions, { value: 'tirar', label: removal.label, icon: 'trash' }]} value="" onChoose={value => {
        if (value === 'tirar') return setStep('removing')
        setStep('closed')
        actions.find(action => action.value === value)?.onChoose()
      }} />}
  </Popover>
}

function Target({ step, disabled, onSave }: { step: LabStep; disabled: boolean; onSave: (change: Pick<LabStep, 'esquema' | 'tabela'>) => Promise<unknown> }) {
  const [open, setOpen] = useState(false)
  const [esquema, setEsquema] = useState(step.esquema)
  const [tabela, setTabela] = useState(step.tabela)
  const same = esquema === step.esquema && tableFrom(tabela) === step.tabela
  async function save(event: FormEvent) {
    event.preventDefault()
    if (same || await onSave({ esquema, tabela: tableFrom(tabela) })) setOpen(false)
  }
  return <span className="lab-target">Grava em<Popover label={`Tabela: ${address(step)}`} side="bottom" className="lab-address" disabled={disabled} open={open} onOpenChange={next => { setOpen(next); setEsquema(step.esquema); setTabela(step.tabela) }}
    trigger={<><SchemaIcon id={step.esquema} /><code>{address(step)}</code><Icon name="chevron" /></>}>
    <form className="lab-form" onSubmit={event => void save(event)}>
      <div className="sidebar-switch" role="group" aria-label="Camada">{layers.map(layer => <button type="button" key={layer} aria-pressed={layer === esquema} onClick={() => setEsquema(layer)}><SchemaIcon id={layer} />{layer}</button>)}</div>
      <label>Tabela<input value={tabela} maxLength={60} spellCheck={false} onChange={event => setTabela(event.target.value)} /></label>
      <p>{same ? 'Escolha a camada e o nome da tabela.' : <>Vai gravar em <code>lab.{esquema}.{tableFrom(tabela)}</code>. A tabela {address(step)} sai do catálogo.</>}</p>
      <button type="submit" className="primary" disabled={disabled || !tabela.trim()}>Guardar</button>
    </form></Popover></span>
}

function Schedule({ pipeline, disabled, onSave }: { pipeline: LabPipeline; disabled: boolean; onSave: (horario: LabPipeline['horario']) => void }) {
  const [open, setOpen] = useState(false)
  const { horario } = pipeline
  const [hour, setHour] = useState('')
  const keep = (hora: string) => { if (/^\d\d:\d\d$/.test(hora) && hora !== horario?.hora) onSave({ hora, fuso: Intl.DateTimeFormat().resolvedOptions().timeZone }) }
  const close = (next: boolean) => { if (!next && horario) keep(hour); setHour(horario?.hora ?? '07:00'); setOpen(next) }
  return <Popover label="Horário" side="bottom" align="end" className="button-quiet" disabled={disabled && !open} open={open} onOpenChange={close}
    trigger={<><Icon name="clock" />{horario ? `Todo dia, ${horario.hora}` : 'Sem horário'}</>}>
    <div className="lab-form">
      <div className="sidebar-switch" role="group" aria-label="Quando roda">
        <button type="button" aria-pressed={!horario} disabled={disabled} onClick={() => { if (horario) onSave(null) }}>Só quando eu pedir</button>
        <button type="button" aria-pressed={Boolean(horario)} disabled={disabled} onClick={() => { if (!horario) keep(hour) }}>Com horário</button></div>
      {horario && <label className="lab-hour">Todo dia às<input type="time" value={hour} onChange={event => setHour(event.target.value)} onBlur={() => keep(hour)} /></label>}
      <p>{horario ? 'Roda no servidor, mesmo com o app fechado.' : 'Ela só roda quando você clicar em Rodar tudo.'}</p>
    </div></Popover>
}

const situations = {
  esperando: { dot: 'idle', name: 'Na fila' }, rodando: { dot: 'running', name: 'Rodando' }, certo: { dot: 'ok', name: 'Deu certo' },
  falhou: { dot: 'failed', name: 'Falhou' }, pulado: { dot: 'idle', name: 'Não rodou' }
} as const
export const Dot = ({ of }: { of: keyof typeof situations }) => <span className="dot" data-state={situations[of].dot} role="img" aria-label={situations[of].name} title={situations[of].name} />
const time = ({ inicio, fim }: { inicio: string | null; fim: string | null }) => inicio ? (fim ? Date.parse(fim) : Date.now()) - Date.parse(inicio) : 0

function Run({ run, open, onTable }: { run: LabRun; open: boolean; onTable: (id: string) => void }) {
  const failed = run.passos.find(({ situacao }) => situacao === 'falhou')
  const written = run.passos.filter(({ situacao }) => situacao === 'certo').length
  return <details className="run" open={open || undefined}><summary><Dot of={run.situacao} /><span>{readAt(run.inicio)}</span>
    <span>{run.situacao === 'rodando' ? 'Rodando agora' : failed ? `Falhou em ${failed.nome}` : `Gravou ${count(written, 'tabela', 'tabelas')}`}</span><small>{run.origem === 'horario' ? 'pelo horário · ' : ''}{lasted(time(run))}</small></summary>
    <div><ul className="lab-run">{run.passos.map(step => <li key={step.passo}>
      <Dot of={step.situacao} /><span>{step.nome}</span>{step.situacao === 'certo' ? <button type="button" className="ws-link" onClick={() => onTable(step.tabela)}><code>{step.tabela}</code></button> : <span className="muted">{situations[step.situacao].name}</span>}
      <small>{step.linhas !== null && `${count(step.linhas, 'linha', 'linhas')} · `}{step.fim && lasted(time(step))}</small>
      {step.erro && <pre>{step.erro}</pre>}{step.saida && <pre className="muted">{step.saida.trimEnd()}</pre>}</li>)}</ul></div></details>
}

/** Keyed by the last run, so it reads the list again when something happens. */
function Runs({ port, id, onTable }: { port: LabPort; id: string; onTable: (id: string) => void }) {
  const { data, failure, retry } = useAnswer(() => port.runs(id), 'Não foi possível ver as execuções.', { of: port, as: `execucoes ${id}` })
  if (failure) return <div className="data-failure"><Notice>{failure}</Notice><button type="button" className="button-outline" onClick={retry}>Tentar de novo</button></div>
  if (!data) return <p className="muted data-loading" role="status">Abrindo…</p>
  return data.length ? <div className="runs">{data.map((run, at) => <Run key={run.id} run={run} open={at === 0} onTable={onTable} />)}</div> : <p className="muted">Ela ainda não rodou.</p>
}

function StepEditor({ lab, pipeline, step, files, ask, onTable, onRename, onRemoved }: Props & { pipeline: LabPipeline; step: LabStep; onRename: () => void; onRemoved: () => void }) {
  const file = files.docs[step.arquivo]
  const { load } = files
  const missing = !file
  useEffect(() => { if (missing) void load(step.arquivo) }, [missing, load, step.arquivo])
  if (!file) return <div className="lab-step">{files.failure ? <div className="queries-failure"><Notice>{files.failure}</Notice></div> : <p className="muted data-loading" role="status">Abrindo…</p>}</div>
  const off = lab.saving || pipeline.rodando
  const at = pipeline.passos.indexOf(step)
  const change = (passos: LabStepDraft[]) => lab.save(pipeline, { passos })
  const move = (by: number) => { const passos = drafts(pipeline.passos); passos.splice(at + by, 0, ...passos.splice(at, 1)); void change(passos) }
  const last = pipeline.ultima?.passos.find(({ passo }) => passo === step.id)
  // Before the first run, the tables of the steps before this one do not exist yet.
  const waiting = files.outputs[step.arquivo]?.error && pipeline.passos.slice(0, at).filter(before => pipeline.ultima?.passos.find(({ passo }) => passo === before.id)?.situacao !== 'certo').find(before => file.texto.toLowerCase().includes(address(before).toLowerCase()))
  return <div className="lab-step">
    {files.failure && <div className="queries-failure"><Notice>{files.failure}</Notice></div>}
    <FileEditor key={file.id} file={file} files={files} ask={ask} onOpenData={onTable} step={{
      run: 'Testar passo', idle: 'O teste mostra aqui as primeiras linhas, sem gravar nada.',
      target: <Target key={address(step)} step={step} disabled={off} onSave={next => change(drafts(pipeline.passos).map(item => item.id === step.id ? { ...item, ...next } : item))} />,
      menu: <MoreMenu label={`Opções de ${step.nome}`} disabled={off} actions={[
        { value: 'renomear', label: 'Mudar o nome', icon: 'edit', onChoose: onRename },
        ...at > 0 ? [{ value: 'antes', label: 'Mover para antes', icon: 'left' as const, onChoose: () => move(-1) }] : [],
        ...at < pipeline.passos.length - 1 ? [{ value: 'depois', label: 'Mover para depois', icon: 'right' as const, onChoose: () => move(1) }] : []]}
        removal={{ label: 'Tirar da pipeline', confirm: 'Tirar passo', warning: `A tabela ${address(step)} sai do catálogo. O arquivo continua em Consultas.`,
          onConfirm: () => void change(drafts(pipeline.passos).filter(({ id }) => id !== step.id)).then(done => { if (done) onRemoved() }) }} />,
      note: waiting ? <p className="ws-notice queries-note" role="status"><Icon name="alert" /><span>A tabela {address(waiting)} só existe depois de rodar {waiting.nome}. Clique em Rodar tudo uma vez.</span></p> :
        last?.erro && !pipeline.rodando ? <div className="ws-error queries-note"><strong>Parou aqui na última execução</strong><pre>{last.erro}</pre></div> : undefined }} />
  </div>
}

function OnePipeline(props: Props & { pipeline: LabPipeline; first?: { step?: string; fresh?: boolean } }) {
  const { lab, port, files, workspace, pipeline, first, onTable } = props
  const [chosen, setChosen] = useState(first?.step)
  const [naming, setNaming] = useState(first?.fresh ? first.step : undefined)
  const [titling, setTitling] = useState(false)
  const [runs, setRuns] = useState(false)
  const { file } = useStepChoices({ files, workspace })
  const step = pipeline.passos.find(({ id }) => id === chosen) ?? pipeline.passos[0]
  const { ultima, rodando } = pipeline
  const off = lab.saving || rodando
  const progress = (id: string) => ultima?.passos.find(({ passo }) => passo === id)
  const stopped = ultima?.situacao === 'falhou' && !rodando ? ultima.passos.find(({ situacao }) => situacao === 'falhou') : undefined

  async function add(choice: Language | { id: string }) {
    const made = await file(choice, pipeline)
    const id = made && await addStep(lab, pipeline, made)
    if (!id) return
    setChosen(id)
    if (typeof choice === 'string') setNaming(id)
  }
  /** The table follows the name while the person has not chosen another. */
  async function rename(item: LabStep, nome?: string) {
    setNaming(undefined)
    if (!nome) return
    await files.rename(item.arquivo, nome)
    await lab.save(pipeline, { passos: drafts(pipeline.passos).map(draft => draft.id === item.id && item.tabela === tableFrom(item.nome) ? { ...draft, tabela: tableFrom(nome) } : draft) })
  }
  async function run() {
    await files.waitForSaves()
    // What a test showed is from before this run.
    for (const { arquivo } of pipeline.passos) files.place(arquivo)
    await lab.run(pipeline.id)
  }

  return <section className="data-pane lab" aria-label="Pipeline">
    <header className="lab-top">
      <div>{titling ? <FileName file={{ nome: pipeline.nome, tipo: 'sql' }} label="Nome da pipeline" onDone={nome => { setTitling(false); if (nome) void lab.save(pipeline, { nome }) }} /> : <h1>{pipeline.nome}</h1>}
        {(ultima || rodando || pipeline.proxima) && <p className="pipe-now" role="status">
          {rodando ? <><Dot of="rodando" />Rodando agora</> : ultima && <><Dot of={ultima.situacao} />{stopped ? `Falhou em ${stopped.nome}` : situations[ultima.situacao].name}<span className="muted">{readAt(ultima.inicio)}</span></>}
          {pipeline.proxima && <span className="muted">Próxima {readAt(pipeline.proxima)}</span>}</p>}</div>
      <Schedule pipeline={pipeline} disabled={off} onSave={horario => void lab.save(pipeline, { horario })} />
      <button type="button" className="primary" disabled={off || !pipeline.passos.length} onClick={() => void run()}><Icon name="play" />{rodando ? 'Rodando…' : 'Rodar tudo'}</button>
      <MoreMenu label={`Opções de ${pipeline.nome}`} disabled={off} actions={[{ value: 'renomear', label: 'Mudar o nome', icon: 'edit', onChoose: () => setTitling(true) }]}
        removal={{ label: 'Apagar pipeline', confirm: 'Apagar de vez', warning: `${pipeline.passos.length ? 'As tabelas que ela gravou saem do catálogo. ' : ''}Os arquivos continuam em Consultas.`, onConfirm: () => void lab.remove(pipeline.id) }} />
    </header>
    <div className="data-tabs" role="tablist" aria-label="Pipeline">{[false, true].map(kind => <button type="button" role="tab" key={String(kind)} aria-selected={runs === kind} onClick={() => setRuns(kind)}>{kind ? 'Execuções' : 'Passos'}</button>)}</div>
    {lab.failure && <div className="queries-failure"><Notice>{lab.failure}</Notice></div>}
    {runs ? <div className="lab-runs"><Runs key={`${ultima?.id} ${ultima?.passos.map(({ situacao }) => situacao).join()}`} port={port} id={pipeline.id} onTable={onTable} /></div> :
      <Split fit name="divisao-passos" label="Dividir passos e código">
        <div className="flow-scroll lab-board"><ol className="flow pipe-flow" aria-label="Passos" data-running={rodando || undefined}>
          {pipeline.passos.map(item => <li key={item.id}>{naming === item.id ? <div className="lab-naming"><FileBadge tipo={item.tipo} /><FileName file={item} label="Nome do passo" onDone={nome => void rename(item, nome)} /></div> :
            <button type="button" aria-pressed={item.id === step?.id} title={`${item.nome} grava em ${address(item)}`} onClick={() => setChosen(item.id)} onDoubleClick={() => { if (!off) setNaming(item.id) }}>
              <strong><FileBadge tipo={item.tipo} /><span>{item.nome}</span>{progress(item.id) && <Dot of={progress(item.id)!.situacao} />}</strong>
              <small><SchemaIcon id={item.esquema} /><span>{address(item)}</span></small></button>}</li>)}
          <li><AddStep files={files} workspace={workspace} disabled={off} onChoose={choice => void add(choice)} /></li></ol></div>
        {step ? <StepEditor key={step.id} {...props} step={step} onRename={() => setNaming(step.id)} onRemoved={() => setChosen(undefined)} /> :
          <div className="lab-step output-idle"><p>Crie o primeiro passo para começar.</p></div>}
      </Split>}
  </section>
}

/** Where the person builds a pipeline out of files. */
export function LabPane(props: Props) {
  const { lab, workspace } = props
  const { refresh } = workspace
  const [first, setFirst] = useState<{ id: string; step?: string; fresh?: boolean }>()
  // Files may have changed in the queries area since the last visit.
  useEffect(() => { void refresh() }, [refresh])
  if (lab.creating) return <NewPipeline {...props} onMade={made => { setFirst(made); lab.show(made.id) }} />
  return lab.pipeline ? <OnePipeline key={lab.pipeline.id} {...props} pipeline={lab.pipeline} first={first?.id === lab.pipeline.id ? first : undefined} /> : null
}

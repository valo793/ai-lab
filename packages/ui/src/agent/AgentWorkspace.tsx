import { Fragment, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { LevelBars, LevelSlider, Notice, OptionList, Popover, Select, Sidebar, type Option } from '../controls'
import { Icon, narrowLayout, submitOnEnter, useConversationScroll, type IconName } from '../conversation'
import { Markdown } from '../Markdown'
import { LetterStar, Mark } from '../Star'
import { commandLine, CommandBlock, Diff, Elapsed, fullCommand, toolLabel, ToolRow, type Request } from './Activity'
import type { AgentEvent, AgentPort, Command, ConversationStore, ConversationSummary, ModelInfo, Permissions, Session, TaskStatus } from './contract'
import { modelOption } from './models'
import { reduceAgentEvent, verifiedCommand, type AgentState } from './reducer'
import { isRestored, turns, unpack, useSaved } from './saved'

type Update = AgentEvent | { type: 'open'; id: string; events?: AgentEvent[] } | { type: 'close'; id: string }
/** A saved conversation is only readable until the user confirms its folder. */
type Entry = Session & { saved?: boolean }
type Decision = 'approve' | 'deny'
const permissionLevels: (Option & { short: string; icon: IconName })[] = [
  { value: '0', short: 'Só leitura', label: 'Só leitura', hint: 'Lê e explica, sem mudar nada.', icon: 'eye' },
  { value: '1', short: 'Pode editar', label: 'Pode editar', hint: 'Propõe mudanças e espera você permitir.', icon: 'edit' },
  { value: '2', short: 'Editar e rodar', label: 'Pode editar e rodar comandos', hint: 'Também pede para rodar testes e comandos.', icon: 'tool' },
]
const statusText: Record<TaskStatus, string> = {
  completed: 'Tarefa encerrada', cancelled: 'Tarefa interrompida',
  failed: 'Tarefa com erro', limit_reached: 'Limite da tarefa atingido',
}
const emptyEvents: AgentEvent[] = []
const effortText: Record<string, { label: string; hint: string }> = {
  none: { label: 'Desligado', hint: 'Responde direto, sem pensar antes.' },
  minimal: { label: 'Mínimo', hint: 'Pensa só o indispensável.' },
  low: { label: 'Baixo', hint: 'Rápido. Bom para pedidos simples.' },
  medium: { label: 'Médio', hint: 'Equilíbrio entre tempo e cuidado.' },
  high: { label: 'Alto', hint: 'Pensa bastante. Bom para tarefas difíceis.' },
  xhigh: { label: 'Máximo', hint: 'Pensa tudo o que consegue. Demora bem mais.' },
}
const suggestions: { icon: IconName; title: string; prompt: string }[] = [
  { icon: 'bug', title: 'Corrigir um bug', prompt: 'Os testes estão falhando. Encontre a causa, corrija e rode os testes de novo.' },
  { icon: 'eye', title: 'Entender o projeto', prompt: 'Leia o projeto e explique em poucas frases o que ele faz e como está organizado.' },
  { icon: 'list', title: 'Escrever testes', prompt: 'Escreva testes para as partes do projeto que ainda não têm e rode todos no final.' },
]
const effortsKey = 'ai-lab.raciocinio'
function savedEfforts(): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(effortsKey) ?? '{}')
    return saved && typeof saved === 'object' ? saved as Record<string, string> : {}
  } catch { return {} }
}

function collect(states: Record<string, AgentState>, event: Update) {
  if (event.type === 'open') return { ...states, [event.id]: { session_id: event.id, seq: -1, events: event.events ?? [] } }
  if (event.type === 'close') {
    const next = { ...states }
    delete next[event.id]
    return next
  }
  if (!('session_id' in event)) return states
  const current = states[event.session_id]
  if (!current) return states
  return { ...states, [event.session_id]: reduceAgentEvent(current, event) }
}

const projectName = (root: string) => root.split(/[/\\]/).filter(Boolean).at(-1) || root
const conversationTitle = (events: AgentEvent[]) =>
  Array.from(events.find(event => event.type === 'task_started')?.prompt.trim().replace(/\s+/g, ' ') ?? '').slice(0, 200).join('') || 'Nova sessão'

export function AgentWorkspace({ port, store, models, selectRoot, simulated = false, initialRoot, initialPermissions, initialPrompt, fullscreen }: {
  port: AgentPort
  store?: ConversationStore
  models: ModelInfo[]
  selectRoot: (start?: string) => Promise<string | null>
  simulated?: boolean
  initialRoot?: string
  initialPermissions?: Permissions
  initialPrompt?: string
  fullscreen?: { on: boolean; toggle: () => void }
}) {
  const [states, dispatch] = useReducer(collect, {})
  const [sessions, setSessions] = useState<Entry[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [tasks, setTasks] = useState<Record<string, string>>({})
  const [sidebar, setSidebar] = useState(() => !window.matchMedia(narrowLayout).matches)
  const [query, setQuery] = useState('')
  const [model, setModel] = useState('')
  const [chosenPolicy, setChosenPolicy] = useState(false)
  const [consents, setConsents] = useState<ReadonlySet<string>>(new Set())
  const [efforts, setEfforts] = useState(savedEfforts)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [menu, setMenu] = useState<'effort' | 'permissions' | 'trust' | 'changes' | null>(null)
  const [starts, setStarts] = useState<Record<string, number>>({})
  const composer = useRef<HTMLTextAreaElement>(null)
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const session = sessions.find(item => item.session_id === selected)
  const events = selected ? states[selected]?.events ?? emptyEvents : emptyEvents
  const taskId = selected ? tasks[selected] : undefined
  const finished = events.some(event => event.type === 'task_finished' && event.task_id === taskId)
  const running = Boolean(taskId && !finished)
  const level = session?.permissions.execute ? 2 : session?.permissions.edit ? 1 : 0
  const latestTool = events.filter(event => event.type === 'tool_requested').findLast(event => event.task_id === taskId)
  // Only the user picks a model that sends data outside: neither the default nor a replacement ever is one.
  const local = models.find(item => !item.data_policy)
  const awayModel = models.some(item => item.id === model) || !chosenPolicy ? '' : model
  const modelInfo = models.find(item => item.id === model) ?? (awayModel ? undefined : local)
  const currentModel = modelInfo?.id ?? awayModel
  const policy = modelInfo?.data_policy
  const consentKey = `${selected} ${currentModel}`
  const needsConsent = Boolean(policy && !consents.has(consentKey))
  const effort = modelInfo && (modelInfo.efforts.includes(efforts[currentModel]) ? efforts[currentModel] : modelInfo.default_effort ?? undefined)
  const effortLevels = (modelInfo?.efforts ?? []).map(value => ({ value, ...effortText[value] ?? { label: value, hint: '' } }))
  const effortAt = effortLevels.findIndex(item => item.value === effort)
  const fullEffort = effortLevels.length > 1 && effortAt === effortLevels.length - 1
  const scroll = useConversationScroll(events, selected)
  const changes = events.filter(event => event.type === 'change_applied').filter(event => !events.some(later =>
    later.type === 'change_reverted' && later.seq > event.seq && later.change_id === event.change_id))
  const pending = events.filter((event): event is Request => event.type === 'approval_requested' &&
    event.task_id === taskId && running && !decisions[event.approval_id] && !events.some(later =>
      later.type === 'tool_finished' && later.task_id === event.task_id && later.call_id === event.call_id))
  const title = (item: Session) => conversationTitle(states[item.session_id]?.events ?? emptyEvents)
  const open = useMemo(() => sessions.map(({ session_id, root }) => {
    const own = states[session_id]?.events ?? emptyEvents
    return { session_id, root, events: own, title: conversationTitle(own), project: Array.from(projectName(root)).slice(0, 200).join('') }
  }), [sessions, states])
  const saved = useSaved(store, open)
  const [removing, setRemoving] = useState('')

  useEffect(() => port.subscribe(dispatch), [port])
  useEffect(() => {
    if (!initialRoot) return
    let active = true
    void (async () => {
      try {
        const opened = await port.open_session({ root: initialRoot })
        if (!active) return
        dispatch({ type: 'open', id: opened.session_id })
        if (initialPermissions) await port.set_permissions({ session_id: opened.session_id, ...initialPermissions })
        if (!active) return
        setSessions([{ ...opened, permissions: initialPermissions ?? opened.permissions }])
        setSelected(opened.session_id)
        if (initialPrompt && models[0]) {
          const task = await port.start_task({ session_id: opened.session_id, prompt: initialPrompt, model: models[0].id })
          if (active) setTasks({ [opened.session_id]: task.task_id })
        }
      } catch {
        if (active) setFailure('Não foi possível iniciar a prévia.')
      }
    })()
    return () => { active = false }
  }, [port, initialRoot, initialPermissions, initialPrompt, models])

  const sessionState = (item: Session) => {
    const task = tasks[item.session_id]
    const own = states[item.session_id]?.events.filter(event => event.task_id === task) ?? []
    if (!task || own.some(event => event.type === 'task_finished')) return 'idle'
    return own.some(event => event.type === 'approval_requested' && !decisions[event.approval_id] && !own.some(later =>
      later.type === 'tool_finished' && later.call_id === event.call_id)) ? 'waiting' : 'running'
  }

  async function act(operation: () => Promise<void>, error: string) {
    setBusy(true)
    setFailure('')
    try { await operation() } catch { setFailure(error) } finally { setBusy(false) }
  }

  function chooseModel(id: string) {
    setModel(id)
    setChosenPolicy(Boolean(models.find(item => item.id === id)?.data_policy))
  }

  function chooseEffort(value: string) {
    const next = { ...efforts, [currentModel]: value }
    setEfforts(next)
    try { localStorage.setItem(effortsKey, JSON.stringify(next)) } catch { /* the choice still holds until the app closes */ }
  }

  function chooseFolder() {
    void act(async () => {
      const root = await selectRoot()
      if (!root) return
      const opened = await port.open_session({ root })
      dispatch({ type: 'open', id: opened.session_id })
      if (session) chooseModel('')
      setSessions(items => [opened, ...items])
      setSelected(opened.session_id)
      scroll.jump()
      composer.current?.focus()
    }, 'Não foi possível abrir a pasta.')
  }

  function openSaved(item: ConversationSummary) {
    void act(async () => {
      const id = `salva:${item.id}`
      const found = await store!.load(item.id)
      const { root, events: earlier } = unpack(found.conteudo, id)
      saved.adopt(id, item.id, found.revisao, earlier.length)
      dispatch({ type: 'open', id, events: earlier })
      setSessions(items => [{ session_id: id, root, permissions: { edit: false, execute: false, trusted_project: false }, saved: true }, ...items])
      setSelected(id)
      setMenu(null)
      setDraft('')
      scroll.jump()
    }, 'Não foi possível abrir a conversa.')
  }

  function goOn(entry: Entry) {
    void act(async () => {
      const history = turns(events)
      // Works right away when the folder was already picked since the app opened.
      const opened = await port.open_session({ root: entry.root, history }).catch(async () => {
        const root = await selectRoot(entry.root)
        return root ? port.open_session({ root, history }) : null
      })
      if (!opened) return
      const id = opened.session_id
      chooseModel('')
      saved.move(entry.session_id, id)
      dispatch({ type: 'open', id, events: events.map(event => ({ ...event, session_id: id })) })
      dispatch({ type: 'close', id: entry.session_id })
      setSessions(items => items.map(item => item === entry ? opened : item))
      setSelected(id)
      composer.current?.focus()
    }, 'Não foi possível abrir a pasta.')
  }

  function setLevel(level: number) {
    if (!session) return
    const permissions = { edit: level > 0, execute: level === 2, trusted_project: level === 2 }
    void act(async () => {
      await port.set_permissions({ session_id: session.session_id, ...permissions })
      setSessions(items => items.map(item => item === session ? { ...item, permissions } : item))
      setMenu(null)
    }, 'Não foi possível atualizar permissões.')
  }

  function submit() {
    if (!session || session.saved || busy || running || !draft.trim() || !modelInfo || needsConsent) return
    scroll.jump()
    void act(async () => {
      const { task_id } = await port.start_task({ session_id: session.session_id, prompt: draft.trim(), model: currentModel, effort, ...policy && { data_exposure_accepted: true } })
      setStarts(items => ({ ...items, [task_id]: Date.now() }))
      setTasks(items => ({ ...items, [session.session_id]: task_id }))
      setDraft('')
    }, 'Não foi possível iniciar a tarefa.')
  }

  function revert(changeId: string) {
    void act(() => port.revert_change({ change_id: changeId }), 'Não foi possível desfazer a mudança.')
  }

  function renderEvent(event: AgentEvent, index: number) {
    const related = events.filter(item => item.task_id === event.task_id)
    const active = running && event.task_id === taskId
    switch (event.type) {
      case 'task_started': return <Fragment key={event.seq}><p className="prompt">{event.prompt}</p>
        {event.leaves_network && <p className="prompt-away"><Icon name="alert" />Enviado para fora da sua rede: {modelOption(event.model).label}</p>}</Fragment>
      case 'assistant_text': return <div className="answer" key={event.seq}><Markdown>{event.text}</Markdown></div>
      case 'tool_requested': {
        if (related.some(item => item.type === 'approval_requested' && item.call_id === event.call_id)) return null
        const previous = events[index - 1]
        const previousRequest = events[index - 2]
        const readSucceeded = (candidate: AgentEvent | undefined) => candidate?.type === 'tool_requested' &&
          candidate.task_id === event.task_id && candidate.tool === 'read_file' && events.some(item =>
            item.type === 'tool_finished' && item.task_id === candidate.task_id && item.call_id === candidate.call_id && item.ok)
        if (!readSucceeded(event)) return <ToolRow key={event.seq} tools={[event]} events={related} active={active} />
        if (previous && previous.task_id === event.task_id && (readSucceeded(previous) ||
          previous.type === 'tool_finished' && readSucceeded(previousRequest))) return null
        const group = [event]
        for (let i = index + 1; i < events.length; i += 1) {
          const next = events[i]
          if (next.task_id !== event.task_id) break
          if (next.type === 'tool_finished' && next.call_id === group.at(-1)?.call_id) continue
          if (next.type !== 'tool_requested' || !readSucceeded(next)) break
          group.push(next)
        }
        return <ToolRow key={event.seq} tools={group} events={related} active={active} />
      }
      case 'approval_requested': {
        const result = related.filter(item => item.type === 'tool_finished').findLast(item => item.call_id === event.call_id)
        const commandRan = related.some(item => (item.type === 'command_finished' || item.type === 'command_output') && item.call_id === event.call_id)
        const decision = decisions[event.approval_id] ?? (result?.ok || commandRan ? 'approve' : result?.error_code === 'denied' ? 'deny' : undefined)
        const waiting = pending.includes(event)
        if (event.command) return <CommandBlock key={event.seq} request={event as Request & { command: Command }} events={related}
          decision={decision} waiting={waiting} active={active} />
        if (!event.change) return null
        const failed = decision === 'approve' && result?.ok === false
        return <Diff key={event.seq} change={event.change} state={waiting ? 'waiting' : failed ? 'failed' : decision === 'approve' ? 'ok' : 'idle'}
          badge={waiting ? 'Aguardando' : failed ? 'Não aplicado' : decision === 'approve' ? 'Permitido' : decision === 'deny' ? 'Recusado' : 'Encerrado'} />
      }
      case 'task_finished': {
        const applied = changes.filter(item => item.task_id === event.task_id)
        const snapshot = related.filter(item => item.seq <= event.seq)
        const proof = verifiedCommand(snapshot)
        const good = event.status === 'completed'
        return <div className="task-summary" key={event.seq} data-state={good ? proof || !applied.length ? 'ok' : 'warn' : 'failed'}>
          <p className="summary-title"><Icon name={good ? 'check' : 'alert'} />{statusText[event.status]}</p>
          {!good && event.message && <p className="muted">{event.message}</p>}
          {proof && <p className="summary-line"><code>{commandLine(proof)}</code> passou</p>}
          {!proof && applied.length > 0 && <p className="summary-line">Alterado, mas não testado</p>}
          {applied.map(item => changeLine(item.change_id, item.path))}
        </div>
      }
      default: return null
    }
  }

  function changeLine(id: string, path: string) {
    return <div className="change-line" key={id}><Icon name="file" /><code title={path}>{path}</code>
      {!isRestored(id) && <button type="button" className="button-quiet" disabled={busy || running} onClick={() => revert(id)}><Icon name="undo" />Desfazer</button>}</div>
  }

  const matches = (text: string) => text.toLocaleLowerCase('pt-BR').includes(query.trim().toLocaleLowerCase('pt-BR'))
  const shown = sessions.filter(item => matches(`${title(item)} ${projectName(item.root)}`))
  const openIds = sessions.map(item => saved.entry(item.session_id))
  const stored = saved.items.filter(item => !openIds.includes(item.id) && matches(`${item.titulo} ${item.projeto}`))
  const narrow = () => window.matchMedia(narrowLayout).matches
  const started = taskId ? starts[taskId] : undefined

  return <main className="conversation-shell">
    <header className="conversation-top">
      <button className="icon-button" aria-label={sidebar ? 'Recolher sessões' : 'Mostrar sessões'} aria-expanded={sidebar}
        aria-controls="agent-sessions" onClick={() => setSidebar(!sidebar)}><Icon name="sidebar" /></button>
      <Mark />
      <h1>{session ? events.length ? title(session) : projectName(session.root) : 'AI Lab'}</h1>
      {(simulated || events.some(event => event.type === 'task_started' && event.simulated)) && <span className="simulation-tag">Simulado</span>}
      <div className="top-actions">
        {session && <Popover label="Mudanças" side="bottom" align="end" className="icon-button" open={menu === 'changes'}
          onOpenChange={open => setMenu(open ? 'changes' : null)} panelClass="changes-panel"
          trigger={<><Icon name="changes" />{changes.length > 0 && <span className="count">{changes.length}</span>}</>}>
          <p className="menu-title">Arquivos alterados</p>
          {changes.length ? changes.map(item => changeLine(item.change_id, item.path)) : <p className="menu-empty">Nada mudou nesta sessão.</p>}
        </Popover>}
        {fullscreen && <button className="icon-button" aria-label={fullscreen.on ? 'Sair da tela cheia' : 'Tela cheia'}
          title={fullscreen.on ? 'Sair da tela cheia (F11)' : 'Tela cheia (F11)'} onClick={fullscreen.toggle}><Icon name={fullscreen.on ? 'shrink' : 'expand'} /></button>}
        {session && <button className="icon-button" aria-label="Fechar sessão" title="Fechar sessão" disabled={busy} onClick={() => void act(async () => {
          if (!session.saved) await port.close_session({ session_id: session.session_id })
          dispatch({ type: 'close', id: session.session_id })
          setSessions(items => items.filter(item => item !== session))
          setSelected(null)
          setMenu(null)
          setDraft('')
        }, 'Não foi possível fechar a sessão.')}><Icon name="close" /></button>}
      </div>
    </header>
    <div className="conversation-layout">
      <Sidebar id="agent-sessions" label="Sessões" open={sidebar} onClose={() => setSidebar(false)} newLabel="Nova sessão"
        onNew={() => { setSelected(null); chooseModel(''); setDraft(''); setMenu(null); if (narrow()) setSidebar(false) }}
        searchLabel="Buscar sessões" query={query} onQuery={setQuery} listLabel="Abertas agora" empty="Suas sessões aparecem aqui."
        more={store && <>
          <p className="sidebar-label">No seu servidor</p>
          {saved.offline && <p className="sidebar-empty" role="status">Servidor de conversas fora do ar. O que está aberto só dura até fechar o app.</p>}
          {!saved.offline && !stored.length && <p className="sidebar-empty">{query ? 'Nada encontrado.' : 'As conversas ficam guardadas aqui.'}</p>}
          <ul>{stored.map(item => <li key={item.id} className="saved-item">
            <button className="session" aria-label={item.titulo} disabled={busy} onClick={() => { openSaved(item); if (narrow()) setSidebar(false) }}>
              <span className="session-text"><span>{item.titulo}</span><small>{item.projeto} · {new Date(item.atualizada_em).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' })}</small></span></button>
            {removing === item.id ? <button type="button" className="button-quiet saved-confirm" autoFocus disabled={busy} onBlur={() => setRemoving('')}
              onClick={() => void act(async () => { await saved.remove(item.id); setRemoving('') }, 'Não foi possível apagar a conversa.')}>Apagar?</button> :
              <button type="button" className="icon-button saved-remove" aria-label={`Apagar ${item.titulo}`} title="Apagar" disabled={busy} onClick={() => setRemoving(item.id)}><Icon name="trash" /></button>}
          </li>)}</ul>
          {saved.more && !query && <button type="button" className="button-quiet saved-more" onClick={() => void saved.showMore()}>Mostrar mais</button>}
        </>}
        footer={<><span className="dot" data-state={local ? 'ok' : 'idle'} />{local ? 'Modelo conectado' : 'Procurando o modelo…'}</>}>
        {shown.map(item => <li key={item.session_id}><button className="session" aria-label={title(item)} aria-current={item === session ? 'true' : undefined} onClick={() => {
          setSelected(item.session_id); setMenu(null); setDraft(''); scroll.jump()
          if (narrow()) setSidebar(false)
        }}><span className="session-text"><span>{title(item)}</span><small>{projectName(item.root)}</small></span>
          {sessionState(item) !== 'idle' && <span className="dot" data-state={sessionState(item)} />}</button></li>)}
      </Sidebar>
      <section className="conversation-pane" aria-label="Conversa do agente">
        <div className="feed" ref={scroll.feed} onScroll={scroll.onScroll}>
          <div className="reading-column" key={selected}>
            {!events.length && <div className="welcome">
              <LetterStar />
              <h2>{session ? 'Em que posso ajudar?' : 'Vamos começar?'}</h2>
              <p>{session ? <>Trabalhando em <strong>{projectName(session.root)}</strong>. Nada muda sem a sua permissão.</> : 'Escolha a pasta do projeto. O agente lê, propõe mudanças e roda testes, sempre pedindo antes.'}</p>
              {session ? <div className="suggestions">{suggestions.map(item => <button type="button" key={item.title}
                onClick={() => { setDraft(item.prompt); composer.current?.focus() }}><Icon name={item.icon} /><strong>{item.title}</strong><span>{item.prompt}</span></button>)}</div> :
                <button className="primary button-large" disabled={busy} onClick={chooseFolder}><Icon name="folder" />Escolher pasta</button>}
            </div>}
            {events.map(renderEvent)}
            {running && <p className="working" role="status" data-waiting={pending.length > 0 || undefined}>
              <span className="working-text">{pending.length ? 'Aguardando sua decisão' : latestTool && !events.some(event =>
                event.type === 'tool_finished' && event.call_id === latestTool.call_id && event.task_id === taskId) ? toolLabel(latestTool) : 'Pensando'}</span>
              {started && <Elapsed key={taskId} since={started} />}</p>}
          </div>
        </div>
        <div className="composer-dock">
          {scroll.away && <button className="jump-button" onClick={scroll.jump}><Icon name="arrow" /> Ir para o fim</button>}
          {pending.length > 0 && <div className="pending-list">{pending.map(request => <section className="approval-card" key={request.seq} aria-label="Autorização pendente">
            <span className="approval-icon"><Icon name={request.command ? 'tool' : request.kind === 'delete' ? 'trash' : 'edit'} /></span>
            <div className="approval-body">
              <strong>{request.command ? 'Rodar este comando no seu PC?' : request.kind === 'delete' ? 'Excluir este arquivo?' : 'Aplicar esta mudança?'}</strong>
              {request.command ? <><code className="command-line">{commandLine(request.command)}</code>
                {fullCommand(request.command) !== commandLine(request.command) && <details><summary>Comando completo<Icon name="chevron" /></summary>
                  <code className="command-line">{fullCommand(request.command)}</code></details>}
                {!request.command.isolated && <p>Roda com o alcance da sua conta, sem isolamento.</p>}</> : <p><code>{request.change?.path}</code></p>}
            </div>
            <div className="actions">{(['deny', 'approve'] as const).map(decision => <button key={decision} type="button" disabled={busy}
              className={decision === 'approve' ? 'primary' : 'button-outline'} onClick={() => void act(async () => {
                await port.resolve_approval({ approval_id: request.approval_id, decision })
                setDecisions(items => ({ ...items, [request.approval_id]: decision }))
              }, 'Não foi possível registrar a decisão.')}>{decision === 'approve' ? 'Permitir' : 'Recusar'}</button>)}</div>
          </section>)}</div>}
          {failure && <Notice onClose={() => setFailure('')}>{failure}</Notice>}
          {awayModel && <Notice>O {modelOption(awayModel).label} não está disponível agora. Escolha outro modelo ou espere.</Notice>}
          {session && !session.saved && policy && needsConsent && !running && <section className="approval-card approval-wide" aria-label="Aviso de privacidade">
            <span className="approval-icon"><Icon name="alert" /></span>
            <div className="approval-body">
              <strong>{policy.trains_on_data ? 'Este modelo treina com o que você envia' : 'Este modelo fica fora da sua rede'}</strong>
              <p>{policy.notice}</p>
              <p>Vale para esta sessão inteira, inclusive o que já foi conversado nela. Depois de enviado, não dá para desfazer.</p>
            </div>
            <div className="actions"><button type="button" className="button-outline" onClick={() => { setConsents(items => new Set(items).add(consentKey)); composer.current?.focus() }}>Entendi, usar mesmo assim</button>
              <button type="button" className="primary" onClick={() => chooseModel('')}>Voltar ao meu modelo</button></div>
          </section>}
          {saved.problem && <Notice>{saved.problem}</Notice>}
          {session?.saved ? <div className="resume">
            <p>Conversa guardada. Para continuar, confirme a pasta <strong>{projectName(session.root)}</strong>.</p>
            <button type="button" className="primary" disabled={busy} onClick={() => goOn(session)}><Icon name="folder" />Continuar</button>
          </div> : <form className="composer" data-full={fullEffort || undefined} onSubmit={event => { event.preventDefault(); submit() }}>
            {policy && !needsConsent && <p className="away-line"><Icon name="alert" /><span>O que você enviar <strong>sai da sua rede</strong>{policy.trains_on_data && <> e <strong>treina modelos</strong> de terceiros</>}.</span></p>}
            <textarea aria-label="Tarefa" ref={composer} value={draft} rows={1} onChange={event => setDraft(event.target.value)}
              onKeyDown={submitOnEnter} placeholder={session ? 'O que você quer fazer?' : 'Escolha uma pasta para começar'} />
            <div className="composer-footer">
              <button className="pill" aria-label={session ? 'Trocar de pasta' : 'Abrir pasta'} title={session?.root ?? 'Abrir pasta'} type="button" disabled={busy || running} onClick={chooseFolder}>
                <Icon name="folder" /><span>{session ? projectName(session.root) : 'Pasta'}</span></button>
              <Popover label="Permissões" role={menu === 'trust' ? 'dialog' : 'menu'} className={`pill ${level === 2 ? 'pill-alert' : ''}`}
                open={menu === 'permissions' || menu === 'trust'} onOpenChange={open => setMenu(open ? 'permissions' : null)} disabled={!session || busy || running}
                trigger={<><Icon name={permissionLevels[level].icon} /><span>{permissionLevels[level].short}</span><Icon name="chevron" /></>}>
                {menu === 'trust' ? <div className="trust">
                  <strong>Você confia neste projeto?</strong>
                  <p>Comandos rodam com o alcance da sua conta, sem isolamento de arquivos ou rede. Cada mudança e cada comando ainda pede autorização.</p>
                  <div className="actions"><button type="button" className="button-outline" onClick={() => setMenu('permissions')}>Voltar</button>
                    <button type="button" className="primary" disabled={busy} onClick={() => setLevel(2)}>Confirmar confiança</button></div>
                </div> : <><p className="menu-title">O que o agente pode fazer</p>
                  <OptionList options={permissionLevels} value={String(level)} disabled={busy}
                    onChoose={value => value === String(level) ? setMenu(null) : value === '2' ? setMenu('trust') : setLevel(Number(value))} /></>}
              </Popover>
              <span className="composer-space" />
              <Select label="Modelo" icon="model" options={models.map(item => modelOption(item.id, item.data_policy))} value={currentModel} onChange={chooseModel}
                disabled={busy || running} empty={awayModel ? modelOption(awayModel).label : models.length ? 'Escolher modelo' : 'Sem modelo'} />
              {effortLevels.length > 1 && effortAt >= 0 && <Popover label="Raciocínio" align="end" className="pill pill-effort" panelClass="effort-panel" value={effort}
                open={menu === 'effort'} onOpenChange={open => setMenu(open ? 'effort' : null)} disabled={busy || running}
                trigger={<><LevelBars at={effortAt} of={effortLevels.length} /><span data-full={fullEffort || undefined}>{effortLevels[effortAt].label}</span></>}>
                <LevelSlider label="Raciocínio" levels={effortLevels} value={effortLevels[effortAt].value} onChange={chooseEffort} />
              </Popover>}
              {running && taskId ? <button type="button" className="send-button" aria-label="Parar tarefa" title="Parar" disabled={busy}
                onClick={() => void act(() => port.cancel_task({ task_id: taskId }), 'Não foi possível parar a tarefa.')}><Icon name="stop" /></button> :
                <button type="submit" className="primary send-button" aria-label="Enviar tarefa" title="Enviar"
                  disabled={!session || busy || !draft.trim() || !modelInfo || needsConsent}><Icon name="send" /></button>}
            </div>
          </form>}
        </div>
      </section>
    </div>
  </main>
}

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { LevelBars, LevelSlider, Notice, OptionList, Popover, Select, Sidebar } from '../controls'
import { Icon, narrowLayout, submitOnEnter, useConversationScroll, type IconName } from '../conversation'
import { Decoded } from '../Decoded'
import { Markdown } from '../Markdown'
import { LetterStar, Mark } from '../Star'
import { commandLine, CommandBlock, Diff, Elapsed, fullCommand, toolLabel, ToolRow, type Request } from './Activity'
import type { AgentEvent, AgentPort, Command, CustomModels, ConversationStore, Dictation, ConversationSummary, ModelInfo, Access, Session, TaskStatus, RestartRisk } from './contract'
import { accessLevel, accessLevels, defaultAccess } from './access'
import type { ModelSettingsPreview } from './ModelSettings'
import { today } from '../workspace/localModel'
import { ResultCard } from '../workspace/ResultCard'
import { services } from './Connections'
import { Settings, type SettingsSection } from './Settings'
import type { ConnectionsState } from './useConnections'
import { modelOption } from './models'
import type { AppUpdateState } from './useAppUpdate'
import { reduceAgentEvent, verifiedCommand, type AgentState } from './reducer'
import { AttachmentList, isImage, loadAttachment, type DraftAttachment } from './Attachments'
import { canPreview, Delivery, type DeliveredFile, type DeliveryMode } from './Delivery'
import { DictateButton, DictationBar, useDictation } from './Dictate'
import { joinSpoken, type Recorder } from './record'
import type { DataPort } from '../data/contract'
import { DataPane } from '../data/DataPane'
import { CatalogTree, tableName } from '../data/CatalogTree'
import { useData } from '../data/useData'
import { PipelinePane } from '../data/PipelinePane'
import { usePipelines } from '../data/usePipelines'
import { Dot, LabPane } from '../data/LabPane'
import { useLab } from '../data/useLab'
import { OntologyPane } from '../data/OntologyPane'
import { useOntologies } from '../data/useOntologies'
import type { WorkspacePort } from '../workspace/contract'
import { FilesTree } from '../workspace/FilesTree'
import { QueriesPane } from '../workspace/QueriesPane'
import { useAsk } from '../workspace/useAsk'
import { useFileAsk } from '../workspace/useFileAsk'
import { useFiles } from '../workspace/useFiles'
import { useWorkspace } from '../workspace/useWorkspace'
import { fromServer, isRestored, turns, unpack, useSaved, type WaitForSaves } from './saved'
import { resultTools, transcript } from './transcript'

type Update = AgentEvent | { type: 'open'; id: string; events?: AgentEvent[] }
  | { type: 'retire'; id: string; root: string | null } | { type: 'close'; id: string }
type Area = 'queries' | 'catalog' | 'ontology' | 'pipeline' | 'chat'
const areas: { id: Area; name: string; icon: IconName }[] = [{ id: 'queries', name: 'Consultas', icon: 'query' }, { id: 'catalog', name: 'Catálogo', icon: 'data' }, { id: 'ontology', name: 'Ontologia', icon: 'ontology' }, { id: 'pipeline', name: 'Pipeline', icon: 'pipeline' }, { id: 'chat', name: 'Conversas', icon: 'chat' }]
type SessionState = AgentState & { closedRoot?: string | null }
/** A saved conversation is read-only until resumed. */
type Entry = Session & { saved?: boolean; /** Commands that no longer ask here. */ allowed?: string[] }
type Decision = 'approve' | 'deny'
type Answer = Parameters<AgentPort['resolve_approval']>[0]['decision']
const approvalText = {
  change: { icon: 'edit', title: 'Aplicar esta mudança?', once: 'Permitir só esta', lasting: 'Permitir todas nesta conversa' },
  delete: { icon: 'trash', title: 'Excluir este arquivo?', once: 'Permitir', lasting: '' },
  command: { icon: 'tool', title: 'Rodar este comando no seu PC?', once: 'Permitir só agora', lasting: 'Permitir este comando nesta conversa' },
} as const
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
  max: { label: 'Máximo', hint: 'Pensa tudo o que consegue. Demora bem mais.' },
}
const suggestions: { icon: IconName; title: string; prompt: string }[] = [
  { icon: 'bug', title: 'Corrigir um bug', prompt: 'Os testes estão falhando. Encontre a causa, corrija e rode os testes de novo.' },
  { icon: 'eye', title: 'Entender o projeto', prompt: 'Leia o projeto e explique em poucas frases o que ele faz e como está organizado.' },
  { icon: 'list', title: 'Escrever testes', prompt: 'Escreva testes para as partes do projeto que ainda não têm e rode todos no final.' },
]
const chatSuggestions: typeof suggestions = [
  { icon: 'eye', title: 'Entender um assunto', prompt: 'Me explique como funciona a memória humana.' },
  { icon: 'list', title: 'Revisar um texto', prompt: 'Você pode me ajudar a revisar um texto?' },
  { icon: 'bug', title: 'Tirar uma dúvida de código', prompt: 'Qual a diferença entre uma lista e um conjunto em Python?' },
]
const effortsKey = 'ai-lab.raciocinio'
function savedEfforts(): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(effortsKey) ?? '{}')
    return saved && typeof saved === 'object' ? saved as Record<string, string> : {}
  } catch { return {} }
}

function collect(states: Record<string, SessionState>, event: Update) {
  if (event.type === 'open') return { ...states, [event.id]: { session_id: event.id, seq: -1, events: event.events ?? [] } }
  if (event.type === 'retire') {
    const state = states[event.id]
    return state ? { ...states, [event.id]: { ...state, closedRoot: event.root } } : states
  }
  if (event.type === 'close') {
    const next = { ...states }
    delete next[event.id]
    return next
  }
  if (!('session_id' in event)) return states
  const current = states[event.session_id]
  if (!current || current.closedRoot !== undefined) return states
  return { ...states, [event.session_id]: reduceAgentEvent(current, event) }
}

const projectName = (root: string | null) => root?.split(/[/\\]/).filter(Boolean).at(-1) || root || 'Conversa'
const conversationTitle = (events: AgentEvent[]) =>
  Array.from(events.find(event => event.type === 'task_started')?.prompt.trim().replace(/\s+/g, ' ') ?? '').slice(0, 200).join('') || 'Nova sessão'

function without<T>(items: Record<string, T>, id: string) {
  const next = { ...items }
  delete next[id]
  return next
}

export function AgentWorkspace({ port, store, models, selectRoot, simulated = false, initialRoot, initialPrompt, initialDelivery, initialAttachments, appUpdate, connections, customModels, settingsOpen, onSettingsOpenChange, settingsPreview, settingsSection = 'permissoes', inert, onSaveQueue, onRestartRisk, dictation: speech, recorder, data: dataPort, workspace: workspacePort }: {
  port: AgentPort
  store?: ConversationStore
  /** Without it the app is only the conversations. */
  data?: DataPort
  workspace?: WorkspacePort
  inert?: boolean
  onSaveQueue?: (wait: WaitForSaves) => void
  onRestartRisk?: (risk: RestartRisk) => void
  dictation?: Dictation
  /** Replaces the microphone in tests and previews. */
  recorder?: Recorder
  models: ModelInfo[]
  connections?: ConnectionsState
  customModels?: CustomModels
  appUpdate?: AppUpdateState
  settingsOpen?: boolean
  onSettingsOpenChange?: (open: boolean) => void
  settingsPreview?: ModelSettingsPreview
  settingsSection?: SettingsSection
  selectRoot: (start?: string) => Promise<string | null>
  simulated?: boolean
  initialRoot?: string
  initialPrompt?: string
  initialDelivery?: { path: string; mode: DeliveryMode; viewport?: string }
  initialAttachments?: DraftAttachment[]
}) {
  const [states, dispatch] = useReducer(collect, {})
  const [chosenArea, setArea] = useState<Area>('chat')
  // The data connection can be removed while one of its areas is open.
  const area = dataPort ? chosenArea : 'chat'
  const inCatalog = area === 'catalog'
  const inQueries = area === 'queries'
  const inPipeline = area === 'pipeline'
  const inOntology = area === 'ontology'
  const inChat = area === 'chat'
  const [tables, setTables] = useState(false)
  const data = useData(dataPort, inCatalog ? 'item' : inOntology || inQueries && tables ? 'tree' : undefined)
  const pipelines = usePipelines(dataPort, inPipeline)
  const lab = useLab(workspacePort && dataPort, inPipeline)
  const ontologies = useOntologies(dataPort, inOntology)
  // Without an automation to show first, the person's own pipelines come first.
  const labAt = lab.creating || lab.pipeline || pipelines.pipelines?.length !== 0 ? undefined : lab.pipelines?.[0]
  if (labAt && inPipeline) lab.show(labAt.id)
  const inLab = lab.creating || Boolean(lab.pipeline)
  const workspace = useWorkspace(workspacePort, inQueries)
  const codeFiles = useFiles(workspacePort, workspace)
  const [sessions, setSessions] = useState<Entry[]>([])
  const [selected, updateSelected] = useState<string | null>(null)
  const selection = useRef<string | null>(null)
  const setSelected = useCallback((id: string | null) => {
    selection.current = id
    updateSelected(id)
  }, [])
  const [tasks, setTasks] = useState<Record<string, string>>({})
  const [sidebar, setSidebar] = useState(() => !window.matchMedia(narrowLayout).matches)
  const [query, setQuery] = useState('')
  const [model, setModel] = useState('')
  const [chosenPolicy, setChosenPolicy] = useState(false)
  const [consents, setConsents] = useState<ReadonlySet<string>>(new Set())
  const [efforts, setEfforts] = useState(savedEfforts)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [draftFiles, setDraftFiles] = useState<Record<string, DraftAttachment[]>>({})
  const [readingFiles, setReadingFiles] = useState(0)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const filePicker = useRef<HTMLInputElement>(null)
  const [delivery, setDelivery] = useState<{ session: string; path: string; mode: DeliveryMode; viewport?: string }>()
  const [smallScreen, setSmallScreen] = useState(() => window.matchMedia(narrowLayout).matches)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [menu, setMenu] = useState<'effort' | 'access' | 'changes' | null>(null)
  const [starts, setStarts] = useState<Record<string, number>>({})
  const composer = useRef<HTMLTextAreaElement>(null)
  const settingsOrigin = useRef<HTMLButtonElement | null>(null)
  const settingsGear = useRef<HTMLButtonElement>(null)
  const accessPill = useRef<HTMLButtonElement>(null)
  const sidebarToggle = useRef<HTMLButtonElement>(null)
  const [addingModel, setAddingModel] = useState(false)
  const [section, setSection] = useState(settingsSection)
  const showSettings = Boolean(settingsOpen)
  const broken = connections?.items.find(({ estado }) => estado === 'falhou' || estado === 'parada')
  useLayoutEffect(() => {
    if (showSettings || !settingsOrigin.current) return
    const origin = settingsOrigin.current
    settingsOrigin.current = null
    origin.focus()
    if (document.activeElement !== origin) (sidebar ? settingsGear.current : sidebarToggle.current)?.focus()
  }, [showSettings, sidebar])

  function openSettings(origin: HTMLButtonElement | null, to: SettingsSection = 'permissoes', adding = false) {
    settingsOrigin.current = origin
    setSection(to)
    setAddingModel(adding)
    setMenu(null)
    onSettingsOpenChange?.(true)
  }
  const [decisions, setDecisions] = useState<Record<string, Record<string, Decision>>>({})
  const session = sessions.find(item => item.session_id === selected)
  const events = selected ? states[selected]?.events ?? emptyEvents : emptyEvents
  const { hidden, previous } = useMemo(() => transcript(events), [events])
  const draftId = selected ?? ''
  const draft = drafts[draftId] ?? ''
  const setDraft = (value: string, id = draftId) => setDrafts(items => ({ ...items, [id]: value }))
  const files = draftFiles[draftId] ?? []
  useEffect(() => {
    if (!inert) composer.current?.focus()
  }, [selected, inert])
  const taskId = selected ? tasks[selected] : undefined
  const finished = events.some(event => event.type === 'task_finished' && event.task_id === taskId)
  const running = Boolean(taskId && !finished)
  const level = accessLevel(session?.access ?? 'ask')
  const latestTool = events.filter(event => event.type === 'tool_requested').findLast(event => event.task_id === taskId)
  // Only the user picks a model that sends data outside: neither the default nor a replacement ever is one.
  const local = models.find(item => !item.data_policy)
  const awayModel = models.some(item => item.id === model) || !chosenPolicy ? '' : model
  const modelInfo = models.find(item => item.id === model) ?? (awayModel ? undefined : local)
  const currentModel = modelInfo?.id ?? awayModel
  const badImages = !modelInfo?.images && files.some(file => !file.error && isImage(file))
  const policy = modelInfo?.data_policy
  const consentKey = [draftId, Boolean(session?.root), currentModel].join(' ')
  const needsConsent = Boolean(policy && !consents.has(consentKey))
  // The executor refuses it too: rows from the server never go to a model outside.
  const keepsData = Boolean(policy && events.some(fromServer))
  const effort = modelInfo && (modelInfo.efforts.includes(efforts[currentModel]) ? efforts[currentModel] : modelInfo.default_effort ?? undefined)
  const effortLevels = (modelInfo?.efforts ?? []).map(value => ({ value, ...effortText[value] ?? { label: value, hint: '' } }))
  const effortAt = effortLevels.findIndex(item => item.value === effort)
  const fullEffort = effortLevels.length > 1 && effortAt === effortLevels.length - 1
  const scroll = useConversationScroll(events, selected)
  const changes = events.filter(event => event.type === 'change_applied').filter(event => !events.some(later =>
    later.type === 'change_reverted' && later.seq > event.seq && later.change_id === event.change_id))
  const canInspect = Boolean(session?.root && !session.saved && (port.read_code || port.open_preview))
  const delivered = new Map<string, DeliveredFile>()
  for (const item of changes) {
    const approval = events.findLast((event): event is Request => event.type === 'approval_requested' && event.task_id === item.task_id &&
      event.seq < item.seq && event.change?.path === item.path)
    const revision = events.findLast(event => (event.type === 'change_applied' || event.type === 'change_reverted') && event.path === item.path)?.seq ?? item.seq
    delivered.set(item.path, { path: item.path, deleted: item.action === 'delete', change: approval?.change, revision })
  }
  const panel = canInspect && delivery?.session === selected ? delivery : undefined
  const panelPath = panel && (delivered.has(panel.path) ? panel.path : delivered.keys().next().value ?? '')
  const pending = events.filter((event): event is Request => event.type === 'approval_requested' &&
    event.task_id === taskId && running && !event.granted && !decisions[event.session_id]?.[event.approval_id] && !events.some(later =>
      later.type === 'tool_finished' && later.task_id === event.task_id && later.call_id === event.call_id))
  const title = (item: Session) => conversationTitle(states[item.session_id]?.events ?? emptyEvents)
  const open = useMemo(() => [...sessions, ...Object.values(states).flatMap(state =>
    state.closedRoot === undefined ? [] : [{ session_id: state.session_id, root: state.closedRoot }]
  )].map(({ session_id, root }) => {
    const own = states[session_id]?.events ?? emptyEvents
    return { session_id, root, events: own, closed: states[session_id]?.closedRoot !== undefined,
      title: conversationTitle(own), project: Array.from(projectName(root)).slice(0, 200).join('') }
  }), [sessions, states])
  const saved = useSaved(store, open)
  const { waitForSaves: conversationSaves } = saved
  const { waitForSaves: notebookSaves } = workspace
  const { waitForSaves: fileSaves } = codeFiles
  const { waitForSaves: ontologySaves } = ontologies
  // Questions about the person's data stay with models of their own network.
  const ownModels = models.filter(item => !item.data_policy).map(item => item.id)
  const notebookAsk = useAsk(workspacePort, workspace, ownModels)
  const fileAsk = useFileAsk(workspacePort, codeFiles, ownModels)
  const waitForSaves = useCallback<WaitForSaves>(() => {
    const waiting = [conversationSaves(), notebookSaves(), fileSaves(), ontologySaves()].filter(item => item !== undefined)
    return waiting.length ? Promise.all(waiting).then(() => {}) : undefined
  }, [conversationSaves, notebookSaves, fileSaves, ontologySaves])
  useLayoutEffect(() => { onSaveQueue?.(waitForSaves) }, [onSaveQueue, waitForSaves])
  useEffect(() => {
    for (const item of open) {
      if (item.closed) dispatch({ type: 'close', id: item.session_id })
    }
  }, [open])
  const taskRunning = sessions.some(item => tasks[item.session_id] && !states[item.session_id]?.events.some(event =>
    event.type === 'task_finished' && event.task_id === tasks[item.session_id]))
  const dictation = useDictation({ service: speech, place: draftId, record: recorder, onProblem(message) {
    setFailure(message)
    if (message) composer.current?.focus()
  }, onText(text, id) {
    const field = composer.current, here = id === draftId && field
    const { value, caret } = joinSpoken(drafts[id] ?? '', text, ...here ? [field.selectionStart, field.selectionEnd] as const : [])
    // The field needs the new text before the cursor can be placed in it.
    flushSync(() => setDraft(value, id))
    if (here) { field.focus(); field.setSelectionRange(caret, caret) }
  } })
  const unsent = dictation.active || ['', ...sessions.map(item => item.session_id)].some(id => drafts[id]?.trim() || draftFiles[id]?.length)
  const unsaved = (!store || saved.offline) && open.some(item => item.events.length)
  const restartRisk: RestartRisk = taskRunning ? 'task' : unsent ? 'draft' : unsaved ? 'unsaved' : null
  useEffect(() => { onRestartRisk?.(restartRisk) }, [onRestartRisk, restartRisk])
  const [removing, setRemoving] = useState('')

  useEffect(() => port.subscribe(dispatch), [port])
  useEffect(() => {
    const media = window.matchMedia(narrowLayout)
    const change = () => setSmallScreen(media.matches)
    media.addEventListener?.('change', change)
    return () => media.removeEventListener?.('change', change)
  }, [])
  useEffect(() => {
    if (delivery && delivery.session !== selected) setDelivery(undefined)
  }, [delivery, selected])
  useEffect(() => {
    if (!initialRoot) return
    let active = true
    void (async () => {
      try {
        const opened = await port.open_session({ root: initialRoot })
        if (!active) return
        dispatch({ type: 'open', id: opened.session_id })
        setSessions([opened])
        setSelected(opened.session_id)
        if (initialDelivery) setDelivery({ session: opened.session_id, ...initialDelivery })
        if (initialAttachments) setDraftFiles({ [opened.session_id]: initialAttachments })
        if (initialPrompt && models[0]) {
          const task = await port.start_task({ session_id: opened.session_id, prompt: initialPrompt, model: models[0].id })
          if (active) setTasks({ [opened.session_id]: task.task_id })
        }
      } catch {
        if (active) setFailure('Não foi possível iniciar a prévia.')
      }
    })()
    return () => { active = false }
  }, [port, initialRoot, initialPrompt, initialDelivery, initialAttachments, models, setSelected])

  const sessionState = (item: Session) => {
    const task = tasks[item.session_id]
    const own = states[item.session_id]?.events.filter(event => event.task_id === task) ?? []
    if (!task || own.some(event => event.type === 'task_finished')) return 'idle'
    return own.some(event => event.type === 'approval_requested' && !event.granted && !decisions[event.session_id]?.[event.approval_id] && !own.some(later =>
      later.type === 'tool_finished' && later.call_id === event.call_id)) ? 'waiting' : 'running'
  }

  async function act(operation: () => Promise<void>, error: string) {
    setBusy(true)
    setFailure('')
    try { await operation() } catch (cause) {
      setFailure(cause && typeof cause === 'object' && 'code' in cause && 'message' in cause && typeof cause.message === 'string' ? cause.message : error)
    } finally { setBusy(false) }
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
      if (session && !session.saved && !session.root) {
        const updated = await port.attach_root({ session_id: session.session_id, root, access: defaultAccess() })
        setSessions(items => items.map(item => item.session_id === updated.session_id ? updated : item))
        composer.current?.focus()
        return
      }
      const opened = await port.open_session({ root, access: defaultAccess() })
      setDraft(draft, opened.session_id)
      updateFiles(() => files, opened.session_id)
      setDraft('')
      updateFiles(() => [])
      dispatch({ type: 'open', id: opened.session_id })
      if (session) chooseModel('')
      setSessions(items => [opened, ...items])
      setSelected(opened.session_id)
      scroll.jump()
      composer.current?.focus()
    }, 'Não foi possível abrir a pasta.')
  }

  function newSession() {
    setSelected(null)
    chooseModel('')
    setDraft('', '')
    updateFiles(() => [], '')
    setConsents(items => new Set([...items].filter(key => !key.startsWith(' '))))
    setMenu(null)
    composer.current?.focus()
    if (narrow()) setSidebar(false)
  }
  function openSaved(item: ConversationSummary) {
    void act(async () => {
      const id = `salva:${item.id}`
      const found = await store!.load(item.id)
      const { root, events: earlier } = unpack(found.conteudo, id)
      saved.adopt(id, item.id, found.revisao, earlier.length)
      dispatch({ type: 'open', id, events: earlier })
      setSessions(items => [{ session_id: id, root, access: 'read_only', saved: true }, ...items])
      setSelected(id)
      setMenu(null)
      scroll.jump()
    }, 'Não foi possível abrir a conversa.')
  }

  function goOn(entry: Entry) {
    void act(async () => {
      const history = turns(events)
      // Works right away when the folder was already picked since the app opened.
      const opened = entry.root
        ? await port.open_session({ root: entry.root, history, access: defaultAccess() }).catch(async () => {
          const root = await selectRoot(entry.root ?? undefined)
          return root ? port.open_session({ root, history, access: defaultAccess() }) : null
        })
        : await port.open_session({ history })
      if (!opened) return
      const id = opened.session_id
      chooseModel('')
      saved.move(entry.session_id, id)
      dispatch({ type: 'open', id, events: events.map(event => ({ ...event, session_id: id })) })
      dispatch({ type: 'close', id: entry.session_id })
      setSessions(items => items.map(item => item === entry ? opened : item))
      setSelected(id)
      composer.current?.focus()
    }, 'Não foi possível continuar a conversa.')
  }

  const updateSession = (id: string, change: (item: Entry) => Partial<Entry>) =>
    setSessions(items => items.map(item => item.session_id === id ? { ...item, ...change(item) } : item))

  function setAccess(access: Access) {
    if (!session) return
    const { session_id } = session
    void act(async () => {
      await port.set_access({ session_id, access })
      updateSession(session_id, () => ({ access, allowed: undefined }))
      setMenu(null)
    }, 'Não foi possível trocar a permissão.')
  }

  function answer(request: Request, decision: Answer) {
    const { approval_id, session_id, command } = request
    void act(async () => {
      await port.resolve_approval({ approval_id, decision })
      setDecisions(items => ({ ...items, [session_id]: { ...items[session_id], [approval_id]: decision === 'deny' ? 'deny' : 'approve' } }))
      if (decision === 'approve_session') updateSession(session_id, item => command ?
        { allowed: [...new Set(item.allowed).add(commandLine(command))] } : { access: 'edit' })
    }, 'Não foi possível registrar a decisão.')
  }

  function inspect(path: string, mode: DeliveryMode) {
    if (!session || !canInspect) return
    setMenu(null)
    setDelivery({ session: session.session_id, path, mode })
  }

  function updateFiles(update: (files: DraftAttachment[]) => DraftAttachment[], id = draftId) {
    setDraftFiles(all => ({ ...all, [id]: update(all[id] ?? []) }))
  }

  function addFiles(items: File[]) {
    if (!items.length || session?.saved || busy || running) return
    const id = draftId
    const batch = items.slice(0, 11)
    setReadingFiles(count => count + 1)
    if (policy) setConsents(previous => new Set([...previous].filter(key => key !== consentKey)))
    void Promise.all(batch.map(loadAttachment)).then(added => updateFiles(previous => {
      const next = [...previous]
      const used = (images: boolean) => next.reduce((total, file) => total + (isImage(file) === images && !file.error ? file.size : 0), 0)
      for (const file of added) {
        // One additional chip explains the rejection when the batch exceeds capacity.
        if (next.length === 11) break
        if (next.length === 10) next.push({ ...file, data: undefined, error: 'Até 10 anexos por pedido.' })
        else if (!file.error && used(isImage(file)) + file.size > (isImage(file) ? 8 : 1) * 1024 * 1024) {
          next.push({ ...file, data: undefined, error: isImage(file) ? 'Imagens acima de 8 MB no total' : 'Textos acima de 1 MB no total' })
        } else next.push(file)
      }
      return next
    }, id)).finally(() => setReadingFiles(count => count - 1))
  }

  function submit() {
    if (session?.saved || busy || running || !draft.trim() || !modelInfo || needsConsent || keepsData || badImages || readingFiles) return
    const attachments = files.flatMap(({ name, data, error }) => error || data === undefined ? [] : [{ name, data }])
    scroll.jump()
    void act(async () => {
      const opened = session ?? await port.open_session({})
      const id = opened.session_id
      if (!session) {
        dispatch({ type: 'open', id })
        setSessions(items => [opened, ...items])
        setSelected(id)
        setDraft(draft, id)
        updateFiles(() => files, id)
        setDraft('', '')
        updateFiles(() => [], '')
        if (policy) setConsents(items => new Set([...items].filter(key => !key.startsWith(' '))).add([id, false, currentModel].join(' ')))
      }
      const { task_id } = await port.start_task({ session_id: id, prompt: draft.trim(), model: currentModel, effort, today: today(), ...attachments.length > 0 && { attachments }, ...policy && { data_exposure_accepted: true } })
      setStarts(items => ({ ...items, [id]: Date.now() }))
      setTasks(items => ({ ...items, [id]: task_id }))
      setDraft('', id)
      updateFiles(() => [], id)
    }, 'Não foi possível iniciar a tarefa.')
  }

  function revert(changeId: string) {
    void act(() => port.revert_change({ change_id: changeId }), 'Não foi possível desfazer a mudança.')
  }

  function renderEvent(event: AgentEvent, index: number) {
    if (hidden.has(event.seq)) return null
    const related = events.filter(item => item.task_id === event.task_id)
    const active = running && event.task_id === taskId
    switch (event.type) {
      case 'task_started': return <Fragment key={event.seq}><p className="prompt">{event.prompt}</p>
        <AttachmentList files={event.attachments ?? []} />
        {event.leaves_network && <p className="prompt-away"><Icon name="alert" />Enviado para fora da sua rede: {modelOption(event.model).label}</p>}</Fragment>
      case 'attachment_notice': return <p className="muted" role="status" key={event.seq}>{event.message}</p>
      case 'assistant_text': return <div className="answer" key={event.seq}><Markdown>{event.text}</Markdown></div>
      case 'result_shown': {
        const earlier = previous.get(event.seq)
        return <Fragment key={event.seq}>
          {earlier && <details className="row-group"><summary className="row"><Icon name="data" />
            <span className="row-text">{earlier.length === 1 ? '1 consulta anterior' : `${earlier.length} consultas anteriores`}</span><Icon name="chevron" /></summary>
            <ul>{earlier.map(item => <li key={item.seq}>{item.title}{item.code && <pre><code>{item.code}</code></pre>}</li>)}</ul>
          </details>}
          <ResultCard title={event.title} data={event.result} view={event.view} reading={event.reading} code={event.code} language={event.language} download={dataPort && workspace.download} />
        </Fragment>
      }
      case 'tool_requested': {
        // While a query runs, the status line below already says so.
        if (active && event.tool === 'query_data' && !related.some(item => item.type === 'tool_finished' && item.call_id === event.call_id)) return null
        if (event.tool !== 'query_data' && related.some(item => item.type === 'result_shown' && item.call_id === event.call_id)) return null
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
        const decision = decisions[event.session_id]?.[event.approval_id] ?? (event.granted || result?.ok || commandRan ? 'approve' : result?.error_code === 'denied' ? 'deny' : undefined)
        const waiting = pending.includes(event)
        if (event.command) return <CommandBlock key={event.seq} request={event as Request & { command: Command }} events={related}
          decision={decision} waiting={waiting} active={active} />
        const change = event.change
        if (!change) return null
        const failed = decision === 'approve' && result?.ok === false
        return <Diff key={event.seq} change={change}
          onOpen={canInspect && delivered.get(change.path)?.change ? () => inspect(change.path, 'diff') : undefined} state={waiting ? 'waiting' : failed ? 'failed' : decision === 'approve' ? 'ok' : 'idle'}
          badge={waiting ? 'Aguardando' : failed ? 'Não aplicado' : decision === 'approve' ? 'Permitido' : decision === 'deny' ? 'Recusado' : 'Encerrado'} />
      }
      case 'task_finished': {
        const applied = changes.filter(item => item.task_id === event.task_id)
        const available = applied.map(item => delivered.get(item.path)).find(item => item && !item.deleted && canPreview(item.path) &&
          (/\.(md|markdown)$/i.test(item.path) ? port.read_code : port.open_preview))
        const snapshot = related.filter(item => item.seq <= event.seq)
        const proof = verifiedCommand(snapshot)
        const good = event.status === 'completed'
        // Uma resposta de conversa já é o resultado: só há o que resumir quando a IA usou alguma ferramenta.
        if (good && !applied.length && !related.some(item => item.type === 'tool_requested' && !resultTools.has(item.tool))) return null
        return <div className="task-summary" key={event.seq} data-state={good ? proof || !applied.length ? 'ok' : 'warn' : 'failed'}>
          <p className="summary-title"><Icon name={good ? 'check' : 'alert'} />{canInspect && applied.length ?
            <button type="button" className="delivery-link" onClick={() => inspect(applied[0].path, 'diff')}>{statusText[event.status]}</button> : statusText[event.status]}</p>
          {!good && event.message && <p className="muted">{event.message}</p>}
          {proof && <p className="summary-line"><code>{commandLine(proof)}</code> passou</p>}
          {!proof && applied.length > 0 && <p className="summary-line">Alterado, mas não testado</p>}
          {applied.map(item => changeLine(item.change_id, item.path))}
          {canInspect && available && <button type="button" className="button-outline" onClick={() => inspect(available.path, 'preview')}><Icon name="eye" />Ver prévia</button>}
        </div>
      }
      default: return null
    }
  }

  function changeLine(id: string, path: string) {
    return <div className="change-line" key={id}><Icon name="file" />{canInspect ?
      <button type="button" className="delivery-link" title={path} onClick={() => inspect(path, 'code')}><code className="change-path"><bdi>{path}</bdi></code></button> :
      <code className="change-path" title={path}><bdi>{path}</bdi></code>}
      {!isRestored(id) && <button type="button" className="button-quiet" disabled={busy || running} onClick={() => revert(id)}><Icon name="undo" />Desfazer</button>}</div>
  }

  function go(next: Area) {
    setMenu(null)
    if (next !== 'chat' && dictation.active) dictation.cancel()
    setArea(next)
  }

  function queryTable(id: string) {
    go('queries')
    void codeFiles.create('sql', { nome: tableName(id), texto: `SELECT *\nFROM ${id}\nLIMIT 100` }).then(made => { if (made) void codeFiles.run(made) })
  }

  const matches = (text: string) => text.toLocaleLowerCase('pt-BR').includes(query.trim().toLocaleLowerCase('pt-BR'))
  const shown = sessions.filter(item => matches(`${title(item)} ${projectName(item.root)}`))
  const openIds = sessions.map(item => saved.entry(item.session_id))
  const stored = saved.items.filter(item => !openIds.includes(item.id) && matches(`${item.titulo} ${item.projeto || 'Conversa'}`))
  const narrow = () => window.matchMedia(narrowLayout).matches
  /** After a choice, the drawer of a small window gets out of the way. */
  const settle = () => { if (narrow()) setSidebar(false) }
  const areaName = areas.find(({ id }) => id === area)!.name
  const started = selected ? starts[selected] : undefined

  return <main className="conversation-shell" inert={inert}>
    <header className="conversation-top" data-tauri-drag-region="deep" inert={showSettings}>
      <button className="icon-button" ref={sidebarToggle} aria-label={sidebar ? 'Recolher sessões' : 'Mostrar sessões'} aria-expanded={sidebar}
        aria-controls="agent-sessions" onClick={() => setSidebar(!sidebar)}><Icon name="sidebar" /></button>
      <Mark />
      <h1>{inChat ? session ? events.length ? title(session) : projectName(session.root) : 'AI Lab' : areaName}</h1>
      {(simulated || events.some(event => event.type === 'task_started' && event.simulated)) && <span className="simulation-tag">Simulado</span>}
      <div className="top-actions" hidden={!inChat}>
        {canInspect && changes.length > 0 ? <button type="button" className="icon-button" aria-label="Mudanças"
          onClick={() => inspect(changes.at(-1)!.path, 'diff')}><Icon name="changes" /><span className="count">{changes.length}</span></button> :
        session?.root && <Popover label="Mudanças" side="bottom" align="end" className="icon-button" open={menu === 'changes'}
          onOpenChange={open => setMenu(open ? 'changes' : null)} panelClass="changes-panel"
          trigger={<><Icon name="changes" />{changes.length > 0 && <span className="count">{changes.length}</span>}</>}>
          <p className="menu-title">Arquivos alterados</p>
          {changes.length ? changes.map(item => changeLine(item.change_id, item.path)) : <p className="menu-empty">Nada mudou nesta sessão.</p>}
        </Popover>}
      </div>
    </header>
    <div className="conversation-layout" inert={showSettings}>
      <Sidebar id="agent-sessions" label={inChat ? 'Sessões' : areaName} nav={dataPort && <nav className="area-nav" aria-label="Áreas">
          {areas.filter(({ id }) => workspacePort || id !== 'queries').map(({ id, name, icon }) => <button type="button" key={id} aria-label={name} aria-current={id === area ? 'page' : undefined} onClick={() => go(id)}>
            <Icon name={icon} /><Decoded>{name}</Decoded></button>)}
        </nav>}
        content={inCatalog ? <CatalogTree catalog={data.catalog} selected={data.selected} onPick={({ id }) => { void data.select(id); settle() }} /> :
          inQueries ? <FilesTree files={codeFiles} workspace={workspace} catalog={data.catalog} tables={tables} onTables={setTables} onPick={settle} /> :
          inPipeline ? <>
            {lab.pipelines && <button type="button" className="sidebar-new" aria-pressed={lab.creating} onClick={() => { lab.go('new'); settle() }}><Icon name="plus" />Nova pipeline</button>}
            <div className="sidebar-lists tree"><ul>
              {lab.pipelines?.map(({ id, nome, rodando, ultima }) => <li key={id}><button type="button" className="session" data-depth="0" aria-current={id === lab.pipeline?.id ? 'true' : undefined}
                onClick={() => { lab.go(id); settle() }}><Icon name="pipeline" /><span>{nome}</span>{(rodando || ultima?.situacao === 'falhou') && <Dot of={rodando ? 'rodando' : 'falhou'} />}</button></li>)}
              {pipelines.pipelines?.map(({ id, nome }) => <li key={id}><button type="button" className="session" data-depth="0" aria-current={!inLab && id === pipelines.pipeline?.id ? 'true' : undefined}
                onClick={() => { lab.go(undefined); pipelines.go(id); settle() }}><Icon name="pipeline" /><span>{nome}</span></button></li>)}</ul></div></> :
          inOntology ? <>
            {ontologies.docs && <button type="button" className="sidebar-new" aria-pressed={ontologies.creating} onClick={() => { ontologies.go('new'); settle() }}><Icon name="plus" />Nova ontologia</button>}
            <div className="sidebar-lists tree"><ul>{ontologies.docs?.map(({ id, nome, conceitos }) => { const open = !ontologies.creating && id === ontologies.ontology?.id
              return <li key={id}><button type="button" className="session" data-depth="0" aria-current={open && !ontologies.concept ? 'true' : undefined} onClick={() => { ontologies.go(id); settle() }}><Icon name="ontology" /><span>{nome}</span>{!open && <small>{conceitos.length}</small>}</button>
                {open && <ul>{conceitos.map(concept => <li key={concept.id}><button type="button" className="session" data-depth="1" aria-current={concept.id === ontologies.concept?.id ? 'true' : undefined}
                  onClick={() => { ontologies.go(id, concept.id); settle() }}><span>{concept.nome}</span></button></li>)}</ul>}</li> })}</ul></div></> : undefined} open={sidebar} onClose={() => setSidebar(false)} newLabel="Nova sessão"
        onNew={newSession}
        searchLabel="Buscar sessões" query={query} onQuery={setQuery} listLabel="Abertas agora" empty="Suas sessões aparecem aqui."
        more={store && <>
          <p className="sidebar-label">No seu servidor</p>
          {saved.offline && <p className="sidebar-empty" role="status">Servidor de conversas fora do ar. O que está aberto só dura até fechar o app.</p>}
          {!saved.offline && !stored.length && <p className="sidebar-empty">{query ? 'Nada encontrado.' : 'As conversas ficam guardadas aqui.'}</p>}
          <ul>{stored.map(item => <li key={item.id} className="saved-item">
            <button className="session" aria-label={item.titulo} disabled={busy} onClick={() => { openSaved(item); if (narrow()) setSidebar(false) }}>
              <span className="session-text"><span>{item.titulo}</span><small>{item.projeto || 'Conversa'} · {new Date(item.atualizada_em).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' })}</small></span></button>
            {removing === item.id ? <button type="button" className="button-quiet saved-confirm" autoFocus disabled={busy} onBlur={() => setRemoving('')}
              onClick={() => void act(async () => { await saved.remove(item.id); setRemoving('') }, 'Não foi possível apagar a conversa.')}>Apagar?</button> :
              <button type="button" className="icon-button saved-remove" aria-label={`Apagar ${item.titulo}`} title="Apagar" disabled={busy} onClick={() => setRemoving(item.id)}><Icon name="trash" /></button>}
          </li>)}</ul>
          {saved.more && !query && <button type="button" className="button-quiet saved-more" onClick={() => void saved.showMore()}>Mostrar mais</button>}
        </>}
        footer={<>{broken ? <button type="button" className="button-quiet sidebar-broken" title={broken.motivo} onClick={event => openSettings(event.currentTarget, 'conexoes')}><span className="dot" data-state="failed" />{services[broken.id].name} sem conexão</button> :
          <><span className="dot" data-state={local ? 'ok' : 'idle'} />{local ? 'Modelo conectado' : 'Procurando o modelo…'}</>}
          {onSettingsOpenChange && <button type="button" className="icon-button sidebar-settings" ref={settingsGear}
            aria-label="Configurações" title="Configurações" onClick={event => openSettings(event.currentTarget)}>
            <Icon name="settings" />
          </button>}
        </>}>
        {shown.map(item => <li key={item.session_id} className="saved-item"><button className="session" aria-label={title(item)} aria-current={item === session ? 'true' : undefined} onClick={() => {
          setSelected(item.session_id); setMenu(null); scroll.jump()
          if (narrow()) setSidebar(false)
        }}><span className="session-text"><span>{title(item)}</span><small>{projectName(item.root)}</small></span>
          {sessionState(item) !== 'idle' && <span className="dot" data-state={sessionState(item)} />}</button>
          <button type="button" className="icon-button saved-remove" aria-label={`Fechar ${title(item)}`} title="Fechar sessão" disabled={busy} onClick={() => void act(async () => {
            const id = item.session_id
            if (!item.saved) await port.close_session({ session_id: id })
            updateFiles(() => [], id)
            dispatch(item.saved ? { type: 'close', id } : { type: 'retire', id, root: item.root })
            setSessions(items => items.filter(other => other !== item))
            setTasks(items => without(items, id))
            setStarts(items => without(items, id))
            setDecisions(items => without(items, id))
            if (selection.current !== id) return
            setSelected(null)
            setMenu(null)
            setDraft('', id)
          }, 'Não foi possível fechar a sessão.')}><Icon name="close" /></button></li>)}
      </Sidebar>
      {inCatalog && <DataPane data={data} onFile={id => { go('queries'); void codeFiles.open(id) }} onNotebook={id => { go('queries'); void codeFiles.openNotebook(id) }}
        onQuery={workspacePort && (({ id }) => queryTable(id))} />}
      {inOntology && dataPort && <OntologyPane state={ontologies} port={dataPort} catalog={data.catalog} onTable={id => { go('catalog'); void data.select(id) }} onQuery={workspacePort && queryTable} />}
      {inPipeline && inLab && dataPort && <LabPane lab={lab} port={dataPort.lab} files={codeFiles} workspace={workspace} ask={fileAsk} onTable={id => { go('catalog'); void data.select(id) }} />}
      {inPipeline && !inLab && dataPort && <PipelinePane state={pipelines} port={dataPort} onTable={id => { go('catalog'); void data.select(id) }} />}
      {inQueries && <QueriesPane files={codeFiles} workspace={workspace} fileAsk={fileAsk} notebookAsk={notebookAsk} onOpenData={id => { go('catalog'); void data.select(id) }} />}
      <section className="conversation-pane" aria-label="Conversa do agente" hidden={!inChat} inert={Boolean(panel && smallScreen)}
        data-file-drag={dragging || undefined}
        onDragEnter={event => {
          if (!Array.from(event.dataTransfer.types).includes('Files')) return
          event.preventDefault()
          dragDepth.current += 1
          if (!session?.saved && !busy && !running) setDragging(true)
        }}
        onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false) }}
        onDragOver={event => { if (Array.from(event.dataTransfer.types).includes('Files')) event.preventDefault() }}
        onDrop={event => {
          if (!Array.from(event.dataTransfer.types).includes('Files')) return
          event.preventDefault()
          dragDepth.current = 0
          setDragging(false)
          addFiles(Array.from(event.dataTransfer.files))
        }}>
        {dragging && <div className="attachment-drop" role="status">Solte os arquivos aqui</div>}
        <div className="feed" ref={scroll.feed} onScroll={scroll.onScroll}>
          <div className="reading-column" key={selected}>
            {!events.length && <div className="welcome">
              <LetterStar />
              <h2>{session ? 'Em que posso ajudar?' : 'Vamos começar?'}</h2>
              <p>{session?.root ? <>Trabalhando em <strong>{projectName(session.root)}</strong>. {{ read_only: 'Aqui o agente só lê.', ask: 'Nada muda sem a sua permissão.', edit: 'O agente edita direto, e você pode desfazer.' }[level.value]}</> : 'Converse direto com a IA ou escolha uma pasta para trabalhar nos arquivos dela.'}</p>
              <div className="suggestions">{(session?.root ? suggestions : chatSuggestions).map(item => <button type="button" key={item.title}
                onClick={() => { setDraft(item.prompt); composer.current?.focus() }}><Icon name={item.icon} /><strong>{item.title}</strong><span>{item.prompt}</span></button>)}</div>
              {!session?.root && <button className="button-quiet" disabled={busy || readingFiles > 0} onClick={chooseFolder}><Icon name="folder" />Escolher pasta</button>}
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
          {pending.length > 0 && <div className="pending-list">{pending.map(request => {
            const text = approvalText[request.kind]
            return <section className="approval-card approval-wide" key={request.seq} aria-label="Autorização pendente">
              <span className="approval-icon"><Icon name={text.icon} /></span>
              <div className="approval-body">
                <strong>{text.title}</strong>
                {request.command ? <><code className="command-line">{commandLine(request.command)}</code>
                  {fullCommand(request.command) !== commandLine(request.command) && <details><summary>Comando completo<Icon name="chevron" /></summary>
                    <code className="command-line">{fullCommand(request.command)}</code></details>}
                  {!request.command.isolated && <p>Roda com o alcance da sua conta, sem isolamento.</p>}</> : <p><code>{request.change?.path}</code></p>}
              </div>
              <div className="actions">
                <button type="button" className="button-quiet" disabled={busy} onClick={() => answer(request, 'deny')}>Recusar</button>
                {text.lasting && <button type="button" className="button-outline" disabled={busy} onClick={() => answer(request, 'approve_session')}>{text.lasting}</button>}
                <button type="button" className="primary" disabled={busy} onClick={() => answer(request, 'approve')}>{text.once}</button>
              </div>
            </section>
          })}</div>}
          {failure && <Notice onClose={() => setFailure('')}>{failure}</Notice>}
          {awayModel && <Notice>O {modelOption(awayModel).label} não está disponível agora. Escolha outro modelo ou espere.</Notice>}
          {!session?.saved && keepsData && !running && <section className="approval-card approval-wide" aria-label="Conversa com dados do servidor">
            <span className="approval-icon"><Icon name="shield" /></span>
            <div className="approval-body"><strong>Esta conversa tem dados do seu servidor</strong>
              <p>Um modelo de fora nunca pode ver esses dados. Use o seu modelo aqui ou comece outra sessão.</p></div>
            <div className="actions"><button type="button" className="button-outline" onClick={newSession}>Nova sessão</button>
              <button type="button" className="primary" onClick={() => chooseModel('')}>Voltar ao meu modelo</button></div>
          </section>}
          {!session?.saved && policy && needsConsent && !keepsData && !running && <section className="approval-card approval-wide" aria-label="Aviso de privacidade">
            <span className="approval-icon"><Icon name="alert" /></span>
            <div className="approval-body">
              <strong>{modelInfo?.policy === 'unknown' ? 'O uso dos dados é desconhecido' :
                policy.trains_on_data ? 'Este modelo treina com o que você envia' : 'Este modelo fica fora da sua rede'}</strong>
              <p>{policy.notice} Os anexos também saem da sua rede.</p>
              <p>Vale para esta sessão inteira, inclusive o que já foi conversado nela. Depois de enviado, não dá para desfazer.</p>
            </div>
            <div className="actions"><button type="button" className="button-outline" onClick={() => { setConsents(items => new Set(items).add(consentKey)); composer.current?.focus() }}>Entendi, usar mesmo assim</button>
              <button type="button" className="primary" onClick={() => chooseModel('')}>Voltar ao meu modelo</button></div>
          </section>}
          {saved.problem && <Notice>{saved.problem}</Notice>}
          {session?.saved ? <div className="resume">
            <p>{session.root ? <>Conversa guardada. Para continuar, confirme a pasta <strong>{projectName(session.root)}</strong>.</> : 'Conversa guardada.'}</p>
            <p>Para usar os anexos de novo, envie os arquivos novamente.</p>
            <button type="button" className="primary" disabled={busy} onClick={() => goOn(session)}>{session.root && <Icon name="folder" />}Continuar</button>
          </div> : <form className="composer agent-composer" data-full={fullEffort || undefined} onSubmit={event => { event.preventDefault()
            if (dictation.active) void dictation.finish()
            else submit()
          }} onKeyDown={event => {
            if (event.key === 'Escape' && dictation.active) { event.stopPropagation(); dictation.cancel(); composer.current?.focus() }
          }}>
            {policy && !needsConsent && <p className="away-line"><Icon name="alert" /><span>O que você enviar <strong>sai da sua rede</strong>{policy.trains_on_data && <> e <strong>treina modelos</strong> de terceiros</>}.</span></p>}
            <AttachmentList files={files} onRemove={id => updateFiles(items => items.filter(item => item.id !== id))} />
            {readingFiles > 0 && <p className="muted" role="status">Lendo anexos…</p>}
            {badImages && <p className="attachment-warning" role="status">Este modelo não aceita imagens. <button type="button" className="button-quiet"
              onClick={() => updateFiles(items => items.filter(item => !isImage(item)))}>Tirar imagens</button></p>}
            <input ref={filePicker} type="file" multiple hidden onChange={event => {
              addFiles(Array.from(event.currentTarget.files ?? []))
              event.currentTarget.value = ''
            }} />
            <textarea aria-label="Tarefa" onPaste={event => {
              const pasted = Array.from(event.clipboardData.files)
              if (pasted.length) { event.preventDefault(); addFiles(pasted) }
            }} ref={composer} value={draft} rows={1} onChange={event => setDraft(event.target.value)}
              onKeyDown={submitOnEnter} placeholder={dictation.active ? 'O que você disser aparece aqui para revisar' : session?.root ? 'O que você quer fazer?' : 'Pergunte qualquer coisa'} />
            {dictation.active ? <DictationBar dictation={dictation} /> : <div className="composer-footer">
              <button className="pill pill-folder" aria-label={session?.root ? 'Trocar de pasta' : 'Sem pasta'} title={session?.root ?? 'Abrir pasta'} type="button" disabled={busy || running || readingFiles > 0} onClick={chooseFolder}>
                <Icon name="folder" /><span>{session?.root ? projectName(session.root) : 'Sem pasta'}</span></button>
              <button className="icon-button attachment-picker" aria-label="Anexar arquivos" title="Anexar arquivos" type="button"
                disabled={busy || running} onClick={() => filePicker.current?.click()}><Icon name="clip" /></button>
              {speech && <DictateButton dictation={dictation} disabled={busy || running} />}
              {session?.root && <Popover label="Permissões" title={`Permissões: ${level.label}`} className="pill pill-access" triggerRef={accessPill}
                open={menu === 'access'} onOpenChange={open => setMenu(open ? 'access' : null)} disabled={busy || running}
                trigger={<><Icon name={level.icon} /><span>{level.label}</span><Icon name="chevron" /></>}>
                <p className="menu-title">O que o agente pode fazer nesta conversa</p>
                <OptionList options={accessLevels} value={level.value} disabled={busy}
                  onChoose={value => value === level.value ? setMenu(null) : setAccess(accessLevel(value as Access).value)}
                  action={onSettingsOpenChange && { label: 'Mudar o padrão…', icon: 'settings', onClick: () => openSettings(accessPill.current) }} />
                {session.allowed && <div className="allowed-commands">
                  <p className="menu-title">Rodam sem perguntar nesta conversa</p>
                  <ul>{session.allowed.map(command => <li key={command}><code title={command}>{command}</code></li>)}</ul>
                  <button type="button" className="button-quiet" disabled={busy} onClick={() => setAccess(level.value)}>Voltar a perguntar</button>
                </div>}
              </Popover>}
              <span className="composer-space" />
              <Select label="Modelo" icon="model" options={models.map(item => modelOption(item.id, item.data_policy, item.name))} value={currentModel} onChange={chooseModel}
                action={customModels && { label: 'Adicionar modelo…', onClick: origin => openSettings(origin, 'modelos', true) }}
                disabled={busy || running} empty={awayModel ? modelOption(awayModel).label : models.length ? 'Escolher modelo' : 'Sem modelo'} />
              {effortLevels.length > 1 && effortAt >= 0 && <Popover label="Raciocínio" title={`Raciocínio: ${effortLevels[effortAt].label}`} align="end" className="pill pill-effort" panelClass="effort-panel" value={effort}
                open={menu === 'effort'} onOpenChange={open => setMenu(open ? 'effort' : null)} disabled={busy || running}
                trigger={<><LevelBars at={effortAt} of={effortLevels.length} /><span data-full={fullEffort || undefined}>{effortLevels[effortAt].label}</span></>}>
                <LevelSlider label="Raciocínio" levels={effortLevels} value={effortLevels[effortAt].value} onChange={chooseEffort} />
              </Popover>}
              {running && taskId ? <button type="button" className="send-button" aria-label="Parar tarefa" title="Parar" disabled={busy}
                onClick={() => void act(() => port.cancel_task({ task_id: taskId }), 'Não foi possível parar a tarefa.')}><Icon name="stop" /></button> :
                <button type="submit" className="primary send-button" aria-label="Enviar tarefa" title="Enviar"
                  disabled={busy || !draft.trim() || !modelInfo || needsConsent || keepsData || badImages || readingFiles > 0}><Icon name="send" /></button>}
            </div>}
          </form>}
        </div>
      </section>
      {inChat && panel && panelPath !== undefined && <Delivery key={panel.session} port={port} session={panel.session} files={[...delivered.values()]}
        path={panelPath} mode={panel.mode} viewport={panel.viewport} onSelect={inspect} onClose={() => setDelivery(undefined)} />}
    </div>
    {showSettings && <Settings initial={section} appUpdate={appUpdate} connections={connections} customModels={customModels} models={models.filter(item => item.custom || item.data_policy)}
      selected={currentModel} startAdding={addingModel} preview={settingsPreview} onClose={() => onSettingsOpenChange?.(false)} />}
  </main>
}

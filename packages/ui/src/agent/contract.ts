import type { Language, QueryResult } from '../workspace/contract'

/** `edit` changes files without asking; deleting and running commands ask in `ask` and `edit` alike. */
export type Access = 'read_only' | 'ask' | 'edit'

export interface Session {
  session_id: string
  root: string | null
  access: Access
}

export type ChangeAction = 'create' | 'edit' | 'delete'
export interface Change {
  path: string
  action: ChangeAction
  diff: string
  added: number
  removed: number
}

export interface Command {
  program: string
  args: string[]
  cwd: string
  timeout_s: number
  isolated: boolean
}

export type Approval = {
  approval_id: string
  call_id: string
  /** The conversation already allows it, so nobody was asked. */
  granted?: true
} & (
  | { kind: 'change' | 'delete'; change: Change; command?: never }
  | { kind: 'command'; command: Command; change?: never }
)

/** A chart or table the model put in the conversation. `private`: the rows came from the person's server. */
export interface ShownResult {
  call_id: string; title: string; private: boolean; result: QueryResult
  view?: 'chart' | 'table'; reading?: string; code?: string; language?: Language; retry?: true
}

export type TaskStatus = 'completed' | 'cancelled' | 'failed' | 'limit_reached'

export interface EventPayloads {
  task_started: { prompt: string; model: string; simulated: boolean; leaves_network?: boolean; attachments?: AttachmentMetadata[] }
  attachment_notice: { message: string }
  assistant_text: { text: string; next_tool?: string }
  tool_requested: { call_id: string; tool: string; summary: string }
  result_shown: ShownResult
  tool_finished: { call_id: string; ok: boolean; error_code?: string; duration_ms: number }
  approval_requested: Approval
  command_output: { call_id: string; stream: 'stdout' | 'stderr'; chunk: string }
  command_finished: { call_id: string; exit_code: number | null; duration_ms: number; truncated: boolean; timed_out: boolean }
  change_applied: { change_id: string; path: string; action: ChangeAction }
  change_reverted: { change_id: string; path: string }
  /** `data`: something from the person's server is in the conversation, even if only a notice or an error. */
  task_finished: { status: TaskStatus; message: string; data?: boolean }
}

export type AgentEvent = {
  [Type in keyof EventPayloads]: {
    type: Type
    session_id: string
    task_id: string
    seq: number
  } & EventPayloads[Type]
}[keyof EventPayloads]

/** Present when the model runs outside the user's network. */
export interface DataPolicy {
  provider: string
  trains_on_data: boolean
  notice: string
}

/** A model and the reasoning levels it accepts, if any. */

export type ModelProvider = 'openrouter' | 'openai' | 'anthropic' | 'gemini' | 'groq' | 'mistral' | 'nvidia' | 'other'
export type ModelPolicy = 'trains' | 'retains' | 'no_retention' | 'unknown'
type ModelDestination = { provider: ModelProvider; base_url?: string }

export type SavedModelKey = ModelDestination & { ending: string | null }

export type ServiceId = 'ia' | 'dados' | 'conversas' | 'modelos'
/** `parada`: the machine answers but nothing listens on the port. `fora`: the address comes from outside the app. */
export type LinkState = 'vazia' | 'conectando' | 'ligada' | 'parada' | 'falhou' | 'fora'
export interface Connection { id: ServiceId; maquina: string; porta: number | null; estado: LinkState; /** Why it is not on, ready to be shown. */ motivo: string }
/** The app reaches each server through an SSH tunnel that it opens and keeps open. */
export interface ConnectionsPort {
  list(): Promise<Connection[]>
  /** Without a target the connection is removed. */
  save(id: ServiceId, target: { maquina: string; porta: number } | null): Promise<void>
  subscribe(listener: () => void): () => void
}

export interface CustomModels {
  enabled: boolean
  /** `removed` counts the included models the person deleted. */
  keys(): Promise<{ keys: SavedModelKey[]; removed?: number }>
  discover(input: ModelDestination & ({ key: string; key_from?: never } | { key_from: 'saved'; key?: never })): Promise<{
    models: { id: string; name: string; policy?: ModelPolicy }[]
    manual?: boolean
    discovery_token?: string
  }>
  add(input: ModelDestination & {
    key?: string
    key_from?: string
    discovery_token?: string
    default_key?: boolean
    model: string
    name?: string
    policy: ModelPolicy
  }): Promise<void>
  /** A new key replaces the old one in every model that uses it. */
  edit(id: string, input: { name: string; policy: ModelPolicy; key?: string }): Promise<void>
  /** An included model only leaves the list. `restore` brings all of them back. */
  remove(id: string): Promise<void>
  restore(): Promise<void>
}

export interface AttachmentMetadata {
  name: string
  mime: string
  size: number
}

export interface AttachmentInput {
  name: string
  data: string
}

export interface ModelInfo {
  images?: boolean
  name?: string | null
  custom?: boolean
  policy?: ModelPolicy | null
  id: string
  efforts: string[]
  default_effort: string | null
  data_policy?: DataPolicy | null
}

/** An earlier request and how it ended. */
export interface Turn {
  prompt: string
  reply: string
  /** It brought rows from the person's server, which never go to a model outside. */
  data?: boolean
}

export interface ConversationSummary {
  id: string
  titulo: string
  projeto: string
  criada_em: string
  atualizada_em: string
  revisao: number
}

/** Conversations kept on the user's server. Failures carry `code`: conflict, not_found, too_large or unavailable. */
export interface ConversationStore {
  list(before?: string): Promise<{ itens: ConversationSummary[]; proximo: string | null }>
  load(id: string): Promise<ConversationSummary & { conteudo: unknown }>
  save(id: string, draft: { titulo: string; projeto: string; revisao: number; conteudo: unknown }): Promise<number>
  delete(id: string): Promise<void>
}

export interface AgentPort {
  open_session(input: { root?: string | null; history?: Turn[]; access?: Access }): Promise<Session>
  attach_root(input: { session_id: string; root: string; access?: Access }): Promise<Session>
  /** Also forgets the commands allowed in the conversation. */
  set_access(input: { session_id: string; access: Access }): Promise<void>
  read_code?(input: { session_id: string; path: string }): Promise<string>
  open_preview?(input: { session_id: string; path: string }): Promise<{ token: string; url: string }>
  close_preview?(input: { token: string }): Promise<void>
  start_task(input: { session_id: string; prompt: string; model: string; effort?: string; /** The person's date, as `2026-12-31`. */ today?: string; data_exposure_accepted?: true; attachments?: AttachmentInput[] }): Promise<{ task_id: string }>
  /** `approve_session` allows every edit, or that exact command, until the conversation closes. Deletions refuse it. */
  resolve_approval(input: { approval_id: string; decision: 'approve' | 'approve_session' | 'deny' }): Promise<void>
  cancel_task(input: { task_id: string }): Promise<void>
  revert_change(input: { change_id: string }): Promise<void>
  close_session(input: { session_id: string }): Promise<void>
  subscribe(listener: (event: AgentEvent) => void): () => void
}

/** Speech to text on the user's own computer. */
export interface Dictation {
  status(): Promise<{ ready: boolean; megabytes: number }>
  /** Downloads what is missing. */
  prepare(onProgress: (percent: number) => void): Promise<void>
  /** Mono 16-bit samples at 16 kHz. An empty answer means that nobody spoke. */
  transcribe(samples: Uint8Array): Promise<string>
}

export type AvailableUpdate = { version: string; current: string; notes: string[] }

/** What the user would lose if the app closed right now. */
export type RestartRisk = 'task' | 'draft' | 'unsaved' | null

export type AppUpdater = {
  /** The version that is open now. */
  version(): Promise<string>
  check(): Promise<AvailableUpdate | null>
  download(onProgress: (percent: number) => void): Promise<void>
  /** Closes this version and opens the downloaded one. */
  restart(): Promise<void>
}

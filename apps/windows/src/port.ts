import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { AgentEvent, AgentPort, AppUpdater, Connection, ConnectionsPort, ConversationStore, CustomModels, DataPort, Dictation, ModelInfo, WorkspacePort } from '@ai-lab/ui/agent'

export const selectRoot = (start?: string) => invoke<string | null>('select_root', { start })
export const listModels = () => invoke<ModelInfo[]>('list_models')
export const prepareModel = (model: string) => invoke<void>('prepare_model', { model })

export const port: AgentPort = {
  open_session: input => invoke('open_session', { ...input }),
  attach_root: input => invoke('attach_root', { ...input }),
  set_access: input => invoke('set_access', { ...input }),
  read_code: input => invoke('read_code', { ...input }),
  open_preview: input => invoke('open_preview', { ...input }),
  close_preview: input => invoke('close_preview', { ...input }),
  start_task: input => invoke('start_task', { ...input }),
  resolve_approval: input => invoke('resolve_approval', { ...input }),
  cancel_task: input => invoke('cancel_task', { ...input }),
  revert_change: input => invoke('revert_change', { ...input }),
  close_session: input => invoke('close_session', { ...input }),
  subscribe(listener) {
    const stop = listen<AgentEvent>('agent-event', event => listener(event.payload))
    return () => { void stop.then(unlisten => unlisten()) }
  },
}

export const connections: ConnectionsPort = {
  list: () => invoke<Connection[]>('connections'),
  save: (id, target) => invoke('save_connection', { id, target }),
  subscribe(listener) {
    const stop = listen('connections-changed', listener)
    return () => { void stop.then(unlisten => unlisten()) }
  },
}

export const conversationsEnabled = () => invoke<boolean>('conversations_enabled')
export const store: ConversationStore = {
  list: before => invoke('list_conversations', { before }),
  load: id => invoke('load_conversation', { id }),
  save: (id, draft) => invoke('save_conversation', { id, draft }),
  delete: id => invoke('delete_conversation', { id }),
}

export const dataEnabled = () => invoke<boolean>('data_enabled')
const pipeline = <T>(action: string, rest: object = {}) => invoke<T>('pipelines', { request: { action, ...rest } })
export const data: DataPort = {
  catalog: () => invoke('data_catalog'),
  item: id => invoke('data_item', { id }),
  pipelines: () => pipeline('list'),
  runs: source => pipeline('runs', { source }),
  start: source => pipeline('start', { source }),
  code: (source, stage) => pipeline('code', { source, stage }),
  files: (source, stage) => pipeline('files', { source, stage }),
  file: (source, stage, file) => pipeline('file', { source, stage, file }),
  decide: (id, option) => invoke('decide_concept', { id, option }),
  lab: {
    list: () => pipeline('lab_list'),
    create: nome => pipeline('lab_create', { input: { nome } }),
    save: (id, input) => pipeline('lab_save', { id, input }),
    remove: id => pipeline('lab_delete', { id }),
    run: id => pipeline('lab_run', { id }),
    runs: id => pipeline('lab_runs', { id }),
  },
  ontologies: {
    list: () => pipeline('ontology_list'),
    create: nome => pipeline('ontology_create', { input: { nome } }),
    save: (id, input) => pipeline('ontology_save', { id, input }),
    remove: id => pipeline('ontology_delete', { id }),
  },
}

const ask = <T>(action: string, rest: object = {}) => invoke<T>('workspace', { request: { action, ...rest } })
export const workspace: WorkspacePort = {
  list: () => ask('list'),
  createFolder: input => ask('create_folder', { input }),
  updateFolder: (id, input) => ask('update_folder', { id, input }),
  deleteFolder: id => ask('delete_folder', { id }),
  createNotebook: input => ask('create_notebook', { input }),
  openNotebook: id => ask('open_notebook', { id }),
  saveNotebook: (id, input) => ask('save_notebook', { id, input }),
  deleteNotebook: id => ask('delete_notebook', { id }),
  createFile: input => ask('create_file', { input }),
  openFile: id => ask('open_file', { id }),
  saveFile: (id, input) => ask('save_file', { id, input }),
  deleteFile: id => ask('delete_file', { id }),
  runPython: code => ask('run_python', { code }),
  query: sql => ask('query', { sql }),
  download: (name, code, language, format) => invoke('save_result', { name, export: { code, language, format } }),
  ask: (question, model) => invoke('ask_data', { question, model }),
  stopAsking: () => invoke('stop_asking'),
}

export const customModelsEnabled = () => invoke<boolean>('custom_models_enabled')

export const modelSettings: Omit<CustomModels, 'enabled'> = {
  keys: () => invoke('list_custom_model_keys'),
  discover: input => invoke('discover_custom_models', { input: { ...input, remember: true } }),
  add: ({ key_from, ...input }) => invoke('add_custom_model', {
    input: key_from ? { ...input, key_from: key_from.replace(/^externo:/, '') } : input
  }),
  edit: (id, input) => invoke('edit_custom_model', { id: id.replace(/^externo:/, ''), input }),
  remove: id => invoke('remove_custom_model', { id: id.replace(/^externo:/, '') }),
  restore: () => invoke('restore_models')
}

export const dictation: Dictation = {
  status: () => invoke('dictation_status'),
  async prepare(onProgress) {
    const stop = await listen<number>('dictation-progress', event => onProgress(event.payload))
    try { await invoke('prepare_dictation') } finally { stop() }
  },
  transcribe: samples => invoke('transcribe', samples),
}

export const updater: AppUpdater = {
  version: () => invoke('app_version'),
  check: () => invoke('check_update'),
  async download(onProgress) {
    const stop = await listen<number>('update-progress', event => onProgress(event.payload))
    try { await invoke('download_update') } finally { stop() }
  },
  restart: () => invoke('apply_update'),
}

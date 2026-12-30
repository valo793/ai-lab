import { useState } from 'react'
import { AgentWorkspace, AppUpdate, useAppUpdate, type AppUpdater, type Dictation, type Recorder, type AgentEvent, type AgentPort, type ConversationStore, type CustomModels, type ModelInfo, type ModelProvider, type ModelSettingsPreview, type EventPayloads, type Access } from '@ai-lab/ui/agent'

import discountSource from '../../../fixtures/projeto-demo/src/desconto.js?raw'

const demoPage = 'entrega/index.html'
const demoHtml = '<!doctype html>\n<html lang="pt-BR">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Resumo do pedido</title>\n<style>body{margin:0;background:#eef4f3;color:#173b35;font:16px system-ui}main{max-width:36rem;margin:10vh auto;padding:2rem}article{border-radius:16px;background:white;padding:1.5rem}strong{font-size:2rem}</style>\n</head>\n<body><main><h1>Resumo do pedido</h1><article><p>Com o desconto aplicado</p><strong>R$ 90,00</strong></article></main></body>\n</html>'
const deliveryScenarios = {
  previa: { path: demoPage, mode: 'preview' },
  'previa-codigo': { path: demoPage, mode: 'code' },
  'previa-celular': { path: demoPage, mode: 'preview', viewport: '360' },
} as const
const attachmentFiles = [
  { id: 'text', name: 'requisitos.txt', mime: 'text/plain', size: 18, data: 'UmVzdW1vIGRvIHBlZGlkby4=' },
  { id: 'image', name: 'referencia.png', mime: 'image/png', size: 188, data: 'iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAIAAABuYg/PAAAAg0lEQVR4nO3UwQmAMAyF4beI0wme3cTRPDiCg+hBKBJTm4Q2UA28Y3++SyiWbXcbAgvMBTvW6b6GGJFyXgWMlVgvsF9irtfIeuybPn+QfrBhHq81x5JU12MwImm9l4RirCT0ihWEUtGTVJBLOU8eQhU8PVUIbZA8QwVDY15ggQX2MewEn/bZ3JIT3t0AAAAASUVORK5CYII=' },
  { id: 'rejected', name: 'manual.pdf', mime: 'text/plain', size: 4420, error: 'PDF ainda não é aceito' },
]
const noImageFiles = attachmentFiles.slice(0, 2)
const demoRoot = 'fixtures/projeto-demo'
const file = 'src/desconto.js'
const discountLines = discountSource.trimEnd().split(/\r?\n/)
const conditionIndex = discountLines.findIndex(line => line.includes('subtotal > MINIMO'))
const condition = discountLines[conditionIndex]
const diff = [
  `@@ -${conditionIndex},3 +${conditionIndex},3 @@`,
  ' ' + discountLines[conditionIndex - 1],
  '-' + condition,
  '+' + condition.replace('subtotal > MINIMO', 'subtotal >= MINIMO'),
  ' ' + discountLines[conditionIndex + 1],
].join('\n')
const models = [{ id: 'Modelo de demonstração', efforts: ['none', 'low', 'medium', 'high', 'xhigh'], default_effort: 'medium' }, { id: 'exemplo/Outro-Modelo-7B-Q4_K_M.gguf', efforts: ['none', 'high'], default_effort: 'high' },
  { id: 'externo:nvidia/nemotron-3.5-super-vl:free', name: 'Nemotron 3.5 Super VL', policy: 'trains' as const, images: true, efforts: [], default_effort: null, data_policy: { provider: 'NVIDIA', trains_on_data: true,
    notice: 'Os dados saem da sua rede. O OpenRouter recebe e repassa o pedido. A NVIDIA guarda e usa para treinar modelos. Não envie senhas, dados pessoais nem código confidencial.' } }]
const visionModels = models.map((model, index) => index === 0 ? { ...model, images: true } : model)
const prompt = 'Corrija o desconto no limite mínimo e rode os testes.'

function hasScenario(scenario: string | null) {
  return ['autorizacao', 'comando', 'final', 'erro'].includes(scenario ?? '')
}

function createMockPort(scenario: string | null): AgentPort {
  const listeners = new Set<(event: AgentEvent) => void>()
  type DemoSession = { id: string; root: string | null; seq: number; task: string; access: Access; allowed: boolean; pending?: string; change?: string; timer?: ReturnType<typeof setTimeout> }
  const sessions = new Map<string, DemoSession>()
  const showDelivery = scenario !== null && Object.hasOwn(deliveryScenarios, scenario)
  let seed = hasScenario(scenario) || showDelivery
  const previews = new Map<string, { id: string; url: string }>()
  function revoke(token: string) {
    const preview = previews.get(token)
    if (preview) URL.revokeObjectURL(preview.url)
    previews.delete(token)
  }
  function emit<Type extends keyof EventPayloads>(session: DemoSession, type: Type, data: EventPayloads[Type]) {
    const event = { session_id: session.id, task_id: session.task, seq: ++session.seq, type, ...data } as AgentEvent
    listeners.forEach(listener => listener(event))
  }

  function finish(session: DemoSession, status: EventPayloads['task_finished']['status'], message = '') {
    session.pending = undefined
    if (session.timer) clearTimeout(session.timer)
    emit(session, 'task_finished', { status, message })
  }

  function requestCommand(session: DemoSession, call_id: string) {
    if (session.access === 'read_only') return false
    session.pending = call_id
    emit(session, 'tool_requested', { call_id, tool: 'run_command', summary: 'Rodar os testes' })
    emit(session, 'approval_requested', {
      approval_id: session.task + ':' + call_id, call_id, kind: 'command',
      command: { program: 'node', args: ['--test'], cwd: demoRoot, timeout_s: 60, isolated: false },
      ...session.allowed && { granted: true },
    })
    if (session.allowed) resolve(session, call_id, 'approve')
    return true
  }

  function proposeChange(session: DemoSession) {
    emit(session, 'assistant_text', { text: 'O teste falhou no subtotal de **R$ 100,00**. Vou conferir a condição do desconto.' })
    for (const [index, name] of ['test/carrinho.test.js', 'src/carrinho.js', file].entries()) {
      const call_id = 'read-' + index
      emit(session, 'tool_requested', { call_id, tool: 'read_file', summary: name })
      emit(session, 'tool_finished', { call_id, ok: true, duration_ms: 3 })
    }
    emit(session, 'assistant_text', { text: 'A comparação exclui o próprio limite. A mudança faz o desconto valer a partir de **R$ 100,00**.' })
    if (session.access === 'read_only') {
      finish(session, 'completed')
      return
    }
    session.pending = 'change'
    emit(session, 'tool_requested', { call_id: 'change', tool: 'edit_file', summary: file })
    emit(session, 'approval_requested', {
      approval_id: session.task + ':change', call_id: 'change', kind: 'change',
      change: {
        path: file, action: 'edit', added: 1, removed: 1,
        diff,
      },
      ...session.access === 'edit' && { granted: true },
    })
    if (session.access === 'edit') resolve(session, 'change', 'approve')
  }

  function resolve(session: DemoSession, call_id: string, decision: 'approve' | 'deny', instant = false) {
    session.pending = undefined
    if (decision === 'deny') {
      emit(session, 'tool_finished', { call_id, ok: false, error_code: 'denied', duration_ms: 0 })
      finish(session, 'completed')
      return
    }
    if (call_id === 'change') {
      session.change = session.task + ':discount'
      emit(session, 'change_applied', { change_id: session.change, path: file, action: 'edit' })
      emit(session, 'tool_finished', { call_id, ok: true, duration_ms: 8 })
      if (!requestCommand(session, 'after')) finish(session, 'completed')
      return
    }
    const first = call_id === 'before'
    emit(session, 'command_output', { call_id, stream: 'stdout', chunk: '▶ carrinho\n' })
    const complete = () => {
      emit(session, 'command_output', { call_id, stream: 'stdout', chunk: first ?
        '✖ com desconto exatamente no mínimo\n  esperado: 9000; recebido: 10000\nℹ falhou 1\n' :
        '✔ com desconto exatamente no mínimo\nℹ falhou 0\n' })
      emit(session, 'command_finished', { call_id, exit_code: first ? 1 : 0, duration_ms: first ? 110 : 125, truncated: false, timed_out: false })
      emit(session, 'tool_finished', { call_id, ok: !first, duration_ms: first ? 110 : 125 })
      if (first) proposeChange(session)
      else finish(session, 'completed')
    }
    if (instant) complete()
    else session.timer = setTimeout(complete, 650)
  }

  return {
    async read_code({ path }) {
      return path === demoPage ? demoHtml : discountSource
    },
    async open_preview({ path, session_id }) {
      if (path !== demoPage || !sessions.has(session_id)) throw new Error('Prévia indisponível')
      const token = crypto.randomUUID()
      const url = URL.createObjectURL(new Blob([demoHtml], { type: 'text/html' }))
      previews.set(token, { id: session_id, url })
      return { token, url }
    },
    async close_preview({ token }) { revoke(token) },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async open_session({ root = null, access = 'ask' }) {
      const id = crypto.randomUUID()
      sessions.set(id, { id, root, seq: 0, task: '', access, allowed: false })
      return { session_id: id, root, access }
    },
    async attach_root({ session_id, root, access = 'ask' }) {
      Object.assign(sessions.get(session_id)!, { root, access, allowed: false })
      return { session_id, root, access }
    },
    async set_access({ session_id, access }) {
      Object.assign(sessions.get(session_id)!, { access, allowed: false })
    },
    async start_task({ session_id, prompt: taskPrompt, model, data_exposure_accepted, attachments }) {
      const session = sessions.get(session_id)!
      session.task = crypto.randomUUID()
      emit(session, 'task_started', { prompt: taskPrompt, model, simulated: true, leaves_network: data_exposure_accepted === true,
        attachments: attachments?.map(({ name, data }) => ({ name, size: atob(data).length, mime: name.endsWith('.png') ? 'image/png' : name.endsWith('.jpg') || name.endsWith('.jpeg') ? 'image/jpeg' : name.endsWith('.webp') ? 'image/webp' : 'text/plain' })) })

      const direct = seed
      seed = false
      if (!session.root) {
        emit(session, 'assistant_text', { text: 'Olá! Como posso ajudar?' })
        finish(session, 'completed')
      } else if (direct && showDelivery) {
        emit(session, 'approval_requested', { approval_id: 'demo-html', call_id: 'html', kind: 'change',
          change: { path: demoPage, action: 'create', added: demoHtml.split('\n').length, removed: 0,
            diff: '@@ -0,0 +1,9 @@\n' + demoHtml.split('\n').map(line => '+' + line).join('\n') } })
        emit(session, 'change_applied', { change_id: 'demo-html', path: demoPage, action: 'create' })
        emit(session, 'tool_finished', { call_id: 'html', ok: true, duration_ms: 1 })
        finish(session, 'completed')
      } else if (direct && scenario === 'erro') finish(session, 'failed', 'O modelo simulado ficou indisponível.')
      else {
        if (!requestCommand(session, 'before')) proposeChange(session)
        if (direct && session.pending === 'before') {
          resolve(session, 'before', 'approve', true)
          if (scenario === 'comando' || scenario === 'final') resolve(session, 'change', 'approve', true)
          if (scenario === 'final') resolve(session, 'after', 'approve', true)
        }
      }
      return { task_id: session.task }
    },
    async resolve_approval({ approval_id, decision }) {
      const session = [...sessions.values()].find(item => approval_id === item.task + ':' + item.pending)
      if (!session?.pending) throw new Error('Pedido encerrado')
      if (decision === 'approve_session') Object.assign(session, session.pending === 'change' ? { access: 'edit' } : { allowed: true })
      resolve(session, session.pending, decision === 'deny' ? 'deny' : 'approve')
    },
    async cancel_task({ task_id }) {
      const session = [...sessions.values()].find(item => item.task === task_id)
      if (session) finish(session, 'cancelled')
    },
    async revert_change({ change_id }) {
      const session = [...sessions.values()].find(item => item.change === change_id)
      if (!session) throw new Error('Mudança indisponível')
      session.change = undefined
      emit(session, 'change_reverted', { change_id, path: file })
    },
    async close_session({ session_id }) {
      for (const [token, preview] of previews) if (preview.id === session_id) revoke(token)
      clearTimeout(sessions.get(session_id)?.timer)
      sessions.delete(session_id)
    },
  }
}

/** Stands in for the server; `guardadas` starts with two conversations and `semservidor` never answers. */
function createMockStore(scenario: string | null): ConversationStore {
  type Item = Awaited<ReturnType<ConversationStore['load']>>
  const items = new Map<string, Item>()
  const event = (type: string, data: object, seq: number) => ({ type, session_id: 'x', task_id: '1', seq, ...data })
  if (scenario === 'guardadas') [
    ['Escreva testes para o frete grátis', 'Escrevi três testes para o frete grátis e todos passaram.', '2026-01-12T14:00:00.000Z'],
    ['Explique como o carrinho calcula o total', 'O total soma os itens, aplica o **desconto** e só depois inclui o frete.', '2026-01-10T09:30:00.000Z'],
  ].forEach(([titulo, text, date], index) => {
    const id = `00000000-0000-4000-8000-00000000000${index}`
    items.set(id, { id, titulo, projeto: 'projeto-demo', criada_em: date, atualizada_em: date, revisao: 1, conteudo: { versao: 1, raiz: demoRoot, eventos: [
      event('task_started', { prompt: titulo, model: 'Modelo de demonstração', simulated: true }, 1),
      event('assistant_text', { text }, 2), event('task_finished', { status: 'completed', message: '' }, 3)] } })
  })
  const online = () => { if (scenario === 'semservidor') throw Object.assign(new Error('fora do ar'), { code: 'unavailable' }) }
  return {
    async list() {
      online()
      return { itens: [...items.values()].sort((a, b) => b.atualizada_em.localeCompare(a.atualizada_em)), proximo: null }
    },
    async load(id) { online(); return items.get(id)! },
    async save(id, draft) {
      online()
      const now = new Date().toISOString()
      items.set(id, { ...draft, id, revisao: draft.revisao + 1, criada_em: items.get(id)?.criada_em ?? now, atualizada_em: now })
      return draft.revisao + 1
    },
    async delete(id) { online(); items.delete(id) },
  }
}

const demoPolicy = {
  provider: 'OpenAI', trains_on_data: true,
  notice: 'Os dados saem da rede. O nível dos dados foi informado no cadastro.'
}

const demoProviders: Record<ModelProvider, string> = {
  openai: 'OpenAI', openrouter: 'OpenRouter', anthropic: 'Anthropic', gemini: 'Google Gemini',
  groq: 'Groq', mistral: 'Mistral', nvidia: 'NVIDIA', other: 'Outro'
}
const demoCatalog = {
  models: [
    { id: 'modelo-rapido', name: 'Modelo rápido' },
    ...Array.from({ length: 59 }, (_, i) => ({ id: `modelo-${i + 2}-instruct`, name: `Modelo ${i + 2} Instruct` }))
  ],
  discovery_token: 'demo'
}
const configurations: Record<string, ModelSettingsPreview | null> = {
  'configuracoes-permissoes': null,
  'configuracoes-atualizacao': null,
  'configuracoes-atualizacao-nova': null,
  configuracoes: null,
  'configuracoes-vazia': null,
  'configuracoes-adicionar': { step: 'key' },
  'configuracoes-modelos': { step: 'model', provider: 'openai', catalog: demoCatalog },
  'configuracoes-dados': { step: 'data', provider: 'openai', catalog: demoCatalog, model: 'modelo-rapido' },
  'configuracoes-erro': { step: 'key', provider: 'openai', error: true },
  'configuracoes-buscando': { step: 'key', provider: 'openai', searching: true },
  'configuracoes-chave-guardada': { step: 'key', provider: 'openai' },
  'configuracoes-outra-chave': { step: 'key', provider: 'openai', otherKey: true },
  'configuracoes-chave-recusada': { step: 'key', provider: 'openai', savedKeyRefused: true },
  'configuracoes-semservico': null
}

function useDemoModels(scenario: string | null) {
  const [custom, setCustom] = useState<ModelInfo[]>(() => ['configuracoes-vazia', 'configuracoes-semservico'].includes(scenario ?? '') ? [] : [
    models[2],
    { id: 'externo:custom/openai', name: 'Modelo de exemplo', custom: true,
      policy: 'retains', efforts: [], default_effort: null, data_policy: { ...demoPolicy, trains_on_data: false } },
    { id: 'externo:custom/gemini', name: 'Gemini de exemplo', custom: true, policy: 'no_retention',
      efforts: [], default_effort: null, data_policy: { ...demoPolicy, provider: 'Google Gemini', trains_on_data: false } }
  ])
  const [saved, setSaved] = useState<Awaited<ReturnType<CustomModels['keys']>>['keys']>(() =>
    ['configuracoes-chave-guardada', 'configuracoes-outra-chave', 'configuracoes-chave-recusada'].includes(scenario ?? '')
      ? [{ provider: 'openai', ending: 'a1b2' }] : []
  )
  const [removed, setRemoved] = useState<ModelInfo[]>([])
  const settings: CustomModels = {
    enabled: scenario !== 'configuracoes-semservico',
    async keys() { return { keys: saved, removed: removed.length } },
    async discover({ provider, key, key_from }) {
      if (key === 'sk-recusada' || (key_from === 'saved' && scenario === 'configuracoes-chave-recusada')) {
        throw { code: 'invalid_key', message: 'O provedor recusou a chave.' }
      }
      if (key === 'sk-sem-lista') throw { code: 'upstream', message: 'Não foi possível buscar modelos.' }
      if (provider === 'other') return { models: [], manual: true, discovery_token: 'demo' }
      if (provider === 'openrouter') return {
        models: [
          { id: 'z-ai/glm-5.3:free', name: 'GLM 5.3', policy: 'no_retention' },
          { id: 'demo/modelo:free', name: 'Modelo grátis' }
        ], discovery_token: 'demo'
      }
      if (provider === 'nvidia') return {
        models: [
          { id: 'nvidia/nemotron-3-ultra-550b-a55b', name: 'nvidia/nemotron-3-ultra-550b-a55b' },
          { id: 'nvidia/nemotron-3.5-super-vl-120b-a12b', name: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }
        ], discovery_token: 'demo'
      }
      return demoCatalog
    },
    async add({ model, name, policy, provider, base_url, key, key_from, discovery_token, default_key }) {
      const matching = (item: (typeof saved)[number]) => item.provider === provider && item.base_url === base_url
      if (key === 'sk-recusada') throw { code: 'invalid_key', message: 'O provedor recusou a chave.' }
      const validSource = key_from === 'saved' && saved.some(matching)
      if (!key && discovery_token !== demoCatalog.discovery_token && !validSource) {
        throw { code: 'invalid_key_source', message: 'Escolha uma chave do mesmo provedor e endereço.' }
      }
      if (default_key || !saved.some(matching)) {
        setSaved(items => [...items.filter(item => !matching(item)), { provider, base_url, ending: null }])
      }
      setCustom(items => [...items, {
        id: 'externo:custom/' + crypto.randomUUID(), name: name ?? model, custom: true,
        policy, efforts: [], default_effort: null, data_policy: {
        ...demoPolicy, provider: demoProviders[provider], trains_on_data: policy === 'unknown' || policy === 'trains'
        }
      }])
    },
    async edit(id, { name, policy, key }) {
      if (key === 'sk-recusada') throw { code: 'invalid_arguments', message: 'Confira a chave.' }
      setCustom(items => items.map(item => item.id !== id ? item : { ...item, name, policy,
        data_policy: { ...demoPolicy, ...item.data_policy, trains_on_data: policy === 'unknown' || policy === 'trains' } }))
    },
    async restore() {
      setCustom(items => [...removed, ...items])
      setRemoved([])
    },
    async remove(id) {
      setRemoved(items => [...items, ...custom.filter(item => item.id === id && !item.custom)])
      setCustom(items => items.filter(item => item.id !== id))
    }
  }
  return { custom, settings }
}

const updateScenarios: Record<string, 'found' | 'slow' | 'failed'> = {
  atualizacao: 'found', 'atualizacao-baixando': 'slow', 'atualizacao-falhou': 'failed', 'atualizacao-rascunho': 'found',
  'configuracoes-atualizacao-nova': 'found'
}

function useDemoUpdate(scenario: string | null) {
  const kind = scenario ? updateScenarios[scenario] : undefined
  const [updater] = useState<AppUpdater>(() => ({
    version: async () => '0.1.11',
    async check() {
      if (!kind) return null
      return { version: '0.1.12', current: '0.1.11', notes: ['Conversa sem precisar escolher uma pasta', 'Chave guardada usada direto ao adicionar um modelo'] }
    },
    async download(onProgress) {
      onProgress(kind === 'slow' ? 42 : 100)
      if (kind === 'slow') await new Promise(() => {})
      if (kind === 'failed') throw { message: 'O download parou. Confira a internet e tente de novo.' }
    },
    restart: () => new Promise(() => {})
  }))
  return useAppUpdate(updater, scenario === 'atualizacao-rascunho' ? 'draft' : null)
}

const spokenText = 'Cria uma página com o resumo do pedido e deixa o total em destaque.'

/** The browser preview never touches the real microphone. */
function demoDictation(scenario: string | null): { dictation?: Dictation; recorder?: Recorder } {
  if (!scenario?.startsWith('ditado')) return {}
  let ready = !/oferta|baixando|falhou/.test(scenario)
  return {
    dictation: {
      status: async () => ({ ready, megabytes: 199 }),
      async prepare(onProgress) {
        onProgress(scenario === 'ditado-baixando' ? 42 : 100)
        if (scenario === 'ditado-baixando') await new Promise(() => {})
        if (scenario === 'ditado-falhou') throw { message: 'O download parou. Confira a internet e tente de novo.' }
        ready = true
      },
      transcribe: () => scenario === 'ditado-transcrevendo' ? new Promise(() => {}) : Promise.resolve(scenario === 'ditado-mudo' ? '' : spokenText),
    },
    async recorder() {
      if (scenario === 'ditado-sem-microfone') throw { name: 'NotFoundError' }
      let at = 0
      return {
        level: () => { at += 1; return Math.abs(Math.sin(at / 3) * Math.sin(at / 11)) * .9 },
        lost: new Promise(() => {}), stop: async () => new Uint8Array(), cancel() {},
      }
    },
  }
}

export function AgentPreview({ scenario }: { scenario: string | null }) {
  const [port] = useState(() => createMockPort(scenario))
  const [store] = useState(() => createMockStore(scenario))
  const { custom, settings } = useDemoModels(scenario)
  const [speech] = useState(() => demoDictation(scenario))
  const configuration = scenario !== null && Object.hasOwn(configurations, scenario)
  const [settingsOpen, setSettingsOpen] = useState(configuration)
  const [settingsPreview, setSettingsPreview] = useState(() => scenario ? configurations[scenario] ?? undefined : undefined)
  const appUpdate = useDemoUpdate(scenario)
  const delivery = deliveryScenarios[scenario as keyof typeof deliveryScenarios]
  const stagedFiles = scenario === 'anexos' ? attachmentFiles : scenario === 'anexos-sem-imagem' ? noImageFiles : undefined
  const deepLink = hasScenario(scenario) || Boolean(delivery)
  const [catalog] = useState(() => scenario === 'anexos' ? visionModels : models)
  return <><AgentWorkspace appUpdate={appUpdate} port={port} store={store} selectRoot={async () => demoRoot} simulated {...speech} models={configuration ? [...models.slice(0, 2), ...custom] : catalog}
    customModels={configuration ? settings : undefined} settingsOpen={settingsOpen} settingsPreview={settingsPreview} settingsSection={scenario === 'configuracoes-permissoes' ? 'permissoes' : scenario?.startsWith('configuracoes-atualizacao') ? 'atualizacao' : 'modelos'}
    onSettingsOpenChange={open => { if (!open) setSettingsPreview(undefined); setSettingsOpen(open) }}
    initialRoot={deepLink || stagedFiles ? demoRoot : undefined}
    initialPrompt={deepLink ? delivery ? 'Crie uma página com o resumo do pedido.' : prompt : undefined}
    initialDelivery={delivery} initialAttachments={stagedFiles} />
    <AppUpdate state={appUpdate} /></>
}

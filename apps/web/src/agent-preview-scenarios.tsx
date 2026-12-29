import { useState } from 'react'
import { AgentWorkspace, type AgentEvent, type AgentPort, type ConversationStore, type EventPayloads, type Permissions } from '@ai-lab/ui/agent'

import discountSource from '../../../fixtures/projeto-demo/src/desconto.js?raw'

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
  { id: 'externo:exemplo/nemotron-3-ultra-550b-a55b:free', efforts: ['none', 'medium', 'high'], default_effort: 'high', data_policy: { provider: 'NVIDIA', trains_on_data: true,
    notice: 'Os dados saem da sua rede. A NVIDIA e o OpenRouter recebem tudo o que for enviado: pedidos, trechos de arquivos e saídas de comandos. A NVIDIA guarda e usa para treinar modelos. Não envie senhas, dados pessoais nem código confidencial.' } }]
const prompt = 'Corrija o desconto no limite mínimo e rode os testes.'
const permissions: Permissions = { edit: true, execute: true, trusted_project: true }

function hasScenario(scenario: string | null) {
  return ['autorizacao', 'comando', 'final', 'erro'].includes(scenario ?? '')
}

function createMockPort(scenario: string | null): AgentPort {
  const listeners = new Set<(event: AgentEvent) => void>()
  type DemoSession = { id: string; seq: number; task: string; permissions: Permissions; pending?: string; change?: string; timer?: ReturnType<typeof setTimeout> }
  const sessions = new Map<string, DemoSession>()
  let seed = hasScenario(scenario)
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
    if (!session.permissions.execute || !session.permissions.trusted_project) return false
    session.pending = call_id
    emit(session, 'tool_requested', { call_id, tool: 'run_command', summary: 'Rodar os testes' })
    emit(session, 'approval_requested', {
      approval_id: session.task + ':' + call_id, call_id, kind: 'command',
      command: { program: 'node', args: ['--test'], cwd: demoRoot, timeout_s: 60, isolated: false },
    })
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
    if (!session.permissions.edit) {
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
    })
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
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async open_session({ root }) {
      const id = crypto.randomUUID()
      const readOnly = { edit: false, execute: false, trusted_project: false }
      sessions.set(id, { id, seq: 0, task: '', permissions: readOnly })
      return { session_id: id, root, permissions: readOnly }
    },
    async set_permissions({ session_id, ...next }) {
      sessions.get(session_id)!.permissions = next
    },
    async start_task({ session_id, prompt: taskPrompt, model, data_exposure_accepted }) {
      const session = sessions.get(session_id)!
      session.task = crypto.randomUUID()
      emit(session, 'task_started', { prompt: taskPrompt, model, simulated: true, leaves_network: data_exposure_accepted === true })
      const direct = seed
      seed = false
      if (direct && scenario === 'erro') finish(session, 'failed', 'O modelo simulado ficou indisponível.')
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
      resolve(session, session.pending, decision)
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

export function AgentPreview({ scenario }: { scenario: string | null }) {
  const [port] = useState(() => createMockPort(scenario))
  const [store] = useState(() => createMockStore(scenario))
  const deepLink = hasScenario(scenario)
  return <AgentWorkspace port={port} store={store} selectRoot={async () => demoRoot} simulated models={models}
    initialRoot={deepLink ? demoRoot : undefined} initialPermissions={deepLink ? permissions : undefined}
    initialPrompt={deepLink ? prompt : undefined} />
}

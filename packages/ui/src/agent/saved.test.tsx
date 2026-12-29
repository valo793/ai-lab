import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentWorkspace } from './AgentWorkspace'
import type { AgentEvent, AgentPort, ConversationStore } from './contract'
import { isRestored, turns, unpack } from './saved'

beforeEach(() => vi.stubGlobal('matchMedia', () => ({ matches: false })))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const uuid = '0a0a0a0a-0000-4000-8000-000000000001'
const base = { session_id: 'velha', task_id: '7' }
const earlier: AgentEvent[] = [
  { ...base, seq: 1, type: 'task_started', prompt: 'Arrume o desconto', model: 'm', simulated: false },
  { ...base, seq: 2, type: 'change_applied', change_id: '3', path: 'src/a.js', action: 'edit' },
  { ...base, seq: 3, type: 'assistant_text', text: 'Arrumei o limite.' },
  { ...base, seq: 4, type: 'task_finished', status: 'completed', message: 'fim' },
]
const content = { versao: 1, raiz: 'C:/loja', eventos: earlier }
const summary = { id: uuid, titulo: 'Arrume o desconto', projeto: 'loja', criada_em: '2026-01-01T00:00:00.000Z', atualizada_em: '2026-01-01T00:00:00.000Z', revisao: 4 }

function fakeStore(over: Partial<ConversationStore> = {}): ConversationStore {
  return {
    list: vi.fn(async () => ({ itens: [summary], proximo: null })), load: vi.fn(async () => ({ ...summary, conteudo: content })),
    save: vi.fn(async (_: string, draft: { revisao: number }) => draft.revisao + 1), delete: vi.fn(async () => {}), ...over,
  }
}

function open(store: ConversationStore, open_session?: AgentPort['open_session']) {
  let listener: (event: AgentEvent) => void
  let task = 6
  const permissions = { edit: false, execute: false, trusted_project: false }
  const port: AgentPort = {
    subscribe(callback) { listener = callback; return () => {} },
    open_session: vi.fn(open_session ?? (async ({ root }) => ({ root, session_id: 'nova', permissions }))),
    start_task: vi.fn(async ({ prompt }) => {
      const identity = { session_id: 'nova', task_id: String(++task) }
      const seq = (task - 6) * 10
      listener({ ...identity, seq, type: 'task_started', prompt, model: 'm', simulated: false })
      listener({ ...identity, seq: seq + 1, type: 'assistant_text', text: 'Feito.' })
      listener({ ...identity, seq: seq + 2, type: 'task_finished', status: 'completed', message: 'fim' })
      return { task_id: identity.task_id }
    }),
    set_permissions: vi.fn(), resolve_approval: vi.fn(), cancel_task: vi.fn(), revert_change: vi.fn(), close_session: vi.fn(),
  }
  const selectRoot = vi.fn(async () => 'C:/loja')
  render(<AgentWorkspace port={port} store={store} models={[{ id: 'Modelo', efforts: [], default_effort: null }]} selectRoot={selectRoot} />)
  return { port, selectRoot }
}
const send = async (text: string) => {
  await userEvent.type(screen.getByRole('textbox', { name: 'Tarefa' }), text)
  await userEvent.click(screen.getByRole('button', { name: 'Enviar tarefa' }))
}

it('restaura com identificadores próprios e encerra o que ficou pela metade', () => {
  const { root, events } = unpack({ ...content, eventos: [...earlier, { ...base, task_id: '8', seq: 5, type: 'task_started', prompt: 'E agora?', model: 'm', simulated: false }] }, 'nova')
  expect(root).toBe('C:/loja')
  expect(events.map(event => event.seq)).toEqual([-6, -5, -4, -3, -2, -1])
  expect(events.every(event => event.session_id === 'nova' && isRestored(event.task_id))).toBe(true)
  expect(events.at(-1)).toMatchObject({ type: 'task_finished', status: 'cancelled', task_id: events[4].task_id })
  expect(turns(events)).toEqual([
    { prompt: 'Arrume o desconto', reply: 'Arrumei o limite.\n(Arquivos alterados: src/a.js)' },
    { prompt: 'E agora?', reply: '(O app foi fechado antes do fim.)' },
  ])
  expect(() => unpack({ versao: 2 }, 'x')).toThrow()
})

it('guarda a conversa nova e atualiza a mesma na mensagem seguinte', async () => {
  const store = fakeStore({ list: vi.fn(async () => ({ itens: [], proximo: null })) })
  open(store)
  await userEvent.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await send('Primeira')
  await waitFor(() => expect(store.save).toHaveBeenCalledTimes(1))
  await send('Segunda')
  await waitFor(() => expect(store.save).toHaveBeenCalledTimes(2))
  const [first, second] = vi.mocked(store.save).mock.calls
  expect(first[1]).toMatchObject({ titulo: 'Primeira', projeto: 'loja', revisao: 0 })
  expect(second[0]).toBe(first[0])
  expect(second[1].revisao).toBe(1)
  expect((second[1].conteudo as typeof content).eventos).toHaveLength(6)
})

it('abre uma conversa guardada só para leitura e continua nela depois de confirmar a pasta', async () => {
  const store = fakeStore()
  let picked = false
  const { port, selectRoot } = open(store, async ({ root }) => {
    if (!picked) { picked = true; throw new Error('fora do seletor') }
    return { root, session_id: 'nova', permissions: { edit: false, execute: false, trusted_project: false } }
  })
  await userEvent.click(await screen.findByRole('button', { name: 'Arrume o desconto' }))
  expect(await screen.findByText('Arrumei o limite.')).toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: 'Tarefa' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull()
  expect(store.save).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Continuar' }))
  await screen.findByRole('textbox', { name: 'Tarefa' })
  expect(selectRoot).toHaveBeenCalledWith('C:/loja')
  expect(port.open_session).toHaveBeenLastCalledWith({ root: 'C:/loja',
    history: [{ prompt: 'Arrume o desconto', reply: 'Arrumei o limite.\n(Arquivos alterados: src/a.js)' }] })
  await send('Mais uma')
  await waitFor(() => expect(store.save).toHaveBeenCalledTimes(1))
  const [id, draft] = vi.mocked(store.save).mock.calls[0]
  expect(id).toBe(uuid)
  expect(draft.revisao).toBe(4)
  expect((draft.conteudo as typeof content).eventos).toHaveLength(7)
  expect(screen.getByText('Arrumei o limite.')).toBeInTheDocument()
})

it('se a conversa mudou em outro lugar, guarda uma cópia em vez de perder', async () => {
  const save = vi.fn().mockRejectedValueOnce({ code: 'conflict' }).mockResolvedValue(1)
  const store = fakeStore({ save })
  open(store)
  await userEvent.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await send('Oi')
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  expect(save.mock.calls[1][0]).not.toBe(save.mock.calls[0][0])
  expect(save.mock.calls[1][1].revisao).toBe(0)
})

it('avisa quando o servidor está fora do ar e deixa o app usável', async () => {
  const down = () => Promise.reject({ code: 'unavailable' })
  open(fakeStore({ list: vi.fn(down), save: vi.fn(down) }))
  expect(await screen.findByText(/Servidor de conversas fora do ar/)).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await send('Oi')
  expect(await screen.findByText('Feito.')).toBeInTheDocument()
})

it('só apaga depois de confirmar', async () => {
  const store = fakeStore()
  open(store)
  const list = within(screen.getByRole('complementary', { name: 'Sessões' }))
  await userEvent.click(await list.findByRole('button', { name: 'Apagar Arrume o desconto' }))
  expect(store.delete).not.toHaveBeenCalled()
  await userEvent.click(list.getByRole('button', { name: 'Apagar?' }))
  expect(store.delete).toHaveBeenCalledWith(uuid)
})

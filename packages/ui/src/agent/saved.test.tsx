import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentWorkspace } from './AgentWorkspace'
import type { AgentEvent, AgentPort, ConversationStore, ModelInfo } from './contract'
import { isRestored, turns, unpack, useSaved, type Open } from './saved'

beforeEach(() => vi.stubGlobal('matchMedia', () => ({ matches: false })))
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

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

function open(store: ConversationStore, open_session?: AgentPort['open_session'], models = [{ id: 'Modelo', efforts: [], default_effort: null }] as ModelInfo[]) {
  let listener: (event: AgentEvent) => void
  let task = 6
  const permissions = { edit: false, execute: false, trusted_project: false }
  const port: AgentPort = {
    subscribe(callback) { listener = callback; return () => {} },
    open_session: vi.fn(open_session ?? (async ({ root = null }) => ({ root, session_id: 'nova', permissions }))),
    attach_root: vi.fn(async ({ session_id, root }) => ({ session_id, root, permissions })),
    start_task: vi.fn(async ({ prompt, session_id }) => {
      const identity = { session_id, task_id: String(++task) }
      const seq = (task - 6) * 10
      listener({ ...identity, seq, type: 'task_started', prompt, model: 'm', simulated: false })
      listener({ ...identity, seq: seq + 1, type: 'assistant_text', text: 'Feito.' })
      listener({ ...identity, seq: seq + 2, type: 'task_finished', status: 'completed', message: 'fim' })
      return { task_id: identity.task_id }
    }),
    set_permissions: vi.fn(), resolve_approval: vi.fn(), cancel_task: vi.fn(), revert_change: vi.fn(), close_session: vi.fn(),
  }
  const selectRoot = vi.fn(async () => 'C:/loja')
  render(<AgentWorkspace port={port} store={store} models={models} selectRoot={selectRoot} />)
  return { port, selectRoot, emit: (event: AgentEvent) => listener(event) }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

it('confirma a última resposta depois de fechar pela lateral durante o PUT', async () => {
  const first = deferred<number>()
  const save = vi.fn<ConversationStore['save']>().mockReturnValueOnce(first.promise).mockResolvedValue(2)
  const { emit } = open(fakeStore({ save }))
  await userEvent.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await send('Primeira')
  expect(save).toHaveBeenCalledTimes(1)
  act(() => emit({ session_id: 'nova', task_id: '7', seq: 13, type: 'assistant_text', text: 'Última resposta' }))
  await userEvent.click(screen.getByRole('button', { name: 'Fechar Primeira' }))
  expect(screen.queryByRole('button', { name: 'Fechar Primeira' })).not.toBeInTheDocument()
  await act(async () => { first.resolve(1) })
  expect(save).toHaveBeenCalledTimes(2)
  expect(save.mock.calls[1][0]).toBe(save.mock.calls[0][0])
  expect(save.mock.calls[1][1]).toMatchObject({ revisao: 1, conteudo: { eventos: expect.arrayContaining([
    expect.objectContaining({ type: 'assistant_text', text: 'Última resposta' }),
  ]) } })
})

const snapshot = (count: number): Open => ({
  session_id: base.session_id, title: 'Projeto', project: 'loja', root: content.raiz, events: earlier.slice(0, count),
})

it('só repete uma falha transitória quando o temporizador vence', async () => {
  vi.useFakeTimers()
  const save = vi.fn<ConversationStore['save']>().mockRejectedValueOnce({ code: 'unavailable' }).mockResolvedValue(1)
  const store = fakeStore({ save })
  const { rerender } = renderHook(({ count }) => useSaved(store, [snapshot(count)]), { initialProps: { count: 1 } })
  await act(async () => {})
  rerender({ count: 4 })
  await act(async () => { await vi.advanceTimersByTimeAsync(14_999) })
  expect(save).toHaveBeenCalledTimes(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(save).toHaveBeenCalledTimes(3)
})

it('repete o corpo exato de um PUT com resposta perdida antes de enviar eventos novos', async () => {
  vi.useFakeTimers()
  const lost = deferred<number>()
  const save = vi.fn<ConversationStore['save']>().mockReturnValueOnce(lost.promise).mockResolvedValueOnce(1).mockResolvedValueOnce(2)
  const store = fakeStore({ save })
  const { rerender } = renderHook(({ count }) => useSaved(store, [snapshot(count)]), { initialProps: { count: 1 } })
  rerender({ count: 4 })
  await act(async () => { lost.reject({ code: 'unavailable' }); await vi.advanceTimersByTimeAsync(15_000) })
  expect(save).toHaveBeenCalledTimes(3)
  const [original, retry, update] = save.mock.calls
  expect(retry).toEqual(original)
  expect(update[0]).toBe(original[0])
  expect(update[1]).toMatchObject({ revisao: 1, conteudo: { eventos: earlier } })
})

it('preserva o rascunho da sessão selecionada enquanto outra fecha', async () => {
  const close = deferred<void>()
  let opened = 0
  const { port } = open(fakeStore(), async ({ root = null }) => ({
    session_id: String(++opened), root, permissions: { edit: false, execute: false, trusted_project: false },
  }))
  vi.mocked(port.close_session).mockReturnValue(close.promise)
  await userEvent.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await send('Sessão B')
  await userEvent.click(screen.getByRole('button', { name: /^Nova sessão$/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await send('Sessão A')
  await userEvent.click(screen.getByRole('button', { name: 'Fechar Sessão A' }))
  await userEvent.click(screen.getByRole('button', { name: 'Sessão B' }))
  const composer = screen.getByRole('textbox', { name: 'Tarefa' })
  await userEvent.type(composer, 'Rascunho de B')
  await act(async () => { close.resolve() })
  expect(composer).toHaveValue('Rascunho de B')
})

it('libera o registro da fila de uma sessão fechada após confirmar sua gravação', async () => {
  const pending = deferred<number>()
  const store = fakeStore({ save: vi.fn().mockReturnValue(pending.promise) })
  const initialProps: { open: Open[] } = { open: [snapshot(4)] }
  const { result, rerender } = renderHook(({ open }) => useSaved(store, open), { initialProps })
  rerender({ open: [] })
  expect(result.current.entry(base.session_id)).toBeDefined()
  await act(async () => { pending.resolve(1) })
  expect(result.current.entry(base.session_id)).toBeUndefined()
})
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
  const { port, selectRoot } = open(store, async ({ root = null }) => {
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


it('envia com Enter sem escolher pasta e volta ao campo com foco em Nova sessão', async () => {
  const { port, selectRoot } = open(fakeStore())
  const field = screen.getByPlaceholderText('Pergunte qualquer coisa')
  expect(field).toHaveFocus()
  expect(port.open_session).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Permissões' })).not.toBeInTheDocument()

  await userEvent.type(field, 'Como funciona a memória?{Enter}')

  expect(port.open_session).toHaveBeenCalledExactlyOnceWith({})
  expect(port.start_task).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Como funciona a memória?' }))
  expect(selectRoot).not.toHaveBeenCalled()
  expect(await screen.findByText('Feito.')).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: /^Nova sessão$/ }))
  expect(screen.getByPlaceholderText('Pergunte qualquer coisa')).toHaveFocus()
  expect(screen.getByPlaceholderText('Pergunte qualquer coisa')).toHaveValue('')
  expect(port.open_session).toHaveBeenCalledTimes(1)
})

it('preserva texto e anexo se a primeira abertura falha', async () => {
  const { port } = open(fakeStore(), async () => { throw new Error('falhou') })
  const user = userEvent.setup()
  await user.upload(document.querySelector<HTMLInputElement>('input[type=file]')!, new File(['texto'], 'notas.txt', { type: 'text/plain' }))
  await screen.findByText('notas.txt')
  await user.type(screen.getByRole('textbox', { name: 'Tarefa' }), 'Revisar{Enter}')
  await waitFor(() => expect(port.open_session).toHaveBeenCalledTimes(1))
  expect(port.start_task).not.toHaveBeenCalled()
  expect(screen.getByRole('textbox', { name: 'Tarefa' })).toHaveValue('Revisar')
  expect(screen.getByText('notas.txt')).toBeInTheDocument()
})

it('adiciona pasta à mesma conversa e pede outro aceite para o modelo externo', async () => {
  const store = fakeStore({ list: vi.fn(async () => ({ itens: [], proximo: null })) })
  const { port } = open(store, undefined, [
    { id: 'Modelo', efforts: [], default_effort: null },
    { id: 'externo:exemplo', name: 'Modelo externo', efforts: [], default_effort: null,
      data_policy: { provider: 'Exemplo', trains_on_data: true, notice: 'Os dados saem da sua rede.' } },
  ])
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Modelo' }))
  await user.click(screen.getByRole('menuitemradio', { name: /Modelo externo/ }))
  await user.click(screen.getByRole('button', { name: 'Entendi, usar mesmo assim' }))
  await send('Primeira pergunta')
  await waitFor(() => expect(store.save).toHaveBeenCalledTimes(1))
  expect(vi.mocked(store.save).mock.calls[0][1].conteudo).toMatchObject({ raiz: '' })

  await user.click(screen.getByRole('button', { name: 'Sem pasta' }))
  expect(port.attach_root).toHaveBeenCalledExactlyOnceWith({ session_id: 'nova', root: 'C:/loja' })
  expect(port.open_session).toHaveBeenCalledTimes(1)
  expect(screen.getAllByRole('button', { name: 'Primeira pergunta' })).toHaveLength(1)
  expect(screen.getByText('Feito.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Permissões' })).toHaveTextContent('Só leitura')

  await user.type(screen.getByRole('textbox', { name: 'Tarefa' }), 'Segunda pergunta{Enter}')
  expect(port.start_task).toHaveBeenCalledTimes(1)
  await user.click(screen.getByRole('button', { name: 'Entendi, usar mesmo assim' }))
  await user.click(screen.getByRole('button', { name: 'Enviar tarefa' }))
  await waitFor(() => expect(port.start_task).toHaveBeenCalledTimes(2))
  expect(port.start_task).toHaveBeenLastCalledWith(expect.objectContaining({ session_id: 'nova', data_exposure_accepted: true }))
  await waitFor(() => expect(vi.mocked(store.save).mock.lastCall?.[1].conteudo).toMatchObject({ raiz: 'C:/loja' }))
  expect(new Set(vi.mocked(store.save).mock.calls.map(([id]) => id)).size).toBe(1)
})

it('continua uma conversa guardada sem pasta e grava no mesmo registro', async () => {
  const item = { ...summary, projeto: 'Conversa' }
  const store = fakeStore({
    list: vi.fn(async () => ({ itens: [item], proximo: null })),
    load: vi.fn(async () => ({ ...item, conteudo: { ...content, raiz: '' } })),
  })
  const { port, selectRoot } = open(store)
  await userEvent.click(await screen.findByRole('button', { name: item.titulo }))
  expect(screen.queryByText(/confirme a pasta/)).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Continuar' }))
  await screen.findByPlaceholderText('Pergunte qualquer coisa')
  expect(port.open_session).toHaveBeenCalledExactlyOnceWith({ history: expect.any(Array) })
  expect(selectRoot).not.toHaveBeenCalled()
  await send('Uma nova pergunta')
  await waitFor(() => expect(store.save).toHaveBeenCalledWith(item.id, expect.objectContaining({
    projeto: 'Conversa', conteudo: expect.objectContaining({ raiz: '' }),
  })))
})

import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentWorkspace } from './AgentWorkspace'
import type { AgentPort, Dictation } from './contract'
import { joinSpoken, type Recording } from './record'

afterEach(cleanup)

function setup(over: Partial<Dictation> = {}, failure?: unknown) {
  let unplug = () => {}
  const recording = { level: () => 0, lost: new Promise<void>(resolve => { unplug = resolve }), stop: vi.fn(async () => new Uint8Array([1, 0])), cancel: vi.fn() } satisfies Recording
  const recorder = vi.fn(async () => { if (failure) throw failure; return recording })
  const dictation = { status: vi.fn(async () => ({ ready: true, megabytes: 199 })), prepare: vi.fn(async () => {}), transcribe: vi.fn(async () => 'abre o arquivo'), ...over }
  const start = vi.fn(async () => ({ task_id: 't' }))
  const risk = vi.fn()
  const port = { subscribe: () => () => {}, start_task: start, open_session: async () => ({ session_id: 's', root: null, permissions: { edit: false, execute: false, trusted_project: false } }) } as unknown as AgentPort
  render(<AgentWorkspace port={port} models={[{ id: 'm', efforts: [], default_effort: null }]} selectRoot={async () => null} dictation={dictation} recorder={recorder} onRestartRisk={risk} />)
  return { dictation, recorder, recording, start, risk, unplug: () => unplug(), field: screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Tarefa' }) }
}
const press = async (name: string) => userEvent.click(await screen.findByRole('button', { name }))

it('põe a fala no lugar do cursor e não envia sozinho', async () => {
  const { field, start, recording, dictation } = setup()
  await userEvent.type(field, 'Oi, por favor')
  field.setSelectionRange(3, 3)
  await press('Ditar')
  await press('Concluir ditado')
  await waitFor(() => expect(field).toHaveValue('Oi, abre o arquivo por favor'))
  expect(recording.stop).toHaveBeenCalledOnce()
  expect(dictation.transcribe).toHaveBeenCalledWith(new Uint8Array([1, 0]))
  expect(start).not.toHaveBeenCalled()
  await waitFor(() => expect(field).toHaveFocus())
  expect(field.selectionStart).toBe(18)
})

it('só baixa depois do clique e depois já deixa falar', async () => {
  const prepare = vi.fn(async (onProgress: (percent: number) => void) => onProgress(50))
  const { recorder } = setup({ status: vi.fn(async () => ({ ready: false, megabytes: 199 })), prepare })
  await press('Ditar')
  expect(screen.getByText('Precisa baixar 199 MB, só desta vez.')).toBeInTheDocument()
  expect(prepare).not.toHaveBeenCalled()
  expect(recorder).not.toHaveBeenCalled()
  await press('Baixar')
  await press('Começar a falar')
  expect(await screen.findByText('Ouvindo')).toBeInTheDocument()
})

it('mostra a falha do download e deixa tentar de novo', async () => {
  setup({ status: async () => ({ ready: false, megabytes: 199 }), prepare: async () => { throw { message: 'O download parou.' } } })
  await press('Ditar')
  await press('Baixar')
  expect(await screen.findByRole('alert')).toHaveTextContent('O download parou.')
  expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeInTheDocument()
})

it('Esc descarta a gravação e ignora uma transcrição atrasada', async () => {
  let answer: (text: string) => void = () => {}
  const { field, recording, dictation } = setup({ transcribe: vi.fn(() => new Promise<string>(resolve => { answer = resolve })) })
  await press('Ditar')
  await screen.findByText('Ouvindo')
  await userEvent.keyboard('{Escape}')
  expect(recording.cancel).toHaveBeenCalledOnce()
  expect(dictation.transcribe).not.toHaveBeenCalled()
  await press('Ditar')
  await press('Concluir ditado')
  await press('Descartar ditado')
  await act(async () => answer('tarde demais'))
  expect(field).toHaveValue('')
})

it('Enter no campo conclui o ditado em vez de enviar', async () => {
  const { field, start } = setup()
  await userEvent.type(field, 'Então')
  await press('Ditar')
  await screen.findByText('Ouvindo')
  await userEvent.type(field, '{Enter}')
  await waitFor(() => expect(field).toHaveValue('Então abre o arquivo'))
  expect(start).not.toHaveBeenCalled()
})

it('conclui com o que foi dito se o microfone for desconectado', async () => {
  const { field, unplug } = setup()
  await press('Ditar')
  await screen.findByText('Ouvindo')
  await act(async () => unplug())
  await waitFor(() => expect(field).toHaveValue('abre o arquivo'))
})

it('avisa quando ninguém falou ou não há microfone', async () => {
  setup({ transcribe: async () => '' })
  await press('Ditar')
  await press('Concluir ditado')
  expect(await screen.findByText(/Não ouvi nada/)).toBeInTheDocument()
  cleanup()
  setup({}, { name: 'NotFoundError' })
  await press('Ditar')
  expect(await screen.findByText(/Nenhum microfone encontrado/)).toBeInTheDocument()
})

it('não deixa o app reabrir sozinho no meio da fala', async () => {
  const { risk } = setup()
  expect(risk).toHaveBeenLastCalledWith(null)
  await press('Ditar')
  await screen.findByText('Ouvindo')
  expect(risk).toHaveBeenLastCalledWith('draft')
})

it.each([
  ['', 'oi', undefined, undefined, 'oi'], ['a\n', 'oi', undefined, undefined, 'a\noi'],
  ['a, b', 'oi', 1, 1, 'a oi, b'], ['troca isto aqui', 'aquilo', 6, 10, 'troca aquilo aqui'],
])('junta %j com a fala', (text, spoken, from, to, value) => {
  expect(joinSpoken(text, spoken, from, to).value).toBe(value)
})

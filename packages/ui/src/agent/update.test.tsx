import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { AppUpdate } from './AppUpdate'
import { Settings } from './Settings'
import { useAppUpdate } from './useAppUpdate'
import type { AppUpdater, RestartRisk } from './contract'

afterEach(cleanup)
const found = { version: '0.1.12', current: '0.1.11', notes: ['Conversa sem pasta'] }

function Host({ updater, risk, settings }: { updater: AppUpdater; risk: RestartRisk; settings?: boolean }) {
  const state = useAppUpdate(updater, risk)
  return settings ? <Settings initial="atualizacao" appUpdate={state} models={[]} selected="" onClose={() => {}} /> : <AppUpdate state={state} />
}
function setup(over: Partial<AppUpdater> = {}, risk: RestartRisk = null, settings = false) {
  const updater = { version: async () => '0.1.11', check: vi.fn(async () => found), download: vi.fn(async () => {}), restart: vi.fn(() => new Promise<void>(() => {})), ...over }
  const view = render(<Host updater={updater} risk={risk} settings={settings} />)
  return { updater, change: (next: RestartRisk) => view.rerender(<Host updater={updater} risk={next} settings={settings} />) }
}
const openPanel = async () => userEvent.click(await screen.findByRole('button', { name: 'Versão nova do AI Lab' }))
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))

it.each([['não há versão nova', async () => null], ['a busca falha', async () => { throw new Error('sem internet') }]])(
  'não mostra nada quando %s', async (_, check) => {
    const { updater } = setup({ check: vi.fn(check) })
    await act(async () => {})
    expect(updater.check).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button')).toBeNull()
  })

it('mostra o que mudou e só baixa depois do clique', async () => {
  const { updater } = setup()
  await openPanel()
  expect(screen.getByText('Conversa sem pasta')).toBeInTheDocument()
  expect(updater.download).not.toHaveBeenCalled()
  await press('Depois')
  expect(screen.queryByRole('dialog')).toBeNull()
  await openPanel()
  await press('Atualizar')
  expect(updater.restart).toHaveBeenCalledOnce()
})

it('espera a tarefa terminar antes de reabrir', async () => {
  const { updater, change } = setup({}, 'task')
  await openPanel()
  await press('Atualizar')
  expect(updater.download).toHaveBeenCalledOnce()
  expect(updater.restart).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Reabrir agora' })).toBeDisabled()
  change(null)
  await press('Reabrir agora')
  expect(updater.restart).toHaveBeenCalledOnce()
})

it('não reabre sozinho se um texto foi escrito durante o download', async () => {
  let finish = () => {}
  const wait = new Promise<void>(resolve => { finish = resolve })
  const { updater, change } = setup({ download: vi.fn(() => wait) })
  await openPanel()
  await press('Atualizar')
  change('draft')
  await act(async () => finish())
  expect(updater.restart).not.toHaveBeenCalled()
  expect(screen.getByText(/ainda não enviou serão perdidos/)).toBeInTheDocument()
})

it('explica a falha e deixa tentar de novo', async () => {
  const { updater } = setup({ download: vi.fn().mockRejectedValueOnce({ message: 'O download parou.' }).mockResolvedValue(undefined) })
  await openPanel()
  await press('Atualizar')
  expect(screen.getByRole('alert')).toHaveTextContent('O download parou.')
  await press('Tentar de novo')
  expect(updater.restart).toHaveBeenCalledOnce()
})

it('procura na hora pelas configurações e mostra a versão nova ali mesmo', async () => {
  const check = vi.fn<AppUpdater['check']>().mockResolvedValueOnce(null).mockResolvedValueOnce(null)
    .mockRejectedValueOnce({ message: 'Não foi possível procurar uma versão nova' }).mockResolvedValue(found)
  const { updater } = setup({ check }, null, true)
  expect(await screen.findByText('0.1.11')).toBeInTheDocument()
  await press('Procurar atualização')
  expect(screen.getByText('Você já está na versão mais nova.')).toBeInTheDocument()
  await press('Procurar atualização')
  expect(screen.getByRole('alert')).toHaveTextContent('Confira a internet')
  await press('Procurar atualização')
  expect(screen.getByText('Conversa sem pasta')).toBeInTheDocument()
  expect(updater.download).not.toHaveBeenCalled()
  await press('Atualizar')
  expect(updater.restart).toHaveBeenCalledOnce()
})

it('procura de novo sozinho a cada 30 minutos', async () => {
  vi.useFakeTimers()
  try {
    const { updater } = setup({ check: vi.fn(async () => null) })
    await act(async () => { await vi.advanceTimersByTimeAsync(29 * 60_000) })
    expect(updater.check).toHaveBeenCalledOnce()
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(updater.check).toHaveBeenCalledTimes(2)
  } finally { vi.useRealTimers() }
})

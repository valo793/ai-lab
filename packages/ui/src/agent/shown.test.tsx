// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentWorkspace } from './AgentWorkspace'
import type { AgentEvent, AgentPort, ShownResult } from './contract'
import { turns } from './saved'

beforeEach(() => vi.stubGlobal('matchMedia', () => ({ matches: false })))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const outside = { id: 'externo:nvidia/modelo:free', name: 'Modelo de fora', efforts: [], default_effort: null, data_policy: { provider: 'NVIDIA', trains_on_data: true, notice: 'Sai da rede.' } }
const byMonth: ShownResult = {
  call_id: 'c1', title: 'Gastos por mês', private: true, view: 'chart', reading: 'Soma os gastos de cada mês.', code: 'SELECT mes, total FROM t', language: 'sql',
  result: { colunas: [{ nome: 'mes', tipo: 'BIGINT' }, { nome: 'total_reais', tipo: 'DOUBLE', formato: 'reais' }], linhas: [[1, 100], [2, 300], [3, 200]], cortado: false, usa: [] },
}
const task = { session_id: 's', task_id: 't' }
const events = (shown: ShownResult): AgentEvent[] => [
  { ...task, seq: 1, type: 'task_started', prompt: 'Gastos por mês?', model: 'Modelo', simulated: false },
  { ...task, seq: 2, type: 'tool_requested', call_id: 'c1', tool: 'query_data', summary: 'query_data' },
  { ...task, seq: 3, type: 'result_shown', ...shown },
  { ...task, seq: 4, type: 'tool_finished', call_id: 'c1', ok: true, duration_ms: 1 },
  { ...task, seq: 5, type: 'assistant_text', text: 'Fevereiro foi o mês mais caro.' },
  { ...task, seq: 6, type: 'task_finished', status: 'completed', message: '' },
]
async function ask(shown: ShownResult) {
  let listener: (event: AgentEvent) => void
  const port = {
    subscribe(callback) { listener = callback; return () => {} },
    open_session: async () => ({ session_id: 's', root: null, access: 'ask' }),
    start_task: vi.fn(async () => { events(shown).forEach(listener); return { task_id: 't' } }),
  } as Partial<AgentPort> as AgentPort
  render(<AgentWorkspace port={port} models={[{ id: 'Modelo', efforts: [], default_effort: null }, outside]} selectRoot={async () => null} />)
  await userEvent.type(screen.getByRole('textbox', { name: 'Tarefa' }), 'Gastos por mês?{Enter}')
  return { port, card: await screen.findByRole('figure', { name: shown.title }) }
}
async function chooseOutside() {
  await userEvent.click(screen.getByRole('button', { name: /^Modelo/ }))
  await userEvent.click(screen.getByRole('menuitemradio', { name: /Modelo de fora/ }))
}

it('mostra o gráfico dentro da conversa e troca para tabela', async () => {
  const { card } = await ask(byMonth)
  expect(within(card).getByRole('img', { name: /3 valores. O maior é fev/ })).toBeVisible()
  await userEvent.click(within(card).getByRole('button', { name: 'Tabela' }))
  expect(within(card).getAllByRole('row')).toHaveLength(4)
  expect(screen.getByText('Fevereiro foi o mês mais caro.')).toBeVisible()
  expect(screen.queryByText('Consultou seus dados')).toBeNull()
})

it('resultado que não dá gráfico vira tabela, mesmo se o modelo pediu gráfico', async () => {
  const { card } = await ask({ ...byMonth, result: { ...byMonth.result, colunas: [{ nome: 'nome', tipo: 'VARCHAR' }], linhas: [['a'], ['b']] } })
  expect(within(card).getByRole('table')).toBeVisible()
})

it('conversa com dados do servidor não segue num modelo de fora', async () => {
  const { port } = await ask(byMonth)
  await chooseOutside()
  expect(screen.getByRole('region', { name: 'Conversa com dados do servidor' })).toBeVisible()
  expect(screen.queryByRole('button', { name: /usar mesmo assim/ })).toBeNull()
  await userEvent.type(screen.getByRole('textbox', { name: 'Tarefa' }), 'E agora?{Enter}')
  expect(port.start_task).toHaveBeenCalledTimes(1)
})

it('números da própria conversa podem seguir num modelo de fora, com a confirmação de sempre', async () => {
  await ask({ ...byMonth, private: false, code: undefined })
  await chooseOutside()
  expect(screen.queryByRole('region', { name: 'Conversa com dados do servidor' })).toBeNull()
  expect(screen.getByRole('button', { name: /usar mesmo assim/ })).toBeVisible()
})

it('a conversa reaberta avisa ao executor que tem dados do servidor', () => {
  expect(turns(events(byMonth))[0]).toMatchObject({ data: true })
  const failed = events(byMonth).filter(event => event.type !== 'result_shown').map(event => event.type === 'task_finished' ? { ...event, data: true } : event)
  expect(turns(failed)[0]).toMatchObject({ data: true })
  expect(turns(events({ ...byMonth, private: false }))[0]).not.toHaveProperty('data')
})

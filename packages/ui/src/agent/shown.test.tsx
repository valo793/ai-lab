// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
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
const started = { ...task, seq: 1, type: 'task_started', prompt: 'Gastos por mês?', model: 'Modelo', simulated: false } as const
const answer = { ...task, seq: 5, type: 'assistant_text', text: 'Fevereiro foi o mês mais caro.' } as const
const query = (shown: ShownResult, seq: number): AgentEvent[] => [
  { ...task, seq, type: 'tool_requested', call_id: shown.call_id, tool: 'query_data', summary: 'query_data' },
  { ...task, seq: seq + 1, type: 'result_shown', ...shown },
  { ...task, seq: seq + 2, type: 'tool_finished', call_id: shown.call_id, ok: true, duration_ms: 1 },
]
const events = (shown: ShownResult): AgentEvent[] => [
  started, ...query(shown, 2), answer,
  { ...task, seq: 6, type: 'task_finished', status: 'completed', message: '' },
]
async function askWith(initial: AgentEvent[]) {
  let listener: (event: AgentEvent) => void
  const port = {
    subscribe(callback) { listener = callback; return () => {} },
    open_session: async () => ({ session_id: 's', root: null, access: 'ask' }),
    start_task: vi.fn(async () => { initial.forEach(listener); return { task_id: 't' } }),
  } as Partial<AgentPort> as AgentPort
  render(<AgentWorkspace port={port} models={[{ id: 'Modelo', efforts: [], default_effort: null }, outside]} selectRoot={async () => null} />)
  await userEvent.type(screen.getByRole('textbox', { name: 'Tarefa' }), 'Gastos por mês?{Enter}')
  return { port, send: (...updates: AgentEvent[]) => act(() => updates.forEach(listener)) }
}

async function ask(shown: ShownResult) {
  const { port } = await askWith(events(shown))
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

it('segura o cartão durante a consulta e recolhe os resultados trocados', async () => {
  const second = { ...byMonth, call_id: 'c2', title: 'Segunda consulta', code: 'SELECT mes FROM t', retry: true } as const
  const third = { ...byMonth, call_id: 'c3', title: 'Resultado final', retry: true } as const
  const { send } = await askWith([
    started, ...query(byMonth, 2), { ...answer, text: 'Vou conferir.' }, ...query(second, 6),
  ])
  send({ ...answer, seq: 9, text: 'Vou tentar de novo.', next_tool: 'query_data' })
  expect(screen.queryByRole('figure')).toBeNull()
  expect(screen.queryByText('Vou tentar de novo.')).toBeNull()
  send(query(third, 10)[0])
  expect(screen.getAllByText('Consultando seus dados')).toHaveLength(1)

  send(...query(third, 10).slice(1))
  expect(screen.queryByRole('figure')).toBeNull()
  expect(screen.getAllByText('Consultou seus dados')).toHaveLength(1)
  expect(screen.queryByText(/consultas anteriores/)).toBeNull()

  send({ ...answer, seq: 13 })
  expect(screen.getAllByRole('figure')).toHaveLength(1)
  expect(screen.getByRole('figure', { name: third.title })).toBeVisible()
  expect(screen.getByText(answer.text)).toBeVisible()
  expect(screen.queryByText(/Vou conferir|Vou tentar/)).toBeNull()
  expect(screen.queryByText('Consultou seus dados')).toBeNull()

  const summary = screen.getByText('2 consultas anteriores')
  const details = summary.closest('details')!
  expect(details).not.toHaveAttribute('open')
  expect(details.nextElementSibling).toBe(screen.getByRole('figure', { name: third.title }))
  await userEvent.click(summary)
  for (const item of [byMonth, second]) {
    expect(within(details).getByText(item.title)).toBeVisible()
    expect(within(details).getByText(item.code!)).toBeVisible()
  }
  expect(within(details).queryByRole('figure')).toBeNull()
})

it('mantém as duas consultas sem repetição marcada ao interromper a tarefa', async () => {
  const second = { ...byMonth, call_id: 'c2', title: 'Gastos por dia' }
  const { send } = await askWith([started, ...query(byMonth, 2), ...query(second, 5)])
  send({ ...task, seq: 8, type: 'task_finished', status: 'cancelled', message: '' })
  expect(screen.getByRole('figure', { name: byMonth.title })).toBeVisible()
  expect(screen.getByRole('figure', { name: second.title })).toBeVisible()
  expect(screen.queryByText(/consulta.*anterior/)).toBeNull()
})

it('esconde uma consulta que falhou antes do resultado e mantém o texto antes de editar', async () => {
  const { send } = await askWith([
    started,
    { ...task, seq: 2, type: 'tool_requested', call_id: 'failed', tool: 'query_data', summary: 'query_data' },
    { ...task, seq: 3, type: 'tool_finished', call_id: 'failed', ok: false, error_code: 'query_failed', duration_ms: 1 },
  ])
  expect(screen.getByText('Consultou seus dados')).toBeVisible()
  send(...query(byMonth, 4), { ...answer, seq: 7, text: 'Vou atualizar o arquivo.' },
    { ...task, seq: 8, type: 'tool_requested', call_id: 'edit', tool: 'edit_file', summary: 'gastos.txt' },
    { ...task, seq: 9, type: 'task_finished', status: 'failed', message: '' })
  expect(screen.queryByText('Consultou seus dados')).toBeNull()
  expect(screen.getByRole('figure', { name: byMonth.title })).toBeVisible()
  expect(screen.getByText('Vou atualizar o arquivo.')).toBeVisible()
  expect(screen.queryByText(/consulta.*anterior/)).toBeNull()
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

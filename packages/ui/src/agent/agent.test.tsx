import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentWorkspace } from './AgentWorkspace'
import type { AgentEvent, AgentPort } from './contract'
import { commandVerified, reduceAgentEvent } from './reducer'
import { Startup } from './Startup'
import { useStartup } from './useStartup'

beforeEach(() => vi.stubGlobal('matchMedia', () => ({ matches: false })))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const identity = { session_id: 'session', task_id: 'task' }
const initial = { session_id: 'session', seq: -1, events: [] }
const change: AgentEvent = { ...identity, seq: 2, type: 'change_applied',
  change_id: 'change', path: 'README.md', action: 'edit' }
const command: AgentEvent = { ...identity, seq: 4, type: 'command_finished',
  call_id: 'call', exit_code: 0, duration_ms: 20, truncated: false, timed_out: false }

it('registra eventos novos e descarta repetições, eventos atrasados e de outras sessões', () => {
  const state = reduceAgentEvent(initial, change)
  expect(state.events).toEqual([change])
  expect(reduceAgentEvent(state, change)).toBe(state)
  expect(reduceAgentEvent(state, { ...command, seq: 1 })).toBe(state)
  expect(reduceAgentEvent(state, { ...command, session_id: 'other' })).toBe(state)
  expect(reduceAgentEvent(state, command).events).toEqual([change, command])
})

it('só considera verificação com código 0 depois da última mudança', () => {
  const finished: AgentEvent = { ...identity, seq: 5, type: 'task_finished', status: 'completed', message: '' }
  const approval: AgentEvent = { ...identity, seq: 3, type: 'approval_requested',
    approval_id: 'approval', call_id: 'call', kind: 'command',
    command: { program: 'node', args: ['--test'], cwd: '.', timeout_s: 60, isolated: false } }
  expect(commandVerified([change, command, finished])).toBe(false)
  expect(commandVerified([change, approval, { ...command, exit_code: null }, finished])).toBe(false)
  expect(commandVerified([change, { ...approval, command: { ...approval.command!, args: ['--version'] } }, command])).toBe(false)
  expect(commandVerified([change, approval, { ...command, exit_code: 1 }, finished])).toBe(false)
  expect(commandVerified([change, approval, command, finished])).toBe(true)
  const withArgs = (args: string[]) => commandVerified([change, { ...approval, command: { ...approval.command!, program: 'C:\\node.exe', args } }, command])
  expect(withArgs(['test/carrinho.test.js'])).toBe(true)
  expect(withArgs(['src/carrinho.js'])).toBe(false)
  const npm = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js'
  expect(withArgs([npm, 'test'])).toBe(true)
  expect(withArgs([npm, 'install'])).toBe(false)
  expect(commandVerified([change, approval, command, { ...change, seq: 5 }])).toBe(false)
})

function workspace(...events: AgentEvent[]) {
  let listener: (event: AgentEvent) => void
  const port: AgentPort = {
    subscribe(callback) { listener = callback; return () => {} },
    open_session: async ({ root }) => ({ root, session_id: 'session',
      permissions: { edit: false, execute: false, trusted_project: false } }),
    start_task: vi.fn(async () => { events.forEach(listener); return { task_id: 'task' } }),
    set_permissions: vi.fn().mockResolvedValue(undefined),
    resolve_approval: vi.fn().mockResolvedValue(undefined),
    cancel_task: vi.fn(),
    revert_change: vi.fn(),
    close_session: vi.fn(),
  }
  render(<AgentWorkspace port={port} simulated models={[{ id: 'Modelo', efforts: ['low', 'xhigh'], default_effort: 'xhigh' }]} selectRoot={async () => 'C:/exemplo'} />)
  return port
}

it.each([
  ['Permitir', 'approve', 'Permitido'],
  ['Recusar', 'deny', 'Recusado'],
] as const)('envia a decisão ao %s uma proposta', async (label, decision, result) => {
  const port = workspace({ ...identity, seq: 1, type: 'approval_requested', call_id: 'call',
    approval_id: 'approval', kind: 'change',
    change: { path: 'README.md', action: 'edit', diff: '+linha', added: 1, removed: 0 } })
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await user.type(screen.getByLabelText('Tarefa'), 'Revisar documentação')
  await user.click(screen.getByRole('button', { name: 'Enviar tarefa' }))
  expect(screen.getByText('+linha')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: label }))
  expect(port.resolve_approval).toHaveBeenCalledExactlyOnceWith({ approval_id: 'approval', decision })
  expect(await screen.findByText(result)).toBeInTheDocument()
})

it('mostra encerramento sem afirmar verificação quando não houve comando', async () => {
  workspace(change, { ...identity, seq: 3, type: 'task_finished', status: 'completed', message: 'Fim' })
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await user.type(screen.getByLabelText('Tarefa'), 'Revisar documentação')
  await user.click(screen.getByRole('button', { name: 'Enviar tarefa' }))
  expect(screen.getByText('Tarefa encerrada')).toBeInTheDocument()
  expect(screen.getByText('Alterado, mas não testado')).toBeInTheDocument()
})

it('abre a gaveta móvel e exige confiança antes de liberar comandos', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const port = workspace()
  const user = userEvent.setup()
  expect(screen.queryByRole('complementary', { name: 'Sessões' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Mostrar sessões' }))
  expect(screen.getByRole('complementary', { name: 'Sessões' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Nova sessão' }))
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await user.click(screen.getByRole('button', { name: 'Permissões' }))
  await user.click(screen.getByRole('menuitemradio', { name: 'Pode editar e rodar comandos' }))
  expect(port.set_permissions).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Confirmar confiança' }))
  expect(port.set_permissions).toHaveBeenCalledExactlyOnceWith({
    session_id: 'session', edit: true, execute: true, trusted_project: true,
  })
})

it('envia o nível de raciocínio escolhido e lembra dele por modelo', async () => {
  const port = workspace()
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await user.click(screen.getByRole('button', { name: 'Raciocínio' }))
  const slider = screen.getByRole('slider', { name: 'Raciocínio' })
  expect(slider).toHaveAttribute('aria-valuetext', 'Máximo')
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  expect(slider).toHaveAttribute('aria-valuetext', 'Máximo')
  fireEvent.keyDown(slider, { key: 'ArrowLeft' })
  expect(slider).toHaveAttribute('aria-valuetext', 'Baixo')
  await user.type(screen.getByLabelText('Tarefa'), 'Revisar')
  await user.click(screen.getByRole('button', { name: 'Enviar tarefa' }))
  expect(port.start_task).toHaveBeenCalledExactlyOnceWith({ session_id: 'session', prompt: 'Revisar', model: 'Modelo', effort: 'low' })
  expect(JSON.parse(localStorage.getItem('ai-lab.raciocinio')!)).toEqual({ Modelo: 'low' })
})

it('arrastar o raciocínio só vale ao soltar, no nível mais próximo', async () => {
  localStorage.clear()
  workspace()
  await userEvent.setup().click(screen.getByRole('button', { name: 'Raciocínio' }))
  const slider = screen.getByRole('slider', { name: 'Raciocínio' })
  fireEvent.pointerDown(slider)
  fireEvent.change(slider, { target: { value: '0.3' } })
  expect(slider).toHaveAttribute('aria-valuetext', 'Baixo')
  expect(localStorage.getItem('ai-lab.raciocinio')).toBeNull()
  fireEvent.pointerUp(slider)
  expect(JSON.parse(localStorage.getItem('ai-lab.raciocinio')!)).toEqual({ Modelo: 'low' })
  expect(slider).toHaveValue('0')
})

it('menus fecham com Esc devolvendo o foco e com clique fora', async () => {
  workspace()
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  const button = screen.getByRole('button', { name: 'Permissões' })
  await user.click(button)
  expect(screen.getByRole('menuitemradio', { name: 'Só leitura' })).toHaveFocus()
  await user.keyboard('{ArrowDown}')
  expect(screen.getByRole('menuitemradio', { name: 'Pode editar' })).toHaveFocus()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  expect(button).toHaveFocus()
  await user.click(button)
  await user.click(screen.getByLabelText('Tarefa'))
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
})

it('ao abrir, espera o servidor, prepara o modelo uma vez e deixa tentar de novo se falhar', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const list = vi.fn().mockRejectedValueOnce(new Error('fora')).mockResolvedValue([{ id: 'Modelo', efforts: [], default_effort: null }])
  const prepare = vi.fn().mockRejectedValueOnce({ code: 'io', message: 'Modelo retornou HTTP 503' }).mockResolvedValue(undefined)
  function Opening() {
    const { models, entered, ...startup } = useStartup(list, prepare)
    return entered ? <p>dentro com {models.length}</p> : <Startup {...startup} />
  }
  render(<Opening />)
  expect(screen.getByText('Conectando')).toBeInTheDocument()
  await vi.advanceTimersByTimeAsync(1100)
  expect(await screen.findByText('Modelo retornou HTTP 503')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  expect(await screen.findByText('Tudo pronto')).toBeInTheDocument()
  await vi.advanceTimersByTimeAsync(1500)
  expect(screen.getByText('dentro com 1')).toBeInTheDocument()
  await vi.advanceTimersByTimeAsync(25_000)
  expect(prepare).toHaveBeenCalledTimes(2)
  vi.useRealTimers()
})

it('oferece tela cheia só onde ela existe e mostra como sair', async () => {
  const toggle = vi.fn()
  const port = { subscribe: () => () => {} } as unknown as AgentPort
  const screenWith = (fullscreen?: { on: boolean; toggle: () => void }) => <AgentWorkspace port={port} models={[]} selectRoot={async () => null} fullscreen={fullscreen} />
  const { rerender } = render(screenWith())
  expect(screen.queryByRole('button', { name: 'Tela cheia' })).not.toBeInTheDocument()
  rerender(screenWith({ on: false, toggle }))
  await userEvent.click(screen.getByRole('button', { name: 'Tela cheia' }))
  expect(toggle).toHaveBeenCalledOnce()
  rerender(screenWith({ on: true, toggle }))
  expect(screen.getByRole('button', { name: 'Sair da tela cheia' })).toBeInTheDocument()
})

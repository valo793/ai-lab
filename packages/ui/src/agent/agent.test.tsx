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
  return renderWorkspace(events)
}

function renderWorkspace(events: AgentEvent[], overrides?: Partial<AgentPort>) {
  let listener: (event: AgentEvent) => void
  const port: AgentPort = {
    subscribe(callback) { listener = callback; return () => {} },
    open_session: async ({ root = null }) => ({ root, session_id: 'session',
      access: 'ask' }),
    start_task: vi.fn(async () => { events.forEach(listener); return { task_id: 'task' } }),
    attach_root: vi.fn(),
    set_access: vi.fn().mockResolvedValue(undefined),
    resolve_approval: vi.fn().mockResolvedValue(undefined),
    cancel_task: vi.fn(),
    revert_change: vi.fn(),
    close_session: vi.fn(),
    ...overrides,
  }
  render(<AgentWorkspace port={port} simulated models={[{ id: 'Modelo', efforts: ['low', 'xhigh'], default_effort: 'xhigh' }]} selectRoot={async () => 'C:/exemplo'} />)
  return port
}

it.each([
  ['Permitir só esta', 'approve', 'Permitido'],
  ['Permitir todas nesta conversa', 'approve_session', 'Permitido'],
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

it('não oferece liberar exclusões para a conversa inteira', async () => {
  workspace({ ...identity, seq: 1, type: 'approval_requested', call_id: 'call', approval_id: 'approval', kind: 'delete',
    change: { path: 'README.md', action: 'delete', diff: '-linha', added: 0, removed: 1 } })
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await user.type(screen.getByLabelText('Tarefa'), 'Apagar')
  await user.click(screen.getByRole('button', { name: 'Enviar tarefa' }))
  expect(screen.getByText('Excluir este arquivo?')).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: /^Permitir/ })).toHaveLength(1)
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

it('abre a gaveta móvel e troca a permissão da conversa', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const port = workspace()
  const user = userEvent.setup()
  expect(screen.queryByRole('complementary', { name: 'Sessões' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Mostrar sessões' }))
  expect(screen.getByRole('complementary', { name: 'Sessões' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Nova sessão' }))
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await user.click(screen.getByRole('button', { name: 'Permissões' }))
  await user.click(screen.getByRole('menuitemradio', { name: 'Só leitura' }))
  expect(port.set_access).toHaveBeenCalledExactlyOnceWith({ session_id: 'session', access: 'read_only' })
  expect(screen.getByRole('button', { name: 'Permissões' })).toHaveTextContent('Só leitura')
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
  expect(port.start_task).toHaveBeenCalledExactlyOnceWith({ session_id: 'session', prompt: 'Revisar', model: 'Modelo', effort: 'low', today: expect.any(String) })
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
  expect(screen.getByRole('menuitemradio', { name: 'Perguntar antes' })).toHaveFocus()
  await user.keyboard('{ArrowDown}')
  expect(screen.getByRole('menuitemradio', { name: 'Editar direto' })).toHaveFocus()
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

const outside = { id: 'externo:nvidia/nemotron-3-ultra-550b-a55b:free', efforts: [], default_effort: null,
  data_policy: { provider: 'NVIDIA', trains_on_data: true, notice: 'Os dados saem da sua rede.' } }
const mine = { id: 'Modelo', efforts: [], default_effort: null }
function outsideWorkspace() {
  let opened = 0
  const port = { subscribe: () => () => {}, close_session: vi.fn(), start_task: vi.fn(async () => ({ task_id: 'task' })),
    open_session: async ({ root }: { root: string }) => ({ root, session_id: `s${++opened}`, access: 'ask' }) } as unknown as AgentPort
  const view = (models: typeof mine[]) => <AgentWorkspace port={port} models={models} selectRoot={async () => 'C:/exemplo'} />
  const { rerender } = render(view([outside, mine]))
  return { port, show: (models: typeof mine[]) => rerender(view(models)) }
}

it('modelo de fora da rede nunca é o padrão e só envia depois da confirmação, em cada sessão', async () => {
  const { port } = outsideWorkspace()
  const user = userEvent.setup()
  const send = () => screen.getByRole('button', { name: 'Enviar tarefa' })
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  expect(screen.getByRole('button', { name: 'Modelo' })).toHaveTextContent('Modelo')
  await user.type(screen.getByLabelText('Tarefa'), 'Revisar')
  await user.click(screen.getByRole('button', { name: 'Modelo' }))
  expect(screen.getByText('Sai da sua rede e treina com seus dados')).toBeInTheDocument()
  await user.click(screen.getByRole('menuitemradio', { name: 'Nemotron 3 Ultra' }))
  expect(screen.getByText('Este modelo treina com o que você envia')).toBeInTheDocument()
  expect(send()).toBeDisabled()
  await user.type(screen.getByLabelText('Tarefa'), '{Enter}')
  expect(port.start_task).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Entendi, usar mesmo assim' }))
  expect(screen.getByText('sai da sua rede')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Trocar de pasta' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Modelo' })).not.toHaveTextContent('Nemotron'))
  await user.click(screen.getByRole('button', { name: 'Modelo' }))
  await user.click(screen.getByRole('menuitemradio', { name: 'Nemotron 3 Ultra' }))
  expect(screen.getByText('Este modelo treina com o que você envia')).toBeInTheDocument()
  expect(send()).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Entendi, usar mesmo assim' }))
  await user.click(send())
  expect(port.start_task).toHaveBeenCalledExactlyOnceWith({ session_id: 's2', prompt: 'Revisar', model: outside.id, effort: undefined, today: expect.any(String), data_exposure_accepted: true })
})

it('voltar ao modelo da rede cancela o de fora e envia sem confirmação de dados', async () => {
  const { port } = outsideWorkspace()
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await user.click(screen.getByRole('button', { name: 'Modelo' }))
  await user.click(screen.getByRole('menuitemradio', { name: 'Nemotron 3 Ultra' }))
  await user.click(screen.getByRole('button', { name: 'Voltar ao meu modelo' }))
  await user.type(screen.getByLabelText('Tarefa'), 'Revisar')
  await user.click(screen.getByRole('button', { name: 'Enviar tarefa' }))
  expect(port.start_task).toHaveBeenCalledExactlyOnceWith({ session_id: 's1', prompt: 'Revisar', model: 'Modelo', effort: undefined, today: expect.any(String) })
})

it('não troca de modelo sozinho quando o escolhido some, nem escolhe um de fora no lugar do seu', async () => {
  const { show } = outsideWorkspace()
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await user.type(screen.getByLabelText('Tarefa'), 'Revisar')
  show([outside])
  expect(screen.getByRole('button', { name: 'Modelo' })).toHaveTextContent('Escolher modelo')
  expect(screen.getByRole('button', { name: 'Enviar tarefa' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Modelo' }))
  await user.click(screen.getByRole('menuitemradio', { name: 'Nemotron 3 Ultra' }))
  await user.click(screen.getByRole('button', { name: 'Entendi, usar mesmo assim' }))
  show([mine])
  expect(screen.getByRole('button', { name: 'Modelo' })).toHaveTextContent('Nemotron 3 Ultra')
  expect(screen.getByRole('alert')).toHaveTextContent('não está disponível agora')
  expect(screen.getByRole('button', { name: 'Enviar tarefa' })).toBeDisabled()
})

it('a abertura prepara só o modelo da rede', async () => {
  const prepare = vi.fn().mockResolvedValue(undefined)
  const list = vi.fn().mockResolvedValue([outside, mine])
  function Opening() {
    const { models, entered, ...startup } = useStartup(list, prepare)
    return entered ? <p>dentro com {models.length}</p> : <Startup {...startup} />
  }
  render(<Opening />)
  await waitFor(() => expect(prepare).toHaveBeenCalledExactlyOnceWith('Modelo'))
})

it('a conversa mostra o que foi enviado para fora da rede', async () => {
  workspace({ ...identity, seq: 1, type: 'task_started', prompt: 'Oi', model: 'nvidia/nemotron-3-ultra-550b-a55b:free', simulated: false, leaves_network: true })
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await user.type(screen.getByLabelText('Tarefa'), 'Oi')
  await user.click(screen.getByRole('button', { name: 'Enviar tarefa' }))
  expect(screen.getByText('Enviado para fora da sua rede: Nemotron 3 Ultra')).toBeInTheDocument()
})

it('fecha uma sessão pela lista', async () => {
  const close_session = vi.fn(async () => {})
  const port = { subscribe: () => () => {}, close_session, open_session: async () => ({ session_id: 's1', root: 'C:/projetos/horta', access: 'ask' }) } as unknown as AgentPort
  render(<AgentWorkspace port={port} models={[]} selectRoot={async () => 'C:/projetos/horta'} />)
  await userEvent.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Fechar Nova sessão' }))
  expect(close_session).toHaveBeenCalledWith({ session_id: 's1' })
  expect(await screen.findByText('Vamos começar?')).toBeInTheDocument()
})

it('só solicita o HTML após abrir a prévia e revoga o acesso ao fechar', async () => {
  const path = 'index.html'
  const open_preview = vi.fn(async () => ({ token: 'preview-token', url: 'http://previa.localhost/preview-token/index.html' }))
  const close_preview = vi.fn(async () => {})
  const content = '<script>const a = 42</script>'
  const read_code = vi.fn(async () => content)
  renderWorkspace([
    { ...change, path },
    { ...identity, seq: 3, type: 'task_finished', status: 'completed', message: '' },
  ], { open_preview, close_preview, read_code })
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await user.type(screen.getByLabelText('Tarefa'), 'Crie a página')
  await user.click(screen.getByRole('button', { name: 'Enviar tarefa' }))
  expect(open_preview).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: path }))
  expect(await screen.findByRole('button', { name: 'Código' })).toHaveAttribute('aria-pressed', 'true')
  await waitFor(() => expect(read_code).toHaveBeenCalledWith({ session_id: 'session', path }))
  expect(document.querySelector('.delivery-code script')).toBeNull()
  expect(open_preview).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Prévia' }))
  const frame = await screen.findByTitle('Prévia de index.html')
  expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
  expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(close_preview).toHaveBeenCalledWith({ token: 'preview-token' }))
  expect(screen.queryByTitle('Prévia de index.html')).not.toBeInTheDocument()
})

it('bloqueia o envio de imagem ao modelo sem suporte até a remoção', async () => {
  vi.stubGlobal('URL', class extends URL {
    static override createObjectURL = vi.fn(() => 'blob:http://localhost/foto')
    static override revokeObjectURL = vi.fn()
  })
  const port = workspace()
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  const image = new File(['imagem'], 'foto.png', { type: 'image/png' })
  Object.defineProperty(image, 'arrayBuffer', { value: async () => Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10).buffer })
  fireEvent.paste(screen.getByLabelText('Tarefa'), { clipboardData: { files: [image] } })
  await screen.findByText('foto.png')
  await user.type(screen.getByLabelText('Tarefa'), 'Ver imagem')
  expect(screen.getByRole('button', { name: 'Enviar tarefa' })).toBeDisabled()
  expect(port.start_task).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Tirar imagens' }))
  expect(screen.getByRole('button', { name: 'Enviar tarefa' })).toBeEnabled()
})

it('envia o texto e os anexos aceitos, omitindo o PDF recusado', async () => {
  const port = workspace()
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  const task = screen.getByLabelText('Tarefa')
  const text = new File(['OK'], 'notas.txt')
  Object.defineProperty(text, 'arrayBuffer', { value: async () => Uint8Array.of(79, 75).buffer })
  const pdf = new File(['%PDF-1.6'], 'manual.pdf', { type: 'application/pdf' })
  fireEvent.paste(task, { clipboardData: { files: [text, pdf] } })
  const rejection = await screen.findByText(/PDF ainda não é aceito/)
  expect(rejection).toHaveTextContent('Não será enviado')
  expect(rejection.closest('li')).toHaveAttribute('title', expect.stringContaining('PNG'))
  const send = screen.getByRole('button', { name: 'Enviar tarefa' })
  expect(send).toBeDisabled()
  await user.type(task, 'Leia as notas')
  await user.click(send)
  expect(port.start_task).toHaveBeenCalledWith(expect.objectContaining({
    prompt: 'Leia as notas', attachments: [{ name: 'notas.txt', data: 'T0s=' }],
  }))
})

it('abre a mudança completa no painel a partir do cartão compacto', async () => {
  const path = 'entrega/index.html'
  const diff = ['@@ -0,0 +1,12 @@', ...Array.from({ length: 12 }, (_, i) => '+linha ' + (i + 1))].join('\n')
  renderWorkspace([
    { ...identity, seq: 1, type: 'approval_requested', approval_id: 'a1', call_id: 'c1', kind: 'change',
      change: { path, action: 'create', diff, added: 12, removed: 0 } },
    { ...change, path, action: 'create' },
    { ...identity, seq: 3, type: 'task_finished', status: 'completed', message: '' },
  ], { open_preview: vi.fn() })
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await user.type(screen.getByLabelText('Tarefa'), 'Crie a página')
  await user.click(screen.getByRole('button', { name: 'Enviar tarefa' }))
  const summary = (await screen.findByRole('button', { name: 'Tarefa encerrada' })).closest('.task-summary')
  expect(summary?.lastElementChild).toHaveTextContent('Ver prévia')
  const compact = screen.getByLabelText('Diff de ' + path)
  expect(compact).toHaveAttribute('data-compact')
  await user.click(screen.getByRole('button', { name: 'Ver mudança completa' }))
  expect(screen.getByRole('button', { name: 'Mudança' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('complementary', { name: 'Arquivos entregues' })).toHaveTextContent('+linha 12')
})

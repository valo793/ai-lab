// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentPreview } from './agent-preview-scenarios'

beforeEach(() => vi.stubGlobal('matchMedia', () => ({ matches: false })))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([
  ['inicio', 'Escolher pasta'],
  ['autorizacao', 'Aplicar esta mudança?'],
  ['comando', 'Rodar este comando no seu PC?'],
  ['final', 'node --test passou'],
  ['erro', 'O modelo simulado ficou indisponível.'],
  ['previa-codigo', 'Código'],
  ['anexos', 'manual.pdf'],
  ['anexos-sem-imagem', 'Tirar imagens'],
])('abre diretamente a prévia em %s', async (scenario, label) => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('URL', class extends URL {
    static override createObjectURL = vi.fn(() => 'blob:http://localhost/referencia')
    static override revokeObjectURL = vi.fn()
  })
  render(<AgentPreview scenario={scenario} />)
  expect(await screen.findByText((_, element) => element?.textContent === label, { selector: 'button, strong, p' })).toBeInTheDocument()
  expect(screen.getByText('Simulado')).toBeInTheDocument()
  if (scenario === 'final') {
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Permitir/ })).not.toBeInTheDocument()
  }
})

it.each([['previa', '100%'], ['previa-celular', '360px']])('abre %s no iframe com a largura escolhida', async (scenario, width) => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('URL', class extends URL {
    static override createObjectURL = vi.fn(() => 'blob:http://localhost/previa')
    static override revokeObjectURL = vi.fn()
  })
  render(<AgentPreview scenario={scenario} />)
  const frame = await screen.findByTitle('Prévia de entrega/index.html')
  expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
  expect(frame).toHaveStyle({ width })
})

function open(scenario: string) {
  render(<AgentPreview scenario={scenario} />)
  return within(screen.getByRole('dialog', { name: 'Configurações' }))
}

function key(dialog: ReturnType<typeof open>, value: string) {
  const input = dialog.getByLabelText('Chave de API')
  fireEvent.change(input, { target: { value } })
  return input
}

function continueWith(dialog: ReturnType<typeof open>) {
  fireEvent.click(dialog.getByRole('button', { name: 'Continuar' }))
}

it('só habilita Continuar com provedor e chave preenchidos', () => {
  const dialog = open('configuracoes-adicionar')
  const next = dialog.getByRole('button', { name: 'Continuar' })
  expect(next).toBeDisabled()
  key(dialog, 'chave-de-demonstracao')
  expect(next).toBeDisabled()
  fireEvent.click(dialog.getByRole('radio', { name: 'OpenAI' }))
  expect(dialog.getByLabelText('Chave de API')).toHaveValue('')
  expect(next).toBeDisabled()
  key(dialog, 'chave-de-demonstracao')
  expect(next).toBeEnabled()
  key(dialog, '   ')
  expect(next).toBeDisabled()
})

it('cadastra pela lista com o teclado e limpa a chave ao enviar', async () => {
  const dialog = open('configuracoes-vazia')
  fireEvent.click(dialog.getByRole('button', { name: 'Adicionar modelo' }))
  const secret = 'sk-chave-de-demonstracao'
  const input = key(dialog, secret)
  expect(input).toHaveFocus()
  expect(input).toHaveAttribute('type', 'password')
  fireEvent.click(dialog.getByRole('button', { name: 'Mostrar chave' }))
  expect(input).toHaveAttribute('type', 'text')
  expect(input).toHaveValue(secret)
  expect(input).not.toHaveAttribute('value')
  expect(dialog.getByRole('radio', { name: 'OpenAI' })).toBeChecked()
  continueWith(dialog)
  expect(input).toHaveValue('')
  expect(input).toHaveAttribute('type', 'password')
  const field = await dialog.findByRole('combobox', { name: 'Buscar modelo' })
  expect(field).toHaveFocus()
  expect(dialog.getAllByRole('option')).toHaveLength(60)
  fireEvent.keyDown(field, { key: 'ArrowDown' })
  const first = dialog.getAllByRole('option')[0]
  expect(field).toHaveAttribute('aria-activedescendant', first.id)
  expect(first).toHaveAttribute('aria-selected', 'false')
  fireEvent.keyDown(field, { key: 'Enter' })
  fireEvent.click(dialog.getByRole('button', { name: 'Voltar' }))
  expect(dialog.getByRole('option', { selected: true })).toHaveTextContent('Modelo rápido')
  expect(dialog.getByRole('combobox')).not.toHaveAttribute('aria-activedescendant')
  continueWith(dialog)
  expect(dialog.getByRole('radio', { name: /Não sei/ })).toBeChecked()
  expect(dialog.queryByLabelText('Chave de API')).toBeNull()
  expect(document.body.innerHTML).not.toContain(secret)
  fireEvent.click(dialog.getByRole('radio', { name: /Não guarda/ }))
  fireEvent.click(dialog.getByRole('button', { name: 'Adicionar modelo' }))
  const row = (await dialog.findByText('Modelo rápido')).closest('li')
  expect(row).toHaveAttribute('data-fresh', 'true')
  expect(row).toHaveTextContent('Não guarda')
})

it('usa o texto digitado como primeira opção quando ele não aparece na lista', async () => {
  const dialog = open('configuracoes-modelos')
  const field = dialog.getByRole('combobox', { name: 'Buscar modelo' })
  fireEvent.change(field, { target: { value: 'modelo-privado' } })
  expect(dialog.getAllByRole('option')[0]).toHaveTextContent('Usar “modelo-privado”')
  fireEvent.keyDown(field, { key: 'Enter' })
  fireEvent.click(dialog.getByRole('button', { name: 'Adicionar modelo' }))
  expect(await dialog.findByText('modelo-privado')).toBeInTheDocument()
})

it('pede um endereço para Outro e mostra só o nome quando o provedor não tem lista', async () => {
  const dialog = open('configuracoes-adicionar')
  fireEvent.click(dialog.getByRole('radio', { name: 'Outro' }))
  key(dialog, 'chave-de-demonstracao')
  fireEvent.change(dialog.getByLabelText('Endereço do provedor'), { target: { value: 'https://example.com/v1' } })
  continueWith(dialog)
  fireEvent.change(await dialog.findByLabelText('Nome do modelo'), { target: { value: 'modelo-manual' } })
  continueWith(dialog)
  fireEvent.click(dialog.getByRole('button', { name: 'Adicionar modelo' }))
  expect(await dialog.findByText('modelo-manual')).toBeInTheDocument()
})

it('no segundo cadastro, escolhe o provedor e continua com a chave guardada', async () => {
  const dialog = open('configuracoes-adicionar')
  key(dialog, 'sk-chave-de-demonstracao')
  continueWith(dialog)
  fireEvent.click(await dialog.findByRole('option', { name: /Modelo rápido/ }))
  fireEvent.click(dialog.getByRole('button', { name: 'Adicionar modelo' }))
  await dialog.findByText('Modelo rápido')
  fireEvent.click(dialog.getByRole('button', { name: 'Adicionar modelo' }))
  await dialog.findByRole('img', { name: 'Chave guardada' })
  fireEvent.click(dialog.getByRole('radio', { name: 'OpenAI' }))
  expect(dialog.queryByLabelText('Chave de API')).toBeNull()
  expect(dialog.getByText('Usando a chave guardada')).toBeInTheDocument()
  continueWith(dialog)
  fireEvent.click(await dialog.findByRole('option', { name: /Modelo rápido/ }))
  expect(dialog.queryByLabelText('Chave de API')).toBeNull()
})

it.each([false, true])('salva outra chave com a opção de padrão em %s', async makeDefault => {
  const dialog = open('configuracoes-chave-guardada')
  fireEvent.click(await dialog.findByRole('button', { name: 'Usar outra chave' }))
  expect(dialog.getByLabelText('Chave de API')).toHaveFocus()
  expect(dialog.getByText('Os modelos já adicionados continuam com a chave atual.')).toBeInTheDocument()
  const checkbox = dialog.getByRole('checkbox', { name: /Usar como padrão para OpenAI/ })
  expect(checkbox).not.toBeChecked()
  if (makeDefault) fireEvent.click(checkbox)
  key(dialog, 'sk-nova-chave-de-demonstracao')
  continueWith(dialog)
  fireEvent.click(await dialog.findByRole('option', { name: /Modelo rápido/ }))
  expect(dialog.queryByLabelText('Chave de API')).toBeNull()
  fireEvent.click(dialog.getByRole('button', { name: 'Adicionar modelo' }))
  await dialog.findByText('Modelo rápido')
  fireEvent.click(dialog.getByRole('button', { name: 'Adicionar modelo' }))
  fireEvent.click(dialog.getByRole('radio', { name: 'OpenAI' }))
  expect(await dialog.findByText(makeDefault ? 'Usando a chave guardada' :
    'Usando a chave final a1b2')).toBeInTheDocument()
})

it('preserva a chave colada ao sugerir um provedor com chave guardada', async () => {
  const dialog = open('configuracoes-chave-guardada')
  await dialog.findByText('Usando a chave final a1b2')
  fireEvent.click(dialog.getByRole('button', { name: 'Voltar' }))
  fireEvent.click(dialog.getByRole('button', { name: 'Adicionar modelo' }))
  const input = key(dialog, 'sk-outra-chave-de-demonstracao')
  expect(dialog.getByRole('radio', { name: 'OpenAI' })).toBeChecked()
  expect(input).toHaveValue('sk-outra-chave-de-demonstracao')
  const checkbox = dialog.getByRole('checkbox', { name: /Usar como padrão para OpenAI/ })
  fireEvent.click(checkbox)
  fireEvent.click(dialog.getByRole('radio', { name: 'Groq' }))
  expect(input).toHaveValue('')
  fireEvent.click(dialog.getByRole('radio', { name: 'OpenAI' }))
  fireEvent.click(dialog.getByRole('button', { name: 'Usar outra chave' }))
  expect(dialog.getByRole('checkbox', { name: /Usar como padrão para OpenAI/ })).not.toBeChecked()
})

it('abre a troca e marca a opção de padrão quando a chave guardada é recusada', async () => {
  const dialog = open('configuracoes-chave-recusada')
  await dialog.findByRole('img', { name: 'Chave guardada' })
  fireEvent.click(dialog.getByRole('radio', { name: 'Groq' }))
  fireEvent.click(dialog.getByRole('radio', { name: 'OpenAI' }))
  continueWith(dialog)
  expect(await dialog.findByRole('alert')).toHaveTextContent('O provedor recusou a chave guardada. Cole uma nova.')
  expect(dialog.getByLabelText('Chave de API')).toHaveFocus()
  expect(dialog.getByRole('checkbox', { name: /Usar como padrão para OpenAI/ })).toBeChecked()
  expect(dialog.queryByRole('button', { name: 'Voltar à chave guardada' })).toBeNull()
})

it('mantém o foco na chave recusada e fornece uma ação concreta', async () => {
  const dialog = open('configuracoes-adicionar')
  const input = key(dialog, 'sk-recusada')
  continueWith(dialog)
  expect(await dialog.findByRole('alert')).toHaveTextContent('O provedor recusou a chave')
  expect(input).toHaveValue('')
  expect(input).toHaveFocus()
  expect(input).toHaveAccessibleDescription(/O provedor recusou a chave/)
})

it('permite seguir sem a lista e volta para a chave se o cadastro a recusar', async () => {
  const dialog = open('configuracoes-adicionar')
  const input = key(dialog, 'sk-sem-lista')
  continueWith(dialog)
  expect(await dialog.findByRole('alert')).toHaveTextContent('Digite o nome do modelo')
  expect(input).toHaveValue('')
  fireEvent.change(dialog.getByLabelText('Nome do modelo'), { target: { value: 'modelo-sem-lista' } })
  continueWith(dialog)
  const retry = key(dialog, 'sk-recusada')
  fireEvent.click(dialog.getByRole('button', { name: 'Adicionar modelo' }))
  expect(await dialog.findByRole('alert')).toHaveTextContent('O provedor recusou a chave')
  expect(dialog.getByLabelText('Chave de API')).toHaveFocus()
  expect(retry).toHaveValue('')
})

it('sugere e permite editar o nível dos modelos grátis do OpenRouter', async () => {
  const dialog = open('configuracoes-adicionar')
  key(dialog, 'sk-or-exemplo')
  continueWith(dialog)
  fireEvent.click(await dialog.findByRole('option', { name: /Modelo grátis/ }))
  expect(dialog.getByRole('radio', { name: /Guarda e treina/ })).toBeChecked()
  expect(dialog.getByText(/Muitos modelos grátis treinam/)).toBeInTheDocument()
  fireEvent.click(dialog.getByRole('radio', { name: /Não sei/ }))
  expect(dialog.getByRole('radio', { name: /Não sei/ })).toBeChecked()
  fireEvent.click(dialog.getByRole('button', { name: 'Voltar' }))
  fireEvent.change(dialog.getByRole('combobox'), { target: { value: 'GLM' } })
  fireEvent.click(await dialog.findByRole('option', { name: /GLM 5.3/ }))
  expect(dialog.getByRole('radio', { name: /Não guarda/ })).toBeChecked()
  expect(dialog.queryByText(/Muitos modelos grátis treinam/)).toBeNull()
  fireEvent.click(dialog.getByRole('radio', { name: /Guarda, mas não treina/ }))
  expect(dialog.getByRole('radio', { name: /Guarda, mas não treina/ })).toBeChecked()
  fireEvent.click(dialog.getByRole('button', { name: 'Adicionar modelo' }))
  expect((await dialog.findByText('GLM 5.3')).closest('li')).toHaveTextContent('Guarda, mas não treina')
})

it('avisa antes de apagar o modelo em uso e preserva a seleção indisponível', async () => {
  const initial = open('configuracoes')
  expect(initial.getByText('Incluído')).toBeInTheDocument()
  expect(initial.queryByRole('button', { name: 'Editar Nemotron 3.5 Super VL' })).toBeNull()
  fireEvent.click(initial.getByRole('button', { name: 'Voltar à conversa' }))
  const menu = screen.getByRole('button', { name: 'Modelo' })
  fireEvent.click(menu)
  fireEvent.click(screen.getByRole('menuitemradio', { name: /Modelo de exemplo/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Configurações' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Configurações' }))
  fireEvent.click(dialog.getByRole('button', { name: 'Modelos de fora' }))
  fireEvent.click(dialog.getByRole('button', { name: 'Apagar Modelo de exemplo' }))
  const confirm = dialog.getByRole('button', { name: 'Apagar?' })
  expect(confirm).toHaveFocus()
  expect(confirm).toHaveAccessibleDescription(/Você está usando este modelo/)
  fireEvent.click(confirm)
  await waitFor(() => expect(dialog.queryByText('Modelo de exemplo')).toBeNull())
  fireEvent.click(dialog.getByRole('button', { name: 'Voltar à conversa' }))
  expect(screen.getByText(/não está disponível agora/)).toBeInTheDocument()
  expect(menu).toHaveAttribute('data-value', 'externo:custom/openai')
})

it('abre direto pelo menu, volta com Esc e devolve o foco ao botão de origem', () => {
  const dialog = open('configuracoes')
  fireEvent.click(dialog.getByRole('button', { name: 'Voltar à conversa' }))
  const menu = screen.getByRole('button', { name: 'Modelo' })
  fireEvent.click(menu)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Adicionar modelo…' }))
  const added = within(screen.getByRole('dialog', { name: 'Configurações' }))
  const field = key(added, 'chave-a-limpar')
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(field).toHaveValue('')
  const heading = added.getByRole('heading', { name: 'Modelos de fora' })
  expect(heading).toHaveFocus()
  added.getByRole('button', { name: 'Voltar à conversa' }).focus()
  fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })
  expect(added.getByRole('button', { name: 'Adicionar modelo' })).toHaveFocus()
  fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
  expect(added.getByRole('button', { name: 'Voltar à conversa' })).toHaveFocus()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(menu).toHaveFocus()
})

it.each([
  ['configuracoes-dados', 'O que o provedor faz com o que você envia?'],
  ['configuracoes-buscando', 'Buscando…'],
  ['configuracoes-erro', 'O provedor recusou a chave. Confira e tente de novo.'],
  ['configuracoes-semservico', 'O serviço de modelos ainda não está disponível.']
])('mostra o cenário %s', (scenario, text) => {
  const dialog = open(scenario)
  expect(dialog.getByText(text)).toBeInTheDocument()
  if (scenario === 'configuracoes-buscando' || scenario === 'configuracoes-erro') {
    expect(dialog.getByRole('radio', { name: 'OpenAI' })).toBeChecked()
  }
})

it('mostra a miniatura sem endereço blob, que a política do aplicativo bloqueia', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  render(<AgentPreview scenario="anexos" />)
  await waitFor(() => {
    const image = screen.getByText('referencia.png').closest('li')?.querySelector('img')
    expect(image?.getAttribute('src')).toMatch(/^data:image\/png;base64,/)
  })
  expect(screen.getByText(/PDF ainda não é aceito/)).toHaveTextContent('KB')
})

it('realça HTML e CSS e alterna a quebra de linhas no painel', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  render(<AgentPreview scenario="previa-codigo" />)
  await waitFor(() => expect(document.querySelector('.delivery-code .syntax-tag')).toHaveTextContent('<!doctype'))
  expect(screen.getByText('lang', { selector: '.syntax-attribute' })).toBeInTheDocument()
  expect(screen.getAllByText('background', { selector: '.syntax-property' }).length).toBeGreaterThan(0)
  const wrap = screen.getByRole('button', { name: 'Quebrar linhas' })
  expect(wrap).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(wrap)
  expect(wrap).toHaveAttribute('aria-pressed', 'true')
  expect(document.querySelector('.delivery-code')).toHaveAttribute('data-wrap')
})

it('mantém o viewport do tablet e reduz a escala no espaço disponível', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('URL', class extends URL {
    static override createObjectURL = vi.fn(() => 'blob:http://localhost/previa')
    static override revokeObjectURL = vi.fn()
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(384)
  render(<AgentPreview scenario="previa" />)
  const frame = await screen.findByTitle('Prévia de entrega/index.html')
  const tablet = screen.getByRole('button', { name: 'Tablet' })
  fireEvent.click(tablet)
  expect(tablet).toHaveAttribute('aria-pressed', 'true')
  expect(frame).toHaveStyle({ width: '768px', height: '200%', transform: 'translateX(-50%) scale(0.5)' })
})

it('reconhece a chave da NVIDIA, mostra nomes legíveis e avisa que ela treina', async () => {
  const dialog = open('configuracoes')
  fireEvent.click(dialog.getByRole('button', { name: 'Adicionar modelo' }))
  key(dialog, 'nvapi-chave-de-demonstracao')
  expect(dialog.getByRole('radio', { name: 'NVIDIA' })).toBeChecked()
  continueWith(dialog)
  fireEvent.change(await dialog.findByRole('combobox', { name: 'Buscar modelo' }), { target: { value: 'nemotron 3 ultra' } })
  fireEvent.click(dialog.getByRole('option', { name: /^Nemotron 3 Ultra/ }))
  expect(dialog.getByRole('radio', { name: /Guarda e treina/ })).toBeChecked()
  expect(dialog.getByText(/a NVIDIA coleta o que você envia/)).toBeInTheDocument()
  fireEvent.click(dialog.getByRole('button', { name: 'Adicionar modelo' }))
  expect(await dialog.findByText('Nemotron 3 Ultra')).toBeInTheDocument()
})

it('edita o nome, o nível e a chave de um modelo', async () => {
  const dialog = open('configuracoes')
  fireEvent.click(dialog.getByRole('button', { name: 'Editar Modelo de exemplo' }))
  const name = dialog.getByRole('textbox', { name: 'Nome' })
  expect(name).toHaveValue('Modelo de exemplo')
  expect(dialog.getByRole('radio', { name: /Guarda, mas não treina/ })).toBeChecked()
  fireEvent.change(name, { target: { value: ' ' } })
  expect(dialog.getByRole('button', { name: 'Salvar' })).toBeDisabled()
  fireEvent.change(name, { target: { value: 'Meu modelo' } })
  fireEvent.click(dialog.getByRole('radio', { name: /Guarda e treina/ }))
  key(dialog, 'sk-recusada')
  fireEvent.click(dialog.getByRole('button', { name: 'Salvar' }))
  expect(await dialog.findByRole('alert')).toHaveTextContent('Confira o nome e a chave e tente de novo.')
  fireEvent.click(dialog.getByRole('button', { name: 'Salvar' }))
  expect(await dialog.findByText('Meu modelo')).toBeInTheDocument()
  expect(dialog.queryByText('Modelo de exemplo')).toBeNull()
  expect(dialog.queryByText('Guarda, mas não treina')).toBeNull()
})

it('apaga um modelo incluído e traz de volta', async () => {
  const dialog = open('configuracoes')
  fireEvent.click(dialog.getByRole('button', { name: 'Apagar Nemotron 3.5 Super VL' }))
  expect(dialog.getByText('Você pode trazer de volta quando quiser.')).toBeInTheDocument()
  fireEvent.click(dialog.getByRole('button', { name: 'Apagar?' }))
  await waitFor(() => expect(dialog.queryByText('Nemotron 3.5 Super VL')).toBeNull())
  fireEvent.click(await dialog.findByRole('button', { name: 'Trazer de volta o modelo incluído' }))
  expect(await dialog.findByText('Nemotron 3.5 Super VL')).toBeInTheDocument()
  await waitFor(() => expect(dialog.queryByRole('button', { name: /Trazer de volta/ })).toBeNull())
})

it('começa a conversa no padrão escolhido nas configurações e lembra dele', async () => {
  localStorage.clear()
  const dialog = open('configuracoes-permissoes')
  expect(dialog.getByRole('radio', { name: 'Perguntar antes' })).toBeChecked()
  fireEvent.click(dialog.getByRole('radio', { name: 'Editar direto' }))
  fireEvent.click(dialog.getByRole('button', { name: 'Voltar à conversa' }))
  fireEvent.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  const pill = await screen.findByRole('button', { name: 'Permissões' })
  expect(pill).toHaveTextContent('Editar direto')
  fireEvent.click(pill)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Mudar o padrão…' }))
  const again = within(screen.getByRole('dialog', { name: 'Configurações' }))
  expect(again.getByRole('radio', { name: 'Editar direto' })).toBeChecked()
  fireEvent.keyDown(again.getByRole('heading', { name: 'Permissões' }), { key: 'Escape' })
  expect(pill).toHaveFocus()
  localStorage.clear()
})

it('para de perguntar pelo que foi liberado na conversa e volta a perguntar quando a pessoa pede', async () => {
  localStorage.clear()
  render(<AgentPreview scenario="inicio" />)
  fireEvent.click(screen.getByRole('button', { name: 'Escolher pasta' }))
  await screen.findByRole('button', { name: 'Permissões' })
  const ask = () => {
    fireEvent.change(screen.getByLabelText('Tarefa'), { target: { value: 'Corrija o desconto' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar tarefa' }))
  }
  ask()
  fireEvent.click(await screen.findByRole('button', { name: 'Permitir este comando nesta conversa' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Permitir todas nesta conversa' }, { timeout: 3000 }))
  await waitFor(() => expect(screen.getByText('Tarefa encerrada')).toBeInTheDocument(), { timeout: 3000 })
  const pill = screen.getByRole('button', { name: 'Permissões' })
  expect(pill).toHaveTextContent('Editar direto')
  ask()
  await waitFor(() => expect(screen.getAllByText('Tarefa encerrada')).toHaveLength(2), { timeout: 4000 })
  expect(screen.queryByRole('button', { name: 'Recusar' })).toBeNull()
  fireEvent.click(pill)
  expect(screen.getByText('Rodam sem perguntar nesta conversa')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Voltar a perguntar' }))
  await waitFor(() => expect(pill).toBeEnabled())
  ask()
  expect(await screen.findByText('Rodar este comando no seu PC?')).toBeInTheDocument()
}, 15_000)

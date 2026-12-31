// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentWorkspace } from '../agent/AgentWorkspace'
import type { AgentPort } from '../agent/contract'
import type { DataPort } from '../data/contract'
import { model } from './chartModel'
import { lines } from './CodeEditor'
import type { Answer, CodeFile, Notebook, QueryResult, WorkspacePort } from './contract'

const result: QueryResult = {
  colunas: [{ nome: 'mes', tipo: 'BIGINT' }, { nome: 'total_reais', tipo: 'DOUBLE', formato: 'reais' }],
  linhas: [[1, 100], [2, 350.5], [3, 200]], cortado: false,
  usa: [{ id: 'financas.dia_a_dia.gastos', nome: 'Gastos', tipo: 'conceito', fontes: [{ nome: 'Finanças', camada: 'Banco', tabelas: 3 }], regra: { pergunta: 'Conta em qual mês?', resposta: 'Mês da fatura', pendente: true } }],
}
const notebook: Notebook = { id: 'n1', pasta: 'p1', titulo: 'Para onde foi', descricao: 'Os meses mais caros.', revisao: 1, alterado_em: '2026-12-30T10:00:00Z', celulas: [
  { id: 'a', tipo: 'sql', titulo: 'Quanto por mês?', sql: 'SELECT mes', vista: 'grafico', recolhido: false },
  { id: 'b', tipo: 'texto', texto: 'O **mercado** pesou.' },
] }
const other: Notebook = { ...notebook, id: 'n2', pasta: null, titulo: 'Outro', celulas: [{ ...notebook.celulas[0], sql: 'SELECT outro' } as Notebook['celulas'][0]] }
const sqlFile: CodeFile = { id: 'f1', pasta: null, nome: 'por_mes', tipo: 'sql', texto: 'SELECT mes', revisao: 1, alterado_em: '2026-12-30T10:00:00Z' }
const pyFile: CodeFile = { ...sqlFile, id: 'f2', nome: 'dias', tipo: 'python', texto: 'print(1)' }

function createPort(changes: Partial<WorkspacePort> = {}): WorkspacePort {
  let revision = 1
  return {
    list: vi.fn(async () => ({ pastas: [{ id: 'p1', nome: 'Finanças', descricao: '', pai: null }], notebooks: [notebook, other].map(({ id, pasta, titulo, descricao, alterado_em }) =>
      ({ id, pasta, titulo, descricao, alterado_em, usa: result.usa, perguntas: ['Quanto por mês?'] })), arquivos: [sqlFile, pyFile], python: true })),
    createFolder: vi.fn(async () => ({ id: 'p1' })), updateFolder: vi.fn(async () => ({})), deleteFolder: vi.fn(async () => ({})), deleteNotebook: vi.fn(async () => ({})),
    createNotebook: vi.fn(async input => ({ ...notebook, id: 'novo', pasta: null, descricao: '', celulas: [], ...input })),
    openNotebook: vi.fn(async id => id === 'n2' ? other : notebook),
    saveNotebook: vi.fn(async () => ({ revisao: ++revision, alterado_em: '2026-12-30T11:00:00Z' })),
    createFile: vi.fn(async input => ({ ...sqlFile, id: 'novo', ...input })), openFile: vi.fn(async id => id === 'f1' ? sqlFile : pyFile),
    saveFile: vi.fn(async () => ({ revisao: ++revision, alterado_em: '2026-12-30T11:00:00Z' })), deleteFile: vi.fn(async () => ({})),
    runPython: vi.fn(async () => ({ ...result, saida: 'oi\n' })),
    query: vi.fn(async () => result),
    ...changes,
  }
}
const agent = { subscribe: () => () => {} } as unknown as AgentPort
const data = { catalog: async () => ({ catalogos: [{ id: 'financas', esquemas: [{ id: 'dia_a_dia', descricao: '', tabelas: [{ id: 'financas.dia_a_dia.gastos', nome: 'Gastos', descricao: '', tipo: 'conceito', pendente: false }] }] }] }) } as unknown as DataPort
const local = { id: 'local/Glimmer.gguf', efforts: [], default_effort: null }
const outside = { ...local, id: 'externo:x/Fora', data_policy: { provider: 'X', trains_on_data: true, notice: '' } }
async function open(port: WorkspacePort, onSaveQueue?: (wait: () => Promise<void> | undefined) => void) {
  render(<AgentWorkspace port={agent} models={[outside, local]} selectRoot={async () => null} data={data} workspace={port} onSaveQueue={onSaveQueue} />)
  await userEvent.click(screen.getByRole('button', { name: 'Consultas' }))
}
async function openNotebook(port: WorkspacePort, onSaveQueue?: Parameters<typeof open>[1]) {
  await open(port, onSaveQueue)
  await userEvent.click(await screen.findByRole('button', { name: 'Finanças' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Para onde foi' }))
  await screen.findByRole('textbox', { name: 'Título do notebook' })
}
const type = (label: string, value: string) => fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value } })

beforeEach(() => { vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })) })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('abrir roda as consultas e mostra o gráfico, os dados usados e a regra em uso', async () => {
  await openNotebook(createPort())
  expect(await screen.findByRole('img', { name: /3 valores\. O maior é fev, com R\$\s350,50/ })).toBeVisible()
  const cell = screen.getByRole('article', { name: 'Quanto por mês?' })
  expect(cell).toHaveTextContent('3 linhas de Gastos')
  expect(screen.getByRole('region', { name: 'Notebook' })).toHaveTextContent('Conta em qual mês? Mês da faturadecidir')
  await userEvent.click(within(cell).getByRole('button', { name: 'Tabela' }))
  expect(within(cell).getByRole('cell', { name: /350,50/ })).toBeVisible()
})

it('o que se escreve é guardado sozinho, e fechar o app espera', async () => {
  const port = createPort()
  let wait: (() => Promise<void> | undefined) | undefined
  await openNotebook(port, next => { wait = next })
  expect(wait!()).toBeUndefined()
  type('Título do notebook', 'Novo nome')
  expect(screen.getByText('Salvando…')).toBeVisible()
  await act(async () => { await wait!() })
  expect(port.saveNotebook).toHaveBeenCalledExactlyOnceWith('n1', expect.objectContaining({ titulo: 'Novo nome', revisao: 1 }))
  expect(await screen.findByText('Salvo')).toBeVisible()
})

it('mudar o SQL avisa que o resultado é antigo, e Ctrl+Enter roda o novo', async () => {
  const port = createPort()
  await openNotebook(port)
  await screen.findByRole('img', { name: /3 valores/ })
  type('SQL', 'SELECT novo')
  expect(screen.getByText(/O SQL mudou depois deste resultado/)).toBeVisible()
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'SQL' }), { key: 'Enter', ctrlKey: true })
  await waitFor(() => expect(port.query).toHaveBeenLastCalledWith('SELECT novo'))
  await waitFor(() => expect(screen.queryByText(/O SQL mudou/)).toBeNull())
})

it('baixa o resultado inteiro, com o código que rodou, e diz onde salvou ou por que não deu', async () => {
  const download = vi.fn<NonNullable<WorkspacePort['download']>>().mockResolvedValueOnce('por_mes.xlsx').mockResolvedValueOnce(null)
    .mockRejectedValueOnce({ code: 'refused', message: 'Baixe em CSV.' }).mockRejectedValueOnce({ code: 'not_found', message: 'Rota não encontrada.' })
  fireEvent.keyDown(await openFile(createPort({ download }), 'por_mes.sql'), { key: 'Enter', ctrlKey: true })
  await screen.findByRole('button', { name: 'Baixar resultado' })
  type('por_mes.sql', 'SELECT outra coisa')
  const save = async (kind: RegExp) => {
    await userEvent.click(screen.getByRole('button', { name: 'Baixar resultado' }))
    await userEvent.click(await screen.findByRole('menuitemradio', { name: kind }))
  }
  await save(/Excel/)
  expect(download).toHaveBeenLastCalledWith('por_mes', 'SELECT mes', 'sql', 'xlsx')
  expect(await screen.findByText('Salvo: por_mes.xlsx')).toBeVisible()
  await save(/CSV/)
  expect(download).toHaveBeenLastCalledWith('por_mes', 'SELECT mes', 'sql', 'csv')
  await waitFor(() => expect(screen.queryByText(/Salvo:|Preparando/)).toBeNull())
  await save(/Excel/)
  expect(await screen.findByText('Baixe em CSV.')).toBeVisible()
  await save(/Excel/)
  expect(await screen.findByText(/versão anterior/)).toBeVisible()
})

it('mostra o erro da consulta como veio', async () => {
  await openNotebook(createPort({ query: vi.fn(async () => { throw { code: 'refused', message: 'Binder Error: coluna "mess" não existe' } }) }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Binder Error: coluna "mess" não existe')
})

it('uma resposta atrasada não aparece no notebook aberto depois', async () => {
  let answer!: (value: QueryResult) => void
  const query = vi.fn((sql: string) => sql === 'SELECT mes' ? new Promise<QueryResult>(resolve => { answer = resolve }) : Promise.resolve({ ...result, linhas: [[1, 7]] }))
  await openNotebook(createPort({ query }))
  await userEvent.click(screen.getByRole('button', { name: 'Outro' }))
  await screen.findByRole('img', { name: /1 valores/ })
  await act(async () => answer(result))
  expect(screen.queryByRole('img', { name: /3 valores/ })).toBeNull()
})

async function choose(menu: string, item: string) {
  await userEvent.click(await screen.findByRole('button', { name: menu }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: item }))
}

it('um notebook novo já espera o nome', async () => {
  const port = createPort()
  await open(port)
  await choose('Novo arquivo', 'Notebook')
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Título do notebook' })).toHaveFocus())
  expect(port.createNotebook).toHaveBeenCalledOnce()
})

it('apagar um bloco dá para desfazer', async () => {
  await openNotebook(createPort())
  const note = screen.getByRole('article', { name: 'Texto' })
  await userEvent.click(within(note).getByRole('button', { name: 'Mais opções do bloco' }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Apagar bloco' }))
  expect(screen.queryByText('mercado')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  expect(screen.getByText('mercado')).toBeVisible()
})

it('apagar o notebook pede confirmação', async () => {
  const port = createPort()
  await openNotebook(port)
  await userEvent.click(screen.getByRole('button', { name: 'Mais opções do notebook' }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Apagar notebook' }))
  expect(port.deleteNotebook).not.toHaveBeenCalled()
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Apagar' }))
  expect(port.deleteNotebook).toHaveBeenCalledExactlyOnceWith('n1')
  expect(await screen.findByText('Pergunte aos seus dados')).toBeVisible()
})

it('em conflito nada se perde: a minha versão vira uma cópia', async () => {
  const port = createPort({ saveNotebook: vi.fn(async () => { throw { code: 'conflict', message: '' } }) })
  await openNotebook(port)
  type('Descrição do notebook', 'Minha versão')
  await userEvent.click(await screen.findByRole('button', { name: 'Guardar a minha como cópia' }, { timeout: 3000 }))
  expect(port.createNotebook).toHaveBeenCalledWith(expect.objectContaining({ titulo: 'Para onde foi (cópia)', descricao: 'Minha versão' }))
})

it('sem o serviço, o texto fica na tela e o app não troca de notebook', async () => {
  const port = createPort({ saveNotebook: vi.fn(async () => { throw { code: 'offline', message: 'O serviço de dados não respondeu.' } }) })
  await openNotebook(port)
  type('Título do notebook', 'Não perca isto')
  await userEvent.click(screen.getByRole('button', { name: 'Outro' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('O que você escreveu continua aqui.')
  expect(screen.getByRole('textbox', { name: 'Título do notebook' })).toHaveValue('Não perca isto')
  expect(port.openNotebook).toHaveBeenCalledTimes(1)
})

it('escolhe o gráfico pelo tipo de resposta', () => {
  const named = (linhas: QueryResult['linhas']): QueryResult => ({ ...result, colunas: [{ nome: 'categoria', tipo: 'VARCHAR' }, { nome: 'ano', tipo: 'BIGINT' }, { nome: 'gastos', tipo: 'BIGINT' }], linhas })
  expect(model(result)).toMatchObject({ kind: 'columns', ticks: [0, 100, 200, 300, 400] })
  expect(model(named([['Casa', 2026, 3]]))).toMatchObject({ kind: 'bars', x: { nome: 'categoria' }, y: { nome: 'gastos' } })
  expect(model(named(Array.from({ length: 25 }, (_, at) => [String(at), 2026, at])))).toMatchObject({ hidden: 5 })
  expect(model({ ...result, linhas: Array.from({ length: 90 }, (_, at) => [at, 50 + at]) })).toMatchObject({ kind: 'line' })
  expect(model({ ...result, linhas: [[1, -50], [2, 80]] })!.ticks).toEqual([-50, 0, 50, 100])
  expect(model({ ...result, colunas: [{ nome: 'a', tipo: 'VARCHAR' }, { nome: 'b', tipo: 'VARCHAR' }] })).toBeUndefined()
  expect(model({ ...result, linhas: [[1, null]] })).toBeUndefined()
  const repeated = model(named([['Casa', 2026, 3], ['Lazer', 2026, 9], ['Casa', 2025, 8], [null, 2026, 1]]))!
  expect(repeated.points.map(({ label, value }) => [label, value])).toEqual([['Casa', 11], ['Lazer', 9], ['vazio', 1]])
  expect(repeated.summed).toBe(true)
  expect(model({ ...result, linhas: [[2, 5], [10, 1], [2, 5]] })!.points.map(({ value }) => value)).toEqual([10, 1])
})

const answer: Answer = { titulo: 'Quanto por mês no cartão?', leitura: 'Soma os gastos no cartão.', codigo: 'SELECT cartao', aviso: '', resultado: result, erro: null }
const question = () => screen.getByRole('textbox', { name: 'Pergunta para a IA' })
const askFor = (text: string) => userEvent.type(question(), text + '{Enter}')

it('a pergunta vira um bloco com o SQL à vista, o que foi contado e o resultado', async () => {
  const port = createPort({ ask: vi.fn(async () => answer) })
  await openNotebook(port)
  await askFor('e só no cartão?')
  const cell = await screen.findByRole('article', { name: 'Quanto por mês no cartão?' })
  expect(within(cell).getByRole('textbox', { name: 'SQL' })).toHaveValue('SELECT cartao')
  expect(cell).toHaveTextContent('O que foi contado: Soma os gastos no cartão.')
  expect(within(cell).getByRole('img', { name: /3 valores/ })).toBeVisible()
  expect(port.query).not.toHaveBeenCalledWith('SELECT cartao')
  expect(port.ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pergunta: 'e só no cartão?', anteriores: [{ titulo: 'Quanto por mês?', sql: 'SELECT mes' }] }), local.id)
  expect(question()).toHaveValue('')
  fireEvent.change(within(cell).getByRole('textbox', { name: 'SQL' }), { target: { value: 'SELECT outro' } })
  expect(cell).not.toHaveTextContent('O que foi contado')
})

it('um modelo de fora da rede nem aparece para escolher', async () => {
  await openNotebook(createPort({ ask: vi.fn(async () => answer) }))
  await userEvent.click(screen.getByRole('button', { name: 'Modelo do notebook' }))
  expect(screen.getAllByRole('menuitemradio')).toHaveLength(1)
})

it('SQL escrito na caixa roda sem passar pela IA', async () => {
  const port = createPort({ ask: vi.fn(async () => answer) })
  await openNotebook(port)
  await askFor('SELECT 42')
  await waitFor(() => expect(port.query).toHaveBeenLastCalledWith('SELECT 42'))
  expect(port.ask).not.toHaveBeenCalled()
})

it('quando o dado não existe, avisa e não cria bloco', async () => {
  await openNotebook(createPort({ ask: vi.fn(async () => ({ ...answer, codigo: '', aviso: 'Não há dados de sono.', resultado: null })) }))
  await askFor('Quanto dormi?')
  expect(await screen.findByRole('alert')).toHaveTextContent('Não há dados de sono.')
  expect(question()).toHaveValue('Quanto dormi?')
  expect(screen.getAllByRole('article')).toHaveLength(2)
})

it('pede uma mudança num bloco e dá para voltar à consulta anterior', async () => {
  const port = createPort({ ask: vi.fn(async () => answer) })
  await openNotebook(port)
  const cell = screen.getByRole('article', { name: 'Quanto por mês?' })
  await userEvent.click(within(cell).getByRole('button', { name: 'Mais opções do bloco' }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Pedir mudança à IA' }))
  await askFor('só no cartão')
  expect(port.ask).toHaveBeenCalledWith(expect.objectContaining({ codigo: 'SELECT mes', anteriores: [] }), local.id)
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'SQL' })).toHaveValue('SELECT cartao'))
  await userEvent.click(screen.getByRole('button', { name: 'Voltar à anterior' }))
  expect(screen.getByRole('textbox', { name: 'SQL' })).toHaveValue('SELECT mes')
  expect(screen.getByRole('article', { name: 'Quanto por mês?' })).toBeVisible()
})

it('corrige com a IA uma consulta que não roda', async () => {
  const port = createPort({ ask: vi.fn(async () => answer), query: vi.fn(async () => { throw { code: 'refused', message: 'coluna errada' } }) })
  await openNotebook(port)
  await userEvent.click(await screen.findByRole('button', { name: 'Corrigir com a IA' }))
  expect(port.ask).toHaveBeenCalledWith(expect.objectContaining({ codigo: 'SELECT mes', erro: 'coluna errada' }), local.id)
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'SQL' })).toHaveValue('SELECT cartao'))
  expect(screen.getByRole('article', { name: 'Quanto por mês?' })).toBeVisible()
})

it('parar devolve a pergunta, e a resposta atrasada é descartada', async () => {
  let reply!: (value: Answer) => void
  const port = createPort({ ask: vi.fn(() => new Promise<Answer>(resolve => { reply = resolve })), stopAsking: vi.fn(async () => {}) })
  await openNotebook(port)
  await askFor('Quanto gastei?')
  expect(screen.getByText('Escrevendo a consulta…')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Parar' }))
  expect(port.stopAsking).toHaveBeenCalledOnce()
  expect(port.ask).toHaveBeenCalledOnce()
  expect(question()).toHaveValue('Quanto gastei?')
  await act(async () => reply(answer))
  expect(screen.getAllByRole('article')).toHaveLength(2)
})

it('trocar de notebook para a IA e não leva a resposta para o outro', async () => {
  let reply!: (value: Answer) => void
  const port = createPort({ ask: vi.fn(() => new Promise<Answer>(resolve => { reply = resolve })), stopAsking: vi.fn(async () => {}) })
  await openNotebook(port)
  await askFor('Quanto gastei?')
  await userEvent.click(screen.getByRole('button', { name: 'Outro' }))
  await waitFor(() => expect(port.stopAsking).toHaveBeenCalledOnce())
  await act(async () => reply(answer))
  expect(screen.queryByText('Soma os gastos no cartão.')).toBeNull()
  expect(screen.getAllByRole('article')).toHaveLength(1)
})

it('num notebook novo, a resposta ocupa o bloco vazio e dá nome ao notebook', async () => {
  await open(createPort({ ask: vi.fn(async () => answer) }))
  await choose('Novo arquivo', 'Notebook')
  await screen.findByRole('textbox', { name: 'Título do notebook' })
  await askFor('gastos no cartão')
  await screen.findByRole('article', { name: 'Quanto por mês no cartão?' })
  expect(screen.getAllByRole('article')).toHaveLength(1)
  expect(screen.getByRole('textbox', { name: 'Título do notebook' })).toHaveValue('Quanto por mês no cartão')
})

const editor = (name: string) => screen.findByRole('textbox', { name })
async function openFile(port: WorkspacePort, name: string, onSaveQueue?: Parameters<typeof open>[1]) {
  await open(port, onSaveQueue)
  await userEvent.click(await screen.findByRole('button', { name }))
  return editor(name)
}

it('um arquivo SQL roda com Ctrl+Enter e avisa quando o resultado ficou velho', async () => {
  const port = createPort()
  const field = await openFile(port, 'por_mes.sql')
  expect(port.query).not.toHaveBeenCalled()
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
  expect(await screen.findByRole('img', { name: /3 valores/ })).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Tabela' }))
  expect(screen.getByRole('cell', { name: /350,50/ })).toBeVisible()
  type('por_mes.sql', 'SELECT novo')
  expect(screen.getByText(/O código mudou depois deste resultado/)).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Rodar' }))
  expect(port.query).toHaveBeenLastCalledWith('SELECT novo')
  await waitFor(() => expect(screen.queryByText(/O código mudou/)).toBeNull())
})

it('Python mostra o que imprimiu, a tabela e a linha do erro', async () => {
  const port = createPort()
  await openFile(port, 'dias.py')
  await userEvent.click(screen.getByRole('button', { name: 'Rodar' }))
  expect(await screen.findByText('oi')).toBeVisible()
  expect(screen.getByRole('img', { name: /3 valores/ })).toBeVisible()
  vi.mocked(port.runPython).mockResolvedValue({ ...result, colunas: [], linhas: [], saida: 'antes\n', erro: 'Linha 2: division by zero' })
  await userEvent.click(screen.getByRole('button', { name: 'Rodar' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Linha 2: division by zero')
  expect(screen.getByText('antes')).toBeVisible()
  expect(port.query).not.toHaveBeenCalled()
})

it('sem Python no serviço, nada oferece Python', async () => {
  const port = createPort()
  const index = await port.list()
  await open({ ...port, list: async () => ({ ...index, python: false }) })
  await screen.findByText('Pergunte aos seus dados')
  expect(screen.queryByRole('button', { name: 'Python' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Novo arquivo' }))
  expect(screen.queryByRole('menuitemradio', { name: 'Python' })).toBeNull()
})

it('cada aba guarda o seu texto e o seu resultado', async () => {
  const port = createPort()
  await openFile(port, 'por_mes.sql')
  await userEvent.click(screen.getByRole('button', { name: 'Rodar' }))
  await screen.findByRole('img', { name: /3 valores/ })
  type('por_mes.sql', 'SELECT meu')
  await userEvent.click(screen.getByRole('button', { name: 'dias.py' }))
  await editor('dias.py')
  expect(screen.queryByRole('img', { name: /3 valores/ })).toBeNull()
  await userEvent.click(screen.getByRole('tab', { name: 'por_mes.sql' }))
  expect(await editor('por_mes.sql')).toHaveValue('SELECT meu')
  expect(screen.getByRole('img', { name: /3 valores/ })).toBeVisible()
  expect(port.openFile).toHaveBeenCalledTimes(2)
})

it('fechar o app espera o arquivo ser guardado, e fechar a aba também', async () => {
  const port = createPort()
  let wait: (() => Promise<void> | undefined) | undefined
  await openFile(port, 'por_mes.sql', next => { wait = next })
  type('por_mes.sql', 'SELECT 1')
  await act(async () => { await wait!() })
  expect(port.saveFile).toHaveBeenCalledExactlyOnceWith('f1', { texto: 'SELECT 1', revisao: 1 })
  vi.mocked(port.saveFile).mockRejectedValue({ code: 'offline', message: 'O serviço de dados não respondeu.' })
  type('por_mes.sql', 'SELECT 2')
  await userEvent.click(screen.getByRole('button', { name: 'Fechar por_mes.sql' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('O que você escreveu continua aqui.')
  expect(await editor('por_mes.sql')).toHaveValue('SELECT 2')
})

it('arquivo mudado em outra janela: a minha versão vira uma cópia', async () => {
  const port = createPort({ saveFile: vi.fn(async () => { throw { code: 'conflict', message: '' } }) })
  await openFile(port, 'por_mes.sql')
  type('por_mes.sql', 'SELECT meu')
  await userEvent.click(await screen.findByRole('button', { name: 'Guardar a minha como cópia' }, { timeout: 3000 }))
  expect(port.createFile).toHaveBeenCalledWith({ nome: 'por_mes_copia', tipo: 'sql', texto: 'SELECT meu', pasta: null })
  expect(await editor('por_mes_copia.sql')).toHaveValue('SELECT meu')
  expect(screen.queryByRole('tab', { name: 'por_mes.sql' })).toBeNull()
})

it('um arquivo novo já espera o nome, e o nome vai para o serviço', async () => {
  const port = createPort()
  await open(port)
  await choose('Novo arquivo', 'Python')
  // The whole name comes selected, so typing replaces it.
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Nome do arquivo' })).toHaveFocus())
  await userEvent.keyboard('saldo.py{Enter}')
  expect(port.createFile).toHaveBeenCalledWith({ nome: 'sem_titulo', tipo: 'python', texto: '', pasta: null })
  expect(port.saveFile).toHaveBeenCalledWith('novo', { nome: 'saldo' })
  expect(await screen.findByRole('tab', { name: 'saldo.py' })).toBeVisible()
})

it('mover muda só a pasta, e apagar pede confirmação e fecha a aba', async () => {
  const port = createPort()
  await openFile(port, 'por_mes.sql')
  await choose('Opções de por_mes.sql', 'Mover para…')
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Finanças' }))
  expect(port.saveFile).toHaveBeenCalledExactlyOnceWith('f1', { pasta: 'p1' })
  await choose('Opções de por_mes.sql', 'Apagar')
  expect(port.deleteFile).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Apagar por_mes.sql de vez' }))
  expect(port.deleteFile).toHaveBeenCalledExactlyOnceWith('f1')
  await waitFor(() => expect(screen.queryByRole('tab', { name: 'por_mes.sql' })).toBeNull())
})

it('clicar numa tabela escreve o endereço dela no arquivo, do jeito de cada linguagem', async () => {
  await openFile(createPort(), 'dias.py')
  type('dias.py', '')
  await userEvent.click(screen.getByRole('button', { name: 'Tabelas' }))
  await userEvent.click(await screen.findByRole('button', { name: 'gastos' }))
  expect(await editor('dias.py')).toHaveValue('ailab.tabela("financas.dia_a_dia.gastos")')
})

const sayTo = async (words: string) => userEvent.type(screen.getByRole('textbox', { name: 'Pedido para a IA' }), `${words}{Enter}`)

it('a IA conversa sobre o arquivo, muda o código e desfaz uma mudança de cada vez', async () => {
  localStorage.clear()
  const written = (codigo: string, leitura: string) => ({ ...answer, codigo, leitura, resultado: { ...result, saida: '' } })
  const ask = vi.fn<NonNullable<WorkspacePort['ask']>>()
    .mockResolvedValueOnce({ ...answer, codigo: '', aviso: 'Ele mostra o número 1.', resultado: null })
    .mockResolvedValueOnce(written('print(2)', 'Mostra o 2.')).mockResolvedValueOnce(written('print(3)', 'Mostra o 3.'))
  const port = createPort({ ask })
  await openFile(port, 'dias.py')
  await userEvent.click(screen.getByRole('button', { name: 'Pedir à IA' }))
  await userEvent.click(screen.getByRole('button', { name: 'Explique o que este código faz' }))
  expect(await screen.findByText('Ele mostra o número 1.')).toBeVisible()
  expect(await editor('dias.py')).toHaveValue('print(1)')
  expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ linguagem: 'python', codigo: 'print(1)', conversa: [] }), local.id)

  await sayTo('mostre 2')
  expect(await screen.findByText('Mostra o 2.')).toBeVisible()
  expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ pergunta: 'mostre 2', conversa: [{ pedido: 'Explique o que este código faz', resposta: 'Ele mostra o número 1.' }] }), local.id)
  await sayTo('mostre 3')
  await waitFor(async () => expect(await editor('dias.py')).toHaveValue('print(3)'))
  expect(port.runPython).not.toHaveBeenCalled()

  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  expect(await editor('dias.py')).toHaveValue('print(2)')
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  expect(await editor('dias.py')).toHaveValue('print(1)')
  expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull()
})

it('mostra o resultado na conversa do assistente e abre em gráfico quando a pessoa pede', async () => {
  localStorage.clear()
  const resultado = { colunas: [{ nome: 'conta', tipo: 'VARCHAR' }, { nome: 'total', tipo: 'DOUBLE' }], linhas: [['Cartão', 10], ['Conta', 20]], cortado: false, usa: [] }
  await openFile(createPort({ ask: vi.fn(async () => ({ ...answer, titulo: 'Total por conta', codigo: 'SELECT 2', resultado })) }), 'por_mes.sql')
  await userEvent.click(screen.getByRole('button', { name: 'Pedir à IA' }))
  await sayTo('total por conta')
  expect(within(await screen.findByRole('figure', { name: 'Total por conta' })).getByRole('table')).toBeVisible()
  await sayTo('faz um gráfico')
  await waitFor(() => expect(screen.getAllByRole('figure', { name: 'Total por conta' })).toHaveLength(2))
  expect(within(screen.getAllByRole('figure', { name: 'Total por conta' })[1]).getByRole('img', { name: /2 valores/ })).toBeVisible()
})

it('parar ou falhar deixa tentar de novo, sem repetir o pedido na conversa', async () => {
  localStorage.clear()
  const ask = vi.fn<NonNullable<WorkspacePort['ask']>>().mockReturnValueOnce(new Promise(() => {})).mockRejectedValueOnce(new Error('caiu')).mockResolvedValueOnce({ ...answer, codigo: 'print(2)' })
  await openFile(createPort({ ask, stopAsking: vi.fn(async () => {}) }), 'dias.py')
  await userEvent.click(screen.getByRole('button', { name: 'Pedir à IA' }))
  await sayTo('só no cartão')
  await userEvent.click(screen.getByRole('button', { name: 'Parar' }))
  expect(await screen.findByText('Você parou a resposta.')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  await waitFor(() => expect(screen.queryByText('Você parou a resposta.')).toBeNull())
  await userEvent.click(await screen.findByRole('button', { name: 'Tentar de novo' }))
  await waitFor(async () => expect(await editor('dias.py')).toHaveValue('print(2)'))
  expect(screen.getAllByText('só no cartão')).toHaveLength(1)
})

it('corrigir com a IA abre a conversa, que continua aberta nos outros arquivos', async () => {
  localStorage.clear()
  const ask = vi.fn(async () => ({ ...answer, codigo: 'SELECT certo' }))
  await openFile(createPort({ ask, query: vi.fn(async () => { throw new Error('Coluna valo não existe') }) }), 'por_mes.sql')
  await userEvent.click(screen.getByRole('button', { name: 'Rodar' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Corrigir com a IA' }))
  expect(await screen.findByText('Corrija para rodar.')).toBeVisible()
  expect(ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ codigo: 'SELECT mes', erro: 'Coluna valo não existe' }), local.id)
  await userEvent.click(screen.getByRole('button', { name: 'dias.py' }))
  await editor('dias.py')
  expect(screen.getByRole('complementary', { name: 'Assistente' })).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Fechar o assistente' }))
  expect(screen.queryByRole('complementary', { name: 'Assistente' })).toBeNull()
})

it('a divisória anda com o teclado, para nos limites e é lembrada', async () => {
  localStorage.clear()
  await openFile(createPort(), 'por_mes.sql')
  const bar = screen.getByRole('separator')
  fireEvent.keyDown(bar, { key: 'ArrowDown' })
  expect(bar).toHaveAttribute('aria-valuenow', '50')
  for (let at = 0; at < 30; at++) fireEvent.keyDown(bar, { key: 'ArrowUp' })
  expect(bar).toHaveAttribute('aria-valuenow', '15')
  await userEvent.click(screen.getByRole('button', { name: 'dias.py' }))
  await editor('dias.py')
  expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow', '15')
})

it('separa as cores por linha, inclusive no que atravessa linhas', () => {
  expect(lines("SELECT 'a' -- fim\nFROM x", 'sql')).toEqual([
    [{ text: 'SELECT', kind: 'word' }, { text: ' ' }, { text: "'a'", kind: 'text' }, { text: ' ' }, { text: '-- fim', kind: 'comment' }], [{ text: 'FROM', kind: 'word' }, { text: ' x' }]])
  expect(lines('a = """um\ndois"""\n', 'python')).toEqual([[{ text: 'a = ' }, { text: '"""um', kind: 'text' }], [{ text: 'dois"""', kind: 'text' }], []])
})

it('apagar outro notebook pela lateral não mexe no que está aberto e ainda não foi salvo', async () => {
  const port = createPort()
  await openNotebook(port)
  type('Título do notebook', 'Não perca isto')
  await choose('Opções de Outro', 'Apagar')
  await userEvent.click(screen.getByRole('button', { name: 'Apagar Outro de vez' }))
  expect(port.deleteNotebook).toHaveBeenCalledExactlyOnceWith('n2')
  expect(screen.getByRole('textbox', { name: 'Título do notebook' })).toHaveValue('Não perca isto')
  await waitFor(() => expect(port.saveNotebook).toHaveBeenCalledWith('n1', expect.objectContaining({ titulo: 'Não perca isto' })), { timeout: 3000 })
})

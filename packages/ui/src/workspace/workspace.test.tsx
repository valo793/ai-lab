// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentWorkspace } from '../agent/AgentWorkspace'
import type { AgentPort } from '../agent/contract'
import type { DataPort } from '../data/contract'
import { model } from './chartModel'
import type { Notebook, QueryResult, WorkspacePort } from './contract'

const result: QueryResult = {
  colunas: [{ nome: 'mes', tipo: 'BIGINT' }, { nome: 'total_reais', tipo: 'DOUBLE', formato: 'reais' }],
  linhas: [[1, 100], [2, 350.5], [3, 200]], cortado: false,
  usa: [{ id: 'meu.gastos', nome: 'Gastos', tipo: 'conceito', fontes: [{ nome: 'Finanças', camada: 'Banco', tabelas: 3 }], regra: { pergunta: 'Conta em qual mês?', resposta: 'Mês da fatura', pendente: true } }],
}
const notebook: Notebook = { id: 'n1', pasta: 'p1', titulo: 'Para onde foi', descricao: 'Os meses mais caros.', revisao: 1, alterado_em: '2026-12-30T10:00:00Z', celulas: [
  { id: 'a', tipo: 'sql', titulo: 'Quanto por mês?', sql: 'SELECT mes', vista: 'grafico', recolhido: false },
  { id: 'b', tipo: 'texto', texto: 'O **mercado** pesou.' },
] }
const other: Notebook = { ...notebook, id: 'n2', pasta: null, titulo: 'Outro', celulas: [{ ...notebook.celulas[0], sql: 'SELECT outro' } as Notebook['celulas'][0]] }

function createPort(changes: Partial<WorkspacePort> = {}): WorkspacePort {
  let revision = 1
  return {
    list: vi.fn(async () => ({ pastas: [{ id: 'p1', nome: 'Finanças', descricao: '', pai: null }], notebooks: [notebook, other].map(({ id, pasta, titulo, descricao, alterado_em }) =>
      ({ id, pasta, titulo, descricao, alterado_em, usa: result.usa, perguntas: ['Quanto por mês?'] })) })),
    createFolder: vi.fn(async () => ({ id: 'p1' })), updateFolder: vi.fn(async () => ({})), deleteFolder: vi.fn(async () => ({})), deleteNotebook: vi.fn(async () => ({})),
    createNotebook: vi.fn(async input => ({ ...notebook, id: 'novo', pasta: null, descricao: '', celulas: [], ...input })),
    openNotebook: vi.fn(async id => id === 'n2' ? other : notebook),
    saveNotebook: vi.fn(async () => ({ revisao: ++revision, alterado_em: '2026-12-30T11:00:00Z' })),
    query: vi.fn(async () => result),
    ...changes,
  }
}
const agent = { subscribe: () => () => {} } as unknown as AgentPort
const data = { catalog: async () => ({ conceitos: [], fontes: [] }) } as unknown as DataPort
async function open(port: WorkspacePort, onSaveQueue?: (wait: () => Promise<void> | undefined) => void) {
  render(<AgentWorkspace port={agent} models={[]} selectRoot={async () => null} data={data} workspace={port} onSaveQueue={onSaveQueue} />)
  await userEvent.click(screen.getByRole('button', { name: 'Workspace' }))
}
async function openNotebook(port: WorkspacePort, onSaveQueue?: Parameters<typeof open>[1]) {
  await open(port, onSaveQueue)
  await userEvent.click(await screen.findByRole('button', { name: 'Finanças' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Abrir notebook' }))
  await screen.findByRole('textbox', { name: 'Título do notebook' })
}
const type = (label: string, value: string) => fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value } })

beforeEach(() => { vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })) })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('a pasta mostra o que cada notebook responde e de onde vêm os dados', async () => {
  const port = createPort()
  await open(port)
  await userEvent.click(await screen.findByRole('button', { name: 'Finanças' }))
  const about = await screen.findByRole('complementary', { name: 'Sobre Para onde foi' })
  expect(about).toHaveTextContent('FinançasBancoGastosConceitoEste notebook1 pergunta')
  expect(within(about).getByText('Quanto por mês?')).toBeVisible()
  expect(port.openNotebook).not.toHaveBeenCalled()
})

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

it('clicar duas vezes cria um notebook só, na pasta aberta e com o nome pronto para digitar', async () => {
  const port = createPort()
  await open(port)
  await userEvent.click(await screen.findByRole('button', { name: 'Finanças' }))
  await userEvent.dblClick(screen.getByRole('button', { name: 'Novo notebook' }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Título do notebook' })).toHaveFocus())
  expect(port.createNotebook).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pasta: 'p1' }))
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
  expect(await screen.findByRole('region', { name: 'Workspace' })).toBeVisible()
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
})

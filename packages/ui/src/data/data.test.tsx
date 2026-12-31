// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentWorkspace } from '../agent/AgentWorkspace'
import type { AgentPort } from '../agent/contract'
import { outdated } from '../workspace/useWorkspace'
import { readAt } from './format'
import type { DataCatalog, DataConcept, DataPort, DataTable, FileContent, Pipeline, StageFiles } from './contract'

const gastos = 'financas.dia_a_dia.gastos'
const transactions = 'aplicativo.banco.transactions'
const catalog: DataCatalog = { catalogos: [
  { id: 'financas', esquemas: [{ id: 'dia_a_dia', descricao: '', tabelas: [
    { id: gastos, nome: 'Gastos', descricao: '', tipo: 'conceito', pendente: true },
    { id: 'financas.dia_a_dia.receitas', nome: 'Receitas', descricao: '', tipo: 'conceito', pendente: false }] }] },
  { id: 'aplicativo', esquemas: [
    { id: 'banco', descricao: '', tabelas: [{ id: transactions, nome: 'transactions', descricao: 'Lançamentos.', tipo: 'tabela', pendente: false }] },
    { id: 'bronze', descricao: '', erro: 'Não foi possível abrir esta camada.', tabelas: [] }] },
] }
const linhagem: DataTable['linhagem'] = [
  [{ id: transactions, nome: 'transactions', descricao: '', tipo: 'tabela', linhas: 1 }],
  [{ id: gastos, nome: 'Gastos', descricao: '', tipo: 'conceito', linhas: 1381 }],
]
const spending: DataConcept = {
  id: gastos, nome: 'Gastos', descricao: 'Dinheiro que saiu.', tipo: 'conceito', linhas: 1381, periodo: { de: '2026-01-01', ate: '2027-01-28' },
  campos: [
    { nome: 'dia', tipo: 'DATE', descricao: 'Dia do gasto', exemplo: '2026-12-23' },
    { nome: 'ano', tipo: 'BIGINT', descricao: 'Ano', exemplo: 2026 },
    { nome: 'valor_reais', tipo: 'DOUBLE', descricao: 'Quanto custou', formato: 'reais', exemplo: 1153.8 },
    { nome: 'categoria', tipo: 'VARCHAR', descricao: '', exemplo: null },
  ],
  amostra: [['2026-12-23', 2026, 1153.8, null]], sql: 'SELECT 1', entra: ['Compras confirmadas'], fora: [{ texto: 'Apagados', linhas: 17 }],
  linhagem, notebooks: [{ id: 'n1', nome: 'Fechamento', descricao: '' }], arquivos: [{ id: 'f1', nome: 'por_dia', tipo: 'python' }],
  decisao: { pergunta: 'Conta em qual mês?', em_uso: 'fatura', decidida: false, opcoes: [
    { id: 'compra', nome: 'Mês da compra', exemplo: 'Conta em setembro.' }, { id: 'fatura', nome: 'Mês da fatura', exemplo: 'Conta em outubro.' }] },
}
const table: DataTable = { id: transactions, nome: 'transactions', descricao: 'Lançamentos.', tipo: 'tabela', linhas: 1,
  campos: [{ nome: 'id', tipo: 'INTEGER', descricao: 'Número', exemplo: 1 }], amostra: [[1]], linhagem, notebooks: [], arquivos: [] }

const pipeline: Pipeline = { id: 'aplicativo', nome: 'Cargas', descricao: 'Do e-mail ao banco.', etapas: [
  { id: 'bronze', nome: 'Bronze', descricao: 'Como chegou.', tabelas: [{ id: transactions, nome: 'transactions', linhas: 1 }] },
  { id: 'gold', nome: 'Gold', descricao: 'Pronto.', tabelas: [] }] }
const file = { nome: 'ab12', caminho: 'ab/ab12', titulo: 'extrato.csv', tamanho: 2048, alterado_em: '2026-12-30T12:00:00Z' }
const agent = { subscribe: () => () => {} } as unknown as AgentPort
const createPort = (changes: Partial<DataPort> = {}): DataPort => ({
  catalog: vi.fn(async () => catalog),
  item: vi.fn(async id => id === transactions ? table : { ...spending, id }),
  pipelines: vi.fn(async () => [pipeline]),
  files: vi.fn(async (_, stage) => ({ pasta: `/dados/${stage}`, itens: stage === 'bronze' ? [file] : [], cortado: false })),
  file: vi.fn(async () => ({ ...file, formato: 'csv' as const, colunas: [{ nome: 'dia', tipo: 'VARCHAR' }], linhas: [['01/12/2026']], cortado: false })),
  decide: vi.fn(async (_, option) => ({ ...spending, decisao: { ...spending.decisao!, em_uso: option, decidida: true } })),
  ...changes,
})
const open = (data?: DataPort) => render(<AgentWorkspace port={agent} models={[]} selectRoot={async () => null} data={data} />)
const pane = () => screen.getByRole('region', { name: 'Catálogo' })

beforeEach(() => { vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('sem o serviço de dados, o app continua só com as conversas', () => {
  open()
  expect(screen.queryByRole('navigation', { name: 'Áreas' })).toBeNull()
})

it('abre o primeiro conceito, com valores em português, e não lê nada antes disso', async () => {
  const port = createPort()
  open(port)
  expect(port.catalog).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Catálogo' }))
  expect(await screen.findByText('1.381 linhas entre 1º de janeiro de 2026 e 28 de janeiro de 2027')).toBeVisible()
  const text = pane().textContent!
  expect(text).toContain('23/12/2026')
  expect(text).toMatch(/R\$\s1\.153,80/)
  expect(text).toContain('vazio')
  expect(within(pane()).getByRole('cell', { name: '2026' })).toBeVisible()
  await userEvent.click(screen.getByRole('tab', { name: 'Colunas' }))
  expect(pane()).toHaveTextContent('Sem descrição')
})

it('decidir tira a pergunta da tela e o aviso da árvore, e dá para mudar depois', async () => {
  const port = createPort()
  open(port)
  await userEvent.click(screen.getByRole('button', { name: 'Catálogo' }))
  await userEvent.click(await screen.findByRole('button', { name: /Mês da compra/ }))
  expect(port.decide).toHaveBeenCalledWith(gastos, 'compra')
  expect(await screen.findByRole('button', { name: 'Mudar' })).toBeVisible()
  expect(screen.queryByRole('img', { name: 'Espera uma decisão sua' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Mudar' }))
  expect(screen.getByRole('button', { name: /Mês da fatura/ })).toBeVisible()
})

it('se a decisão não for guardada, avisa e mantém a pergunta aberta', async () => {
  open(createPort({ decide: async () => { throw { message: 'Não foi possível guardar a decisão.' } } }))
  await userEvent.click(screen.getByRole('button', { name: 'Catálogo' }))
  await userEvent.click(await screen.findByRole('button', { name: /Mês da compra/ }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível guardar a decisão.')
  expect(screen.getByRole('heading', { name: 'Conta em qual mês?' })).toBeVisible()
  expect(screen.getByRole('img', { name: 'Espera uma decisão sua' })).toBeVisible()
})

it('a linhagem leva da tabela pronta à origem, e volta', async () => {
  open(createPort())
  await userEvent.click(screen.getByRole('button', { name: 'Catálogo' }))
  await userEvent.click(await screen.findByRole('tab', { name: 'Linhagem' }))
  expect(within(pane()).getByRole('list', { name: 'Linhagem' })).toHaveTextContent('transactionsbanco1 linhaGastosdia_a_dia1.381 linhas')
  expect(pane()).toHaveTextContent('Usada emPYpor_dia.pyFechamento')
  await userEvent.click(within(pane()).getByRole('button', { name: /transactions/ }))
  expect(await screen.findByRole('heading', { name: 'transactions', level: 1 })).toBeVisible()
  await userEvent.click(screen.getByRole('tab', { name: 'Linhagem' }))
  await userEvent.click(within(pane()).getByRole('button', { name: /^Gastos/ }))
  expect(await screen.findByRole('heading', { name: 'Gastos', level: 1 })).toBeVisible()
})

it('a busca acha tabelas em schemas fechados, e o schema quebrado diz o motivo', async () => {
  open(createPort())
  await userEvent.click(screen.getByRole('button', { name: 'Catálogo' }))
  await userEvent.click(await screen.findByRole('button', { name: /^aplicativo/ }))
  await userEvent.click(screen.getByRole('button', { name: /^bronze/ }))
  expect(screen.getByText('Não foi possível abrir esta camada.')).toBeVisible()
  await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar tabelas' }), 'trans')
  expect(screen.getByRole('button', { name: 'transactions' })).toBeVisible()
  expect(screen.queryByRole('button', { name: 'receitas' })).toBeNull()
})

it('com o serviço fora do ar, explica e deixa tentar de novo', async () => {
  let up = false
  open(createPort({ catalog: async () => { if (!up) throw { message: 'Serviço de dados indisponível' }; return catalog } }))
  await userEvent.click(screen.getByRole('button', { name: 'Catálogo' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Serviço de dados indisponível')
  up = true
  await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  expect(await screen.findByRole('heading', { name: 'Gastos', level: 1 })).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('uma resposta atrasada não troca o item que a pessoa abriu depois', async () => {
  let answer!: (concept: DataConcept) => void
  const late = new Promise<DataConcept>(done => { answer = done })
  open(createPort({ item: id => id === gastos ? late : Promise.resolve({ ...spending, id, nome: 'Receitas' }) }))
  await userEvent.click(screen.getByRole('button', { name: 'Catálogo' }))
  await userEvent.click(await screen.findByRole('button', { name: 'receitas' }))
  answer(spending)
  expect(await screen.findByRole('heading', { name: 'Receitas', level: 1 })).toBeVisible()
})

it('o rascunho da conversa continua lá depois de olhar os dados', async () => {
  open(createPort())
  await userEvent.type(screen.getByRole('textbox', { name: 'Tarefa' }), 'meu rascunho')
  await userEvent.click(screen.getByRole('button', { name: 'Catálogo' }))
  expect(screen.queryByRole('textbox', { name: 'Tarefa' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Conversas' }))
  expect(screen.getByRole('textbox', { name: 'Tarefa' })).toHaveValue('meu rascunho')
})

it('diz de quando são os dados e avisa quando param de chegar', async () => {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  open(createPort({ item: async id => id === gastos ? { ...spending, atualizado_em: ago(300) } : { ...table, id, nome: 'Receitas', atualizado_em: ago(3000), parada: true } }))
  await userEvent.click(screen.getByRole('button', { name: 'Catálogo' }))
  expect(await screen.findByText(/· atualizada (?:hoje|ontem), /)).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'receitas' }))
  expect(await screen.findByText(/^Não foi possível ler a fonte agora\. Estes dados são de /)).toBeVisible()
})

it('com um serviço antigo, diz o que falta atualizar', async () => {
  open(createPort({ catalog: async () => ({ conceitos: [], fontes: [] }) as unknown as DataCatalog }))
  await userEvent.click(screen.getByRole('button', { name: 'Catálogo' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(outdated)
})

it('escreve o dia da cópia como se fala', () => {
  const now = new Date(2026, 11, 30, 0, 20)
  expect(readAt(new Date(2026, 11, 30, 0, 10).toISOString(), now)).toBe('hoje, 00:10')
  expect(readAt(new Date(2026, 11, 29, 23, 50).toISOString(), now)).toBe('ontem, 23:50')
  expect(readAt(new Date(2026, 11, 2, 9, 5).toISOString(), now)).toBe('2 de dezembro, 09:05')
})

it('sem nenhuma fonte, explica e deixa conferir de novo', async () => {
  const port = createPort({ catalog: vi.fn(async () => ({ catalogos: [] })) })
  open(port)
  await userEvent.click(screen.getByRole('button', { name: 'Catálogo' }))
  expect(await screen.findByRole('heading', { name: 'Nenhum dado chegou ainda' })).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Ver de novo' }))
  expect(port.catalog).toHaveBeenCalledTimes(2)
})

it('voltar à área lê os dados de novo', async () => {
  const port = createPort()
  open(port)
  await userEvent.click(screen.getByRole('button', { name: 'Catálogo' }))
  await screen.findByText(/1\.381 linhas entre/)
  await userEvent.click(screen.getByRole('button', { name: 'Conversas' }))
  await userEvent.click(screen.getByRole('button', { name: 'Catálogo' }))
  expect(port.catalog).toHaveBeenCalledTimes(2)
})

const openPipeline = async (changes: Partial<DataPort> = {}) => {
  const port = createPort(changes)
  open(port)
  expect(port.pipelines).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Pipeline' }))
  return port
}

it('mostra os arquivos de cada etapa com o nome conhecido, abre um deles e volta', async () => {
  const port = await openPipeline()
  const row = await screen.findByRole('button', { name: /extrato\.csv.*2 KB/ })
  expect(screen.getByText('/dados/bronze')).toBeVisible()
  await userEvent.click(row)
  expect(await screen.findByRole('cell', { name: '01/12/2026' })).toBeVisible()
  expect(port.file).toHaveBeenCalledWith('aplicativo', 'bronze', 'ab/ab12')
  expect(screen.getByText('ab/ab12')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Bronze' }))
  await userEvent.click(screen.getByRole('button', { name: /^Gold/ }))
  expect(await screen.findByText('Nenhum arquivo nesta etapa.')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: /^Bronze/ }))
  await userEvent.click(await screen.findByRole('button', { name: new RegExp(transactions) }))
  expect(await within(pane()).findByRole('heading', { name: 'transactions' })).toBeVisible()
})

it('a resposta atrasada de uma etapa não entra no lugar da que está na tela', async () => {
  let answer!: (files: StageFiles) => void
  const slow = new Promise<StageFiles>(resolve => { answer = resolve })
  await openPipeline({ files: async (_, stage) => stage === 'bronze' ? slow : { pasta: '/dados/gold', itens: [], cortado: false } })
  await userEvent.click(await screen.findByRole('button', { name: /^Gold/ }))
  answer({ pasta: '/dados/bronze', itens: [file], cortado: false })
  expect(await screen.findByText('/dados/gold')).toBeVisible()
  expect(screen.queryByText('/dados/bronze')).toBeNull()
})

it('diz quando o arquivo não abre aqui, quando a fonte falha e quando o serviço é antigo', async () => {
  const file = vi.fn<DataPort['file']>().mockRejectedValueOnce({ message: 'A ponte desta fonte não está conectada.' })
    .mockResolvedValueOnce({ nome: 'ab12', tamanho: 1, alterado_em: '2026-12-30T12:00:00Z', grande: true } satisfies FileContent)
  await openPipeline({ file })
  await userEvent.click(await screen.findByRole('button', { name: /extrato/ }))
  expect(await screen.findByText('A ponte desta fonte não está conectada.')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  expect(await screen.findByText('Este arquivo é grande demais para abrir aqui.')).toBeVisible()
  cleanup()
  await openPipeline({ pipelines: vi.fn(async () => { throw { code: 'not_found' } }) })
  expect(await screen.findByText(outdated)).toBeVisible()
})

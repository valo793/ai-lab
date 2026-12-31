// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentWorkspace } from '../agent/AgentWorkspace'
import type { AgentPort } from '../agent/contract'
import type { ConceptDraft, DataItem, DataPort, Ontology, OntologyPort } from './contract'

const at = '2026-12-31T12:00:00Z'
const table = (id: string, columns: string[]): DataItem => ({ id, nome: id.split('.')[2], descricao: '', tipo: 'tabela', linhas: 9, linhagem: [], notebooks: [], arquivos: [],
  campos: columns.map(nome => ({ nome, tipo: 'VARCHAR', descricao: '', exemplo: 'a' })), amostra: [columns.map(() => 'a')] })
const tables = [table('loja.banco.vendas', ['codigo', 'id', 'cliente_id', 'valor']), table('loja.banco.clientes', ['codigo', 'nome'])]
const concept = (id: string, nome: string, base: string, more: Partial<ConceptDraft> = {}): ConceptDraft => {
  const campos = tables.find(item => item.id === base)!.campos.map(({ nome }) => ({ coluna: nome, nome, descricao: '' }))
  return { id, nome, descricao: '', base, chave: campos[0].coluna, campos, filtros: [], ligacoes: [], x: 40, y: 40, ...more }
}
const shop = (...conceitos: ConceptDraft[]) => ({ id: 'loja', nome: 'Loja', descricao: '', revisao: 1, alterado_em: at, conceitos })

/** The service in memory: enough to see what the screen asks for. */
function service(...first: ReturnType<typeof shop>[]) {
  let all = first
  const read = (doc: ReturnType<typeof shop>): Ontology => ({ ...doc, conceitos: doc.conceitos.map(item => ({ ...item, endereco: `ontologia.${doc.id}.${item.id}`, erro: null, linhas: 9, repetidas: 0,
    ligacoes: item.ligacoes.map(link => ({ ...link, preenchidas: 9, encontradas: 7 })) })) })
  const ontologies: OntologyPort = {
    list: vi.fn(async () => all.map(read)),
    create: vi.fn(async nome => { const made = { ...shop(), id: nome.toLowerCase(), nome }; all = [...all, made]; return read(made) }),
    save: vi.fn(async (id, { revisao, ...input }) => {
      const old = all.find(item => item.id === id)!
      if (old.revisao !== revisao) throw { code: 'conflict', message: 'mudou' }
      const made = { ...old, ...input, revisao: revisao + 1 }
      all = all.map(item => item.id === id ? made : item)
      return read(made)
    }),
    remove: vi.fn(async id => { all = all.filter(item => item.id !== id) }),
  }
  const item = vi.fn(async (id: string) => tables.find(table => table.id === id) ?? { ...tables[0], id })
  const data = { ontologies, item, pipelines: async () => [], lab: { list: async () => [] }, catalog: async () => ({ catalogos: [
    { id: 'ontologia', esquemas: [{ id: 'loja', descricao: '', tabelas: [] }] },
    { id: 'loja', esquemas: [{ id: 'banco', descricao: '', tabelas: tables.map(({ id, nome }) => ({ id, nome, descricao: '', tipo: 'tabela', pendente: false })) }] }] }) } as unknown as DataPort
  return { data, ontologies, now: () => all }
}
async function open(data: DataPort) {
  const saves = vi.fn()
  render(<AgentWorkspace port={{ subscribe: () => () => {} } as unknown as AgentPort} models={[]} selectRoot={async () => null} data={data} onSaveQueue={saves} />)
  await userEvent.click(screen.getByRole('button', { name: 'Ontologia' }))
  return () => saves.mock.lastCall![0]() as Promise<void> | undefined
}
const button = (name: string | RegExp) => screen.findByRole('button', { name })
const press = async (name: string | RegExp) => userEvent.click(await button(name))
const card = async (name: string) => within(await screen.findByRole('list', { name: 'Conceitos' })).getByRole('button', { name: new RegExp(`^${name}`) })
const pick = async (menu: string, option: string) => { await press(menu); await userEvent.click(await screen.findByRole('menuitemradio', { name: option })) }

beforeEach(() => { vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('cria a ontologia e um conceito a partir de uma tabela, com o endereço tirado do nome', async () => {
  const { data, now } = service()
  const saves = await open(data)
  await userEvent.type(await screen.findByRole('textbox', { name: 'Nome' }), 'Loja')
  await press('Criar ontologia')
  await press('Novo conceito')
  const panel = await screen.findByRole('dialog', { name: 'Novo conceito' })
  expect(within(panel).queryByRole('button', { name: /^ontologia/ })).toBeNull()
  await userEvent.click(within(panel).getByRole('button', { name: 'vendas' }))
  const name = await within(panel).findByRole('textbox')
  expect(name).toHaveValue('Vendas')
  await userEvent.clear(name)
  await userEvent.type(name, 'Venda à vista')
  await userEvent.click(within(panel).getByRole('button', { name: 'Criar' }))
  await saves()
  expect(now()[0].conceitos).toMatchObject([{ id: 'venda_a_vista', nome: 'Venda à vista', base: 'loja.banco.vendas', chave: 'id', campos: [{ coluna: 'codigo' }, { coluna: 'id' }, { coluna: 'cliente_id' }, { coluna: 'valor' }] }])
  expect(await card('Venda à vista')).toHaveAttribute('aria-pressed', 'true')
})

it('liga dois conceitos, adivinha a coluna e diz quantas linhas não encontram o par', async () => {
  const { data, now } = service(shop(concept('venda', 'Venda', 'loja.banco.vendas'), concept('cliente', 'Cliente', 'loja.banco.clientes', { x: 340 })))
  const saves = await open(data)
  await userEvent.click(await card('Venda'))
  await userEvent.click(screen.getByRole('tab', { name: 'Ligações' }))
  await pick('Nova ligação', 'Cliente')
  await userEvent.type(screen.getByRole('textbox', { name: 'Como se liga' }), 'foi feita por{Enter}')
  await saves()
  expect(now()[0].conceitos[0].ligacoes).toMatchObject([{ nome: 'foi feita por', coluna: 'cliente_id', alvo: 'cliente' }])
  expect(await screen.findByText('2 linhas não acham Cliente')).toBeVisible()

  await userEvent.click(await card('Cliente'))
  await userEvent.click(screen.getByRole('tab', { name: 'Ligações' }))
  expect(await button('Venda foi feita por Cliente')).toBeVisible()
  await pick('Opções de Cliente', 'Apagar conceito')
  await press('Apagar conceito')
  await saves()
  expect(now()[0].conceitos).toMatchObject([{ id: 'venda', ligacoes: [] }])
})

it('escolhe colunas e filtros, sem mandar um filtro pela metade', async () => {
  const { data, ontologies, now } = service(shop(concept('venda', 'Venda', 'loja.banco.vendas')))
  const saves = await open(data)
  await userEvent.click(await card('Venda'))
  expect(await screen.findByRole('checkbox', { name: 'Usar codigo' })).toBeDisabled()
  await userEvent.click(screen.getByRole('checkbox', { name: 'Usar cliente_id' }))
  const name = screen.getByRole('textbox', { name: 'Nome de valor' })
  await userEvent.clear(name)
  await userEvent.type(name, 'Valor pago{Enter}')
  await userEvent.click(screen.getByRole('tab', { name: 'Filtros' }))
  await press('Filtro')
  await saves()
  expect(now()[0].conceitos[0]).toMatchObject({ campos: [{ coluna: 'codigo' }, { coluna: 'id' }, { coluna: 'valor', nome: 'valor_pago' }], filtros: [] })
  await userEvent.type(screen.getByRole('combobox', { name: 'Valor' }), 'x{Enter}')
  await saves()
  expect(now()[0].conceitos[0].filtros).toEqual([{ coluna: 'codigo', operador: 'igual', valor: 'x' }])
  expect(vi.mocked(ontologies.save).mock.calls.map(([, input]) => input.revisao)).toEqual([1, 2])
})

it('arrastar move o cartão sem abrir o conceito', async () => {
  const { data, now } = service(shop(concept('venda', 'Venda', 'loja.banco.vendas')))
  const saves = await open(data)
  const item = await card('Venda')
  item.setPointerCapture = () => {}
  fireEvent.pointerDown(item, { clientX: 50, clientY: 50 })
  fireEvent.pointerMove(item, { clientX: 150, clientY: 90 })
  fireEvent.lostPointerCapture(item)
  fireEvent.click(item)
  await saves()
  expect(now()[0].conceitos[0]).toMatchObject({ x: 140, y: 80 })
  expect(item).toHaveAttribute('aria-pressed', 'false')
})

it('mostra como ficou quando outra janela guardou antes', async () => {
  const { data, ontologies } = service(shop(concept('venda', 'Venda', 'loja.banco.vendas')))
  const saves = await open(data)
  await userEvent.click(await card('Venda'))
  await ontologies.save('loja', { revisao: 1, nome: 'Loja nova' })
  await userEvent.type(screen.getByRole('textbox', { name: 'Descrição do conceito' }), 'Uma venda{Enter}')
  await saves()
  expect(await screen.findByRole('heading', { name: 'Loja nova' })).toBeVisible()
  expect(screen.getByRole('alert')).toHaveTextContent('mudou em outra janela')
})

it('avisa quando o serviço ainda não tem ontologias', async () => {
  const { data, ontologies } = service()
  vi.mocked(ontologies.list).mockRejectedValue({ code: 'not_found', message: 'Rota não encontrada.' })
  await open(data)
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('versão anterior'))
})

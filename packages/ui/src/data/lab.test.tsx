// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentWorkspace } from '../agent/AgentWorkspace'
import type { AgentPort } from '../agent/contract'
import type { CodeFile, WorkspacePort } from '../workspace/contract'
import type { DataPort, LabPipeline, LabPort, LabRun, LabStepDraft } from './contract'
import { tableFrom } from './LabPane'

const at = '2026-12-31T12:00:00Z'
/** The service in memory: enough to see what the screen asks for. */
function service(first: LabPipeline[] = [], start: CodeFile[] = []) {
  let pipelines = first
  let files = start
  let next = 0
  const find = (id: string) => pipelines.find(item => item.id === id)!
  const lab: LabPort = {
    list: vi.fn(async () => pipelines.map(item => ({ ...item, passos: item.passos.map(step => ({ ...step, nome: files.find(({ id }) => id === step.arquivo)?.nome ?? step.nome })) }))),
    create: vi.fn(async nome => { const made: LabPipeline = { id: `p${++next}`, nome, pasta: 'pasta', horario: null, passos: [], revisao: 1, alterado_em: at, rodando: false, proxima: null, ultima: null }; pipelines = [...pipelines, made]; return made }),
    save: vi.fn(async (id, { revisao, passos, ...input }) => {
      const old = find(id)
      if (old.revisao !== revisao) throw { code: 'conflict', message: 'mudou' }
      const made = { ...old, ...input, revisao: revisao + 1, passos: passos?.map((step: LabStepDraft) => { const file = files.find(({ id }) => id === step.arquivo)!; return { ...step, id: step.id ?? `s${++next}`, nome: file.nome, tipo: file.tipo } }) ?? old.passos }
      pipelines = pipelines.map(item => item.id === id ? made : item)
      return made
    }),
    remove: vi.fn(async id => { pipelines = pipelines.filter(item => item.id !== id) }),
    run: vi.fn(async () => ({ id: 'r' })), runs: vi.fn(async id => [find(id).ultima].filter(run => run !== null)),
  }
  const workspace = {
    list: vi.fn(async () => ({ pastas: [], notebooks: [], arquivos: files, python: true })),
    createFile: vi.fn(async (input: Pick<CodeFile, 'nome' | 'tipo' | 'texto' | 'pasta'>) => { const file = { ...input, id: `f${++next}`, revisao: 1, alterado_em: at }; files = [...files, file]; return file }),
    openFile: vi.fn(async (id: string) => files.find(file => file.id === id)!),
    saveFile: vi.fn(async (id: string, input: Partial<CodeFile>) => { files = files.map(file => file.id === id ? { ...file, ...input } : file); return { revisao: 2, alterado_em: at } }),
    query: vi.fn(async () => ({ colunas: [{ nome: 'total', tipo: 'BIGINT' }], linhas: [[7]], cortado: false, usa: [] })),
  } as unknown as WorkspacePort
  const data = { pipelines: async () => [], catalog: async () => ({ catalogos: [] }), item: vi.fn(async () => { throw { message: 'x' } }), lab } as unknown as DataPort
  return { lab, workspace, data }
}
const file = (id: string, nome: string, texto: string, tipo: CodeFile['tipo'] = 'sql'): CodeFile => ({ id, nome, tipo, texto, pasta: null, revisao: 1, alterado_em: at })
const step = (id: string, nome: string, esquema: 'silver' | 'gold') => ({ id, arquivo: `f-${id}`, nome, tipo: 'sql' as const, esquema, tabela: nome })
const ready: LabPipeline = { id: 'resumo', nome: 'Resumo', pasta: null, horario: null, revisao: 4, alterado_em: at, rodando: false, proxima: null, ultima: null,
  passos: [step('a', 'limpos', 'silver'), step('b', 'por_mes', 'gold')] }
const files = [file('f-a', 'limpos', 'SELECT 1'), file('f-b', 'por_mes', 'SELECT * FROM lab.silver.limpos')]
const failed: LabRun = { id: 'r1', inicio: at, fim: '2026-12-31T12:00:05Z', situacao: 'falhou', origem: 'horario', passos: [
  { passo: 'a', nome: 'limpos', tabela: 'lab.silver.limpos', situacao: 'certo', inicio: at, fim: at, linhas: 12, erro: null, saida: null },
  { passo: 'b', nome: 'por_mes', tabela: 'lab.gold.por_mes', situacao: 'falhou', inicio: at, fim: at, linhas: null, erro: 'coluna mess não existe', saida: null }] }

async function open({ data, workspace }: ReturnType<typeof service>) {
  render(<AgentWorkspace port={{ subscribe: () => () => {} } as unknown as AgentPort} models={[]} selectRoot={async () => null} data={data} workspace={workspace} />)
  await userEvent.click(screen.getByRole('button', { name: 'Pipeline' }))
}
const steps = () => screen.getByRole('list', { name: 'Passos' })
const pick = async (menu: string | RegExp, item: string) => {
  await userEvent.click(await screen.findByRole('button', { name: menu }))
  await userEvent.click(await screen.findByRole('option', { name: item }).catch(() => screen.getByRole('menuitemradio', { name: item })))
}

beforeEach(() => { vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('o nome vira um nome de tabela que o catálogo aceita', () => {
  expect([' Gastos do Mês! ', '2026', '…'].map(tableFrom)).toEqual(['gastos_do_mes', 't_2026', 'tabela'])
})

it('cria a pipeline pelo nome e pelo primeiro passo, e a tabela segue o nome do passo', async () => {
  const all = service()
  await open(all)
  await userEvent.click(await screen.findByRole('button', { name: 'Nova pipeline' }))
  await waitFor(() => expect(screen.getByRole('button', { name: /^SQL/ })).toBeEnabled())
  await userEvent.click(screen.getByRole('button', { name: /^SQL/ }))
  expect(screen.getByRole('alert')).toHaveTextContent('Dê um nome primeiro.')
  expect(all.lab.create).not.toHaveBeenCalled()
  await userEvent.type(screen.getByRole('textbox', { name: 'Nome' }), 'Resumo do mês')
  await userEvent.click(screen.getByRole('button', { name: /^SQL/ }))
  const name = await screen.findByRole('textbox', { name: 'Nome do passo' })
  await userEvent.clear(name)
  await userEvent.type(name, 'Gastos limpos{Enter}')
  expect(await within(steps()).findByRole('button', { name: /Gastos limpos\s*lab\.silver\.gastos_limpos/ })).toBeVisible()
  expect(all.workspace.createFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tipo: 'sql', pasta: 'pasta' }))
  expect(screen.queryByRole('tablist', { name: 'Arquivos abertos' })).toBeNull()
})

it('um passo novo entra no fim, uma camada acima, já lendo a tabela do anterior', async () => {
  const all = service([ready], files)
  await open(all)
  await pick('Novo passo', 'SQL')
  await waitFor(() => expect(all.lab.save).toHaveBeenLastCalledWith('resumo', { revisao: 4, passos: [
    { id: 'a', arquivo: 'f-a', esquema: 'silver', tabela: 'limpos' }, { id: 'b', arquivo: 'f-b', esquema: 'gold', tabela: 'por_mes' },
    { arquivo: expect.any(String), esquema: 'gold', tabela: 'passo_3' }] }))
  expect(all.workspace.createFile).toHaveBeenCalledWith(expect.objectContaining({ texto: 'SELECT *\nFROM lab.gold.por_mes' }))
})

it('testar mostra o resultado sem rodar a pipeline, e rodar tudo guarda antes o que foi escrito', async () => {
  const all = service([ready], files)
  await open(all)
  const code = await screen.findByRole('textbox', { name: 'limpos.sql' })
  await userEvent.click(screen.getByRole('button', { name: 'Testar passo' }))
  expect(await screen.findByRole('cell', { name: '7' })).toBeVisible()
  expect(all.lab.run).not.toHaveBeenCalled()
  fireEvent.change(code, { target: { value: 'SELECT 2' } })
  await userEvent.click(screen.getByRole('button', { name: 'Rodar tudo' }))
  await waitFor(() => expect(all.lab.run).toHaveBeenCalledWith('resumo'))
  expect(screen.queryByRole('cell', { name: '7' })).toBeNull()
  expect(vi.mocked(all.workspace.saveFile).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(all.lab.run).mock.invocationCallOrder[0])
})

it('a altura dos passos é a que cabe neles até a pessoa mudar, e fica guardada', async () => {
  const all = service([ready], files)
  await open(all)
  const bar = () => screen.getByRole('separator', { name: 'Dividir passos e código' })
  await screen.findByRole('textbox', { name: 'limpos.sql' })
  expect(bar()).not.toHaveAttribute('aria-valuenow')
  for (let at = 0; at < 6; at++) fireEvent.keyDown(bar(), { key: 'ArrowDown' })
  expect(bar()).toHaveAttribute('aria-valuenow', '35')
  cleanup()
  await open(all)
  expect(bar()).toHaveAttribute('aria-valuenow', '35')
  expect(await screen.findByRole('separator', { name: 'Dividir código e resultado' })).toHaveAttribute('aria-valuenow', '46')
  fireEvent.doubleClick(bar())
  expect(bar()).not.toHaveAttribute('aria-valuenow')
})

it('muda a tabela de destino, com o aviso do que sai do catálogo', async () => {
  const all = service([ready], files)
  await open(all)
  await userEvent.click(await screen.findByRole('button', { name: 'Tabela: lab.silver.limpos' }))
  await userEvent.click(screen.getByRole('button', { name: 'bronze' }))
  expect(screen.getByText(/sai do catálogo/)).toHaveTextContent('Vai gravar em lab.bronze.limpos. A tabela lab.silver.limpos sai do catálogo.')
  await userEvent.click(screen.getByRole('button', { name: 'Guardar' }))
  expect(await screen.findByRole('button', { name: 'Tabela: lab.bronze.limpos' })).toBeVisible()
})

it('o horário é o do computador da pessoa', async () => {
  const all = service([ready], files)
  await open(all)
  await userEvent.click(await screen.findByRole('button', { name: 'Horário' }))
  await userEvent.click(screen.getByRole('button', { name: 'Com horário' }))
  await waitFor(() => expect(all.lab.save).toHaveBeenLastCalledWith('resumo', { revisao: 4, horario: { hora: '07:00', fuso: Intl.DateTimeFormat().resolvedOptions().timeZone } }))
  fireEvent.change(await screen.findByLabelText('Todo dia às'), { target: { value: '08:30' } })
  fireEvent.blur(screen.getByLabelText('Todo dia às'))
  await waitFor(() => expect(all.lab.save).toHaveBeenLastCalledWith('resumo', { revisao: 5, horario: expect.objectContaining({ hora: '08:30' }) }))
})

it('uma falha diz em qual passo parou e por quê, na tela e nas execuções', async () => {
  await open(service([{ ...ready, ultima: failed }], files))
  expect(await screen.findByText(/Falhou em por_mes/)).toBeVisible()
  await userEvent.click(within(steps()).getByRole('button', { name: /por_mes/ }))
  expect(await screen.findByText('coluna mess não existe')).toBeVisible()
  await userEvent.click(screen.getByRole('tab', { name: 'Execuções' }))
  expect(await screen.findByText('pelo horário · 5 s')).toBeVisible()
  expect(screen.getByText(/12 linhas/)).toBeVisible()
})

it('tirar um passo pede confirmação, e um conflito traz a versão guardada', async () => {
  const all = service([ready], files)
  await open(all)
  await screen.findByRole('textbox', { name: 'limpos.sql' })
  await pick('Opções de limpos', 'Tirar da pipeline')
  expect(all.lab.save).not.toHaveBeenCalled()
  vi.mocked(all.lab.save).mockRejectedValueOnce({ code: 'conflict', message: 'x' })
  await userEvent.click(screen.getByRole('button', { name: 'Tirar passo' }))
  expect(await screen.findByText(/mudou em outra janela/)).toBeVisible()
  await pick('Opções de limpos', 'Tirar da pipeline')
  await userEvent.click(screen.getByRole('button', { name: 'Tirar passo' }))
  await waitFor(() => expect(within(steps()).queryByRole('button', { name: /limpos/ })).toBeNull())
  expect(screen.queryByText(/mudou em outra janela/)).toBeNull()
})

it('um serviço antigo continua mostrando só as pipelines das fontes', async () => {
  const all = service()
  vi.mocked(all.lab.list).mockRejectedValue({ code: 'not_found', message: 'x' })
  await open(all)
  expect(await screen.findByRole('heading', { name: 'Nenhuma pipeline ainda' })).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Nova pipeline' })).toBeNull()
})

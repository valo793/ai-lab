// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentWorkspace } from './AgentWorkspace'
import type { AgentPort, Connection, ConnectionsPort } from './contract'
import { Startup } from './Startup'
import { useConnections } from './useConnections'

beforeEach(() => { vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const off = 'A máquina respondeu, mas o programa nesta porta está desligado.'
const start: Connection[] = [
  { id: 'ia', maquina: 'usuario@ia', porta: 10100, estado: 'ligada', motivo: '' },
  { id: 'dados', maquina: 'servidor', porta: 18095, estado: 'parada', motivo: off },
  { id: 'conversas', maquina: '', porta: null, estado: 'vazia', motivo: '' },
  { id: 'modelos', maquina: '', porta: null, estado: 'fora', motivo: '' },
]
function create(items = start) {
  let tell = () => {}
  const port: ConnectionsPort = {
    list: vi.fn(async () => items),
    save: vi.fn(async (id, target) => { items = items.map(item => item.id === id ? { ...item, maquina: target?.maquina ?? '', porta: target?.porta ?? null, estado: target ? 'conectando' : 'vazia', motivo: '' } : item) }),
    subscribe(listener) { tell = listener; return () => {} },
  }
  return { port, change: (next: Connection[]) => act(async () => { items = next; tell() }) }
}
const agent = { subscribe: () => () => {} } as unknown as AgentPort
function App({ port, onSaved = () => {} }: { port: ConnectionsPort; onSaved?: () => void }) {
  const connections = useConnections(port, onSaved)
  return <><AgentWorkspace port={agent} models={[]} selectRoot={async () => null} connections={connections} settingsOpen settingsSection="conexoes" onSettingsOpenChange={() => {}} />
    <output>{connections.problem}</output></>
}
const row = (name: string) => screen.getByRole('status', { name: new RegExp(`^${name}:`) }).closest('li')!

it('mostra o que está ligado, diz por que não e acompanha as mudanças', async () => {
  const { port, change } = create()
  render(<App port={port} />)
  expect(await screen.findByRole('status', { name: 'Modelo: Conectado' })).toBeVisible()
  expect(row('Dados')).toHaveTextContent(off)
  expect(within(row('Modelos de fora')).queryByRole('button')).toBeNull()
  await change(start.map(item => ({ ...item, estado: 'ligada', motivo: '' })))
  expect(screen.getByRole('status', { name: 'Dados: Conectado' })).toBeVisible()
  expect(screen.queryByText(off)).toBeNull()
})

it('configura um serviço sugerindo a máquina que já é usada, e tira', async () => {
  const { port } = create()
  const onSaved = vi.fn()
  render(<App port={port} onSaved={onSaved} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Configurar Conversas' }))
  expect(screen.getByRole('textbox', { name: 'Máquina' })).toHaveValue('servidor')
  await userEvent.type(screen.getByRole('textbox', { name: 'Porta' }), '18093{Enter}')
  expect(port.save).toHaveBeenCalledExactlyOnceWith('conversas', { maquina: 'servidor', porta: 18093 })
  expect(await screen.findByRole('status', { name: 'Conversas: Conectando…' })).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Editar Conversas' }))
  await userEvent.click(screen.getByRole('button', { name: 'Tirar' }))
  expect(port.save).toHaveBeenLastCalledWith('conversas', null)
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2))
})

it('quando não dá para guardar, explica e mantém o que foi escrito', async () => {
  const { port } = create()
  port.save = async () => { throw { code: 'invalid_arguments', message: 'Escreva a máquina como usuario@servidor.' } }
  render(<App port={port} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Editar Dados' }))
  await userEvent.clear(screen.getByRole('textbox', { name: 'Máquina' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Máquina' }), '-x{Enter}')
  expect(await screen.findByRole('alert')).toHaveTextContent('usuario@servidor')
  expect(screen.getByRole('textbox', { name: 'Máquina' })).toHaveValue('-x')
})

it('a abertura diz por que o modelo não responde e leva às conexões', async () => {
  const { port } = create(start.map(item => item.id === 'ia' ? { ...item, estado: 'falhou', motivo: 'A máquina não respondeu.' } : item))
  const { unmount } = render(<App port={port} />)
  expect(await screen.findByText('A máquina não respondeu.', { selector: 'output' })).toBeInTheDocument()
  unmount()
  const onConnections = vi.fn()
  render(<Startup stage="connecting" problem="A máquina não respondeu." onEnter={() => {}} onRetry={() => {}} onConnections={onConnections} />)
  await userEvent.click(screen.getByRole('button', { name: 'Ver conexões' }))
  expect(onConnections).toHaveBeenCalledOnce()
})

// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
  onCloseRequested: vi.fn<(handler: (event: { preventDefault(): void }) => void | Promise<void>) => Promise<() => void>>(
    async () => () => {},
  ),
  isFullscreen: vi.fn(),
  setFullscreen: vi.fn(),
  isMaximized: vi.fn(async () => false),
  waitForSaves: vi.fn(),
}))

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => native }))
vi.mock('react-dom/client', async importOriginal => {
  const actual = await importOriginal<typeof import('react-dom/client')>()
  const { render } = await import('@testing-library/react/pure')
  return { ...actual, createRoot: (container: HTMLElement) => ({
    render: (app: React.ReactNode) => render(app, { container }),
  }) }
})
vi.mock('../src/port', () => ({
  connections: {},  conversationsEnabled: async () => true, customModelsEnabled: async () => false, data: {}, dataEnabled: async () => false, dictation: {},
  listModels: vi.fn(), modelSettings: {}, port: {}, prepareModel: vi.fn(), selectRoot: vi.fn(), store: {}, updater: {}, workspace: {},
}))
vi.mock('@ai-lab/ui/agent', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    AgentWorkspace({ inert, onSaveQueue }: { inert?: boolean; onSaveQueue?: (wait: typeof native.waitForSaves) => void }) {
      useLayoutEffect(() => { onSaveQueue?.(native.waitForSaves) }, [onSaveQueue])
      return <main inert={inert}><button>Nova sessão</button></main>
    },
    AppUpdate: () => null,
    useAppUpdate: () => ({}),
    useConnections: () => ({ items: [] }),
    Startup: ({ onEnter }: { onEnter: () => void }) => <button onClick={onEnter}>Entrar</button>,
    useStartup: () => {
      const [entered, setEntered] = useState(false)
      return { models: [], entered, refreshModels: vi.fn(), onEnter: () => setEntered(true) }
    },
  }
})

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  document.body.innerHTML = '<div id="root"></div>'
})
afterEach(() => { cleanup(); vi.useRealTimers() })

it('aguarda a fila ao receber o pedido nativo e fecha no máximo após três segundos', async () => {
  await import('../src/main')
  vi.useFakeTimers()
  const [handler] = native.onCloseRequested.mock.calls[0]
  const first = Promise.withResolvers<void>()
  native.waitForSaves.mockReturnValue(first.promise)
  const preventDefault = vi.fn()
  let closed = false
  const closing = Promise.resolve(handler({ preventDefault })).then(() => { closed = true })
  await vi.advanceTimersByTimeAsync(2999)
  expect(closed).toBe(false)
  const repeated = vi.fn()
  handler({ preventDefault: repeated })
  expect(repeated).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  await closing
  expect(closed).toBe(true)
  expect(preventDefault).not.toHaveBeenCalled()
})

it('fecha imediatamente quando a fila está vazia', async () => {
  native.waitForSaves.mockReturnValue(undefined)
  await import('../src/main')
  const [handler] = native.onCloseRequested.mock.calls[0]
  expect(handler({ preventDefault: vi.fn() })).toBeUndefined()
})

it('fecha assim que a fila confirma a gravação', async () => {
  await import('../src/main')
  const [handler] = native.onCloseRequested.mock.calls[0]
  const save = Promise.withResolvers<void>()
  native.waitForSaves.mockReturnValue(save.promise)
  const pending = handler({ preventDefault: vi.fn() })
  save.resolve()
  await pending
})

it('dois F11 rápidos entram e saem da tela cheia', async () => {
  let fullscreen = false
  const write = Promise.withResolvers<void>()
  native.isFullscreen.mockImplementation(async () => fullscreen)
  native.setFullscreen.mockImplementation(async (on: boolean) => {
    if (on) await write.promise
    fullscreen = on
  })
  await import('../src/main')
  fireEvent.keyDown(window, { key: 'F11' })
  fireEvent.keyDown(window, { key: 'F11' })
  await act(async () => { write.resolve() })
  expect(native.setFullscreen.mock.calls).toEqual([[true], [false]])
  expect(fullscreen).toBe(false)
})

it('mantém a área encoberta inerte até sair da abertura', async () => {
  await import('../src/main')
  const workspace = document.querySelector('main')
  expect(workspace?.hasAttribute('inert')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
  expect(workspace?.hasAttribute('inert')).toBe(false)
})

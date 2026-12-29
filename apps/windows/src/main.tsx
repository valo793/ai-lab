import { getCurrentWindow } from '@tauri-apps/api/window'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AgentWorkspace, Startup, useStartup, type WaitForSaves } from '@ai-lab/ui/agent'
import { conversationsEnabled, customModelsEnabled, listModels, modelSettings, port, prepareModel, selectRoot, store } from './port'
import { closeAfterSaving, fullscreenToggle } from './window-actions'

const [saves, customEnabled] = await Promise.all([conversationsEnabled(), customModelsEnabled()])
let waitForSaves: WaitForSaves = () => undefined
const setSaveQueue = (wait: WaitForSaves) => { waitForSaves = wait }
// Tauri destroys the window once this handler returns without preventDefault().
await getCurrentWindow().onCloseRequested(closeAfterSaving(() => waitForSaves())).catch(error => {
  console.error('Não foi possível acompanhar o fechamento da janela.', error)
})

/** Covers the whole screen, taskbar included. F11 also works while the app is still opening. */
function useFullscreen() {
  const [on, setOn] = useState(false)
  const [toggle] = useState(() => fullscreenToggle(getCurrentWindow(), setOn))
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.key !== 'F11') return
      event.preventDefault()
      if (!event.repeat) void toggle()
    }
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  }, [toggle])
  return { on, toggle }
}

const shapes = {
  minimize: 'M0 5.5h10', maximize: 'M.5.5h9v9h-9z', restore: 'M2.5 2.5v-2h7v7h-2M.5 2.5h7v7h-7z', close: 'm.5.5 9 9m0-9-9 9',
}

/** The window has no system title bar, so these stay on top of everything, the opening screen included. */
function WindowControls({ fullscreen }: { fullscreen: ReturnType<typeof useFullscreen> }) {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    const check = () => void getCurrentWindow().isMaximized().then(setMaximized)
    check()
    window.addEventListener('resize', check)
    return () => window.removeEventListener('resize', check)
  }, [])
  const button = (label: string, shape: keyof typeof shapes, act: () => Promise<void>) =>
    <button type="button" aria-label={label} title={label} data-shape={shape} onClick={() => void act()}>
      <svg viewBox="0 0 10 10" aria-hidden="true"><path d={shapes[shape]} /></svg></button>
  return <div className="window-controls" role="group" aria-label="Janela">
    {button('Minimizar', 'minimize', () => getCurrentWindow().minimize())}
    {fullscreen.on ? button('Sair da tela cheia', 'restore', fullscreen.toggle)
      : button(maximized ? 'Restaurar' : 'Maximizar', maximized ? 'restore' : 'maximize', () => getCurrentWindow().toggleMaximize())}
    {button('Fechar', 'close', () => getCurrentWindow().close())}
  </div>
}

function App() {
  const fullscreen = useFullscreen()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const { models, entered, refreshModels, ...startup } = useStartup(listModels, prepareModel)
  return <>
    <AgentWorkspace port={port} store={saves ? store : undefined} models={models} selectRoot={selectRoot}
      inert={!entered} onSaveQueue={setSaveQueue}
      settingsOpen={settingsOpen} onSettingsOpenChange={setSettingsOpen}
      customModels={{ ...modelSettings, enabled: customEnabled,
        async add(input) { await modelSettings.add(input); await refreshModels() },
        async remove(id) { await modelSettings.remove(id); await refreshModels() }
      }} />
    {!entered && <Startup {...startup} />}
    <WindowControls fullscreen={fullscreen} />
  </>
}

createRoot(document.getElementById('root')!).render(<App />)

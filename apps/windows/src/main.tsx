import { getCurrentWindow } from '@tauri-apps/api/window'
import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AgentWorkspace, Startup, useStartup } from '@ai-lab/ui/agent'
import { conversationsEnabled, listModels, port, prepareModel, selectRoot, store } from './port'

const saves = await conversationsEnabled()

/** Covers the whole screen, taskbar included. F11 also works while the app is still opening. */
function useFullscreen() {
  const [on, setOn] = useState(false)
  const toggle = useCallback(async () => {
    const next = !await getCurrentWindow().isFullscreen()
    await getCurrentWindow().setFullscreen(next)
    setOn(next)
  }, [])
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.key !== 'F11') return
      event.preventDefault()
      if (!event.repeat) void toggle()
    }
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  }, [toggle])
  return { on, toggle: () => void toggle() }
}

function App() {
  const fullscreen = useFullscreen()
  const { models, entered, ...startup } = useStartup(listModels, prepareModel)
  return <>
    <AgentWorkspace port={port} store={saves ? store : undefined} models={models} selectRoot={selectRoot} fullscreen={fullscreen} />
    {!entered && <Startup {...startup} />}
  </>
}

createRoot(document.getElementById('root')!).render(<App />)

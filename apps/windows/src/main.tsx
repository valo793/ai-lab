import { createRoot } from 'react-dom/client'
import { AgentWorkspace, Startup, useStartup } from '@ai-lab/ui/agent'
import { conversationsEnabled, listModels, port, prepareModel, selectRoot, store } from './port'

const saves = await conversationsEnabled()

function App() {
  const { models, entered, ...startup } = useStartup(listModels, prepareModel)
  return <>
    <AgentWorkspace port={port} store={saves ? store : undefined} models={models} selectRoot={selectRoot} />
    {!entered && <Startup {...startup} />}
  </>
}

createRoot(document.getElementById('root')!).render(<App />)

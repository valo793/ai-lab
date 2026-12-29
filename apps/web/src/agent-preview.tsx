import { createRoot } from 'react-dom/client'
import { Startup } from '@ai-lab/ui/agent'
import { AgentPreview, DemoUpdate } from './agent-preview-scenarios'

const scenario = new URLSearchParams(window.location.search).get('estado')
createRoot(document.getElementById('root')!).render(<>
  <AgentPreview scenario={scenario} />
  <DemoUpdate scenario={scenario} />
  {(['connecting', 'preparing', 'ready', 'failed'] as const).filter(stage => stage === scenario).map(stage =>
    <Startup key={stage} stage={stage} model="exemplo/Muse-Glimmer-1.5-30B-IQ2_XXS.gguf" message="Modelo retornou HTTP 503" onEnter={() => {}} onRetry={() => {}} />)}
</>)

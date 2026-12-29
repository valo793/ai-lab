import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const chatOnly: Plugin = {
  name: 'chat-only',
  apply: 'build',
  resolveId(source) {
    if (source === '@ai-lab/ui/agent') this.error('A entrada do agente é exclusiva da prévia.')
  },
  generateBundle(_, bundle) {
    for (const output of Object.values(bundle)) {
      if (output.type === 'chunk' && Object.keys(output.modules).some(id =>
        /\/(?:packages\/ui\/src\/agent\/|apps\/web\/src\/agent-preview(?:-scenarios)?\.)/.test(id.replaceAll('\\', '/')),
      )) this.error('O bundle web contém módulos do agente.')
    }
  },
}

export default defineConfig({
  cacheDir: '.cache/vite',
  plugins: [react(), chatOnly],
})

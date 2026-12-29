import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

export async function checkBundle(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  if (!entries.some(entry => entry.isFile() && entry.name === 'index.html')) {
    throw new Error('Falta index.html no build web.')
  }
  if (entries.some(entry => entry.name === 'agent-preview.html')) {
    throw new Error('A prévia do agente foi incluída na distribuição.')
  }
  for (const asset of entries.filter(entry => entry.isFile() && entry.name.endsWith('.css'))) {
    const content = await readFile(resolve(asset.parentPath, asset.name), 'utf8')
    if (/approval-card|permissions-popover|command-output/.test(content)) {
      throw new Error(`Estilos do agente encontrados em ${asset.name}.`)
    }
  }
  const scripts = entries.filter(entry => entry.isFile() && entry.name.endsWith('.js'))
  if (!scripts.length) throw new Error('Falta o JavaScript do chat.')
  for (const script of scripts) {
    const content = await readFile(resolve(script.parentPath, script.name), 'utf8')
    if (/AgentPort|Área do agente|resolve_approval|open_session/.test(content)) {
      throw new Error(`Código do agente encontrado em ${script.name}.`)
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await checkBundle(fileURLToPath(new URL('../dist/', import.meta.url)))
  console.log('Bundle web verificado: somente chat.')
}

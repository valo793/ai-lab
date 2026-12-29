// Escreve latest.json, que o aplicativo consulta, e as notas da versão a partir dos commits desde a última.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [version, url, folder] = process.argv.slice(2)
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const last = git('tag', '--list', 'app-v*', '--sort=-v:refname').split('\n')[0]
const parts = ['apps/windows', 'packages/ui', 'crates/local-agent']
const notes = git('log', '--no-merges', '--format=- %s', ...(last ? [`${last}..HEAD`] : ['-1']), '--', ...parts) || '- Ajustes internos'
writeFileSync(join(folder, 'notas.md'), notes + '\n')
writeFileSync(join(folder, 'latest.json'), JSON.stringify({
  version, notes, pub_date: new Date().toISOString(),
  platforms: { 'windows-x86_64': { signature: readFileSync(join(folder, 'AI-Lab.exe.sig'), 'utf8'), url } }
}, null, 2))

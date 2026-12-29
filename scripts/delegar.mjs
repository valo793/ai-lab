// Entrega uma tarefa ao agente local numa cópia do projeto e devolve um patch para revisão.
// O projeto original só é lido. Ver docs/delegar.md.
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'

const { values: opt } = parseArgs({ options: {
  projeto: { type: 'string' }, saida: { type: 'string' }, executor: { type: 'string' },
  tarefa: { type: 'string' }, 'tarefa-arquivo': { type: 'string' },
  mudar: { type: 'string', multiple: true, default: [] },
  teste: { type: 'string', multiple: true, default: [] },
  incluir: { type: 'string', multiple: true, default: [] },
  'base-url': { type: 'string' }, modelo: { type: 'string' }, raciocinio: { type: 'string', default: 'medium' },
  minutos: { type: 'string', default: '20' }, 'so-ler': { type: 'boolean', default: false },
  'aceito-que-os-dados-saem': { type: 'boolean', default: false },
} })

function stop(message) {
  console.error(message)
  process.exit(2)
}
for (const name of ['projeto', 'saida', 'executor', 'base-url', 'modelo']) if (!opt[name]) stop(`Informe --${name}`)
const task = opt['tarefa-arquivo'] ? readFileSync(opt['tarefa-arquivo'], 'utf8').trim() : opt.tarefa?.trim()
if (!task) stop('Informe --tarefa ou --tarefa-arquivo')
if (opt['so-ler'] && (opt.mudar.length || opt.teste.length)) stop('--so-ler não combina com --mudar nem --teste')
if (!opt['so-ler'] && !opt.mudar.length) stop('Informe --mudar com o arquivo ou a pasta que o agente pode alterar (ou --mudar . para todos)')
const minutes = Number(opt.minutos)
if (!(minutes > 0 && minutes <= 120)) stop('--minutos deve ficar entre 1 e 120')

// Antes de copiar qualquer coisa: modelo de fora da rede só com autorização explícita. O serviço também recusa.
const accepted = opt['aceito-que-os-dados-saem']
const api = opt['base-url'].replace(/\/+$/, '').replace(/(\/v1)?$/, '/v1')
const catalog = await fetch(`${api}/models`, { signal: AbortSignal.timeout(5000), redirect: 'error' }).then(reply => reply.json()).catch(() => null)
const listed = Array.isArray(catalog?.data) ? catalog.data.find(item => item?.id === opt.modelo) : undefined
const policy = listed?.data_policy
if (!listed && !accepted) {
  console.error(`PARE: o servidor não confirmou o modelo ${opt.modelo}, então não dá para saber para onde os dados vão.`)
  process.exit(3)
}
if (policy && !accepted) {
  console.error(`PARE: ${opt.modelo} fica fora da rede do usuário. ${policy.notice}\nPergunte à pessoa se os dados DESTE projeto podem sair. Só com um sim dela, repita com --aceito-que-os-dados-saem.`)
  process.exit(3)
}

const project = realpathSync(opt.projeto)
const output = resolve(opt.saida)
const inside = (parent, path) => path === parent || path.startsWith(parent + sep)
if (inside(project, output) || inside(output, project)) stop('--saida deve ficar fora do projeto')
if (existsSync(output)) stop(`--saida já existe: ${output}`)

const clean = path => path.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')
const under = (path, bases) => bases.some(base => base === '.' || path === base || path.startsWith(`${base}/`))
const included = opt.incluir.map(clean)
const editable = opt.mudar.map(clean)
if ([...included, ...editable].some(path => !path || path.split('/').includes('..') || /^([a-z]:|\/)/i.test(path))) stop('Use caminhos relativos ao projeto')

// Mesma lista de crates/local-agent/src/secrets.rs; além de não ler, aqui nem se copia.
const secretNames = new Set(['.ssh', '.aws', '.npmrc', '.netrc', '.git', '.gnupg', '.docker', '.git-credentials', 'credentials', 'credentials.json', 'secrets.json', 'appsettings.secrets.json'])
const secret = path => path.toLowerCase().split('/').some(part => part.startsWith('.env') || part.startsWith('id_') || /\.(pem|key|pfx|p12|kdbx)$/.test(part) || secretNames.has(part))
const heavy = new Set(['node_modules', 'target', 'dist', '.venv', '__pycache__'])

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_SYSTEM: 'NUL', GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0' }
function git(args, options = {}) {
  const run = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 256 << 20, env: gitEnv, ...options })
  if (run.status !== 0) throw new Error(`git ${args.join(' ').slice(0, 200)} falhou: ${run.stderr}`)
  return run.stdout
}

function* walk(folder, everything) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) { if (everything || !heavy.has(entry.name)) yield* walk(path, everything) }
    else if (entry.isFile()) yield clean(relative(project, path))
  }
}
function projectFiles() {
  if (!existsSync(join(project, '.git'))) return [...walk(project, false)]
  const safe = ['-c', `safe.directory=${project.replaceAll('\\', '/')}`, '-c', 'core.fsmonitor=false']
  return git([...safe, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: project }).split('\0').filter(Boolean)
}

const files = new Set(projectFiles())
for (const path of included) {
  const full = join(project, path)
  if (!existsSync(full)) stop(`--incluir não existe: ${path}`)
  for (const file of lstatSync(full).isDirectory() ? walk(full, true) : [path]) files.add(file)
}
const copy = join(output, 'copia')
const base = join(output, 'base.git')
const omitted = []
let bytes = 0
mkdirSync(copy, { recursive: true })
for (const path of files) {
  const from = join(project, path)
  const info = lstatSync(from, { throwIfNoEntry: false })
  if (!info?.isFile()) continue
  if (secret(path) || !inside(project, realpathSync(from))) { omitted.push(path); continue }
  bytes += info.size
  if (bytes > 2 ** 30) stop('O projeto passa de 1 GB; reduza o que é copiado')
  mkdirSync(dirname(join(copy, path)), { recursive: true })
  copyFileSync(from, join(copy, path))
}

// O histórico fica fora da cópia, para o agente não o alterar. Caminho relativo: o git no Windows recusa --git-dir longo.
const inCopy = args => git(['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.longpaths=true', '--git-dir=../base.git', '--work-tree=.', ...args], { cwd: copy })
git(['init', '-q', '--bare', '--template=', 'base.git'], { cwd: output })
mkdirSync(join(base, 'info'), { recursive: true })
writeFileSync(join(base, 'info/exclude'), ['node_modules/', '__pycache__/', ...included.map(path => `/${path}`)].join('\n'))
inCopy(['add', '-A'])
inCopy(['-c', 'user.name=ai-lab', '-c', 'user.email=ai-lab@localhost', 'commit', '-q', '--allow-empty', '-m', 'base'])

const commands = opt.teste.map(line => line.trim().split(/\s+/).join(' '))
const prompt = [task,
  opt['so-ler'] ? 'Só leia. Mudanças e comandos serão recusados.' : editable.includes('.') ? '' : `Só altere: ${editable.join(', ')}.`,
  opt['so-ler'] ? '' : commands.length ? `Comandos permitidos, exatamente assim e na raiz: ${commands.map(line => `\`${line}\``).join(', ')}. Qualquer outro será recusado.`
    : 'Não rode comandos; eles serão recusados. Outra pessoa vai testar.',
].filter(Boolean).join('\n\n')

function commandLine({ program, args }) {
  const name = basename(program).toLowerCase().replace(/\.exe$/, '')
  return (name === 'node' && /[/\\]npm[/\\]bin[/\\]npm-cli\.js$/i.test(args[0] ?? '') ? ['npm', ...args.slice(1)] : [name, ...args]).join(' ')
}
const plain = path => resolve(path.replace(/^\\\\\?\\/, '')).toLowerCase()
const copyRoot = plain(realpathSync(copy))
function allowed({ kind, change, command }) {
  if (kind === 'command') return commands.includes(commandLine(command)) && plain(command.cwd) === copyRoot
  return under(change.path, editable)
}

const started = Date.now()
const agent = spawn(resolve(opt.executor), ['--root', copy, '--task', prompt, '--base-url', opt['base-url'], '--model', opt.modelo, ...accepted ? ['--accept-data-exposure'] : []],
  { env: { ...process.env, AI_LAB_EFFORT: opt.raciocinio }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
agent.stdin.on('error', () => {})
const say = yes => agent.stdin.write(yes ? 's\n' : 'n\n')
say(!opt['so-ler']) // propor mudanças
say(commands.length > 0) // pedir execução
if (commands.length) say(true) // confiar na cópia

const events = createLog('eventos.jsonl')
const texts = []
const refused = []
const ran = []
const byCall = new Map()
let end = { status: 'failed', message: 'O executor fechou sem concluir' }
let tested = null
let timedOut = false
let errors = ''
function createLog(name) {
  const lines = []
  return { add: line => lines.push(line), save: () => writeFileSync(join(output, name), lines.join('\n')) }
}
const timer = setTimeout(() => { timedOut = true; agent.kill() }, minutes * 60_000)
agent.stderr.setEncoding('utf8').on('data', chunk => { errors = (errors + chunk).slice(-4000) })
let pending = ''
agent.stdout.setEncoding('utf8').on('data', chunk => {
  const lines = (pending + chunk).split('\n')
  pending = lines.pop()
  for (const line of lines) if (line.startsWith('{')) receive(line)
})
function receive(line) {
  events.add(line)
  const event = JSON.parse(line)
  if (event.type === 'assistant_text') texts.push(event.text)
  if (event.type === 'approval_requested') {
    const yes = allowed(event)
    if (event.kind === 'command') byCall.set(event.call_id, commandLine(event.command))
    if (!yes) refused.push(event.kind === 'command' ? commandLine(event.command) : `${event.change.action} ${event.change.path}`)
    say(yes)
  }
  if (event.type === 'change_applied') tested = null
  if (event.type === 'command_finished') {
    ran.push({ comando: byCall.get(event.call_id), codigo: event.exit_code, ms: event.duration_ms, prazo_excedido: event.timed_out })
    tested = event.exit_code === 0
  }
  if (event.type === 'task_finished') end = event
}

await new Promise((done, fail) => { agent.on('close', done); agent.on('error', fail) })
clearTimeout(timer)
events.save()

inCopy(['add', '-A'])
const patch = inCopy(['diff', '--cached', '--binary', '--no-color', '--no-ext-diff', 'HEAD'])
const changed = inCopy(['diff', '--cached', '--name-only', '--no-renames', '-z', 'HEAD']).split('\0').filter(Boolean)
const patchFile = join(output, 'mudancas.patch')
writeFileSync(patchFile, patch)
const report = {
  dados_sairam_da_rede: accepted && Boolean(policy || !listed),
  ...(policy ? { aviso_de_dados: policy.notice } : {}),
  situacao: timedOut ? 'prazo_excedido' : end.status,
  mensagem: timedOut ? `Passou de ${minutes} min` : end.message,
  resposta: texts.at(-1) ?? '',
  testes_passaram_depois_da_ultima_mudanca: tested,
  arquivos_alterados: changed,
  fora_do_permitido: changed.filter(path => !under(path, editable)),
  comandos: ran,
  recusados: refused,
  segredos_nao_copiados: omitted,
  segundos: Math.round((Date.now() - started) / 1000),
  patch: patchFile,
  copia: copy,
  ...(end.status === 'failed' && errors ? { erro: errors.slice(-1000) } : {}),
}
writeFileSync(join(output, 'relatorio.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
process.exitCode = report.situacao === 'completed' && !report.fora_do_permitido.length ? 0 : 1

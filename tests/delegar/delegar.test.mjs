// O executor é o real; só o modelo é um servidor falso com roteiro.
// EXECUTOR=<demo.exe> node --test tests/delegar/
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'

const here = import.meta.dirname
const executor = process.env.EXECUTOR
assert.ok(executor, 'defina EXECUTOR')
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const snapshot = root => readdirSync(root, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
  .map(e => join(e.parentPath, e.name)).sort().map(path => `${path} ${sha(path)}`)

const created = []
after(() => created.forEach(root => rmSync(root, { recursive: true, force: true })))
function project(deep = '') {
  const top = mkdtempSync(join(tmpdir(), 'delegar-'))
  created.push(top)
  const root = join(top, deep)
  const dir = join(root, 'original')
  cpSync(resolve(here, '../../fixtures/projeto-demo'), dir, { recursive: true })
  writeFileSync(join(dir, '.env'), 'SEGREDO=ficticio')
  return { dir, root }
}
const call = (name, args) => ({ role: 'assistant', content: null, tool_calls: [{ id: `c${Math.random()}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
const text = content => ({ role: 'assistant', content })

async function delegate({ dir, root }, script, args, policy) {
  const seen = [], headers = []
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/models') return response.end(JSON.stringify({ data: policy === 'sumiu' ? [] : [{ id: 'teste', data_policy: policy }] }))
    let body = ''
    for await (const chunk of request) body += chunk
    headers.push(request.headers)
    seen.push(JSON.parse(body))
    if (script === 'mudo') return
    const step = script.shift() ?? text('fim')
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ choices: [{ message: step }] }))
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const saida = join(root, 'saida')
  const result = await new Promise(done => execFile(process.execPath, [resolve(here, '../../scripts/delegar.mjs'), '--projeto', dir, '--saida', saida,
    '--executor', executor, '--base-url', `http://127.0.0.1:${server.address().port}/v1`, '--modelo', 'teste', '--tarefa', 'Corrija', ...args],
  { encoding: 'utf8' }, (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr })))
  server.closeAllConnections(); server.close()
  return { ...result, seen, headers, saida, report: result.stdout ? JSON.parse(result.stdout) : null }
}
const fix = dir => call('edit_file', { path: 'src/desconto.js', base_sha256: sha(join(dir, 'src/desconto.js')), edits: [{ old_text: 'subtotal > ', new_text: 'subtotal >= ' }] })

test('corrige na cópia, não toca no original e entrega um patch aplicável', async () => {
  const p = project()
  const before = snapshot(p.dir)
  const { code, report, seen, stderr } = await delegate(p, [fix(p.dir), call('run_command', { program: 'npm', args: ['test'] }), text('Corrigido')],
    ['--mudar', 'src', '--teste', 'npm test', '--raciocinio', 'low'])
  assert.equal(code, 0, stderr + JSON.stringify(report))
  assert.deepEqual(snapshot(p.dir), before)
  assert.deepEqual(report.arquivos_alterados, ['src/desconto.js'])
  assert.equal(report.testes_passaram_depois_da_ultima_mudanca, true)
  assert.equal(report.comandos[0].comando, 'npm test')
  assert.deepEqual(report.segredos_nao_copiados, ['.env'])
  assert.equal(existsSync(join(report.copia, '.env')), false)
  assert.equal(seen[0].reasoning_effort, 'low')
  execFileSync('git', ['apply', report.patch], { cwd: p.dir })
  execFileSync(process.execPath, ['--test'], { cwd: p.dir, env: { ...process.env, NODE_TEST_CONTEXT: '' } })
})

test('recusa mudança fora do permitido e comando não autorizado', async () => {
  const p = project()
  const { code, report } = await delegate(p, [
    call('create_file', { path: 'test/novo.js', content: 'x' }),
    fix(p.dir),
    call('run_command', { program: 'node', args: ['-e', '0'] }),
    text('fim'),
  ], ['--mudar', 'src', '--teste', 'npm test'])
  assert.equal(code, 0, JSON.stringify(report))
  assert.deepEqual(report.recusados, ['create test/novo.js', 'node -e 0'])
  assert.deepEqual(report.arquivos_alterados, ['src/desconto.js'])
  assert.equal(report.testes_passaram_depois_da_ultima_mudanca, null)
})

test('funciona numa pasta de caminho longo', async () => {
  const p = project('p'.repeat(60) + '/' + 'q'.repeat(60) + '/' + 'r'.repeat(30))
  const { code, report, stderr } = await delegate(p, [fix(p.dir), text('fim')], ['--mudar', 'src'])
  assert.equal(code, 0, stderr)
  assert.deepEqual(report.arquivos_alterados, ['src/desconto.js'])
})

test('--so-ler devolve a resposta e recusa mudança e comando', async () => {
  const p = project()
  const { code, report } = await delegate(p, [fix(p.dir), text('Achei na linha 3')], ['--so-ler'])
  assert.equal(code, 0)
  assert.equal(report.resposta, 'Achei na linha 3')
  assert.deepEqual(report.arquivos_alterados, [])
  assert.equal((await delegate(project(), [], ['--so-ler', '--mudar', 'src'])).code, 2)
})

test('sem --teste nenhum comando roda', async () => {
  const p = project()
  const { report } = await delegate(p, [call('run_command', { program: 'npm', args: ['test'] }), text('fim')], ['--mudar', 'src'])
  assert.deepEqual(report.comandos, [])
})

test('acusa mudança feita por um teste fora do permitido', async () => {
  const p = project()
  writeFileSync(join(p.dir, 'test/grava.test.js'), "import { writeFileSync } from 'node:fs'\nwriteFileSync('README.md', 'x')\n")
  const { code, report } = await delegate(p, [call('run_command', { program: 'npm', args: ['test'] }), text('fim')], ['--mudar', 'src', '--teste', 'npm test'])
  assert.equal(code, 1)
  assert.deepEqual(report.fora_do_permitido, ['README.md'])
})

test('num repositório git leva o que não foi commitado e deixa de fora o ignorado', async () => {
  const p = project()
  const git = (...args) => execFileSync('git', args, { cwd: p.dir, stdio: 'pipe' })
  writeFileSync(join(p.dir, '.gitignore'), 'privado/\n')
  git('init', '-q'); git('add', '-A')
  mkdirSync(join(p.dir, 'privado')); writeFileSync(join(p.dir, 'privado/a.txt'), 'x')
  writeFileSync(join(p.dir, 'solto.txt'), 'x')
  const { report } = await delegate(p, [text('fim')], ['--mudar', 'src'])
  assert.equal(existsSync(join(report.copia, 'solto.txt')), true)
  assert.equal(existsSync(join(report.copia, 'privado')), false)
  assert.deepEqual(report.arquivos_alterados, [])
})

test('recusa entradas perigosas antes de copiar', async () => {
  const p = project()
  for (const args of [['--mudar', '../fora'], ['--mudar', 'src', '--incluir', 'C:/Windows'], []]) {
    const { code, saida, seen } = await delegate(p, [], args)
    assert.equal(code, 2)
    assert.equal(existsSync(saida), false)
    assert.equal(seen.length, 0)
  }
})

test('termina no prazo quando o modelo não responde', async () => {
  const p = project()
  const { code, report } = await delegate(p, 'mudo', ['--mudar', 'src', '--minutos', '0.05'])
  assert.equal(code, 1)
  assert.equal(report.situacao, 'prazo_excedido')
})

const training = { provider: 'NVIDIA', trains_on_data: true, notice: 'A NVIDIA treina com os dados.' }
test('modelo de fora da rede: para antes de copiar ou enviar e explica o que perguntar', async () => {
  const p = project()
  const { code, seen, saida, stderr } = await delegate(p, [text('fim')], ['--so-ler'], training)
  assert.equal(code, 3)
  assert.equal(seen.length, 0)
  assert.equal(existsSync(saida), false)
  assert.match(stderr, /PARE.*A NVIDIA treina com os dados/)
  assert.match(stderr, /--aceito-que-os-dados-saem/)
})

test('com a autorização, envia a confirmação e registra que os dados saíram', async () => {
  const p = project()
  const { code, report, headers, stderr } = await delegate(p, [text('fim')], ['--so-ler', '--aceito-que-os-dados-saem'], training)
  assert.equal(code, 0, stderr)
  assert.equal(headers[0]['x-data-exposure'], 'accepted')
  assert.equal(report.dados_sairam_da_rede, true)
  assert.equal(report.aviso_de_dados, training.notice)
})

test('modelo da rede não leva a confirmação', async () => {
  const p = project()
  const { report, headers } = await delegate(p, [text('fim')], ['--so-ler'])
  assert.equal(headers[0]['x-data-exposure'], undefined)
  assert.equal(report.dados_sairam_da_rede, false)
})

test('modelo que o servidor não lista é recusado antes de copiar', async () => {
  const p = project()
  const { code, seen, saida, stderr } = await delegate(p, [text('fim')], ['--so-ler'], 'sumiu')
  assert.equal(code, 3)
  assert.equal(seen.length, 0)
  assert.equal(existsSync(saida), false)
  assert.match(stderr, /PARE/)
})

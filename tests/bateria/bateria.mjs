// Mede o que um modelo real dá conta de fazer pela delegação, com conferência que ele não vê.
// node tests/bateria/bateria.mjs --saida PASTA --executor demo.exe --base-url URL --modelo ID [--vezes 3] [--provas a,b] [--raciocinio medium]
// node tests/bateria/bateria.mjs --validar --saida PASTA   confere as provas: a base deve falhar e a referência passar
import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values: opt } = parseArgs({ options: { saida: { type: 'string' }, executor: { type: 'string' }, 'base-url': { type: 'string' },
  modelo: { type: 'string' }, vezes: { type: 'string', default: '3' }, provas: { type: 'string' }, raciocinio: { type: 'string', default: 'medium' }, validar: { type: 'boolean' } } })
const here = import.meta.dirname
const output = resolve(opt.saida)
mkdirSync(output, { recursive: true })
const names = opt.provas?.split(',') ?? readdirSync(here, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)

function check(name, project) {
  cpSync(join(here, name, 'conferir'), join(project, 'conferir'), { recursive: true })
  const { stdout } = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'conferir/oculto.test.mjs'], { cwd: project, encoding: 'utf8', timeout: 120_000 })
  const count = key => Number(new RegExp(`^# ${key} (\\d+)`, 'm').exec(stdout)?.[1] ?? 0)
  return { ok: count('pass'), total: count('tests'), falhas: [...stdout.matchAll(/^not ok \d+ - (.*)$/gm)].map(match => match[1]) }
}

for (const name of names) {
  if (opt.validar) {
    for (const kind of ['base', 'referencia']) {
      const project = join(output, `${name}-${kind}`)
      cpSync(join(here, name, 'projeto'), project, { recursive: true })
      if (kind === 'referencia') cpSync(join(here, name, 'referencia'), project, { recursive: true })
      const { ok, total, falhas } = check(name, project)
      const good = kind === 'base' ? ok < total || !total : ok === total && total > 0
      if (!good) process.exitCode = 1
      console.log(`${good ? 'certo ' : 'ERRADO'} ${name} ${kind}: ${ok}/${total} ${kind === 'referencia' ? falhas.join('; ') : ''}`)
    }
    continue
  }
  const { mudar, teste } = JSON.parse(readFileSync(join(here, name, 'config.json'), 'utf8'))
  for (let round = 1; round <= Number(opt.vezes); round++) {
    const place = join(output, `${name}-${round}`)
    if (existsSync(place)) throw new Error(`já existe: ${place}`)
    spawnSync(process.execPath, [resolve(here, '../../scripts/delegar.mjs'), '--projeto', join(here, name, 'projeto'), '--saida', place, '--executor', opt.executor,
      '--base-url', opt['base-url'], '--modelo', opt.modelo, '--raciocinio', opt.raciocinio, '--tarefa-arquivo', join(here, name, 'tarefa.txt'),
      '--teste', teste, ...mudar.flatMap(path => ['--mudar', path])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
    if (!existsSync(join(place, 'relatorio.json'))) { console.log(`${name} #${round}: a delegação falhou`); continue }
    const report = JSON.parse(readFileSync(join(place, 'relatorio.json'), 'utf8'))
    const result = { prova: name, vez: round, ...check(name, report.copia), situacao: report.situacao, segundos: report.segundos, testado: report.testes_passaram_depois_da_ultima_mudanca, mensagem: report.mensagem }
    appendFileSync(join(output, 'resultados.jsonl'), JSON.stringify(result) + '\n')
    console.log(`${result.ok === result.total && result.total ? 'PASSOU' : 'FALHOU'} ${name} #${round}: ${result.ok}/${result.total} ${result.segundos}s ${result.situacao} testado=${result.testado} ${result.falhas.join('; ').slice(0, 200)} ${result.situacao === 'completed' ? '' : result.mensagem}`)
  }
}

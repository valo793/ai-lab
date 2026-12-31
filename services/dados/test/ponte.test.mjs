import { DuckDBInstance } from '@duckdb/node-api'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as pausa } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { after, afterEach, beforeEach, test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { abrirEntrada } from '../entrada.mjs'
import { abrirPonte } from '../ponte.mjs'
import { criarServidor } from '../server.mjs'
import { abrirWorkspace } from '../workspace.mjs'

const CHAVE = 'chave-de-teste-com-mais-de-32-letras'
const LIMITE = 400
const raiz = mkdtempSync(join(tmpdir(), 'ai-lab-ponte-'))
let n = 0, pasta, entrada, workspace, ponte, servidor, base

const subir = async (porta = 0, tempos) => {
  ponte = abrirPonte(entrada.conferida, { espera: 5000, limite: LIMITE, validade: 0, ...tempos })
  servidor = criarServidor(entrada, workspace, { chave: CHAVE, ponte }).listen(porta, '127.0.0.1')
  await new Promise(pronto => servidor.once('listening', pronto))
  base = `http://127.0.0.1:${servidor.address().port}`
}
const descer = async () => {
  servidor.closeAllConnections()
  await new Promise(pronto => servidor.close(pronto))
}
beforeEach(async () => {
  pasta = join(raiz, String(++n))
  mkdirSync(pasta)
  entrada = await abrirEntrada({ pasta: join(pasta, 'dados'), estado: join(pasta, 'estado'), log() {} })
  workspace = abrirWorkspace(join(pasta, 'estado'))
  await subir()
})
afterEach(async () => {
  if (servidor.listening) await descer()
  await entrada.motor.fechar()
  workspace.fechar()
})
after(() => rmSync(raiz, { recursive: true, force: true }))

const autorizado = { authorization: 'Bearer ' + CHAVE }
const esperar = async () => (await fetch(base + '/v1/ponte/loja', { headers: autorizado })).json()
const enviar = async (fonte, linhas) => {
  const resposta = await fetch(base + '/v1/fontes', { method: 'PUT', body: gzipSync(JSON.stringify({ fonte, linhas })), headers: { ...autorizado, 'content-encoding': 'gzip' } })
  return { status: resposta.status, corpo: await resposta.json() }
}
const FONTE = { id: 'loja', nome: 'Loja', camadas: [{ id: 'vendas', nome: 'Vendas', tabelas: { itens: { tipos: { valor: 'BIGINT' } } } }] }
const entregar = valor => enviar(FONTE, { 'vendas.itens': [{ valor }] })
const consultar = async (sql = 'SELECT valor FROM vendas.itens') => {
  const comecou = performance.now()
  const resposta = await fetch(base + '/v1/consulta', { method: 'POST', body: JSON.stringify({ sql }), headers: { 'content-type': 'application/json' } })
  const { linhas } = await resposta.json()
  return { linhas, ms: performance.now() - comecou }
}
/** O pedido da ponte precisa ter chegado ao serviço antes de alguém consultar. */
const naEspera = async () => { const pedido = esperar(); await pausa(50); return { pedido } }

test('a consulta acorda a ponte e já mostra o que ela acabou de ler', async () => {
  await entregar(1)
  const { pedido } = await naEspera()
  const juntas = [consultar(), consultar()]
  assert.deepEqual(await pedido, { ler: true })
  await entregar(2)
  for (const { linhas } of await Promise.all(juntas)) assert.deepEqual(linhas, [[2]])
})

test('dentro da validade não lê de novo, e sem ponte ninguém espera', async () => {
  await entregar(1)
  assert.ok((await consultar()).ms < LIMITE)
  await descer()
  await subir(0, { espera: 150, validade: 60_000 })
  const { pedido } = await naEspera()
  assert.deepEqual((await consultar()).linhas, [[1]])
  assert.deepEqual(await pedido, { ler: false })
})

test('um pedido que chega entre duas esperas não se perde', async () => {
  await entregar(1)
  const { pedido } = await naEspera()
  ponte.fechar()
  assert.deepEqual(await pedido, { ler: false })
  const consulta = consultar()
  await pausa(50)
  assert.deepEqual(await esperar(), { ler: true })
  await entregar(2)
  assert.deepEqual((await consulta).linhas, [[2]])
})

test('se a leitura falha, a ponte volta a esperar e quem consultou segue com o que havia', async () => {
  await entregar(1)
  const { pedido } = await naEspera()
  const consulta = consultar()
  await pedido
  const volta = esperar()
  const { linhas, ms } = await consulta
  assert.deepEqual(linhas, [[1]])
  assert.ok(ms < LIMITE, `${ms} ms`)
  ponte.fechar()
  await volta
})

test('uma leitura lenta segura só o primeiro, e só até o limite', async () => {
  await entregar(1)
  const { pedido } = await naEspera()
  const consulta = consultar()
  await pedido
  const primeira = await consulta
  assert.deepEqual(primeira.linhas, [[1]])
  assert.ok(primeira.ms >= LIMITE - 20)
  assert.ok((await consultar()).ms < LIMITE)
})

test('a ponte que caiu deixa de contar', async () => {
  await entregar(1)
  const parar = new AbortController()
  const pedido = fetch(base + '/v1/ponte/loja', { headers: autorizado, signal: parar.signal }).catch(() => {})
  await pausa(50)
  parar.abort()
  await pedido
  await pausa(50)
  assert.ok((await consultar()).ms < LIMITE)
})

test('só a chave certa espera, e fechar o serviço solta quem espera', async () => {
  assert.equal((await fetch(base + '/v1/ponte/loja')).status, 401)
  const { pedido } = await naEspera()
  const fechado = new Promise(pronto => servidor.close(pronto))
  ponte.fechar()
  assert.deepEqual(await pedido, { ler: false })
  servidor.closeIdleConnections()
  await fechado
})

test('diz que a fonte parou só quando a última leitura tem mais de uma hora', async () => {
  await entregar(1)
  const item = async () => (await fetch(base + '/v1/itens/loja.vendas.itens')).json()
  assert.equal((await item()).parada, undefined)
  const { conferida } = entrada
  entrada.conferida = () => new Date(Date.now() - 2 * 3_600_000).toISOString()
  assert.equal((await item()).parada, true)
  entrada.conferida = conferida
})

async function parquet(caminho, sql) {
  const banco = await DuckDBInstance.create(':memory:')
  const conexao = await banco.connect()
  await conexao.run(`COPY (${sql}) TO '${caminho.replaceAll('\\', '/')}' (FORMAT parquet)`)
  conexao.closeSync()
  banco.closeSync()
}
const camadas = (consulta = 'SELECT dia, centavos * 0.01 AS valor_reais FROM arquivos') => [
  { id: 'silver', nome: 'Silver', conexao: 'arquivos', tabelas: { linhas: { arquivos: 'silver/**/*.parquet', tipos: { dia: 'DATE', valor_reais: 'DECIMAL(19,4)' }, consulta } } },
  { id: 'gold', nome: 'Gold', conexao: 'arquivos', tabelas: { itens: { arquivos: 'gold/*.json', menos: '*.report.json', tipos: { lote: 'VARCHAR', tipo: 'VARCHAR', regra: 'VARCHAR' },
    consulta: 'SELECT lote, e.tipo, e.regra FROM (SELECT lote, unnest(itens) AS e FROM arquivos)' } } }
]
const daqui = base64 => ({ formato: 'parquet', arquivos: base64 })

test('lê Parquet e JSON como a automação guarda, e recusa consulta que saia dali', async () => {
  const caminho = join(pasta, 'a.parquet')
  await parquet(caminho, "SELECT DATE '2026-12-01' AS dia, 1250 AS centavos, 'segredo' AS senha")
  const conteudo = readFileSync(caminho).toString('base64')
  const [silver, gold] = camadas()
  const fonte = { id: 'loja', nome: 'Loja', camadas: [silver, gold] }
  const json = itens => Buffer.from(JSON.stringify({ lote: 'l1', itens }, null, 2)).toString('base64')
  const linhas = { 'silver.linhas': daqui([conteudo]), 'gold.itens': { formato: 'json', arquivos: [json([{ tipo: 'a', regra: null }]), json([{ tipo: 'b', regra: 'r' }])] } }
  assert.equal((await enviar(fonte, linhas)).status, 200)
  assert.deepEqual((await consultar('SELECT dia, valor_reais FROM silver.linhas')).linhas, [['2026-12-01', 12.5]])
  assert.deepEqual((await consultar('SELECT * FROM gold.itens ORDER BY tipo')).linhas, [['l1', 'a', null], ['l1', 'b', 'r']])
  assert.doesNotMatch(await (await fetch(base + '/v1/itens/loja.silver.linhas')).text(), /centavos|segredo/)
  assert.equal((await enviar(fonte, { ...linhas, 'silver.linhas': daqui([]), 'gold.itens': { formato: 'json', arquivos: [] } })).status, 200)
  assert.deepEqual((await consultar('SELECT count(*) FROM silver.linhas')).linhas, [[0]])

  const alvo = caminho.replaceAll('\\', '/')
  const fora = { ...fonte, camadas: [camadas(`SELECT dia, 1 AS valor_reais FROM read_parquet('${alvo}')`)[0], gold] }
  const ruins = [[fora, linhas], [fonte, { ...linhas, 'silver.linhas': daqui([Buffer.from('nada').toString('base64')]) }], [fonte, { ...linhas, 'silver.linhas': { formato: 'csv', arquivos: [] } }]]
  for (const [outra, conteudos] of ruins) assert.equal((await enviar(outra, conteudos)).status, 422)
  assert.deepEqual((await consultar('SELECT count(*) FROM silver.linhas')).linhas, [[0]])
})

const python = ['python3', 'python'].find(nome => spawnSync(nome, ['--version']).status === 0)
test('ponte.py lê na hora um SQLite em uso e os arquivos da automação, e volta sozinha quando o serviço cai', { skip: !python && 'sem Python' }, async t => {
  const origem = join(pasta, 'origem')
  for (const nome of ['silver/x', 'gold']) mkdirSync(join(origem, nome), { recursive: true })
  const banco = new DatabaseSync(join(origem, 'loja.sqlite'))
  banco.exec("PRAGMA journal_mode = WAL; CREATE TABLE vendas (dia TEXT, centavos INTEGER, senha TEXT); INSERT INTO vendas VALUES ('2026-12-01', 12050, 'segredo')")
  await parquet(join(origem, 'silver/x/a.parquet'), "SELECT DATE '2026-12-01' AS dia, 1250 AS centavos")
  writeFileSync(join(origem, 'gold/l1.json'), JSON.stringify({ lote: 'l1', itens: [{ tipo: 'a', regra: null }] }))
  writeFileSync(join(origem, 'gold/l1.report.json'), '{"outra": "coisa"}')
  const antes = readdirSync(origem, { recursive: true })
  const fonte = { id: 'loja', nome: 'Loja', camadas: [{ id: 'fila', nome: 'Fila', conexao: 'fila', tabelas: { vendas: { tipos: { dia: 'DATE', valor_reais: 'DECIMAL(19,4)' }, consulta: 'SELECT dia, centavos / 100.0 AS valor_reais FROM vendas' } } }, ...camadas()] }
  writeFileSync(join(pasta, 'pacote.json'), JSON.stringify(fonte))
  writeFileSync(join(pasta, 'chave'), CHAVE + '\n')
  writeFileSync(join(pasta, 'config.json'), JSON.stringify({ destino: base, chave: 'chave', pacote: 'pacote.json', conexoes: { fila: { tipo: 'sqlite', arquivo: join(origem, 'loja.sqlite') }, arquivos: { tipo: 'arquivos', pasta: origem } } }))
  let saida = ''
  const ligar = (...mais) => {
    const processo = spawn(python, [fileURLToPath(new URL('../ponte/ponte.py', import.meta.url)), join(pasta, 'config.json'), ...mais], { env: { ...process.env, PYTHONUTF8: '1' } })
    for (const canal of [processo.stdout, processo.stderr]) canal.on('data', parte => { saida += parte })
    return { processo, fim: new Promise(pronto => processo.on('close', pronto)) }
  }
  assert.equal(await ligar('--conferir').fim, 0)
  assert.equal(saida.trim().replaceAll('\r', ''), 'fila.vendas: 1 linhas\nsilver.linhas: 1 arquivos\ngold.itens: 1 arquivos')

  await descer()
  const porta = Number(new URL(base).port)
  await subir(porta, { limite: 10_000 })
  const { processo, fim } = ligar()
  t.after(() => processo.kill())
  const ate = async (sql, esperado) => {
    for (let i = 0; i < 80; i++) {
      const { linhas } = await consultar(sql).catch(() => ({}))
      if (JSON.stringify(linhas) === JSON.stringify(esperado)) return
      await pausa(100)
    }
    assert.fail('não chegou: ' + saida)
  }
  await ate('SELECT (SELECT sum(valor_reais) FROM fila.vendas), (SELECT sum(valor_reais) FROM silver.linhas), (SELECT count(*) FROM gold.itens)', [[120.5, 12.5, 1]])
  banco.exec("INSERT INTO vendas VALUES ('2026-12-02', 50, 'segredo')")
  assert.deepEqual((await consultar('SELECT count(*) FROM fila.vendas')).linhas, [[2]])

  await descer()
  for (let i = 0; i < 100 && !saida.includes('não respondeu'); i++) await pausa(100)
  await subir(porta, { limite: 10_000 })
  banco.exec("INSERT INTO vendas VALUES ('2026-12-03', 50, 'segredo')")
  await ate('SELECT count(*) FROM fila.vendas', [[3]])
  banco.close()
  assert.deepEqual(readdirSync(origem, { recursive: true }).filter(nome => !/-(?:wal|shm)$/.test(nome)), antes.filter(nome => !/-(?:wal|shm)$/.test(nome)))
  assert.match(saida, /não respondeu/)
  assert.doesNotMatch(saida, /segredo|chave-de-teste/)
  processo.kill()
  await fim
})

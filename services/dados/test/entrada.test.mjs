import assert from 'node:assert/strict'
import { spawnSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { after, beforeEach, afterEach, test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { abrirEntrada } from '../entrada.mjs'
import { criarServidor } from '../server.mjs'
import { abrirWorkspace } from '../workspace.mjs'

const CHAVE = 'chave-de-teste-com-mais-de-32-letras'
const raiz = mkdtempSync(join(tmpdir(), 'ai-lab-entrada-'))
let n = 0, pasta, entrada, workspace, servidor, base
const abrir = () => abrirEntrada({ pasta: join(pasta, 'dados'), estado: join(pasta, 'estado'), log() {} })

beforeEach(async () => {
  pasta = join(raiz, String(++n))
  mkdirSync(pasta)
  entrada = await abrir()
  workspace = abrirWorkspace(join(pasta, 'estado'))
  servidor = criarServidor(entrada, workspace, { chave: CHAVE }).listen(0, '127.0.0.1')
  await new Promise(pronto => servidor.once('listening', pronto))
  base = `http://127.0.0.1:${servidor.address().port}`
})
afterEach(async () => {
  servidor.closeAllConnections()
  await new Promise(pronto => servidor.close(pronto))
  await entrada.motor.fechar()
  workspace.fechar()
})
after(() => rmSync(raiz, { recursive: true, force: true }))

const loja = (linhas, mais = {}) => ({
  fonte: {
    id: 'loja', nome: 'Loja', camadas: [{ id: 'vendas', nome: 'Vendas', tabelas: { itens: {
      descricao: 'Vendas', ordem: 'dia', tipos: { dia: 'DATE', valor_reais: 'DECIMAL(19,4)', produto: 'VARCHAR' }, campos: { produto: 'Nome do produto' } } } }],
    conceitos: [{ id: 'caras', nome: 'Caras', descricao: 'Vendas caras', sql: "SELECT * FROM vendas.itens WHERE valor_reais > {{decisao}}",
      decisao: { pergunta: 'Quanto é caro?', padrao: 'cem', opcoes: [{ id: 'cem', nome: 'Cem', valor: '100' }, { id: 'dez', nome: 'Dez', valor: '10' }] } }], ...mais
  },
  linhas: { 'vendas.itens': linhas }
})
const LINHAS = [{ dia: '2026-12-01', valor_reais: 120.5, produto: 'Mesa' }, { dia: '2026-12-02', valor_reais: 20, produto: null }]
const enviar = async (pacote, cabecalhos = {}) => {
  const resposta = await fetch(base + '/v1/fontes', { method: 'PUT', body: gzipSync(JSON.stringify(pacote)), headers: { authorization: 'Bearer ' + CHAVE, 'content-encoding': 'gzip', ...cabecalhos } })
  return { status: resposta.status, corpo: await resposta.json() }
}
const pedir = async (caminho, corpo, method = corpo ? 'POST' : 'GET') => {
  const resposta = await fetch(base + caminho, { method, ...(corpo && { body: JSON.stringify(corpo), headers: { 'content-type': 'application/json' } }) })
  return resposta.json()
}
const contar = async sql => (await pedir('/v1/consulta', { sql })).linhas

test('começa vazio, recebe a primeira cópia e diz de quando ela é', async () => {
  assert.deepEqual(await pedir('/v1/catalogo'), { catalogos: [], conceitos: [], fontes: [] })
  const { status, corpo } = await enviar(loja(LINHAS))
  assert.deepEqual([status, corpo], [200, { mudou: true, linhas: { 'vendas.itens': 2 } }])
  const { fontes } = await pedir('/v1/catalogo')
  assert.ok(Date.now() - Date.parse(fontes[0].atualizado_em) < 60_000)
  const resultado = await pedir('/v1/consulta', { sql: 'SELECT dia, valor_reais, produto FROM vendas.itens ORDER BY dia' })
  assert.deepEqual(resultado.linhas, [['2026-12-01', 120.5, 'Mesa'], ['2026-12-02', 20, null]])
  assert.equal(resultado.atualizado_em, fontes[0].atualizado_em)
  const { campos } = await pedir('/v1/itens/vendas.itens')
  assert.deepEqual(campos.map(campo => campo.formato), [undefined, 'reais', undefined])
})

test('sem a chave certa nada entra, e quem lê não precisa dela', async () => {
  assert.equal((await enviar(loja(LINHAS), { authorization: 'Bearer outra' })).status, 401)
  assert.equal((await enviar(loja(LINHAS), { origin: 'http://localhost' })).status, 403)
  assert.deepEqual((await pedir('/v1/catalogo')).fontes, [])
})

test('a mesma cópia não cria outra versão, mas atualiza a hora', async () => {
  await enviar(loja(LINHAS))
  const antes = (await pedir('/v1/catalogo')).fontes[0].atualizado_em
  await new Promise(pronto => setTimeout(pronto, 5))
  assert.equal((await enviar(loja(LINHAS))).corpo.mudou, false)
  assert.ok((await pedir('/v1/catalogo')).fontes[0].atualizado_em > antes)
})

test('uma cópia com defeito é recusada e a anterior continua no ar', async () => {
  await enviar(loja(LINHAS))
  const ruins = [
    loja([{ dia: 'ontem', valor_reais: 1, produto: 'x' }]),
    loja(LINHAS, { conceitos: [{ id: 'quebrado', nome: 'Quebrado', sql: 'SELECT nada FROM vendas.itens' }] }),
    loja(LINHAS, { conceitos: [{ id: 'fora', nome: 'Fora', sql: `SELECT * FROM read_text('${fileURLToPath(import.meta.url).replaceAll('\\', '/')}')` }] }),
    { ...loja(LINHAS), linhas: {} },
    loja(LINHAS, { id: 'x"; DROP' })
  ]
  for (const ruim of ruins) assert.equal((await enviar(ruim)).status, 422, JSON.stringify(ruim.fonte.conceitos))
  assert.deepEqual(await contar('SELECT count(*) FROM vendas.itens'), [[2]])
  assert.equal(readdirSync(join(pasta, 'dados', 'versoes')).length, 1)
})

test('cada fonte é trocada sozinha, sem mexer na outra nem na escolha da pessoa', async () => {
  await enviar(loja(LINHAS))
  await pedir('/v1/itens/meu.caras/decisao', { opcao: 'dez' }, 'PUT')
  const outra = { fonte: { id: 'casa', nome: 'Casa', camadas: [{ id: 'sensores', nome: 'Sensores', tabelas: { luz: { tipos: { valor: 'BIGINT' } } } }] }, linhas: { 'sensores.luz': [{ valor: 7 }] } }
  assert.equal((await enviar(outra)).status, 200)
  assert.equal((await enviar(loja([...LINHAS, { dia: '2026-12-03', valor_reais: 50, produto: 'Copo' }]))).status, 200)
  assert.deepEqual(await contar('SELECT count(*) FROM meu.caras, sensores.luz WHERE valor = 7'), [[3]])
  const invasora = { ...outra, fonte: { ...outra.fonte, id: 'terceira' } }
  assert.equal((await enviar(invasora)).status, 409)
})

test('depois de reiniciar, os dados continuam lá', async () => {
  await enviar(loja(LINHAS))
  const segunda = await abrir()
  assert.deepEqual((await segunda.motor.consultar('SELECT count(*) FROM vendas.itens')).linhas, [[2]])
  await segunda.motor.fechar()
})

test('trocar a cópia no meio de várias leituras não derruba nenhuma', async () => {
  await enviar(loja(LINHAS))
  const leituras = Array.from({ length: 30 }, () => pedir('/v1/consulta', { sql: 'SELECT count(*) FROM vendas.itens, range(200000)' }))
  const trocas = [1, 2, 3].map(valor => enviar(loja([{ dia: '2026-12-01', valor_reais: valor, produto: 'x' }])))
  for (const troca of await Promise.all(trocas)) assert.equal(troca.status, 200)
  for (const leitura of await Promise.all(leituras)) assert.ok(leitura.linhas, JSON.stringify(leitura))
})

const python = ['python3', 'python'].find(nome => spawnSync(nome, ['--version']).status === 0)
test('o coletor lê um SQLite em uso, sem criar nada ao lado dele, e envia', { skip: !python && 'sem Python' }, async () => {
  const origem = join(pasta, 'origem')
  mkdirSync(origem)
  const banco = new DatabaseSync(join(origem, 'loja.sqlite'))
  banco.exec("PRAGMA journal_mode = WAL; CREATE TABLE vendas (dia TEXT, centavos INTEGER, produto TEXT, senha TEXT); INSERT INTO vendas VALUES ('2026-12-01', 12050, 'Mesa', 'segredo')")
  const antes = readdirSync(origem)
  const { fonte } = loja([])
  fonte.camadas[0].conexao = 'loja'
  fonte.camadas[0].tabelas.itens.consulta = 'SELECT dia, centavos / 100.0 AS valor_reais, produto FROM vendas'
  writeFileSync(join(pasta, 'pacote.json'), JSON.stringify(fonte))
  writeFileSync(join(pasta, 'chave'), CHAVE + '\n')
  writeFileSync(join(pasta, 'config.json'), JSON.stringify({ destino: base, chave: 'chave', pacote: 'pacote.json', conexoes: { loja: { tipo: 'sqlite', arquivo: join(origem, 'loja.sqlite') } } }))
  const rodar = (...mais) => new Promise(pronto => {
    let saida = ''
    const processo = spawn(python, [fileURLToPath(new URL('../coletor/coletor.py', import.meta.url)), join(pasta, 'config.json'), ...mais], { env: { ...process.env, PYTHONUTF8: '1' } })
    for (const canal of [processo.stdout, processo.stderr]) canal.on('data', parte => { saida += parte })
    processo.on('close', codigo => pronto([codigo, saida.trim()]))
  })
  assert.deepEqual(await rodar('--conferir'), [0, 'vendas.itens: 1 linhas'])
  assert.deepEqual((await pedir('/v1/catalogo')).fontes, [])
  assert.deepEqual(await rodar(), [0, 'coletor: loja atualizada, 1 linhas'])
  assert.deepEqual(readdirSync(origem), antes)
  banco.close()
  const { campos } = await pedir('/v1/itens/vendas.itens')
  assert.deepEqual(campos.map(campo => campo.nome), ['dia', 'valor_reais', 'produto'])
  writeFileSync(join(pasta, 'chave'), 'errada')
  assert.deepEqual(await rodar(), [1, 'coletor: o serviço de dados recusou: A chave de envio não confere.'])
})

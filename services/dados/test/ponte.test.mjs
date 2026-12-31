import { DuckDBInstance } from '@duckdb/node-api'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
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
const PIPELINE = { nome: 'Cargas', descricao: 'Arquivos da loja', etapas: [{
  id: 'bronze', nome: 'Bronze', descricao: 'Arquivos de entrada', tabelas: ['vendas.itens']
}] }
const enviarPipeline = pipeline => enviar({ ...FONTE, pipeline }, { 'vendas.itens': [{ valor: 1 }] })
const pedirArquivo = async (rota = 'arquivos', caminho, headers) => {
  const busca = caminho === undefined ? '' : '?' + new URLSearchParams({ caminho })
  const resposta = await fetch(`${base}/v1/pipelines/loja/bronze/${rota}${busca}`, { headers })
  return { status: resposta.status, corpo: await resposta.json() }
}
const responderArquivo = (pedido, corpo, headers = autorizado) => fetch(`${base}/v1/ponte/loja/${pedido.id}`, {
  method: 'PUT', body: gzipSync(JSON.stringify(corpo)), headers: { ...headers, 'content-encoding': 'gzip' }
})
const consultar = async (sql = 'SELECT valor FROM vendas.itens') => {
  const comecou = performance.now()
  const resposta = await fetch(base + '/v1/consulta', { method: 'POST', body: JSON.stringify({ sql }), headers: { 'content-type': 'application/json' } })
  const { linhas, parada } = await resposta.json()
  return { linhas, parada, ms: performance.now() - comecou }
}
/** O pedido da ponte precisa ter chegado ao serviço antes de alguém consultar. */
const naEspera = async () => { const pedido = esperar(); await pausa(50); return { pedido } }

test('a consulta acorda a ponte e já mostra o que ela acabou de ler', async () => {
  await entregar(1)
  const { pedido } = await naEspera()
  const juntas = [consultar(), consultar()]
  assert.deepEqual(await pedido, { ler: true })
  await entregar(2)
  for (const { linhas, parada } of await Promise.all(juntas)) assert.deepEqual([linhas, parada], [[[2]], undefined])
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
  const { linhas, ms, parada } = await consulta
  assert.deepEqual([linhas, parada], [[[1]], true])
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
  const { ms, parada } = await consultar()
  assert.ok(ms < LIMITE)
  assert.equal(parada, true)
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

test('guarda a pipeline, valida as etapas e mostra os endereços completos', async () => {
  const etapa = { ...PIPELINE.etapas[0], conexao: 'privada', pasta: '/privada' }
  for (const etapas of [[etapa, { ...etapa, id: 'BRONZE' }], [{ ...etapa, id: 'a/b' }], [{ ...etapa, nome: 2 }], [{ ...etapa, nomes: false }]]) {
    assert.equal((await enviarPipeline({ ...PIPELINE, etapas })).status, 422)
  }
  assert.equal((await enviarPipeline({ ...PIPELINE, etapas: [etapa] })).status, 200)
  assert.deepEqual(entrada.motor.definicao.fontes[0].pipeline, { ...PIPELINE, etapas: [{ ...PIPELINE.etapas[0], codigo: [], tem_arquivos: true }] })
  assert.deepEqual(await (await fetch(base + '/v1/pipelines')).json(), [{ ...PIPELINE, id: 'loja', etapas: [{
    ...PIPELINE.etapas[0], codigo: [], tem_arquivos: true, tabelas: [{ id: 'loja.vendas.itens', nome: 'itens', linhas: 1 }]
  }] }])
  assert.equal((await pedirArquivo('arquivos', '', { origin: 'http://localhost' })).status, 403)
  assert.equal((await pedirArquivo()).status, 503)
  assert.equal((await fetch(base + '/v1/pipelines/loja/outra/arquivos')).status, 404)
})

test('os arquivos entram na fila entre esperas, e a falha e o prazo chegam a quem pediu', async () => {
  await enviarPipeline(PIPELINE)
  await descer()
  await subir(0, { espera: 100 })
  assert.deepEqual(await esperar(), { ler: false })
  const lista = pedirArquivo()
  await pausa(20)
  const abrir = pedirArquivo('arquivo', 'sub/a')
  await pausa(20)
  const primeira = await esperar()
  assert.equal(primeira.ler, false)
  assert.deepEqual(primeira.pedido, { id: primeira.pedido.id, acao: 'listar', etapa: 'bronze', caminho: '' })
  assert.equal((await responderArquivo(primeira.pedido, {}, {})).status, 401)
  const segunda = esperar()
  const vazia = { pasta: 'sub', itens: [], cortado: false }
  assert.equal((await responderArquivo(primeira.pedido, vazia)).status, 200)
  assert.deepEqual(await lista, { status: 200, corpo: vazia })
  const { pedido } = await segunda
  assert.deepEqual(pedido, { id: pedido.id, acao: 'abrir', etapa: 'bronze', caminho: 'sub/a' })
  await responderArquivo(pedido, { erro: 'falhou' })
  assert.equal((await abrir).status, 502)
  const { pedido: semResposta } = await naEspera()
  const atraso = pedirArquivo()
  assert.equal((await semResposta).pedido.acao, 'listar')
  assert.equal((await atraso).status, 504)
})

test('mostra as execuções com o que cada uma trouxe, o código e pede uma nova', async () => {
  const automacao = (caminho, corpo) => fetch(`${base}/v1/pipelines/loja/${caminho}`, corpo ? { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } } : undefined).then(async resposta => ({ status: resposta.status, corpo: await resposta.json() }))
  await enviarPipeline(PIPELINE)
  for (const [caminho, corpo, status] of [['execucoes', false, 404], ['bronze/codigo', false, 404], ['rodar', true, 403]]) assert.equal((await automacao(caminho, corpo)).status, status)
  const novidades = `SELECT * FROM (VALUES ('2026-12-31T15:00:00Z', 'a.csv', 'Lido'), ('2026-12-31T15:00:07Z', 'solto.csv', 'Lido'), ('2026-12-31T15:00:10Z', 'b.csv', 'Parado')) AS n(quando, nome, texto);`
  const etapas = [{ ...PIPELINE.etapas[0], codigo: ['a.py'], tem_arquivos: false }]
  await enviarPipeline({ ...PIPELINE, etapas, execucoes: { novidades, pode_rodar: true } })
  const publica = (await (await fetch(base + '/v1/pipelines')).json())[0]
  assert.deepEqual([publica.execucoes, publica.etapas[0].codigo, publica.etapas[0].tem_arquivos], [{ pode_rodar: true }, ['a.py'], false])
  const responder = async (acao, resultado, pedido) => {
    const resposta = pedido()
    const { pedido: chegou } = await esperar()
    assert.equal(chegou.acao, acao)
    await responderArquivo(chegou, resultado)
    return resposta
  }
  const execucao = (id, inicio, fim) => ({ id, inicio: `2026-12-31T15:00:${inicio}Z`, fim: fim && `2026-12-31T15:00:${fim}Z`, situacao: 'certo', codigo: null, registro: [] })
  // Conhecida a ponte, os pedidos esperam por ela na fila.
  await descer()
  await subir(0, { espera: 50, validade: 60_000 })
  await esperar()
  const { corpo } = await responder('execucoes', { agenda: { ligada: true, proxima: null }, itens: [execucao('2', '10.500'), execucao('1', '00.400', '02.000')] }, () => automacao('execucoes'))
  assert.deepEqual(corpo.itens.map(({ id, novidades }) => [id, novidades]), [['2', [{ nome: 'b.csv', texto: 'Parado' }]], ['1', [{ nome: 'a.csv', texto: 'Lido' }]]])
  assert.deepEqual((await responder('codigo', { arquivos: [{ nome: 'a.py', texto: 'print()' }] }, () => automacao('bronze/codigo'))).corpo, [{ nome: 'a.py', texto: 'print()' }])
  assert.deepEqual(await responder('rodar', { pedido: true }, () => automacao('rodar', true)), { status: 200, corpo: { pedido: true } })
  assert.equal((await responder('rodar', { erro: 'arquivo_falhou' }, () => automacao('rodar', true))).status, 502)
})

test('um pedido de arquivo não encerra a leitura em andamento', async () => {
  await enviarPipeline(PIPELINE)
  const { pedido: leitura } = await naEspera()
  const consulta = consultar()
  assert.deepEqual(await leitura, { ler: true })
  const lista = pedirArquivo()
  await pausa(30)
  const { ler, pedido } = await esperar()
  assert.equal(ler, false)
  await responderArquivo(pedido, { pasta: '', itens: [], cortado: false })
  assert.equal((await lista).status, 200)
  assert.equal(entrada.motor.definicao.fontes[0].pipeline.nome, 'Cargas')
  await enviar({ ...FONTE, pipeline: PIPELINE }, { 'vendas.itens': [{ valor: 2 }] })
  assert.deepEqual((await consulta).linhas, [[2]])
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

const interpretes = ['python3', 'python'].map(nome => ({ nome, teste: spawnSync(nome, ['--version']) }))
const python = interpretes.find(({ teste }) => teste.status === 0)?.nome
const bloqueado = interpretes.some(({ teste }) => teste.error?.code === 'EPERM')
test('ponte.py entende os registros do systemd e só faz o que a configuração deixa', { skip: !python && 'sem Python' }, () => {
  const { status, stderr } = spawnSync(python, [fileURLToPath(new URL('ponte_teste.py', import.meta.url))], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' } })
  assert.equal(status, 0, stderr)
})

test('ponte.py lê na hora um SQLite em uso e os arquivos da automação, e volta sozinha quando o serviço cai', { skip: !python && (bloqueado ? 'o ambiente bloqueia iniciar o Python' : 'sem Python') }, async t => {
  const origem = join(pasta, 'origem')
  for (const nome of ['silver/x', 'gold', 'bronze/ab', 'bronze/vazia', 'bronze/muitos']) mkdirSync(join(origem, nome), { recursive: true })
  const banco = new DatabaseSync(join(origem, 'loja.sqlite'))
  banco.exec("PRAGMA journal_mode = WAL; CREATE TABLE vendas (dia TEXT, centavos INTEGER, senha TEXT); INSERT INTO vendas VALUES ('2026-12-01', 12050, 'segredo')")
  await parquet(join(origem, 'silver/x/a.parquet'), "SELECT DATE '2026-12-01' AS dia, 1250 AS centavos")
  writeFileSync(join(origem, 'gold/l1.json'), JSON.stringify({ lote: 'l1', itens: [{ tipo: 'a', regra: null }] }))
  writeFileSync(join(origem, 'gold/l1.report.json'), '{"outra": "coisa"}')
  const bronze = join(origem, 'bronze')
  const pdf = '%PDF-1.7\nexemplo'
  writeFileSync(join(bronze, 'ab/codigo'), pdf)
  writeFileSync(join(bronze, 'dados.pdf'), 'cidade,valor\nSão Paulo,42\n')
  writeFileSync(join(bronze, 'ocidental'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x80]))
  writeFileSync(join(bronze, 'grande-texto'), '😀'.repeat(200_001))
  writeFileSync(join(bronze, 'dados.csv'), '{"n":9007199254740993}')
  writeFileSync(join(bronze, 'extrato.csv'), 'dia,valor\n01/12/2026,"1.234,50"\n')
  writeFileSync(join(bronze, 'binario'), Buffer.from([0, 1, 2, 255]))
  writeFileSync(join(bronze, 'grande'), '')
  truncateSync(join(bronze, 'grande'), 10 * 1024 * 1024 + 1)
  await parquet(join(bronze, 'dados'), 'SELECT range AS n FROM range(201)')
  for (let i = 0; i < 1001; i++) writeFileSync(join(bronze, 'muitos', String(i).padStart(4, '0')), '')
  let atalho = true
  try { symlinkSync(join(origem, 'gold'), join(bronze, 'atalho'), 'junction') } catch (erro) {
    if (!['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(erro.code)) throw erro
    atalho = false
    t.diagnostic('sem permissão para criar atalho')
  }
  const antes = readdirSync(origem, { recursive: true })
  const fonte = { id: 'loja', nome: 'Loja', camadas: [{ id: 'fila', nome: 'Fila', conexao: 'fila', tabelas: { vendas: { tipos: { dia: 'DATE', valor_reais: 'DECIMAL(19,4)' }, consulta: 'SELECT dia, centavos / 100.0 AS valor_reais FROM vendas' } } }, ...camadas()] }
  fonte.pipeline = { ...PIPELINE, etapas: [{ ...PIPELINE.etapas[0], conexao: 'arquivos', pasta: 'bronze', tabelas: ['silver.linhas'],
    nomes: "SELECT 'codigo' AS arquivo, 'Nota fiscal' AS nome FROM silver.linhas;" }] }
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
  assert.equal(entrada.motor.definicao.fontes[0].pipeline.etapas[0].pasta, undefined)
  const abrir = async caminho => {
    const { status, corpo } = await pedirArquivo('arquivo', caminho)
    assert.equal(status, 200, JSON.stringify(corpo.erro))
    return corpo
  }
  const { corpo: lista } = await pedirArquivo()
  assert.equal(lista.pasta, realpathSync.native(bronze))
  assert.deepEqual([lista.itens.length, lista.cortado], [1000, true])
  assert.ok(!lista.itens.some(({ caminho }) => caminho.startsWith('atalho')))
  assert.ok(lista.itens.every(({ alterado_em }, i) => !i || alterado_em <= lista.itens[i - 1].alterado_em))
  rmSync(join(bronze, 'muitos'), { recursive: true })
  const { corpo: poucos } = await pedirArquivo()
  assert.equal(poucos.cortado, false)
  assert.equal(poucos.itens.length, 9)
  const sub = { itens: poucos.itens.filter(({ caminho }) => caminho.startsWith('ab/')) }
  assert.deepEqual(sub.itens.map(({ caminho, titulo }) => [caminho, titulo]), [['ab/codigo', 'Nota fiscal']])
  assert.equal(sub.itens[0].tamanho, pdf.length)
  assert.match(sub.itens[0].alterado_em, /Z$/)
  const nota = await abrir('ab/codigo')
  assert.deepEqual([nota.formato, nota.titulo, Buffer.from(nota.base64, 'base64').toString()], ['pdf', 'Nota fiscal', pdf])
  const dados = await abrir('dados')
  assert.deepEqual([dados.formato, dados.colunas, dados.linhas.length, dados.linhas.at(-1), dados.cortado],
    ['parquet', [{ nome: 'n', tipo: 'BIGINT' }], 200, [199], true])
  const json = await abrir('dados.csv')
  assert.deepEqual([json.formato, json.texto], ['json', '{\n  "n": 9007199254740993\n}'])
  const csv = await abrir('extrato.csv')
  assert.deepEqual([csv.formato, csv.colunas.map(({ nome }) => nome), csv.linhas], ['csv', ['dia', 'valor'], [['01/12/2026', '1.234,50']]])
  for (const [nome, esperado] of [['dados.pdf', 'cidade,valor\nSão Paulo,42\n'], ['ocidental', 'café €']]) {
    const { formato, texto, cortado } = await abrir(nome)
    assert.deepEqual([formato, texto, cortado], ['texto', esperado, false])
  }
  const longo = await abrir('grande-texto')
  assert.deepEqual([longo.formato, longo.texto, longo.cortado], ['texto', '😀'.repeat(200_000), true])
  assert.deepEqual(Object.keys(await abrir('binario')).sort(), ['alterado_em', 'formato', 'nome', 'tamanho'])
  assert.equal((await abrir('binario')).formato, 'binario')
  const grande = await abrir('grande')
  assert.deepEqual(grande, { nome: 'grande', tamanho: 10 * 1024 * 1024 + 1, alterado_em: grande.alterado_em, grande: true })
  for (const caminho of ['../gold/l1.json', join(origem, 'gold/l1.json'), '/gold/l1.json', ...(atalho ? ['atalho/l1.json'] : [])]) {
    assert.equal((await pedirArquivo('arquivo', caminho)).status, 400)
  }
  assert.equal((await pedirArquivo('arquivo', 'ab')).status, 400)
  assert.equal((await pedirArquivo('arquivo', 'ausente')).status, 404)
  banco.exec("INSERT INTO vendas VALUES ('2026-12-02', 50, 'segredo')")
  assert.deepEqual((await consultar('SELECT count(*) FROM fila.vendas')).linhas, [[2]])

  await descer()
  for (let i = 0; i < 100 && !saida.includes('não respondeu'); i++) await pausa(100)
  await subir(porta, { limite: 10_000 })
  banco.exec("INSERT INTO vendas VALUES ('2026-12-03', 50, 'segredo')")
  await ate('SELECT count(*) FROM fila.vendas', [[3]])
  banco.close()
  assert.deepEqual(readdirSync(origem, { recursive: true }).filter(nome => !/-(?:wal|shm)$/.test(nome)), antes.filter(nome => !/-(?:wal|shm)$|muitos/.test(nome)))
  assert.match(saida, /não respondeu/)
  assert.doesNotMatch(saida, /segredo|chave-de-teste|Nota fiscal|codigo|dados\.pdf|São Paulo/)
  processo.kill()
  await fim
})

const executarCodigo = async codigo => {
  const resposta = await fetch(base + '/v1/python', {
    method: 'POST', body: JSON.stringify({ codigo }), headers: { 'content-type': 'application/json' }
  })
  return { status: resposta.status, corpo: await resposta.json() }
}
const pythonLigado = async () => (await (await fetch(base + '/v1/workspace')).json()).python
const consultarCodigo = (id, consulta, fonte = 'loja', headers = autorizado) =>
  fetch(`${base}/v1/ponte/${fonte}/${id}/consulta`, {
    method: 'PUT', body: gzipSync(JSON.stringify({ consulta })), headers: { ...headers, 'content-encoding': 'gzip' }
  })

test('a ponte autentica, valida e encerra pedidos Python por fonte e id', { timeout: 10_000 }, async () => {
  await descer()
  await subir(0, { validade: 60_000, paciencia: 2000 })
  const enviarFonte = python => enviar({ ...FONTE, python }, { 'vendas.itens': [{ valor: 1 }] })
  await enviarFonte('true')
  const { pedido: semPython } = await naEspera()
  assert.equal(await pythonLigado(), false)
  ponte.fechar()
  await semPython
  await enviarFonte(true)
  const { pedido: espera } = await naEspera()
  assert.equal(await pythonLigado(), true)
  assert.equal((await executarCodigo(' ')).status, 400)
  assert.equal((await executarCodigo('x'.repeat(100_001))).status, 413)

  const codigo = 'spark.table("loja.vendas.itens")'
  const feito = executarCodigo(codigo)
  const { pedido } = await espera
  assert.deepEqual(pedido, { id: pedido.id, acao: 'python', codigo, tabelas: ['loja.vendas.itens'] })
  const naFila = executarCodigo('2')
  assert.equal((await consultarCodigo('0000', 'SELECT 1')).status, 404)
  assert.equal((await consultarCodigo(pedido.id, 'SELECT 1', 'outra')).status, 404)
  assert.equal((await consultarCodigo(pedido.id, 'SELECT 1', 'loja', {})).status, 401)
  assert.deepEqual(await (await consultarCodigo(pedido.id, 'SELECT valor FROM loja.vendas.itens')).json(),
    { nomes: ['valor'], tipos: ['BIGINT'], valores: [['1']] })
  assert.match((await (await consultarCodigo(pedido.id, 'DELETE FROM vendas.itens')).json()).erro, /só dá para consultar/)
  await responderArquivo(pedido, { fim: { colunas: [] } })
  assert.equal((await feito).corpo.erro.codigo, 'python_falhou')
  assert.equal((await consultarCodigo(pedido.id, 'SELECT 1')).status, 404)
  const { pedido: segundo } = await esperar()
  assert.equal(segundo.codigo, '2')
  assert.equal((await executarCodigo('3')).status, 429)
  await responderArquivo(segundo, { fim: { colunas: [], linhas: [], cortado: false, saida: 'dois' } })
  assert.equal((await naFila).corpo.saida, 'dois')
  assert.deepEqual([(await executarCodigo('1')).status, await pythonLigado()], [504, true])

  const { pedido: proximo } = await naEspera()
  const interrompido = executarCodigo('1')
  await proximo
  ponte.fechar()
  assert.equal((await interrompido).corpo.erro.codigo, 'ponte_desligada')
  assert.equal(await pythonLigado(), false)
})

const pythonPandas = interpretes.find(({ nome, teste }) => teste.status === 0 &&
  spawnSync(nome, ['-I', '-c', 'import pandas']).status === 0)?.nome
test('ponte.py roda Python e lê a fonte ao vivo durante o código', {
  skip: !pythonPandas && (bloqueado ? 'Python indisponível (EPERM)' : 'Python com pandas indisponível'),
  timeout: 30_000
}, async t => {
  const banco = new DatabaseSync(join(pasta, 'origem.sqlite'))
  t.after(() => banco.close())
  banco.exec('CREATE TABLE itens (valor INTEGER); INSERT INTO itens VALUES (1)')
  writeFileSync(join(pasta, 'pacote.json'), JSON.stringify({
    ...FONTE, camadas: [{ ...FONTE.camadas[0], conexao: 'loja', tabelas: {
      itens: { ...FONTE.camadas[0].tabelas.itens, consulta: 'SELECT valor FROM itens' }
    } }]
  }))
  writeFileSync(join(pasta, 'chave'), CHAVE)
  writeFileSync(join(pasta, 'config.json'), JSON.stringify({
    destino: base, chave: 'chave', pacote: 'pacote.json',
    conexoes: { loja: { tipo: 'sqlite', arquivo: join(pasta, 'origem.sqlite') } },
    python: { comando: [pythonPandas, '-I', '-X', 'utf8', fileURLToPath(new URL('../executar.py', import.meta.url))], prazo: 8 }
  }))
  const processo = spawn(pythonPandas, [fileURLToPath(new URL('../ponte/ponte.py', import.meta.url)), 'config.json'], {
    cwd: pasta, env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' }
  })
  let registro = ''
  for (const canal of [processo.stdout, processo.stderr]) canal.setEncoding('utf8').on('data', parte => { registro += parte })
  const saiu = new Promise(pronto => processo.once('close', pronto))
  t.after(async () => { processo.kill(); await saiu })
  const ate = async condicao => {
    for (let i = 0; i < 140; i++) {
      if (await condicao()) return
      await pausa(50)
    }
    assert.fail(registro)
  }
  await ate(async () => { await consultar(); return pythonLigado() })

  const sinal = join(pasta, 'iniciou'), liberar = join(pasta, 'liberar')
  const feito = executarCodigo([
    'import time', 'from pathlib import Path', 'from ailab import tabela',
    'df = tabela("loja.vendas.itens")', 'print("quantidade:", len(df))',
    `Path(${JSON.stringify(sinal)}).touch()`,
    `while not Path(${JSON.stringify(liberar)}).exists(): time.sleep(0.01)`, 'df'
  ].join('\n'))
  await ate(() => existsSync(sinal))
  const naFila = executarCodigo('1')
  banco.exec('UPDATE itens SET valor = 2')
  assert.deepEqual((await consultar()).linhas, [[2]])
  writeFileSync(liberar, '')
  const { status, corpo } = await feito
  assert.equal(status, 200)
  assert.deepEqual([corpo.linhas, corpo.saida], [[[1]], 'quantidade: 1\n'])
  assert.equal((await naFila).corpo.saida, '1\n')

  const caiu = await executarCodigo('import os\nos._exit(1)')
  assert.deepEqual([caiu.status, caiu.corpo.erro.codigo], [502, 'python_falhou'])
  const atrasou = await executarCodigo('import time\ntime.sleep(60)')
  assert.deepEqual([atrasou.status, atrasou.corpo.erro.codigo], [504, 'demorou'])
  const grande = await executarCodigo('import os, __main__\nos.write(__main__.envia.fileno(), b"x" * (8 * 1024 * 1024 + 1))')
  assert.deepEqual([grande.status, grande.corpo.erro.codigo], [502, 'python_falhou'])
  assert.equal(await pythonLigado(), true)
  processo.kill()
  await saiu
  await ate(async () => !await pythonLigado())
})

test('executar.py usa Spark sob demanda, preserva tipos e limita o resultado', {
  skip: !pythonPandas && (bloqueado ? 'Python indisponível (EPERM)' : 'Python com pandas indisponível')
}, () => {
  const resultado = spawnSync(pythonPandas, ['-B', '-I', '-X', 'utf8', fileURLToPath(new URL('spark_teste.py', import.meta.url))], { encoding: 'utf8' })
  assert.equal(resultado.status, 0, resultado.error?.message ?? resultado.stderr)
})

import { DuckDBInstance } from '@duckdb/node-api'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as pausa } from 'node:timers/promises'
import { afterEach, beforeEach, test } from 'node:test'
import { crc32, gzipSync, inflateRawSync } from 'node:zlib'
import { abrirEntrada } from '../entrada.mjs'
import { abrirMotor } from '../motor.mjs'
import { abrirPonte } from '../ponte.mjs'
import { abrirPython } from '../python.mjs'
import { criarServidor, fixo } from '../server.mjs'
import { abrirWorkspace } from '../workspace.mjs'

const RAIZ = '/v1/lab/pipelines'
const CHAVE = 'chave-de-teste-com-mais-de-32-letras'
const FONTE = { id: 'origem', nome: 'Origem', camadas: [{ id: 'lotes', nome: 'Lotes', tabelas: { itens: { tipos: { n: 'BIGINT' } } } }] }
let pasta, estado, agora, dados, workspace, servidor, ponte, base
const log = () => {}

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), 'ai-lab-proprio-'))
  estado = join(pasta, 'estado')
  agora = new Date('2026-06-01T09:00:00Z')
})

async function subir({ entrada = false, python } = {}) {
  const fontes = join(pasta, 'fontes')
  if (!entrada) {
    mkdirSync(fontes, { recursive: true })
    writeFileSync(join(fontes, 'catalogo.json'), JSON.stringify({ fontes: [], conceitos: [] }))
  }
  dados = entrada ? await abrirEntrada({ pasta: fontes, estado, log }) : fixo(await abrirMotor({ pasta: fontes, estado, log }))
  workspace = abrirWorkspace(estado)
  ponte = abrirPonte(dados.conferida, { espera: 1000, limite: 1000, validade: 60_000 })
  servidor = criarServidor(dados, workspace, { agora: () => agora, chave: CHAVE, ponte, python, log }).listen(0, '127.0.0.1')
  await once(servidor, 'listening')
  base = `http://127.0.0.1:${servidor.address().port}`
}

async function descer() {
  if (!servidor) return
  const fechado = servidor.lab.fechar()
  ponte.fechar()
  await new Promise(pronto => servidor.close(pronto))
  await fechado
  await dados.motor.fechar()
  workspace.fechar()
  servidor = undefined
}

afterEach(async () => {
  await descer()
  rmSync(pasta, { recursive: true, force: true, maxRetries: 3 })
})

async function pedir(rota, corpo, method = corpo === undefined ? 'GET' : 'POST') {
  const resposta = await fetch(base + rota, { method, ...(corpo !== undefined && {
    body: JSON.stringify(corpo), headers: { 'Content-Type': 'application/json' }
  }) })
  return { status: resposta.status, corpo: await resposta.json() }
}

async function certo(...args) {
  const { status, corpo } = await pedir(...args)
  assert.equal(status, 200, JSON.stringify(corpo))
  return corpo
}

const arquivo = (nome, texto, tipo = 'sql') => certo('/v1/arquivos', { nome, texto, tipo })
const salvar = (atual, mudancas) => certo(`${RAIZ}/${atual.id}`, { revisao: atual.revisao, ...mudancas }, 'PUT')
const destino = (arquivo, tabela, esquema = 'gold') => ({ arquivo: arquivo.id, esquema, tabela })
const executar = atual => certo(`${RAIZ}/${atual.id}/rodar`, {})
const execucoes = atual => certo(`${RAIZ}/${atual.id}/execucoes`)
const consulta = sql => certo('/v1/consulta', { sql })
const apagar = rota => pedir(rota, undefined, 'DELETE')

async function pipeline(nome, passos) {
  return salvar(await certo(RAIZ, { nome }), { passos })
}

async function terminou(atual, id) {
  for (let i = 0; i < 250; i++) {
    const execucao = (await execucoes(atual)).find(execucao => !id || id === execucao.id)
    if (execucao?.fim) return execucao
    await pausa(10)
  }
  assert.fail('A execução não terminou.')
}

const autorizado = { Authorization: 'Bearer ' + CHAVE }
async function enviar(rota, corpo) {
  const resposta = await fetch(base + rota, {
    method: 'PUT', body: gzipSync(JSON.stringify(corpo)), headers: { ...autorizado, 'Content-Encoding': 'gzip' }
  })
  return { status: resposta.status, corpo: await resposta.json() }
}
const entregar = (n, fonte = FONTE) => enviar('/v1/fontes', { fonte, linhas: { 'lotes.itens': [{ n }] } })

test('encadeia SQL, preserva tipos e só a pipeline grava no lab', async () => {
  await subir()
  assert.deepEqual((await certo('/v1/catalogo')).catalogos, [])
  const primeiro = await arquivo('Entrada', "SELECT DATE '2026-06-01' AS dia, 9007199254740993::BIGINT AS n, 1.2345::DECIMAL(19,4) AS total, 1234567890123456789012345678::HUGEINT AS grande; -- fim")
  const segundo = await arquivo('Cópia', 'SELECT * FROM lab.bronze.base')
  const atual = await pipeline('Resumo', [destino(primeiro, 'base', 'bronze'), destino(segundo, 'resumo', 'silver')])
  assert.ok((await certo('/v1/workspace')).pastas.some(pasta => pasta.id === atual.pasta && pasta.nome === atual.nome))
  assert.equal((await terminou(atual, (await executar(atual)).id)).situacao, 'certo')
  const resultado = await consulta('SELECT * FROM lab.silver.resumo')
  assert.deepEqual(resultado.colunas.map(({ tipo }) => tipo), ['DATE', 'BIGINT', 'DECIMAL(19,4)', 'HUGEINT'])
  assert.deepEqual(resultado.linhas, [['2026-06-01', '9007199254740993', 1.2345, '1234567890123456789012345678']])
  const { catalogos } = await certo('/v1/catalogo')
  assert.deepEqual(catalogos[0].esquemas.map(({ id }) => id).sort(), ['bronze', 'silver'])
  const item = await certo('/v1/itens/lab.silver.resumo')
  assert.deepEqual(item.linhagem.map(coluna => coluna.map(({ id }) => id)), [['lab.bronze.base'], ['lab.silver.resumo']])
  assert.match((await certo('/v1/contexto', { pergunta: 'Que dados existem?' })).catalogo, /lab\.silver\.resumo/)
  const proibida = await pedir('/v1/consulta', { sql: "COPY (SELECT 1) TO '" + join(estado, 'lab', 'indevido.parquet').replaceAll('\\', '/') + "'" })
  assert.equal(proibida.corpo.erro.codigo, 'so_leitura')
  assert.equal(readdirSync(join(estado, 'lab')).length, 2)
})

test('um passo com falha conserva a versão anterior e pula o próximo', async () => {
  await subir()
  const base = await arquivo('Base', 'SELECT 1 AS n')
  const copia = await arquivo('Cópia', 'SELECT n FROM lab.bronze.base')
  const vazio = await arquivo('Vazio', 'SELECT n FROM lab.silver.copia WHERE false')
  const atual = await pipeline('Sequência', [destino(base, 'base', 'bronze'), destino(copia, 'copia', 'silver'), destino(vazio, 'vazio')])
  await executar(atual)
  const primeira = await terminou(atual)
  assert.deepEqual(primeira.passos.map(passo => passo.linhas), [1, 1, 0])
  assert.deepEqual((await consulta('SELECT * FROM lab.gold.vazio')).colunas.map(({ nome, tipo }) => [nome, tipo]), [['n', 'INTEGER']])
  await certo('/v1/arquivos/' + base.id, { revisao: base.revisao, texto: 'SELECT 2 AS n' }, 'PUT')
  const erro = await certo('/v1/arquivos/' + copia.id, { revisao: copia.revisao, texto: "SELECT CASE WHEN i < 5000 THEN i ELSE error('dado inválido') END AS n FROM range(6000) t(i)" }, 'PUT')
  const falha = await terminou(atual, (await executar(atual)).id)
  assert.equal(falha.situacao, 'falhou')
  assert.deepEqual(falha.passos.map(passo => passo.situacao), ['certo', 'falhou', 'pulado'])
  assert.match(falha.passos[1].erro, /dado inválido/)
  assert.deepEqual((await consulta('SELECT * FROM lab.bronze.base')).linhas, [[2]])
  assert.deepEqual((await consulta('SELECT * FROM lab.silver.copia')).linhas, [[1]])

  for (const [texto, mensagem] of [['SELECT 1 AS n, 2 AS N', /repetidos/], ['SELECT 1', /nomes válidos/]]) {
    const { revisao } = await certo('/v1/arquivos/' + copia.id, { revisao: erro.revisao, texto }, 'PUT')
    erro.revisao = revisao
    const execucao = await terminou(atual, (await executar(atual)).id)
    assert.match(execucao.passos[1].erro, mensagem)
  }
  assert.equal((await execucoes(atual)).at(-1).id, primeira.id)
})

test('a troca de motor conserva o lab e o pacote não ocupa o nome reservado', async () => {
  await subir({ entrada: true })
  assert.equal((await entregar(1)).status, 200)
  const origem = await arquivo('Leitura', 'SELECT n FROM origem.lotes.itens')
  const atual = await pipeline('Leitura', [destino(origem, 'salva')])
  const execucao = await executar(atual)
  assert.equal((await entregar(2)).status, 200)
  assert.equal((await terminou(atual, execucao.id)).situacao, 'certo')
  const { linhas: guardadas } = await consulta('SELECT n FROM lab.gold.salva')
  assert.equal((await entregar(3)).status, 200)
  assert.deepEqual((await consulta('SELECT n FROM lab.gold.salva')).linhas, guardadas)
  assert.deepEqual((await consulta('SELECT n FROM origem.lotes.itens')).linhas, [[3]])
  const reservados = [
    { ...FONTE, id: 'Lab' },
    { ...FONTE, camadas: [{ ...FONTE.camadas[0], id: 'LAB' }] },
    { ...FONTE, camadas: [{ ...FONTE.camadas[0], esquema: 'lab.gold' }] },
    { ...FONTE, conceitos: [{ id: 'guardada', nome: 'Guardada', sql: 'SELECT * FROM lab.gold.salva' }] }
  ]
  for (const fonte of reservados) {
    const { status, corpo } = await entregar(4, fonte)
    assert.equal(status, 422)
    assert.match(corpo.erro.mensagem, /lab/i)
  }
})

test('reinicia com as tabelas, limpa órfãos e encerra a execução interrompida', async () => {
  await subir()
  const sql = await arquivo('Dados', 'SELECT 1 AS n')
  const atual = await pipeline('Dados', [destino(sql, 'dados'), destino(sql, 'segundo'), destino(sql, 'terceiro')])
  const execucao = await terminou(atual, (await executar(atual)).id)
  await descer()
  execucao.situacao = 'rodando'
  execucao.fim = null
  Object.assign(execucao.passos[1], { situacao: 'rodando', fim: null, linhas: null })
  Object.assign(execucao.passos[2], { situacao: 'esperando', inicio: null, fim: null, linhas: null })
  const banco = new DatabaseSync(join(estado, 'workspace.sqlite'))
  banco.prepare('UPDATE lab_execucoes SET fim = NULL, execucao = ? WHERE id = ?').run(JSON.stringify(execucao), execucao.id)
  banco.close()
  writeFileSync(join(estado, 'lab', 'entrada.orfa.parquet'), 'incompleto')
  await subir()
  assert.deepEqual((await consulta('SELECT n FROM lab.gold.dados')).linhas, [[1]])
  assert.equal(readdirSync(join(estado, 'lab')).length, 3)
  const [recuperada] = await execucoes(atual)
  assert.equal(recuperada.situacao, 'falhou')
  assert.equal(recuperada.fim, agora.toISOString())
  assert.deepEqual(recuperada.passos.map(passo => passo.situacao), ['certo', 'falhou', 'pulado'])
  assert.equal(recuperada.passos[1].erro, 'O serviço parou no meio.')
  assert.equal((await certo(RAIZ))[0].rodando, false)
})

test('valida revisão, destino e arquivo em uso, e retira as tabelas que saem', async () => {
  await subir()
  const sql = await arquivo('Dados', 'SELECT 1 AS n')
  let atual = await pipeline('Primeira', [destino(sql, 'dados')])
  const outra = await certo(RAIZ, { nome: 'Segunda' })
  const rota = `${RAIZ}/${atual.id}`
  assert.deepEqual((await certo(RAIZ)).map(({ nome }) => nome), ['Primeira', 'Segunda'])
  assert.equal((await pedir(rota, { revisao: atual.revisao - 1, nome: 'Outro' }, 'PUT')).corpo.erro.codigo, 'conflito')
  const repetida = await pedir(`${RAIZ}/${outra.id}`, { revisao: 1, passos: [destino(sql, 'DADOS')] }, 'PUT')
  assert.equal(repetida.status, 409)
  assert.equal(repetida.corpo.erro.codigo, 'tabela_repetida')
  assert.match(repetida.corpo.erro.mensagem, /Primeira/)
  const emUso = await apagar('/v1/arquivos/' + sql.id)
  assert.equal(emUso.status, 409)
  assert.deepEqual(emUso.corpo.erro, { codigo: 'em_uso', mensagem: 'Este arquivo é um passo da pipeline Primeira. Tire o passo antes de apagar.' })
  assert.equal((await pedir(`${RAIZ}/${outra.id}/rodar`, {})).status, 400)
  for (const mudancas of [
    { nome: '' }, { horario: { hora: '24:00', fuso: 'UTC' } }, { horario: { hora: '05:00', fuso: 'Fuso/Invalido' } },
    { passos: [{ ...destino(sql, 'dados'), arquivo: 'ausente' }] }, { passos: [destino(sql, '9dados')] },
    { passos: [destino(sql, 'dados', 'outro')] }, { passos: Array.from({ length: 31 }, () => destino(sql, 'dados')) }
  ]) {
    const { status, corpo } = await pedir(rota, { revisao: atual.revisao, ...mudancas }, 'PUT')
    assert.equal(status, 400)
    assert.equal(corpo.erro.codigo, 'invalido')
  }

  await terminou(atual, (await executar(atual)).id)
  atual = await salvar(atual, { passos: [{ ...atual.passos[0], tabela: 'mudada' }] })
  assert.equal((await pedir('/v1/itens/lab.gold.dados')).status, 404)
  assert.deepEqual((await certo('/v1/catalogo')).catalogos, [])
  await terminou(atual, (await executar(atual)).id)
  assert.equal((await apagar(rota)).status, 200)
  assert.equal((await pedir('/v1/itens/lab.gold.mudada')).status, 404)
  assert.equal((await pedir(rota + '/execucoes')).status, 404)
  assert.deepEqual(readdirSync(join(estado, 'lab')), [])
  const guardados = await certo('/v1/workspace')
  assert.ok(guardados.pastas.some(({ id }) => id === atual.pasta))
  assert.ok(guardados.arquivos.some(({ id }) => id === sql.id))
})

test('a agenda roda na hora, uma vez por dia, e recupera o dia depois de reiniciar', async () => {
  await subir()
  const sql = await arquivo('Dia', 'SELECT 1 AS n')
  const horario = { hora: '07:00', fuso: 'America/Sao_Paulo' }
  let atual = await pipeline('Diária', [destino(sql, 'dia')])
  atual = await salvar(atual, { horario })
  assert.equal(atual.proxima, '2026-06-01T10:00:00.000Z')
  await servidor.lab.agendar(agora)
  assert.deepEqual(await execucoes(atual), [])
  agora = new Date('2026-06-01T10:00:00Z')
  await servidor.lab.agendar(agora)
  assert.equal((await terminou(atual)).origem, 'horario')
  await servidor.lab.agendar(agora)
  assert.equal((await execucoes(atual)).length, 1)
  await descer()

  agora = new Date('2026-06-02T14:00:00Z')
  await subir()
  await terminou(atual)
  assert.equal((await execucoes(atual)).length, 2)
  assert.equal((await certo(RAIZ))[0].proxima, '2026-06-03T10:00:00.000Z')
  await descer()
  await subir()
  assert.equal((await execucoes(atual)).length, 2)

  let tarde = await pipeline('Tarde', [destino(sql, 'tarde')])
  tarde = await salvar(tarde, { horario })
  assert.equal(tarde.proxima, '2026-06-03T10:00:00.000Z')
  await servidor.lab.agendar(agora)
  assert.deepEqual(await execucoes(tarde), [])
  tarde = await salvar(tarde, { horario: { ...horario, hora: '06:00' } })
  assert.equal(tarde.proxima, '2026-06-03T09:00:00.000Z')
  tarde = await salvar(tarde, { horario: { ...horario, hora: '12:00' } })
  assert.equal(tarde.proxima, '2026-06-02T15:00:00.000Z')
  agora = new Date('2026-06-02T15:00:00Z')
  await servidor.lab.agendar(agora)
  assert.equal((await terminou(tarde)).origem, 'horario')
  tarde = await salvar(tarde, { horario: { ...horario, hora: '13:00' } })
  assert.equal(tarde.proxima, '2026-06-03T16:00:00.000Z')
})

test('a agenda usa o primeiro instante da hora repetida ou depois da hora que sumiu', async () => {
  agora = new Date('2026-03-08T06:00:00Z')
  await subir()
  const sql = await arquivo('Dia', 'SELECT 1 AS n')
  let atual = await pipeline('Mudança de hora', [destino(sql, 'dia')])
  atual = await salvar(atual, { horario: { hora: '02:30', fuso: 'America/New_York' } })
  assert.equal(atual.proxima, '2026-03-08T07:00:00.000Z')
  agora = new Date('2026-03-08T07:00:00Z')
  await servidor.lab.agendar(agora)
  const primeira = await terminou(atual)
  assert.equal((await certo(RAIZ))[0].proxima, '2026-03-09T06:30:00.000Z')

  agora = new Date('2026-11-01T04:00:00Z')
  atual = await salvar(atual, { horario: { hora: '01:30', fuso: 'America/New_York' } })
  assert.equal(atual.proxima, '2026-11-01T05:30:00.000Z')
  agora = new Date('2026-11-01T06:10:00Z')
  await servidor.lab.agendar(agora)
  assert.notEqual((await terminou(atual)).id, primeira.id)
  assert.equal((await certo(RAIZ))[0].proxima, '2026-11-02T06:30:00.000Z')
})

test('valida o Parquet externo, converte datas e deixa o passo atual terminar ao fechar', async () => {
  const caminho = join(pasta, 'externo.parquet')
  const banco = await DuckDBInstance.create(':memory:')
  const conexao = await banco.connect()
  try {
    await conexao.run(`COPY (SELECT TIMESTAMP '2026-06-01 00:00:00' AS dia, TIMESTAMP '2026-06-01 12:00:00' AS instante, 9007199254740993::BIGINT AS n, 'a' AS nome
      UNION ALL SELECT NULL, NULL, NULL, NULL) TO '${caminho.replaceAll("'", "''")}' (FORMAT parquet)`)
  } finally {
    conexao.closeSync()
    banco.closeSync()
  }
  const parquet = readFileSync(caminho).toString('base64')
  const iniciou = Promise.withResolvers()
  const liberar = Promise.withResolvers()
  let resposta = Buffer.from('não é Parquet').toString('base64')
  await subir({ python: async (_codigo, _buscar, _tabelas, gravar) => {
    assert.equal(gravar, true)
    if (resposta === parquet) {
      iniciou.resolve()
      await liberar.promise
    }
    return { colunas: [], linhas: [], cortado: false, saida: '', parquet: resposta }
  } })
  const py = await arquivo('Python', 'tabela', 'python')
  const sql = await arquivo('SQL', 'SELECT 1 AS n')
  const atual = await pipeline('Validação', [destino(py, 'validada'), destino(sql, 'depois')])
  const ruim = await terminou(atual, (await executar(atual)).id)
  assert.match(ruim.passos[0].erro, /Não foi possível ler a tabela Parquet/)
  assert.deepEqual(readdirSync(join(estado, 'lab')), [])

  resposta = parquet
  const id = (await executar(atual)).id
  await iniciou.promise
  const fechado = servidor.lab.fechar()
  liberar.resolve()
  await fechado
  const execucao = await terminou(atual, id)
  assert.deepEqual(execucao.passos.map(passo => passo.situacao), ['certo', 'falhou'])
  assert.equal(execucao.passos[1].erro, 'O serviço parou no meio.')
  assert.equal(readdirSync(join(estado, 'lab')).length, 1)
  const resultado = await consulta('SELECT * FROM lab.gold.validada')
  assert.deepEqual(resultado.colunas.map(({ tipo }) => tipo), ['DATE', 'TIMESTAMP', 'BIGINT', 'VARCHAR'])
  assert.deepEqual(resultado.linhas, [['2026-06-01', '2026-06-01 12:00:00', '9007199254740993', 'a'], [null, null, null, null]])
})

/** Lê as partes de um zip pelo índice, como o Excel faz. */
function abrirZip(bytes) {
  const fim = bytes.lastIndexOf('PK\x05\x06', undefined, 'latin1'), partes = {}
  let em = bytes.readUInt32LE(fim + 16)
  for (let i = 0; i < bytes.readUInt16LE(fim + 10); i++) {
    const [soma, menor, maior, letras] = [16, 20, 24].map(onde => bytes.readUInt32LE(em + onde)).concat(bytes.readUInt16LE(em + 28))
    const nome = bytes.toString('utf8', em + 46, em + 46 + letras), inicio = bytes.readUInt32LE(em + 42)
    const de = inicio + 30 + bytes.readUInt16LE(inicio + 26) + bytes.readUInt16LE(inicio + 28)
    const conteudo = inflateRawSync(bytes.subarray(de, de + menor))
    assert.deepEqual([conteudo.length, crc32(conteudo)], [maior, soma], nome)
    partes[nome] = conteudo.toString()
    em += 46 + letras
  }
  return partes
}
async function baixar(corpo) {
  const resposta = await fetch(base + '/v1/consulta/arquivo', { method: 'POST', body: JSON.stringify(corpo), headers: { 'Content-Type': 'application/json' } })
  return { status: resposta.status, bytes: Buffer.from(await resposta.arrayBuffer()) }
}

test('baixar traz todas as linhas em CSV e Excel e não deixa arquivo no servidor', async () => {
  let gravou
  await subir({ python: async (_codigo, _buscar, _tabelas, gravar) => {
    gravou = gravar
    return { colunas: [], linhas: [], saida: '', cortado: false, parquet: readFileSync(join(pasta, 'py.parquet')).toString('base64') }
  } })
  const codigo = `SELECT i::INTEGER AS n, 'ação, "' || i || '" <&>' AS "Nome & tal", DATE '2026-01-01' + i::INTEGER AS dia, TIMESTAMP '2026-01-01 12:00:00' AS hora,
    12.50::DECIMAL(10, 2) AS valor, i % 2 = 0 AS par, NULL AS nada, repeat('x', 500) AS longo, 9007199254740993 AS enorme FROM range(5000) t(i) ORDER BY i`
  const csv = await baixar({ codigo, tipo: 'sql', formato: 'csv' })
  assert.equal(csv.status, 200)
  const linhas = csv.bytes.toString().split('\r\n')
  assert.equal(linhas.length, 5002)
  assert.equal(linhas[0], '\ufeffn,Nome & tal,dia,hora,valor,par,nada,longo,enorme')
  assert.equal(linhas[5000], `4999,"ação, ""4999"" <&>",2039-09-09,2026-01-01 12:00:00,12.50,false,,${'x'.repeat(500)},9007199254740993`)

  const excel = await baixar({ codigo, tipo: 'sql', formato: 'xlsx' })
  const folha = abrirZip(excel.bytes)['xl/worksheets/sheet1.xml']
  assert.equal(folha.match(/<row>/g).length, 5001)
  assert.ok(folha.includes('Nome &amp; tal'))
  assert.ok(folha.includes('<c><v>0</v></c><c t="inlineStr"><is><t xml:space="preserve">ação, "0" &lt;&amp;&gt;</t></is></c><c s="1"><v>46023</v></c><c s="2"><v>46023.5</v></c><c><v>12.5</v></c><c t="b"><v>1</v></c><c/>'.replaceAll('"0"', '&quot;0&quot;')))
  assert.ok(folha.includes('>9007199254740993</t>'))

  const banco = await (await DuckDBInstance.create()).connect()
  await banco.run(`COPY (SELECT i AS n FROM range(1500) t(i)) TO '${join(pasta, 'py.parquet').replaceAll("'", "''")}' (FORMAT parquet)`)
  banco.closeSync()
  const py = await baixar({ codigo: 'tabela', tipo: 'python', formato: 'csv' })
  assert.equal(py.bytes.toString().trimEnd().split('\r\n').length, 1501)
  assert.equal(gravou, true)

  for (const [corpo, mensagem] of [[{ codigo: 'DELETE FROM x', tipo: 'sql', formato: 'csv' }, /./], [{ codigo: 'SELECT 1', tipo: 'sql', formato: 'pdf' }, /CSV ou Excel/],
    [{ codigo: 'SELECT 1 FROM range(1048576)', tipo: 'sql', formato: 'xlsx' }, /Baixe em CSV/]]) {
    const { status, corpo: { erro } } = await pedir('/v1/consulta/arquivo', corpo)
    assert.ok(status >= 400)
    assert.match(erro.mensagem, mensagem)
  }
  assert.deepEqual(readdirSync(join(estado, 'lab')), [])
})

const interpretes = [...new Set([process.env.DADOS_PYTHON, 'python3', 'python'].filter(Boolean))]
const python = interpretes.find(comando => spawnSync(comando, ['-I', '-c', 'import pandas, pyarrow'], { timeout: 3500 }).status === 0)
test('Python grava todas as linhas do pandas, preservando datas, inteiros, texto e nulos', {
  skip: !python && 'sem Python executável com pandas e pyarrow', timeout: 8000
}, async () => {
  await subir({ python: abrirPython({ comando: python, prazoMs: 6000, log }) })
  const py = await arquivo('Pandas', `import pandas as pd
print('x' * 2100)
pd.DataFrame({'dia': pd.to_datetime(['2026-06-01', None] * 601), 'n': pd.array([9007199254740993, None] * 601, dtype='Int64'), 'nome': ['a', None] * 601})`, 'python')
  const atual = await pipeline('Pandas', [destino(py, 'tabela')])
  const execucao = await terminou(atual, (await executar(atual)).id)
  assert.equal(execucao.situacao, 'certo', execucao.passos[0].erro)
  assert.equal(execucao.passos[0].linhas, 1202)
  assert.equal(execucao.passos[0].saida, 'x'.repeat(2000))
  const resultado = await consulta('SELECT * FROM lab.gold.tabela LIMIT 2')
  assert.deepEqual(resultado.colunas.map(({ nome, tipo }) => [nome, tipo]), [['dia', 'DATE'], ['n', 'BIGINT'], ['nome', 'VARCHAR']])
  assert.deepEqual(resultado.linhas, [['2026-06-01', '9007199254740993', 'a'], [null, null, null]])
})

test('uma ponte antiga recebe gravar, falha sem Parquet e libera a vez da próxima pipeline', async () => {
  await subir({ entrada: true })
  assert.equal((await entregar(1, { ...FONTE, python: true })).status, 200)
  const py = await arquivo('Python', 'spark.table("origem.lotes.itens")', 'python')
  const sql = await arquivo('SQL', 'SELECT 1 AS n')
  const atual = await pipeline('Python', [destino(py, 'python')])
  const depois = await pipeline('SQL', [destino(sql, 'sql')])
  const espera = fetch(base + '/v1/ponte/origem', { headers: autorizado }).then(resposta => resposta.json())
  const id = (await executar(atual)).id
  const { pedido } = await espera
  assert.equal(pedido.gravar, true)
  const fila = (await executar(depois)).id
  assert.equal((await pedir(`${RAIZ}/${atual.id}/rodar`, {})).corpo.erro.codigo, 'ja_roda')
  assert.equal((await apagar(`${RAIZ}/${atual.id}`)).corpo.erro.codigo, 'ja_roda')
  assert.equal((await pedir(`${RAIZ}/${depois.id}`, { revisao: depois.revisao, passos: [] }, 'PUT')).corpo.erro.codigo, 'ja_roda')
  assert.equal((await execucoes(depois))[0].passos[0].situacao, 'esperando')
  await certo('/v1/arquivos/' + sql.id, { revisao: sql.revisao, texto: 'SELECT 2 AS n' }, 'PUT')
  assert.equal((await enviar(`/v1/ponte/origem/${pedido.id}`, { fim: { colunas: [], linhas: [], cortado: false, saida: '' } })).status, 200)
  const falha = await terminou(atual, id)
  assert.equal(falha.passos[0].erro, 'Atualize a ponte na máquina da fonte.')
  assert.equal((await terminou(depois, fila)).situacao, 'certo')
  assert.deepEqual((await consulta('SELECT n FROM lab.gold.sql')).linhas, [[2]])
})

import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { setTimeout as pausa } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import { abrirEntrada } from '../entrada.mjs'
import { criarServidor } from '../server.mjs'
import { abrirWorkspace } from '../workspace.mjs'

const RAIZ = '/v1/ontologias'
const LAB = '/v1/lab/pipelines'
const CHAVE = 'chave-de-teste-com-mais-de-32-letras'
const LITERAL = "Peça d'água; DROP TABLE itens; -- {{decisao}}"
const ESPECIAL = 'Descrição "Curta"'
const LINHAS = [
  { codigo: 1, trecho: LITERAL, valor_reais: 10, destino: '1' },
  { codigo: 1, trecho: 'Peça parecida', valor_reais: 20, destino: '9' },
  { codigo: 2, trecho: '', valor_reais: 30, destino: null },
  { codigo: null, trecho: null, valor_reais: 40, destino: '2' }
]
function pacote({ mudou = false, semBase = false } = {}) {
  const esquema = 'origem.dados'
  const tabela = semBase ? 'outra' : 'itens'
  return {
    fonte: {
      id: 'origem', nome: 'Origem', camadas: [{ id: 'lotes', nome: 'Lotes', esquema, tabelas: {
        [tabela]: { tipos: { codigo: 'INTEGER', trecho: 'VARCHAR', valor_reais: 'INTEGER', destino: 'VARCHAR' } }
      } }],
      conceitos: semBase ? [] : [
        { id: 'vitrine', nome: 'Vitrine', formatos: { preco: 'reais' },
          sql: 'SELECT codigo, trecho AS "Descrição ""Curta""", valor_reais AS preco, destino FROM origem.dados.itens' },
        { id: 'numeros', nome: 'Números', sql: 'SELECT trecho::INTEGER AS numero FROM origem.dados.itens' }
      ]
    },
    linhas: { ['lotes.' + tabela]: mudou ? LINHAS.slice(0, 3) : LINHAS }
  }
}

let pasta, dados, workspace, servidor, url
beforeEach(async () => {
  pasta = mkdtempSync(join(tmpdir(), 'ai-lab-ontologia-'))
  dados = await abrirEntrada({ pasta: join(pasta, 'dados'), estado: join(pasta, 'estado'), log() {} })
  workspace = abrirWorkspace(join(pasta, 'estado'))
  servidor = criarServidor(dados, workspace, { chave: CHAVE, log() {} }).listen(0, '127.0.0.1')
  await once(servidor, 'listening')
  url = 'http://127.0.0.1:' + servidor.address().port
})
afterEach(async () => {
  await servidor.lab.fechar()
  await new Promise(pronto => servidor.close(pronto))
  await dados.motor.fechar()
  workspace.fechar()
  rmSync(pasta, { recursive: true, force: true })
})

async function pedir(rota, corpo, method = corpo === undefined ? 'GET' : 'POST') {
  const resposta = await fetch(url + rota, { method, ...(corpo !== undefined && {
    body: JSON.stringify(corpo), headers: { 'Content-Type': 'application/json' }
  }) })
  return { status: resposta.status, corpo: await resposta.json() }
}
async function certo(...args) {
  const { status, corpo } = await pedir(...args)
  assert.equal(status, 200, JSON.stringify(corpo))
  return corpo
}
async function enviar(pacote) {
  const resposta = await fetch(url + '/v1/fontes', {
    method: 'PUT', body: gzipSync(JSON.stringify(pacote)),
    headers: { 'Content-Encoding': 'gzip', Authorization: 'Bearer ' + CHAVE }
  })
  return { status: resposta.status, corpo: await resposta.json() }
}
async function receber(opcoes) {
  const { status, corpo } = await enviar(pacote(opcoes))
  assert.equal(status, 200, JSON.stringify(corpo))
}
const campo = (coluna, nome = coluna, descricao = '') => ({ coluna, nome, descricao })
const conceito = (id, mudancas = {}) => ({
  id, nome: id, descricao: '', base: 'origem.dados.itens', chave: null,
  campos: [campo('codigo')], filtros: [], ligacoes: [], x: 1, y: 2, ...mudancas
})
const criar = (nome = 'Mapa') => certo(RAIZ, { nome })
const salvar = (atual, mudancas) => certo(RAIZ + '/' + atual.id, { revisao: atual.revisao, ...mudancas }, 'PUT')
const consultar = sql => certo('/v1/consulta', { sql })
const item = endereco => certo('/v1/itens/' + endereco)

test('cria, valida, ordena, guarda por revisão e apaga visões e nomes', async () => {
  await receber()
  const mapa = await criar('  Áreas Úteis  ')
  const repetido = await criar('Áreas Úteis')
  const outro = await criar('Acervo')
  assert.deepEqual([mapa.id, repetido.id, outro.id], ['areas_uteis', 'areas_uteis_2', 'acervo'])
  const longo = await criar('1 ' + 'x'.repeat(100))
  assert.match(longo.id, /^[a-z][a-z0-9_]{59}$/)
  assert.equal((await criar(longo.nome)).id.length, 60)
  assert.deepEqual(mapa.conceitos, [])
  assert.equal((await pedir(RAIZ, { nome: ' ' })).corpo.erro.codigo, 'invalido')

  const rascunho = conceito('item', { extra: true, campos: [{ ...campo('codigo'), extra: true }] })
  const ligacao = { id: 'par', nome: 'Par', coluna: 'codigo', alvo: 'item' }
  for (const conceitos of [
    [rascunho, conceito('ITEM')], [conceito('1item')], [conceito('item', { base: 'ontologia.outro.item' })],
    [conceito('item', { campos: [campo('codigo'), campo('CODIGO', 'outro')] })],
    [conceito('item', { campos: [campo('codigo'), campo('trecho', 'CODIGO')] })],
    [conceito('item', { chave: 'trecho' })], [conceito('item', { ligacoes: [ligacao] })],
    [conceito('item', { x: null })],
    [conceito('item', { filtros: [{ coluna: 'codigo', operador: 'igual' }] })]
  ]) {
    const resposta = await pedir(RAIZ + '/' + mapa.id, { revisao: mapa.revisao, conceitos }, 'PUT')
    assert.equal(resposta.status, 400, JSON.stringify(conceitos))
    assert.equal(resposta.corpo.erro.codigo, 'invalido')
  }
  let atual = await salvar(mapa, { conceitos: [rascunho], nome: 'Zonas', descricao: 'Mapa de itens' })
  assert.equal(atual.revisao, mapa.revisao + 1)
  assert.equal(atual.conceitos[0].endereco, 'ontologia.areas_uteis.item')
  assert.equal(atual.conceitos[0].linhas, 4)
  assert.equal(atual.conceitos[0].repetidas, null)
  assert.equal(atual.conceitos[0].extra, undefined)
  assert.deepEqual(atual.conceitos[0].campos, [campo('codigo')])
  const conflito = await pedir(RAIZ + '/' + mapa.id, { revisao: mapa.revisao }, 'PUT')
  assert.deepEqual(conflito, { status: 409, corpo: { erro: {
    codigo: 'conflito', mensagem: 'Esta ontologia mudou em outra janela. Abra de novo para continuar.'
  } } })
  assert.deepEqual((await certo(RAIZ)).map(({ nome }) => nome), [longo.nome, longo.nome, 'Acervo', 'Áreas Úteis', 'Zonas'])
  assert.deepEqual((await consultar('SELECT count(*) FROM ontologia.areas_uteis.item')).linhas, [[4]])
  const catalogo = (await certo('/v1/catalogo')).catalogos.find(({ id }) => id === 'ontologia')
  assert.deepEqual(catalogo.esquemas[0].tabelas.map(({ id }) => id), ['ontologia.areas_uteis.item'])

  atual = await salvar(atual, { conceitos: [conceito('novo')] })
  assert.equal((await pedir('/v1/itens/ontologia.areas_uteis.item')).status, 404)
  assert.equal((await pedir('/v1/consulta', { sql: 'SELECT * FROM ontologia.areas_uteis.item' })).status, 400)
  assert.equal((await pedir('/v1/consulta', { sql: 'SELECT * FROM meu.novo' })).status, 400)
  assert.deepEqual(await certo(RAIZ + '/' + atual.id, undefined, 'DELETE'), { id: atual.id })
  assert.equal((await pedir('/v1/itens/ontologia.areas_uteis.novo')).status, 404)
  assert.ok(!(await certo(RAIZ)).some(({ id }) => id === atual.id))
})

test('filtra, conta chaves e ligações, herda origem e se recupera quando a ponte troca a base', async () => {
  await receber()
  const mapa = await criar()
  const base = 'conceitos.geral.vitrine'
  const foco = conceito('pecas', {
    base, chave: 'codigo', campos: [campo('codigo', 'numero'), campo(ESPECIAL, 'rotulo', 'Rótulo da peça'),
      campo('preco', 'total'), campo('destino', 'referencia')],
    ligacoes: [
      { id: 'alvo', nome: 'Item de destino', coluna: 'destino', alvo: 'alvos' },
      { id: 'si', nome: 'Mesmo item', coluna: 'destino', alvo: 'pecas' }
    ]
  })
  const casos = [
    ['igual', ESPECIAL, LITERAL, 1],
    ['diferente', ESPECIAL, LITERAL, 3],
    ['maior', 'preco', '20', 2],
    ['menor', 'preco', '20', 1],
    ['contem', ESPECIAL, "D'ÁGUA; DROP", 1],
    ['vazio', ESPECIAL, undefined, 2],
    ['preenchido', ESPECIAL, '', 2]
  ]
  const filtros = casos.map(([operador, coluna, valor]) => conceito(operador, { base, filtros: [{ coluna, operador, valor }] }))
  const atual = await salvar(mapa, { conceitos: [
    foco, conceito('alvos', { chave: 'codigo', campos: [campo('codigo', 'id_item')], filtros: [{ coluna: 'codigo', operador: 'maior', valor: '0' }] }),
    ...filtros, conceito('ambos', { base, filtros: [{ coluna: 'preco', operador: 'maior', valor: '10' },
      { coluna: 'preco', operador: 'menor', valor: '40' }] }),
    conceito('incompativel', { filtros: [{ coluna: 'codigo', operador: 'igual', valor: 'abc' }] }),
    conceito('sem_coluna', { campos: [campo('sumiu')] }),
    conceito('dinheiro', { chave: 'valor_reais', campos: [campo('valor_reais', 'valor')] }),
    conceito('falha_de_leitura', { base: 'conceitos.geral.numeros', chave: 'numero', campos: [campo('numero')] })
  ] })
  const porId = Object.fromEntries(atual.conceitos.map(conceito => [conceito.id, conceito]))
  assert.deepEqual([porId.pecas.linhas, porId.pecas.repetidas], [4, 3])
  assert.deepEqual(porId.pecas.ligacoes.map(({ preenchidas, encontradas }) => [preenchidas, encontradas]), [[3, 2], [3, 2]])
  for (const [operador, , , linhas] of casos) assert.equal(porId[operador].linhas, linhas, porId[operador].erro ?? operador)
  assert.equal(porId.ambos.linhas, 2)
  assert.match(porId.incompativel.erro, /filtro/)
  assert.match(porId.sem_coluna.erro, /sumiu/)
  assert.equal(porId.incompativel.linhas, null)
  assert.ok(porId.falha_de_leitura.erro)
  assert.deepEqual([porId.falha_de_leitura.linhas, porId.falha_de_leitura.repetidas], [null, null])
  assert.equal(porId.dinheiro.repetidas, 0)
  assert.equal((await item('ontologia.mapa.dinheiro')).campos[0].formato, 'reais')
  assert.deepEqual((await consultar('SELECT numero FROM ontologia.mapa.pecas ORDER BY numero NULLS LAST')).linhas, [[1], [1], [2], [null]])
  const resultado = await item('ontologia.mapa.pecas')
  assert.equal(resultado.campos.find(({ nome }) => nome === 'rotulo').descricao, 'Rótulo da peça')
  assert.equal(resultado.campos.find(({ nome }) => nome === 'total').formato, 'reais')
  assert.deepEqual(resultado.linhagem.map(coluna => coluna.map(({ id }) => id)),
    [['origem.dados.itens'], ['conceitos.geral.vitrine'], ['ontologia.mapa.pecas']])
  assert.equal(resultado.origem[0].id, 'origem.dados.itens')
  assert.equal(typeof resultado.atualizado_em, 'string')
  assert.ok((await item('origem.dados.itens')).usado_em.some(({ id }) => id === resultado.id))
  const contexto = (await certo('/v1/contexto', { pergunta: 'Quais peças têm destino?' })).catalogo
  assert.match(contexto, /Chave: numero/)
  assert.match(contexto, /Item de destino: referencia → ontologia\.mapa\.alvos\.id_item/)
  assert.deepEqual((await consultar('SELECT total FROM "ontologia"."mapa"."pecas" ORDER BY total')).usa[0].fontes,
    [{ nome: 'Origem', camada: 'Lotes', tabelas: 1 }])

  await receber({ semBase: true })
  const [semBase] = await certo(RAIZ)
  const queFalhou = semBase.conceitos[0]
  assert.match(queFalhou.erro, /base/)
  assert.deepEqual([queFalhou.linhas, queFalhou.repetidas], [null, null])
  assert.ok(queFalhou.ligacoes.every(ligacao => ligacao.preenchidas === null && ligacao.encontradas === null))
  await receber({ mudou: true })
  assert.equal((await certo(RAIZ))[0].conceitos[0].linhas, 3)
  assert.deepEqual((await consultar('SELECT * FROM ontologia.mapa.igual')).linhas, [[1]])
  for (const parte of ['fonte', 'camada', 'catalogo']) {
    const indevido = pacote()
    if (parte === 'fonte') indevido.fonte.id = 'Ontologia'
    if (parte === 'camada') indevido.fonte.camadas[0].id = 'Ontologia'
    if (parte === 'catalogo') indevido.fonte.camadas[0].esquema = 'Ontologia.indevido'
    assert.equal((await enviar(indevido)).status, 422, parte)
  }
})

test('uma consulta demorada não segura a gravação nem as outras telas', async () => {
  await receber()
  const mapa = await criar()
  let acabou = false
  const demorada = consultar('SELECT sum(a.range * b.range % 7) FROM range(20000) a, range(15000) b').finally(() => { acabou = true })
  await pausa(30)
  await salvar(mapa, { conceitos: [conceito('item')] })
  await certo('/v1/catalogo')
  assert.equal(acabou, false)
  assert.equal((await demorada).linhas.length, 1)
})

test('publica de novo a visão quando a pipeline muda o tipo da base no lab', async () => {
  const arquivo = await certo('/v1/arquivos', { nome: 'Itens', tipo: 'sql', texto: 'SELECT 7 AS codigo' })
  const criada = await certo(LAB, { nome: 'Itens' })
  const pipeline = await certo(LAB + '/' + criada.id, {
    revisao: criada.revisao, passos: [{ arquivo: arquivo.id, esquema: 'gold', tabela: 'itens' }]
  }, 'PUT')
  async function rodar() {
    const { id } = await certo(LAB + '/' + pipeline.id + '/rodar', {})
    for (let i = 0; i < 250; i++) {
      const itens = await certo(LAB + '/' + pipeline.id + '/execucoes')
      const execucao = itens.find(item => item.id === id)
      if (execucao?.fim) {
        assert.equal(execucao.situacao, 'certo', JSON.stringify(execucao))
        return
      }
      await pausa(10)
    }
    assert.fail('A execução não terminou.')
  }
  await rodar()
  await salvar(await criar('Lab'), { conceitos: [conceito('itens', { base: 'lab.gold.itens', chave: 'codigo' })] })
  const sql = 'SELECT codigo FROM ontologia.lab.itens'
  assert.deepEqual((await consultar(sql)).linhas, [[7]])
  assert.equal((await item('ontologia.lab.itens')).campos[0].tipo, 'INTEGER')
  await certo('/v1/arquivos/' + arquivo.id, { revisao: arquivo.revisao, texto: "SELECT 'sete' AS codigo" }, 'PUT')
  await rodar()
  assert.deepEqual((await consultar(sql)).linhas, [['sete']])
  assert.equal((await item('ontologia.lab.itens')).campos[0].tipo, 'VARCHAR')
  await certo(LAB + '/' + pipeline.id, undefined, 'DELETE')
  assert.match((await certo(RAIZ))[0].conceitos[0].erro, /base/)
})

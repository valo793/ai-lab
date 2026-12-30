import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { gerarExemplo } from '../exemplo/gerar.mjs'
import { abrirMotor } from '../motor.mjs'
import { criarServidor } from '../server.mjs'

const raiz = mkdtempSync(join(tmpdir(), 'ai-lab-dados-'))
const pasta = join(raiz, 'exemplo')
const estado = join(raiz, 'decisoes.json')
let motor, servidor, porta

before(async () => {
  await gerarExemplo(pasta)
  motor = await abrirMotor({ pasta, estado, log() {} })
  servidor = criarServidor(motor).listen(0, '127.0.0.1')
  await new Promise(pronto => servidor.once('listening', pronto))
  porta = servidor.address().port
})
after(async () => {
  await new Promise(pronto => servidor.close(pronto))
  motor.fechar()
  rmSync(raiz, { recursive: true, force: true })
})

const chamar = (path, { method = 'GET', headers = {}, body } = {}) => new Promise((pronto, falhou) => {
  const pedido = request({ host: '127.0.0.1', port: porta, path, method, headers }, async resposta => {
    let texto = ''
    for await (const parte of resposta) texto += parte
    pronto({ status: resposta.statusCode, corpo: JSON.parse(texto) })
  }).on('error', falhou)
  pedido.end(body)
})
const decidir = (item, opcao) => chamar(`/v1/itens/${item}/decisao`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ opcao }) })

test('o catálogo traz conceitos e camadas, e todo campo do exemplo tem descrição', async () => {
  const { corpo } = await chamar('/v1/catalogo')
  assert.deepEqual(corpo.conceitos.map(item => item.nome), ['Gastos', 'Receitas', 'Carteira', 'Arquivos', 'Execuções'])
  assert.deepEqual(corpo.fontes[0].camadas.map(item => item.nome), ['Banco', 'Gold', 'Silver', 'Bronze'])
  for (const { id } of [...corpo.conceitos, ...corpo.fontes[0].camadas.flatMap(item => item.tabelas)]) {
    const { status, corpo: item } = await chamar('/v1/itens/' + id)
    assert.equal(status, 200, id)
    assert.ok(item.linhas > 0 && item.amostra.length > 0, id)
    assert.deepEqual(item.campos.filter(campo => !campo.descricao), [], id)
  }
})

test('conceito e tabela mostram a ligação entre eles nos dois sentidos', async () => {
  const gastos = (await chamar('/v1/itens/meu.gastos')).corpo
  assert.deepEqual(gastos.origem.map(item => item.id), ['banco.transactions', 'banco.accounts', 'banco.categories'])
  const tabela = (await chamar('/v1/itens/banco.transactions')).corpo
  assert.deepEqual(tabela.usado_em.map(item => item.nome), ['Gastos', 'Receitas'])
})

test('gastos e o que ficou de fora somam todas as saídas do banco', async () => {
  const gastos = await motor.item('meu.gastos')
  const { linhas } = await motor.item('banco.transactions')
  const receitas = await motor.item('meu.receitas')
  const soma = item => item.linhas + item.fora.reduce((total, { linhas: n }) => total + n, 0)
  assert.equal(soma(gastos) + soma(receitas), linhas)
})

test('a decisão muda o conceito, fica guardada e sobrevive a reabrir', async () => {
  const antes = await motor.item('meu.gastos')
  assert.equal(antes.decisao.decidida, false)
  assert.equal(antes.decisao.em_uso, 'fatura')
  assert.equal(antes.periodo.ate, '2027-01-28')
  const { corpo } = await decidir('meu.gastos', 'compra')
  assert.equal(corpo.decisao.decidida, true)
  assert.ok(corpo.periodo.ate <= '2026-12-31')
  assert.equal(corpo.linhas, antes.linhas)
  assert.equal(motor.catalogo().conceitos[0].pendente, false)
  const outro = await abrirMotor({ pasta, estado, log() {} })
  assert.equal((await outro.item('meu.gastos')).decisao.em_uso, 'compra')
  outro.fechar()
})

test('uma escolha que saiu do catálogo volta a ser pergunta', async () => {
  const antigo = join(raiz, 'antigo.json')
  writeFileSync(antigo, JSON.stringify({ gastos: 'opcao_que_nao_existe_mais' }))
  const outro = await abrirMotor({ pasta, estado: antigo, log() {} })
  const { decisao } = await outro.item('meu.gastos')
  assert.deepEqual([decisao.em_uso, decisao.decidida], ['fatura', false])
  outro.fechar()
})

test('recusa opção, item e rota desconhecidos', async () => {
  assert.equal((await decidir('meu.gastos', "x' OR 1=1")).status, 400)
  assert.equal((await decidir('meu.receitas', 'compra')).status, 404)
  assert.equal((await decidir('banco.accounts', 'compra')).status, 404)
  assert.equal((await chamar('/v1/itens/banco.segredo')).status, 404)
  assert.equal((await chamar('/v1/itens/duckdb_settings')).status, 404)
  assert.equal((await chamar('/v1/outra')).status, 404)
  assert.equal((await chamar('/v1/catalogo', { method: 'POST' })).status, 405)
})

test('uma página de navegador não lê os dados pela porta local', async () => {
  assert.equal((await chamar('/v1/catalogo', { headers: { Origin: 'http://exemplo.test' } })).status, 403)
  assert.equal((await chamar('/v1/catalogo', { headers: { Host: 'exemplo.test' } })).status, 403)
})

test('uma camada quebrada não derruba as outras e o erro não mostra caminhos', async () => {
  const quebrada = join(raiz, 'quebrada')
  await gerarExemplo(quebrada)
  rmSync(join(quebrada, 'bronze.duckdb'))
  const registros = []
  const outro = await abrirMotor({ pasta: quebrada, log: texto => registros.push(texto) })
  const bronze = outro.catalogo().fontes[0].camadas.at(-1)
  assert.equal(bronze.erro, 'Não foi possível abrir esta camada.')
  assert.deepEqual(bronze.tabelas, [])
  assert.ok((await outro.item('meu.gastos')).linhas > 0)
  await assert.rejects(outro.item('meu.execucoes'), { status: 502, message: 'Não foi possível ler esta fonte agora.' })
  assert.ok(registros.length)
  outro.fechar()
})

test('leitura demorada é interrompida e a próxima funciona', async () => {
  const lenta = join(raiz, 'lenta')
  await gerarExemplo(lenta)
  const caminho = join(lenta, 'catalogo.json')
  const catalogo = JSON.parse(readFileSync(caminho, 'utf8'))
  catalogo.conceitos.push({ id: 'lento', nome: 'Lento', sql: 'SELECT count(*) AS n FROM range(100000000) a, range(100000) b' })
  writeFileSync(caminho, JSON.stringify(catalogo))
  const outro = await abrirMotor({ pasta: lenta, prazoMs: 1000, log() {} })
  await assert.rejects(outro.item('meu.lento'), { status: 504 })
  assert.ok((await outro.item('banco.accounts')).linhas > 0)
  outro.fechar()
})

test('os arquivos das fontes não mudam depois de tanta leitura', async () => {
  const banco = join(pasta, 'banco.duckdb')
  const antes = readFileSync(banco)
  for (const { id } of motor.catalogo().conceitos) await motor.item(id)
  assert.deepEqual(readFileSync(banco), antes)
})

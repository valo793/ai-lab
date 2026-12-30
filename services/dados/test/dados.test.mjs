import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { gerarExemplo } from '../exemplo/gerar.mjs'
import { abrirMotor } from '../motor.mjs'
import { criarServidor, fixo } from '../server.mjs'
import { abrirWorkspace } from '../workspace.mjs'

const raiz = mkdtempSync(join(tmpdir(), 'ai-lab-dados-'))
const pasta = join(raiz, 'exemplo')
const estado = pasta + '-estado'
let motor, workspace, servidor, porta

before(async () => {
  await gerarExemplo(pasta)
  motor = await abrirMotor({ pasta, estado, log() {} })
  workspace = abrirWorkspace(estado)
  servidor = criarServidor(fixo(motor), workspace).listen(0, '127.0.0.1')
  await new Promise(pronto => servidor.once('listening', pronto))
  porta = servidor.address().port
})
after(async () => {
  await new Promise(pronto => servidor.close(pronto))
  await motor.fechar()
  workspace.fechar()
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
  const antigo = join(raiz, 'antigo')
  mkdirSync(antigo)
  writeFileSync(join(antigo, 'decisoes.json'), JSON.stringify({ gastos: 'opcao_que_nao_existe_mais' }))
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

const enviar = (path, corpo, method = 'POST') => chamar(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })
const consultar = sql => enviar('/v1/consulta', { sql })

test('a consulta devolve colunas com formato e diz quais dados usou', async () => {
  const { status, corpo } = await consultar("SELECT mes, sum(valor_reais) AS total_reais FROM meu.gastos -- meu.receitas\nWHERE estabelecimento <> 'meu.carteira' GROUP BY mes ORDER BY mes")
  assert.equal(status, 200)
  assert.deepEqual(corpo.colunas.map(coluna => coluna.formato), [undefined, 'reais'])
  assert.equal(corpo.linhas.length, 12)
  assert.equal(corpo.cortado, false)
  assert.deepEqual(corpo.usa.map(item => item.id), ['meu.gastos'])
  assert.deepEqual(corpo.usa[0].fontes, [{ nome: 'Finanças de exemplo', camada: 'Banco', tabelas: 3 }])
  assert.equal(corpo.usa[0].regra.pergunta, 'Compra no cartão conta em qual mês?')
})

test('o notebook só consulta: nada grava, muda ou alcança outros arquivos', async () => {
  const saida = join(pasta, 'saida.csv').replaceAll('\\', '/')
  for (const sql of [
    `COPY meu.gastos TO '${saida}'`, `SELECT * FROM query('COPY meu.gastos TO ''${saida}''')`, 'SELECT 1; DROP VIEW meu.gastos', 'DROP VIEW meu.gastos',
    'CREATE TABLE t (a INT)', 'DELETE FROM banco.transactions', 'WITH x AS (DELETE FROM banco.transactions RETURNING *) SELECT * FROM x',
    'SET enable_external_access = true', "ATTACH 'outro.duckdb'", 'EXPLAIN ANALYZE SELECT 1', "SELECT * FROM read_text('../package.json')", '', '  '
  ]) assert.equal((await consultar(sql)).status, 400, sql)
  assert.equal(existsSync(saida), false)
  assert.equal((await motor.item('banco.transactions')).linhas, 450)
})

test('o erro de SQL chega inteiro, e o resultado grande chega cortado', async () => {
  const erro = await consultar('SELECT valo FROM meu.gastos')
  assert.equal(erro.status, 400)
  assert.match(erro.corpo.erro.mensagem, /valo/)
  const { corpo } = await consultar('SELECT * FROM range(5000)')
  assert.equal(corpo.linhas.length, 1000)
  assert.equal(corpo.cortado, true)
  const largo = await consultar(`SELECT ${Array.from({ length: 30 }, (_, i) => `repeat('é', 200) AS c${i}`)} FROM range(900)`)
  assert.ok(Buffer.byteLength(JSON.stringify(largo.corpo)) < 2_000_000)
  assert.equal(largo.corpo.cortado, true)
})

test('todas as consultas dos notebooks de exemplo rodam', async () => {
  const { corpo } = await chamar('/v1/workspace')
  assert.deepEqual(corpo.notebooks.map(item => item.titulo).sort(), ['Carteira hoje', 'Fechamento do mês', 'Para onde foi o dinheiro', 'Saúde das cargas'])
  for (const { id, usa, perguntas } of corpo.notebooks) {
    assert.ok(usa.length && perguntas.length)
    for (const celula of (await chamar('/v1/notebooks/' + id)).corpo.celulas.filter(item => item.tipo === 'sql')) {
      const resposta = await consultar(celula.sql)
      assert.equal(resposta.status, 200, celula.titulo)
      assert.ok(resposta.corpo.linhas.length, celula.titulo)
    }
  }
  const gastos = (await chamar('/v1/itens/meu.gastos')).corpo
  assert.deepEqual(gastos.notebooks.map(item => item.nome).sort(), ['Fechamento do mês', 'Para onde foi o dinheiro'])
})

test('cria, guarda, move e apaga; e uma janela antiga não passa por cima da nova', async () => {
  const { corpo: pastaNova } = await enviar('/v1/pastas', { nome: ' Testes ' })
  const { corpo: livre } = await enviar('/v1/notebooks', { titulo: 'Sem título' })
  const celulas = [{ id: 'a', tipo: 'texto', texto: 'Olá' }, { id: 'b', tipo: 'sql', titulo: '', sql: 'SELECT 1', vista: 'grafico', extra: 'x' }]
  const mudado = { ...livre, titulo: 'Meu teste', pasta: pastaNova.id, celulas }
  assert.equal((await enviar('/v1/notebooks/' + livre.id, mudado, 'PUT')).corpo.revisao, 2)
  assert.equal((await enviar('/v1/notebooks/' + livre.id, mudado, 'PUT')).status, 409)
  const lido = (await chamar('/v1/notebooks/' + livre.id)).corpo
  assert.equal(lido.pasta, pastaNova.id)
  assert.deepEqual(lido.celulas[1], { id: 'b', tipo: 'sql', titulo: '', sql: 'SELECT 1', vista: 'grafico', recolhido: false })
  assert.equal((await chamar('/v1/pastas/' + pastaNova.id, { method: 'DELETE' })).status, 409)
  assert.equal((await chamar('/v1/notebooks/' + livre.id, { method: 'DELETE' })).status, 200)
  assert.equal((await chamar('/v1/pastas/' + pastaNova.id, { method: 'DELETE' })).status, 200)
  assert.equal((await chamar('/v1/notebooks/' + livre.id)).status, 404)
})

test('recusa nomes vazios, pastas que não existem e blocos inválidos', async () => {
  assert.equal((await enviar('/v1/pastas', { nome: '  ' })).status, 400)
  assert.equal((await enviar('/v1/notebooks', { titulo: 'X', pasta: 'nao-existe' })).status, 404)
  assert.equal((await enviar('/v1/notebooks', { titulo: 'X', celulas: [{ id: '1', tipo: 'python' }] })).status, 400)
  assert.equal((await enviar('/v1/notebooks', { titulo: 'X', celulas: [{ id: '1', tipo: 'texto', texto: '' }, { id: '1', tipo: 'texto', texto: '' }] })).status, 400)
  assert.equal((await enviar('/v1/notebooks', { titulo: 'X', celulas: [{ id: '1', tipo: 'texto', texto: 'x'.repeat(1_100_000) }] })).status, 413)
})

test('o contexto descreve os dados e acha os nomes citados, sem levar linhas', async () => {
  const { status, corpo } = await enviar('/v1/contexto', { pergunta: 'Quanto gastei com alimentacao no cartão?' })
  assert.equal(status, 200)
  assert.match(corpo.catalogo, /^meu\.gastos \(conceito\): Dinheiro que saiu/)
  assert.match(corpo.catalogo, /Regra: Compra no cartão conta em qual mês\? Mês d[ae] (?:compra|fatura)\./)
  assert.match(corpo.catalogo, /valor_reais DOUBLE: Quanto custou, já em reais/)
  assert.match(corpo.catalogo, /situacao VARCHAR: .*\[Em revisão \| No banco \| Parado\]/)
  assert.ok(corpo.achados.includes("meu.gastos.categoria_principal = 'Alimentação'"))
  assert.ok(corpo.achados.includes("meu.gastos.conta = 'Cartão'"))
  assert.equal((await enviar('/v1/contexto', { pergunta: ' ' })).status, 400)
})

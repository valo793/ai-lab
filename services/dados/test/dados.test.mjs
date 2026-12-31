import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { gerarExemplo } from '../exemplo/gerar.mjs'
import { abrirMotor } from '../motor.mjs'
import { criarServidor, fixo } from '../server.mjs'
import { abrirPython } from '../python.mjs'
import { abrirWorkspace } from '../workspace.mjs'

const raiz = mkdtempSync(join(tmpdir(), 'ai-lab-dados-'))
const pasta = join(raiz, 'exemplo')
const estado = pasta + '-estado'
let motor, workspace, servidor, porta

before(async () => {
  await gerarExemplo(pasta)
  motor = await abrirMotor({ pasta, estado, log() {} })
  workspace = abrirWorkspace(estado)
  servidor = criarServidor(fixo(motor), workspace, { python: abrirPython({ comando: process.env.DADOS_PYTHON ?? 'python', prazoMs: 20_000 }) }).listen(0, '127.0.0.1')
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
  assert.deepEqual(corpo.fontes[0].camadas.map(item => item.nome), ['Banco', 'Bronze', 'Silver', 'Gold'])
  for (const { id } of [...corpo.conceitos, ...corpo.fontes[0].camadas.flatMap(item => item.tabelas)]) {
    const { status, corpo: item } = await chamar('/v1/itens/' + id)
    assert.equal(status, 200, id)
    assert.ok(item.linhas > 0 && item.amostra.length > 0, id)
    assert.deepEqual(item.campos.filter(campo => !campo.descricao), [], id)
  }
})

test('conceito e tabela mostram a ligação entre eles nos dois sentidos', async () => {
  const gastos = (await chamar('/v1/itens/financas.dia_a_dia.gastos')).corpo
  assert.deepEqual(gastos.origem.map(item => item.id), ['aplicativo.banco.transactions', 'aplicativo.banco.accounts', 'aplicativo.banco.categories'])
  const tabela = (await chamar('/v1/itens/aplicativo.banco.transactions')).corpo
  assert.deepEqual(tabela.usado_em.map(item => item.nome), ['Gastos', 'Receitas'])
})

test('gastos e o que ficou de fora somam todas as saídas do banco', async () => {
  const gastos = await motor.item('financas.dia_a_dia.gastos')
  const { linhas } = await motor.item('aplicativo.banco.transactions')
  const receitas = await motor.item('financas.dia_a_dia.receitas')
  const soma = item => item.linhas + item.fora.reduce((total, { linhas: n }) => total + n, 0)
  assert.equal(soma(gastos) + soma(receitas), linhas)
})

test('a decisão muda o conceito, fica guardada e sobrevive a reabrir', async () => {
  const antes = await motor.item('financas.dia_a_dia.gastos')
  assert.equal(antes.decisao.decidida, false)
  assert.equal(antes.decisao.em_uso, 'fatura')
  assert.equal(antes.periodo.ate, '2027-01-28')
  const { corpo } = await decidir('financas.dia_a_dia.gastos', 'compra')
  assert.equal(corpo.decisao.decidida, true)
  assert.ok(corpo.periodo.ate <= '2026-12-31')
  assert.equal(corpo.linhas, antes.linhas)
  assert.equal(motor.catalogo().conceitos[0].pendente, false)
  const outro = await abrirMotor({ pasta, estado, log() {} })
  assert.equal((await outro.item('financas.dia_a_dia.gastos')).decisao.em_uso, 'compra')
  outro.fechar()
})

test('uma escolha que saiu do catálogo volta a ser pergunta', async () => {
  const antigo = join(raiz, 'antigo')
  mkdirSync(antigo)
  writeFileSync(join(antigo, 'decisoes.json'), JSON.stringify({ gastos: 'opcao_que_nao_existe_mais' }))
  const outro = await abrirMotor({ pasta, estado: antigo, log() {} })
  const { decisao } = await outro.item('financas.dia_a_dia.gastos')
  assert.deepEqual([decisao.em_uso, decisao.decidida], ['fatura', false])
  outro.fechar()
})

test('recusa opção, item e rota desconhecidos', async () => {
  assert.equal((await decidir('financas.dia_a_dia.gastos', "x' OR 1=1")).status, 400)
  assert.equal((await decidir('financas.dia_a_dia.receitas', 'compra')).status, 404)
  assert.equal((await decidir('aplicativo.banco.accounts', 'compra')).status, 404)
  assert.equal((await chamar('/v1/itens/aplicativo.banco.segredo')).status, 404)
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
  const bronze = outro.catalogo().fontes[0].camadas.find(({ id }) => id === 'bronze')
  assert.equal(bronze.erro, 'Não foi possível abrir esta camada.')
  assert.deepEqual(bronze.tabelas, [])
  assert.ok((await outro.item('financas.dia_a_dia.gastos')).linhas > 0)
  await assert.rejects(outro.item('financas.importacao.execucoes'), { status: 502, message: 'Não foi possível ler esta fonte agora.' })
  assert.ok(registros.length)
  outro.fechar()
})

test('leitura demorada é interrompida e a próxima funciona', async () => {
  const lenta = join(raiz, 'lenta')
  await gerarExemplo(lenta)
  const caminho = join(lenta, 'catalogo.json')
  const catalogo = JSON.parse(readFileSync(caminho, 'utf8'))
  catalogo.conceitos.push({ id: 'lento', nome: 'Lento', esquema: 'financas.dia_a_dia', sql: 'SELECT count(*) AS n FROM range(100000000) a, range(100000) b' })
  writeFileSync(caminho, JSON.stringify(catalogo))
  const outro = await abrirMotor({ pasta: lenta, prazoMs: 1000, log() {} })
  await assert.rejects(outro.item('financas.dia_a_dia.lento'), { status: 504 })
  assert.ok((await outro.item('aplicativo.banco.accounts')).linhas > 0)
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
  const { status, corpo } = await consultar("SELECT mes, sum(valor_reais) AS total_reais FROM financas.dia_a_dia.gastos -- financas.dia_a_dia.receitas\nWHERE estabelecimento <> 'financas.patrimonio.carteira' GROUP BY mes ORDER BY mes")
  assert.equal(status, 200)
  assert.deepEqual(corpo.colunas.map(coluna => coluna.formato), [undefined, 'reais'])
  assert.equal(corpo.linhas.length, 12)
  assert.equal(corpo.cortado, false)
  assert.deepEqual(corpo.usa.map(item => item.id), ['financas.dia_a_dia.gastos'])
  assert.deepEqual(corpo.usa[0].fontes, [{ nome: 'Finanças de exemplo', camada: 'Banco', tabelas: 3 }])
  assert.equal(corpo.usa[0].regra.pergunta, 'Compra no cartão conta em qual mês?')
})

test('o notebook só consulta: nada grava, muda ou alcança outros arquivos', async () => {
  const saida = join(pasta, 'saida.csv').replaceAll('\\', '/')
  for (const sql of [
    `COPY financas.dia_a_dia.gastos TO '${saida}'`, `SELECT * FROM query('COPY financas.dia_a_dia.gastos TO ''${saida}''')`, 'SELECT 1; DROP VIEW financas.dia_a_dia.gastos', 'DROP VIEW financas.dia_a_dia.gastos',
    'CREATE TABLE t (a INT)', 'DELETE FROM aplicativo.banco.transactions', 'WITH x AS (DELETE FROM aplicativo.banco.transactions RETURNING *) SELECT * FROM x',
    'SET enable_external_access = true', "ATTACH 'outro.duckdb'", 'EXPLAIN ANALYZE SELECT 1', "SELECT * FROM read_text('../package.json')", '', '  '
  ]) assert.equal((await consultar(sql)).status, 400, sql)
  assert.equal(existsSync(saida), false)
  assert.equal((await motor.item('aplicativo.banco.transactions')).linhas, 450)
})

test('o erro de SQL chega inteiro, e o resultado grande chega cortado', async () => {
  const erro = await consultar('SELECT valo FROM financas.dia_a_dia.gastos')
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
  const gastos = (await chamar('/v1/itens/financas.dia_a_dia.gastos')).corpo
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
  assert.match(corpo.catalogo, /^financas\.dia_a_dia\.gastos \(conceito\): Dinheiro que saiu/)
  assert.match(corpo.catalogo, /Regra: Compra no cartão conta em qual mês\? Mês d[ae] (?:compra|fatura)\./)
  assert.match(corpo.catalogo, /valor_reais DOUBLE: Quanto custou, já em reais/)
  assert.match(corpo.catalogo, /situacao VARCHAR: .*\[Em revisão \| No banco \| Parado\]/)
  assert.ok(corpo.achados.includes("financas.dia_a_dia.gastos.categoria_principal = 'Alimentação'"))
  assert.ok(corpo.achados.includes("financas.dia_a_dia.gastos.conta = 'Cartão'"))
  assert.equal((await enviar('/v1/contexto', { pergunta: ' ' })).status, 400)
})

test('o catálogo separa catálogo, esquema e tabela, e o nome curto antigo leva ao mesmo item', async () => {
  const { catalogos } = (await chamar('/v1/catalogo')).corpo
  assert.deepEqual(catalogos.map(({ id, esquemas }) => [id, esquemas.map(esquema => esquema.id)]),
    [['financas', ['dia_a_dia', 'patrimonio', 'importacao']], ['aplicativo', ['banco']], ['importador', ['bronze', 'silver', 'gold']]])
  assert.deepEqual(catalogos[0].esquemas[0].tabelas.map(({ id, tipo }) => [id, tipo]), [['financas.dia_a_dia.gastos', 'conceito'], ['financas.dia_a_dia.receitas', 'conceito']])
  const [antigo, novo] = await Promise.all(['meu.gastos', 'financas.dia_a_dia.gastos'].map(id => chamar('/v1/itens/' + id)))
  assert.deepEqual(antigo.corpo, novo.corpo)
  const curto = await consultar('SELECT count(*) FROM meu.gastos JOIN banco.accounts ON name = conta')
  assert.deepEqual(curto.corpo.usa.map(item => item.id), ['financas.dia_a_dia.gastos', 'aplicativo.banco.accounts'])
})

test('a linhagem vai da bronze até quem usa, com a quantidade de linhas', async () => {
  const { linhagem } = await motor.item('importador.gold.batches')
  assert.deepEqual(linhagem.map(coluna => coluna.map(item => item.id)), [['importador.bronze.files'], ['importador.silver.lines'], ['importador.gold.batches'],
    ['aplicativo.banco.transactions', 'aplicativo.banco.imports'], ['financas.dia_a_dia.gastos', 'financas.dia_a_dia.receitas', 'financas.importacao.arquivos']])
  assert.ok(linhagem.flat().every(item => item.linhas > 0))
})

test('um catálogo não pode ter o nome de uma camada', async () => {
  const repetida = join(raiz, 'repetida')
  mkdirSync(repetida)
  const camada = { id: 'vendas', nome: 'Vendas', tipo: 'json', tabelas: {} }
  for (const camadas of [[{ ...camada, esquema: 'vendas.banco' }], [{ ...camada, esquema: 'so_um' }], [camada, camada]]) {
    writeFileSync(join(repetida, 'catalogo.json'), JSON.stringify({ fontes: [{ id: 'loja', nome: 'Loja', camadas }], conceitos: [] }))
    await assert.rejects(abrirMotor({ pasta: repetida, log() {} }), { codigo: 'pacote_invalido' })
  }
})

const python = codigo => enviar('/v1/python', { codigo })

test('o Python lê as tabelas, mostra o que imprimiu e devolve a última linha', async () => {
  const { status, corpo } = await python('import ailab\ngastos = ailab.tabela("financas.dia_a_dia.gastos")\nprint("linhas:", len(gastos))\ngastos[gastos.dia >= "2026-06-01"].groupby("conta").valor_reais.sum()')
  assert.equal(status, 200)
  assert.equal(corpo.erro, undefined)
  assert.equal(corpo.saida, `linhas: ${(await motor.item('financas.dia_a_dia.gastos')).linhas}\n`)
  assert.deepEqual(corpo.colunas, [{ nome: 'conta', tipo: 'VARCHAR' }, { nome: 'valor_reais', tipo: 'DOUBLE', formato: 'reais' }])
  assert.equal(corpo.linhas.length, 2)
  assert.deepEqual(corpo.usa.map(item => item.id), ['financas.dia_a_dia.gastos'])
})

test('o Python só lê os dados, e cada erro diz a linha', async () => {
  const [escrita, erro, sintaxe, vazio] = await Promise.all([python('import ailab\nailab.sql("DELETE FROM banco.transactions")'), python('print("antes")\nnao_existe')]).then(async feitos =>
    [...feitos, await python('def f(:'), await python(' ')])
  assert.match(escrita.corpo.erro, /^Linha 2: Aqui só dá para consultar/)
  assert.deepEqual([erro.corpo.erro, erro.corpo.saida], ["Linha 2: NameError: name 'nao_existe' is not defined", 'antes\n'])
  assert.match(sintaxe.corpo.erro, /^Linha 1: /)
  assert.equal(vazio.status, 400)
})

test('um código que não termina é interrompido, e sem Python ligado o serviço avisa', async () => {
  const rapido = abrirPython({ comando: process.env.DADOS_PYTHON ?? 'python', prazoMs: 3000, log() {} })
  await assert.rejects(rapido('while True: pass', motor.exportar), { status: 504 })
  await assert.rejects(rapido('import os\nos._exit(1)', motor.exportar), { status: 502 })
  const sem = criarServidor(fixo(motor), workspace).listen(0, '127.0.0.1')
  await new Promise(pronto => sem.once('listening', pronto))
  const resposta = await fetch(`http://127.0.0.1:${sem.address().port}/v1/python`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"codigo":"1"}' })
  assert.equal(resposta.status, 409)
  sem.closeAllConnections()
  sem.close()
})

test('os arquivos de exemplo rodam e aparecem em quem os alimenta', async () => {
  const { corpo } = await chamar('/v1/workspace')
  assert.equal(corpo.python, true)
  assert.deepEqual(corpo.arquivos.map(({ nome, tipo }) => `${nome} ${tipo}`).sort(), ['arquivos_parados sql', 'gastos_por_categoria sql', 'maiores_dias python'])
  for (const { id, tipo } of corpo.arquivos) {
    const { texto } = (await chamar('/v1/arquivos/' + id)).corpo
    const feito = await (tipo === 'sql' ? consultar(texto) : python(texto))
    assert.equal(feito.corpo.erro, undefined)
    assert.ok(feito.corpo.linhas.length)
  }
  assert.deepEqual((await chamar('/v1/itens/financas.dia_a_dia.gastos')).corpo.arquivos.map(item => item.nome).sort(), ['gastos_por_categoria', 'maiores_dias'])
})

test('renomear e mover não disputam com o texto, e o texto antigo não passa por cima do novo', async () => {
  const { corpo: pastaNova } = await enviar('/v1/pastas', { nome: 'Rascunhos' })
  const { corpo: novo } = await enviar('/v1/arquivos', { nome: 'teste', tipo: 'sql' })
  assert.equal((await enviar('/v1/arquivos/' + novo.id, { revisao: 1, texto: 'SELECT 1' }, 'PUT')).corpo.revisao, 2)
  assert.equal((await enviar('/v1/arquivos/' + novo.id, { revisao: 1, texto: 'SELECT 2' }, 'PUT')).status, 409)
  assert.equal((await enviar('/v1/arquivos/' + novo.id, { nome: 'outro', pasta: pastaNova.id }, 'PUT')).corpo.revisao, 2)
  const { corpo: lido } = await chamar('/v1/arquivos/' + novo.id)
  assert.deepEqual([lido.nome, lido.pasta, lido.texto], ['outro', pastaNova.id, 'SELECT 1'])
  assert.equal((await chamar('/v1/pastas/' + pastaNova.id, { method: 'DELETE' })).status, 409)
  assert.equal((await enviar('/v1/arquivos', { nome: 'x', tipo: 'bash' })).status, 400)
  assert.equal((await chamar('/v1/arquivos/' + novo.id, { method: 'DELETE' })).status, 200)
  assert.equal((await chamar('/v1/arquivos/' + novo.id)).status, 404)
  assert.equal((await chamar('/v1/pastas/' + pastaNova.id, { method: 'DELETE' })).status, 200)
})

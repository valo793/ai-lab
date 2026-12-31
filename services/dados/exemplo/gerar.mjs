// Cria uma pasta de dados inventados. A mesma semente gera sempre os mesmos números.
import { DuckDBInstance } from '@duckdb/node-api'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { abrirWorkspace } from '../workspace.mjs'

function sorteio(semente) {
  const proximo = () => {
    semente = semente + 0x6D2B79F5 | 0
    let t = Math.imul(semente ^ semente >>> 15, 1 | semente)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 2 ** 32
  }
  return { chance: p => proximo() < p, entre: (a, b) => a + Math.floor(proximo() * (b - a + 1)), um: lista => lista[Math.floor(proximo() * lista.length)] }
}
const dois = n => String(n).padStart(2, '0')
const dia = (ano, mes, d) => new Date(Date.UTC(ano, mes - 1, d)).toISOString().slice(0, 10)

const TABELAS = {
  accounts: 'id INTEGER, name VARCHAR, type VARCHAR, is_active BOOLEAN',
  categories: 'id INTEGER, name VARCHAR, kind VARCHAR, parent_id INTEGER',
  transactions: 'id INTEGER, account_id INTEGER, category_id INTEGER, type VARCHAR, status VARCHAR, amount_minor BIGINT, description VARCHAR, occurred_on DATE, statement_on DATE, import_id INTEGER, deleted_at TIMESTAMP',
  investments: 'id INTEGER, ticker VARCHAR, asset_type VARCHAR, quantity DOUBLE, average_price_minor BIGINT, opened_on DATE, closed_on DATE',
  prices: 'ticker VARCHAR, date DATE, close DOUBLE',
  imports: 'id INTEGER, file_id VARCHAR, status VARCHAR, inserted INTEGER, created_at TIMESTAMP',
  files: 'id VARCHAR, name VARCHAR, source VARCHAR, received_at TIMESTAMP, status VARCHAR, reason VARCHAR',
  runs: 'id INTEGER, started_at TIMESTAMP, finished_at TIMESTAMP, status VARCHAR, files_new INTEGER, error VARCHAR',
  lines: 'file_id VARCHAR, line_number INTEGER, posted_on DATE, description VARCHAR, amount_minor BIGINT',
}

function inventar() {
  const { chance, entre, um } = sorteio(42)
  const d = Object.fromEntries(Object.keys(TABELAS).map(nome => [nome, []]))
  d.accounts = [[1, 'Conta principal', 'checking', true], [2, 'Cartão', 'credit_card', true], [3, 'Conta antiga', 'checking', false]]
  d.categories = [[1, 'Alimentação', 'expense', null], [2, 'Mercado', 'expense', 1], [3, 'Restaurante', 'expense', 1], [4, 'Transporte', 'expense', null],
    [5, 'Moradia', 'expense', null], [6, 'Lazer', 'expense', null], [7, 'Assinaturas', 'expense', 6], [8, 'Saúde', 'expense', null], [9, 'Salário', 'income', null], [10, 'Freela', 'income', null]]
  const lojas = { 2: ['Mercado Sol', 'Super Lua'], 3: ['Cantina da Praça', 'Lanche Rápido'], 4: ['App de Corrida', 'Posto Leste'], 6: ['Cinema Rex'], 7: ['Stream Mais', 'Música Livre'], 8: ['Farmácia Boa'], null: ['Loja Sem Nome'] }
  const faixa = { 2: [4000, 38000], 3: [2500, 16000], 4: [900, 24000], 6: [3000, 26000], 7: [1990, 5990], 8: [1500, 22000], null: [2000, 30000] }
  const lotes = []
  const lancar = (...campos) => d.transactions.push([d.transactions.length + 1, ...campos])
  for (let mes = 1; mes <= 12; mes++) {
    for (const [conta, fonte] of [[1, 'conta'], [2, 'cartao']]) {
      const arquivo = `${fonte}-2026-${dois(mes)}`
      const parado = mes === 11 && conta === 2
      const revisar = mes === 6 && conta === 1
      const chegou = `2026-${dois(mes)}-28 09:10:00`
      d.files.push([arquivo, arquivo + (conta === 2 ? '.pdf' : '.csv'), fonte, chegou, parado ? 'quarantined' : 'read', parado ? 'Formato não reconhecido' : null])
      if (parado) continue
      const lote = d.imports.length + 1
      let criados = 0
      const linhas = entre(14, 24)
      for (let linha = 1; linha <= linhas; linha++) {
        const categoria = um([2, 2, 2, 3, 3, 4, 4, 6, 7, 8, null])
        const quando = entre(1, 27)
        const valor = entre(...faixa[categoria])
        const loja = um(lojas[categoria])
        d.lines.push([arquivo, linha, dia(2026, mes, quando), loja, -valor])
        if (revisar) continue
        // A fatura fecha no dia 20: o que vem depois cai no mês seguinte.
        const fatura = conta === 2 ? dia(2026, quando > 20 ? mes + 1 : mes, 28) : null
        const situacao = chance(.92) ? 'confirmed' : um(['pending', 'cancelled'])
        lancar(conta, categoria, 'expense', situacao, valor, loja, dia(2026, mes, quando), fatura, lote, chance(.04) ? `2026-${dois(mes)}-28 20:00:00` : null)
        criados++
      }
      if (conta === 1 && !revisar) { lancar(1, null, 'adjustment', 'confirmed', 250000, 'Pagamento de fatura', dia(2026, mes, 10), null, lote, null); criados++ }
      d.imports.push([lote, arquivo, revisar ? 'pending_review' : 'imported', criados, `2026-${dois(mes)}-28 09:12:00`])
      lotes.push({ import_id: lote, file_id: arquivo, proposed_status: revisar ? 'pending_review' : 'ready', entries: linhas, review_reason: revisar ? 'O saldo não confere' : null })
    }
    lancar(1, 9, 'income', 'confirmed', mes < 7 ? 620000 : 650000, 'Salário', dia(2026, mes, 5), null, null, null)
    lancar(1, 5, 'expense', 'confirmed', 180000, 'Aluguel', dia(2026, mes, 6), null, null, null)
    if (mes % 3 === 0) lancar(1, 10, 'income', 'confirmed', 90000 + mes * 1000, 'Freela', dia(2026, mes, 18), null, null, null)
  }
  d.files.push(['foto', 'foto.png', null, '2026-10-02 08:00:00', 'quarantined', 'Tipo de arquivo não aceito'])
  d.investments = [[1, 'AAAA3', 'Ação', 100, 2850, '2026-02-10', null], [2, 'BBBB4', 'Ação', 200, 1300, '2026-03-12', null],
    [3, 'CCCC11', 'Fundo imobiliário', 30, 9800, '2026-05-20', null], [4, 'DDDD11', 'ETF', 15, 7900, '2026-06-01', '2026-09-15'], [5, 'AAAA3', 'Ação', 50, 3100, '2026-10-05', null]]
  for (const [ticker, inicio, rumo] of [['AAAA3', 30, 1], ['BBBB4', 12, -1], ['CCCC11', 100, 1], ['DDDD11', 80, 1]]) {
    let preco = inicio
    for (let n = 0; n < 120; n++) {
      const data = new Date(Date.UTC(2026, 8, 1 + n))
      if ([0, 6].includes(data.getUTCDay())) continue
      preco = Math.round(preco * (1 + rumo * .0008 + entre(-120, 120) / 10000) * 100) / 100
      d.prices.push([ticker, data.toISOString().slice(0, 10), preco])
    }
  }
  const inicio = Date.UTC(2026, 11, 23)
  const momento = ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
  for (let n = 0; n < 336; n++) {
    const falhou = chance(.03)
    const comecou = inicio + n * 1_800_000
    d.runs.push([n + 1, momento(comecou), momento(comecou + entre(35, 160) * 1000), falhou ? 'failed' : 'ok', falhou ? 0 : Number(chance(.08)), falhou ? 'E-mail fora do ar' : null])
  }
  return { dados: d, lotes }
}

const literal = valor => valor === null ? 'NULL' : typeof valor === 'string' ? "'" + valor.replaceAll("'", "''") + "'" : String(valor)

function criarWorkspace(estado) {
  const workspace = abrirWorkspace(estado)
  const criar = ({ pastas = [], notebooks, arquivos = [], ...dados }, pai) => {
    const { id } = workspace.criarPasta({ ...dados, pai })
    for (const pasta of pastas) criar(pasta, id)
    for (const arquivo of arquivos) workspace.criarArquivo({ ...arquivo, pasta: id })
    for (const { celulas, ...notebook } of notebooks) {
      workspace.criarNotebook({ ...notebook, pasta: id, celulas: celulas.map((celula, i) => ({ id: String(i + 1), ...celula })) })
    }
  }
  for (const pasta of JSON.parse(readFileSync(new URL('workspace.json', import.meta.url), 'utf8'))) criar(pasta)
  workspace.fechar()
}

export async function gerarExemplo(pasta, estado = pasta + '-estado') {
  for (const alvo of [pasta, estado]) {
    if (existsSync(alvo) && readdirSync(alvo).length) throw new Error('A pasta precisa estar vazia: ' + alvo)
  }
  for (const nome of ['silver', 'gold']) mkdirSync(join(pasta, nome), { recursive: true })
  const { dados, lotes } = inventar()
  const camadas = { 'banco.duckdb': ['accounts', 'categories', 'transactions', 'investments', 'prices', 'imports'], 'bronze.duckdb': ['files', 'runs'], ':memory:': ['lines'] }
  for (const [arquivo, tabelas] of Object.entries(camadas)) {
    const banco = await DuckDBInstance.create(arquivo === ':memory:' ? arquivo : join(pasta, arquivo))
    const conexao = await banco.connect()
    for (const nome of tabelas) {
      await conexao.run(`CREATE TABLE ${nome} (${TABELAS[nome]})`)
      await conexao.run(`INSERT INTO ${nome} VALUES ${dados[nome].map(linha => `(${linha.map(literal).join(',')})`).join(',')}`)
    }
    if (tabelas.includes('lines')) await conexao.run(`COPY lines TO ${literal(join(pasta, 'silver', 'lines.parquet'))} (FORMAT parquet)`)
    conexao.closeSync()
    banco.closeSync()
  }
  for (const lote of lotes) writeFileSync(join(pasta, 'gold', lote.file_id + '.json'), JSON.stringify(lote))
  copyFileSync(new URL('catalogo.json', import.meta.url), join(pasta, 'catalogo.json'))
  criarWorkspace(estado)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw new Error('Uso: npm run exemplo -w @ai-lab/dados -- <pasta vazia>')
  await gerarExemplo(resolve(process.env.INIT_CWD ?? '.', process.argv[2]))
}

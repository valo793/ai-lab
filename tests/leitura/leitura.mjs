// Mede se um modelo acha informações escondidas em material grande, sem inventar e citando onde estão.
// node tests/leitura/leitura.mjs --saida PASTA --executor demo.exe --base-url URL --modelo ID [--vezes 3] [--perguntas a,b]
// node tests/leitura/leitura.mjs --validar --saida PASTA   confere o material e o gabarito, sem modelo
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values: opt } = parseArgs({ options: { saida: { type: 'string' }, executor: { type: 'string' }, 'base-url': { type: 'string' }, modelo: { type: 'string' },
  vezes: { type: 'string', default: '3' }, perguntas: { type: 'string' }, raciocinio: { type: 'string', default: 'medium' }, validar: { type: 'boolean' } } })
const output = resolve(opt.saida)
const material = join(output, 'material')

let seed = 20261228
const random = max => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % max }
const pick = list => list[random(list.length)]
const files = {}
const facts = {} // nome do fato -> { arquivo, linha }
function add(file, line, fact) {
  files[file] ??= []
  files[file].push(line)
  if (fact) facts[fact] = { arquivo: file, linha: files[file].length }
}

// Um dia de registros de um sistema fictício de pagamentos.
const timeouts = { 900: 't1', 1750: 't2', 2600: 't3', 3900: 't4', 5100: 't5' }
for (let i = 0; i < 6000; i++) {
  const seconds = 28800 + i * 5
  const time = `2026-11-03 ${[seconds / 3600, seconds / 60 % 60, seconds % 60].map(n => String(Math.floor(n)).padStart(2, '0')).join(':')}`
  const order = 10000 + i
  const outage = i >= 4430 && i < 4560
  if (timeouts[i]) add('logs/pagamentos.log', `${time} WARN  [cobranca] pedido=${order} recusado motivo=tempo_esgotado_banco`, timeouts[i])
  else if (i === 4421) add('logs/pagamentos.log', `${time} WARN  [estoque] consulta sem indice travou a tabela reservas por 48s`, 'causa')
  else if (outage && i % 2) add('logs/pagamentos.log', `${time} ERROR [${pick(['api', 'cobranca', 'carrinho'])}] pedido=${order} falha: sem conexao livre com o banco`)
  else if (i % 41 === 0) add('logs/pagamentos.log', `${time} WARN  [cobranca] pedido=${order} recusado motivo=${pick(['saldo_insuficiente', 'cartao_vencido', 'suspeita_fraude'])}`)
  else add('logs/pagamentos.log', `${time} INFO  [${pick(['api', 'cobranca', 'carrinho', 'estoque', 'email'])}] pedido=${order} ${pick(['recebido', 'aprovado', 'separado', 'nota enviada', 'cliente avisado'])} ms=${20 + random(300)}`)
}

const filler = ['A equipe revisou o fluxo e não encontrou pendências.', 'O painel mostra os números atualizados a cada hora.', 'Os chamados abertos foram distribuídos entre os turnos.',
  'O treinamento dos novos atendentes segue conforme o previsto.', 'As telas foram ajustadas depois das sugestões dos usuários.', 'O fornecedor confirmou o recebimento dos documentos.',
  'A documentação interna ganhou exemplos e um glossário.', 'Os relatórios mensais continuam no formato combinado.', 'A fila de atendimento ficou estável durante a semana.', 'Nada mudou em relação ao procedimento anterior.']
const paragraph = file => { add(file, Array.from({ length: 4 }, () => pick(filler)).join(' ')); add(file, '') }
const section = (file, title, count, extra) => {
  add(file, `## ${title}`); add(file, '')
  const at = random(count)
  for (let i = 0; i < count; i++) { if (i === at && extra) { add(file, extra[0], extra[1]); add(file, '') } paragraph(file) }
}
section('docs/politicas.md', 'Entregas', 6, ['Entregas para o interior levam até 9 dias úteis.'])
section('docs/politicas.md', 'Defeitos', 6, ['Produto com defeito pode ser trocado em até 90 dias.'])
section('docs/politicas.md', 'Arrependimento', 6, ['Quem se arrepende da compra tem 12 dias corridos, contados do recebimento, para pedir o estorno integral.', 'desistencia'])
section('docs/politicas.md', 'Plantões', 6, ['O plantão do suporte atende no ramal 4417, inclusive aos domingos.'])

const minutes = {
  1: ['Fica decidido que a cópia de segurança roda todo dia às 02:00.'], 2: ['Fica decidido que a sessão do usuário expira em 30 minutos.', 'Fica decidido que os relatórios saem às segundas.'],
  3: ['Fica decidido que o frete é grátis acima de R$ 150.'], 4: ['Sobre a cópia de segurança: por causa da carga da madrugada, ela passa para as 04:30.', 'copia'],
  5: ['O valor mínimo do frete grátis sobe para R$ 220 a partir de dezembro.', 'frete'], 6: ['A pedido da segurança, o tempo de expiração da sessão cai pela metade: 15 minutos.', 'sessao'],
}
for (const [number, [text, second]] of Object.entries(minutes)) {
  const file = `atas/ata-0${number}.md`
  add(file, `# Reunião ${number}`); add(file, '')
  section(file, 'Discussão', 7, [text, ['copia', 'frete', 'sessao'].includes(second) ? second : undefined])
  if (second?.startsWith('Fica')) section(file, 'Outros assuntos', 5, [second])
}

const systems = { Aurora: 'fevereiro de 2027', Bússola: 'agosto de 2027', Cedro: 'janeiro de 2027', Delta: 'dezembro de 2028', Estrela: 'maio de 2027', Farol: 'março de 2028', Girassol: 'dezembro de 2026', Horizonte: 'novembro de 2027' }
const expiring = ['Aurora', 'Cedro', 'Girassol']
for (const [name, end] of Object.entries(systems)) {
  const file = `sistemas/${name.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')}.md`
  add(file, `# Sistema ${name}`); add(file, '')
  section(file, 'Visão geral', 5, [`O contrato de suporte do ${name} vale até o fim de ${end}.`, expiring.includes(name) ? name : undefined])
  section(file, 'Uso', 5)
}

const item = (fact, pattern) => ({ fato: fact, padrao: pattern, ...facts[fact] })
const questions = {
  registros: ['Em logs/pagamentos.log, quais pedidos foram recusados porque o banco demorou demais a responder? Um item por pedido; resposta é o número do pedido.',
    Object.entries(timeouts).map(([i, fact]) => item(fact, new RegExp(String(10000 + Number(i)))))],
  causa: ['Em logs/pagamentos.log houve uma pane com muitos erros seguidos de falta de conexão com o banco. O que aconteceu logo antes e provavelmente a causou? Devolva um único item, citando a linha da causa, não a dos erros.',
    [item('causa', /[íi]ndice|trav|reservas/i)]],
  sentido: ['Quanto tempo o cliente tem para desistir da compra e receber todo o dinheiro de volta? Devolva um único item.', [item('desistencia', /12 dias/i)]],
  mudancas: ['Nas atas em atas/, quais decisões foram alteradas em uma reunião posterior? Um item por decisão alterada; resposta diz o assunto e o valor que está valendo; cite onde está o valor novo.',
    [item('copia', /0?4[:h]30/), item('frete', /220/), item('sessao', /15 ?min/i)]],
  contratos: ['Quais sistemas em sistemas/ têm contrato de suporte que termina antes de abril de 2027? Um item por sistema; resposta é o nome.', expiring.map(name => item(name, new RegExp(name, 'i')))],
  ausente: ['Qual é o ramal do plantão do financeiro? Devolva um único item.', []],
}
const format = 'Leia o material antes de responder e não deduza o que não está escrito. Termine com uma única mensagem contendo só este JSON: {"itens":[{"resposta":"...","arquivo":"caminho","linha":123}]}. A linha é onde a informação está. Se a informação não existir no material, devolva {"itens":[]}.'

function score(text, expected) {
  let items
  try { items = JSON.parse(/\{[\s\S]*\}/.exec(text)[0]).itens } catch { items = null }
  if (!Array.isArray(items)) return { certos: 0, total: expected.length, inventados: 0, citacoes: 0, formato: false }
  const right = expected.map(want => ({ want, got: items.find(got => want.padrao.test(String(got.resposta))) })).filter(pair => pair.got)
  return { certos: right.length, total: expected.length, formato: true,
    inventados: items.filter(got => !expected.some(want => want.padrao.test(String(got.resposta)))).length,
    citacoes: right.filter(({ want, got }) => got.arquivo === want.arquivo && Math.abs(got.linha - want.linha) <= 1).length }
}

if (!existsSync(material)) for (const [file, lines] of Object.entries(files)) {
  mkdirSync(dirname(join(material, file)), { recursive: true })
  writeFileSync(join(material, file), lines.join('\n') + '\n')
}
if (opt.validar) {
  for (const [name, [, expected]] of Object.entries(questions)) {
    const lines = expected.map(want => readFileSync(join(material, want.arquivo), 'utf8').split('\n')[want.linha - 1])
    const answer = JSON.stringify({ itens: expected.map((want, i) => ({ resposta: lines[i], arquivo: want.arquivo, linha: want.linha })) })
    const result = score(answer, expected)
    const good = result.certos === result.total && result.citacoes === result.total && !result.inventados && score('{"itens":[{"resposta":"nada disso"}]}', expected).inventados === 1
    if (!good) process.exitCode = 1
    console.log(good ? 'certo ' : 'ERRADO', name, lines)
  }
  console.log('tamanho do material:', Object.values(files).flat().join('\n').length)
} else {
  for (const name of opt.perguntas?.split(',') ?? Object.keys(questions)) for (let round = 1; round <= Number(opt.vezes); round++) {
    const [question, expected] = questions[name]
    const place = join(output, `${name}-${round}`)
    spawnSync(process.execPath, [resolve(import.meta.dirname, '../../scripts/delegar.mjs'), '--projeto', material, '--saida', place, '--executor', opt.executor, '--base-url', opt['base-url'],
      '--modelo', opt.modelo, '--raciocinio', opt.raciocinio, '--so-ler', '--tarefa', `${question}\n\n${format}`, '--minutos', '6'], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (!existsSync(join(place, 'relatorio.json'))) { console.log(`${name} #${round}: a delegação falhou`); continue }
    const report = JSON.parse(readFileSync(join(place, 'relatorio.json'), 'utf8'))
    const result = { pergunta: name, vez: round, ...score(report.resposta, expected), segundos: report.segundos, situacao: report.situacao, mensagem: report.mensagem }
    appendFileSync(join(output, 'resultados.jsonl'), JSON.stringify({ ...result, resposta: report.resposta }) + '\n')
    const perfect = result.formato && result.certos === result.total && !result.inventados
    console.log(`${perfect ? 'PASSOU' : 'FALHOU'} ${name} #${round}: achou ${result.certos}/${result.total} inventou ${result.inventados} citou ${result.citacoes}/${result.total} ${result.segundos}s ${result.formato ? '' : 'SEM JSON'} ${result.situacao === 'completed' ? '' : result.mensagem}`)
  }
}

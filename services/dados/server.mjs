import { timingSafeEqual, createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { env } from 'node:process'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { abrirEntrada } from './entrada.mjs'
import { arquivoDaEtapa } from './arquivos.mjs'
import { abrirBaixar } from './baixar.mjs'
import { codigoDaEtapa, execucoes, rodar } from './execucoes.mjs'
import { ErroDeDados } from './erro.mjs'
import { abrirLab } from './lab.mjs'
import { abrirMotor } from './motor.mjs'
import { abrirOntologias } from './ontologia.mjs'
import { abrirPonte } from './ponte.mjs'
import { abrirPython, FIM_GRAVACAO, prepararPython } from './python.mjs'
import { abrirWorkspace } from './workspace.mjs'

/** Só a ponte usa estas rotas, com a chave de envio. */
const DA_PONTE = ['/v1/fontes', '/v1/ponte/*', '/v1/ponte/*/*', '/v1/ponte/*/*/consulta']
const HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/i
const LIMITE = 1024 * 1024
const PACOTE = 16 * LIMITE
const PACOTE_ABERTO = 64 * LIMITE

async function lerJson(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new ErroDeDados(415, 'tipo_invalido', 'Envie application/json.')
  }
  let corpo = ''
  for await (const parte of req.setEncoding('utf8')) {
    corpo += parte
    if (corpo.length > LIMITE) throw new ErroDeDados(413, 'corpo_grande', 'O pedido é grande demais.')
  }
  try { return Object(JSON.parse(corpo)) } catch { throw new ErroDeDados(400, 'json_invalido', 'Envie um objeto JSON válido.') }
}

/** O pacote de uma fonte vem comprimido. */
async function lerPacote(req, limite = PACOTE) {
  if (req.headers['content-encoding'] !== 'gzip') throw new ErroDeDados(415, 'tipo_invalido', 'Envie o pacote em JSON comprimido com gzip.')
  const partes = []
  let tamanho = 0
  for await (const parte of req) {
    tamanho += parte.length
    if (tamanho > limite) throw new ErroDeDados(413, 'corpo_grande', 'O pacote é grande demais.')
    partes.push(parte)
  }
  try { return Object(JSON.parse(gunzipSync(Buffer.concat(partes), { maxOutputLength: PACOTE_ABERTO }))) } catch (erro) {
    if (erro.code === 'ERR_BUFFER_TOO_LARGE') throw new ErroDeDados(413, 'corpo_grande', 'O pacote é grande demais.')
    throw new ErroDeDados(400, 'json_invalido', 'O pacote não é um JSON comprimido válido.')
  }
}

const embaralhar = valor => createHash('sha256').update(valor).digest()
const chaveCerta = (req, chave) => timingSafeEqual(embaralhar(req.headers.authorization ?? ''), embaralhar('Bearer ' + chave))

const consultas = celulas => celulas.filter(celula => celula.tipo === 'sql')
const sqlDe = celulas => consultas(celulas).map(celula => celula.sql).join('\n;\n')

/** Caminho, com `*` no lugar do identificador, e o que cada método faz. */
function rotas(dados, workspace, python, ponte, lab, ontologias, naVez, baixar, log) {
  /** De quando são os dados. `parada` avisa que não deu para ler a fonte agora e que estes são os últimos guardados. */
  const conferidas = (usa, desde) => {
    const datas = dados.motor.definicao.fontes.filter(({ nome }) => usa.some(({ fontes }) => fontes.some(fonte => fonte.nome === nome))).map(({ id }) => dados.conferida(id)).filter(Boolean)
    if (!datas.length) return {}
    const [atualizado_em] = datas.sort()
    return { atualizado_em, ...(Date.parse(atualizado_em) < desde && { parada: true }) }
  }
  const item = async (nome, desde) => {
    const achado = await dados.motor.item(nome)
    const usa = (texto, linguagem) => dados.motor.usados(texto, linguagem).some(({ id }) => id === achado.id)
    const { notebooks, arquivos } = workspace.listar()
    return {
      ...achado, ...conferidas(dados.motor.usados(achado.id), desde),
      notebooks: notebooks.filter(({ celulas }) => usa(sqlDe(celulas))).map(({ id, titulo, descricao }) => ({ id, nome: titulo, descricao })),
      arquivos: arquivos.filter(({ texto, tipo }) => usa(texto, tipo)).map(({ id, nome, tipo }) => ({ id, nome, tipo }))
    }
  }
  const doAgora = acao => async (id, corpo) => { const desde = await ponte.atualizar(); return acao(id ?? corpo, desde) }
  return {
    '/v1/ponte/*': { GET: (fonte, _, res) => ponte.esperar(fonte, res) },
    '/v1/fontes': { PUT: async (_, pacote) => {
      const resultado = await naVez(() => dados.receber(pacote))
      ponte.entregue(pacote.fonte.id)
      return resultado
    } },
    '/v1/ponte/*/*/consulta': { PUT: (fonte, corpo, _, pedido) => ponte.consulta(fonte, pedido, corpo, log) },
    '/v1/ponte/*/*': { PUT: (fonte, corpo, _, pedido) => ponte.respondeu(fonte, pedido, corpo) },
    '/v1/ontologias': { GET: doAgora(ontologias.listar), POST: (_, corpo) => ontologias.criar(corpo) },
    '/v1/ontologias/*': { PUT: ontologias.salvar, DELETE: ontologias.apagar },
    '/v1/lab/pipelines': { GET: lab.listar, POST: (_, corpo) => lab.criar(corpo) },
    '/v1/lab/pipelines/*': { PUT: lab.salvar, DELETE: lab.apagar },
    '/v1/lab/pipelines/*/rodar': { POST: lab.rodar },
    '/v1/lab/pipelines/*/execucoes': { GET: lab.execucoes },
    '/v1/pipelines': { GET: doAgora(() => dados.motor.pipelines()) },
    '/v1/pipelines/*/execucoes': { GET: doAgora(fonte => execucoes(dados, ponte, fonte)) },
    '/v1/pipelines/*/rodar': { POST: fonte => rodar(dados, ponte, fonte) },
    '/v1/pipelines/*/*/codigo': { GET: (fonte, _, _res, etapa) => codigoDaEtapa(dados, ponte, fonte, etapa) },
    '/v1/pipelines/*/*/arquivos': { GET: (fonte, _, _res, etapa) => arquivoDaEtapa(dados, ponte, fonte, etapa, 'listar', '') },
    '/v1/pipelines/*/*/arquivo': { GET: (fonte, _, _res, etapa, busca) => arquivoDaEtapa(dados, ponte, fonte, etapa, 'abrir', busca.get('caminho') ?? '') },
    '/v1/catalogo': { GET: doAgora(() => {
      const { fontes, ...catalogo } = dados.motor.catalogo()
      return { ...catalogo, fontes: fontes.map(fonte => ({ ...fonte, ...(dados.conferida(fonte.id) && { atualizado_em: dados.conferida(fonte.id) }) })) }
    }) },
    '/v1/itens/*': { GET: doAgora(item) },
    '/v1/itens/*/decisao': { PUT: async (id, { opcao }) => { await naVez(() => dados.motor.decidir(id, opcao)); return item(id) } },
    '/v1/consulta': { POST: doAgora(async ({ sql }, desde) => {
      const resultado = await dados.motor.consultar(sql)
      return { ...resultado, ...conferidas(resultado.usa, desde) }
    }) },
    '/v1/consulta/arquivo': { POST: async (_, corpo, res) => { await ponte.atualizar(); await baixar(corpo, res) } },
    '/v1/python': { POST: doAgora(async ({ codigo }, desde) => {
      const { resultado: { colunas, ...resultado }, usa, ms } = await python.executar(codigo)
      return { ...resultado, ...dados.motor.descrever(colunas, usa), ms, ...conferidas(usa, desde) }
    }) },
    '/v1/contexto': { POST: doAgora(({ pergunta }) => dados.motor.contexto(pergunta)) },
    '/v1/workspace': { GET: () => {
      const { pastas, notebooks, arquivos } = workspace.listar()
      return { python: python.ligado(), pastas, arquivos: arquivos.map(({ id, pasta, nome, tipo, alterado_em }) => ({ id, pasta, nome, tipo, alterado_em })), notebooks: notebooks.map(({ celulas, ...notebook }) => ({
        ...notebook, usa: dados.motor.usados(sqlDe(celulas)), perguntas: consultas(celulas).map(celula => celula.titulo).filter(Boolean)
      })) }
    } },
    '/v1/pastas': { POST: (_, corpo) => workspace.criarPasta(corpo) },
    '/v1/pastas/*': { PUT: (id, corpo) => workspace.mudarPasta(id, corpo), DELETE: id => workspace.apagarPasta(id) },
    '/v1/arquivos': { POST: (_, corpo) => workspace.criarArquivo(corpo) },
    '/v1/arquivos/*': { GET: id => workspace.arquivo(id), PUT: (id, corpo) => workspace.guardarArquivo(id, corpo), DELETE: lab.apagarArquivo },
    '/v1/notebooks': { POST: (_, corpo) => workspace.criarNotebook(corpo) },
    '/v1/notebooks/*': { GET: id => workspace.notebook(id), PUT: (id, corpo) => workspace.guardarNotebook(id, corpo), DELETE: id => workspace.apagarNotebook(id) }
  }
}

/** Uma pasta pronta: nada chega de fora. */
export const fixo = motor => ({ motor, conferida: () => undefined })

/** `dados` é o motor de uma pasta pronta ou a entrada que recebe leituras. Só com `chave` o serviço aceita pacotes, e `python` é a opção de execução local. */
export function criarServidor(dados, workspace, { chave, python, ponte = abrirPonte(dados.conferida), agora, log = console.error } = {}) {
  // Escolhas, tabelas do lab, ontologias e trocas de motor usam a mesma vez.
  let vez = Promise.resolve()
  const naVez = acao => {
    const resultado = vez.then(acao)
    vez = resultado.catch(() => {})
    return resultado
  }
  const codigoPython = prepararPython(dados, python, ponte)
  const lab = abrirLab({ dados, workspace, ponte, executarPython: codigoPython.executar, naVez, agora, log })
  const ontologias = abrirOntologias({ dados, workspace, naVez, agora })
  const baixar = abrirBaixar({ dados, executarPython: codigoPython.executar, estado: workspace.estado, log })
  const tabela = Object.entries(rotas(dados, workspace, codigoPython, ponte, lab, ontologias, naVez, baixar, log)).map(([caminho, metodos]) =>
    [new RegExp('^' + caminho.replaceAll('*', '([a-z0-9_.-]+)') + '$', 'i'), metodos, DA_PONTE.includes(caminho)])
  const app = createServer(async (req, res) => {
    const responder = (status, corpo) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(corpo))
    }
    try {
      const { pathname: caminho, searchParams: busca } = new URL(req.url, 'http://localhost')
      if (caminho === '/health') return responder(200, { status: 'ok' })
      // Uma página aberta no navegador não pode ler os dados pela porta local.
      if (!HOST.test(req.headers.host ?? '') || Object.hasOwn(req.headers, 'origin')) {
        throw new ErroDeDados(403, 'origem_proibida', 'Use o endereço local do serviço, sem o cabeçalho Origin.')
      }
      const [rota, metodos, daPonte] = tabela.find(([padrao]) => padrao.test(caminho)) ?? []
      if (!rota) throw new ErroDeDados(404, 'nao_encontrado', 'Rota não encontrada.')
      if (!Object.hasOwn(metodos, req.method)) {
        res.setHeader('Allow', Object.keys(metodos).join(', '))
        throw new ErroDeDados(405, 'metodo_invalido', 'Método não permitido nesta rota.')
      }
      if (daPonte && !chave) throw new ErroDeDados(404, 'nao_encontrado', 'Este serviço não recebe pacotes.')
      if (daPonte && !chaveCerta(req, chave)) throw new ErroDeDados(401, 'chave_invalida', 'A chave de envio não confere.')
      const [, id, outro] = rota.exec(caminho)
      const gravacao = outro && caminho === `/v1/ponte/${id}/${outro}` && ponte.gravando?.(id, outro)
      const corpo = ['POST', 'PUT'].includes(req.method)
        ? await (daPonte ? lerPacote(req, gravacao ? FIM_GRAVACAO : PACOTE) : lerJson(req))
        : undefined
      const resposta = await metodos[req.method](id, corpo, res, outro, busca)
      if (!res.headersSent && !res.destroyed) responder(200, resposta)
    } catch (erro) {
      if (res.headersSent || res.destroyed) return
      if (erro instanceof ErroDeDados) return responder(erro.status, { erro: { codigo: erro.codigo, mensagem: erro.message } })
      log(erro)
      responder(500, { erro: { codigo: 'interno', mensagem: 'O serviço de dados falhou.' } })
    }
  })
  app.lab = lab
  app.once('close', () => { void lab.fechar().catch(log) })
  return app
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const daqui = caminho => resolve(env.INIT_CWD ?? '.', caminho)
  const memoria = env.DADOS_MEMORIA ?? '512MB'
  let dados, chave, estado
  if (env.DADOS_ENTRADA) {
    if (!env.DADOS_CHAVE_ARQUIVO) throw new Error('Defina DADOS_CHAVE_ARQUIVO com o arquivo da chave de envio.')
    chave = readFileSync(env.DADOS_CHAVE_ARQUIVO, 'utf8').trim()
    if (chave.length < 32) throw new Error('A chave de envio precisa ter pelo menos 32 caracteres.')
    const pasta = daqui(env.DADOS_ENTRADA)
    estado = env.DADOS_ESTADO ? daqui(env.DADOS_ESTADO) : pasta + '-estado'
    dados = await abrirEntrada({ pasta, estado, memoria })
  } else {
    if (!env.DADOS_PASTA) throw new Error('Defina DADOS_PASTA com a pasta que tem o catalogo.json, ou DADOS_ENTRADA para ler fontes pela ponte.')
    const pasta = daqui(env.DADOS_PASTA)
    estado = env.DADOS_ESTADO ? daqui(env.DADOS_ESTADO) : pasta + '-estado'
    dados = fixo(await abrirMotor({ pasta, estado, memoria }))
  }
  const workspace = abrirWorkspace(estado)
  const ponte = abrirPonte(dados.conferida)
  const app = criarServidor(dados, workspace, { chave, ponte, python: env.DADOS_PYTHON && abrirPython({ comando: env.DADOS_PYTHON }) })
  app.listen(Number(env.PORT ?? 8080), env.DADOS_ENDERECO ?? '127.0.0.1')
  for (const sinal of ['SIGTERM', 'SIGINT']) process.on(sinal, () => {
    const labFechado = app.lab.fechar()
    app.close(async () => { await labFechado; await dados.motor.fechar(); workspace.fechar() })
    ponte.fechar()
  })
}

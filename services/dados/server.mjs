import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { env } from 'node:process'
import { pathToFileURL } from 'node:url'
import { ErroDeDados } from './erro.mjs'
import { abrirMotor } from './motor.mjs'
import { abrirWorkspace } from './workspace.mjs'

const HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/i
const LIMITE = 1024 * 1024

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

const consultas = celulas => celulas.filter(celula => celula.tipo === 'sql')
const sqlDe = celulas => consultas(celulas).map(celula => celula.sql).join('\n;\n')

/** Caminho, com `*` no lugar do identificador, e o que cada método faz. */
function rotas(motor, workspace) {
  const item = async id => ({
    ...await motor.item(id),
    notebooks: workspace.listar().notebooks.filter(({ celulas }) => motor.usados(sqlDe(celulas)).some(usado => usado.id === id))
      .map(({ id: notebook, titulo, descricao }) => ({ id: notebook, nome: titulo, descricao }))
  })
  return {
    '/v1/catalogo': { GET: () => motor.catalogo() },
    '/v1/itens/*': { GET: item },
    '/v1/itens/*/decisao': { PUT: async (id, { opcao }) => { await motor.decidir(id, opcao); return item(id) } },
    '/v1/consulta': { POST: (_, { sql }) => motor.consultar(sql) },
    '/v1/contexto': { POST: (_, { pergunta }) => motor.contexto(pergunta) },
    '/v1/workspace': { GET: () => {
      const { pastas, notebooks } = workspace.listar()
      return { pastas, notebooks: notebooks.map(({ celulas, ...notebook }) => ({
        ...notebook, usa: motor.usados(sqlDe(celulas)), perguntas: consultas(celulas).map(celula => celula.titulo).filter(Boolean)
      })) }
    } },
    '/v1/pastas': { POST: (_, corpo) => workspace.criarPasta(corpo) },
    '/v1/pastas/*': { PUT: (id, corpo) => workspace.mudarPasta(id, corpo), DELETE: id => workspace.apagarPasta(id) },
    '/v1/notebooks': { POST: (_, corpo) => workspace.criarNotebook(corpo) },
    '/v1/notebooks/*': { GET: id => workspace.notebook(id), PUT: (id, corpo) => workspace.guardarNotebook(id, corpo), DELETE: id => workspace.apagarNotebook(id) }
  }
}

export function criarServidor(motor, workspace, log = console.error) {
  const tabela = Object.entries(rotas(motor, workspace)).map(([caminho, metodos]) =>
    [new RegExp('^' + caminho.replace('*', '([a-z0-9_.-]+)') + '$', 'i'), metodos])
  return createServer(async (req, res) => {
    const responder = (status, corpo) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(corpo))
    }
    try {
      const caminho = new URL(req.url, 'http://localhost').pathname
      if (caminho === '/health') return responder(200, { status: 'ok' })
      // Uma página aberta no navegador não pode ler os dados pela porta local.
      if (!HOST.test(req.headers.host ?? '') || Object.hasOwn(req.headers, 'origin')) {
        throw new ErroDeDados(403, 'origem_proibida', 'Use o endereço local do serviço, sem o cabeçalho Origin.')
      }
      const [rota, metodos] = tabela.find(([padrao]) => padrao.test(caminho)) ?? []
      if (!rota) throw new ErroDeDados(404, 'nao_encontrado', 'Rota não encontrada.')
      if (!Object.hasOwn(metodos, req.method)) {
        res.setHeader('Allow', Object.keys(metodos).join(', '))
        throw new ErroDeDados(405, 'metodo_invalido', 'Método não permitido nesta rota.')
      }
      const corpo = ['POST', 'PUT'].includes(req.method) ? await lerJson(req) : undefined
      responder(200, await metodos[req.method](rota.exec(caminho)[1], corpo))
    } catch (erro) {
      if (res.destroyed) return
      if (erro instanceof ErroDeDados) return responder(erro.status, { erro: { codigo: erro.codigo, mensagem: erro.message } })
      log(erro)
      responder(500, { erro: { codigo: 'interno', mensagem: 'O serviço de dados falhou.' } })
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!env.DADOS_PASTA) throw new Error('Defina DADOS_PASTA com a pasta que tem o catalogo.json.')
  const daqui = caminho => resolve(env.INIT_CWD ?? '.', caminho)
  const pasta = daqui(env.DADOS_PASTA)
  const estado = env.DADOS_ESTADO ? daqui(env.DADOS_ESTADO) : pasta + '-estado'
  const motor = await abrirMotor({ pasta, estado })
  const workspace = abrirWorkspace(estado)
  const app = criarServidor(motor, workspace)
  app.listen(Number(env.PORT ?? 8080), env.DADOS_ENDERECO ?? '127.0.0.1')
  for (const sinal of ['SIGTERM', 'SIGINT']) process.on(sinal, () => app.close(() => { motor.fechar(); workspace.fechar() }))
}

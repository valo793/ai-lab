import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { env } from 'node:process'
import { pathToFileURL } from 'node:url'
import { abrirMotor, ErroDeDados } from './motor.mjs'

const HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/i
const LIMITE = 4096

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

export function criarServidor(motor, log = console.error) {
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
      const [, item] = /^\/v1\/itens\/([a-z0-9_.]+)$/i.exec(caminho) ?? []
      const [, conceito] = /^\/v1\/itens\/([a-z0-9_.]+)\/decisao$/i.exec(caminho) ?? []
      if (caminho !== '/v1/catalogo' && !item && !conceito) throw new ErroDeDados(404, 'nao_encontrado', 'Rota não encontrada.')
      const metodo = conceito ? 'PUT' : 'GET'
      if (req.method !== metodo) {
        res.setHeader('Allow', metodo)
        throw new ErroDeDados(405, 'metodo_invalido', 'Método não permitido nesta rota.')
      }
      if (conceito) await motor.decidir(conceito, (await lerJson(req)).opcao)
      responder(200, item || conceito ? await motor.item(item ?? conceito) : motor.catalogo())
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
  const motor = await abrirMotor({ pasta: resolve(env.INIT_CWD ?? '.', env.DADOS_PASTA), ...(env.DADOS_ESTADO && { estado: env.DADOS_ESTADO }) })
  const app = criarServidor(motor)
  app.listen(Number(env.PORT ?? 8080), env.DADOS_ENDERECO ?? '127.0.0.1')
  for (const sinal of ['SIGTERM', 'SIGINT']) process.on(sinal, () => app.close(() => motor.fechar()))
}

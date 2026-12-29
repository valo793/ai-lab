import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { env } from 'node:process'
import { pathToFileURL } from 'node:url'
import { MODELS, NOTICE } from './models.mjs'

const LIMIT = 8 * 1024 * 1024
const HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/i
const CHAT = '/v1/chat/completions'
const DATA_POLICY = {
  leaves_network: true,
  trains_on_data: true,
  retains_data: true,
  provider: 'NVIDIA',
  via: 'OpenRouter',
  notice: NOTICE,
  accept_header: 'X-Data-Exposure: accepted'
}
const FIELDS = [
  'model', 'messages', 'tools', 'tool_choice', 'parallel_tool_calls',
  'max_tokens', 'temperature', 'top_p', 'seed'
]
const UNAVAILABLE = [502, 'model_unavailable', 'O modelo gratuito está fora do ar agora. Tente mais tarde ou use o modelo da sua rede.']
const UPSTREAM_ERRORS = new Map([
  [401, [502, 'invalid_key', 'A chave do OpenRouter foi recusada. Confira a chave guardada no servidor.']],
  [402, [502, 'no_credit', 'A conta do OpenRouter ficou sem créditos disponíveis.']],
  [403, [502, 'upstream_refused', 'O OpenRouter recusou o pedido.']],
  [404, [502, 'no_endpoint', 'Nenhum provedor gratuito aceitou o pedido. O modelo pode ter saído do ar ou a sua conta do OpenRouter bloqueia modelos gratuitos que treinam com dados (openrouter.ai/settings/privacy).']],
  [429, [429, 'rate_limited', 'O limite gratuito do OpenRouter acabou por agora: 20 pedidos por minuto e 50 por dia, ou 1.000 por dia para contas que já compraram US$ 10 em créditos.']]
])

class RequestError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

function fail(status, code, message) {
  throw new RequestError(status, code, message)
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

function sendError(res, status, code, message) {
  const error = { code, message }
  if (code === 'data_exposure_not_accepted') error.data_policy = DATA_POLICY
  send(res, status, { error })
}

async function readJson(chunks) {
  let size = 0
  const buffers = []
  for await (const chunk of chunks) {
    size += chunk.length
    if (size > LIMIT) fail(413, 'body_too_large', 'O corpo ultrapassa 8 MiB.')
    buffers.push(chunk)
  }

  let body
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(buffers, size)))
  } catch {
    fail(400, 'invalid_json', 'Envie um objeto JSON válido.')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    fail(400, 'invalid_json', 'Envie um objeto JSON válido.')
  }
  return body
}

function buildPayload(body, model) {
  if (body.stream === true) fail(400, 'stream_not_supported', 'O serviço não aceita respostas em fluxo.')
  if (['models', 'plugins', 'provider'].some(field => Object.hasOwn(body, field))) {
    fail(400, 'field_not_allowed', 'Os campos models, plugins e provider são proibidos.')
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    fail(400, 'invalid_messages', 'Envie ao menos uma mensagem no campo messages.')
  }
  if (Object.hasOwn(body, 'tools') &&
      (!Array.isArray(body.tools) || body.tools.some(tool => tool?.type !== 'function'))) {
    fail(400, 'invalid_tools', 'Use apenas ferramentas do tipo function.')
  }

  const payload = Object.fromEntries(FIELDS.filter(field => Object.hasOwn(body, field))
    .map(field => [field, body[field]]))
  if (Object.hasOwn(body, 'reasoning_effort') && !model.efforts.includes(body.reasoning_effort)) {
    fail(400, 'invalid_reasoning_effort', 'O modelo não oferece esse nível de raciocínio.')
  }
  const effort = body.reasoning_effort ?? model.defaultEffort
  if (effort !== null) payload.reasoning = { effort }
  payload.provider = { max_price: { prompt: 0, completion: 0 }, allow_fallbacks: false }
  return payload
}

async function forward(res, upstream, key, payload, timeoutMs, disconnected) {
  const timeout = AbortSignal.timeout(timeoutMs)
  const transfer = new AbortController()
  const signal = AbortSignal.any([timeout, disconnected, transfer.signal])

  try {
    const reply = await fetch(upstream, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal
    })
    const retry = reply.headers.get('retry-after')
    if (retry && /^[0-9]+$/.test(retry) && !retry.includes(key)) res.setHeader('Retry-After', retry)
    if (reply.status !== 200) return sendError(res, ...(UPSTREAM_ERRORS.get(reply.status) ?? UNAVAILABLE))

    const body = await readJson(reply.body)
    if (Object.hasOwn(body, 'error') && !body.choices) {
      const code = body.error?.code
      const status = typeof code === 'string' && /^[0-9]{3}$/.test(code) ? Number(code) : code
      return sendError(res, ...(UPSTREAM_ERRORS.get(status) ?? UNAVAILABLE))
    }
    if (JSON.stringify(body).includes(JSON.stringify(key).slice(1, -1))) {
      return sendError(res, ...UNAVAILABLE)
    }
    send(res, 200, body)
  } catch {
    if (disconnected.aborted) return
    if (timeout.aborted) {
      return sendError(res, 504, 'upstream_timeout', 'O OpenRouter demorou demais para responder.')
    }
    sendError(res, ...UNAVAILABLE)
  } finally {
    transfer.abort()
  }
}

export function createApp({
  apiKey,
  upstream = 'https://openrouter.ai/api/v1/chat/completions',
  // Node's fetch gives up at 300 s by itself, with a less clear error.
  timeoutMs = 290_000,
  log = console.log
} = {}) {
  const rawKey = apiKey ?? ''
  const key = rawKey.replace(/^ +| +$/g, '')
  const invalidKey = /[^\x20-\x7e]/.test(rawKey) || / /.test(key)

  return createServer(async (req, res) => {
    const start = performance.now()
    const path = req.url.split('?', 1)[0]
    let modelId = null
    const isChat = path === CHAT
    const disconnected = new AbortController()
    res.on('close', () => {
      if (!res.writableFinished) disconnected.abort()
    })
    res.setHeader('Cache-Control', 'no-store')
    if (isChat) res.setHeader('X-Data-Policy', 'leaves-network; trains-on-data; retains-data')

    try {
      if ((path === '/v1' || path.startsWith('/v1/')) &&
          (!HOST.test(req.headers.host ?? '') || Object.hasOwn(req.headers, 'origin'))) {
        fail(403, 'forbidden_origin', 'Use o endereço local do serviço, sem o cabeçalho Origin.')
      }

      if (path !== '/health' && path !== '/v1/models' && !isChat) {
        fail(404, 'not_found', 'Rota não encontrada.')
      }
      const allowed = isChat ? 'POST' : 'GET'
      if (req.method !== allowed) {
        res.setHeader('Allow', allowed)
        fail(405, 'method_not_allowed', 'Método não permitido nesta rota.')
      }
      if (path === '/health') return send(res, 200, { status: 'ok' })
      if (path === '/v1/models') {
        const data = Array.from(MODELS, ([id, model]) => ({
          id,
          object: 'model',
          reasoning: { supported_efforts: model.efforts, default_effort: model.defaultEffort },
          data_policy: DATA_POLICY
        }))
        return send(res, 200, { object: 'list', data })
      }

      if (req.headers['x-data-exposure'] !== 'accepted') {
        fail(403, 'data_exposure_not_accepted',
          NOTICE + ' Um agente deve parar e só continuar se a pessoa responsável autorizar o envio destes dados. Para confirmar, envie X-Data-Exposure: accepted.')
      }
      if (invalidKey) return sendError(res, ...UPSTREAM_ERRORS.get(401))
      if (!key) fail(503, 'missing_key', 'O serviço está sem a chave do OpenRouter.')
      if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
        fail(415, 'unsupported_media_type', 'Envie Content-Type: application/json.')
      }
      if (Number(req.headers['content-length']) > LIMIT) {
        fail(413, 'body_too_large', 'O corpo ultrapassa 8 MiB.')
      }

      const body = await readJson(req.iterator({ destroyOnReturn: false }))
      const model = MODELS.get(body.model)
      if (!model) fail(400, 'model_not_allowed', 'Escolha um modelo listado em /v1/models.')
      modelId = body.model
      const payload = buildPayload(body, model)
      await forward(res, upstream, key, payload, timeoutMs, disconnected.signal)
    } catch (error) {
      if (res.destroyed) return
      if (error instanceof RequestError) {
        return sendError(res, error.status, error.code, error.message)
      }
      sendError(res, 500, 'internal_error', 'O serviço não conseguiu processar o pedido.')
    } finally {
      if (isChat) {
        log(JSON.stringify({
          model: modelId,
          status: res.headersSent ? res.statusCode : 499,
          durationMs: Math.round(performance.now() - start)
        }))
      }
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = env.OPENROUTER_API_KEY_FILE
  const app = createApp({ apiKey: file ? readFileSync(file, 'utf8').replace(/\r?\n$/, '') : env.OPENROUTER_API_KEY })
  app.listen(Number(env.PORT ?? 8080), '0.0.0.0')
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => app.close())
  }
}

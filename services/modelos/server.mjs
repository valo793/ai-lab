import { randomUUID } from 'node:crypto'
import { createVault } from './cofre.mjs'
import { containsKey, destination, modelInfo, POLICIES, providerRequest } from './custom.mjs'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { env } from 'node:process'
import { pathToFileURL } from 'node:url'
import { MODELS, NOTICE, openRouterDataPolicy } from './models.mjs'

const LIMIT = 8 * 1024 * 1024
// 8 MB de imagens em base64 mais o texto. O contêiner tem 128 MB: não aumente sem rever a memória.
const REQUEST_LIMIT = 12 * 1024 * 1024
const HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/i
const CHAT = '/v1/chat/completions'

function setDataPolicyHeader(res, policy = 'unknown') {
  const values = ['leaves-network']
  if (policy === 'trains' || policy === 'unknown') values.push('trains-on-data')
  if (policy !== 'no_retention') values.push('retains-data')
  res.setHeader('X-Data-Policy', values.join('; '))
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

// O 429 da conta cita "free-models-per-day" ou "free-models-per-min". Sem isso, quem recusou foi o provedor gratuito.
function upstreamError(status, body) {
  if (status === 429 && !/free-models-per/.test(body?.error?.message)) {
    return [429, 'provider_busy', 'O servidor gratuito deste modelo está cheio agora. Tente de novo em alguns instantes ou escolha outro.']
  }
  return UPSTREAM_ERRORS.get(status) ?? UNAVAILABLE
}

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
  if (code === 'data_exposure_not_accepted') error.data_policy = openRouterDataPolicy()
  send(res, status, { error })
}

async function readJson(chunks, limit = LIMIT) {
  let size = 0
  const buffers = []
  for await (const chunk of chunks) {
    size += chunk.length
    if (size > limit) fail(413, 'body_too_large', 'O corpo ultrapassa o limite de tamanho.')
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

function hasImages({ messages }) {
  return messages.some(message => Array.isArray(message?.content) && message.content.some(part => part?.type === 'image_url'))
}

function buildPayload(body, model) {
  if (body.stream === true) fail(400, 'stream_not_supported', 'O serviço não aceita respostas em fluxo.')
  if (['models', 'plugins', 'provider'].some(field => Object.hasOwn(body, field))) {
    fail(400, 'field_not_allowed', 'Os campos models, plugins e provider são proibidos.')
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    fail(400, 'invalid_messages', 'Envie ao menos uma mensagem no campo messages.')
  }
  if (!model.images && hasImages(body)) {
    fail(400, 'images_not_supported', 'Este modelo não aceita imagens.')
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
  if (!model.custom) {
    payload.provider = { max_price: { prompt: 0, completion: 0 }, allow_fallbacks: false }
    if (model.policy === 'no_retention') payload.provider.data_collection = 'deny'
  }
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
    if (reply.status !== 200) {
      const refusal = reply.status === 429 ? await readJson(reply.body).catch(() => null) : null
      res.upstreamStatus = reply.status
      return sendError(res, ...upstreamError(reply.status, refusal))
    }

    const body = await readJson(reply.body)
    if (Object.hasOwn(body, 'error') && !body.choices) {
      const code = body.error?.code
      const status = typeof code === 'string' && /^[0-9]{3}$/.test(code) ? Number(code) : code
      if (Number.isInteger(status)) res.upstreamStatus = status
      return sendError(res, ...upstreamError(status, body))
    }
    if (containsKey(body, key)) {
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

const CUSTOM_ERRORS = new Map([
  [400, [502, 'upstream_refused', 'O provedor recusou o pedido. O modelo pode não aceitar imagens, ferramentas ou conversas deste tamanho.']],
  [401, [502, 'invalid_key', 'O provedor recusou a chave deste modelo. Cadastre-o de novo com uma chave válida.']],
  [402, [502, 'no_credit', 'A conta neste provedor está sem créditos.']],
  [403, [502, 'upstream_refused', 'O provedor recusou a chave ou não liberou este modelo para ela. Confira se a chave foi copiada inteira.']],
  [404, [502, 'no_endpoint', 'O provedor não encontrou este modelo.']],
  [429, [429, 'rate_limited', 'O limite de uso neste provedor acabou por agora.']]
])
const refusesKey = status => status === 401 || status === 403

async function loadVault(vault, required = true) {
  try {
    return { hidden: [], ...await vault.load() }
  } catch {
    if (required) fail(503, 'vault_unavailable', 'O cofre de modelos está indisponível. Confira a configuração do serviço.')
    return { entries: [], hidden: [] }
  }
}

function safeDecode(value) {
  try { return decodeURIComponent(value) } catch { return value }
}

function checkedDestination(body, key) {
  const url = destination(body.provider, body.base_url)
  if (!url || !/^[!-~]{1,4096}$/.test(key) || containsKey(url, key) ||
      containsKey(new URL(url).hostname, key) || containsKey(safeDecode(url), key)) {
    fail(400, 'invalid_provider', 'Confira o provedor, o endereço HTTPS e a chave de API.')
  }
  return url
}

function forgetDiscovery(discoveries, token) {
  clearTimeout(discoveries.get(token)?.timer)
  discoveries.delete(token)
}

function savedEntry(entries, provider, url, fixedKey) {
  const matches = entries.filter(entry => entry.provider === provider && entry.url === url)
  return matches.find(entry => entry.default === true) ??
    matches.findLast(entry => entry.default === undefined) ??
    (provider === 'openrouter' && url === destination('openrouter') && fixedKey
      ? { provider, url, key: fixedKey } : undefined)
}

function savedKeys(entries, fixedKey) {
  const candidates = [...entries, { provider: 'openrouter', url: destination('openrouter') }]
  const keys = []
  const seen = new Set()
  for (const { provider, url } of candidates) {
    const group = JSON.stringify([provider, url])
    if (seen.has(group)) continue
    seen.add(group)
    const entry = savedEntry(entries, provider, url, fixedKey)
    if (entry) keys.push({
      provider, ...(provider === 'other' ? { base_url: url } : {}),
      ending: entry.key.length >= 20 ? entry.key.slice(-4) : null
    })
  }
  return { keys }
}

async function editEntry(req, entries, id, secrets) {
  const entry = entries.find(item => item.id === id)
  if (!entry) fail(404, 'not_found', 'Modelo não encontrado.')
  requireJson(req)
  const { name = entry.name, policy = entry.policy, key } = await readJson(req.iterator({ destroyOnReturn: false }))
  if (key !== undefined) {
    const fresh = typeof key === 'string' ? key.trim() : ''
    checkedDestination({ provider: entry.provider, ...(entry.provider === 'other' && { base_url: entry.url }) }, fresh)
    if (entries.some(item => item.key === fresh && (item.provider !== entry.provider || item.url !== entry.url))) {
      fail(400, 'invalid_key_source', 'Essa chave pertence a outro provedor ou endereço.')
    }
    secrets.push(fresh)
    // Quem troca uma chave vencida quer trocá-la em todos os modelos que a usam.
    const old = entry.key
    for (const item of entries) {
      if (item.key === old && item.provider === entry.provider && item.url === entry.url) item.key = fresh
    }
  }
  if (typeof name !== 'string' || !name.trim() || name.length > 512 || !POLICIES.includes(policy)) {
    fail(400, 'invalid_model', 'Confira o nome do modelo e o nível dos dados.')
  }
  Object.assign(entry, { name: name.trim(), policy })
  if (entries.some(item => secrets.some(secret => containsKey([item.model, modelInfo(item)], secret)))) {
    fail(400, 'invalid_model', 'Confira o nome do modelo e a chave de API.')
  }
}

async function customRoute(req, res, path, vault, timeoutMs, disconnected, requestProvider, fixedKey, discoveries) {
  const snapshot = await loadVault(vault)
  const { entries, hidden } = snapshot
  if (req.method === 'GET') return send(res, 200, { ...savedKeys(entries, fixedKey), removed: hidden.length })
  const secrets = [...entries.map(entry => entry.key), fixedKey]
  const signal = AbortSignal.any([disconnected, AbortSignal.timeout(timeoutMs)])
  let created
  let usedToken
  const id = path.slice('/v1/custom-models/'.length)
  if (req.method === 'DELETE' && MODELS.has(id)) {
    if (!hidden.includes(id)) hidden.push(id)
  } else if (id === 'restore') {
    snapshot.hidden = []
  } else if (req.method === 'PATCH') {
    await editEntry(req, entries, id, secrets)
  } else if (req.method === 'DELETE') {
    snapshot.entries = entries.filter(entry => entry.id !== id)
    const removed = entries.find(entry => entry.id === id)
    if (!removed) fail(404, 'not_found', 'Modelo não encontrado.')
    if (savedEntry(entries, removed.provider, removed.url, fixedKey) === removed) {
      const remaining = snapshot.entries.filter(entry => entry.provider === removed.provider && entry.url === removed.url)
      const replacement = remaining.findLast(entry => entry.key === removed.key) ?? remaining.at(-1)
      if (replacement) replacement.default = true
    }
  } else {
    requireJson(req)
    const body = await readJson(req.iterator({ destroyOnReturn: false }))
    const discover = path.endsWith('/discover')
    let key = typeof body.key === 'string' ? body.key.trim() : ''
    const requestedUrl = destination(body.provider, body.base_url)
    if (Object.hasOwn(body, 'key_from')) {
      const source = body.key_from === 'saved'
        ? savedEntry(entries, body.provider, requestedUrl, fixedKey)
        : !discover && entries.find(entry => entry.id === body.key_from)
      if (Object.hasOwn(body, 'key') || !source || source.provider !== body.provider ||
          source.url !== destination(body.provider, body.base_url)) {
        fail(400, 'invalid_key_source', 'Escolha uma chave do mesmo provedor e endereço.')
      }
      key = source.key
    }
    if (Object.hasOwn(body, 'discovery_token')) {
      const source = discoveries.get(body.discovery_token)
      if (discover || Object.hasOwn(body, 'key') || Object.hasOwn(body, 'key_from') ||
          (source && (source.provider !== body.provider || source.url !== requestedUrl))) {
        fail(400, 'invalid_key_source', 'Busque os modelos novamente ou informe a chave.')
      }
      if (!source || source.expires <= Date.now()) {
        fail(400, 'discovery_expired', 'Busque os modelos novamente ou informe a chave.')
      }
      key = source.key
      usedToken = body.discovery_token
    }
    const url = checkedDestination(body, key)
    if (secrets.some(secret => containsKey(safeDecode(url), secret))) {
      fail(400, 'invalid_provider', 'Confira o endereço HTTPS do provedor.')
    }
    if (entries.some(entry => entry.key === key && (entry.provider !== body.provider || entry.url !== url))) {
      fail(400, 'invalid_key_source', 'Essa chave pertence a outro provedor ou endereço.')
    }
    const discovered = models => {
      const result = { models, ...(models.length ? {} : { manual: true }) }
      if (body.remember === true) {
        const token = randomUUID()
        if (discoveries.size >= 128) forgetDiscovery(discoveries, discoveries.keys().next().value)
        const timer = setTimeout(() => discoveries.delete(token), 300_000).unref()
        discoveries.set(token, { provider: body.provider, url, key, expires: Date.now() + 300_000, timer })
        result.discovery_token = token
      }
      return send(res, 200, result)
    }
    secrets.push(key)
    if (discover) {
      try {
        const reply = await requestProvider({ provider: body.provider, url, key }, '/models', signal)
        if (reply.statusCode !== 200) {
          reply.destroy()
          if ([404, 405, 501].includes(reply.statusCode)) return discovered([])
          if (refusesKey(reply.statusCode)) fail(401, 'invalid_key', 'O provedor recusou a chave.')
          throw new Error()
        }
        const catalog = await readJson(reply)
        if (!Array.isArray(catalog.data)) return discovered([])
        const openRouter = new URL(url).hostname === 'openrouter.ai'
        const models = catalog.data
          .filter(item => typeof item?.id === 'string' && item.id.length <= 512)
          .map(item => ({ id: item.id, name: [item.name, item.display_name, item.id].find(value => typeof value === 'string' && value.length <= 512) }))
          .map(item => {
            const known = openRouter ? MODELS.get(item.id) : undefined
            return known ? { ...item, policy: known.policy } : item
          })
          .filter(item => !secrets.some(secret => containsKey(item, secret)))
        return discovered(models)
      } catch (error) {
        if (error instanceof RequestError && error.status === 401) throw error
        fail(502, 'discovery_failed', 'Não foi possível buscar modelos. Confira a chave ou digite o modelo.')
      }
    }
    const { model, name = model, policy = 'unknown' } = body
    if ([model, name].some(value => typeof value !== 'string' || !value.trim() || value.length > 512) ||
        !POLICIES.includes(policy) || secrets.some(secret => containsKey([model, name], secret)) ||
        entries.some(entry => containsKey(modelInfo(entry), key))) {
      fail(400, 'invalid_model', 'Confira o nome do modelo e o nível dos dados.')
    }
    const entry = {
      id: 'custom/' + randomUUID(), provider: body.provider, url, key, model: model.trim(), name: name.trim(),
      policy
    }
    created = modelInfo(entry)
    if (secrets.some(secret => containsKey(created, secret))) fail(400, 'invalid_model', 'Confira a chave de API.')
    const previous = savedEntry(entries, entry.provider, entry.url, fixedKey)
    entry.default = body.default_key === true || !previous
    if (entry.default) {
      for (const item of entries) {
        if (item.provider === entry.provider && item.url === entry.url) item.default = false
      }
    } else if (entries.includes(previous)) {
      previous.default = true
    }
    entries.push(entry)
  }
  const result = await vault.save(snapshot).catch(() => null)
  if (result === 'conflict') fail(409, 'vault_conflict', 'A lista de modelos mudou. Tente de novo.')
  if (result === 'full') fail(413, 'vault_full', 'O cofre de modelos está cheio.')
  if (result !== 'saved') fail(503, 'vault_unavailable', 'Não foi possível gravar no cofre de modelos.')
  if (usedToken) forgetDiscovery(discoveries, usedToken)
  if (created) return send(res, 201, created)
  res.writeHead(204).end()
}

function requireJson(req) {
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    fail(415, 'unsupported_media_type', 'Envie Content-Type: application/json.')
  }
  if (Number(req.headers['content-length']) > LIMIT) {
    fail(413, 'body_too_large', 'O corpo ultrapassa 8 MiB.')
  }
}

async function forwardCustom(res, entry, payload, timeoutMs, disconnected, requestProvider, secrets) {
  const timeout = AbortSignal.timeout(timeoutMs)
  try {
    const reply = await requestProvider(entry, '/chat/completions', AbortSignal.any([timeout, disconnected]), payload)
    if (reply.statusCode !== 200) {
      reply.destroy()
      const retry = reply.headers?.['retry-after']
      if (/^[0-9]{1,6}$/.test(retry ?? '')) res.setHeader('Retry-After', retry)
      if (reply.statusCode === 400 && hasImages(payload)) {
        return sendError(res, 502, 'upstream_refused', 'O provedor recusou o pedido com imagem. Tire a imagem ou escolha um modelo que leia imagens.')
      }
      return sendError(res, ...(CUSTOM_ERRORS.get(reply.statusCode) ?? [502, 'model_unavailable', 'O provedor não respondeu ao pedido.']))
    }
    const body = await readJson(reply)
    if (!Array.isArray(body.choices) || secrets.some(secret => containsKey(body, secret))) throw new Error()
    send(res, 200, body)
  } catch {
    if (!disconnected.aborted) {
      sendError(res, timeout.aborted ? 504 : 502, 'model_unavailable', 'O provedor não respondeu ao pedido.')
    }
  }
}

export function createApp({
  apiKey,
  vault = createVault(env.COFRE_KEY_FILE, env.COFRE_URL),
  requestProvider = providerRequest,
  upstream = 'https://openrouter.ai/api/v1/chat/completions',
  // Node's fetch gives up at 300 s by itself, with a less clear error.
  timeoutMs = 290_000,
  log = console.log
} = {}) {
  const discoveries = new Map()
  const rawKey = apiKey ?? ''
  const key = rawKey.replace(/^ +| +$/g, '')
  const invalidKey = /[^\x20-\x7e]/.test(rawKey) || / /.test(key)

  return createServer(async (req, res) => {
    const start = performance.now()
    const rawPath = req.url.split('?', 1)[0]
    const path = rawPath.startsWith('/v1/custom-models/') ? safeDecode(rawPath) : rawPath
    let modelId = null
    const isChat = path === CHAT
    const keys = path === '/v1/custom-models/keys'
    const custom = path === '/v1/custom-models' || path === '/v1/custom-models/discover' || path === '/v1/custom-models/restore'
    const own = /^\/v1\/custom-models\/custom\/[a-f0-9-]{36}$/.test(path)
    const single = own || MODELS.has(path.slice('/v1/custom-models/'.length))
    const disconnected = new AbortController()
    res.on('close', () => {
      if (!res.writableFinished) disconnected.abort()
    })
    res.setHeader('Cache-Control', 'no-store')
    if (isChat) setDataPolicyHeader(res)

    try {
      if ((path === '/v1' || path.startsWith('/v1/')) &&
          (!HOST.test(req.headers.host ?? '') || Object.hasOwn(req.headers, 'origin'))) {
        fail(403, 'forbidden_origin', 'Use o endereço local do serviço, sem o cabeçalho Origin.')
      }

      if (path !== '/health' && path !== '/v1/models' && !isChat && !custom && !single && !keys) {
        fail(404, 'not_found', 'Rota não encontrada.')
      }
      const allowed = own ? ['DELETE', 'PATCH'] : single ? ['DELETE'] : isChat || custom ? ['POST'] : ['GET']
      if (!allowed.includes(req.method)) {
        res.setHeader('Allow', allowed.join(', '))
        fail(405, 'method_not_allowed', 'Método não permitido nesta rota.')
      }
      if (custom || single || keys) return await customRoute(req, res, path, vault, timeoutMs, disconnected.signal, requestProvider, key, discoveries)
      if (path === '/health') return send(res, 200, { status: 'ok' })
      if (path === '/v1/models') {
        const data = Array.from(MODELS, ([id, model]) => ({
          id,
          object: 'model',
          ...(model.images && { images: true }),
          reasoning: { supported_efforts: model.efforts, default_effort: model.defaultEffort },
          name: model.name,
          policy: model.policy,
          data_policy: openRouterDataPolicy(model)
        }))
        const { entries, hidden } = await loadVault(vault, false)
        return send(res, 200, { object: 'list', data: [...data.filter(item => !hidden.includes(item.id)), ...entries.map(modelInfo)] })
      }

      if (req.headers['x-data-exposure'] !== 'accepted') {
        fail(403, 'data_exposure_not_accepted',
          NOTICE + ' Um agente deve parar e só continuar se a pessoa responsável autorizar o envio destes dados. Para confirmar, envie X-Data-Exposure: accepted.')
      }
      let snapshot
      if (invalidKey || !key) {
        snapshot = await loadVault(vault, false)
        if (!snapshot.entries.length) {
          if (invalidKey) return sendError(res, ...UPSTREAM_ERRORS.get(401))
          fail(503, 'missing_key', 'O serviço está sem chave do OpenRouter.')
        }
      }
      requireJson(req)
      const body = await readJson(req.iterator({ destroyOnReturn: false }), REQUEST_LIMIT)
      if (typeof body.model === 'string' && body.model.startsWith('custom/')) {
        const { entries } = snapshot ?? await loadVault(vault)
        const entry = entries.find(item => item.id === body.model)
        if (!entry) fail(400, 'model_not_allowed', 'Escolha um modelo listado em /v1/models.')
        modelId = entry.id
        setDataPolicyHeader(res, entry.policy)
        const payload = buildPayload(body, { custom: true, images: modelInfo(entry).images, efforts: [], defaultEffort: null })
        payload.model = entry.model
        if (entry.policy === 'no_retention' && new URL(entry.url).hostname === 'openrouter.ai') {
          payload.provider = { data_collection: 'deny' }
        }
        if (entry.provider === 'openai' && payload.max_tokens !== undefined) {
          payload.max_completion_tokens = payload.max_tokens
          delete payload.max_tokens
        }
        // A API da NVIDIA responde em fluxo quando o pedido não diz o contrário.
        if (entry.provider === 'nvidia') payload.stream = false
        return await forwardCustom(res, entry, payload, timeoutMs, disconnected.signal, requestProvider,
          [...entries.map(item => item.key), key])
      }
      if (invalidKey) return sendError(res, ...UPSTREAM_ERRORS.get(401))
      if (!key) fail(503, 'missing_key', 'O serviço está sem chave do OpenRouter.')
      const model = MODELS.get(body.model)
      if (!model) fail(400, 'model_not_allowed', 'Escolha um modelo listado em /v1/models.')
      modelId = body.model
      setDataPolicyHeader(res, model.policy)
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
          upstreamStatus: res.upstreamStatus,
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

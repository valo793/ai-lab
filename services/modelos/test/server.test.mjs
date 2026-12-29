import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../server.mjs'
import { NOTICE } from '../models.mjs'

const KEY = 'fake-key-for-local-tests'
const GLM = 'z-ai/glm-5.3:free'
const GEMMA = 'google/gemma-4-31b-it:free'
const SUPER = 'nvidia/nemotron-3.5-super-vl:free'
const CHAT = '/v1/chat/completions'
const LIMIT = 12 * 1024 * 1024
const BASE = { model: SUPER, messages: [{ role: 'user', content: 'mensagem privada de teste' }] }
const HEADERS = { 'Content-Type': 'application/json', 'X-Data-Exposure': 'accepted' }
const RESPONSE = { choices: [{ message: { role: 'assistant', content: 'Resposta de teste.' } }] }
const POLICY = {
  leaves_network: true,
  trains_on_data: true,
  retains_data: true,
  notice: NOTICE,
  accept_header: 'X-Data-Exposure: accepted'
}

async function listen(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    return closed
  })
  return 'http://127.0.0.1:' + server.address().port
}

async function setup(t, { respond = (_req, res) => res.end(JSON.stringify(RESPONSE)), ...options } = {}) {
  const calls = []
  const logs = []
  const target = await listen(t, createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    calls.push({ url: req.url, method: req.method, headers: req.headers, body: JSON.parse(Buffer.concat(chunks)) })
    respond(req, res)
  }))
  const base = await listen(t, createApp({
    apiKey: KEY, upstream: target + '/api/v1/chat/completions', log: line => {
      assert.equal(line.split('\n').length, 1)
      logs.push(JSON.parse(line))
    }, ...options
  }))
  const chat = (body = BASE, headers = HEADERS) => fetch(base + CHAT, {
    method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body)
  })
  return { base, chat, calls, logs }
}

function raw(base, path, options, write = req => req.end()) {
  return new Promise((resolve, reject) => {
    const req = request(base + path, options, async res => {
      const chunks = []
      for await (const chunk of res) chunks.push(chunk)
      resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(Buffer.concat(chunks)) })
    })
    req.on('error', reject)
    write(req)
  })
}

async function error(response, status, code) {
  assert.equal(response.status, status)
  const body = await response.json()
  assert.deepEqual(Object.keys(body), ['error'])
  assert.equal(body.error.code, code)
  assert.ok(body.error.message)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-data-policy'), 'leaves-network; trains-on-data; retains-data')
  return body.error
}

test('rotas, catálogo e restrições de Host e Origin', async t => {
  const { base, calls } = await setup(t, { apiKey: undefined })
  const health = await fetch(base + '/health', { headers: { Origin: 'null' } })
  assert.equal(health.status, 200)
  assert.equal(health.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await health.json(), { status: 'ok' })

  const expected = [
    [GLM, 'GLM 5.3', 'Decart', 'no_retention', false, false, false, /não guarda/],
    [GEMMA, 'Gemma 4 31B', 'Google AI Studio', 'retains', true, false, true, /55 dias/],
    [SUPER, 'Nemotron 3.5 Super VL', 'NVIDIA', 'trains', true, true, true, /treinar modelos/]
  ]
  for (const host of ['127.0.0.1', 'localhost:8080', '[::1]:8080']) {
    const result = await raw(base, '/v1/models', { headers: { Host: host } })
    assert.equal(result.status, 200)
    assert.equal(result.headers['cache-control'], 'no-store')
    assert.equal(result.body.object, 'list')
    assert.equal(result.body.data.length, expected.length)
    for (const [index, [id, name, provider, policy, images, trains, retains, notice]] of expected.entries()) {
      const model = result.body.data[index]
      assert.deepEqual(model, {
        id, name, policy, object: 'model', ...(images && { images: true }),
        reasoning: id === GLM ? { supported_efforts: ['low', 'high', 'max'], default_effort: 'high' } : { supported_efforts: [], default_effort: null },
        data_policy: { ...POLICY, provider, via: 'OpenRouter', trains_on_data: trains, retains_data: retains, notice: model.data_policy.notice }
      })
      assert.match(model.data_policy.notice, notice)
      assert.match(model.data_policy.notice, /Os dados saem da sua rede.*OpenRouter.*Não envie senhas, dados pessoais nem código confidencial/)
    }
    assert.ok(result.body.data.every(model => model.id.endsWith(':free')))
  }
  for (const headers of [{ Host: 'localhost.example' }, { Host: '127.0.0.1:bad' }, { Origin: '' }]) {
    const result = await raw(base, CHAT, { method: 'POST', headers })
    assert.equal(result.status, 403)
    assert.equal(result.body.error.code, 'forbidden_origin')
    assert.equal(result.headers['x-data-policy'], 'leaves-network; trains-on-data; retains-data')
  }
  assert.equal((await raw(base, '/v1/extra', { headers: { Origin: 'null' } })).status, 403)
  for (const path of ['/other', '/v1/extra']) {
    const result = await fetch(base + path)
    assert.equal(result.status, 404)
    assert.equal(result.headers.get('cache-control'), 'no-store')
    assert.equal((await result.json()).error.code, 'not_found')
  }
  for (const path of ['/health', '/v1/models', CHAT]) {
    const result = await fetch(base + path, { method: 'PUT' })
    assert.equal(result.status, 405)
    assert.equal(result.headers.get('allow'), path === CHAT ? 'POST' : 'GET')
    assert.equal((await result.json()).error.code, 'method_not_allowed')
  }
  assert.equal(calls.length, 0)
})

test('só o aceite exato libera a leitura e o envio', async t => {
  const { chat, calls, logs, base } = await setup(t)
  for (const headers of [{}, { 'X-Data-Exposure': 'true' }, { 'X-Data-Exposure': 'Accepted' }]) {
    const denied = await error(await chat('{', headers), 403, 'data_exposure_not_accepted')
    assert.deepEqual(denied.data_policy, POLICY)
    assert.ok(denied.message.includes(NOTICE))
  assert.doesNotMatch(denied.message, /NVIDIA/)
    assert.match(denied.message, /pessoa responsável autorizar.*X-Data-Exposure: accepted/)
  }
  const early = await raw(base, CHAT, {
    method: 'POST', headers: { 'Content-Length': LIMIT + 1 }
  }, req => req.flushHeaders())
  assert.equal(early.status, 403)
  assert.equal(calls.length, 0)
  assert.deepEqual(logs.map(entry => [entry.model, entry.status]), Array(4).fill([null, 403]))
})

test('chave é verificada depois do aceite e antes do corpo', async t => {
  for (const [apiKey, status, code] of [
    [' ', 503, 'missing_key'], [KEY + '\n', 502, 'invalid_key'], ['á', 502, 'invalid_key']
  ]) {
    const { chat, calls } = await setup(t, { apiKey })
    await error(await chat(BASE, {}), 403, 'data_exposure_not_accepted')
    await error(await chat('{', { 'X-Data-Exposure': 'accepted' }), status, code)
    assert.equal(calls.length, 0)
  }
})

test('validação de tipo, tamanho, modelo, mensagens, ferramentas e raciocínio', async t => {
  const { chat, base, calls } = await setup(t)
  await error(await chat('{', { ...HEADERS, 'Content-Type': 'text/plain' }), 415, 'unsupported_media_type')
  for (const body of ['{', 'null', '[]', '42']) await error(await chat(body), 400, 'invalid_json')
  const large = await raw(base, CHAT, {
    method: 'POST', headers: { ...HEADERS, 'Content-Length': LIMIT + 1 }
  }, req => req.flushHeaders())
  assert.equal(large.status, 413)
  const chunked = await raw(base, CHAT, { method: 'POST', headers: HEADERS }, req => {
    req.write(Buffer.alloc(LIMIT))
    req.end(' ')
  })
  assert.equal(chunked.status, 413)
  for (const [patch, code] of [
    [{ model: 'paid' }, 'model_not_allowed'], [{ stream: true }, 'stream_not_supported'],
    [{ messages: [] }, 'invalid_messages'], [{ messages: undefined }, 'invalid_messages'],
    [{ tools: [{ type: 'web_search' }] }, 'invalid_tools'], [{ tools: null }, 'invalid_tools'],
    [{ reasoning_effort: 'low' }, 'invalid_reasoning_effort'],
    [{ reasoning_effort: null }, 'invalid_reasoning_effort'],
    [{ model: SUPER, reasoning_effort: 'none' }, 'invalid_reasoning_effort'],
    ...['models', 'plugins', 'provider'].map(field => [{ [field]: null }, 'field_not_allowed'])
  ]) await error(await chat({ ...BASE, ...patch }), 400, code)
  assert.equal(calls.length, 0)
})

test('repassa somente os campos permitidos, com preço zero e sem fallback', async t => {
  const { chat, calls, logs } = await setup(t, { apiKey: '  ' + KEY + ' ' })
  const fields = {
    tools: [{ type: 'function', function: { name: 'demo' } }],
    tool_choice: 'auto', parallel_tool_calls: false, max_tokens: 12, temperature: 0, top_p: 1, seed: 0
  }
  const response = await chat({
    ...BASE, ...fields, reasoning: { effort: 'low' },
    web_search: true, stream: false, extra: 'ignore'
  }, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8' })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('x-data-policy'), 'leaves-network; trains-on-data; retains-data')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), RESPONSE)
  const provider = { max_price: { prompt: 0, completion: 0 }, allow_fallbacks: false }
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/v1/chat/completions')
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].headers.authorization, 'Bearer ' + KEY)
  assert.equal(calls[0].headers['content-type'], 'application/json')
  assert.deepEqual(calls[0].body, { ...BASE, ...fields, provider })
  assert.equal(logs[0].model, SUPER)
  assert.equal(logs[0].status, 200)
  assert.ok(logs[0].durationMs >= 0)
  assert.ok(!JSON.stringify(logs).includes(KEY))
  assert.ok(!JSON.stringify(logs).includes(BASE.messages[0].content))

  const glm = await chat({ ...BASE, model: GLM })
  assert.equal(glm.status, 200)
  assert.equal(glm.headers.get('x-data-policy'), 'leaves-network')
  await glm.json()
  assert.deepEqual(calls[1].body, { ...BASE, model: GLM, reasoning: { effort: 'high' }, provider: { ...provider, data_collection: 'deny' } })

  const gemma = await chat({ ...BASE, model: GEMMA })
  assert.equal(gemma.status, 200)
  assert.equal(gemma.headers.get('x-data-policy'), 'leaves-network; retains-data')
  await gemma.json()
  assert.deepEqual(calls[2].body, { ...BASE, model: GEMMA, provider })
})

test('traduz erros do OpenRouter, preserva só Retry-After numérico e protege a chave', async t => {
  const checks = [
    [401, 502, 'invalid_key'], [402, 502, 'no_credit'], [403, 502, 'upstream_refused'],
    [404, 502, 'no_endpoint'], [429, 429, 'provider_busy'], [503, 502, 'model_unavailable'],
    [200, 429, 'provider_busy', '429'], [200, 502, 'model_unavailable', KEY],
    [429, 429, 'rate_limited', 429, 'Rate limit exceeded: free-models-per-day. '],
    [200, 429, 'rate_limited', 429, 'Rate limit exceeded: free-models-per-min. ']
  ]
  let index = 0
  const { chat, calls, logs } = await setup(t, { respond(_req, res) {
    const [status, , , code, reason = ''] = checks[index]
    res.writeHead(status, { 'Retry-After': index === 4 ? '20' : KEY })
    res.end(JSON.stringify({ error: { code, message: reason + KEY + BASE.messages[0].content } }))
  } })
  for (; index < checks.length; index++) {
    const [, status, code] = checks[index]
    const response = await chat()
    assert.equal(response.headers.get('retry-after'), index === 4 ? '20' : null)
    const failure = await error(response, status, code)
    assert.ok(!JSON.stringify(failure).includes(KEY))
    assert.ok(!failure.message.includes(BASE.messages[0].content))
    assert.equal(calls.length, index + 1)
  }
  assert.deepEqual(logs.map(line => line.upstreamStatus), [401, 402, 403, 404, 429, 503, 429, undefined, 429, 429])
  assert.ok(!JSON.stringify(logs).includes(KEY))
  assert.ok(!JSON.stringify(logs).includes(BASE.messages[0].content))
})

test('trata resposta inválida, corpo grande, redirecionamento, falha de rede e chave refletida', async t => {
  const responses = [
    (_req, res) => res.end('{'),
    (_req, res) => res.end('[]'),
    (_req, res) => res.end(Buffer.alloc(LIMIT + 1, 32)),
    (_req, res) => res.writeHead(302, { Location: '/forbidden-redirect' }).end(),
    (_req, res) => res.destroy(),
    (_req, res) => res.end(JSON.stringify({ choices: [{ text: KEY }] }))
  ]
  const { chat, calls } = await setup(t, { respond(req, res) { responses.shift()(req, res) } })
  for (let i = 1; i <= 6; i++) {
    const failure = await error(await chat(), 502, 'model_unavailable')
    assert.ok(!failure.message.includes(KEY))
    assert.equal(calls.length, i)
  }
})

test('limita o tempo até o fim da resposta e cancela o upstream', { timeout: 3000 }, async t => {
  const closed = Promise.withResolvers()
  const { chat, calls } = await setup(t, { timeoutMs: 300, respond(_req, res) {
    res.on('close', closed.resolve)
    res.write('{')
  } })
  await error(await chat(), 504, 'upstream_timeout')
  await closed.promise
  assert.equal(calls.length, 1)
})

test('desconectar o cliente cancela o upstream', { timeout: 3000 }, async t => {
  const started = Promise.withResolvers()
  const closed = Promise.withResolvers()
  const { base, calls, logs } = await setup(t, { respond(_req, res) {
    res.on('close', closed.resolve)
    res.write('{')
    started.resolve()
  } })
  const client = request(base + CHAT, { method: 'POST', headers: HEADERS })
  client.on('error', () => {})
  client.end(JSON.stringify(BASE))
  await started.promise
  client.destroy()
  await closed.promise
  for (let i = 0; !logs.length && i < 20; i++) await delay(10)
  assert.equal(calls.length, 1)
  assert.deepEqual(logs.map(entry => [entry.model, entry.status]), [[SUPER, 499]])
})

test('encaminha partes de texto e imagem somente para o modelo visual', async t => {
  const { chat, calls } = await setup(t)
  const messages = [{ role: 'user', content: [
    { type: 'text', text: 'Considere a imagem.' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=', detail: 'low' } },
  ] }]
  const rejected = await chat({ model: GLM, messages })
  assert.equal(rejected.status, 400)
  assert.equal((await rejected.json()).error.code, 'images_not_supported')
  assert.equal(rejected.headers.get('x-data-policy'), 'leaves-network')
  assert.equal(calls.length, 0)
  assert.equal((await chat({ model: SUPER, messages })).status, 200)
  assert.deepEqual(calls[0].body.messages, messages)
})

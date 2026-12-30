import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, get } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { createVault } from '../cofre.mjs'
import { destination, modelInfo, publicAddress, publicLookup } from '../custom.mjs'
import { createApp } from '../server.mjs'

const key = 'sk-or-chave-ficticia-de-teste'
test('aceita URL personalizada apenas em Outro e mostra o domínio na política', () => {
  const url = 'https://example.test:8443/v1'
  assert.equal(destination('openai', url), null)
  assert.equal(destination('openai', 'https://api.openai.com/v1'), null)
  assert.equal(destination('other', url), url)
  assert.equal(modelInfo({ provider: 'other', url, policy: 'unknown' }).data_policy.provider, 'example.test')
})

async function listen(t, server) {
  const ready = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await ready
  t.after(() => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  return 'http://127.0.0.1:' + server.address().port
}

test('recusa endereços locais, credenciais e resoluções DNS para endereços proibidos', async () => {
  for (const address of ['127.0.0.1', '10.2.3.4', '100.64.0.1', '169.254.0.1', '172.31.9.1',
    '192.168.0.1', '::1', 'fe80::1', 'fc00::1', '::ffff:8.8.8.8']) {
    assert.equal(publicAddress(address), false, address)
  }
  for (const address of ['http://example.test', 'https://user:pass@example.test', 'https://example.test/#',
    'https://2130706433/v1', 'https://[::ffff:8.8.8.8]/v1']) {
    assert.equal(destination('other', address), null)
  }
  for (const address of ['8.8.8.8', '2606:4700::1111']) assert.equal(publicAddress(address), true)
  await new Promise(resolve => publicLookup('example.test', { all: true }, (error, addresses) => {
    assert.ok(error)
    assert.equal(addresses, undefined)
    resolve()
  }, (_host, options, done) => {
    assert.equal(options.all, true)
    done(null, [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }])
  }))
})

test('cifra com nonce novo, detecta adulteração e preserva a versão concorrente', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'modelos-cofre-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const file = join(folder, 'cofre.key')
  await writeFile(file, 'chave-mestra-de-teste')
  let state = { version: 0, block: '' }
  const addr = await listen(t, createServer(async (req, res) => {
    assert.equal(req.headers.host, 'localhost')
    assert.equal(req.headers['x-ai-lab'], '1')
    if (req.method === 'PUT') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const input = JSON.parse(Buffer.concat(chunks))
      if (input.version !== state.version) return res.writeHead(409).end()
      state = { version: input.version + 1, block: input.block }
    }
    res.end(JSON.stringify(state))
  }))
  const vault = createVault(file, addr + '/cofre')
  const first = await vault.load()
  first.entries.push({ key })
  assert.equal(await vault.save(first), 'saved')
  const initial = state.block
  assert.equal(initial.includes(key), false)
  assert.equal(await vault.save(first), 'conflict')
  const next = await vault.load()
  assert.deepEqual(next.entries, [{ key }])
  assert.equal(await vault.save(next), 'saved')
  assert.notEqual(state.block, initial)
  const changed = Buffer.from(state.block, 'base64')
  changed[12] ^= 1
  state.block = changed.toString('base64')
  await assert.rejects(vault.load())
  state = { version: 0, block: '' }
  assert.equal(await vault.save({ ...await vault.load(), entries: [{ key }], hidden: ['a'] }), 'saved')
  const { entries, hidden } = await vault.load()
  assert.deepEqual({ entries, hidden }, { entries: [{ key }], hidden: ['a'] })
})

test('cadastra e remove modelos, vincula a chave ao destino e exige aceite sem trava de preço', async t => {
  let entries = []
  let offline = false
  let reflected = false
  const requests = []
  const log = []
  const root = await listen(t, createApp({
    vault: {
      async load() {
        if (offline) throw Error(key)
        return { entries: structuredClone(entries) }
      },
      async save(snapshot) { entries = snapshot.entries; return 'saved' }
    },
    log: value => log.push(value),
    async requestProvider(entry, path, _signal, payload) {
      requests.push({ entry, path, payload })
      const body = path === '/models'
        ? { data: [{ id: 'demo:free', name: 'Demo' }, { id: 'z-ai/glm-5.3:free', name: 'GLM 5.3' }, { id: key, name: 'Eco' }] }
        : { choices: [{ message: { content: reflected ? key : 'Resposta simulada' } }] }
      return Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { statusCode: 200 })
    }
  }))
  async function call(path, { body, method = body ? 'POST' : 'GET', accept, origin } = {}) {
    const headers = {}
    if (body) headers['Content-Type'] = 'application/json'
    if (accept) headers['X-Data-Exposure'] = 'accepted'
    if (origin) headers.Origin = 'https://example.test'
    const response = await fetch(root + '/v1/' + path, { method, headers, body: JSON.stringify(body) })
    const raw = await response.text()
    assert.equal(raw.includes(key), false)
    return { status: response.status, headers: response.headers, data: raw && JSON.parse(raw) }
  }
  const credentials = { provider: 'openrouter', key }
  assert.equal((await call('custom-models/discover', { body: credentials, origin: true })).status, 403)
  const found = await call('custom-models/discover', { body: { ...credentials, remember: true } })
  assert.deepEqual(found.data.models, [
    { id: 'demo:free', name: 'Demo' },
    { id: 'z-ai/glm-5.3:free', name: 'GLM 5.3', policy: 'no_retention' }
  ])
  const created = await call('custom-models', { body: {
    provider: 'openrouter', discovery_token: found.data.discovery_token,
    model: 'demo:free', policy: 'no_retention'
  } })
  assert.equal(created.status, 201)
  const { id, data_policy } = created.data
  assert.equal(data_policy.leaves_network, true)
  assert.equal(created.data.policy, 'no_retention')
  assert.equal(data_policy.trains_on_data, false)
  assert.equal(data_policy.retains_data, false)
  assert.equal((await call('custom-models', { body: {
    provider: 'openai', key_from: id, model: 'demo'
  } })).status, 400)
  assert.equal((await call('custom-models', { body: {
    ...credentials, base_url: 'https://example.test/v1', model: 'demo'
  } })).status, 400)
  const reused = await call('custom-models', { body: { provider: 'openrouter', key_from: id, model: 'demo' } })
  assert.equal(reused.data.policy, 'unknown')
  assert.equal(reused.data.data_policy.trains_on_data, true)
  const chat = { model: id, messages: [{ role: 'user', content: 'Teste' }] }
  assert.equal((await call('chat/completions', { body: chat })).status, 403)
  assert.equal(requests.length, 1)
  const result = await call('chat/completions', { body: chat, accept: true })
  assert.equal(result.status, 200)
  assert.equal(result.headers.get('x-data-policy'), 'leaves-network')
  assert.equal(requests.at(-1).payload.model, 'demo:free')
  assert.deepEqual(requests.at(-1).payload.provider, { data_collection: 'deny' })
  const unknown = await call('chat/completions', { body: { ...chat, model: reused.data.id }, accept: true })
  assert.equal(unknown.status, 200)
  assert.equal(unknown.headers.get('x-data-policy'), 'leaves-network; trains-on-data; retains-data')
  assert.equal(Object.hasOwn(requests.at(-1).payload, 'provider'), false)
  reflected = true
  assert.equal((await call('chat/completions', { body: chat, accept: true })).status, 502)
  offline = true
  assert.equal((await call('models')).data.data.length, 3)
  assert.equal((await call('custom-models/' + id, { method: 'DELETE' })).status, 503)
  offline = false
  assert.equal(entries.length, 2)
  assert.equal((await call('custom-models/' + encodeURIComponent(id), { method: 'DELETE' })).status, 204)
  assert.ok(!(await call('models')).data.data.some(item => item.id === id))
  assert.equal(JSON.stringify(log).includes(key), false)
})

test('explica a recusa do provedor e adapta o limite de resposta da OpenAI', async t => {
  let statusCode = 401
  let sent
  const entry = { id: 'custom/00000000-0000-4000-8000-000000000001', provider: 'openai',
    url: 'https://api.openai.com/v1', key, model: 'demo', name: 'Demo', policy: 'unknown' }
  const root = await listen(t, createApp({
    vault: { load: async () => ({ entries: [entry] }), save: async () => 'saved' },
    log() {},
    async requestProvider(_entry, _path, _signal, payload) {
      sent = payload
      return Object.assign(Readable.from([Buffer.from('{"error":"segredo-interno"}')]), { statusCode, headers: { 'retry-after': '30' } })
    }
  }))
  const post = (path, body) => fetch(root + '/v1/' + path, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'X-Data-Exposure': 'accepted' } })
  const refused = await post('custom-models/discover', { provider: 'openai', key })
  assert.equal(refused.status, 401)
  assert.equal((await refused.json()).error.code, 'invalid_key')
  const chat = { model: entry.id, max_tokens: 16, messages: [{ role: 'user', content: 'Oi' }] }
  for (const [status, code] of [[401, 'invalid_key'], [402, 'no_credit'], [404, 'no_endpoint'], [429, 'rate_limited'], [500, 'model_unavailable']]) {
    statusCode = status
    const reply = await post('chat/completions', chat)
    const body = await reply.text()
    assert.equal(JSON.parse(body).error.code, code)
    assert.equal(body.includes('segredo-interno'), false)
  }
  assert.equal(sent.max_completion_tokens, 16)
  assert.equal(Object.hasOwn(sent, 'max_tokens'), false)
  assert.equal(Object.hasOwn(sent, 'stream'), false)

  Object.assign(entry, { provider: 'nvidia', url: 'https://integrate.api.nvidia.com/v1' })
  await post('chat/completions', chat)
  assert.equal(sent.stream, false)
  assert.equal(sent.max_tokens, 16)
  statusCode = 400
  const picture = { model: entry.id, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] }] }
  const refusal = async body => (await (await post('chat/completions', body)).json()).error
  assert.match((await refusal(picture)).message, /com imagem/)
  assert.doesNotMatch((await refusal(chat)).message, /com imagem/)
  entry.model = 'nvidia/nemotron-3-ultra-550b-a55b'
  assert.equal((await refusal(picture)).code, 'images_not_supported')
  const listed = (await (await fetch(root + '/v1/models')).json()).data.find(item => item.id === entry.id)
  assert.equal(listed.images, false)
})

test('chaves guardadas respeitam o padrão, o endereço e a exclusão', async t => {
  const serverKey = 'sk-or-segredo-servidor-srvr'
  const firstKey = 'sk-segredo-mais-antigo-aaaa'
  const legacyKey = 'sk-segredo-ja-cadastrado-bbbb'
  const freshKey = 'sk-segredo-chave-nova-cccc'
  const legacyId = 'custom/00000000-0000-4000-8000-000000000001'
  const legacy = {
    provider: 'openai', url: 'https://api.openai.com/v1', id: legacyId,
    key: legacyKey, model: 'legado', name: 'Legado', policy: 'unknown'
  }
  let entries = [{ ...legacy, id: legacyId.replace(/1$/, '2'), key: firstKey }, legacy]
  let requestedKey
  const logs = []
  const root = await listen(t, createApp({
    apiKey: serverKey,
    vault: {
      async load() { return { entries: structuredClone(entries) } },
      async save(snapshot) { entries = snapshot.entries; return 'saved' }
    },
    async requestProvider(entry) {
      requestedKey = entry.key
      return Object.assign(Readable.from([Buffer.from('{"data":[]}')]), { statusCode: 200 })
    },
    log: value => logs.push(value)
  }))
  async function call(route, { method = 'GET', body, headers } = {}) {
    const response = await fetch(root + '/v1/custom-models' + route, {
      method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
    })
    const raw = await response.text()
    for (const secret of [serverKey, firstKey, legacyKey, freshKey]) assert.ok(!raw.includes(secret))
    return { status: response.status, data: raw ? JSON.parse(raw) : null }
  }
  async function add(provider, credential, options = {}) {
    const reply = await call('', { method: 'POST', body: { provider, model: 'modelo', ...credential, ...options } })
    assert.equal(reply.status, 201)
    return reply.data.id
  }
  async function discover(provider, options = {}) {
    return call('/discover', { method: 'POST', body: { provider, key_from: 'saved', ...options } })
  }
  async function remove(id) {
    assert.equal((await call('/' + id, { method: 'DELETE' })).status, 204)
  }
  const keys = async () => (await call('/keys')).data.keys
  assert.deepEqual(await keys(), [
    { provider: 'openai', ending: 'bbbb' }, { provider: 'openrouter', ending: 'srvr' }
  ])
  assert.equal((await call('/keys', { headers: { Origin: 'https://example.test' } })).status, 403)
  // fetch não deixa trocar o Host.
  const strange = await new Promise((resolve, reject) => get(root + '/v1/custom-models/keys', { headers: { Host: 'example.test' } },
    response => { response.resume(); resolve(response.statusCode) }).on('error', reject))
  assert.equal(strange, 403)
  assert.equal((await call('/ausente')).status, 404)
  assert.equal((await discover('openai', { key: freshKey })).status, 400)
  assert.equal((await call('', { method: 'POST', body: {
    provider: 'openai', key_from: 'saved', key: freshKey, model: 'modelo'
  } })).status, 400)

  const alternate = await add('openai', { key: freshKey })
  assert.equal(entries.find(entry => entry.id === legacyId).default, true)
  assert.equal((await discover('openai')).status, 200)
  assert.equal(requestedKey, legacyKey)
  const usingLegacy = await add('openai', { key_from: 'saved' })
  assert.equal(entries.find(entry => entry.id === usingLegacy).key, legacyKey)
  await remove(legacyId)
  assert.equal(entries.find(entry => entry.id === usingLegacy).default, true)
  await remove(usingLegacy)
  assert.equal(entries.find(entry => entry.id === alternate).default, true)
  assert.equal((await keys()).find(item => item.provider === 'openai').ending, 'cccc')

  const routerAlternate = await add('openrouter', { key: 'outra-chave-router' })
  assert.equal((await discover('openrouter')).status, 200)
  assert.equal(requestedKey, serverKey)
  const routerDefault = await add('openrouter', { key: 'outra-chave-router' }, { default_key: true })
  assert.equal((await keys()).find(item => item.provider === 'openrouter').ending, null)
  await remove(routerDefault)
  assert.equal(entries.find(entry => entry.id === routerAlternate).default, true)
  await remove(routerAlternate)
  assert.equal((await keys()).find(item => item.provider === 'openrouter').ending, 'srvr')

  await add('other', { key: 'chave-outro-a' }, { base_url: 'https://example.com/a/' })
  await add('other', { key: 'chave-outro-b' }, { base_url: 'https://example.com/b' })
  assert.deepEqual((await keys()).filter(item => item.provider === 'other'), [
    { provider: 'other', base_url: 'https://example.com/a', ending: null },
    { provider: 'other', base_url: 'https://example.com/b', ending: null }
  ])
  assert.equal((await discover('other', { base_url: 'https://example.com/a' })).status, 200)
  assert.equal(requestedKey, 'chave-outro-a')
  assert.equal((await discover('other', { base_url: 'https://example.com/c' })).status, 400)
  assert.ok(!JSON.stringify(logs).includes(serverKey))
  assert.ok(!JSON.stringify(logs).includes(legacyKey))
})

test('edita modelos, troca a chave de quem a usa e esconde os incluídos', async t => {
  let saved = { entries: ['1', '2', '3'].map(n => ({ id: `custom/00000000-0000-4000-8000-00000000000${n}`,
    provider: n === '3' ? 'groq' : 'openai', url: n === '3' ? 'https://api.groq.com/openai/v1' : 'https://api.openai.com/v1',
    key: n === '3' ? 'chave-groq' : key, model: 'demo', name: 'Demo ' + n, policy: 'unknown' })) }
  const root = await listen(t, createApp({ log() {}, vault: {
    load: async () => structuredClone(saved),
    save: async ({ entries, hidden }) => { saved = { entries, hidden }; return 'saved' }
  } }))
  const call = async (method, path, body) => {
    const reply = await fetch(root + '/v1/' + path, { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
    const raw = await reply.text()
    assert.ok(!raw.includes(key) && !raw.includes('chave-nova'))
    return { status: reply.status, data: raw && JSON.parse(raw) }
  }
  const [first, second, groq] = saved.entries.map(entry => 'custom-models/' + encodeURIComponent(entry.id))
  assert.equal((await call('PATCH', first, { name: ' Novo ', policy: 'retains', key: 'chave-nova' })).status, 204)
  assert.deepEqual(saved.entries.map(entry => [entry.name, entry.policy, entry.key]),
    [['Novo', 'retains', 'chave-nova'], ['Demo 2', 'unknown', 'chave-nova'], ['Demo 3', 'unknown', 'chave-groq']])
  assert.equal((await call('PATCH', second, { name: 'Outro' })).status, 204)
  assert.equal(saved.entries[1].key, 'chave-nova')
  const before = structuredClone(saved)
  for (const body of [{ name: ' ' }, { policy: 'x' }, { key: '' }, { key: 5 }, { key: 'com espaço' }, { key: 'chave-groq' },
    { name: 'chave-nova' }, { name: 'segredo-x', key: 'segredo-x' }]) {
    assert.equal((await call('PATCH', first, body)).status, 400, JSON.stringify(body))
  }
  assert.equal((await call('PATCH', groq.slice(0, -1) + '9', { name: 'x' })).status, 404)
  assert.deepEqual(saved, before)

  const glm = 'custom-models/' + encodeURIComponent('z-ai/glm-5.3:free')
  const list = async () => (await call('GET', 'models')).data.data.map(item => item.name)
  assert.ok((await list()).includes('GLM 5.3'))
  assert.equal((await call('PATCH', glm, { name: 'x' })).status, 405)
  for (let turn = 0; turn < 2; turn++) assert.equal((await call('DELETE', glm)).status, 204)
  assert.ok(!(await list()).includes('GLM 5.3'))
  assert.equal((await call('GET', 'custom-models/keys')).data.removed, 1)
  assert.equal((await call('POST', 'custom-models/restore')).status, 204)
  assert.ok((await list()).includes('GLM 5.3'))
  assert.equal(saved.entries.length, 3)
})

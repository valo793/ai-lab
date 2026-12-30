import { lookup } from 'node:dns'
import { request } from 'node:https'
import { BlockList, isIP } from 'node:net'

const PROVIDERS = new Map([
  ['openrouter', ['OpenRouter', 'https://openrouter.ai/api/v1']],
  ['openai', ['OpenAI', 'https://api.openai.com/v1']],
  ['anthropic', ['Anthropic', 'https://api.anthropic.com/v1']],
  ['gemini', ['Google Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai']],
  ['groq', ['Groq', 'https://api.groq.com/openai/v1']],
  ['mistral', ['Mistral', 'https://api.mistral.ai/v1']],
  ['nvidia', ['NVIDIA', 'https://integrate.api.nvidia.com/v1']],
  ['other', ['Outro']]
])

export const POLICIES = ['trains', 'retains', 'no_retention', 'unknown']
const blocked = new BlockList()
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 3]
]) blocked.addSubnet(address, bits, 'ipv4')
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
const blockedV6 = new BlockList()
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  blockedV6.addSubnet(address, bits, 'ipv6')
}

export function publicAddress(address) {
  const family = isIP(address)
  if (family === 4) return !blocked.check(address, 'ipv4')
  return family === 6 && globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6')
}

export function destination(provider, baseUrl) {
  const config = PROVIDERS.get(provider)
  if (!config || (baseUrl !== undefined && (provider !== 'other' || typeof baseUrl !== 'string'))) return null
  try {
    const url = new URL(baseUrl ?? config[1])
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (url.protocol !== 'https:' || url.username || url.password || /^https:\/\/[^/]*@/i.test(baseUrl ?? '') || url.href.includes('#') ||
        url.href.includes('?') || (isIP(host) && !publicAddress(host))) return null
    return url.origin + url.pathname.replace(/\/+$/, '')
  } catch {
    return null
  }
}

export function publicLookup(host, options, done, resolve = lookup) {
  resolve(host, { ...options, all: true }, (error, addresses) => {
    if (error) return done(error)
    if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) {
      return done(new Error('Endereço indisponível.'))
    }
    if (options.all) return done(null, addresses)
    done(null, addresses[0].address, addresses[0].family)
  })
}

export function providerRequest(entry, path, signal, payload) {
  const headers = { Authorization: 'Bearer ' + entry.key, 'Content-Type': 'application/json' }
  if (entry.provider === 'anthropic' && path === '/models' && entry.url === PROVIDERS.get('anthropic')[1]) {
    headers['x-api-key'] = entry.key
    headers['anthropic-version'] = '2023-06-01'
    delete headers.Authorization
  }
  return new Promise((resolve, reject) => {
    const req = request(entry.url + path, {
      method: payload === undefined ? 'GET' : 'POST',
      headers,
      signal,
      lookup: publicLookup,
      agent: false
    }, res => resolve(res))
    req.on('error', reject)
    req.end(payload === undefined ? undefined : JSON.stringify(payload))
  })
}

export function containsKey(body, key) {
  return Boolean(key) && (JSON.stringify(body) ?? '').includes(JSON.stringify(key).slice(1, -1))
}

// Nenhum provedor informa isso de forma padronizada. Os demais ficam liberados e o provedor decide.
const TEXT_ONLY = /(^|\/)nemotron-3-ultra-/

export function modelInfo(entry) {
  const { id, name, provider, policy } = entry
  return {
    id, name, custom: true, images: !TEXT_ONLY.test(entry.model), provider, policy, object: 'model',
    reasoning: { supported_efforts: [], default_effort: null },
    data_policy: {
      leaves_network: true,
      trains_on_data: policy === 'trains' || policy === 'unknown',
      retains_data: policy !== 'no_retention',
      provider: provider === 'other' ? new URL(entry.url).hostname : PROVIDERS.get(provider)[0],
      notice: 'O que você enviar sai da sua rede. O nível dos dados foi informado por quem cadastrou o modelo. Se for desconhecido, considere que o provedor guarda os dados e treina com eles.',
      accept_header: 'X-Data-Exposure: accepted'
    }
  }
}

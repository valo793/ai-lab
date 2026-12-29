// Opens the real window against a fake server that is late, fails once and then loads.
// node tests/abertura.mjs <exe> <temporary folder>
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'

const [exe, output] = process.argv.slice(2)
mkdirSync(output, { recursive: true })
const port = 9334
const sleep = ms => new Promise(done => setTimeout(done, ms))
async function until(what, check, limit = 30_000) {
  for (const end = Date.now() + limit; Date.now() < end; await sleep(100)) {
    const value = await Promise.resolve().then(check).catch(() => undefined)
    if (value) return value
  }
  throw new Error(`tempo esgotado: ${what}`)
}
const free = createServer().listen(0, '127.0.0.1')
await new Promise(done => free.once('listening', done))
const address = free.address().port
await new Promise(done => free.close(done))
let prepared = 0
const server = createServer((request, response) => {
  if (request.url.endsWith('/models')) return response.end(JSON.stringify({ data: [{ id: 'exemplo/Muse-Glimmer-1.5-30B-IQ2_XXS.gguf', reasoning: { supported_efforts: ['none', 'low', 'medium', 'high', 'xhigh'], default_effort: 'medium' } }] }))
  prepared += 1
  setTimeout(() => { response.statusCode = prepared === 1 ? 503 : 200; response.end('{}') }, 6000)
})
const app = spawn(exe, [], { stdio: 'inherit', env: { ...process.env, AI_LAB_SIMULADO: '', AI_LAB_BASE_URL: `http://127.0.0.1:${address}/v1`, WEBVIEW2_USER_DATA_FOLDER: resolve(output, 'webview'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1` } })
let failed = false
try {
  const target = await until('janela', async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(item => item.type === 'page'))
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail })
  let id = 0
  const waiting = new Map()
  socket.onmessage = ({ data }) => { const reply = JSON.parse(data); waiting.get(reply.id)?.(reply); waiting.delete(reply.id) }
  const send = (method, params = {}) => new Promise(done => { waiting.set(++id, done); socket.send(JSON.stringify({ id, method, params })) })
  const page = async expression => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.result.value
  const picture = async name => writeFileSync(join(output, `${name}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'))
  const stage = name => until(name, () => page(`document.querySelector('.startup')?.dataset.stage === '${name}'`))
  const click = name => until(name, () => page(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.startsWith('${name}')); b?.click(); return !!b })()`))
  const frames = () => page(`new Promise(done => { let n = 0; const start = performance.now(); const tick = now => now - start < 1500 ? (n++, requestAnimationFrame(tick)) : done(Math.round(n / (now - start) * 1000)); requestAnimationFrame(tick) })`)
  await stage('connecting')
  await sleep(1200)
  await picture('1-conectando')
  server.listen(address, '127.0.0.1')
  await stage('preparing')
  console.log('quadros por segundo no carregamento:', await frames())
  await until('atalho para entrar', () => page(`document.body.textContent.includes('Entrar enquanto carrega')`))
  if (!await page(`(() => {
    const shell = document.querySelector('.conversation-shell')
    const button = shell.querySelector('button')
    button.focus()
    return shell.inert && document.activeElement !== button
  })()`)) throw new Error('A área encoberta recebeu foco durante a abertura')
  await sleep(400)
  await picture('2-preparando')
  await stage('failed')
  await sleep(700)
  await picture('3-falhou')
  await click('Tentar de novo')
  await stage('preparing')
  if (process.env.PAUSA) await sleep(+process.env.PAUSA)
  await until('app aberto', () => page(`!document.querySelector('.startup')`))
  if (!await page(`(() => {
    const shell = document.querySelector('.conversation-shell')
    const button = shell.querySelector('button')
    button.focus()
    return !shell.inert && document.activeElement === button
  })()`)) throw new Error('A área principal não voltou a receber foco')
  console.log('modelo:', await page(`document.querySelector('[aria-label="Modelo"]').textContent`), '| pedidos de preparo:', prepared)
  console.log('quadros por segundo no app:', await frames())
  await picture('4-aberto')
  if (prepared !== 2) throw new Error('o preparo devia ter sido pedido duas vezes')
  console.log('PASSOU')
} catch (error) { console.error(error); failed = true } finally { app.kill(); server.close(); server.closeAllConnections() }
process.exit(failed ? 1 : 0)

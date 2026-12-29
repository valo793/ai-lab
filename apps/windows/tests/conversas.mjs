// Real window and real service: a conversation survives closing the app and goes on where it was.
// node tests/conversas.mjs <app exe> <service exe> <temporary folder>
import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const [exe, serviceExe, output] = process.argv.slice(2)
const debugPort = 9335
const address = '127.0.0.1:10199'
rmSync(output, { recursive: true, force: true })
mkdirSync(output, { recursive: true })
const project = resolve(output, 'projeto')
cpSync(resolve(import.meta.dirname, '../../../fixtures/projeto-demo'), project, { recursive: true })
const sleep = ms => new Promise(done => setTimeout(done, ms))
async function until(what, check, limit = 30_000) {
  for (const end = Date.now() + limit; Date.now() < end; await sleep(150)) {
    const value = await Promise.resolve().then(check).catch(() => undefined)
    if (value) return value
  }
  throw new Error(`tempo esgotado: ${what}`)
}
const expect = (what, ok) => { console.log(ok ? 'ok' : 'FALHOU', what); if (!ok) throw new Error(what) }
const api = async (path = '') => (await fetch(`http://${address}/v1/conversas${path}`, { headers: { 'X-AI-Lab': '1' } })).json()

const running = new Set()
const run = (file, env) => { const child = spawn(file, [], { stdio: 'inherit', env: { ...process.env, ...env } }); running.add(child); return child }
const stop = child => new Promise(done => { running.delete(child); if (child.exitCode !== null) done(); else { child.once('exit', done); child.kill() } })
const startService = () => run(serviceExe, { CONVERSAS_ENDERECO: address, CONVERSAS_BANCO: resolve(output, 'conversas.sqlite') })

async function openApp() {
  const app = run(exe, { AI_LAB_SIMULADO: '1', AI_LAB_PASTA_TESTE: project, AI_LAB_CONVERSAS_URL: `http://${address}`,
    WEBVIEW2_USER_DATA_FOLDER: resolve(output, 'webview'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort} --remote-debugging-address=127.0.0.1` })
  const target = await until('janela', async () => (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find(item => item.type === 'page'))
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail })
  let id = 0
  const waiting = new Map()
  socket.onmessage = ({ data }) => { const reply = JSON.parse(data); waiting.get(reply.id)?.(reply); waiting.delete(reply.id) }
  const send = (method, params = {}) => new Promise(done => { waiting.set(++id, done); socket.send(JSON.stringify({ id, method, params })) })
  const page = async expression => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.result.value
  const text = () => page('document.body.innerText')
  return {
    page, text,
    sees: what => until(`texto "${what}"`, async () => (await text()).includes(what)),
    click: name => until(`botão ${name}`, () => page(`(() => { const b = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent).trim() === ${JSON.stringify(name)} && !b.disabled); b?.click(); return !!b })()`)),
    async ask(prompt) {
      await until('campo', () => page(`(() => { const t = document.querySelector('textarea'); t?.focus(); return !!t })()`))
      await send('Input.insertText', { text: prompt })
      await this.click('Enviar tarefa')
    },
    picture: async name => writeFileSync(join(output, `${name}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64')),
    async close() { socket.close(); await stop(app) },
  }
}

let failed = false
try {
  let service = startService()
  await until('serviço', async () => (await fetch(`http://${address}/health`)).ok)
  let app = await openApp()
  await app.click('Escolher pasta')
  await app.ask('Veja por que o teste falha')
  const [first] = await until('conversa guardada', async () => {
    const { itens } = await api()
    if (!itens.length) return
    const { conteudo } = await api(`/${itens[0].id}`)
    return conteudo.eventos.at(-1).type === 'task_finished' && itens
  })
  expect('título e projeto no servidor', first.titulo === 'Veja por que o teste falha' && first.projeto === 'projeto')
  const before = (await api(`/${first.id}`)).conteudo.eventos.length
  await app.close()

  app = await openApp()
  await app.click(first.titulo)
  await app.sees('Conversa guardada')
  await sleep(400)
  await app.picture('reaberta')
  expect('reaberta só para leitura', !(await app.page(`!!document.querySelector('textarea')`)))
  await app.click('Continuar')
  await app.ask('E agora?')
  const after = await until('continuação guardada', async () => {
    const found = await api(`/${first.id}`)
    return found.conteudo.eventos.filter(event => event.type === 'task_finished').length === 2 && found
  })
  expect('mesma conversa, com o começo preservado', (await api()).itens.length === 1 && after.conteudo.eventos.length > before && after.revisao > first.revisao)

  await stop(service)
  await app.ask('Sem servidor?')
  await app.sees('Servidor de conversas fora do ar')
  await app.picture('fora-do-ar')
  service = startService()
  await until('guardada depois que o servidor voltou', async () =>
    (await api(`/${first.id}`)).conteudo.eventos.filter(event => event.type === 'task_finished').length === 3, 40_000)
  expect('sem duplicar depois da volta', (await api()).itens.length === 1)

  await app.click('Fechar sessão')
  await app.click(`Apagar ${first.titulo}`)
  await app.click('Apagar?')
  await until('apagada', async () => (await api()).itens.length === 0)
  await app.close()
} catch (error) {
  failed = true
  console.error(error)
} finally {
  await Promise.all([...running].map(stop))
}
console.log(failed ? 'FALHOU' : 'PASSOU')
process.exit(failed ? 1 : 0)

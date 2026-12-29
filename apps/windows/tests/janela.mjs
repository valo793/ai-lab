// Drives the debug window on a throwaway copy of the demo project.
// node tests/janela.mjs <exe> <temporary folder> [approve|deny]
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const [exe, output, decision = 'approve'] = process.argv.slice(2)
const port = 9333
const project = resolve(output, `projeto-${decision}`)
rmSync(project, { recursive: true, force: true })
cpSync(resolve(import.meta.dirname, '../../../fixtures/projeto-demo'), project, { recursive: true })
const app = spawn(exe, [], {
  stdio: 'inherit',
  env: { ...process.env, AI_LAB_PASTA_TESTE: project, WEBVIEW2_USER_DATA_FOLDER: resolve(output, 'webview'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1` },
})
const sleep = ms => new Promise(done => setTimeout(done, ms))
async function until(what, check, limit = 60_000) {
  for (const end = Date.now() + limit; Date.now() < end; await sleep(200)) {
    const value = await Promise.resolve().then(check).catch(() => undefined)
    if (value) return value
  }
  throw new Error(`tempo esgotado: ${what}`)
}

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
  const picture = async name => writeFileSync(join(output, `${decision}-${name}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'))
  const click = name => until(`botão ${name}`, () => page(`(() => { const b = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent).trim() === ${JSON.stringify(name)} && !b.disabled); b?.click(); return !!b })()`))

  const model = `document.querySelector('[aria-label="Modelo"]')?.dataset.value`
  await until('modelos', () => page(model))
  console.log('modelo:', await page(model))
  console.log('endereço da página:', await page('location.origin'))
  console.log('pasta fora do seletor:', await page(`window.__TAURI_INTERNALS__.invoke('open_session', { root: 'C:\\\\Windows' }).then(() => 'ABRIU', e => e.code)`))
  console.log('acesso direto a arquivos pela página:', await page(`window.__TAURI_INTERNALS__.invoke('plugin:dialog|open', { options: {} }).then(() => 'PERMITIU', () => 'bloqueado')`))
  await click('Escolher pasta')
  await click('Permissões')
  await click('Pode editar e rodar comandos')
  await click('Confirmar confiança')
  await until('permissão', () => page(`document.querySelector('[aria-label="Permissões"]').textContent.includes('rodar')`))
  const level = `document.querySelector('button[aria-label="Raciocínio"]')`
  await click('Raciocínio')
  await page(`document.querySelector('input[aria-label="Raciocínio"]').focus()`)
  const press = async key => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key }) }
  await press('End')
  await sleep(700)
  await picture('raciocinio')
  for (let i = 0; i < 6 && await page(`${level}.dataset.value !== 'low'`); i++) { await press('ArrowLeft'); await sleep(60) }
  await until('raciocínio baixo guardado', () => page(`${level}.dataset.value === 'low' && localStorage.getItem('ai-lab.raciocinio')?.includes('low')`))
  await page(`document.querySelector('textarea').focus()`)
  await send('Input.insertText', { text: 'Os testes estão falhando. Encontre o bug, corrija e rode os testes de novo.' })
  await click('Enviar tarefa')
  let number = 0
  await until('fim da tarefa', async () => {
    const card = await page(`document.querySelector('.approval-card')?.innerText`)
    if (card) {
      await sleep(300)
      await picture(`pedido-${++number}`)
      const extra = await page(`(() => { const d = document.documentElement; return d.scrollWidth > d.clientWidth || d.scrollHeight > d.clientHeight ? JSON.stringify([d.scrollWidth, d.clientWidth, d.scrollHeight, d.clientHeight, innerWidth, innerHeight, ...[...document.querySelectorAll('*')].filter(e => e.getBoundingClientRect().right > d.clientWidth + 1).map(e => e.tagName + '.' + e.className).slice(0, 6)]) : '' })()`)
      if (extra) { failed = true; console.log('conteúdo sobrando na janela:', extra) }
      console.log(`pedido ${number}:`, card.replace(/\s+/g, ' '))
      await click(decision === 'approve' ? 'Permitir' : 'Recusar')
      await until('decisão registrada', () => page(`document.querySelector('.approval-card')?.innerText !== ${JSON.stringify(card)}`), 5000).catch(() => {})
    }
    return page(`!!document.querySelector('.task-summary')`)
  }, 400_000)
  await sleep(400)
  await picture('final')
  console.log('resumo:', (await page(`document.querySelector('.task-summary').innerText`)).replace(/\s+/g, ' '))
  const changed = () => !readFileSync(join(project, 'src/desconto.js'), 'utf8').includes('subtotal > MINIMO')
  const tests = () => spawnSync('node', ['--test'], { cwd: project }).status
  console.log('arquivo alterado no disco:', changed(), '| testes fora do app:', tests() === 0 ? 'passam' : 'falham')
  if (decision === 'approve') {
    if (!changed() || tests() !== 0) failed = true
    if (!(await page(`document.querySelector('.task-summary').innerText.includes('passou')`))) { failed = true; console.log('o resumo não reconheceu o teste') }
    await click('Desfazer')
    await until('desfazer', () => !changed(), 10_000)
    console.log('desfazer devolveu o arquivo original: true')
  } else if (changed()) failed = true
  socket.close()
} catch (error) {
  failed = true
  console.error(error)
} finally {
  app.kill()
}
console.log(failed ? 'FALHOU' : 'PASSOU')
process.exit(failed ? 1 : 0)

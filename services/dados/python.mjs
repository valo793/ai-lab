import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env } from 'node:process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { ErroDeDados } from './erro.mjs'

const RODANDO = 2
const CODIGO = 100_000

/**
 * Roda código Python num processo à parte, que só alcança os dados pedindo por aqui.
 * O processo tem o mesmo acesso ao computador que este serviço: ligue apenas num ambiente isolado ou no seu próprio PC.
 */
export function abrirPython({ comando, prazoMs = 60_000, log = console.error }) {
  let rodando = 0
  /** `buscar` recebe um SQL e devolve as colunas dele. */
  return async function executar(codigo, buscar) {
    if (typeof codigo !== 'string' || !codigo.trim()) throw new ErroDeDados(400, 'python_invalido', 'Escreva um código para rodar.')
    if (codigo.length > CODIGO) throw new ErroDeDados(413, 'python_invalido', 'Este código é grande demais.')
    if (rodando >= RODANDO) throw new ErroDeDados(429, 'ocupado', 'Já há códigos Python rodando. Espere um terminar.')
    rodando++
    const pasta = mkdtempSync(join(tmpdir(), 'ai-lab-python-'))
    // As variáveis do serviço não passam: podem ter caminhos e chaves.
    const processo = spawn(comando, ['-I', '-X', 'utf8', fileURLToPath(new URL('executar.py', import.meta.url))], {
      cwd: pasta, windowsHide: true, env: env.SYSTEMROOT ? { SYSTEMROOT: env.SYSTEMROOT } : {}
    })
    const saiu = new Promise(pronto => processo.once('close', pronto).once('error', erro => { log(erro.message); pronto() }))
    let demorou = false
    const relogio = setTimeout(() => { demorou = true; processo.kill('SIGKILL') }, prazoMs)
    let queixa = ''
    processo.stderr.setEncoding('utf8').on('data', parte => { queixa = (queixa + parte).slice(-2000) })
    processo.stdin.on('error', () => {})
    const enviar = mensagem => processo.stdin.write(JSON.stringify(mensagem) + '\n')
    try {
      enviar({ codigo })
      for await (const linha of createInterface({ input: processo.stdout })) {
        const mensagem = JSON.parse(linha)
        if (mensagem.fim) return mensagem.fim
        enviar(await buscar(mensagem.consulta).catch(erro => {
          if (!(erro instanceof ErroDeDados)) log(erro)
          return { erro: erro instanceof ErroDeDados ? erro.message : 'A consulta falhou.' }
        }))
      }
      if (demorou) throw new ErroDeDados(504, 'demorou', `O código passou de ${prazoMs / 1000} segundos e foi interrompido.`)
      if (queixa) log(queixa)
      throw new ErroDeDados(502, 'python_falhou', 'O Python parou antes de terminar. Pode ter faltado memória.')
    } finally {
      clearTimeout(relogio)
      processo.kill('SIGKILL')
      await saiu
      rodando--
      rmSync(pasta, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}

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
export const PARQUET = 24 * 1024 * 1024
export const FIM_GRAVACAO = 36 * 1024 * 1024
const FIM = 8 * 1024 * 1024

export function prepararPython(dados, python, ponte) {
  const fontePython = () => dados.motor.definicao.fontes.find(({ id, python }) => python === true && ponte.ligada(id))
  return {
    ligado: () => Boolean(python || fontePython()),
    async executar(codigo, gravar = false) {
      const fonte = python ? undefined : fontePython()
      if (!python && !fonte) throw new ErroDeDados(409, 'python_desligado', 'O Python ainda não está ligado neste serviço.')
      validarCodigo(codigo)
      const comecou = performance.now()
      const consultas = []
      const tabelas = dados.motor.usados(codigo, 'python').map(({ id }) => id)
      const buscar = sql => {
        if (typeof sql === 'string') consultas.push(sql)
        return dados.motor.exportar(sql)
      }
      const resultado = await (fonte ? ponte.python(fonte.id, codigo, buscar, tabelas, gravar) : python(codigo, buscar, tabelas, gravar))
      return { resultado, usa: dados.motor.usados(consultas.join('\n;\n')), ms: Math.round(performance.now() - comecou) }
    }
  }
}

export function validarCodigo(codigo) {
  if (typeof codigo !== 'string' || !codigo.trim()) throw new ErroDeDados(400, 'python_invalido', 'Escreva um código para rodar.')
  if (codigo.length > CODIGO) throw new ErroDeDados(413, 'python_invalido', 'Este código é grande demais.')
}

export async function consultarPython(buscar, consulta, log = console.error) {
  try { return await buscar(consulta) } catch (erro) {
    if (!(erro instanceof ErroDeDados)) log(erro)
    return { erro: erro instanceof ErroDeDados ? erro.message : 'A consulta falhou.' }
  }
}

export const pythonDemorou = segundos => new ErroDeDados(504, 'demorou',
  `O código passou ${segundos === undefined ? 'do prazo' : 'de ' + segundos + ' segundos'} e foi interrompido.`)
export const pythonFalhou = () => new ErroDeDados(502, 'python_falhou', 'O Python parou antes de terminar. Pode ter faltado memória.')

export function fimValido(fim, gravar) {
  return Array.isArray(fim?.colunas) && fim.colunas.every(coluna => typeof coluna?.nome === 'string' && typeof coluna.tipo === 'string')
    && Array.isArray(fim.linhas) && fim.linhas.every(linha => Array.isArray(linha) && linha.length === fim.colunas.length)
    && typeof fim.saida === 'string' && typeof fim.cortado === 'boolean'
    && (!Object.hasOwn(fim, 'parquet') || gravar && typeof fim.parquet === 'string')
    && (!Object.hasOwn(fim, 'erro') || typeof fim.erro === 'string')
}

/**
 * Roda código Python num processo à parte, que só alcança os dados pedindo por aqui.
 * O processo tem o mesmo acesso ao computador que este serviço: ligue apenas num ambiente isolado ou no seu próprio PC.
 */
export function abrirPython({ comando, prazoMs = 60_000, log = console.error }) {
  let rodando = 0
  /** `buscar` recebe um SQL e devolve as colunas dele. */
  return async function executar(codigo, buscar, tabelas = [], gravar = false) {
    validarCodigo(codigo)
    if (rodando >= RODANDO) throw new ErroDeDados(429, 'ocupado', 'Já há códigos Python rodando. Espere um terminar.')
    const pasta = mkdtempSync(join(tmpdir(), 'ai-lab-python-'))
    rodando++
    let processo, saiu, relogio
    try {
      // As variáveis do serviço não passam: podem ter caminhos e chaves.
      processo = spawn(comando, ['-I', '-X', 'utf8', fileURLToPath(new URL('executar.py', import.meta.url))], {
        cwd: pasta, windowsHide: true, env: env.SYSTEMROOT ? { SYSTEMROOT: env.SYSTEMROOT } : {}
      })
      saiu = new Promise(pronto => processo.once('close', pronto).once('error', erro => { log(erro.message); pronto() }))
      let demorou = false
      relogio = setTimeout(() => { demorou = true; processo.kill('SIGKILL') }, prazoMs)
      let queixa = ''
      processo.stderr.setEncoding('utf8').on('data', parte => { queixa = (queixa + parte).slice(-2000) })
      processo.stdin.on('error', () => {})
      const enviar = mensagem => processo.stdin.write(JSON.stringify(mensagem) + '\n')
      enviar({ codigo, tabelas, ...(gravar && { gravar }) })
      for await (const linha of createInterface({ input: processo.stdout })) {
        if (Buffer.byteLength(linha) > (gravar ? FIM_GRAVACAO : FIM)) break
        const mensagem = JSON.parse(linha)
        if (fimValido(mensagem.fim, gravar)) return mensagem.fim
        if (typeof mensagem.consulta !== 'string') break
        enviar(await consultarPython(buscar, mensagem.consulta, log))
      }
      if (demorou) throw pythonDemorou(prazoMs / 1000)
      if (queixa) log(queixa)
      throw pythonFalhou()
    } catch (erro) {
      if (erro instanceof ErroDeDados) throw erro
      log(erro.message)
      throw pythonFalhou()
    } finally {
      clearTimeout(relogio)
      processo?.kill('SIGKILL')
      await saiu
      rodando--
      rmSync(pasta, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}

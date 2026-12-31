import { randomUUID } from 'node:crypto'
import { createReadStream, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { ErroDeDados } from './erro.mjs'
import { FORMATOS } from './planilha.mjs'

const invalido = mensagem => new ErroDeDados(400, 'invalido', mensagem)

/** Roda o código de novo e envia todas as linhas, sem o limite do que aparece na tela. */
export function abrirBaixar({ dados, executarPython, estado, log }) {
  const caminho = arquivo => join(estado, 'lab', arquivo)
  let ocupado = false
  return async function baixar({ codigo, tipo, formato }, res) {
    if (!Object.hasOwn(FORMATOS, formato)) throw invalido('Escolha CSV ou Excel.')
    if (tipo !== 'sql' && tipo !== 'python') throw invalido('O tipo do código é inválido.')
    if (ocupado) throw new ErroDeDados(429, 'ocupado', 'Já há um arquivo sendo preparado. Espere ele terminar.')
    ocupado = true
    const nome = 'baixar.' + randomUUID()
    const arquivo = `${nome}.${formato}`, entrada = tipo === 'python' ? `${nome}.parquet` : undefined
    try {
      if (entrada) {
        const { resultado } = await executarPython(codigo, true)
        if (resultado.erro) throw invalido(resultado.erro)
        if (typeof resultado.parquet !== 'string') throw invalido('Atualize a ponte na máquina da fonte.')
        writeFileSync(caminho(entrada), Buffer.from(resultado.parquet, 'base64'), { flag: 'wx' })
      }
      await dados.motor.baixar(arquivo, formato, codigo, entrada)
      if (res.destroyed) return
      res.writeHead(200, { 'Content-Type': FORMATOS[formato], 'Content-Length': statSync(caminho(arquivo)).size, 'Cache-Control': 'no-store' })
      // Quem fecha o app no meio só desiste do arquivo.
      await pipeline(createReadStream(caminho(arquivo)), res).catch(erro => { if (erro.code !== 'ERR_STREAM_PREMATURE_CLOSE') log(erro) })
    } finally {
      for (const sobra of [arquivo, entrada].filter(Boolean)) rmSync(caminho(sobra), { force: true, maxRetries: 3 })
      ocupado = false
    }
  }
}

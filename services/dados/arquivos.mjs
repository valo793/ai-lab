import { DuckDBInstance } from '@duckdb/node-api'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ErroDeDados } from './erro.mjs'
import { legivel, texto } from './motor.mjs'

const LIMITE = 10 * 1024 * 1024
const LINHAS = 200
const CARACTERES = 200_000
const utf8 = new TextDecoder('utf-8', { fatal: true })
const ocidental = new TextDecoder('windows-1252')
const CONTROLES = /[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/u

async function parquet(bytes) {
  const pasta = mkdtempSync(join(tmpdir(), 'dados-parquet-'))
  const caminho = join(pasta, 'arquivo')
  let banco, conexao, relogio
  try {
    writeFileSync(caminho, bytes)
    banco = await DuckDBInstance.create(':memory:', { autoinstall_known_extensions: 'false', autoload_known_extensions: 'false' })
    conexao = await banco.connect()
    relogio = setTimeout(() => conexao.interrupt(), 15_000)
    await conexao.run(`SET allowed_paths = [${texto(caminho)}]`)
    await conexao.run('SET enable_external_access = false')
    await conexao.run('SET lock_configuration = true')
    const leitor = await conexao.runAndReadAll(`SELECT * FROM read_parquet(${texto(caminho)}) LIMIT ${LINHAS + 1}`)
    const tipos = leitor.columnTypes().map(String)
    return {
      formato: 'parquet', colunas: leitor.columnNames().map((nome, i) => ({ nome, tipo: tipos[i] })),
      linhas: leitor.getRowsJson().slice(0, LINHAS).map(linha => linha.map((valor, i) => legivel(valor, tipos[i]))),
      cortado: leitor.currentRowCount > LINHAS
    }
  } catch {
    throw new ErroDeDados(422, 'parquet_invalido', 'Não foi possível abrir o Parquet.')
  } finally {
    clearTimeout(relogio)
    conexao?.closeSync()
    banco?.closeSync()
    rmSync(pasta, { recursive: true, force: true })
  }
}

async function formatar({ base64, ...arquivo }) {
  if (arquivo.grande) return arquivo
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length > LIMITE) return { ...arquivo, grande: true }
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return { ...arquivo, formato: 'pdf', base64 }
  if (bytes.subarray(0, 4).toString('latin1') === 'PAR1') return { ...arquivo, ...await parquet(bytes) }
  let conteudo
  try { conteudo = utf8.decode(bytes) } catch { conteudo = ocidental.decode(bytes) }
  try {
    const valor = JSON.parse(conteudo, (_, valor, origem) => typeof valor === 'number' ? JSON.rawJSON(origem.source) : valor)
    return { ...arquivo, formato: 'json', texto: JSON.stringify(valor, null, 2) }
  } catch (erro) {
    if (erro instanceof RangeError) {
      JSON.parse(conteudo)
      return { ...arquivo, formato: 'json', texto: conteudo }
    }
  }
  if (CONTROLES.test(conteudo)) return { ...arquivo, formato: 'binario' }
  let fim = 0, caracteres = 0
  for (const caractere of conteudo) {
    if (caracteres++ === CARACTERES) break
    fim += caractere.length
  }
  return { ...arquivo, formato: 'texto', texto: conteudo.slice(0, fim), cortado: fim < conteudo.length }
}

export async function arquivoDaEtapa(dados, ponte, fonte, id, acao, caminho) {
  const etapa = dados.motor.definicao.fontes.find(item => item.id === fonte)?.pipeline?.etapas.find(etapa => etapa.id === id)
  if (!etapa) throw new ErroDeDados(404, 'etapa_ausente', 'Etapa não encontrada.')
  const resultado = await ponte.arquivo(fonte, acao, etapa.id, caminho)
  if (resultado.erro === 'caminho_invalido') throw new ErroDeDados(400, 'caminho_invalido', 'O caminho precisa ficar dentro da etapa.')
  if (resultado.erro === 'arquivo_ausente') throw new ErroDeDados(404, 'arquivo_ausente', 'Arquivo ou pasta não encontrado na etapa.')
  const listar = acao === 'listar'
  if (resultado.erro !== undefined || (listar ? !Array.isArray(resultado.itens) : !resultado.grande && typeof resultado.base64 !== 'string')) {
    throw new ErroDeDados(502, 'arquivo_falhou', 'A ponte não conseguiu atender ao pedido de arquivo.')
  }
  const arquivos = listar ? resultado.itens.filter(item => item.tipo === 'arquivo') : [resultado]
  if (etapa.nomes && arquivos.length) {
    const titulos = await dados.motor.titulos(etapa.nomes, arquivos.flatMap(item => [item.caminho ?? caminho, item.nome]))
    for (const item of arquivos) {
      const titulo = titulos.get(item.caminho ?? caminho) ?? titulos.get(item.nome)
      if (titulo !== undefined) item.titulo = titulo
    }
  }
  return listar ? resultado : formatar(resultado)
}

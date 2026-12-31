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

/** Abre o conteúdo como tabela, num banco à parte que só enxerga este arquivo. */
async function tabela(bytes, leitor) {
  const pasta = mkdtempSync(join(tmpdir(), 'dados-arquivo-'))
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
    const lido = await conexao.runAndReadAll(`SELECT * FROM ${leitor.replace('$', () => texto(caminho))} LIMIT ${LINHAS + 1}`)
    const tipos = lido.columnTypes().map(String)
    return {
      colunas: lido.columnNames().map((nome, i) => ({ nome, tipo: tipos[i] })),
      linhas: lido.getRowsJson().slice(0, LINHAS).map(linha => linha.map((valor, i) => legivel(valor, tipos[i]))),
      cortado: lido.currentRowCount > LINHAS
    }
  } finally {
    clearTimeout(relogio)
    conexao?.closeSync()
    banco?.closeSync()
    rmSync(pasta, { recursive: true, force: true })
  }
}

function cortar(conteudo) {
  let fim = 0, caracteres = 0
  for (const caractere of conteudo) {
    if (caracteres++ === CARACTERES) break
    fim += caractere.length
  }
  return { texto: conteudo.slice(0, fim), cortado: fim < conteudo.length }
}

async function formatar({ base64, ...arquivo }) {
  if (arquivo.grande) return arquivo
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length > LIMITE) return { ...arquivo, grande: true }
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return { ...arquivo, formato: 'pdf', base64 }
  if (bytes.subarray(0, 4).toString('latin1') === 'PAR1') {
    try { return { ...arquivo, formato: 'parquet', ...await tabela(bytes, 'read_parquet($)') } } catch {
      throw new ErroDeDados(422, 'parquet_invalido', 'Não foi possível abrir o Parquet.')
    }
  }
  let conteudo
  try { conteudo = utf8.decode(bytes) } catch { conteudo = ocidental.decode(bytes) }
  try {
    const valor = JSON.parse(conteudo, (_, valor, origem) => typeof valor === 'number' ? JSON.rawJSON(origem.source) : valor)
    return { ...arquivo, formato: 'json', ...cortar(JSON.stringify(valor, null, 2)) }
  } catch (erro) {
    if (erro instanceof RangeError) {
      JSON.parse(conteudo)
      return { ...arquivo, formato: 'json', ...cortar(conteudo) }
    }
  }
  if (CONTROLES.test(conteudo)) return { ...arquivo, formato: 'binario' }
  // Sem adivinhar tipos: a planilha aparece como chegou. Se não der para separar as colunas, vale o texto.
  if (/\.csv$/i.test(arquivo.titulo ?? arquivo.nome)) {
    try { return { ...arquivo, formato: 'csv', ...await tabela(conteudo, 'read_csv($, all_varchar = true, header = true)') } } catch { /* segue como texto */ }
  }
  return { ...arquivo, formato: 'texto', ...cortar(conteudo) }
}

export async function arquivoDaEtapa(dados, ponte, fonte, id, acao, caminho) {
  const etapa = dados.motor.definicao.fontes.find(item => item.id === fonte)?.pipeline?.etapas.find(etapa => etapa.id === id)
  if (!etapa?.tem_arquivos) throw new ErroDeDados(404, 'etapa_ausente', 'Etapa não encontrada.')
  const resultado = await ponte.arquivo(fonte, acao, etapa.id, caminho)
  if (resultado.erro === 'caminho_invalido') throw new ErroDeDados(400, 'caminho_invalido', 'O caminho precisa ficar dentro da etapa.')
  if (resultado.erro === 'arquivo_ausente') throw new ErroDeDados(404, 'arquivo_ausente', 'Arquivo ou pasta não encontrado na etapa.')
  const listar = acao === 'listar'
  if (resultado.erro !== undefined || (listar ? !Array.isArray(resultado.itens) : !resultado.grande && typeof resultado.base64 !== 'string')) {
    throw new ErroDeDados(502, 'arquivo_falhou', 'Não foi possível ler os arquivos na origem.')
  }
  const arquivos = listar ? resultado.itens : [resultado]
  if (etapa.nomes && arquivos.length) {
    const titulos = await dados.motor.titulos(etapa.nomes, arquivos.map(item => item.caminho ?? caminho))
    for (const item of arquivos) {
      const titulo = titulos.get(item.caminho ?? caminho)
      if (titulo !== undefined) item.titulo = titulo
    }
  }
  return listar ? resultado : formatar(resultado)
}

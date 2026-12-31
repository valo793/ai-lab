import { DuckDBInstance } from '@duckdb/node-api'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ErroDeDados } from './erro.mjs'
import { NOME, RESERVADOS, abrirMotor, id, texto } from './motor.mjs'

const TIPO = /^(?:VARCHAR|BIGINT|INTEGER|DOUBLE|BOOLEAN|DATE|TIMESTAMP|DECIMAL\([1-9]\d?,\d\d?\))$/
/** Como o DuckDB lê os arquivos que uma automação guarda. */
const LEITORES = { parquet: 'read_parquet($)', json: 'read_json($, sample_size = -1, maximum_object_size = 67108864)' }
const recusar = (mensagem, status = 422) => { throw new ErroDeDados(status, 'pacote_invalido', mensagem) }
const lista = valor => Array.isArray(valor) ? valor : []
const objeto = valor => valor && typeof valor === 'object' && !Array.isArray(valor) ? valor : {}
const ENDERECO = /^(?:[a-z_]\w*\.){1,2}[a-z_]\w*$/i
const escrito = valor => typeof valor === 'string' && valor.trim().length > 0

function conferirPipeline(pipeline) {
  if (pipeline === undefined) return
  const { nome, descricao, etapas, execucoes } = objeto(pipeline)
  if (!escrito(nome) || typeof descricao !== 'string' || !Array.isArray(etapas)) recusar('A pipeline precisa de nome, descrição e etapas.')
  const { novidades, pode_rodar } = objeto(execucoes)
  if (novidades !== undefined && !escrito(novidades)) recusar('A consulta de novidades da pipeline é inválida.')
  const ids = new Set()
  return { nome, descricao, ...(execucoes && { execucoes: { novidades, pode_rodar: pode_rodar === true } }), etapas: etapas.map(etapa => {
    const { id, nome, descricao, tabelas, nomes, codigo = [], tem_arquivos = true } = objeto(etapa)
    if (typeof id !== 'string' || !NOME.test(id) || ids.has(id.toLowerCase())) recusar('Há uma etapa com id inválido ou repetido.')
    if (!escrito(nome) || typeof descricao !== 'string' || (nomes !== undefined && !escrito(nomes))) recusar('Há uma etapa com texto inválido.')
    if (!Array.isArray(tabelas) || tabelas.some(tabela => typeof tabela !== 'string' || !ENDERECO.test(tabela))) recusar('Há uma etapa com endereço de tabela inválido.')
    if (!Array.isArray(codigo) || !codigo.every(escrito)) recusar('Há uma etapa com código inválido.')
    ids.add(id.toLowerCase())
    return { id, nome, descricao, tabelas, nomes, codigo, tem_arquivos: tem_arquivos === true }
  }) }
}

function conferir({ fonte, linhas }) {
  const { camadas, conceitos = [] } = objeto(fonte)
  if (typeof fonte?.id !== 'string' || !NOME.test(fonte.id) || typeof fonte.nome !== 'string' || !lista(camadas).length || !Array.isArray(conceitos)) recusar('O pacote precisa de uma fonte com id, nome e camadas.')
  if (fonte.id.toLowerCase() === 'lab' || camadas.some(camada => /^lab$/i.test(camada?.id ?? ''))) {
    recusar('O nome lab está reservado para pipelines próprias.')
  }
  if (/^ontologia$/i.test(fonte.id) || camadas.some(camada => /^ontologia$/i.test(camada?.id ?? ''))) {
    recusar('O nome ontologia está reservado para ontologias próprias.')
  }
  for (const camada of camadas) {
    if (typeof camada?.id !== 'string' || !NOME.test(camada.id) || RESERVADOS.includes(camada.id.toLowerCase())) recusar('Há uma camada com nome inválido.')
    for (const [nome, tabela] of Object.entries(objeto(camada.tabelas))) {
      const tipos = Object.entries(objeto(tabela.tipos))
      if (!NOME.test(nome) || !tipos.length || tipos.some(([campo, tipo]) => !NOME.test(campo) || !TIPO.test(tipo))) recusar(`A tabela ${camada.id}.${nome} tem nome, campo ou tipo inválido.`)
      const conteudo = objeto(linhas)[`${camada.id}.${nome}`]
      if (Array.isArray(conteudo)) continue
      const { formato, arquivos } = objeto(conteudo)
      if (!Object.hasOwn(LEITORES, formato ?? '') || !Array.isArray(arquivos) || arquivos.some(arquivo => typeof arquivo !== 'string')) recusar(`Faltam as linhas de ${camada.id}.${nome}.`)
      if (typeof tabela.consulta !== 'string') recusar(`Falta a consulta que lê os arquivos de ${camada.id}.${nome}.`)
    }
  }
}

/** Grava uma camada num banco DuckDB novo, a partir das linhas prontas ou dos arquivos que a automação guarda. */
async function gravarCamada(pasta, camada, linhas) {
  const provisoria = join(pasta, 'provisoria')
  mkdirSync(provisoria)
  const banco = await DuckDBInstance.create(join(pasta, camada.id + '.duckdb'), { autoinstall_known_extensions: 'false', autoload_known_extensions: 'false' })
  const conexao = await banco.connect()
  try {
    // O SQL do pacote só enxerga os arquivos que vieram com ele.
    await conexao.run(`SET allowed_directories = [${texto(provisoria)}]`)
    await conexao.run('SET enable_external_access = false')
    await conexao.run('SET lock_configuration = true')
    for (const [nome, { tipos, consulta }] of Object.entries(camada.tabelas)) {
      const campos = Object.entries(tipos)
      await conexao.run(`CREATE TABLE ${id(nome)} (${campos.map(([campo, tipo]) => id(campo) + ' ' + tipo).join(', ')})`)
      const conteudo = linhas[`${camada.id}.${nome}`]
      if (Array.isArray(conteudo)) {
        if (!conteudo.length) continue
        const provisorio = join(provisoria, 'linhas.json')
        writeFileSync(provisorio, JSON.stringify(conteudo))
        await conexao.run(`INSERT INTO ${id(nome)} BY NAME SELECT * FROM read_json(${texto(provisorio)}, format = 'array', maximum_object_size = 67108864,
          columns = {${campos.map(([campo, tipo]) => `${texto(campo)}: ${texto(tipo)}`).join(', ')}})`)
      } else if (conteudo.arquivos.length) {
        const caminhos = conteudo.arquivos.map((arquivo, i) => {
          const caminho = join(provisoria, `${nome}-${i}`)
          writeFileSync(caminho, Buffer.from(arquivo, 'base64'))
          return texto(caminho)
        })
        await conexao.run(`CREATE OR REPLACE TEMP VIEW arquivos AS SELECT * FROM ${LEITORES[conteudo.formato].replace('$', () => `[${caminhos}], union_by_name = true`)}`)
        await conexao.run(`INSERT INTO ${id(nome)} BY NAME SELECT ${campos.map(([campo]) => id(campo))} FROM (${consulta})`)
      }
    }
  } catch (erro) {
    recusar(`Não foi possível guardar ${camada.id}: ${erro.message.slice(0, 500)}`)
  } finally {
    conexao.closeSync()
    banco.closeSync()
    rmSync(provisoria, { recursive: true, force: true })
  }
}

/**
 * Recebe leituras de fontes que o serviço não alcança. Cada pacote traz uma fonte inteira.
 * A versão nova é montada numa pasta à parte e só entra em uso se tudo abrir; até lá, a anterior continua respondendo.
 */
export async function abrirEntrada({ pasta: caminho, estado, log = console.error, ...opcoes }) {
  const raiz = resolve(caminho)
  const versoes = join(raiz, 'versoes')
  const registro = join(raiz, 'atual.json')
  mkdirSync(versoes, { recursive: true })
  let atual = existsSync(registro) ? JSON.parse(readFileSync(registro, 'utf8')) : { fontes: {} }
  const pastaDa = versao => join(versoes, versao)
  const abrir = versao => abrirMotor({ ...opcoes, pasta: versao ? pastaDa(versao) : undefined, estado, log })
  const registrar = novo => {
    writeFileSync(registro + '.novo', JSON.stringify(novo, null, 2))
    renameSync(registro + '.novo', registro)
    atual = novo
  }
  const retirando = new Map()
  const limpar = versao => {
    try { rmSync(pastaDa(versao), { recursive: true, force: true }) } catch (erro) { log(erro.message) }
  }
  for (const versao of readdirSync(versoes)) {
    if (versao !== atual.versao) limpar(versao)
  }
  let motor = await abrir(atual.versao)

  async function receber(pacote) {
    conferir(pacote)
    const { fonte, linhas } = pacote
    const pipeline = conferirPipeline(fonte.pipeline)
    const conferido_em = new Date().toISOString()
    const resumo = createHash('sha256').update(JSON.stringify([fonte, linhas])).digest('hex')
    const total = Object.fromEntries(Object.entries(linhas).map(([chave, itens]) => [chave, itens.length]))
    if (atual.fontes[fonte.id]?.resumo === resumo) {
      registrar({ ...atual, fontes: { ...atual.fontes, [fonte.id]: { resumo, conferido_em } } })
      return { mudou: false, linhas: total }
    }
    const versaoAnterior = atual.versao
    const antes = motor.definicao
    const outras = antes.fontes.filter(({ id: outra }) => outra !== fonte.id)
    const outros = antes.conceitos.filter(({ fonte: dona }) => dona !== fonte.id)
    const camadas = fonte.camadas.map(camada => ({
      ...camada, tipo: 'duckdb', arquivo: camada.id + '.duckdb',
      tabelas: Object.fromEntries(Object.entries(camada.tabelas).map(([nome, tabela]) => [nome, { ...tabela, consulta: undefined }]))
    }))
    const conceitos = lista(fonte.conceitos).map(conceito => ({ ...conceito, fonte: fonte.id }))
    const repetido = [...outras.flatMap(outra => outra.camadas)].find(({ id: outra }) => camadas.some(camada => camada.id === outra))
      ?? outros.find(({ id: outro }) => conceitos.some(conceito => conceito.id === outro))
    if (repetido) recusar(`O nome ${repetido.id} já é de outra fonte.`, 409)

    const versao = randomUUID()
    const pasta = pastaDa(versao)
    let novo
    try {
      mkdirSync(pasta)
      for (const camada of fonte.camadas) await gravarCamada(pasta, camada, linhas)
      for (const { arquivo } of outras.flatMap(outra => outra.camadas)) copyFileSync(join(pastaDa(atual.versao), arquivo), join(pasta, arquivo))
      const { id: chave, nome, esquemas } = fonte
      writeFileSync(join(pasta, 'catalogo.json'), JSON.stringify({ fontes: [...outras, { id: chave, nome, esquemas, camadas, pipeline, ...(fonte.python === true && { python: true }) }], conceitos: [...outros, ...conceitos] }))
      novo = await abrir(versao)
      if (novo.falhas.length) recusar(novo.falhas.join('\n').slice(0, 2000))
      registrar({ versao, fontes: { ...atual.fontes, [chave]: { resumo, conferido_em } } })
    } catch (erro) {
      await novo?.fechar()
      rmSync(pasta, { recursive: true, force: true })
      throw erro
    }
    const velho = motor
    motor = novo
    const fechado = velho.fechar().catch(erro => log(erro.message)).finally(() => {
      retirando.delete(versaoAnterior)
      if (versaoAnterior) limpar(versaoAnterior)
    })
    retirando.set(versaoAnterior, fechado)
    return { mudou: true, linhas: total }
  }

  return {
    get motor() { return motor },
    esperarLeituras: () => Promise.all([...retirando.values(), motor.esperarLeituras()]),
    /** Quando cada fonte foi conferida pela última vez, mudando ou não. */
    conferida: fonte => atual.fontes[fonte]?.conferido_em,
    receber
  }
}

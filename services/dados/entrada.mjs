import { DuckDBInstance } from '@duckdb/node-api'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ErroDeDados } from './erro.mjs'
import { NOME, abrirMotor, id, texto } from './motor.mjs'

const TIPO = /^(?:VARCHAR|BIGINT|INTEGER|DOUBLE|BOOLEAN|DATE|TIMESTAMP|DECIMAL\([1-9]\d?,\d\d?\))$/
const recusar = (mensagem, status = 422) => { throw new ErroDeDados(status, 'pacote_invalido', mensagem) }
const lista = valor => Array.isArray(valor) ? valor : []
const objeto = valor => valor && typeof valor === 'object' && !Array.isArray(valor) ? valor : {}

function conferir({ fonte, linhas }) {
  const { camadas, conceitos = [] } = objeto(fonte)
  if (!NOME.test(fonte?.id ?? '') || typeof fonte.nome !== 'string' || !lista(camadas).length || !Array.isArray(conceitos)) recusar('O pacote precisa de uma fonte com id, nome e camadas.')
  for (const camada of camadas) {
    if (!NOME.test(camada?.id ?? '') || ['meu', 'main', 'memory', 'system', 'temp'].includes(camada.id.toLowerCase())) recusar('Há uma camada com nome inválido.')
    for (const [nome, tabela] of Object.entries(objeto(camada.tabelas))) {
      const tipos = Object.entries(objeto(tabela.tipos))
      if (!NOME.test(nome) || !tipos.length || tipos.some(([campo, tipo]) => !NOME.test(campo) || !TIPO.test(tipo))) recusar(`A tabela ${camada.id}.${nome} tem nome, campo ou tipo inválido.`)
      if (!Array.isArray(objeto(linhas)[`${camada.id}.${nome}`])) recusar(`Faltam as linhas de ${camada.id}.${nome}.`)
    }
  }
}

/** Grava as linhas de uma camada num banco DuckDB novo. */
async function gravarCamada(pasta, camada, linhas) {
  const banco = await DuckDBInstance.create(join(pasta, camada.id + '.duckdb'))
  const conexao = await banco.connect()
  const provisorio = join(pasta, 'linhas.json')
  try {
    for (const [nome, { tipos }] of Object.entries(camada.tabelas)) {
      const campos = Object.entries(tipos)
      await conexao.run(`CREATE TABLE ${id(nome)} (${campos.map(([campo, tipo]) => id(campo) + ' ' + tipo).join(', ')})`)
      const conteudo = linhas[`${camada.id}.${nome}`]
      if (!conteudo.length) continue
      writeFileSync(provisorio, JSON.stringify(conteudo))
      await conexao.run(`INSERT INTO ${id(nome)} BY NAME SELECT * FROM read_json(${texto(provisorio)}, format = 'array', maximum_object_size = 67108864,
        columns = {${campos.map(([campo, tipo]) => `${texto(campo)}: ${texto(tipo)}`).join(', ')}})`)
    }
  } catch (erro) {
    recusar(`Não foi possível guardar ${camada.id}: ${erro.message.slice(0, 500)}`)
  } finally {
    rmSync(provisorio, { force: true })
    conexao.closeSync()
    banco.closeSync()
  }
}

/**
 * Recebe cópias de fontes que o serviço não alcança. Cada pacote traz uma fonte inteira.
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
  const limpar = () => {
    for (const versao of readdirSync(versoes)) {
      if (versao === atual.versao) continue
      try { rmSync(pastaDa(versao), { recursive: true, force: true }) } catch (erro) { log(erro.message) }
    }
  }
  limpar()
  let motor = await abrir(atual.versao)

  async function receber(pacote) {
    conferir(pacote)
    const { fonte, linhas } = pacote
    const conferido_em = new Date().toISOString()
    const resumo = createHash('sha256').update(JSON.stringify([fonte, linhas])).digest('hex')
    const total = Object.fromEntries(Object.entries(linhas).map(([chave, itens]) => [chave, itens.length]))
    if (atual.fontes[fonte.id]?.resumo === resumo) {
      registrar({ ...atual, fontes: { ...atual.fontes, [fonte.id]: { resumo, conferido_em } } })
      return { mudou: false, linhas: total }
    }
    const antes = motor.definicao
    const outras = antes.fontes.filter(({ id: outra }) => outra !== fonte.id)
    const outros = antes.conceitos.filter(({ fonte: dona }) => dona !== fonte.id)
    const camadas = fonte.camadas.map(camada => ({ ...camada, tipo: 'duckdb', arquivo: camada.id + '.duckdb' }))
    const conceitos = lista(fonte.conceitos).map(conceito => ({ ...conceito, fonte: fonte.id }))
    const repetido = [...outras.flatMap(outra => outra.camadas)].find(({ id: outra }) => camadas.some(camada => camada.id === outra))
      ?? outros.find(({ id: outro }) => conceitos.some(conceito => conceito.id === outro))
    if (repetido) recusar(`O nome ${repetido.id} já é de outra fonte.`, 409)

    const versao = randomUUID()
    const pasta = pastaDa(versao)
    let novo
    try {
      mkdirSync(pasta)
      for (const camada of camadas) await gravarCamada(pasta, camada, linhas)
      for (const { arquivo } of outras.flatMap(outra => outra.camadas)) copyFileSync(join(pastaDa(atual.versao), arquivo), join(pasta, arquivo))
      const { id: chave, nome } = fonte
      writeFileSync(join(pasta, 'catalogo.json'), JSON.stringify({ fontes: [...outras, { id: chave, nome, camadas }], conceitos: [...outros, ...conceitos] }))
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
    void velho.fechar().then(limpar)
    return { mudou: true, linhas: total }
  }

  return {
    get motor() { return motor },
    /** Quando cada fonte foi conferida pela última vez, mudando ou não. */
    conferida: fonte => atual.fontes[fonte]?.conferido_em,
    receber
  }
}

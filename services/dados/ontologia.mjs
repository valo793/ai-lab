import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ErroDeDados } from './erro.mjs'
import { NOME } from './lab.mjs'

const invalido = mensagem => new ErroDeDados(400, 'invalido', mensagem)
const arquivo = estado => join(estado, 'workspace.sqlite')
const endereco = /^(?:[a-z_]\w*\.){2}[a-z_]\w*$/i
const operadores = ['igual', 'diferente', 'maior', 'menor', 'contem', 'vazio', 'preenchido']
const decodificar = linha => ({ ...linha, conceitos: JSON.parse(linha.conceitos) })
const listar = banco => banco.prepare('SELECT * FROM ontologias ORDER BY nome COLLATE NOCASE, id').all().map(decodificar)

export function ontologiasGuardadas(estado) {
  if (!existsSync(arquivo(estado))) return []
  const banco = new DatabaseSync(arquivo(estado), { readOnly: true })
  try {
    return banco.prepare("SELECT 1 FROM sqlite_master WHERE name = 'ontologias'").get() ? listar(banco) : []
  } finally {
    banco.close()
  }
}

function texto(valor, limite, oQue) {
  if (typeof valor !== 'string' || valor.length > limite) throw invalido(`${oQue} é inválido ou grande demais.`)
  return valor
}
function nome(valor) {
  const limpo = typeof valor === 'string' ? valor.trim() : ''
  if (!limpo || limpo.length > 120) throw invalido('O nome precisa ter de 1 a 120 letras.')
  return limpo
}
function identificador(valor, oQue) {
  if (typeof valor !== 'string' || !NOME.test(valor))
    throw invalido(`${oQue} precisa usar letras, números ou sublinhados e não pode começar com número.`)
  return valor
}
function coluna(valor) {
  if (typeof valor !== 'string' || !valor.trim()) throw invalido('Escolha uma coluna da base.')
  return valor
}
function lista(valor, min, max, mensagem) {
  if (!Array.isArray(valor) || valor.length < min || valor.length > max) throw invalido(mensagem)
  return valor
}
function semRepetir(valores, mensagem) {
  if (new Set(valores.map(valor => valor.toLowerCase())).size !== valores.length) throw invalido(mensagem)
}

function conceitosDa(valor) {
  const conceitos = lista(valor, 0, 60, 'Uma ontologia tem até 60 conceitos.').map(conceito => {
    const id = identificador(conceito?.id, 'O id do conceito')
    if (id.length > 63) throw invalido('O id do conceito precisa ter até 63 letras.')
    const { base, chave, x, y } = conceito
    if (typeof base !== 'string' || !endereco.test(base) || /^ontologia\./i.test(base))
      throw invalido('Use uma base no formato catálogo.esquema.tabela, fora do catálogo ontologia.')
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw invalido('A posição do conceito é inválida.')
    const campos = lista(conceito.campos, 1, 200, 'Um conceito precisa ter de 1 a 200 campos.').map(campo => ({
      coluna: coluna(campo?.coluna), nome: identificador(campo.nome, 'O nome do campo'),
      descricao: texto(campo.descricao, 500, 'A descrição do campo')
    }))
    semRepetir(campos.map(campo => campo.coluna), 'Há colunas repetidas nos campos.')
    semRepetir(campos.map(campo => campo.nome), 'Há nomes repetidos nos campos.')
    const temColuna = nome => campos.some(campo => campo.coluna === nome)
    if (chave !== null && !temColuna(chave)) throw invalido('A chave precisa ser uma coluna dos campos.')
    const filtros = lista(conceito.filtros, 0, 20, 'Um conceito tem até 20 filtros.').map(filtro => {
      const { operador, valor } = filtro ?? {}
      if (!operadores.includes(operador)) throw invalido('O operador do filtro é desconhecido.')
      const semValor = operador === 'vazio' || operador === 'preenchido'
      const limpo = texto(semValor && valor === undefined ? '' : valor, 500, 'O valor do filtro')
      if (!semValor && !limpo.length) throw invalido('Preencha o valor do filtro.')
      return { coluna: coluna(filtro.coluna), operador, valor: semValor ? '' : limpo }
    })
    const ligacoes = lista(conceito.ligacoes, 0, 30, 'Um conceito tem até 30 ligações.').map(ligacao => {
      const { id, nome, coluna, alvo } = ligacao ?? {}
      if (typeof id !== 'string' || !id.trim()) throw invalido('A ligação precisa ter um id.')
      if (!temColuna(coluna)) throw invalido('A coluna da ligação precisa estar nos campos.')
      return { id, nome: texto(nome, 120, 'O nome da ligação'), coluna, alvo: identificador(alvo, 'O alvo da ligação') }
    })
    semRepetir(ligacoes.map(ligacao => ligacao.id), 'Há ids de ligação repetidos no conceito.')
    return { id, nome: nome(conceito.nome), descricao: texto(conceito.descricao, 500, 'A descrição do conceito'),
      base, chave, campos, filtros, ligacoes, x, y }
  })
  semRepetir(conceitos.map(conceito => conceito.id), 'Há ids de conceito repetidos na ontologia.')
  const porId = new Map(conceitos.map(conceito => [conceito.id.toLowerCase(), conceito]))
  for (const ligacao of conceitos.flatMap(conceito => conceito.ligacoes)) {
    const alvo = porId.get(ligacao.alvo.toLowerCase())
    if (!alvo?.chave) throw invalido('O alvo da ligação precisa ser um conceito com chave desta ontologia.')
    ligacao.alvo = alvo.id
  }
  return conceitos
}

export function abrirOntologias({ dados, workspace: { banco }, naVez, agora = () => new Date() }) {
  banco.exec(`CREATE TABLE IF NOT EXISTS ontologias (
    id TEXT PRIMARY KEY, nome TEXT NOT NULL, descricao TEXT NOT NULL, conceitos TEXT NOT NULL,
    revisao INTEGER NOT NULL, alterado_em TEXT NOT NULL
  ) STRICT;`)
  const achar = banco.prepare('SELECT * FROM ontologias WHERE id = ?')
  const inserir = banco.prepare('INSERT INTO ontologias VALUES (?, ?, ?, ?, ?, ?)')
  const atualizar = banco.prepare('UPDATE ontologias SET nome = ?, descricao = ?, conceitos = ?, revisao = ?, alterado_em = ? WHERE id = ?')
  const excluir = banco.prepare('DELETE FROM ontologias WHERE id = ?')
  const atual = id => {
    const linha = achar.get(id)
    if (!linha) throw new ErroDeDados(404, 'nao_encontrado', 'Esta ontologia não existe mais.')
    return decodificar(linha)
  }
  return {
    listar: () => dados.motor.mostrarOntologias(),
    criar: corpo => naVez(async () => {
      const nomeNovo = nome(corpo.nome)
      const simples = nomeNovo.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
        .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
      const raiz = (/^[a-z]/.test(simples) ? simples : `ontologia_${simples}`).slice(0, 60).replace(/_+$/, '')
      let id = raiz
      for (let n = 2; achar.get(id); n++) {
        const sufixo = `_${n}`
        id = raiz.slice(0, 60 - sufixo.length) + sufixo
      }
      const nova = { id, nome: nomeNovo, descricao: '', conceitos: [], revisao: 1, alterado_em: agora().toISOString() }
      await dados.motor.mudarOntologias([...listar(banco), nova],
        () => inserir.run(id, nova.nome, nova.descricao, '[]', nova.revisao, nova.alterado_em))
      return nova
    }),
    salvar: (id, corpo) => naVez(async () => {
      const antes = atual(id)
      if (corpo.revisao !== antes.revisao) throw new ErroDeDados(409, 'conflito', 'Esta ontologia mudou em outra janela. Abra de novo para continuar.')
      const nova = {
        id, nome: corpo.nome === undefined ? antes.nome : nome(corpo.nome),
        descricao: corpo.descricao === undefined ? antes.descricao : texto(corpo.descricao, 500, 'A descrição'),
        conceitos: corpo.conceitos === undefined ? antes.conceitos : conceitosDa(corpo.conceitos),
        revisao: antes.revisao + 1, alterado_em: agora().toISOString()
      }
      const motor = dados.motor
      await motor.mudarOntologias(listar(banco).map(outra => outra.id === id ? nova : outra),
        () => atualizar.run(nova.nome, nova.descricao, JSON.stringify(nova.conceitos), nova.revisao, nova.alterado_em, id))
      const [resultado] = await motor.mostrarOntologias(id)
      return resultado
    }),
    apagar: id => naVez(async () => {
      atual(id)
      await dados.motor.mudarOntologias(listar(banco).filter(outra => outra.id !== id), () => excluir.run(id))
      return { id }
    })
  }
}

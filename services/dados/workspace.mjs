import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ErroDeDados } from './erro.mjs'

const invalido = mensagem => new ErroDeDados(400, 'invalido', mensagem)
const naoExiste = () => new ErroDeDados(404, 'nao_encontrado', 'Este item não existe mais no workspace.')

function nome(valor, oque) {
  const limpo = typeof valor === 'string' ? valor.trim() : ''
  if (!limpo || limpo.length > 120) throw invalido(`${oque} precisa ter de 1 a 120 letras.`)
  return limpo
}
function texto(valor, limite, oque) {
  if (typeof valor !== 'string' || valor.length > limite) throw invalido(`${oque} é inválido ou grande demais.`)
  return valor
}

/** Fica só o que o notebook conhece: o que vier a mais é descartado. */
function celulas(lista) {
  if (!Array.isArray(lista) || lista.length > 100) throw invalido('Um notebook tem até 100 blocos.')
  const limpas = lista.map(celula => {
    const id = texto(celula?.id, 64, 'O bloco')
    if (celula.tipo === 'texto') return { id, tipo: 'texto', texto: texto(celula.texto, 50_000, 'O texto') }
    if (celula.tipo !== 'sql') throw invalido('Tipo de bloco desconhecido.')
    const { x, y } = celula.grafico ?? {}
    return {
      id, tipo: 'sql', titulo: texto(celula.titulo, 200, 'O título'), sql: texto(celula.sql, 50_000, 'O SQL'),
      vista: celula.vista === 'grafico' ? 'grafico' : 'tabela', recolhido: celula.recolhido === true,
      ...(celula.leitura && { leitura: texto(celula.leitura, 2000, 'A explicação') }),
      ...((x || y) && { grafico: { x: texto(x ?? '', 200, 'O gráfico'), y: texto(y ?? '', 200, 'O gráfico') } })
    }
  })
  if (new Set(limpas.map(celula => celula.id)).size !== limpas.length) throw invalido('Há blocos repetidos.')
  return limpas
}

/** Guarda pastas, arquivos e notebooks em SQLite, separado das fontes de dados. */
export function abrirWorkspace(caminho) {
  const estado = resolve(caminho)
  mkdirSync(estado, { recursive: true })
  const banco = new DatabaseSync(join(estado, 'workspace.sqlite'))
  banco.exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS pastas (id TEXT PRIMARY KEY, nome TEXT NOT NULL, descricao TEXT NOT NULL DEFAULT '', pai TEXT REFERENCES pastas(id)) STRICT;
    CREATE TABLE IF NOT EXISTS notebooks (id TEXT PRIMARY KEY, pasta TEXT REFERENCES pastas(id), titulo TEXT NOT NULL, descricao TEXT NOT NULL DEFAULT '',
      celulas TEXT NOT NULL, revisao INTEGER NOT NULL, alterado_em TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS arquivos (id TEXT PRIMARY KEY, pasta TEXT REFERENCES pastas(id), nome TEXT NOT NULL, tipo TEXT NOT NULL CHECK (tipo IN ('sql', 'python')),
      texto TEXT NOT NULL, revisao INTEGER NOT NULL, alterado_em TEXT NOT NULL) STRICT;`)
  const um = (sql, ...valores) => banco.prepare(sql).get(...valores)
  const todos = sql => banco.prepare(sql).all()
  const rodar = (sql, ...valores) => banco.prepare(sql).run(...valores)
  const completo = linha => ({ ...linha, celulas: JSON.parse(linha.celulas) })
  const agora = () => new Date().toISOString()

  function pasta(id) {
    if (id === null || id === undefined) return null
    if (typeof id !== 'string' || !um('SELECT 1 FROM pastas WHERE id = ?', id)) throw new ErroDeDados(404, 'nao_encontrado', 'Esta pasta não existe mais.')
    return id
  }
  const notebook = id => completo(um('SELECT * FROM notebooks WHERE id = ?', id) ?? (() => { throw naoExiste() })())

  function arquivo(id) {
    const linha = um('SELECT * FROM arquivos WHERE id = ?', id)
    if (!linha) throw naoExiste()
    return { ...linha }
  }
  const conteudo = valor => texto(valor, 100_000, 'O conteúdo do arquivo')

  return {
    banco, estado,
    listar: () => ({ pastas: todos('SELECT * FROM pastas').map(linha => ({ ...linha })), notebooks: todos('SELECT * FROM notebooks').map(completo),
      arquivos: todos('SELECT * FROM arquivos').map(linha => ({ ...linha })) }),
    notebook,

    criarPasta({ nome: nova, descricao = '', pai }) {
      const id = randomUUID()
      rodar('INSERT INTO pastas VALUES (?, ?, ?, ?)', id, nome(nova, 'O nome da pasta'), texto(descricao, 500, 'A descrição'), pasta(pai))
      return { id }
    },
    mudarPasta(id, { nome: novo, descricao }) {
      const feito = rodar('UPDATE pastas SET nome = ?, descricao = ? WHERE id = ?', nome(novo, 'O nome da pasta'), texto(descricao, 500, 'A descrição'), id)
      if (!feito.changes) throw naoExiste()
      return { id }
    },
    apagarPasta(id) {
      if (um('SELECT 1 FROM pastas WHERE pai = ?1 UNION ALL SELECT 1 FROM notebooks WHERE pasta = ?1 UNION ALL SELECT 1 FROM arquivos WHERE pasta = ?1', id)) {
        throw new ErroDeDados(409, 'pasta_cheia', 'Esvazie a pasta antes de apagar.')
      }
      if (!rodar('DELETE FROM pastas WHERE id = ?', id).changes) throw naoExiste()
      return { id }
    },

    criarNotebook({ titulo, descricao = '', pasta: onde, celulas: iniciais = [] }) {
      const id = randomUUID()
      rodar('INSERT INTO notebooks VALUES (?, ?, ?, ?, ?, 1, ?)', id, pasta(onde), nome(titulo, 'O título'), texto(descricao, 500, 'A descrição'),
        JSON.stringify(celulas(iniciais)), agora())
      return notebook(id)
    },
    /** A revisão evita que uma janela apague em silêncio o que outra guardou. */
    guardarNotebook(id, { revisao, titulo, descricao, pasta: onde, celulas: novas }) {
      const atual = notebook(id)
      if (atual.revisao !== revisao) throw new ErroDeDados(409, 'conflito', 'Este notebook mudou em outra janela. Abra de novo para continuar.')
      rodar('UPDATE notebooks SET pasta = ?, titulo = ?, descricao = ?, celulas = ?, revisao = revisao + 1, alterado_em = ? WHERE id = ?',
        pasta(onde), nome(titulo, 'O título'), texto(descricao, 500, 'A descrição'), JSON.stringify(celulas(novas)), agora(), id)
      const { revisao: nova, alterado_em } = notebook(id)
      return { id, revisao: nova, alterado_em }
    },
    apagarNotebook(id) {
      if (!rodar('DELETE FROM notebooks WHERE id = ?', id).changes) throw naoExiste()
      return { id }
    },

    arquivo,
    criarArquivo({ nome: novo, tipo, texto: inicial = '', pasta: onde }) {
      if (tipo !== 'sql' && tipo !== 'python') throw invalido('Um arquivo é SQL ou Python.')
      const id = randomUUID()
      rodar('INSERT INTO arquivos VALUES (?, ?, ?, ?, ?, 1, ?)', id, pasta(onde), nome(novo, 'O nome do arquivo'), tipo, conteudo(inicial), agora())
      return arquivo(id)
    },
    /** Muda só o que veio. O nome e a pasta não disputam com o texto, por isso só ele exige a revisão. */
    guardarArquivo(id, { revisao, nome: novo, pasta: onde, texto: escrito }) {
      const atual = arquivo(id)
      if (escrito !== undefined && atual.revisao !== revisao) throw new ErroDeDados(409, 'conflito', 'Este arquivo mudou em outra janela. Abra de novo para continuar.')
      rodar('UPDATE arquivos SET pasta = ?, nome = ?, texto = ?, revisao = revisao + ?, alterado_em = ? WHERE id = ?', onde === undefined ? atual.pasta : pasta(onde),
        novo === undefined ? atual.nome : nome(novo, 'O nome do arquivo'), escrito === undefined ? atual.texto : conteudo(escrito), escrito === undefined ? 0 : 1, agora(), id)
      const { revisao: nova, alterado_em } = arquivo(id)
      return { id, revisao: nova, alterado_em }
    },
    apagarArquivo(id) {
      if (!rodar('DELETE FROM arquivos WHERE id = ?', id).changes) throw naoExiste()
      return { id }
    },
    fechar: () => banco.close()
  }
}

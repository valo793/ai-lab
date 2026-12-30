import { DuckDBInstance, StatementType } from '@duckdb/node-api'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ErroDeDados } from './erro.mjs'

export const NOME = /^[a-z_][a-z0-9_]*$/i
const AMOSTRA = 20
const TEXTO = 200
const LINHAS = 1000
// O aplicativo aceita respostas de até 2 MiB.
const TAMANHO = 1_500_000
// Um campo com mais valores que isso é texto livre, não uma lista de nomes.
const VALORES = 400
// Cerca de 20 mil tokens: cabe no modelo local de menor contexto, com folga para a resposta.
const CATALOGO = 60_000

export const id = nome => {
  if (!NOME.test(nome)) throw new Error('Nome inválido no catálogo: ' + nome)
  return '"' + nome + '"'
}
const referencia = tabela => tabela.split('.').map(id).join('.')
export const texto = valor => "'" + valor.replaceAll("'", "''") + "'"
const simples = valor => valor.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const INTEIRO = /^(?:U?BIGINT|U?HUGEINT)$/

/** Uma coluna que termina assim é dinheiro, sem precisar dizer no catálogo. */
const EM_REAIS = /_reais$/i

/** O DuckDB devolve inteiros grandes e decimais como texto; volta a número quando cabe sem perder precisão. */
function legivel(valor, tipo) {
  if (typeof valor === 'string' && INTEIRO.test(tipo) && Number.isSafeInteger(Number(valor))) return Number(valor)
  if (typeof valor === 'string' && tipo.startsWith('DECIMAL') && valor.replace(/^-?[0.]*|\.?0*$|\./g, '').length <= 15) return Number(valor)
  if (valor !== null && typeof valor === 'object') valor = JSON.stringify(valor)
  return typeof valor === 'string' && valor.length > TEXTO ? valor.slice(0, TEXTO) + '…' : valor
}

/**
 * Lê uma pasta de dados: os arquivos e o `catalogo.json` que os descreve.
 * As fontes abrem só para leitura e o DuckDB não alcança nenhum arquivo fora da pasta.
 * Sem pasta, o motor abre vazio: é o serviço à espera da primeira cópia.
 */
export async function abrirMotor({ pasta: caminho, estado = caminho + '-estado', prazoMs = 15_000, memoria = '512MB', log = console.error }) {
  const pasta = caminho && resolve(caminho)
  const definicao = pasta ? JSON.parse(readFileSync(join(pasta, 'catalogo.json'), 'utf8')) : { fontes: [], conceitos: [] }
  mkdirSync(estado, { recursive: true })
  const decisoes = join(estado, 'decisoes.json')
  const escolhas = existsSync(decisoes) ? JSON.parse(readFileSync(decisoes, 'utf8')) : {}
  const conceitos = new Map(definicao.conceitos.map(conceito => ['meu.' + conceito.id, conceito]))
  const banco = await DuckDBInstance.create(':memory:', {
    autoinstall_known_extensions: 'false', autoload_known_extensions: 'false', memory_limit: memoria, threads: '2'
  })
  const camadas = definicao.fontes.flatMap(fonte => fonte.camadas)
  if (new Set(camadas.map(camada => camada.id)).size !== camadas.length) throw new Error('Há camadas com o mesmo id no catálogo.')
  const tabelas = new Map()
  const falhas = []
  let emUso = 0
  let aoSoltar

  async function usar(acao) {
    emUso++
    const conexao = await banco.connect()
    let venceu = false
    const relogio = setTimeout(() => { venceu = true; conexao.interrupt() }, prazoMs)
    try {
      return await acao(async sql => {
        const leitor = await conexao.runAndReadAll(sql)
        const tipos = leitor.columnTypes().map(String)
        return { colunas: leitor.columnNames(), tipos, linhas: leitor.getRowsJson().map(linha => linha.map((valor, i) => legivel(valor, tipos[i]))) }
      }, conexao)
    } catch (erro) {
      if (erro instanceof ErroDeDados) throw erro
      log(erro.message)
      throw venceu ? new ErroDeDados(504, 'demorou', 'A leitura demorou demais e foi interrompida.')
        : new ErroDeDados(502, 'fonte_indisponivel', 'Não foi possível ler esta fonte agora.')
    } finally {
      clearTimeout(relogio)
      conexao.closeSync()
      if (!--emUso) aoSoltar?.()
    }
  }

  async function abrirCamada(consulta, camada) {
    const descritas = Object.entries(camada.tabelas)
    if (camada.tipo === 'duckdb') {
      await consulta(`ATTACH ${texto(join(pasta, camada.arquivo))} AS ${id(camada.id)} (READ_ONLY)`)
      const { linhas } = await consulta(`SELECT table_name FROM duckdb_tables() WHERE database_name = ${texto(camada.id)} AND schema_name = 'main' ORDER BY 1`)
      const existentes = linhas.map(([nome]) => nome).filter(nome => NOME.test(nome) || log(`Tabela com nome não aceito em ${camada.id}: ${nome}`))
      // A ordem do catálogo vem primeiro; o que ninguém descreveu também aparece.
      const nomes = [...descritas.map(([nome]) => nome).filter(nome => existentes.includes(nome)), ...existentes.filter(nome => !camada.tabelas[nome])]
      return nomes.map(nome => [nome, camada.tabelas[nome] ?? {}])
    }
    const leitor = { parquet: 'read_parquet', json: 'read_json_auto' }[camada.tipo]
    if (!leitor) throw new Error('Tipo de camada desconhecido: ' + camada.tipo)
    await consulta(`CREATE SCHEMA ${id(camada.id)}`)
    for (const [nome, tabela] of descritas) {
      await consulta(`CREATE VIEW ${id(camada.id)}.${id(nome)} AS SELECT * FROM ${leitor}(${texto(join(pasta, tabela.arquivo))})`)
    }
    return descritas
  }

  // Uma escolha que saiu do catálogo deixa de valer, e a pergunta volta a aparecer.
  const escolhida = ({ id: conceito, decisao }) => decisao?.opcoes.find(opcao => opcao.id === escolhas[conceito])
  const opcaoEmUso = conceito => escolhida(conceito) ?? conceito.decisao?.opcoes.find(opcao => opcao.id === conceito.decisao.padrao)

  const sqlDo = (conceito, sql = conceito.sql) => sql.replaceAll('{{decisao}}', () => opcaoEmUso(conceito)?.valor ?? '')

  const montar = (consulta, conceito) => consulta(`CREATE OR REPLACE VIEW meu.${id(conceito.id)} AS ${sqlDo(conceito)}`)

  await usar(async consulta => {
    await consulta('CREATE SCHEMA meu')
    for (const camada of camadas) {
      try {
        for (const [nome, tabela] of await abrirCamada(consulta, camada)) tabelas.set(`${camada.id}.${nome}`, { nome, camada, ...tabela })
      } catch (erro) {
        falhas.push(`Camada ${camada.id}: ${erro.message}`)
        log(falhas.at(-1))
        camada.erro = 'Não foi possível abrir esta camada.'
      }
    }
    // A trava vem antes dos conceitos: o SQL deles também não pode alcançar nada fora da pasta.
    if (pasta) await consulta(`SET allowed_directories = [${texto(pasta)}]`)
    await consulta('SET enable_external_access = false')
    await consulta('SET lock_configuration = true')
    for (const conceito of conceitos.values()) {
      await montar(consulta, conceito).catch(erro => { falhas.push(`Conceito ${conceito.id}: ${erro.message}`); log(falhas.at(-1)) })
    }
  })

  /** Os itens que um SQL cita, para mostrar de onde os dados vêm sem alguém ter de escrever isso à mão. */
  function citados(itens, sql) {
    const limpo = sql.replace(/--.*|\/\*[^]*?\*\/|'(?:[^']|'')*'/g, ' ').replaceAll('"', '')
    return [...itens].filter(([chave]) => new RegExp(`(?<![\\w.])${chave.replace('.', '\\s*\\.\\s*')}(?!\\w)`, 'i').test(limpo))
  }
  const origem = conceito => citados(tabelas, sqlDo(conceito))

  /** Conceitos e tabelas de um SQL, com a fonte de cada um. */
  function usados(sql) {
    const fontes = itens => [...Map.groupBy(itens, ([, { camada }]) => camada)].map(([camada, lista]) => ({
      nome: definicao.fontes.find(fonte => fonte.camadas.includes(camada)).nome, camada: camada.nome, tabelas: lista.length
    }))
    return [
      ...citados(conceitos, sql).map(([chave, conceito]) => ({
        id: chave, nome: conceito.nome, tipo: 'conceito', fontes: fontes(origem(conceito)),
        ...(conceito.decisao && { regra: { pergunta: conceito.decisao.pergunta, resposta: opcaoEmUso(conceito).nome, pendente: pendente(conceito) } })
      })),
      ...citados(tabelas, sql).map(([chave, tabela]) => ({ id: chave, nome: tabela.nome, tipo: 'tabela', fontes: fontes([[chave, tabela]]) }))
    ]
  }

  const resumo = ([chave, { nome, descricao = '' }]) => ({ id: chave, nome, descricao })
  const pendente = conceito => Boolean(conceito.decisao) && !escolhida(conceito)

  function achar(chave) {
    const item = conceitos.get(chave) ?? tabelas.get(chave)
    if (!item) throw new ErroDeDados(404, 'nao_encontrado', 'Este item não existe no catálogo.')
    return item
  }

  return {
    definicao,
    /** O que não abriu. O serviço segue com o resto. */
    falhas,

    catalogo: () => ({
      conceitos: [...conceitos].map(([chave, conceito]) => ({ ...resumo([chave, conceito]), pendente: pendente(conceito) })),
      fontes: definicao.fontes.map(fonte => ({
        id: fonte.id, nome: fonte.nome,
        camadas: fonte.camadas.map(camada => ({
          id: camada.id, nome: camada.nome, descricao: camada.descricao ?? '', ...(camada.erro && { erro: camada.erro }),
          tabelas: [...tabelas].filter(([, tabela]) => tabela.camada === camada).map(resumo)
        }))
      }))
    }),

    item: chave => usar(async consulta => {
      const item = achar(chave)
      const conceito = conceitos.has(chave) ? item : undefined
      const alvo = referencia(chave)
      const ordem = item.ordem ? ` ORDER BY ${id(item.ordem)} DESC` : ''
      const amostra = await consulta(`SELECT * FROM ${alvo}${ordem} LIMIT ${AMOSTRA}`)
      const medida = item.ordem ? `, min(${id(item.ordem)})::DATE, max(${id(item.ordem)})::DATE` : ''
      const [[linhas, de, ate]] = (await consulta(`SELECT count(*)${medida} FROM ${alvo}`)).linhas
      const comum = {
        ...resumo([chave, item]), linhas, ...(de && { periodo: { de, ate } }),
        campos: amostra.colunas.map((nome, i) => ({
          nome, tipo: amostra.tipos[i], descricao: item.campos?.[nome] ?? '',
          ...((item.formatos?.[nome] || EM_REAIS.test(nome)) && { formato: 'reais' }),
          exemplo: amostra.linhas.find(linha => linha[i] !== null)?.[i] ?? null
        })),
        amostra: amostra.linhas
      }
      if (!conceito) {
        return { ...comum, tipo: 'tabela', onde: item.camada.nome,
          usado_em: [...conceitos].filter(([, outro]) => origem(outro).some(([tabela]) => tabela === chave)).map(resumo) }
      }
      const fora = []
      for (const { texto: motivo, sql } of conceito.fora ?? []) {
        fora.push({ texto: motivo, linhas: (await consulta(sqlDo(conceito, sql))).linhas[0][0] })
      }
      return {
        ...comum, tipo: 'conceito', sql: sqlDo(conceito), entra: conceito.entra ?? [], fora,
        origem: origem(conceito).map(([tabela, dados]) => ({ ...resumo([tabela, dados]), onde: dados.camada.nome })),
        ...(conceito.decisao && { decisao: {
          pergunta: conceito.decisao.pergunta, em_uso: opcaoEmUso(conceito).id, decidida: !pendente(conceito),
          opcoes: conceito.decisao.opcoes.map(({ id: opcao, nome, exemplo }) => ({ id: opcao, nome, exemplo }))
        } })
      }
    }),

    usados,

    /** Aceita uma única consulta de leitura. O erro do DuckDB volta inteiro: quem escreveu o SQL precisa dele para corrigir. */
    consultar: sql => usar(async (_, conexao) => {
      if (typeof sql !== 'string' || !sql.trim()) throw new ErroDeDados(400, 'sql_invalido', 'Escreva uma consulta para rodar.')
      try {
        const comandos = await conexao.extractStatements(sql)
        if (comandos.count !== 1) throw new ErroDeDados(400, 'sql_invalido', 'Rode uma consulta por bloco.')
        const preparado = await comandos.prepare(0)
        if (preparado.statementType !== StatementType.SELECT) {
          throw new ErroDeDados(400, 'so_leitura', 'Aqui só dá para consultar. Este comando mudaria alguma coisa.')
        }
        const leitor = await preparado.streamAndReadUntil(LINHAS + 1)
        const tipos = leitor.columnTypes().map(String)
        const linhas = []
        let tamanho = 0
        for (const linha of leitor.getRowsJson().slice(0, LINHAS)) {
          const pronta = linha.map((valor, i) => legivel(valor, tipos[i]))
          tamanho += Buffer.byteLength(JSON.stringify(pronta))
          if (tamanho > TAMANHO) break
          linhas.push(pronta)
        }
        const usa = usados(sql)
        const formatos = Object.assign({}, ...usa.map(({ id: chave }) => conceitos.get(chave)?.formatos))
        return {
          colunas: leitor.columnNames().map((nome, i) => ({ nome, tipo: tipos[i], ...((formatos[nome] || EM_REAIS.test(nome)) && { formato: 'reais' }) })),
          linhas, cortado: linhas.length < leitor.currentRowCount, usa
        }
      } catch (erro) {
        if (erro instanceof ErroDeDados || /^INTERRUPT/i.test(erro.message)) throw erro
        throw new ErroDeDados(400, 'sql_invalido', erro.message.replace(/^Failed to extract statements: /, '').slice(0, 2000))
      }
    }),

    /**
     * O que um modelo precisa saber para escrever o SQL de uma pergunta: tabelas, campos, regras e valores citados.
     * Nenhuma linha de dados entra aqui, só textos que se repetem, como nomes de categorias.
     */
    contexto: pergunta => usar(async consulta => {
      if (typeof pergunta !== 'string' || !pergunta.trim() || pergunta.length > 4000) throw new ErroDeDados(400, 'invalido', 'Escreva uma pergunta de até 4.000 letras.')
      const { linhas } = await consulta(`SELECT CASE WHEN database_name = 'memory' THEN schema_name ELSE database_name END || '.' || table_name, column_name, data_type
        FROM duckdb_columns() WHERE NOT internal ORDER BY column_index`)
      const colunas = Map.groupBy(linhas, ([chave]) => chave)
      const palavras = ` ${simples(pergunta)} `
      const achados = []
      const partes = []
      for (const [chave, item] of [...conceitos, ...tabelas]) {
        if (!colunas.has(chave)) continue
        const campos = []
        for (const [, campo, tipo] of colunas.get(chave)) {
          // Um conceito cuja fonte saiu do ar não pode derrubar a pergunta sobre os outros.
          const valores = tipo !== 'VARCHAR' ? [] : await consulta(`SELECT DISTINCT ${id(campo)} FROM ${referencia(chave)} WHERE ${id(campo)} IS NOT NULL LIMIT ${VALORES + 1}`)
            .then(({ linhas: distintos }) => distintos.length > VALORES ? [] : distintos.map(([valor]) => valor).filter(valor => valor.length <= 80), () => [])
          for (const valor of valores) {
            if (simples(valor).length > 2 && palavras.includes(` ${simples(valor)} `)) achados.push(`${chave}.${campo} = ${texto(valor)}`)
          }
          campos.push(`  ${campo} ${tipo}${item.campos?.[campo] ? ': ' + item.campos[campo] : ''}${valores.length && valores.length <= 10 ? ` [${valores.sort().join(' | ')}]` : ''}`)
        }
        const regra = item.decisao && `  Regra: ${item.decisao.pergunta} ${opcaoEmUso(item).nome}.`
        const contagem = [['Entra', item.entra], ['Fica de fora', item.fora?.map(motivo => motivo.texto)]].filter(([, itens]) => itens?.length).map(([nome, itens]) => `  ${nome}: ${itens.join('; ')}.`)
        partes.push([`${chave}${conceitos.has(chave) ? ' (conceito)' : ''}: ${item.descricao ?? ''}`, ...contagem, regra, ...campos].filter(Boolean).join('\n'))
      }
      const catalogo = partes.join('\n\n')
      if (catalogo.length > CATALOGO) throw new ErroDeDados(413, 'catalogo_grande', 'Há tabelas demais para a IA ler de uma vez.')
      return { catalogo, achados: achados.slice(0, 20) }
    }),

    async decidir(chave, opcao) {
      const conceito = conceitos.get(chave)
      if (!conceito?.decisao) throw new ErroDeDados(404, 'nao_encontrado', 'Este conceito não tem decisão a tomar.')
      if (!conceito.decisao.opcoes.some(item => item.id === opcao)) throw new ErroDeDados(400, 'opcao_invalida', 'Escolha uma das opções do conceito.')
      const anterior = { ...escolhas }
      escolhas[conceito.id] = opcao
      try {
        writeFileSync(decisoes + '.novo', JSON.stringify(escolhas, null, 2))
        renameSync(decisoes + '.novo', decisoes)
      } catch (erro) {
        delete escolhas[conceito.id]
        Object.assign(escolhas, anterior)
        log(erro.message)
        throw new ErroDeDados(500, 'nao_guardou', 'Não foi possível guardar a decisão.')
      }
      await usar(consulta => montar(consulta, conceito))
    },

    /** Espera as leituras em andamento. */
    async fechar() {
      if (emUso) await new Promise(pronto => { aoSoltar = pronto })
      banco.closeSync()
    }
  }
}

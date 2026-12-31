import { DuckDBInstance, StatementType } from '@duckdb/node-api'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ErroDeDados } from './erro.mjs'
import { ESQUEMAS, NOME, tabelasLab } from './lab.mjs'
import { ontologiasGuardadas } from './ontologia.mjs'
import { gravarPlanilha } from './planilha.mjs'

export { NOME }
const ESQUEMA = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/i
const CITADO = /(?<![\w.])[a-z_]\w*(?:\s*\.\s*[a-z_]\w*){1,2}(?!\w)/gi
export const RESERVADOS = ['meu', 'main', 'memory', 'system', 'temp', 'lab', 'ontologia']
const AMOSTRA = 20
const TEXTO = 200
const LINHAS = 1000
// O aplicativo aceita respostas de até 2 MiB.
const TAMANHO = 1_500_000
const PRAZO_ARQUIVO = 120_000
// O Python recebe tabelas inteiras, mas elas precisam caber na memória dele.
const LINHAS_PYTHON = 500_000
const VALORES_PYTHON = 5_000_000
// Um campo com mais valores que isso é texto livre, não uma lista de nomes.
const VALORES = 400
// Cerca de 20 mil tokens: cabe no modelo local de menor contexto, com folga para a resposta.
const CATALOGO = 60_000

export const id = nome => {
  if (!NOME.test(nome)) throw new Error('Nome inválido no catálogo: ' + nome)
  return citar(nome)
}
const citar = nome => '"' + nome.replaceAll('"', '""') + '"'
const referencia = tabela => tabela.split('.').map(id).join('.')
/** Uma coluna em reais: porque o conceito diz ou porque o nome termina assim. */
const formato = (nome, formatos) => ((formatos && Object.hasOwn(formatos, nome) && formatos[nome]) || EM_REAIS.test(nome)) && { formato: 'reais' }
export const texto = valor => "'" + valor.replaceAll("'", "''") + "'"
const simples = valor => valor.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const INTEIRO = /^(?:U?BIGINT|U?HUGEINT)$/

/** Uma coluna que termina assim é dinheiro, sem precisar dizer no catálogo. */
const EM_REAIS = /_reais$/i

/** O DuckDB devolve inteiros grandes e decimais como texto; volta a número quando cabe sem perder precisão. */
export function legivel(valor, tipo, letras = TEXTO) {
  if (typeof valor === 'string' && INTEIRO.test(tipo) && Number.isSafeInteger(Number(valor))) return Number(valor)
  if (typeof valor === 'string' && tipo.startsWith('DECIMAL') && valor.replace(/^-?[0.]*|\.?0*$|\./g, '').length <= 15) return Number(valor)
  if (valor !== null && typeof valor === 'object') valor = JSON.stringify(valor)
  return typeof valor === 'string' && valor.length > letras ? valor.slice(0, letras) + '…' : valor
}

/**
 * O endereço de cada tabela e conceito: catálogo, esquema e nome.
 * O nome curto (`banco.vendas`, `meu.gastos`) continua valendo para consultas antigas e para o SQL dos conceitos.
 */
function enderecar({ fontes, conceitos }) {
  const camadas = fontes.flatMap(fonte => fonte.camadas.map(camada => ({ fonte, camada, esquema: camada.esquema ?? `${fonte.id}.${camada.id}` })))
  const definicoes = conceitos.map(conceito => ({ conceito, esquema: conceito.esquema ?? 'conceitos.geral' }))
  if (fontes.some(fonte => fonte.id.toLowerCase() === 'lab') || camadas.some(({ camada }) => camada.id.toLowerCase() === 'lab')) {
    throw new ErroDeDados(422, 'pacote_invalido', 'O nome lab está reservado para pipelines próprias.')
  }
  if (fontes.some(fonte => /^ontologia$/i.test(fonte.id)) || camadas.some(({ camada }) => /^ontologia$/i.test(camada.id)))
    throw new ErroDeDados(422, 'pacote_invalido', 'O nome ontologia está reservado para ontologias próprias.')
  const curtos = [...RESERVADOS, ...camadas.map(({ camada }) => camada.id.toLowerCase())]
  if (new Set(curtos).size !== curtos.length) throw new ErroDeDados(422, 'pacote_invalido', 'Há camadas com o mesmo id no catálogo.')
  for (const { esquema } of [...camadas, ...definicoes]) {
    if (!ESQUEMA.test(esquema)) throw new ErroDeDados(422, 'pacote_invalido', `O esquema ${esquema} precisa ter a forma catalogo.esquema.`)
    const [catalogo] = esquema.toLowerCase().split('.')
    if (catalogo === 'lab') throw new ErroDeDados(422, 'pacote_invalido', 'O catálogo lab está reservado para pipelines próprias.')
    if (catalogo === 'ontologia') throw new ErroDeDados(422, 'pacote_invalido', 'O catálogo ontologia está reservado para ontologias próprias.')
    if (curtos.includes(catalogo)) throw new ErroDeDados(422, 'pacote_invalido', `O catálogo ${catalogo} tem o mesmo nome de uma camada.`)
  }
  return { camadas, definicoes }
}

/**
 * Lê uma pasta de dados: os arquivos e o `catalogo.json` que os descreve.
 * As fontes abrem só para leitura e o DuckDB não alcança nenhum arquivo fora da pasta.
 * Sem pasta, o motor abre vazio: é o serviço à espera da primeira leitura.
 */
export async function abrirMotor({ pasta: caminho, estado = caminho + '-estado', prazoMs = 15_000, memoria = '512MB', log = console.error }) {
  const pasta = caminho && resolve(caminho)
  const definicao = pasta ? JSON.parse(readFileSync(join(pasta, 'catalogo.json'), 'utf8')) : { fontes: [], conceitos: [] }
  const pastaLab = resolve(estado, 'lab')
  mkdirSync(pastaLab, { recursive: true })
  const decisoes = join(estado, 'decisoes.json')
  const escolhas = existsSync(decisoes) ? JSON.parse(readFileSync(decisoes, 'utf8')) : {}
  const { camadas, definicoes } = enderecar(definicao)
  const conceitos = new Map(definicoes.map(({ conceito, esquema }) => [`${esquema}.${conceito.id}`, { ...conceito, esquema }]))
  if (conceitos.size !== definicoes.length) throw new ErroDeDados(422, 'pacote_invalido', 'Há conceitos com o mesmo nome no catálogo.')
  const banco = await DuckDBInstance.create(':memory:', {
    autoinstall_known_extensions: 'false', autoload_known_extensions: 'false', memory_limit: memoria, threads: '2'
  })
  const tabelas = new Map()
  /** Nome curto e nome completo, em minúsculas, para o nome completo. */
  const nomes = new Map()
  const falhas = []
  const emUso = new Set()
  const esperarLeituras = () => Promise.all(emUso)

  let mudando
  const lendo = new Set()
  async function marcar(conjuntos, acao) {
    const { promise, resolve: soltar } = Promise.withResolvers()
    for (const conjunto of conjuntos) conjunto.add(promise)
    try { return await acao() } finally {
      for (const conjunto of conjuntos) conjunto.delete(promise)
      soltar()
    }
  }
  async function emLeitura(acao) {
    while (mudando) await mudando
    return marcar([emUso, lendo], acao)
  }
  // Uma leitura pode consultar a mesma visão várias vezes antes de terminar.
  async function semLeituras(acao) {
    while (mudando) await mudando
    const { promise, resolve: soltar } = Promise.withResolvers()
    mudando = promise
    try {
      await Promise.all(lendo)
      return await acao()
    } finally {
      mudando = undefined
      soltar()
    }
  }
  const usar = (...args) => emLeitura(() => usarBanco(...args))
  // O código da pessoa pode demorar. Ele não segura uma mudança nas visões, senão as telas esperariam por ele.
  const usarSemVez = (...args) => marcar([emUso], () => usarBanco(...args))
  async function usarBanco(acao, prazo = prazoMs, erroDoPasso = false) {
    let conexao, relogio, venceu
    try {
      conexao = await banco.connect()
      relogio = setTimeout(() => { venceu = true; conexao.interrupt() }, prazo)
      return await acao(async sql => {
        const leitor = await conexao.runAndReadAll(sql)
        const tipos = leitor.columnTypes().map(String)
        return { colunas: leitor.columnNames(), tipos, linhas: leitor.getRowsJson().map(linha => linha.map((valor, i) => legivel(valor, tipos[i]))) }
      }, conexao)
    } catch (erro) {
      if (erro instanceof ErroDeDados) throw erro
      if (!venceu && erroDoPasso) throw erro
      log(erro.message)
      throw venceu ? new ErroDeDados(504, 'demorou', 'A leitura demorou demais e foi interrompida.')
        : new ErroDeDados(502, 'fonte_indisponivel', 'Não foi possível ler esta fonte agora.')
    } finally {
      clearTimeout(relogio)
      conexao?.closeSync()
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

  const sqlDo = (conceito, sql = conceito.sql) => conceito.decisao ? sql.replaceAll('{{decisao}}', () => opcaoEmUso(conceito)?.valor ?? '') : sql

  const publicar = (consulta, chave, curto) => {
    nomes.set(chave.toLowerCase(), chave).set(curto.toLowerCase(), chave)
    const [camada, nome] = curto.split('.')
    const origem = camadas.some(outra => outra.camada.id === camada && outra.camada.tipo === 'duckdb') ? [camada, 'main', nome] : ['memory', camada, nome]
    return consulta(`CREATE OR REPLACE VIEW ${referencia(chave)} AS SELECT * FROM ${origem.map(id).join('.')}`)
  }
  async function montar(consulta, conexao, chave, conceito) {
    nomes.set(chave.toLowerCase(), chave).set('meu.' + conceito.id.toLowerCase(), chave)
    const sql = sqlDo(conceito)
    const consultas = [sql, ...(conceito.fora ?? []).map(motivo => sqlDo(conceito, motivo.sql))]
    for (const consulta of consultas) {
      if (conexao.getTableNames(consulta, true).some(tabela => /^"?lab"?\./i.test(tabela))) {
        throw new ErroDeDados(422, 'pacote_invalido', 'Um conceito de pacote não pode depender do catálogo lab.')
      }
    }
    await ler(conexao, sql, () => consulta(`CREATE OR REPLACE VIEW meu.${id(conceito.id)} AS ${sql}`))
    await publicar(consulta, chave, 'meu.' + conceito.id)
  }

  const camadasLab = new Map(ESQUEMAS.map(nome => [`lab.${nome}`, { id: nome, nome }]))
  const doLab = new Map()
  function criarVisaoLab(consulta, { endereco, arquivo, tipos }) {
    const colunas = tipos?.map(([nome, tipo]) => `${id(nome)}::${tipo} AS ${id(nome)}`).join(', ') ?? '*'
    return consulta(`CREATE OR REPLACE VIEW ${referencia(endereco)} AS SELECT ${colunas} FROM read_parquet(${texto(join(pastaLab, arquivo))})`)
  }
  function registrarLab(registro) {
    const { endereco, vem_de } = registro
    const [catalogo, esquema, nome] = endereco.split('.')
    doLab.set(endereco.toLowerCase(), registro)
    nomes.set(endereco.toLowerCase(), endereco)
    tabelas.set(endereco, { nome, vem_de, camada: camadasLab.get(`${catalogo}.${esquema}`) })
  }

  let ontologias = []
  const nomeDoCampo = (conceito, coluna) => conceito.campos.find(campo => campo.coluna === coluna)?.nome
  const comparacoes = { igual: '=', diferente: 'IS DISTINCT FROM', maior: '>', menor: '<' }
  function condicao({ coluna, operador, valor }) {
    const campo = citar(coluna)
    const comoTexto = `CAST(${campo} AS VARCHAR)`
    if (Object.hasOwn(comparacoes, operador))
      return `${campo} ${comparacoes[operador]} cast_to_type(${texto(valor)}, ${campo})`
    if (operador === 'contem') return `contains(lower(${comoTexto}), lower(${texto(valor)}))`
    return `COALESCE(${comoTexto}, '') ${operador === 'vazio' ? '=' : '<>'} ''`
  }
  async function prepararConceito(proprio, esquema) {
    const { id: nomeId, nome, descricao, base, campos, filtros } = proprio
    const chaveBase = nomes.get(base.toLowerCase())
    const item = conceitos.get(chaveBase) ?? tabelas.get(chaveBase)
    const endereco = referencia(chaveBase ?? base)
    const selecao = campos.map(({ coluna, nome }) => `${citar(coluna)} AS ${id(nome)}`).join(', ')
    const onde = filtros.map(condicao).join(' AND ')
    const sql = `SELECT ${selecao} FROM ${endereco}${onde ? ` WHERE ${onde}` : ''}`
    const pronto = { id: nomeId, nome, descricao, esquema, proprio, chaveBase, sql,
      campos: Object.fromEntries(campos.map(({ nome, descricao }) => [nome, descricao])), formatos: {}, erro: null }
    if (!item) return { ...pronto, erro: 'A base não está no catálogo.' }
    return usarBanco(async consulta => {
      const { colunas: nomesDaBase } = await consulta(`SELECT * FROM ${endereco} LIMIT 0`)
      const colunas = new Map(nomesDaBase.map(coluna => [coluna.toLowerCase(), coluna]))
      const ausente = [...campos, ...filtros].find(({ coluna }) => !colunas.has(coluna.toLowerCase()))
      if (ausente) return { ...pronto, erro: `A coluna ${ausente.coluna} não existe mais na base.` }
      const tipados = filtros.filter(({ operador }) => Object.hasOwn(comparacoes, operador))
      if (tipados.length) {
        // A subconsulta mantém o tipo da coluna, mesmo quando a base está vazia.
        const conversoes = tipados.map(({ coluna, valor }) =>
          `TRY(cast_to_type(${texto(valor)}, base.${citar(coluna)})) IS NOT NULL`)
        const { linhas: [certas] } = await consulta(`SELECT ${conversoes.join(', ')}
          FROM (SELECT 1) LEFT JOIN (SELECT * FROM ${endereco} LIMIT 0) AS base ON true`)
        const ruim = tipados.find((_, i) => !certas[i])
        if (ruim) return { ...pronto, erro: `O valor do filtro de ${ruim.coluna} não combina com o tipo da coluna.` }
      }
      await consulta(`DESCRIBE ${sql}`)
      pronto.formatos = Object.fromEntries(campos.filter(({ coluna }) =>
        formato(colunas.get(coluna.toLowerCase()), item.formatos)).map(({ nome }) => [nome, 'reais']))
      return pronto
    }).catch(erro => ({ ...pronto, erro: erro.message }))
  }
  async function montarOntologias(registros, guardar = () => {}) {
    const anteriores = new Map([...conceitos].filter(([, conceito]) => conceito.proprio))
    const novos = new Map()
    for (const { id, conceitos } of registros) {
      const esquema = `ontologia.${id}`
      for (const conceito of conceitos) novos.set(`${esquema}.${conceito.id}`, await prepararConceito(conceito, esquema))
    }
    const trocar = (remover, criar) => usarBanco(async (_, conexao) => {
      await conexao.run('BEGIN')
      try {
        for (const [chave, conceito] of remover) {
          if (!conceito.erro) await conexao.run(`DROP VIEW ${referencia(chave)}`)
        }
        for (const esquema of new Set([...criar.values()].map(({ esquema }) => esquema))) {
          await conexao.run(`CREATE SCHEMA IF NOT EXISTS ${referencia(esquema)}`)
        }
        for (const [chave, conceito] of criar) {
          if (!conceito.erro) await conexao.run(`CREATE VIEW ${referencia(chave)} AS ${conceito.sql}`)
        }
        await conexao.run('COMMIT')
      } catch (erro) {
        await conexao.run('ROLLBACK')
        throw erro
      }
    }, prazoMs, true)
    if (anteriores.size || novos.size) await trocar(anteriores, novos)
    try { guardar() } catch (erro) {
      if (anteriores.size || novos.size) await trocar(novos, anteriores)
      throw erro
    }
    for (const [chave] of anteriores) {
      conceitos.delete(chave)
      nomes.delete(chave.toLowerCase())
    }
    for (const [chave, conceito] of novos) {
      conceitos.set(chave, conceito)
      nomes.set(chave.toLowerCase(), chave)
    }
    ontologias = [...registros].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' }) || a.id.localeCompare(b.id))
  }
  const mudarOntologias = (registros, guardar) => semLeituras(() => montarOntologias(registros, guardar))

  function ligacoesDe(esquema, proprio) {
    return proprio.ligacoes.map(ligacao => {
      const endereco = `${esquema}.${ligacao.alvo}`
      const alvo = conceitos.get(endereco).proprio
      return { ligacao, endereco, coluna: nomeDoCampo(proprio, ligacao.coluna), chave: nomeDoCampo(alvo, alvo.chave) }
    })
  }
  const mostrarOntologias = id => emLeitura(async () => {
    const lista = []
    for (const ontologia of ontologias) {
      if (id !== undefined && ontologia.id !== id) continue
      const detalhes = []
      const legiveis = new Set()
      for (const proprio of ontologia.conceitos) {
        const endereco = `ontologia.${ontologia.id}.${proprio.id}`
        const conceito = { ...proprio, endereco, erro: conceitos.get(endereco).erro, linhas: null, repetidas: null,
          ligacoes: proprio.ligacoes.map(ligacao => ({ ...ligacao, preenchidas: null, encontradas: null })) }
        detalhes.push(conceito)
        if (conceito.erro) continue
        try {
          const chave = nomeDoCampo(proprio, proprio.chave)
          const origem = referencia(endereco)
          const medida = chave
            ? `SELECT count(*), count(*) FILTER (WHERE chave IS NULL OR copias > 1)
              FROM (SELECT ${citar(chave)} AS chave, count(*) OVER (PARTITION BY ${citar(chave)}) AS copias FROM ${origem})`
            : `SELECT count(*), NULL FROM ${origem}`
          const { linhas: [[linhas, repetidas]] } = await usarBanco(consulta => consulta(medida))
          Object.assign(conceito, { linhas, repetidas })
          legiveis.add(endereco)
        } catch (erro) { conceito.erro = erro.message }
      }
      for (const conceito of detalhes) {
        if (conceito.erro || !conceito.ligacoes.length) continue
        const ligacoes = ligacoesDe(`ontologia.${ontologia.id}`, conceito)
        try {
          const medidas = ligacoes.flatMap(({ endereco, coluna, chave }) => {
            const campo = `origem.${citar(coluna)}`
            return [`count(${campo})`, legiveis.has(endereco)
              ? `count(*) FILTER (WHERE ${campo} IS NOT NULL AND EXISTS (
                SELECT 1 FROM ${referencia(endereco)} AS alvo WHERE alvo.${citar(chave)}::VARCHAR = ${campo}::VARCHAR))`
              : 'NULL']
          })
          const { linhas: [contagens] } = await usarBanco(consulta => consulta(
            `SELECT ${medidas.join(', ')} FROM ${referencia(conceito.endereco)} AS origem`))
          conceito.ligacoes.forEach((ligacao, i) => {
            ligacao.preenchidas = contagens[2 * i]
            ligacao.encontradas = contagens[2 * i + 1]
          })
        } catch (erro) {
          Object.assign(conceito, { erro: erro.message, linhas: null, repetidas: null })
        }
      }
      lista.push({ ...ontologia, conceitos: detalhes })
    }
    return lista
  })

  try {
    await usar(async (consulta, conexao) => {
      await consulta('CREATE SCHEMA meu')
      await consulta("ATTACH ':memory:' AS lab")
      await consulta("ATTACH ':memory:' AS ontologia")
      for (const esquema of camadasLab.keys()) await consulta(`CREATE SCHEMA ${referencia(esquema)}`)
      const esquemas = [...definicoes, ...camadas].map(({ esquema }) => esquema)
      for (const catalogo of new Set(esquemas.map(esquema => esquema.split('.')[0]))) await consulta(`ATTACH ':memory:' AS ${id(catalogo)}`)
      for (const esquema of new Set(esquemas)) await consulta(`CREATE SCHEMA ${referencia(esquema)}`)
      for (const { camada, esquema } of camadas) {
        try {
          for (const [nome, tabela] of await abrirCamada(consulta, camada)) {
            const chave = `${esquema}.${nome}`
            if (conceitos.has(chave) || tabelas.has(chave)) throw new Error('Nome repetido: ' + chave)
            await publicar(consulta, chave, `${camada.id}.${nome}`)
            tabelas.set(chave, { nome, camada, esquema, ...tabela })
          }
        } catch (erro) {
          falhas.push(`Camada ${camada.id}: ${erro.message}`)
          log(falhas.at(-1))
          camada.erro = 'Não foi possível abrir esta camada.'
        }
      }
      // A trava vem antes dos conceitos: o SQL deles também não pode alcançar nada fora da pasta.
      await consulta(`SET allowed_directories = [${[pasta, pastaLab].filter(Boolean).map(texto).join(', ')}]`)
      await consulta('SET enable_external_access = false')
      await consulta('SET lock_configuration = true')
      for (const [chave, conceito] of conceitos) {
        await montar(consulta, conexao, chave, conceito).catch(erro => { falhas.push(`Conceito ${conceito.id}: ${erro.message}`); log(falhas.at(-1)) })
      }
      for (const registro of tabelasLab(estado)) {
        await criarVisaoLab(consulta, registro)
        registrarLab(registro)
      }
    })
    await montarOntologias(ontologiasGuardadas(estado))
  } catch (erro) {
    banco.closeSync()
    throw erro
  }

  /** Os itens que um texto cita, para mostrar de onde os dados vêm sem alguém ter de escrever isso à mão. */
  function citados(itens, texto) {
    const achados = new Set()
    for (const [trecho] of texto.matchAll(CITADO)) {
      const partes = trecho.toLowerCase().split('.').map(parte => parte.trim())
      achados.add(nomes.get(partes.join('.')) ?? nomes.get(partes.slice(0, 2).join('.')))
    }
    return [...itens].filter(([chave]) => achados.has(chave))
  }
  const semTextos = sql => sql.replace(/--.*|\/\*[^]*?\*\/|'(?:[^']|'')*'/g, ' ').replaceAll('"', '')
  function origem(conceito) {
    if (!conceito.proprio) return citados(tabelas, semTextos(sqlDo(conceito)))
    const vistas = new Set()
    const bases = new Set()
    function descer(chave) {
      if (vistas.has(chave)) return
      vistas.add(chave)
      if (tabelas.has(chave)) bases.add(chave)
      else if (conceitos.has(chave)) pais(chave).forEach(descer)
    }
    descer(conceito.chaveBase)
    return [...bases].map(chave => [chave, tabelas.get(chave)])
  }

  /** De onde cada item vem: a tabela diz em `vem_de`, o conceito diz no próprio SQL. */
  function pais(chave) {
    const conceito = conceitos.get(chave)
    if (conceito?.proprio) return conceito.chaveBase ? [conceito.chaveBase] : []
    if (conceito) return citados([...conceitos, ...tabelas], semTextos(sqlDo(conceito))).map(([pai]) => pai).filter(pai => pai !== chave)
    return (tabelas.get(chave)?.vem_de ?? []).map(pai => nomes.get(pai.toLowerCase())).filter(pai => pai && pai !== chave)
  }
  const filhos = chave => [...conceitos.keys(), ...tabelas.keys()].filter(outro => pais(outro).includes(chave))

  /** Colunas da esquerda para a direita, da origem até quem usa. Cada item fica na coluna do caminho mais longo. */
  function linhagem(chave) {
    const lado = vizinhos => {
      const distancia = new Map()
      const andar = (atual, passo, caminho) => {
        for (const outro of vizinhos(atual)) {
          if (caminho.includes(outro)) continue
          distancia.set(outro, Math.max(passo, distancia.get(outro) ?? 0))
          andar(outro, passo + 1, [...caminho, outro])
        }
      }
      andar(chave, 1, [chave])
      const ordenados = [...conceitos.keys(), ...tabelas.keys()].filter(outro => distancia.has(outro))
      return Object.entries(Object.groupBy(ordenados, outro => distancia.get(outro))).sort(([a], [b]) => a - b).map(([, itens]) => itens)
    }
    return [...lado(pais).reverse(), [chave], ...lado(filhos)]
  }

  /** Conceitos e tabelas de um SQL, com a fonte de cada um. */
  function usados(texto, linguagem = 'sql') {
    // No Python o nome da tabela é justamente um texto entre aspas.
    const sql = linguagem === 'python' ? texto.replace(/#.*/g, ' ') : semTextos(texto)
    const fontes = itens => [...Map.groupBy(itens, ([, { camada }]) => camada)].map(([camada, lista]) => ({
      nome: definicao.fontes.find(fonte => fonte.camadas.includes(camada))?.nome ?? 'Lab', camada: camada.nome, tabelas: lista.length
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

  function achar(nome) {
    const chave = nomes.get(nome.toLowerCase())
    const item = conceitos.get(chave) ?? tabelas.get(chave)
    if (!item) throw new ErroDeDados(404, 'nao_encontrado', 'Este item não existe no catálogo.')
    return { chave, item }
  }

  /** Prepara uma única consulta de leitura. O erro do DuckDB volta inteiro: quem escreveu o SQL precisa dele para corrigir. */
  async function ler(conexao, sql, receber) {
    if (typeof sql !== 'string' || !sql.trim()) throw new ErroDeDados(400, 'sql_invalido', 'Escreva uma consulta para rodar.')
    try {
      const comandos = await conexao.extractStatements(sql)
      if (comandos.count !== 1) throw new ErroDeDados(400, 'sql_invalido', 'Rode uma consulta por vez.')
      const preparado = await comandos.prepare(0)
      if (preparado.statementType !== StatementType.SELECT) {
        throw new ErroDeDados(400, 'so_leitura', 'Aqui só dá para consultar. Este comando mudaria alguma coisa.')
      }
      return await receber(preparado)
    } catch (erro) {
      if (erro instanceof ErroDeDados || /^INTERRUPT/i.test(erro.message)) throw erro
      throw new ErroDeDados(400, 'sql_invalido', erro.message.replace(/^Failed to extract statements: /, '').slice(0, 2000))
    }
  }

  /** Dá aos resultados o formato das colunas e diz de quais dados eles vieram. */
  function descrever(colunas, usa) {
    const formatos = Object.assign({}, ...usa.map(({ id: chave }) => conceitos.get(chave)?.formatos))
    return { colunas: colunas.map(({ nome, tipo }) => ({ nome, tipo, ...formato(nome, formatos) })), usa }
  }

  function arvore() {
    const catalogos = new Map()
    const abrir = (esquema, dados) => {
      const [catalogo, nome] = esquema.split('.')
      if (!catalogos.has(catalogo)) catalogos.set(catalogo, new Map())
      const esquemas = catalogos.get(catalogo)
      if (!esquemas.has(nome)) esquemas.set(nome, { id: nome, descricao: '', tabelas: [] })
      return Object.assign(esquemas.get(nome), dados)
    }
    const descricoes = Object.assign({}, ...definicao.fontes.map(fonte => fonte.esquemas))
    for (const [chave, conceito] of conceitos) {
      abrir(conceito.esquema, { descricao: descricoes[conceito.esquema] ?? '' }).tabelas.push({ ...resumo([chave, conceito]), tipo: 'conceito', pendente: pendente(conceito) })
    }
    for (const { camada, esquema } of camadas) {
      abrir(esquema, { descricao: camada.descricao ?? '', ...(camada.erro && { erro: camada.erro }) })
        .tabelas.push(...[...tabelas].filter(([, tabela]) => tabela.camada === camada).map(tabela => ({ ...resumo(tabela), tipo: 'tabela', pendente: false })))
    }
    for (const { endereco } of doLab.values()) {
      const esquema = endereco.split('.').slice(0, 2).join('.')
      abrir(esquema, {}).tabelas.push({ ...resumo([endereco, tabelas.get(endereco)]), tipo: 'tabela' })
    }
    return [...catalogos].map(([catalogo, esquemas]) => ({ id: catalogo, esquemas: [...esquemas.values()] }))
  }

  function conferirColunas(colunas) {
    if (!colunas.length || colunas.some(nome => !NOME.test(nome))) {
      throw new ErroDeDados(400, 'colunas_invalidas', 'Dê nomes válidos às colunas do resultado, usando letras, números e sublinhados.')
    }
    if (new Set(colunas.map(nome => nome.toLowerCase())).size !== colunas.length) {
      throw new ErroDeDados(400, 'colunas_invalidas', 'O resultado tem colunas com nomes repetidos.')
    }
  }

  const gravarLab = (arquivo, codigo, entrada) => usarSemVez(async (consulta, conexao) => {
    const copiar = async select => (await consulta(`COPY (${select}) TO ${texto(join(pastaLab, arquivo))} (FORMAT parquet)`)).linhas[0][0]
    if (!entrada) return ler(conexao, codigo, async preparado => {
      const colunas = Array.from({ length: preparado.columnCount }, (_, i) => preparado.columnName(i))
      conferirColunas(colunas)
      const tipos = colunas.map((nome, i) => [nome, String(preparado.columnType(i))])
      const projecao = tipos.map(([nome, tipo]) => {
        // O DuckDB perde precisão nesses tipos na conversão para Parquet.
        const fisico = tipo.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'|\b(?:UHUGEINT|HUGEINT|INTERVAL|TIME_NS)\b/g, trecho =>
          /^[A-Z]/.test(trecho) ? 'VARCHAR' : trecho)
        return fisico === tipo ? id(nome) : `${id(nome)}::${fisico} AS ${id(nome)}`
      })
      const linhas = await copiar(`SELECT ${projecao.join(', ')} FROM query(${texto(codigo)})`)
      return { linhas, tipos }
    })

    const caminho = texto(join(pastaLab, entrada))
    const origem = `read_parquet(${caminho})`
    try {
      const { linhas } = await consulta(`SELECT name, num_children FROM parquet_schema(${caminho})`)
      let i = 0
      function campo() {
        const [nome, filhos] = linhas[i++]
        return { nome, filhos: Array.from({ length: filhos ?? 0 }, campo) }
      }
      conferirColunas(campo().filhos.map(({ nome }) => nome))
      const { linhas: campos } = await consulta(`DESCRIBE SELECT * FROM ${origem}`)
      const datas = campos.filter(([, tipo]) => tipo.startsWith('TIMESTAMP'))
      const meiaNoite = datas.length ? (await consulta(`SELECT ${datas.map(([nome, tipo]) => {
        const valor = tipo === 'TIMESTAMP WITH TIME ZONE' ? `(${id(nome)} AT TIME ZONE 'UTC')` : id(nome)
        return `coalesce(bool_and(${valor} = date_trunc('day', ${valor})), true)`
      }).join(', ')} FROM ${origem}`)).linhas[0] : []
      const converter = new Set(datas.filter((_, i) => meiaNoite[i]).map(([nome]) => nome))
      const colunas = campos.map(([nome, tipo]) => {
        if (!converter.has(nome)) return id(nome)
        const valor = tipo === 'TIMESTAMP WITH TIME ZONE' ? `(${id(nome)} AT TIME ZONE 'UTC')` : id(nome)
        return `${valor}::DATE AS ${id(nome)}`
      })
      return { linhas: await copiar(`SELECT ${colunas.join(', ')} FROM ${origem}`), tipos: null }
    } catch (erro) {
      if (erro instanceof ErroDeDados || /^INTERRUPT/i.test(erro.message)) throw erro
      log(erro.message)
      throw new ErroDeDados(400, 'parquet_invalido', 'Não foi possível ler a tabela Parquet que o Python devolveu.')
    }
  }, 60_000, true)

  const mudarLab = (sair, entrar, guardar) => semLeituras(async () => {
    const anteriores = sair.map(chave => doLab.get(chave.toLowerCase())).filter(Boolean)
    if (!anteriores.length && !entrar.length) return guardar()
    const mudar = (remover, criar) => usarBanco(async (consulta, conexao) => {
      await conexao.run('BEGIN')
      try {
        for (const { endereco } of remover) await conexao.run(`DROP VIEW IF EXISTS ${referencia(endereco)}`)
        for (const registro of criar) await criarVisaoLab(consulta, registro)
        await conexao.run('COMMIT')
      } catch (erro) {
        await conexao.run('ROLLBACK')
        throw erro
      }
    }, prazoMs, true)
    const registrar = (remover, criar) => {
      for (const { endereco } of remover) {
        doLab.delete(endereco.toLowerCase())
        nomes.delete(endereco.toLowerCase())
        tabelas.delete(endereco)
      }
      for (const registro of criar) registrarLab(registro)
    }
    await mudar(anteriores, entrar)
    registrar(anteriores, entrar)
    let remontou = false
    try {
      await montarOntologias(ontologias)
      remontou = true
      guardar()
    } catch (erro) {
      await mudar(entrar, anteriores)
      registrar(entrar, anteriores)
      if (remontou) await montarOntologias(ontologias)
      throw erro
    }
  })

  return {
    definicao, gravarLab, mudarLab, mudarOntologias, mostrarOntologias,
    pipelines: () => usar(async consulta => {
      const pipelines = []
      for (const { id, pipeline } of definicao.fontes) {
        if (!pipeline) continue
        const etapas = []
        for (const { id, nome, descricao, codigo, tem_arquivos, tabelas: enderecos } of pipeline.etapas) {
          const lista = []
          for (const endereco of enderecos) {
            const chave = nomes.get(endereco.toLowerCase())
            if (!tabelas.has(chave)) continue
            const { linhas: [[linhas]] } = await consulta(`SELECT count(*) FROM ${referencia(chave)}`)
            lista.push({ id: chave, nome: tabelas.get(chave).nome, linhas })
          }
          etapas.push({ id, nome, descricao, codigo, tem_arquivos, tabelas: lista })
        }
        pipelines.push({ id, nome: pipeline.nome, descricao: pipeline.descricao, ...(pipeline.execucoes && { execucoes: { pode_rodar: pipeline.execucoes.pode_rodar } }), etapas })
      }
      return pipelines
    }),
    /** O que mudou em cada arquivo, e quando: `[quando, nome, texto]`. */
    novidades: sql => usar(async (_, conexao) => {
      try {
        return await ler(conexao, `SELECT quando::VARCHAR, nome::VARCHAR, texto::VARCHAR FROM (${sql.trim().replace(/;$/, '')}\n) AS novidades WHERE quando IS NOT NULL ORDER BY quando, nome`,
          async preparado => (await preparado.runAndReadAll()).getRowsJson())
      } catch {
        throw new ErroDeDados(502, 'novidades_invalidas', 'Não foi possível ver o que cada execução trouxe.')
      }
    }),
    /** O nome que a pessoa conhece para cada caminho. `arquivo` é o pedaço do caminho que o identifica. */
    titulos: (sql, caminhos) => usar(async (_, conexao) => {
      try {
        const consulta = `SELECT caminho, min(nome::VARCHAR) FROM unnest([${caminhos.map(texto).join(', ')}]) AS lista(caminho)
          JOIN (${sql.trim().replace(/;$/, '')}\n) AS nomes ON contains(caminho, arquivo::VARCHAR) WHERE nome IS NOT NULL GROUP BY caminho`
        return await ler(conexao, consulta, async preparado => new Map((await preparado.runAndReadAll()).getRowsJson()))
      } catch {
        throw new ErroDeDados(502, 'nomes_invalidos', 'Não foi possível consultar os títulos da etapa.')
      }
    }),
    /** O que não abriu. O serviço segue com o resto. */
    falhas,

    catalogo: () => ({
      catalogos: arvore(),
      // Quem ainda não atualizou o aplicativo lê os dois campos abaixo, e `origem` e `usado_em` de cada item.
      conceitos: [...conceitos].map(([chave, conceito]) => ({ ...resumo([chave, conceito]), pendente: pendente(conceito) })),
      fontes: definicao.fontes.map(fonte => ({
        id: fonte.id, nome: fonte.nome,
        camadas: fonte.camadas.map(camada => ({
          id: camada.id, nome: camada.nome, descricao: camada.descricao ?? '', ...(camada.erro && { erro: camada.erro }),
          tabelas: [...tabelas].filter(([, tabela]) => tabela.camada === camada).map(resumo)
        }))
      }))
    }),

    item: nome => usar(async consulta => {
      const { chave, item } = achar(nome)
      if (item.proprio && item.erro) throw new ErroDeDados(422, 'conceito_indisponivel', item.erro)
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
          ...formato(nome, item.formatos),
          exemplo: amostra.linhas.find(linha => linha[i] !== null)?.[i] ?? null
        })),
        amostra: amostra.linhas,
        linhagem: await Promise.all(linhagem(chave).map(coluna => Promise.all(coluna.map(async outro => {
          const dados = conceitos.get(outro) ?? tabelas.get(outro)
          // Uma origem fora do ar não pode esconder a ligação.
          const total = outro === chave ? linhas : await consulta(`SELECT count(*) FROM ${referencia(outro)}`).then(({ linhas: [[n]] }) => n, () => null)
          return { ...resumo([outro, dados]), tipo: conceitos.has(outro) ? 'conceito' : 'tabela', linhas: total }
        }))))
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

    /** Roda uma consulta e devolve até mil linhas, prontas para mostrar. */
    consultar: sql => usarSemVez((_, conexao) => ler(conexao, sql, async preparado => {
      const comecou = performance.now()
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
      return {
        ...descrever(leitor.columnNames().map((nome, i) => ({ nome, tipo: tipos[i] })), usados(sql)),
        linhas, cortado: linhas.length < leitor.currentRowCount, ms: Math.round(performance.now() - comecou)
      }
    })),

    /** Grava todas as linhas num arquivo da pasta do laboratório: de uma consulta ou, com `entrada`, do Parquet que o Python devolveu. */
    baixar: (arquivo, formato, sql, entrada) => usarSemVez((_, conexao) =>
      ler(conexao, entrada ? `SELECT * FROM read_parquet(${texto(join(pastaLab, entrada))})` : sql, async preparado => {
        const resultado = await preparado.stream()
        const tipos = resultado.columnTypes().map(String)
        async function * blocos() {
          // No CSV o número fica como o banco escreve, com todas as casas.
          for await (const bloco of resultado.yieldRowsJson()) yield bloco.map(linha => linha.map((valor, i) => legivel(valor, formato === 'csv' ? '' : tipos[i], Infinity)))
        }
        await gravarPlanilha(join(pastaLab, arquivo), formato, { colunas: resultado.columnNames(), tipos, blocos: blocos() })
      }), PRAZO_ARQUIVO),

    /** As colunas inteiras de uma consulta, para o Python. */
    exportar: sql => usarSemVez((_, conexao) => ler(conexao, sql, async preparado => {
      const leitor = await preparado.streamAndReadUntil(LINHAS_PYTHON + 1)
      if (leitor.currentRowCount > LINHAS_PYTHON || leitor.currentRowCount * leitor.columnCount > VALORES_PYTHON) {
        throw new ErroDeDados(413, 'grande_demais', 'São linhas demais para o Python. Filtre com ailab.sql("SELECT …").')
      }
      return { nomes: leitor.columnNames(), tipos: leitor.columnTypes().map(String), valores: leitor.getColumnsJson() }
    })),

    descrever,

    /**
     * O que um modelo precisa saber para escrever o SQL de uma pergunta: tabelas, campos, regras e valores citados.
     * Nenhuma linha de dados entra aqui, só textos que se repetem, como nomes de categorias.
     */
    contexto: pergunta => usar(async consulta => {
      if (typeof pergunta !== 'string' || !pergunta.trim() || pergunta.length > 4000) throw new ErroDeDados(400, 'invalido', 'Escreva uma pergunta de até 4.000 letras.')
      const { linhas } = await consulta(`SELECT database_name || '.' || schema_name || '.' || table_name, column_name, data_type
        FROM duckdb_columns() WHERE NOT internal ORDER BY column_index`)
      const colunas = Map.groupBy(linhas, ([chave]) => chave)
      const palavras = ` ${simples(pergunta)} `
      const achados = []
      const partes = []
      for (const [chave, item] of [...conceitos, ...tabelas]) {
        if (!colunas.has(chave) && !item.proprio) continue
        const campos = []
        for (const [, campo, tipo] of (colunas.get(chave) ?? [])) {
          // Um conceito cuja fonte saiu do ar não pode derrubar a pergunta sobre os outros.
          const valores = tipo !== 'VARCHAR' ? [] : await consulta(`SELECT DISTINCT ${citar(campo)} FROM ${referencia(chave)} WHERE ${citar(campo)} IS NOT NULL LIMIT ${VALORES + 1}`)
            .then(({ linhas: distintos }) => distintos.length > VALORES ? [] : distintos.map(([valor]) => valor).filter(valor => valor.length <= 80), () => [])
          for (const valor of valores) {
            if (simples(valor).length > 2 && palavras.includes(` ${simples(valor)} `)) achados.push(`${chave}.${campo} = ${texto(valor)}`)
          }
          campos.push(`  ${campo} ${tipo}${item.campos?.[campo] ? ': ' + item.campos[campo] : ''}${valores.length && valores.length <= 10 ? ` [${valores.sort().join(' | ')}]` : ''}`)
        }
        const regra = item.decisao && `  Regra: ${item.decisao.pergunta} ${opcaoEmUso(item).nome}.`
        const contagem = [['Entra', item.entra], ['Fica de fora', item.fora?.map(motivo => motivo.texto)]].filter(([, itens]) => itens?.length).map(([nome, itens]) => `  ${nome}: ${itens.join('; ')}.`)
        const relacoes = item.proprio ? [
          ` Chave: ${nomeDoCampo(item.proprio, item.proprio.chave) ?? 'sem chave'}`,
          ...ligacoesDe(item.esquema, item.proprio).map(({ ligacao, endereco, coluna, chave }) =>
            ` Ligação ${ligacao.nome}: ${coluna} → ${endereco}.${chave}`)
        ] : []
        partes.push([`${chave}${conceitos.has(chave) ? ' (conceito)' : ''}: ${item.descricao ?? ''}`, ...contagem, regra, ...campos, ...relacoes].filter(Boolean).join('\n'))
      }
      const catalogo = partes.join('\n\n')
      if (catalogo.length > CATALOGO) throw new ErroDeDados(413, 'catalogo_grande', 'Há tabelas demais para a IA ler de uma vez.')
      return { catalogo, achados: achados.slice(0, 20) }
    }),

    async decidir(nome, opcao) {
      const chave = nomes.get(nome.toLowerCase())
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
      await usar((consulta, conexao) => montar(consulta, conexao, chave, conceito))
    },

    esperarLeituras,
    /** Espera as leituras em andamento. */
    async fechar() {
      await esperarLeituras()
      banco.closeSync()
    }
  }
}

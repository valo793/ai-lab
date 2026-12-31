import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import { ErroDeDados } from './erro.mjs'
import { PARQUET } from './python.mjs'

export const NOME = /^[a-z_][a-z0-9_]*$/i
export const ESQUEMAS = ['bronze', 'silver', 'gold']
const INTERROMPIDA = 'O serviço parou no meio.'
const invalido = mensagem => new ErroDeDados(400, 'invalido', mensagem)
const jaRoda = () => new ErroDeDados(409, 'ja_roda', 'Esta pipeline já está rodando ou na fila.')
const endereco = ({ esquema, tabela }) => `lab.${esquema}.${tabela}`
const dbLab = estado => join(estado, 'workspace.sqlite')
const tabelaRegistrada = linha => ({ ...linha, vem_de: JSON.parse(linha.vem_de), tipos: JSON.parse(linha.tipos) })

export function tabelasLab(estado) {
  if (!existsSync(dbLab(estado))) return []
  const banco = new DatabaseSync(dbLab(estado), { readOnly: true })
  try {
    if (!banco.prepare("SELECT 1 FROM sqlite_master WHERE name = 'lab_tabelas'").get()) return []
    return banco.prepare('SELECT * FROM lab_tabelas ORDER BY endereco').all().map(tabelaRegistrada)
  } finally {
    banco.close()
  }
}

function nome(valor) {
  const limpo = typeof valor === 'string' ? valor.trim() : ''
  if (!limpo || limpo.length > 120) throw invalido('O nome da pipeline precisa ter de 1 a 120 letras.')
  return limpo
}

function formatoLocal(fuso) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  })
}

function horario(valor) {
  if (valor === null) return null
  if (typeof valor?.hora !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(valor.hora)) throw invalido('A hora precisa ser válida e ter o formato HH:MM.')
  if (typeof valor.fuso !== 'string' || !valor.fuso) throw invalido('Informe um fuso horário válido.')
  try { formatoLocal(valor.fuso) } catch { throw invalido('Informe um fuso horário válido.') }
  return { hora: valor.hora, fuso: valor.fuso }
}

const MINUTO = 60_000
const DIA = 24 * 60 * MINUTO
const iso = instante => new Date(instante).toISOString()
function local(formato, instante) {
  const { year, month, day, hour, minute } = Object.fromEntries(formato.formatToParts(instante).map(({ type, value }) => [type, Number(value)]))
  return Date.UTC(year, month - 1, day, hour, minute)
}

function agenda({ hora, fuso }, agora) {
  const formato = formatoLocal(fuso)
  const hoje = Math.floor(local(formato, agora) / DIA) * DIA
  const [h, m] = hora.split(':').map(Number)
  const instante = dia => {
    const alvo = dia + (h * 60 + m) * MINUTO
    const opcoes = [alvo - DIA, alvo, alvo + DIA].map(amostra => alvo + amostra - local(formato, amostra)).sort((a, b) => a - b)
    const certo = opcoes.find(opcao => local(formato, opcao) === alvo)
    if (certo !== undefined) return certo
    // Se a hora sumiu, vale o primeiro minuto local depois dela.
    let [antes, depois] = [opcoes[0], opcoes.at(-1)]
    while (depois - antes > MINUTO) {
      const meio = Math.floor((antes + depois) / (2 * MINUTO)) * MINUTO
      if (local(formato, meio) < alvo) antes = meio
      else depois = meio
    }
    return depois
  }
  return { dia: iso(hoje).slice(0, 10), hoje: instante(hoje), amanha: () => iso(instante(hoje + DIA)) }
}

export function abrirLab({ dados, workspace, ponte, executarPython, naVez, agora = () => new Date(), log }) {
  const { banco, estado } = workspace
  const pastaLab = join(estado, 'lab')
  mkdirSync(pastaLab, { recursive: true })
  banco.exec(`
    CREATE TABLE IF NOT EXISTS lab_pipelines (
      id TEXT PRIMARY KEY, nome TEXT NOT NULL, pasta TEXT REFERENCES pastas(id) ON DELETE SET NULL,
      horario TEXT, passos TEXT NOT NULL, revisao INTEGER NOT NULL, alterado_em TEXT NOT NULL, dia TEXT, adiar TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS lab_execucoes (
      id TEXT PRIMARY KEY, pipeline TEXT NOT NULL REFERENCES lab_pipelines(id) ON DELETE CASCADE,
      fim TEXT, execucao TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS lab_execucoes_pipeline ON lab_execucoes(pipeline);
    CREATE TABLE IF NOT EXISTS lab_tabelas (
      endereco TEXT PRIMARY KEY COLLATE NOCASE, arquivo TEXT NOT NULL, vem_de TEXT NOT NULL, alterado_em TEXT NOT NULL, tipos TEXT NOT NULL
    ) STRICT;`)
  const um = (sql, ...args) => banco.prepare(sql).get(...args)
  const todos = (sql, ...args) => banco.prepare(sql).all(...args)
  const rodar = (sql, ...args) => banco.prepare(sql).run(...args)
  const transacao = acao => {
    banco.exec('BEGIN')
    try { acao(); banco.exec('COMMIT') } catch (erro) { banco.exec('ROLLBACK'); throw erro }
  }
  const apagarArquivo = arquivo => {
    try { rmSync(join(pastaLab, arquivo), { force: true }) } catch (erro) { log(erro.message) }
  }
  const registrados = new Set(todos('SELECT arquivo FROM lab_tabelas').map(({ arquivo }) => arquivo))
  for (const arquivo of readdirSync(pastaLab)) {
    if (/\.(?:parquet|csv|xlsx)$/.test(arquivo) && !registrados.has(arquivo)) apagarArquivo(arquivo)
  }

  const decodificar = linha => ({ ...linha, passos: JSON.parse(linha.passos), horario: JSON.parse(linha.horario) })
  const pipelines = () => todos('SELECT * FROM lab_pipelines ORDER BY nome COLLATE NOCASE, id').map(decodificar)
  const pipeline = id => {
    const linha = um('SELECT * FROM lab_pipelines WHERE id = ?', id)
    if (!linha) throw new ErroDeDados(404, 'nao_encontrado', 'Esta pipeline não existe mais.')
    return decodificar(linha)
  }
  const ativa = id => Boolean(um('SELECT 1 FROM lab_execucoes WHERE pipeline = ? AND fim IS NULL', id))
  const execucoes = id => todos('SELECT execucao FROM lab_execucoes WHERE pipeline = ? ORDER BY rowid DESC', id).map(({ execucao }) => JSON.parse(execucao))
  const guardar = execucao => rodar('UPDATE lab_execucoes SET fim = ?, execucao = ? WHERE id = ?', execucao.fim, JSON.stringify(execucao), execucao.id)
  const mostrar = ({ dia, adiar, ...atual }, instante = agora()) => {
    const quando = atual.horario && agenda(atual.horario, instante)
    const ultima = um('SELECT execucao FROM lab_execucoes WHERE pipeline = ? ORDER BY rowid DESC LIMIT 1', atual.id)
    return {
      ...atual, rodando: ativa(atual.id), ultima: ultima ? JSON.parse(ultima.execucao) : null,
      proxima: quando && (dia === quando.dia || adiar === quando.dia ? quando.amanha() : iso(quando.hoje))
    }
  }

  function interromper(execucao) {
    execucao.fim = iso(agora())
    execucao.situacao = 'falhou'
    let primeiro = true
    for (const passo of execucao.passos) {
      if (passo.situacao !== 'esperando' && passo.situacao !== 'rodando') continue
      Object.assign(passo, { situacao: primeiro ? 'falhou' : 'pulado', fim: execucao.fim, erro: primeiro ? INTERROMPIDA : null })
      primeiro = false
    }
    guardar(execucao)
  }
  for (const { execucao } of todos('SELECT execucao FROM lab_execucoes WHERE fim IS NULL')) interromper(JSON.parse(execucao))

  function passosDa(lista, atual) {
    if (!Array.isArray(lista) || lista.length > 30) throw invalido('Uma pipeline tem até 30 passos.')
    const outras = new Map(pipelines().filter(({ id }) => id !== atual.id).flatMap(outra => outra.passos.map(passo => [endereco(passo).toLowerCase(), outra.nome])))
    const destinos = new Set()
    const ids = new Set()
    return lista.map(entrada => {
      const { id = randomUUID(), arquivo, esquema, tabela } = entrada ?? {}
      if (typeof arquivo !== 'string' || !um('SELECT 1 FROM arquivos WHERE id = ?', arquivo)) throw invalido('O arquivo de um dos passos não existe no workspace.')
      if (!ESQUEMAS.includes(esquema)) throw invalido('O esquema precisa ser bronze, silver ou gold.')
      if (typeof tabela !== 'string' || tabela.length > 63 || !NOME.test(tabela)) throw invalido('Use um nome de tabela de até 63 letras, números ou sublinhados, sem começar com número.')
      if (entrada.id !== undefined && !atual.passos.some(passo => passo.id === id)) throw invalido('O id de um dos passos não existe nesta pipeline.')
      if (ids.has(id)) throw invalido('Há ids de passos repetidos nesta pipeline.')
      ids.add(id)
      const chave = endereco({ esquema, tabela }).toLowerCase()
      if (outras.has(chave) || destinos.has(chave)) throw new ErroDeDados(409, 'tabela_repetida', `A pipeline ${outras.get(chave) ?? atual.nome} já usa a tabela ${chave}.`)
      destinos.add(chave)
      const { nome, tipo } = workspace.arquivo(arquivo)
      return { id, arquivo, nome, tipo, esquema, tabela }
    })
  }

  const limpezas = new Set()
  function limparDepois(arquivos) {
    if (!arquivos.length) return
    const feitas = (dados.esperarLeituras?.() ?? dados.motor.esperarLeituras()).then(() => arquivos.forEach(apagarArquivo))
    limpezas.add(feitas)
    void feitas.then(() => limpezas.delete(feitas), erro => { limpezas.delete(feitas); log(erro.message) })
  }

  async function retirar(enderecos, guardarMudanca) {
    const antigas = enderecos.map(chave => um('SELECT arquivo FROM lab_tabelas WHERE endereco = ?', chave)).filter(Boolean)
    await dados.motor.mudarLab(enderecos, [], () => transacao(() => {
      for (const chave of enderecos) rodar('DELETE FROM lab_tabelas WHERE endereco = ?', chave)
      guardarMudanca()
    }))
    limparDepois(antigas.map(({ arquivo }) => arquivo))
  }

  async function gravar(passo, andamento) {
    const { texto: codigo } = workspace.arquivo(passo.arquivo)
    const chave = endereco(passo)
    const arquivo = `${passo.esquema}.${passo.tabela}.${randomUUID()}.parquet`
    let entrada, publicado
    try {
      let motor = dados.motor
      const vem_de = motor.usados(codigo, passo.tipo).map(({ id }) => id)
      if (passo.tipo === 'python') {
        const { resultado } = await executarPython(codigo, true)
        andamento.saida = Array.from(resultado.saida).slice(0, 2000).join('')
        if (resultado.erro) throw invalido(resultado.erro)
        if (typeof resultado.parquet !== 'string') throw invalido('Atualize a ponte na máquina da fonte.')
        const parquet = Buffer.from(resultado.parquet, 'base64')
        if (parquet.length > PARQUET) throw invalido('A tabela Python passou de 24 MiB de Parquet.')
        entrada = `entrada.${randomUUID()}.parquet`
        writeFileSync(join(pastaLab, entrada), parquet, { flag: 'wx' })
        motor = dados.motor
      }
      const { linhas, tipos } = await motor.gravarLab(arquivo, codigo, entrada)
      await naVez(async () => {
        const anterior = um('SELECT arquivo FROM lab_tabelas WHERE endereco = ?', chave)
        const tabela = { endereco: chave, arquivo, vem_de, tipos, alterado_em: iso(agora()) }
        await dados.motor.mudarLab([chave], [tabela], () => {
          rodar('INSERT OR REPLACE INTO lab_tabelas VALUES (?, ?, ?, ?, ?)', chave, arquivo, JSON.stringify(vem_de), tabela.alterado_em, JSON.stringify(tipos))
        })
        publicado = true
        if (anterior) limparDepois([anterior.arquivo])
      })
      return linhas
    } finally {
      if (entrada) apagarArquivo(entrada)
      if (!publicado) apagarArquivo(arquivo)
    }
  }

  let fechando = false
  let fila = Promise.resolve()
  async function executar(passos, execucao) {
    for (const [i, passo] of execucao.passos.entries()) {
      if (fechando) return interromper(execucao)
      Object.assign(passo, { situacao: 'rodando', inicio: iso(agora()) })
      guardar(execucao)
      try {
        await ponte.atualizar()
        if (fechando) return interromper(execucao)
        passo.linhas = await gravar(passos[i], passo)
        passo.situacao = 'certo'
      } catch (erro) {
        if (fechando) return interromper(execucao)
        if (!(erro instanceof ErroDeDados)) log(erro)
        Object.assign(passo, { situacao: 'falhou', erro: erro instanceof ErroDeDados ? erro.message : 'O passo falhou.' })
        for (const depois of execucao.passos.slice(i + 1)) depois.situacao = 'pulado'
      }
      passo.fim = iso(agora())
      guardar(execucao)
      if (passo.situacao === 'falhou') break
    }
    execucao.situacao = execucao.passos.every(passo => passo.situacao === 'certo') ? 'certo' : 'falhou'
    execucao.fim = iso(agora())
    guardar(execucao)
  }

  function enfileirar(atual, origem, instante, dia = null) {
    if (fechando || ativa(atual.id)) throw jaRoda()
    if (!atual.passos.length) throw invalido('Adicione pelo menos um passo antes de rodar.')
    const id = randomUUID()
    const execucao = {
      id, inicio: iso(instante), fim: null, situacao: 'rodando', origem,
      passos: atual.passos.map(passo => ({
        passo: passo.id, nome: passo.nome, tabela: endereco(passo), situacao: 'esperando', inicio: null, fim: null, linhas: null, erro: null, saida: null
      }))
    }
    transacao(() => {
      rodar('INSERT INTO lab_execucoes VALUES (?, ?, NULL, ?)', id, atual.id, JSON.stringify(execucao))
      rodar('DELETE FROM lab_execucoes WHERE pipeline = ? AND rowid NOT IN (SELECT rowid FROM lab_execucoes WHERE pipeline = ? ORDER BY rowid DESC LIMIT 100)', atual.id, atual.id)
      if (dia) rodar('UPDATE lab_pipelines SET dia = ? WHERE id = ?', dia, atual.id)
    })
    fila = fila.then(async () => { await setImmediate(); await executar(atual.passos, execucao) }).catch(erro => {
      log(erro)
      try { interromper(execucao) } catch (falha) { log(falha) }
    })
    return { id }
  }

  const agendar = (instante = agora()) => naVez(() => {
    if (fechando) return
    for (const atual of pipelines()) {
      if (!atual.horario || !atual.passos.length || ativa(atual.id)) continue
      const { dia, hoje } = agenda(atual.horario, instante)
      if (atual.dia !== dia && atual.adiar !== dia && instante >= hoje) enfileirar(atual, 'horario', instante, dia)
    }
  })
  const conferirAgenda = () => { void agendar().catch(log) }
  const relogio = setInterval(conferirAgenda, 30_000)
  relogio.unref()
  conferirAgenda()

  return {
    listar: () => pipelines().map(atual => mostrar(atual)),
    criar: corpo => naVez(() => {
      const novo = nome(corpo.nome)
      const id = randomUUID()
      transacao(() => {
        const pasta = workspace.criarPasta({ nome: novo }).id
        rodar('INSERT INTO lab_pipelines VALUES (?, ?, ?, NULL, ?, 1, ?, NULL, NULL)', id, novo, pasta, '[]', iso(agora()))
      })
      return mostrar(pipeline(id))
    }),
    salvar: (id, corpo) => naVez(async () => {
      const atual = pipeline(id)
      if (corpo.revisao !== atual.revisao) throw new ErroDeDados(409, 'conflito', 'Esta pipeline mudou em outra janela. Abra de novo para continuar.')
      if (corpo.passos !== undefined && ativa(id)) throw jaRoda()
      const instante = agora()
      const novo = corpo.nome === undefined ? atual.nome : nome(corpo.nome)
      const hora = corpo.horario === undefined ? atual.horario : horario(corpo.horario)
      const passos = corpo.passos === undefined ? atual.passos : passosDa(corpo.passos, { ...atual, nome: novo })
      const ficam = new Map(passos.map(passo => [endereco(passo).toLowerCase(), passo.id]))
      const saem = atual.passos.filter(passo => ficam.get(endereco(passo).toLowerCase()) !== passo.id).map(endereco)
      let adiar = atual.adiar
      if (JSON.stringify(hora) !== JSON.stringify(atual.horario)) {
        const quando = hora && agenda(hora, instante)
        adiar = quando && instante > quando.hoje ? quando.dia : null
      }
      await retirar(saem, () => rodar('UPDATE lab_pipelines SET nome = ?, horario = ?, passos = ?, revisao = revisao + 1, alterado_em = ?, adiar = ? WHERE id = ?',
        novo, JSON.stringify(hora), JSON.stringify(passos), iso(instante), adiar, id))
      return mostrar(pipeline(id), instante)
    }),
    apagar: id => naVez(async () => {
      const atual = pipeline(id)
      if (ativa(id)) throw jaRoda()
      await retirar(atual.passos.map(endereco), () => rodar('DELETE FROM lab_pipelines WHERE id = ?', id))
      return { id }
    }),
    apagarArquivo: id => naVez(() => {
      const atual = pipelines().find(({ passos }) => passos.some(passo => passo.arquivo === id))
      if (atual) throw new ErroDeDados(409, 'em_uso', `Este arquivo é um passo da pipeline ${atual.nome}. Tire o passo antes de apagar.`)
      return workspace.apagarArquivo(id)
    }),
    rodar: id => naVez(() => enfileirar(pipeline(id), 'pedido', agora())),
    execucoes: id => { pipeline(id); return execucoes(id) },
    agendar,
    async fechar() {
      fechando = true
      clearInterval(relogio)
      await fila
      await Promise.allSettled(limpezas)
    }
  }
}

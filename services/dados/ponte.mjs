import { randomUUID } from 'node:crypto'
import { ErroDeDados } from './erro.mjs'
import { consultarPython, fimValido, pythonDemorou, pythonFalhou } from './python.mjs'

const semPonte = () => new ErroDeDados(503, 'ponte_desligada', 'A ligação com a máquina da automação não está no ar agora.')
const semPrazo = () => new ErroDeDados(504, 'ponte_atrasada', 'A origem demorou demais para responder.')

/** A ponte liga ao serviço e espera pedidos de leitura ou de arquivo. */
export function abrirPonte(conferida, { espera = 25_000, limite = 15_000, validade = 2_000, paciencia = 60_000 } = {}) {
  // A validade evita repetir a leitura da fonte para cada pedido de uma tela.
  const pontes = new Map()
  const codigos = new Map()
  const terminar = ponte => { ponte.leitura?.fim(); delete ponte.leitura }
  const falharArquivos = ponte => { for (const arquivo of ponte.arquivos.splice(0)) arquivo.falhar(semPonte()) }

  function soltar(fonte, ponte) {
    if (pontes.get(fonte) === ponte) pontes.delete(fonte)
    clearTimeout(ponte.inativa)
    terminar(ponte)
    falharArquivos(ponte)
    ponte.python?.falhar(semPonte())
  }

  function acordar(ponte) {
    if (!ponte.chamar) return
    if (ponte.leitura && !ponte.leitura.comecou) return ponte.chamar({ ler: true })
    const arquivo = ponte.arquivos[0]
    if (arquivo && !arquivo.enviado) {
      arquivo.enviado = true
      if (arquivo.buscar) {
        ponte.arquivos.shift()
        arquivo.entregar()
      }
      ponte.chamar({ ler: false, pedido: arquivo.pedido })
    }
  }

  function pedir(ponte) {
    if (!ponte.leitura) {
      const { promise: pronta, resolve: fim } = Promise.withResolvers()
      ponte.leitura = { pronta, fim }
      acordar(ponte)
    }
    return ponte.leitura
  }

  async function atualizar(fonte, ponte) {
    if (Date.now() - Date.parse(conferida(fonte) ?? 0) < validade) return
    const leitura = pedir(ponte)
    // Quem já esperou o limite uma vez deixa os próximos seguirem.
    if (leitura.atrasada) return
    let relogio
    const demorou = new Promise(pronto => { relogio = setTimeout(pronto, limite, true) })
    if (await Promise.race([leitura.pronta, demorou])) {
      leitura.atrasada = true
      if (!leitura.comecou && ponte.leitura === leitura) {
        if (ponte.arquivos.length) terminar(ponte)
        else soltar(fonte, ponte)
      }
    }
    clearTimeout(relogio)
  }

  async function solicitar(ponte, pedido, buscar) {
    const { promise, resolve: pronto, reject: falhar } = Promise.withResolvers()
    const arquivo = { pedido, pronto, falhar, buscar }
    let relogio = setTimeout(() => falhar(semPrazo()), limite)
    if (buscar) {
      ponte.python = arquivo
      arquivo.entregar = () => {
        codigos.set(pedido.id, arquivo)
        clearTimeout(relogio)
        relogio = setTimeout(() => falhar(pythonDemorou(130)), 130_000)
      }
    }
    ponte.arquivos.push(arquivo)
    acordar(ponte)
    try { return await promise } finally {
      clearTimeout(relogio)
      if (buscar) {
        codigos.delete(pedido.id)
        delete ponte.python
      }
      const i = ponte.arquivos.indexOf(arquivo)
      if (i !== -1) ponte.arquivos.splice(i, 1)
      acordar(ponte)
    }
  }
  return {
    ligada(fonte) { const ponte = pontes.get(fonte); return Boolean(ponte && !ponte.desligada) },
    esperar(fonte, conexao) {
      let ponte = pontes.get(fonte)
      if (!ponte) pontes.set(fonte, ponte = { arquivos: [] })
      delete ponte.desligada
      ponte.chamar?.({ ler: false })
      clearTimeout(ponte.inativa)
      ponte.inativa = setTimeout(() => soltar(fonte, ponte), espera + limite).unref()
      // Se voltou para atender um arquivo, ainda pode entregar a leitura.
      if (ponte.leitura?.comecou && !ponte.arquivos.length && (ponte.pediuLeitura || ponte.leitura.atrasada)) terminar(ponte)
      return new Promise(pronto => {
        const limpar = () => {
          clearTimeout(relogio)
          conexao.off('close', saiu)
          delete ponte.chamar
        }
        const chamar = resposta => {
          limpar()
          if (resposta.ler) ponte.leitura.comecou = ponte.pediuLeitura = true
          if (resposta.pedido) ponte.pediuLeitura = false
          pronto(resposta)
        }
        const saiu = () => {
          chamar({ ler: false })
          soltar(fonte, ponte)
        }
        const relogio = setTimeout(chamar, espera, { ler: false })
        conexao.once('close', saiu)
        ponte.chamar = chamar
        acordar(ponte)
      })
    },
    entregue(fonte) { const ponte = pontes.get(fonte); if (ponte) terminar(ponte) },
    async arquivo(fonte, acao, etapa, caminho) {
      const ponte = pontes.get(fonte)
      if (!ponte) throw semPonte()
      return solicitar(ponte, { id: randomUUID(), acao, etapa, caminho })
    },
    async python(fonte, codigo, buscar, tabelas = [], gravar = false) {
      const ponte = pontes.get(fonte)
      if (!ponte || ponte.desligada) throw semPonte()
      // Um código por vez: os outros esperam a sua vez, na ordem em que chegaram.
      const anterior = Promise.resolve(ponte.vez)
      const { promise: acabou, resolve: acabar } = Promise.withResolvers()
      ponte.vez = anterior.then(() => acabou)
      let relogio
      const demorou = new Promise(pronto => { relogio = setTimeout(pronto, paciencia, true) })
      try {
        if (await Promise.race([anterior, demorou])) throw new ErroDeDados(429, 'ocupado', 'Outro código ainda está rodando. Tente de novo daqui a pouco.')
        if (pontes.get(fonte) !== ponte || ponte.desligada) throw semPonte()
        return await solicitar(ponte, { id: randomUUID(), acao: 'python', codigo, tabelas, ...(gravar && { gravar }) }, buscar)
      } finally {
        clearTimeout(relogio)
        acabar()
      }
    },
    consulta(fonte, id, { consulta }, log) {
      const codigo = codigos.get(id)
      if (!codigo || pontes.get(fonte)?.python !== codigo) throw new ErroDeDados(404, 'nao_encontrado', 'Este código Python não está rodando nesta fonte.')
      return consultarPython(codigo.buscar, consulta, log)
    },
    gravando(fonte, id) {
      const codigo = codigos.get(id)
      return Boolean(codigo?.pedido.gravar && pontes.get(fonte)?.python === codigo)
    },
    respondeu(fonte, id, corpo) {
      const codigo = codigos.get(id)
      if (codigo && pontes.get(fonte)?.python === codigo) {
        if (corpo.erro === 'demorou') codigo.falhar(pythonDemorou())
        else if (corpo.erro || !fimValido(corpo.fim, codigo.pedido.gravar)) codigo.falhar(pythonFalhou())
        else codigo.pronto(corpo.fim)
      }
      const arquivo = pontes.get(fonte)?.arquivos[0]
      if (arquivo?.enviado && arquivo.pedido.id === id) arquivo.pronto(corpo)
      return { recebido: true }
    },
    /** Devolve o momento a partir do qual uma leitura conta como de agora. */
    async atualizar() {
      const desde = Date.now() - validade
      await Promise.all([...pontes].map(([fonte, ponte]) => atualizar(fonte, ponte)))
      return desde
    },
    fechar() {
      for (const ponte of pontes.values()) {
        ponte.desligada = true
        terminar(ponte)
        ponte.chamar?.({ ler: false })
        falharArquivos(ponte)
        ponte.python?.falhar(semPonte())
      }
    }
  }
}

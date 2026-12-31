import { randomUUID } from 'node:crypto'
import { ErroDeDados } from './erro.mjs'

const semPonte = () => new ErroDeDados(503, 'ponte_desligada', 'A ponte desta fonte não está conectada.')
const semPrazo = () => new ErroDeDados(504, 'ponte_atrasada', 'A ponte demorou demais para responder ao pedido de arquivo.')

/** A ponte liga ao serviço e espera pedidos de leitura ou de arquivo. */
export function abrirPonte(conferida, { espera = 25_000, limite = 15_000, validade = 2_000 } = {}) {
  // A validade evita repetir a leitura da fonte para cada pedido de uma tela.
  const pontes = new Map()
  const terminar = ponte => { ponte.leitura?.fim(); delete ponte.leitura }
  const falharArquivos = ponte => { for (const arquivo of ponte.arquivos.splice(0)) arquivo.falhar(semPonte()) }

  function soltar(fonte, ponte) {
    if (pontes.get(fonte) === ponte) pontes.delete(fonte)
    clearTimeout(ponte.inativa)
    terminar(ponte)
    falharArquivos(ponte)
  }

  function acordar(ponte) {
    if (!ponte.chamar) return
    if (ponte.leitura && !ponte.leitura.comecou) return ponte.chamar({ ler: true })
    const arquivo = ponte.arquivos[0]
    if (arquivo && !arquivo.enviado) {
      arquivo.enviado = true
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

  return {
    esperar(fonte, conexao) {
      let ponte = pontes.get(fonte)
      if (!ponte) pontes.set(fonte, ponte = { arquivos: [] })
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
      const { promise, resolve: pronto, reject: falhar } = Promise.withResolvers()
      const pedido = { id: randomUUID(), acao, etapa, caminho }
      const arquivo = { pedido, pronto, falhar }
      ponte.arquivos.push(arquivo)
      const relogio = setTimeout(() => falhar(semPrazo()), limite)
      acordar(ponte)
      try { return await promise } finally {
        clearTimeout(relogio)
        const i = ponte.arquivos.indexOf(arquivo)
        if (i !== -1) ponte.arquivos.splice(i, 1)
        acordar(ponte)
      }
    },
    respondeu(fonte, id, corpo) {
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
        terminar(ponte)
        ponte.chamar?.({ ler: false })
        falharArquivos(ponte)
      }
    }
  }
}

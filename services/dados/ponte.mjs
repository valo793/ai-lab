/**
 * A ponte roda ao lado da fonte e é ela que liga para cá: fica esperando em `GET /v1/ponte/<fonte>`.
 * Quando alguém vai ler, o serviço a acorda e aguarda a entrega. Assim ele mostra a fonte de agora sem precisar alcançá-la.
 */
export function abrirPonte(conferida, { espera = 25_000, limite = 15_000, validade = 2_000 } = {}) {
  // Abrir uma tela faz vários pedidos seguidos: a validade só evita ler a fonte inteira para cada um deles.
  /** fonte -> `chamar` acorda a ponte que está esperando; `leitura` é o pedido ainda sem entrega. */
  const pontes = new Map()

  const terminar = ponte => { ponte.leitura?.fim(); delete ponte.leitura }

  function pedir(ponte) {
    if (!ponte.leitura) {
      const { promise: pronta, resolve: fim } = Promise.withResolvers()
      ponte.leitura = { pronta, fim }
      ponte.chamar?.(true)
    }
    return ponte.leitura
  }

  async function atualizar(fonte, ponte) {
    if (Date.now() - Date.parse(conferida(fonte) ?? 0) < validade) return
    const leitura = pedir(ponte)
    // Quem já esperou o limite uma vez não faz os próximos esperarem de novo pela mesma leitura.
    if (leitura.atrasada) return
    let relogio
    const demorou = new Promise(pronto => { relogio = setTimeout(pronto, limite, true) })
    if (await Promise.race([leitura.pronta, demorou])) {
      leitura.atrasada = true
      if (!leitura.comecou) pontes.delete(fonte)
    }
    clearTimeout(relogio)
  }

  return {
    /** A resposta da ponte: `ler` diz se é para ler agora ou só voltar a esperar. */
    esperar(fonte, conexao) {
      const ponte = pontes.get(fonte) ?? {}
      pontes.set(fonte, ponte)
      ponte.chamar?.(false)
      // Voltar a esperar encerra a leitura anterior, tenha ela dado certo ou não.
      if (ponte.leitura?.comecou) terminar(ponte)
      return new Promise(pronto => {
        const chamar = ler => {
          clearTimeout(relogio)
          conexao.off('close', saiu)
          if (ponte.chamar === chamar) delete ponte.chamar
          if (ler) ponte.leitura.comecou = true
          pronto({ ler })
        }
        const saiu = () => { chamar(false); if (pontes.get(fonte) === ponte) pontes.delete(fonte) }
        const relogio = setTimeout(chamar, espera, false)
        conexao.once('close', saiu)
        ponte.chamar = chamar
        if (ponte.leitura) chamar(true)
      })
    },
    entregue(fonte) { const ponte = pontes.get(fonte); if (ponte) terminar(ponte) },
    /** Espera a leitura de agora de cada fonte com ponte. Devolve o momento a partir do qual uma leitura conta como de agora. */
    async atualizar() {
      const desde = Date.now() - validade
      await Promise.all([...pontes].map(([fonte, ponte]) => atualizar(fonte, ponte)))
      return desde
    },
    fechar() { for (const ponte of pontes.values()) { terminar(ponte); ponte.chamar?.(false) } }
  }
}

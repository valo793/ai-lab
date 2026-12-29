/**
 * Cache com validade e tamanho máximo.
 * - Cheio, descarta o item usado há mais tempo. Ler e regravar contam como uso.
 * - Um item deixa de valer quando passam exatamente `validade` ms desde a última gravação. Ler não renova a validade.
 */
export class Cache {
  #itens = new Map()

  constructor({ maximo, validade, agora = Date.now }) {
    this.maximo = maximo
    this.validade = validade
    this.agora = agora
  }

  get tamanho() { return this.#itens.size }

  guardar(chave, valor) {
    this.#itens.delete(chave)
    if (this.#itens.size >= this.maximo) this.#itens.delete(this.#itens.keys().next().value)
    this.#itens.set(chave, { valor, expira: this.agora() + this.validade })
  }

  ler(chave) {
    const item = this.#itens.get(chave)
    if (!item) return undefined
    this.#itens.delete(chave)
    if (item.expira <= this.agora()) return undefined
    this.#itens.set(chave, item)
    return item.valor
  }
}

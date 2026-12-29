/** Lê linhas "nome;quantidade;preço em reais" e devolve itens com preço em centavos. */
export function ler(texto) {
  return texto.trim().split('\n').map((linha, i) => {
    const [nome, quantidade, preco] = linha.split(';').map(parte => parte.trim())
    const item = { nome, quantidade: Number(quantidade), centavos: Math.round(Number(preco) * 100) }
    if (!nome || !Number.isInteger(item.quantidade) || item.quantidade < 1 || !(item.centavos >= 0)) throw new Error(`linha ${i + 1} inválida`)
    return item
  })
}

export function ler(texto) {
  return texto.trim().split('\n').map((linha, i) => {
    const [nome, quantidade, preco, desconto] = linha.split(';').map(parte => parte.trim())
    const item = { nome, quantidade: Number(quantidade), centavos: Math.round(Number(preco) * 100), desconto: Number(desconto || 0) }
    if (!nome || !Number.isInteger(item.quantidade) || item.quantidade < 1 || !(item.centavos >= 0)
      || !Number.isInteger(item.desconto) || item.desconto < 0 || item.desconto > 100) throw new Error(`linha ${i + 1} inválida`)
    return item
  })
}

export function somar(itens) {
  let bruto = 0
  let imposto = 0
  for (const item of itens) {
    if (item.cancelado) continue
    const valor = item.quantidade * item.centavos
    bruto += valor
    imposto += Math.round(valor * (item.aliquota ?? 0.1))
  }
  return { bruto, imposto }
}

export function resumoDevolucoes(itens) {
  let bruto = 0
  let imposto = 0
  for (const item of itens) {
    if (item.cancelado) continue
    const valor = item.quantidade * item.centavos
    bruto += valor
    imposto += Math.round(valor * (item.aliquota ?? 0.1))
  }
  const total = bruto + imposto - Math.round(bruto * 0.05)
  return `Devoluções: ${(total / 100).toFixed(2)} (imposto ${(imposto / 100).toFixed(2)})`
}

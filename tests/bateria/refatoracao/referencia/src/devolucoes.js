import { somar } from './calculo.js'

export function resumoDevolucoes(itens) {
  const { bruto, imposto } = somar(itens)
  const total = bruto + imposto - Math.round(bruto * 0.05)
  return `Devoluções: ${(total / 100).toFixed(2)} (imposto ${(imposto / 100).toFixed(2)})`
}

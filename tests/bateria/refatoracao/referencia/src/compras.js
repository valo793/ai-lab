import { somar } from './calculo.js'

export function resumoCompras(itens) {
  const { bruto, imposto } = somar(itens)
  const total = bruto + imposto + 500
  return `Compras: ${(total / 100).toFixed(2)} (imposto ${(imposto / 100).toFixed(2)})`
}

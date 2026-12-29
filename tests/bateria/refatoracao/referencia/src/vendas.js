import { somar } from './calculo.js'

export function resumoVendas(itens) {
  const { bruto, imposto } = somar(itens)
  const total = bruto + imposto
  return `Vendas: ${(total / 100).toFixed(2)} (imposto ${(imposto / 100).toFixed(2)})`
}

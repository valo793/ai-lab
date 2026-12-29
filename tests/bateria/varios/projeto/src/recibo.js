import { total, totalDoItem } from './total.js'

const reais = centavos => `R$ ${(centavos / 100).toFixed(2)}`

export function recibo(itens) {
  const linhas = itens.map(item => `${item.quantidade}x ${item.nome}: ${reais(totalDoItem(item))}`)
  return [...linhas, `Total: ${reais(total(itens))}`].join('\n')
}

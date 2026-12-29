import { economia, total, totalDoItem } from './total.js'

const reais = centavos => `R$ ${(centavos / 100).toFixed(2)}`

export function recibo(itens) {
  const linhas = itens.map(item => `${item.quantidade}x ${item.nome}${item.desconto ? ` (-${item.desconto}%)` : ''}: ${reais(totalDoItem(item))}`)
  linhas.push(`Total: ${reais(total(itens))}`)
  if (economia(itens) > 0) linhas.push(`Economia: ${reais(economia(itens))}`)
  return linhas.join('\n')
}

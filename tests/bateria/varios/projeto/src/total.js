export function totalDoItem(item) {
  return item.quantidade * item.centavos
}

export function total(itens) {
  return itens.reduce((soma, item) => soma + totalDoItem(item), 0)
}

import { calcularDesconto } from './desconto.js';

export function total(itens) {
  const subtotal = itens.reduce((soma, item) => soma + item.preco * item.quantidade, 0);
  return subtotal - calcularDesconto(subtotal);
}

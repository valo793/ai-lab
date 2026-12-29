const MINIMO = 10000;

export function calcularDesconto(subtotal) {
  if (subtotal > MINIMO) {
    return Math.round(subtotal * 0.1);
  }
  return 0;
}

// Converte valores brasileiros ("1.234,56", "-10,00", "R$ 5,90") em centavos inteiros.
export function paraCentavos(texto) {
  return parseFloat(texto.replace('.', '').replace(',', '.')) * 100
}

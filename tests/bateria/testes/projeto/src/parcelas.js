/**
 * Divide um valor em centavos em parcelas que somam exatamente o valor.
 * A sobra vai de 1 em 1 centavo para as primeiras parcelas.
 * Lança RangeError se centavos não for inteiro positivo ou se vezes não for inteiro de 1 a 24.
 */
export function parcelar(centavos, vezes) {
  if (!Number.isInteger(centavos) || centavos <= 0) throw new RangeError('valor inválido')
  if (!Number.isInteger(vezes) || vezes < 1 || vezes > 24) throw new RangeError('parcelas inválidas')
  const base = Math.floor(centavos / vezes)
  const sobra = centavos % vezes
  return Array.from({ length: vezes }, (_, i) => base + (i < sobra ? 1 : 0))
}

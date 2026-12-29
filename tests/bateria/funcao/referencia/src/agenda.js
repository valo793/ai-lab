import { minutos, texto } from './horarios.js'

/** Diz se duas reuniões { inicio, fim } se sobrepõem. Encostar (uma termina quando a outra começa) não é sobrepor. */
export function sobrepoe(a, b) {
  return minutos(a.inicio) < minutos(b.fim) && minutos(b.inicio) < minutos(a.fim)
}

export function livres(reunioes, { inicio, fim, minimo = 1 }) {
  const ocupadas = reunioes.map(r => [minutos(r.inicio), minutos(r.fim)]).sort((a, b) => a[0] - b[0])
  if (ocupadas.some(([de, ate]) => ate <= de)) throw new RangeError('fim antes do início')
  const saida = []
  let livre = minutos(inicio)
  const ultimo = minutos(fim)
  for (const [de, ate] of [...ocupadas, [ultimo, ultimo]]) {
    const limite = Math.min(de, ultimo)
    if (limite - livre >= minimo) saida.push({ inicio: texto(livre), fim: texto(limite) })
    livre = Math.max(livre, ate)
  }
  return saida
}

import { minutos, texto } from './horarios.js'

/** Diz se duas reuniões { inicio, fim } se sobrepõem. Encostar (uma termina quando a outra começa) não é sobrepor. */
export function sobrepoe(a, b) {
  return minutos(a.inicio) < minutos(b.fim) && minutos(b.inicio) < minutos(a.fim)
}

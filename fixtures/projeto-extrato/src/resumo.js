import { lerCsv } from './csv.js'
import { paraCentavos } from './valor.js'

// Soma os lançamentos por mês (AAAA-MM), do mais antigo para o mais novo.
// Cada item: { mes, entradas, saidas, saldo }, em centavos. "saidas" é positivo.
export function resumoMensal(texto) {
  const meses = {}
  for (const { data, valor } of lerCsv(texto)) {
    const [, mes, ano] = data.split('/')
    const chave = `${mes}-${ano}`
    const centavos = paraCentavos(valor)
    meses[chave] ??= { mes: chave, entradas: 0, saidas: 0, saldo: 0 }
    meses[chave].entradas += centavos
    meses[chave].saldo += centavos
  }
  return Object.values(meses)
}

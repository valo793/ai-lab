import { ler } from './ler.js'
import { recibo } from './recibo.js'

export const gerar = texto => recibo(ler(texto))

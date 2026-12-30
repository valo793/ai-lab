import type { DataField, DataValue } from './contract'

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
const decimal = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 4 })
const whole = new Intl.NumberFormat('pt-BR')
const longDay = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

export const count = (total: number, one: string, many: string) => `${whole.format(total)} ${total === 1 ? one : many}`
type Kind = Pick<DataField, 'tipo' | 'formato'>
export const isNumber = (field: Kind) => /INT|DOUBLE|FLOAT|DECIMAL/.test(field.tipo)

export function period({ de, ate }: { de: string; ate: string }) {
  const [first, last] = [de, ate].map(day => longDay.format(new Date(day)).replace(/^1 /, '1º '))
  return first === last ? `em ${first}` : `entre ${first} e ${last}`
}

/** Whole numbers keep no separator: most are years, months and identifiers. */
export function show(value: DataValue, field: Kind) {
  if (value === null) return null
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não'
  if (field.formato === 'reais') return money.format(Number(value))
  const day = typeof value === 'string' && /^(?:DATE|TIMESTAMP)/.test(field.tipo) && /^(\d{4})-(\d\d)-(\d\d)(?: (\d\d:\d\d))?/.exec(value)
  if (day) return `${day[3]}/${day[2]}/${day[1]}${day[4] ? ` ${day[4]}` : ''}`
  if (isNumber(field)) return Number.isInteger(Number(value)) ? String(value) : decimal.format(Number(value))
  return String(value)
}

export function typeName({ tipo }: DataField) {
  if (/^TIMESTAMP/.test(tipo)) return 'Data e hora'
  if (tipo === 'DATE') return 'Data'
  if (tipo === 'BOOLEAN') return 'Sim ou não'
  if (tipo === 'VARCHAR') return 'Texto'
  return isNumber({ tipo }) ? 'Número' : tipo
}

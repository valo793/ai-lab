import type { DataValue } from '../data/contract'
import { isNumber, show } from '../data/format'
import type { QueryResult, ResultColumn } from './contract'

const months = 'jan fev mar abr mai jun jul ago set out nov dez'.split(' ')
const calendar = /^(?:ano|m[eê]s|dia|semana|trimestre|id|year|month|day)$/i
const isTime = (column: ResultColumn) => /^(?:DATE|TIMESTAMP)/.test(column.tipo)
const compact = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 })
export const short = (value: number) => compact.format(value).replace(/\s/g, ' ')

export interface Point { label: string; value: number; text: string }
export interface ChartModel { kind: 'columns' | 'line' | 'bars'; points: Point[]; ticks: number[]; hidden: number; /** Rows with the same name became one, added up. */ summed: boolean; x: ResultColumn; y: ResultColumn }

/** Money first, then any measure; the calendar and identifiers only as a last resort. */
export function axes({ colunas }: Pick<QueryResult, 'colunas'>, wanted?: { x: string; y: string }) {
  const numbers = colunas.filter(isNumber)
  const y = numbers.find(column => column.nome === wanted?.y) ?? numbers.find(column => column.formato) ??
    numbers.find(column => !calendar.test(column.nome)) ?? numbers.at(-1)
  const rest = colunas.filter(column => column !== y)
  const x = rest.find(column => column.nome === wanted?.x) ?? rest.find(column => !isNumber(column)) ?? rest.find(column => calendar.test(column.nome)) ?? rest[0]
  return x && y ? { x, y } : undefined
}

export function scale(low: number, high: number) {
  const span = high - low || Math.abs(high) || 1
  const rough = span / 4
  const power = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 5, 10].map(size => size * power).find(size => size >= rough)!
  const first = Math.floor(low / step + 1e-9)
  const last = Math.max(first + 1, Math.ceil(high / step - 1e-9))
  return Array.from({ length: last - first + 1 }, (_, at) => Number(((first + at) * step).toPrecision(12)))
}

function name(value: DataValue, column: ResultColumn) {
  if (/^m[eê]s$/i.test(column.nome) && Number.isInteger(value) && months[Number(value) - 1]) return months[Number(value) - 1]
  return show(value, column) || 'vazio'
}

export function model(result: QueryResult, wanted?: { x: string; y: string }): ChartModel | undefined {
  const chosen = axes(result, wanted)
  if (!chosen) return
  const [atX, atY] = [result.colunas.indexOf(chosen.x), result.colunas.indexOf(chosen.y)]
  const rows = result.linhas.filter(row => row[atY] !== null && Number.isFinite(Number(row[atY])))
  if (!rows.length) return
  const totals = new Map<DataValue, number>()
  for (const row of rows) totals.set(row[atX], (totals.get(row[atX]) ?? 0) + Number(row[atY]))
  const summed = totals.size < rows.length
  const ordered = isTime(chosen.x) || isNumber(chosen.x)
  const pairs = [...totals]
  // Without repeats the order is the one the query asked for.
  if (summed) pairs.sort(([a, first], [b, second]) => !ordered ? second - first : isNumber(chosen.x) ? Number(a) - Number(b) : String(a).localeCompare(String(b)))
  const all = pairs.map(([key, value]) => ({ label: name(key, chosen.x), value, text: show(value, chosen.y)! }))
  const kind = !ordered ? 'bars' : all.length > 31 ? 'line' : 'columns'
  const points = kind === 'bars' ? all.slice(0, 20) : all
  const values = points.map(point => point.value)
  const [low, high] = [Math.min(...values), Math.max(...values)]
  return { ...chosen, kind, points, summed, hidden: all.length - points.length, ticks: kind === 'line' ? scale(low, high) : scale(Math.min(0, low), Math.max(0, high)) }
}

/** Two columns with a few rows read better as a drawing. */
export const drawn = (result: QueryResult) => result.colunas.length === 2 && result.linhas.length > 2 && Boolean(model(result))

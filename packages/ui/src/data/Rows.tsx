import type { DataField, DataValue } from './contract'
import { isNumber, show } from './format'

type Column = Pick<DataField, 'nome' | 'tipo' | 'formato'>
export function Value({ value, field }: { value: DataValue; field: Column }) {
  const text = show(value, field)
  return text === null || text === '' ? <span className="data-blank">vazio</span> : <>{text}</>
}

export function Rows({ fields, rows, tall = false }: { fields: Column[]; rows: DataValue[][]; /** Scrolls inside itself instead of growing the page. */ tall?: boolean }) {
  return <div className="data-scroll" data-tall={tall || undefined} role="region" aria-label="Linhas" tabIndex={0}><table>
    <thead><tr>{fields.map((field, at) => <th scope="col" key={at} data-number={isNumber(field) || undefined}><code>{field.nome}</code></th>)}</tr></thead>
    <tbody>{rows.map((row, at) => <tr key={at}>{fields.map((field, column) =>
      <td key={column} data-number={isNumber(field) || undefined}><Value value={row[column]} field={field} /></td>)}</tr>)}</tbody>
  </table></div>
}

import { memo, useEffect, useRef, useState } from 'react'
import type { DataField, DataValue } from './contract'
import { isNumber, show } from './format'

type Column = Pick<DataField, 'nome' | 'tipo' | 'formato'>
export function Value({ value, field }: { value: DataValue; field: Column }) {
  const text = show(value, field)
  return text === null || text === '' ? <span className="data-blank">vazio</span> : <>{text}</>
}

const batch = 100

/** A long table slows down everything around it, so it grows as the person nears its end. */
export const Rows = memo(function Rows({ fields, rows, tall = false }: { fields: Column[]; rows: DataValue[][]; /** Scrolls inside itself instead of growing the page. */ tall?: boolean }) {
  const [grown, setGrown] = useState({ rows, to: batch })
  const shown = grown.rows === rows ? grown.to : batch
  const end = useRef<HTMLTableRowElement>(null)
  useEffect(() => {
    if (!end.current) return
    const near = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) setGrown({ rows, to: shown + batch }) }, { scrollMargin: '1200px' })
    near.observe(end.current)
    return () => near.disconnect()
  }, [shown, rows])
  return <div className="data-scroll" data-tall={tall || undefined} role="region" aria-label="Linhas" tabIndex={0}><table aria-rowcount={rows.length + 1}>
    <thead><tr>{fields.map((field, at) => <th scope="col" key={at} data-number={isNumber(field) || undefined}><code>{field.nome}</code></th>)}</tr></thead>
    <tbody>{rows.slice(0, shown).map((row, at) => <tr key={at} ref={at === shown - 1 && shown < rows.length ? end : undefined}>{fields.map((field, column) =>
      <td key={column} data-number={isNumber(field) || undefined}><Value value={row[column]} field={field} /></td>)}</tr>)}</tbody>
  </table></div>
})

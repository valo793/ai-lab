import type { ReactNode } from 'react'

const words = 'select|from|where|group|by|order|having|limit|offset|join|left|right|full|inner|outer|cross|on|using|as|with|union|all|distinct|case|when|then|else|end|and|or|not|in|is|null|like|ilike|between|exists|asc|desc|over|partition|filter|interval|cast|true|false|qualify|except|intersect'
const token = new RegExp(`(--.*|/\\*[^]*?\\*/)|('(?:[^']|'')*'?)|\\b(${words})\\b`, 'gi')

function colored(sql: string) {
  const parts: ReactNode[] = []
  let at = 0
  for (const match of sql.matchAll(token)) {
    const kind = match[1] ? 'comment' : match[2] ? 'text' : 'word'
    parts.push(sql.slice(at, match.index), <span key={match.index} data-sql={kind}>{match[0]}</span>)
    at = match.index + match[0].length
  }
  return [...parts, sql.slice(at)]
}

/** The visible text is a coloured copy under a see-through field, so typing stays native. */
export function SqlEditor({ value, onChange, onRun }: { value: string; onChange: (value: string) => void; onRun: () => void }) {
  return <div className="sql-editor"><pre aria-hidden="true">{colored(value)}{'\n'}</pre>
    <textarea aria-label="SQL" value={value} spellCheck={false} autoCapitalize="off" placeholder="SELECT * FROM meu.gastos" onChange={event => onChange(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onRun() } }} /></div>
}

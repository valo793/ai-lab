import { Select } from '../controls'
import { Rows } from '../data/Rows'
import { isNumber } from '../data/format'
import { Chart } from './Chart'
import { axes, model } from './chartModel'
import type { QueryResult } from './contract'
import type { Look } from './useFiles'

type Props = { data: QueryResult; look: Look & { vista: 'tabela' | 'grafico' }; onChange: (change: Look) => void }

export function View({ data, look, title }: Omit<Props, 'onChange'> & { title: string }) {
  if (!data.linhas.length) return <p className="muted ws-none">Rodou e não encontrou nenhuma linha.</p>
  if (look.vista === 'tabela') return <Rows fields={data.colunas} rows={data.linhas} tall />
  const chart = model(data, look.grafico)
  if (!chart) return <p className="muted ws-none">Este resultado não tem um número e um nome para desenhar. Veja como tabela.</p>
  return <><Chart chart={chart} title={title} />{chart.summed && <p className="data-note">Cada valor soma {chart.y.nome} das linhas com o mesmo {chart.x.nome}{data.cortado && ', só entre as linhas que vieram'}.</p>}
    {chart.hidden > 0 && <p className="data-note">O gráfico mostra os 20 {chart.summed ? 'maiores' : 'primeiros'}. A tabela tem todos.</p>}</>
}

/** Chart or table, and which columns the chart draws when there is a choice. */
export function ViewTools({ data, look, onChange }: Props) {
  const chosen = look.vista === 'grafico' && data.colunas.length > 2 && model(data, look.grafico) && axes(data, look.grafico)
  const names = (columns: typeof data.colunas) => columns.map(({ nome }) => ({ value: nome, label: nome }))
  const pick = (x: string, y: string) => onChange({ grafico: { x, y } })
  return <>
    {chosen && <div className="ws-axes">
      <Select label="Mostrar" options={names(data.colunas.filter(isNumber))} value={chosen.y.nome} onChange={y => pick(y === chosen.x.nome ? '' : chosen.x.nome, y)} /><span>por</span>
      <Select label="Separar por" options={names(data.colunas.filter(column => column !== chosen.y))} value={chosen.x.nome} onChange={x => pick(x, chosen.y.nome)} /></div>}
    <div className="ws-switch" role="group" aria-label="Ver como">{(['grafico', 'tabela'] as const).map(kind =>
      <button type="button" key={kind} aria-pressed={look.vista === kind} onClick={() => onChange({ vista: kind })}>{kind === 'grafico' ? 'Gráfico' : 'Tabela'}</button>)}</div>
  </>
}

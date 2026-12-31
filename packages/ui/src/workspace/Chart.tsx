import { useCallback, useState } from 'react'
import { short, type ChartModel } from './chartModel'

const usual = 740
const top = 22
const base = 178
const left = 52

/** One measure, one colour: the highest value stands out and the rest stays quiet. */
export function Chart({ chart, title }: { chart: ChartModel; title: string }) {
  const [over, setOver] = useState<number>()
  const [wide, setWide] = useState(usual)
  // Drawn at its real width, so the letters keep their size in a narrow window.
  const measure = useCallback((box: HTMLDivElement | null) => {
    if (!box || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => setWide(Math.max(240, Math.round(entry.contentRect.width))))
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  const { points, ticks, kind } = chart
  const best = points.reduce((winner, point, at) => point.value > points[winner].value ? at : winner, 0)
  const summary = `${title || 'Gráfico'}. ${points.length} valores. O maior é ${points[best].label}, com ${points[best].text}.`

  if (kind === 'bars') {
    const largest = Math.max(...points.map(point => Math.abs(point.value))) || 1
    return <div className="ws-bars" role="img" aria-label={summary}>{points.map((point, at) => <div key={at} data-best={at === best || undefined}>
      <span title={point.label}>{point.label}</span><i><b style={{ width: `${Math.max(.6, 100 * Math.abs(point.value) / largest)}%` }} data-below={point.value < 0 || undefined} /></i><span>{point.text}</span></div>)}</div>
  }

  const [low, high] = [ticks[0], ticks.at(-1)!]
  const y = (value: number) => base - (value - low) / (high - low) * (base - top)
  const slot = (wide - left) / points.length
  const x = (at: number) => kind === 'line' ? left + 6 + at * (wide - left - 12) / Math.max(1, points.length - 1) : left + (at + .5) * slot
  const every = Math.ceil(points.length * (kind === 'line' ? 90 : 42) / (wide - left))
  const thick = Math.min(26, slot * .6)
  const zero = y(Math.max(low, 0))
  function column(at: number) {
    const end = y(points[at].value)
    const height = Math.abs(zero - end)
    const round = Math.min(4, height, thick / 2)
    const down = end > zero ? 1 : -1
    const [start, stop] = [x(at) - thick / 2, x(at) + thick / 2]
    return `M${start} ${zero}V${end - down * round}Q${start} ${end} ${start + round} ${end}H${stop - round}Q${stop} ${end} ${stop} ${end - down * round}V${zero}z`
  }
  /** Keeps a centred label from being cut at the right edge; 3.6 is half a letter. */
  const inside = (at: number, text: string) => Math.min(x(at), wide - text.length * 3.6)
  const active = over === undefined ? undefined : points[over]

  return <div className="ws-chart" ref={measure} onPointerLeave={() => setOver(undefined)}>
    <svg viewBox={`0 0 ${wide} 204`} role="img" aria-label={summary} onPointerMove={event => {
      const box = event.currentTarget.getBoundingClientRect()
      const at = (event.clientX - box.left) / box.width * wide
      const near = kind === 'line' ? Math.round((at - left - 6) / (wide - left - 12) * (points.length - 1)) : Math.floor((at - left) / slot)
      setOver(Math.max(0, Math.min(points.length - 1, near)))
    }}>
      {ticks.map(tick => <g key={tick}><line x1={left} x2={wide} y1={y(tick)} y2={y(tick)} data-zero={tick === 0 || undefined} /><text x={left - 9} y={y(tick) + 4} textAnchor="end">{short(tick)}</text></g>)}
      {points.map((point, at) => {
        const label = /^\d\d\/\d\d\/\d{4}$/.test(point.label) ? point.label.slice(0, 5) : point.label
        return at % every === 0 && <text key={at} x={inside(at, label)} y={base + 20} textAnchor="middle" data-best={kind === 'columns' && at === best || undefined}>{label}</text>
      })}
      {kind === 'line' ? <>
        <path className="ws-line" d={points.map((point, at) => `${at ? 'L' : 'M'}${x(at).toFixed(1)} ${y(point.value).toFixed(1)}`).join('')} />
        {over !== undefined && <line className="ws-cross" x1={x(over)} x2={x(over)} y1={top} y2={base} />}
        <circle cx={x(over ?? points.length - 1)} cy={y(points[over ?? points.length - 1].value)} r="4.5" />
      </> : <>
        {points.map((_, at) => <path key={at} d={column(at)} data-best={at === best || undefined} data-over={at === over || undefined} />)}
        <text x={inside(best, points[best].text)} y={y(points[best].value) - 8} textAnchor="middle" data-best="">{points[best].text}</text>
      </>}
    </svg>
    {active && over !== undefined && <div className="ws-tip" style={{ left: `${Math.min(88, Math.max(12, x(over) / wide * 100))}%` }}><small>{active.label}</small><strong>{active.text}</strong></div>}
  </div>
}

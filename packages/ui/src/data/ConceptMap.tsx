import { useEffect, useId, useRef, useState, type PointerEvent } from 'react'
import { Icon } from '../conversation'
import { tableName } from './CatalogTree'
import type { Concept, ConceptDraft } from './contract'
import { count } from './format'
import { conceptAddress, type OntologyDoc } from './useOntologies'

const card = { width: 212, height: 68 }
const gap = { x: 300, y: 132 }, margin = 40
/** The first free place, from left to right, in as many columns as fit beside the open panel. */
export function freePlace(concepts: Pick<ConceptDraft, 'x' | 'y'>[]) {
  const columns = window.innerWidth < 1800 ? 2 : 3
  for (let at = 0; ; at++) {
    const place = { x: margin + (at % columns) * gap.x, y: margin + Math.floor(at / columns) * gap.y }
    if (!concepts.some(({ x, y }) => Math.abs(x - place.x) < card.width + 20 && Math.abs(y - place.y) < card.height + 20)) return place
  }
}

type Point = { x: number; y: number }
/** The line leaves by the side that faces the other card. `shift` keeps two links between the same cards apart. */
function route(from: Point, to: Point, shift: number, self: boolean) {
  if (self) {
    const x = from.x + card.width, y = from.y + card.height / 2
    return { path: `M${x} ${y - 14}C${x + 54} ${y - 30} ${x + 54} ${y + 30} ${x + 6} ${y + 14}`, middle: { x: x + 42, y: y + shift } }
  }
  const [dx, dy] = [to.x - from.x, to.y - from.y]
  const wide = Math.abs(dx) - card.width >= Math.abs(dy) - card.height
  const [sx, sy] = [Math.sign(dx), Math.sign(dy)]
  const start = wide ? { x: from.x + (sx > 0 ? card.width : 0), y: from.y + card.height / 2 + shift } : { x: from.x + card.width / 2 + shift, y: from.y + (sy > 0 ? card.height : 0) }
  const end = wide ? { x: to.x + (sx > 0 ? -6 : card.width + 6), y: to.y + card.height / 2 + shift } : { x: to.x + card.width / 2 + shift, y: to.y + (sy > 0 ? -6 : card.height + 6) }
  const [bx, by] = wide ? [(end.x - start.x) / 2, 0] : [0, (end.y - start.y) / 2]
  return { path: `M${start.x} ${start.y}C${start.x + bx} ${start.y + by} ${end.x - bx} ${end.y - by} ${end.x} ${end.y}`, middle: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 } }
}

/** The concepts and how they link. Drag one to arrange the map. */
export function ConceptMap({ ontology, facts, selected, onPick, onMove }: {
  ontology: OntologyDoc; facts: Record<string, Concept>; selected?: string; onPick: (id?: string) => void; onMove: (id: string, place: Point) => void
}) {
  const [moving, setMoving] = useState<Point & { id: string }>()
  const grip = useRef<Point & { moved: boolean }>(undefined)
  const arrow = useId()
  const board = useRef<HTMLDivElement>(null)
  useEffect(() => { if (selected) board.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }) }, [selected])
  const concepts = ontology.conceitos.map(item => moving?.id === item.id ? { ...item, ...moving } : item)
  const place = new Map(concepts.map(item => [item.id, item]))
  const links = concepts.flatMap(from => from.ligacoes.map(link => ({ link, from, to: place.get(link.alvo)! }))).filter(({ to }) => to)
  const pair = ({ from, to }: typeof links[number]) => [from.id, to.id].sort().join(' ')

  function drag(event: PointerEvent<HTMLButtonElement>, { id }: ConceptDraft) {
    if (!grip.current) return
    const next = { id, x: Math.max(0, Math.round(event.clientX - grip.current.x)), y: Math.max(0, Math.round(event.clientY - grip.current.y)) }
    const { x, y } = place.get(id)!
    if (!grip.current.moved && Math.hypot(next.x - x, next.y - y) < 4) return
    grip.current.moved = true
    setMoving(next)
  }
  function drop() {
    if (moving) onMove(moving.id, { x: moving.x, y: moving.y })
    setMoving(undefined)
  }

  return <div className="onto-board" ref={board} onPointerDown={event => { if (!(event.target as Element).closest('button')) onPick(undefined) }}>
    <div className="onto-map" style={{ width: Math.max(...concepts.map(({ x }) => x)) + card.width + 90, height: Math.max(...concepts.map(({ y }) => y)) + card.height + margin }}>
      <svg aria-hidden="true"><defs>{['', '-on'].map(kind => <marker key={kind} id={arrow + kind} className={`onto-arrow${kind}`} viewBox="0 0 8 8" refX="6" refY="4" markerWidth="8" markerHeight="8" orient="auto"><path d="M1 1l5 3-5 3" /></marker>)}</defs>
        {links.map(item => { const on = selected === item.from.id || selected === item.to.id
          return <path key={item.from.id + item.link.id} data-on={on || undefined} d={line(item).path} markerEnd={`url(#${arrow}${on ? '-on' : ''})`} /> })}</svg>
      {links.map(item => item.link.nome && <span className="onto-link" key={item.from.id + item.link.id} aria-hidden="true" data-on={selected === item.from.id || selected === item.to.id || undefined}
        style={{ left: line(item).middle.x, top: line(item).middle.y }}>{item.link.nome}</span>)}
      <ul aria-label="Conceitos">{concepts.map(item => {
        const fact = facts[conceptAddress(ontology.id, item.id)]
        return <li key={item.id} style={{ left: item.x, top: item.y, ...card }}>
          <button type="button" aria-pressed={item.id === selected} data-moving={moving?.id === item.id || undefined} title={item.descricao || undefined}
            onPointerDown={event => { if (event.button) return; grip.current = { x: event.clientX - item.x, y: event.clientY - item.y, moved: false }; event.currentTarget.setPointerCapture(event.pointerId) }}
            onPointerMove={event => drag(event, item)} onLostPointerCapture={drop}
            onClick={() => { const moved = grip.current?.moved; grip.current = undefined; if (!moved) onPick(item.id) }}>
            <strong><span>{item.nome}</span>{fact?.erro && <span className="dot" data-state="failed" role="img" aria-label="Não abre agora" />}</strong>
            <small><Icon name="table" /><span>{tableName(item.base)}</span>{fact?.linhas != null && <em>{count(fact.linhas, 'linha', 'linhas')}</em>}</small></button></li>
      })}</ul>
    </div>
  </div>

  function line(item: typeof links[number]) {
    const same = links.filter(other => pair(other) === pair(item))
    return route(item.from, item.to, (same.indexOf(item) - (same.length - 1) / 2) * 26, item.from.id === item.to.id)
  }
}

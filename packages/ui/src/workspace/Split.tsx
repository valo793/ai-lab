import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'

const half = 50
const saved = (key: string) => { try { return Number(localStorage.getItem(key)) || undefined } catch { return undefined } }

/** Two parts with a bar between them. Drag it, use the arrows, or double-click for half and half. Without the second part the first takes everything. With `fit`, the first part takes the height it needs until the person changes it. */
export function Split({ beside = false, fit = false, name = 'divisao', start = 46, label, children: [first, second] }: { beside?: boolean; fit?: boolean; /** Where the size is kept. */ name?: string; start?: number; label: string; children: [ReactNode, ReactNode] }) {
  const key = `ai-lab.${name}`
  // A part that fits its content leaves more room for the other one.
  const most = fit ? 60 : 85
  const clamp = (size: number) => Math.min(most, Math.max(15, size))
  const [size, setSize] = useState(() => {
    const size = saved(key) ?? (fit ? undefined : start)
    return size && clamp(size)
  })
  const [dragging, setDragging] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  function change(next: number) {
    setSize(clamp(next))
    try { localStorage.setItem(key, String(clamp(next))) } catch { /* the size still holds until the app closes */ }
  }
  function reset() {
    if (!fit) return change(half)
    setSize(undefined)
    try { localStorage.removeItem(key) } catch { /* same as above */ }
  }
  function drag(event: PointerEvent) {
    const area = box.current?.getBoundingClientRect()
    if (!dragging || !area) return
    change(100 * (beside ? (event.clientX - area.left) / area.width : (event.clientY - area.top) / area.height))
  }
  function step(event: KeyboardEvent) {
    const by = { ArrowUp: -4, ArrowLeft: -4, ArrowDown: 4, ArrowRight: 4 }[event.key]
    if (!by) return
    event.preventDefault()
    const bar = event.currentTarget.getBoundingClientRect(), area = box.current?.getBoundingClientRect()
    change((size ?? (area?.height ? 100 * (bar.top - area.top) / area.height : 0)) + by)
  }
  return <div className="split" ref={box} data-beside={beside || undefined} data-alone={!second || undefined} data-fit={size === undefined || undefined} style={{ '--first': size === undefined ? 'auto' : `${size}%` } as CSSProperties}>
    {first}
    {second && <div className="split-bar" role="separator" tabIndex={0} aria-label={label} aria-orientation={beside ? 'vertical' : 'horizontal'}
      aria-valuenow={size === undefined ? undefined : Math.round(size)} aria-valuemin={15} aria-valuemax={most} title={`Arraste para mudar o tamanho. Dois cliques voltam ao ${fit ? 'tamanho inicial' : 'meio'}.`}
      data-dragging={dragging || undefined} onKeyDown={step} onDoubleClick={reset}
      onPointerDown={event => { event.preventDefault(); event.currentTarget.setPointerCapture?.(event.pointerId); setDragging(true) }}
      onPointerMove={drag} onLostPointerCapture={() => setDragging(false)} onPointerUp={() => setDragging(false)} />}
    {second}
  </div>
}

import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'

const key = 'ai-lab.divisao'
const half = 50
const clamp = (size: number) => Math.min(85, Math.max(15, size))
const saved = () => { try { return clamp(Number(localStorage.getItem(key)) || 46) } catch { return 46 } }

/** Two parts with a bar between them. Drag it, use the arrows, or double-click for half and half. */
export function Split({ beside, label, children: [first, second] }: { beside: boolean; label: string; children: [ReactNode, ReactNode] }) {
  const [size, setSize] = useState(saved)
  const [dragging, setDragging] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  function change(next: number) {
    setSize(clamp(next))
    try { localStorage.setItem(key, String(clamp(next))) } catch { /* the size still holds until the app closes */ }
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
    change(size + by)
  }
  return <div className="split" ref={box} data-beside={beside || undefined} style={{ '--first': `${size}%` } as CSSProperties}>
    {first}
    <div className="split-bar" role="separator" tabIndex={0} aria-label={label} aria-orientation={beside ? 'vertical' : 'horizontal'}
      aria-valuenow={Math.round(size)} aria-valuemin={15} aria-valuemax={85} title="Arraste para mudar o tamanho. Dois cliques voltam ao meio."
      data-dragging={dragging || undefined} onKeyDown={step} onDoubleClick={() => change(half)}
      onPointerDown={event => { event.preventDefault(); event.currentTarget.setPointerCapture?.(event.pointerId); setDragging(true) }}
      onPointerMove={drag} onLostPointerCapture={() => setDragging(false)} onPointerUp={() => setDragging(false)} />
    {second}
  </div>
}

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { Icon, type IconName } from './conversation'

/** A button with a panel attached to it. The panel is drawn above everything, stays inside the window and closes on Esc or outside clicks. */
export function Popover({ label, trigger, children, open, onOpenChange, side = 'top', align = 'start', role = 'dialog', className = '', panelClass = '', disabled, value, title, triggerRef }: {
  label: string
  trigger: ReactNode
  children: ReactNode
  open: boolean
  onOpenChange: (open: boolean) => void
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
  role?: 'dialog' | 'menu'
  className?: string
  panelClass?: string
  disabled?: boolean
  value?: string
  title?: string
  triggerRef?: RefObject<HTMLButtonElement | null>
}) {
  const anchor = useRef<HTMLDivElement>(null)
  const ownButton = useRef<HTMLButtonElement>(null)
  const button = triggerRef ?? ownButton
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()

  useLayoutEffect(() => {
    if (!open) return
    function place() {
      if (!anchor.current || !panel.current) return
      const box = panel.current
      if (box.showPopover && !box.popover) {
        box.popover = 'manual'
        box.showPopover()
      }
      const around = anchor.current.getBoundingClientRect()
      box.style.setProperty('--anchor', `${around.width}px`)
      const [above, below] = [around.top - 20, window.innerHeight - around.bottom - 20]
      const [wanted, other] = side === 'top' ? [above, below] : [below, above]
      const up = (side === 'top') === (wanted >= Math.min(box.scrollHeight, other))
      const width = box.offsetWidth
      const left = align === 'start' ? around.left : around.right - width
      const inside = Math.max(12, Math.min(left, window.innerWidth - width - 12))
      box.style.left = `${inside}px`
      box.style.top = up ? 'auto' : `${around.bottom + 8}px`
      box.style.bottom = up ? `${window.innerHeight - around.top + 8}px` : 'auto'
      box.style.maxHeight = `${Math.max(120, up ? above : below)}px`
      box.style.setProperty('--origin', `${around.left + around.width / 2 - inside}px`)
      box.style.setProperty('--edge', up ? '100%' : '0%')
    }
    place()
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => { window.removeEventListener('resize', place); document.removeEventListener('scroll', place, true) }
  }, [open, side, align, children])

  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => { if (!anchor.current?.contains(event.target as Node)) onOpenChange(false) }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside) }
  }, [open, onOpenChange])

  return <div className="popover-anchor" ref={anchor} onKeyDown={event => {
    if (event.key !== 'Escape' || !open) return
    event.stopPropagation()
    onOpenChange(false)
    button.current?.focus()
  }}>
    <button type="button" ref={button} className={className} aria-label={label} aria-haspopup={role} aria-expanded={open}
      aria-controls={open ? id : undefined} disabled={disabled} data-value={value} title={title} onClick={() => onOpenChange(!open)}>{trigger}</button>
    {open && <div id={id} ref={panel} role={role} aria-label={label} className={`popover ${panelClass}`}>{children}</div>}
  </div>
}

export type Option = { value: string; label: string; hint?: string; icon?: IconName; warn?: boolean }

/** The list used inside every menu: arrows move, Enter chooses, the current one is ticked. */
export function OptionList({ options, value, onChoose, disabled, action }: {
  options: Option[]; value: string; onChoose: (value: string) => void; disabled?: boolean
  action?: { label: string; icon?: IconName; onClick: () => void }
}) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { (list.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? list.current?.querySelector('button'))?.focus() }, [])
  function move(event: KeyboardEvent) {
    const items = [...list.current?.querySelectorAll('button') ?? []]
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    items.at(next % items.length)?.focus()
  }
  return <div className="option-list" ref={list} onKeyDown={move}>{options.map(option =>
    <button type="button" role="menuitemradio" key={option.value} aria-label={option.label} aria-checked={option.value === value}
      data-warn={option.warn || undefined} disabled={disabled} onClick={() => onChoose(option.value)}>
      {option.icon && <Icon name={option.icon} />}
      <span className="option-text"><span>{option.label}</span>{option.hint && <small>{option.hint}</small>}</span>
      <span className="option-check">{option.value === value && <Icon name="check" />}</span>
    </button>)}
    {action && <button type="button" role="menuitem" className="option-action" onClick={action.onClick}>
      <Icon name={action.icon ?? 'plus'} /><span>{action.label}</span>
    </button>}
  </div>
}

export function Select({ label, options, value, onChange, disabled, icon, empty, action }: {
  label: string; options: Option[]; value: string; onChange: (value: string) => void; disabled?: boolean; icon?: IconName; empty?: string
  action?: { label: string; onClick: (origin: HTMLButtonElement | null) => void }
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const current = options.find(option => option.value === value)
  return <Popover label={label} title={current?.label ?? empty ?? label} role="menu" className={`pill ${icon === 'model' ? 'pill-model' : ''} ${current?.warn ? 'pill-alert' : ''}`} open={open} onOpenChange={setOpen} disabled={disabled || (!options.length && !action)} value={value}
    triggerRef={trigger}
    trigger={<>{icon && <Icon name={icon} />}<span>{current?.label ?? empty}</span><Icon name="chevron" /></>}>
    <p className="menu-title">{label}</p>
    <OptionList options={options} value={value} onChoose={next => { onChange(next); setOpen(false) }}
      action={action && { label: action.label, onClick: () => { setOpen(false); action.onClick(trigger.current) } }} />
  </Popover>
}

export type Level = { value: string; label: string; hint: string }
const sparks = [[12, 30, 0], [27, 68, 0.7], [41, 26, 1.3], [55, 72, 0.35], [68, 34, 1.7], [81, 62, 1.05]]

/** Drag, click or use the arrows. It follows the pointer, settles on the nearest level, and lights up at the last one. */
export function LevelSlider({ label, levels, value, onChange }: {
  label: string; levels: Level[]; value: string; onChange: (value: string) => void
}) {
  const [drag, setDrag] = useState<number | null>(null)
  const pressed = useRef(false)
  const last = Math.max(1, levels.length - 1)
  const chosen = Math.max(0, levels.findIndex(level => level.value === value))
  const position = drag ?? chosen
  const near = Math.round(position)
  const full = near === levels.length - 1

  function settle() {
    pressed.current = false
    if (drag !== null && near !== chosen) onChange(levels[near].value)
    setDrag(null)
  }
  function step(event: KeyboardEvent) {
    const next = { ArrowRight: chosen + 1, ArrowUp: chosen + 1, ArrowLeft: chosen - 1, ArrowDown: chosen - 1, Home: 0, End: levels.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    if (levels[next] && next !== chosen) onChange(levels[next].value)
  }

  return <div className="level" data-full={full || undefined}>
    <div className="level-name"><span>{label}</span><strong key={near}>{levels[near].label}</strong></div>
    <div className="level-track" data-dragging={drag !== null || undefined} style={{ '--at': position / last } as CSSProperties}>
      <span className="level-fill">{sparks.map(([left, top, delay]) =>
        <i key={left} style={{ left: `${left}%`, top: `${top}%`, animationDelay: `${delay}s` }} />)}</span>
      {levels.map((level, index) => <span key={level.value} className="level-stop" data-passed={index <= position || undefined}
        style={{ '--stop': index / last } as CSSProperties} />)}
      <span className="level-thumb" />
      <input type="range" aria-label={label} aria-valuetext={levels[near].label} min={0} max={levels.length - 1} step="any" value={position}
        onPointerDown={() => { pressed.current = true }} onPointerUp={settle} onPointerCancel={settle} onBlur={settle} onKeyDown={step}
        onChange={event => {
          const next = Number(event.target.value)
          if (pressed.current) setDrag(next)
          else onChange(levels[Math.round(next)].value)
        }} />
    </div>
    <div className="level-ends"><span>Mais rápido</span><span>Mais cuidadoso</span></div>
    <p className="level-hint">{levels[near].hint}</p>
  </div>
}

/** Small bars that show the level on the closed button. */
export function LevelBars({ at, of }: { at: number; of: number }) {
  return <span className="level-bars" aria-hidden="true">{Array.from({ length: of }, (_, index) =>
    <i key={index} data-on={index <= at || undefined} style={{ height: `${35 + 65 * (index + 1) / of}%` }} />)}</span>
}

export function Sidebar({ id, label, open, onClose, newLabel, onNew, searchLabel, query, onQuery, disabled, listLabel, empty, children, more, footer, nav, content }: {
  id: string; label: string; open: boolean; onClose: () => void; newLabel: string; onNew: () => void; searchLabel: string
  query: string; onQuery: (query: string) => void; disabled?: boolean; listLabel: string; empty: string; children: ReactNode[]; more?: ReactNode; footer?: ReactNode
  nav?: ReactNode; /** Takes the place of the new button, the search and the list. */ content?: ReactNode
}) {
  return <>
    {open && <button className="drawer-backdrop" aria-label="Recolher gaveta" onClick={onClose} />}
    <aside id={id} className="conversation-sidebar" data-open={open || undefined} aria-hidden={!open} inert={!open} aria-label={label}>
      <div className="sidebar-inner">
        {nav}
        {content ?? <><button type="button" className="sidebar-new" disabled={disabled} onClick={onNew}><Icon name="plus" />{newLabel}</button>
        <label className="sidebar-search"><Icon name="search" />
          <input type="search" aria-label={searchLabel} placeholder={searchLabel} value={query} onChange={event => onQuery(event.target.value)} /></label>
        <div className="sidebar-lists">
          <p className="sidebar-label">{listLabel}</p>
          {children.length ? <ul>{children}</ul> : <p className="sidebar-empty">{query ? 'Nada encontrado.' : empty}</p>}
          {more}
        </div></>}
        {footer && <div className="sidebar-footer">{footer}</div>}
      </div>
    </aside>
  </>
}

export function Notice({ children, onClose }: { children: ReactNode; onClose?: () => void }) {
  return <div className="notice" role="alert"><Icon name="alert" /><span>{children}</span>
    {onClose && <button type="button" className="icon-button" aria-label="Fechar aviso" onClick={onClose}><Icon name="close" /></button>}</div>
}

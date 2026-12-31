import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { OptionList, Popover, type Option } from '../controls'
import { Icon, type IconName } from '../conversation'
import type { Language } from './contract'

export type MenuItem = { label: string; icon: IconName; hint?: string; onChoose: () => void }
export function Menu({ label, items, icon = 'more', text, disabled }: { label: string; items: MenuItem[]; icon?: IconName; text?: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  const options: Option[] = items.map(({ label: value, ...item }) => ({ value, label: value, icon: item.icon, hint: item.hint }))
  return <Popover label={label} role="menu" side="bottom" align="end" className={text ? 'button-outline' : 'icon-button'} open={open} onOpenChange={setOpen} disabled={disabled} title={label}
    trigger={<><Icon name={icon} />{text}</>}>
    <OptionList options={options} value="" onChoose={value => { setOpen(false); items.find(item => item.label === value)?.onChoose() }} /></Popover>
}

/** Reads as text and becomes a field when used. */
export function Editable({ label, value, onChange, onDone, placeholder, className = '', start = false, limit = 120, long = false }: {
  label: string; value: string; onChange: (value: string) => void; onDone?: () => void; placeholder?: string; className?: string; start?: boolean; limit?: number; /** Wraps instead of cutting. */ long?: boolean
}) {
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  useLayoutEffect(() => { if (start) { field.current?.focus(); field.current?.select() } }, [start])
  const Field = long ? 'textarea' : 'input'
  return <Field ref={field} rows={long ? 1 : undefined} className={`editable ${className}`} aria-label={label} title={value} value={value} placeholder={placeholder} maxLength={limit} spellCheck={false}
    onChange={(event: { target: { value: string } }) => onChange(event.target.value.replaceAll('\n', ' '))} onBlur={onDone} onKeyDown={(event: KeyboardEvent<HTMLElement>) => { if (event.key === 'Enter' || event.key === 'Escape') { event.preventDefault(); event.currentTarget.blur() } }} />
}

export const FileBadge = ({ tipo }: { tipo: Language }) => <span className="file-badge" data-language={tipo} aria-hidden="true">{tipo === 'sql' ? 'SQL' : 'PY'}</span>

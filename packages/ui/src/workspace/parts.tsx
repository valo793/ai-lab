import { Fragment, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { OptionList, Popover, type Option } from '../controls'
import { Icon, type IconName } from '../conversation'
import type { Folder } from './contract'
import { trail } from './format'

export type MenuItem = { label: string; icon: IconName; hint?: string; onChoose: () => void }
export function Menu({ label, items, icon = 'more', text }: { label: string; items: MenuItem[]; icon?: IconName; text?: string }) {
  const [open, setOpen] = useState(false)
  const options: Option[] = items.map(({ label: value, ...item }) => ({ value, label: value, icon: item.icon, hint: item.hint }))
  return <Popover label={label} role="menu" side="bottom" align="end" className={text ? 'button-outline' : 'icon-button'} open={open} onOpenChange={setOpen}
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

export function Trail({ folders, at, onOpen }: { folders: Folder[]; at: string | null; onOpen: (id: string | null) => void }) {
  return <nav className="ws-trail" aria-label="Onde está"><button type="button" onClick={() => onOpen(null)}>Workspace</button>
    {trail(folders, at).map(folder => <Fragment key={folder.id}><Icon name="chevron" /><button type="button" onClick={() => onOpen(folder.id)}>{folder.nome}</button></Fragment>)}</nav>
}

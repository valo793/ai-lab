import type { Folder } from './contract'

const time = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' })
const fullDay = new Intl.DateTimeFormat('pt-BR')

export function when(moment: string, now = new Date()) {
  const date = new Date(moment)
  const midnight = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
  const days = Math.round((midnight(now) - midnight(date)) / 86_400_000)
  if (days === 0) return `hoje, ${time.format(date)}`
  if (days === 1) return 'ontem'
  return (date.getFullYear() === now.getFullYear() ? day : fullDay).format(date)
}

/** From the outermost folder to this one. */
export function trail(folders: Folder[], id: string | null): Folder[] {
  const found = folders.find(folder => folder.id === id)
  return found ? [...trail(folders.filter(folder => folder !== found), found.pai), found] : []
}
export const byName = <T,>(items: T[], name: (item: T) => string) => [...items].sort((a, b) => name(a).localeCompare(name(b), 'pt-BR', { numeric: true }))

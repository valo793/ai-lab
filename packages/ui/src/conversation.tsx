import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'

const icons = {
  reload: 'M20 7v5h-5 M20 12a8 8 0 1 0-2 5',
  wrap: 'M4 6h16 M4 11h12a3 3 0 0 1 0 6h-5m2-2-2 2 2 2 M4 17h3',
  copy: 'M8 8h12v12H8z M16 4H4v12',
  phone: 'M8 3h8v18H8z M11 18h2',
  tablet: 'M6 3h12v18H6z M11 18h2',
  desktop: 'M3 4h18v13H3z M12 17v4 M8 21h8',
  sidebar: 'M3 4h18v16H3z M9 4v16',
  changes: 'M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h5',
  close: 'm6 6 12 12 M18 6 6 18',
  settings: 'M10 3h4l.5 2.4 2 .9 2.2-1 2 3.5-1.8 1.6v2.4l1.8 1.6-2 3.5-2.2-1-2 .9L14 21h-4l-.5-2.4-2-.9-2.2 1-2-3.5 1.8-1.6v-2.4L3.3 8.8l2-3.5 2.2 1 2-.9L10 3z M14.5 12a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0z',
  eyeOff: 'm3 3 18 18 M9.5 5.8A11 11 0 0 1 12 5.5c5.9 0 9.5 6.5 9.5 6.5a15 15 0 0 1-3.1 3.8 M6.2 6.9A16 16 0 0 0 2.5 12s3.6 6.5 9.5 6.5a10 10 0 0 0 4.6-1.2',
  data: 'M12 3c4.4 0 7.5 1.2 7.5 2.8S16.400 8.500 12 8.500 4.500 7.400 4.500 5.800 7.600 3 12 3z M4.500 5.800v12.400C4.500 19.800 7.600 21 12 21s7.500-1.200 7.500-2.800V5.800 M4.500 12c0 1.600 3.100 2.800 7.500 2.800s7.500-1.200 7.500-2.800',
  chat: 'M4 5h16v11H9l-5 4z',
  notebook: 'M6 3h12v18H6z M10 3v18',
  table: 'M4 5h16v14H4z M4 10h16 M10 10v9',
  play: 'M8 5.5v13l10-6.500z',
  more: 'M5 11h2v2H5z M11 11h2v2h-2z M17 11h2v2h-2z',
  folder: 'M3 19V5h7l2 3h9v11z',
  query: 'M4 5h16v14H4z M7.5 9.5l3 2.5-3 2.5 M12.5 15h4',
  pipeline: 'M3 9h5v6H3z M16 9h5v6h-5z M8 12h8 m-3-3 3 3-3 3',
  ontology: 'M5.5 4a2.5 2.500 0 1 1 0 5 2.500 2.500 0 0 1 0-5z M18.500 8.500a2.500 2.500 0 1 1 0 5 2.500 2.500 0 0 1 0-5z M8 15.500a2.500 2.500 0 1 1 0 5 2.500 2.500 0 0 1 0-5z M8 7l8 3 M6 9l1.500 6.500 M10.200 16.500l6.200-4',
  schema: 'M12 4l8 4-8 4-8-4z M4 12l8 4 8-4 M4 16l8 4 8-4',
  beside: 'M4 5h16v14H4z M12 5v14',
  below: 'M4 5h16v14H4z M4 12h16',
  spark: 'M12 4l1.8 6.2L20 12l-6.2 1.8L12 20l-1.800-6.200L4 12l6.200-1.800z',
  send: 'M12 20V4 M5 11l7-7 7 7',
  stop: 'M7 7h10v10H7z',
  arrow: 'M12 4v16 M5 13l7 7 7-7',
  download: 'M12 4v11 M7.5 10.500l4.500 4.500 4.500-4.500 M4.500 19.500h15',
  clip: 'M8 13l6-6a2 2 0 0 1 3 3l-7 7a4 4 0 0 1-6-6l8-8a5 5 0 0 1 7 7l-8 8',
  mic: 'M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0z M5.5 11a6.5 6.5 0 0 0 13 0 M12 17.5V21 M8.5 21h7',
  file: 'M6 3h8l4 4v14H6z M14 3v4h4',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z M15.5 15.5 20 20',
  edit: 'M4 20l1-4L16 5l3 3L8 19z',
  tool: 'm4 7 5 5-5 5 M12 17h8',
  chevron: 'm7 10 5 5 5-5',
  left: 'M19 12H5 M11 6l-6 6 6 6',
  right: 'M5 12h14 M13 6l6 6-6 6',
  clock: 'M12 3.500a8.500 8.500 0 1 1 0 17 8.500 8.500 0 0 1 0-17z M12 7.500V12l3 2',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  plus: 'M12 5v14 M5 12h14',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  alert: 'M12 4 2.8 20h18.4z M12 10v4.5 M12 17.4v.1',
  shield: 'M12 3 4 6v5c0 5 3.4 8.2 8 10 4.6-1.8 8-5 8-10V6z M9 12h6',
  shieldCheck: 'M12 3 4 6v5c0 5 3.4 8.2 8 10 4.6-1.8 8-5 8-10V6z M8.5 12l2.5 2.5 4.5-4.5',
  shieldQuestion: 'M12 3 4 6v5c0 5 3.4 8.2 8 10 4.6-1.8 8-5 8-10V6z M10 9.5a2 2 0 1 1 3 1.7c-.7.4-1 .8-1 1.3 M12 15.5v.1',
  model: 'M7 7h10v10H7z M10 3v4 M14 3v4 M10 17v4 M14 17v4 M3 10h4 M3 14h4 M17 10h4 M17 14h4',
  plug: 'M9 3v5 M15 3v5 M6.500 8h11v3a5.500 5.500 0 0 1-11 0z M12 16.500V21',
  undo: 'M8 5 4 9l4 4 M4 9h10a5.5 5.5 0 0 1 0 11h-4',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 11v5 M14 11v5',
  bug: 'M8 9a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0z M8 12H4 M20 12h-4 M8.5 7 6 4.5 M15.5 7 18 4.5 M8.5 17 6 19.5 M15.5 17l2.5 2.5',
  list: 'M9 6h11 M9 12h11 M9 18h11 M4.5 6h.1 M4.5 12h.1 M4.5 18h.1',
}
export type IconName = keyof typeof icons

export function Icon({ name }: { name: IconName }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]} /></svg>
}

export const narrowLayout = '(max-width: 720px)'

export function useConversationScroll(content: unknown, conversation: unknown) {
  const feed = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [away, setAway] = useState(false)
  function jump() {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight
    following.current = true
    setAway(false)
  }
  useLayoutEffect(() => {
    const panel = feed.current
    if (following.current && panel) panel.scrollTop = panel.scrollHeight
  }, [content, conversation])
  return {
    feed, away, jump,
    onScroll() {
      const panel = feed.current
      if (!panel) return
      following.current = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 32
      setAway(!following.current)
    },
  }
}

export function submitOnEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
  event.preventDefault()
  event.currentTarget.form?.requestSubmit()
}

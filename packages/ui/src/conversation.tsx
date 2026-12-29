import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'

const icons = {
  sidebar: 'M3 4h18v16H3z M9 4v16',
  changes: 'M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h5',
  close: 'm6 6 12 12 M18 6 6 18',
  expand: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
  shrink: 'M9 4v5H4 M20 9h-5V4 M15 20v-5h5 M4 15h5v5',
  folder: 'M3 19V5h7l2 3h9v11z',
  send: 'M12 20V4 M5 11l7-7 7 7',
  stop: 'M7 7h10v10H7z',
  arrow: 'M12 4v16 M5 13l7 7 7-7',
  file: 'M6 3h8l4 4v14H6z M14 3v4h4',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z M15.5 15.5 20 20',
  edit: 'M4 20l1-4L16 5l3 3L8 19z',
  tool: 'm4 7 5 5-5 5 M12 17h8',
  chevron: 'm7 10 5 5 5-5',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  plus: 'M12 5v14 M5 12h14',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  alert: 'M12 4 2.8 20h18.4z M12 10v4.5 M12 17.4v.1',
  model: 'M7 7h10v10H7z M10 3v4 M14 3v4 M10 17v4 M14 17v4 M3 10h4 M3 14h4 M17 10h4 M17 14h4',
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

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentEvent, ConversationStore, ConversationSummary, Turn } from './contract'

const restoredPrefix = 'salvo-'
const retryDelay = 15_000
const sizeLimit = 7_500_000
/** Points where a task can stop for a while; partial command output alone is not worth a save. */
const worthSaving = new Set<AgentEvent['type']>(['task_started', 'approval_requested', 'change_reverted', 'task_finished'])

/** Changes from a saved conversation can no longer be undone: the executor that made them is gone. */
export const isRestored = (id: string) => id.startsWith(restoredPrefix)

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length

export function pack(root: string | null, events: AgentEvent[]) {
  const content = { versao: 1, raiz: root ?? '', eventos: events }
  if (bytes(content) <= sizeLimit) return content
  return { ...content, eventos: events.filter(event => event.type !== 'command_output') }
}

/** Gives saved events ids that cannot collide with the ones a new executor session hands out. */
export function unpack(content: unknown, session_id: string): { root: string | null; events: AgentEvent[] } {
  const { versao, raiz, eventos } = (content ?? {}) as { versao?: unknown; raiz?: unknown; eventos?: unknown }
  if (versao !== 1 || typeof raiz !== 'string' || !Array.isArray(eventos)) throw new Error('Conversa incompatível')
  const ids = new Map<string, string>()
  const rename = (kind: string, id: string) => {
    const key = `${kind}:${id}`
    if (!ids.has(key)) ids.set(key, `${restoredPrefix}${ids.size}`)
    return ids.get(key)!
  }
  const saved = eventos as AgentEvent[]
  const open = new Map(saved.map(event => [event.task_id, event]))
  saved.forEach(event => { if (event.type === 'task_finished') open.delete(event.task_id) })
  const ended = [...saved, ...[...open.values()].map((event): AgentEvent => ({
    type: 'task_finished', session_id, task_id: event.task_id, seq: 0, status: 'cancelled', message: 'O app foi fechado antes do fim.',
  }))]
  return {
    root: raiz || null,
    events: ended.map((event, index) => {
      const next = { ...event, session_id, task_id: rename('task', event.task_id), seq: index - ended.length }
      if ('approval_id' in next) next.approval_id = rename('approval', next.approval_id)
      if ('change_id' in next) next.change_id = rename('change', next.change_id)
      return next
    }),
  }
}

/** The conversation holds something from the person's server, so it never goes to a model outside. */
export const fromServer = (event: AgentEvent) => event.type === 'result_shown' ? event.private : event.type === 'task_finished' && event.data === true

/** What the model is told about earlier requests when a saved conversation goes on. */
export function turns(events: AgentEvent[]): Turn[] {
  return events.filter(event => event.type === 'task_started').map(({ task_id, prompt }) => {
    const own = events.filter(event => event.task_id === task_id)
    const answer = own.filter(event => event.type === 'assistant_text').at(-1)?.text
    const undone = new Set(own.filter(event => event.type === 'change_reverted').map(event => event.change_id))
    const paths = [...new Set(own.filter(event => event.type === 'change_applied').filter(event => !undone.has(event.change_id)).map(event => event.path))]
    const end = own.findLast(event => event.type === 'task_finished')
    return {
      prompt,
      ...own.some(fromServer) && { data: true },
      reply: [answer, paths.length && `(Arquivos alterados: ${paths.join(', ')})`,
        (!answer || end?.status !== 'completed') && `(${end?.message || 'Sem resposta'})`].filter(Boolean).join('\n'),
    }
  })
}

export interface Open {
  session_id: string
  title: string
  project: string
  root: string | null
  events: AgentEvent[]
  closed?: boolean
}
interface Entry {
  id: string
  revision: number
  saved: number
  busy: boolean
  latest?: Open
  snapshot?: { count: number; draft: Parameters<ConversationStore['save']>[1] }
  retry?: ReturnType<typeof setTimeout>
}

function needsSave(entry: Entry) {
  const item = entry.latest
  return Boolean(entry.snapshot || (item && item.events.length > entry.saved &&
    (item.closed || item.events.slice(entry.saved).some(event => worthSaving.has(event.type)))))
}

export type WaitForSaves = () => Promise<void> | undefined

/** Keeps open conversations on the server, one write at a time each, and lists the ones already there. */
export function useSaved(store: ConversationStore | undefined, open: Open[]) {
  const [items, setItems] = useState<ConversationSummary[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [offline, setOffline] = useState(false)
  const [problem, setProblem] = useState('')
  const [attempt, setAttempt] = useState(0)
  const entries = useRef(new Map<string, Entry>())
  const idle = useRef(new Set<() => void>())
  const mounted = useRef(false)
  const waitForSaves = useCallback<WaitForSaves>(() => {
    if (![...entries.current.values()].some(needsSave)) return
    return new Promise<void>(resolve => idle.current.add(resolve))
  }, [])

  const refresh = useCallback(async () => {
    if (!store) return
    try {
      const page = await store.list()
      setItems(page.itens)
      setNext(page.proximo)
      setOffline(false)
    } catch { setOffline(true) }
  }, [store])
  useEffect(() => { void refresh() }, [refresh])
  useLayoutEffect(() => {
    mounted.current = true
    const active = entries.current
    const waiters = idle.current
    return () => {
      mounted.current = false
      for (const entry of active.values()) {
        clearTimeout(entry.retry)
        entry.retry = undefined
      }
      waiters.forEach(resolve => resolve())
      waiters.clear()
    }
  }, [])
  useEffect(() => {
    if (!offline) return
    const timer = setInterval(() => void refresh(), retryDelay)
    return () => clearInterval(timer)
  }, [offline, refresh])

  useLayoutEffect(() => {
    if (!store) return
    const visible = new Set(open.filter(item => !item.closed).map(item => item.session_id))
    for (const item of open) {
      let entry = entries.current.get(item.session_id)
      if (!entry && !item.events.length) continue
      if (!entry) entries.current.set(item.session_id, entry = { id: crypto.randomUUID(), revision: 0, saved: 0, busy: false })
      entry.latest = item
    }
    for (const [id, current] of entries.current) {
      if (!visible.has(id) && current.latest && !current.latest.closed) {
        current.latest = { ...current.latest, closed: true }
      }
      if (!needsSave(current)) {
        if (!visible.has(id)) entries.current.delete(id)
        continue
      }
      if (current.busy || current.retry !== undefined) continue
      const item = current.latest!
      const { count, draft } = current.snapshot ??= {
        count: item.events.length,
        draft: { titulo: item.title, projeto: item.project, revisao: current.revision, conteudo: pack(item.root, item.events) },
      }
      current.busy = true
      void store.save(current.id, draft)
        .then(revision => {
          Object.assign(current, { revision, saved: count })
          current.snapshot = undefined
          setProblem('')
          void refresh()
        }, (error: { code?: string }) => {
          // Changed or deleted somewhere else: keep both by going on as a new conversation.
          if (error.code === 'conflict' || error.code === 'not_found') {
            Object.assign(current, { id: crypto.randomUUID(), revision: 0, saved: 0, snapshot: undefined })
          } else if (error.code === 'too_large') {
            current.saved = count
            current.snapshot = undefined
            setProblem('Esta conversa ficou grande demais para guardar.')
          } else if (mounted.current) {
            setOffline(true)
            current.retry = setTimeout(() => {
              current.retry = undefined
              setAttempt(value => value + 1)
            }, retryDelay)
          }
        })
        .finally(() => {
          current.busy = false
          if (mounted.current) setAttempt(value => value + 1)
        })
    }
    if (![...entries.current.values()].some(needsSave)) {
      idle.current.forEach(resolve => resolve())
      idle.current.clear()
    }
  }, [store, open, attempt, refresh])

  return {
    items, offline, problem, waitForSaves, more: next !== null,
    entry: (session_id: string) => entries.current.get(session_id)?.id,
    async showMore() {
      if (!store || !next) return
      try {
        const page = await store.list(next)
        setItems(current => [...current, ...page.itens.filter(item => !current.some(known => known.id === item.id))])
        setNext(page.proximo)
      } catch { setOffline(true) }
    },
    /** Ties a session to the saved conversation it shows, so going on updates it instead of making a copy. */
    adopt(session_id: string, id: string, revision: number, saved: number) {
      entries.current.set(session_id, { id, revision, saved, busy: false })
    },
    move(from: string, to: string) {
      const entry = entries.current.get(from)
      entries.current.delete(from)
      if (entry) entries.current.set(to, entry)
    },
    async remove(id: string) {
      await store?.delete(id)
      await refresh()
    },
  }
}

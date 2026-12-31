import { useCallback, useEffect, useRef, useState } from 'react'
import type { QueryResult, WorkspacePort } from './contract'
import { today, useLocalModel } from './localModel'
import { message } from './saving'
import { outputOf, type FilesState } from './useFiles'

const remembered = 4
/** A request and what came of it: still pending, a reply, or a failure. */
export interface Turn {
  text: string
  /** Why the code did not run, when the request was to fix it. */
  error?: string
  pending?: boolean
  reply?: string
  failure?: string
  /** The file was rewritten. */
  change?: { /** What it was. */ before: string; code: string; title: string; rows?: number; data?: QueryResult; failed: boolean; undone?: boolean }
}
type Own = { text: string; turns: Turn[] }
const nothing: Own = { text: '', turns: [] }

/** A chat about each file with a model of the person's own network, which writes or changes the file. */
export function useFileAsk(port: WorkspacePort | undefined, files: FilesState, models: string[]) {
  const [own, setOwn] = useState<Record<string, Own>>({})
  const turn = useRef<{ id: string }>(undefined)
  const { model, choose } = useLocalModel(models)
  const change = useCallback((id: string, next: (old: Own) => Partial<Own>) => setOwn(all => {
    const old = all[id] ?? nothing
    return { ...all, [id]: { ...old, ...next(old) } }
  }), [])
  const finish = useCallback((id: string, last: Partial<Turn>) =>
    change(id, ({ turns }) => ({ turns: turns.map((item, at) => at === turns.length - 1 ? { ...item, pending: false, ...last } : item) })), [change])

  const stop = useCallback(() => {
    if (!turn.current) return
    finish(turn.current.id, { failure: 'Você parou a resposta.' })
    turn.current = undefined
    void port?.stopAsking?.().catch(() => { /* the answer is dropped anyway */ })
  }, [port, finish])
  // One answer at a time: leaving the file gives it up.
  useEffect(() => { if (turn.current && turn.current.id !== files.at) stop() }, [files.at, stop])
  useEffect(() => stop, [stop])

  async function ask(id: string, text: string, error?: string) {
    const file = files.current(id)
    if (!port?.ask || !model || !file || turn.current || !text.trim()) return
    const mine = turn.current = { id }
    const pedido = text.trim()
    // Asking again takes the place of the attempt that failed.
    const before = (own[id] ?? nothing).turns.filter((item, at, all) => at < all.length - 1 || !item.failure || item.text !== pedido)
    change(id, () => ({ text: '', turns: [...before, { text: pedido, error, pending: true }] }))
    try {
      const answer = await port.ask({
        pergunta: pedido, hoje: today(), linguagem: file.tipo, codigo: file.texto.trim() ? file.texto : undefined, erro: error, anteriores: [],
        conversa: before.flatMap(({ text, reply }) => reply ? [{ pedido: text, resposta: reply }] : []).slice(-remembered),
      }, model)
      if (turn.current !== mine) return
      const now = files.current(id)
      if (!now) return
      if (!answer.codigo) return finish(id, { reply: answer.aviso || 'Não encontrei esse dado nas suas fontes.' })
      files.write(id, answer.codigo)
      files.place(id, answer.resultado ? outputOf(answer.codigo, answer.resultado) : { code: answer.codigo, running: false, error: answer.erro ?? undefined })
      finish(id, {
        reply: answer.leitura || answer.titulo || 'Pronto.',
        change: { before: now.texto, code: answer.codigo, title: answer.titulo || 'Resultado', rows: answer.resultado?.colunas.length ? answer.resultado.linhas.length : undefined, data: answer.resultado?.colunas.length ? answer.resultado : undefined, failed: Boolean(answer.erro) },
      })
    } catch (reason) {
      if (turn.current === mine) finish(id, { failure: message(reason, 'A IA não respondeu.') })
    } finally {
      if (turn.current === mine) turn.current = undefined
    }
  }

  return {
    enabled: Boolean(port?.ask), model, models, choose, stop, ask,
    of: (id: string) => {
      const { text, turns } = own[id] ?? nothing
      const last = turns.findLast(({ change }) => change && !change.undone)
      return { text, turns, pending: Boolean(turns.at(-1)?.pending), last, /** What the answer counts, for the code it belongs to. */ reading: last?.change && { code: last.change.code, text: last.reply! } }
    },
    write: (id: string, text: string) => change(id, () => ({ text })),
    clear: (id: string) => change(id, () => ({ turns: [] })),
    /** Takes back one change; the older ones stay to be taken back too. */
    undo: (id: string, undone: Turn) => {
      if (!undone.change) return
      const { before } = undone.change
      files.write(id, before)
      change(id, ({ turns }) => ({ turns: turns.map(item => item === undone ? { ...item, change: { ...undone.change!, undone: true } } : item) }))
      if (before.trim()) void files.run(id)
    },
  }
}
export type FileAskState = ReturnType<typeof useFileAsk>

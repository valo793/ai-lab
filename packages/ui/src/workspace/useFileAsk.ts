import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkspacePort } from './contract'
import { today, useLocalModel } from './localModel'
import { message } from './saving'
import { outputOf, type FilesState } from './useFiles'

/** What the AI is doing, or did last, in one file. */
type Own = { text: string; pending?: boolean; notice?: string; /** The code before the AI changed it. */ before?: string; /** What the answer counts, for the code it belongs to. */ reading?: { code: string; text: string } }

/** Asks a model of the person's own network to write or change the file on the screen. */
export function useFileAsk(port: WorkspacePort | undefined, files: FilesState, models: string[]) {
  const [own, setOwn] = useState<Record<string, Own>>({})
  const turn = useRef<{ id: string }>(undefined)
  const { model, choose } = useLocalModel(models)
  const change = useCallback((id: string, next: Partial<Own>) => setOwn(old => ({ ...old, [id]: { ...old[id] ?? { text: '' }, ...next } })), [])

  const stop = useCallback(() => {
    if (!turn.current) return
    change(turn.current.id, { pending: false })
    turn.current = undefined
    void port?.stopAsking?.().catch(() => { /* the answer is dropped anyway */ })
  }, [port, change])
  // One answer at a time: leaving the file gives it up.
  useEffect(() => { if (turn.current && turn.current.id !== files.at) stop() }, [files.at, stop])
  useEffect(() => stop, [stop])

  async function ask(id: string, text: string, error?: string) {
    const file = files.current(id)
    if (!port?.ask || !model || !file || turn.current || !text.trim()) return
    const mine = turn.current = { id }
    change(id, { pending: true, notice: undefined, before: undefined })
    try {
      const answer = await port.ask({ pergunta: text.trim(), hoje: today(), linguagem: file.tipo, codigo: file.texto.trim() ? file.texto : undefined, erro: error, anteriores: [] }, model)
      if (turn.current !== mine) return
      const now = files.current(id)
      if (!now) return
      if (!answer.codigo) return change(id, { notice: answer.aviso || 'A IA não encontrou esse dado nas suas fontes.' })
      files.write(id, answer.codigo)
      files.place(id, answer.resultado ? outputOf(answer.codigo, answer.resultado) : { code: answer.codigo, running: false, error: answer.erro ?? undefined })
      change(id, { text: '', before: now.texto, reading: answer.leitura ? { code: answer.codigo, text: answer.leitura } : undefined })
    } catch (reason) {
      if (turn.current === mine) change(id, { notice: message(reason, 'A IA não respondeu. Tente de novo.') })
    } finally {
      if (turn.current === mine) {
        turn.current = undefined
        change(id, { pending: false })
      }
    }
  }

  return {
    enabled: Boolean(port?.ask), model, models, choose, stop, ask,
    of: (id: string): Own => own[id] ?? { text: '' },
    write: (id: string, text: string) => change(id, { text, notice: undefined }),
    undo: (id: string) => {
      const before = own[id]?.before
      if (before === undefined) return
      files.write(id, before)
      change(id, { before: undefined })
      if (before.trim()) void files.run(id)
    },
  }
}
export type FileAskState = ReturnType<typeof useFileAsk>

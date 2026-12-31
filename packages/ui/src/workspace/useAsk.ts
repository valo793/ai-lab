import { useCallback, useEffect, useRef, useState } from 'react'
import type { Answer, Cell, SqlCell, WorkspacePort } from './contract'
import { drawn } from './chartModel'
import { today, useLocalModel } from './localModel'
import { message } from './saving'
import { newSql, untitled, type WorkspaceState } from './useWorkspace'

const writtenSql = /^\s*(?:select|with|from)\s/i
const previous = 4
type Pending = { notebook: string; text: string; /** The block being changed; without it the answer is a new block. */ cell?: string }
type Box = { notebook?: string; text: string; target?: string; notice?: string; /** The block as it was before the last change. */ before?: SqlCell }

/** An empty query at the end gives its place to the answer. */
export const isSpare = (cell?: Cell) => cell?.tipo === 'sql' && !cell.sql.trim() && !cell.titulo.trim()
function filled({ titulo, codigo, leitura, resultado }: Answer) {
  return { titulo, sql: codigo, leitura: leitura || undefined, vista: resultado && drawn(resultado) ? 'grafico' as const : 'tabela' as const, grafico: undefined }
}

/** The question box of the open notebook. It lives above the areas so that leaving the screen does not lose an answer. */
export function useAsk(port: WorkspacePort | undefined, workspace: WorkspaceState, models: string[]) {
  const [box, setBox] = useState<Box>({ text: '' })
  const [pending, setPending] = useState<Pending>()
  const turn = useRef<object>(undefined)
  const { current, edit, editCell, place, run, doc } = workspace
  const { model, choose } = useLocalModel(models)
  const own = box.notebook === doc?.id ? box : { text: '' }
  const change = useCallback((next: Partial<Box>) => setBox(old => {
    const notebook = current()?.id
    return { ...old.notebook === notebook ? old : { text: '' }, notebook, ...next }
  }), [current])

  const stop = useCallback(() => {
    if (!turn.current) return
    turn.current = undefined
    setPending(undefined)
    void port?.stopAsking?.().catch(() => { /* the answer is dropped anyway */ })
  }, [port])

  const open = doc?.id
  useEffect(() => { if (pending && pending.notebook !== open) stop() }, [open, pending, stop])
  useEffect(() => stop, [stop])

  async function ask(text: string, cell?: SqlCell, error?: string) {
    const notebook = current()
    if (!port?.ask || !notebook || turn.current || !text.trim()) return
    const last = notebook.celulas.at(-1)
    const spare = isSpare(last) ? last : undefined
    const add = (content: Partial<SqlCell>) => {
      const added = { ...newSql(), ...content }
      edit(({ celulas }) => ({ celulas: [...celulas.filter(item => item.id !== spare?.id), added] }))
      return added
    }
    if (!cell && writtenSql.test(text)) {
      change({ text: '', notice: undefined, before: undefined })
      return run(add({ sql: text.trim() }))
    }
    if (!model) return
    const mine = turn.current = {}
    change({ text: '', target: undefined, notice: undefined, before: undefined })
    setPending({ notebook: notebook.id, text, cell: cell?.id })
    const failed = (notice: string) => change({ text: error ? '' : text, target: error ? undefined : cell?.id, notice })
    try {
      const answer = await port.ask({
        pergunta: text.trim(), hoje: today(), linguagem: 'sql', codigo: cell?.sql, erro: error,
        anteriores: notebook.celulas.filter(item => item.tipo === 'sql' && item.sql.trim() && item.id !== cell?.id).slice(-previous)
          .map(item => ({ titulo: (item as SqlCell).titulo, sql: (item as SqlCell).sql })),
      }, model)
      if (turn.current !== mine) return
      if (!answer.codigo) return failed(answer.aviso || 'A IA não encontrou esse dado nas suas fontes.')
      const content = filled(answer)
      const now = current()?.celulas.find((item): item is SqlCell => item.id === cell?.id && item.tipo === 'sql')
      if (cell && !now) return
      if (now) {
        editCell(now.id, { ...content, titulo: error ? now.titulo : content.titulo || now.titulo })
        change({ before: now })
      }
      const id = now?.id ?? add({ ...content, titulo: content.titulo || text.trim().slice(0, 200) }).id
      if (!now && current()?.titulo === untitled) edit(() => ({ titulo: (content.titulo || text.trim()).replace(/\?$/, '').slice(0, 120) }))
      place(id, { sql: answer.codigo, running: false, data: answer.resultado ?? undefined, error: answer.erro ?? undefined })
    } catch (reason) {
      if (turn.current === mine) failed(message(reason, 'A IA não respondeu. Tente de novo.'))
    } finally {
      if (turn.current === mine) {
        turn.current = undefined
        setPending(undefined)
      }
    }
  }

  return {
    enabled: Boolean(port?.ask), model, models, ...own, pending: pending?.notebook === doc?.id ? pending : undefined, ask,
    write: (text: string) => change({ text, notice: undefined }),
    aim: (target?: string) => change({ target, notice: undefined }),
    stop: () => { const { text = '', cell } = pending ?? {}; stop(); change({ text, target: cell }) },
    undo: () => { if (own.before) { editCell(own.before.id, own.before); void run(own.before); change({ before: undefined }) } },
    choose,
  }
}
export type AskState = ReturnType<typeof useAsk>

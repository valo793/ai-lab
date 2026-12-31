import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Cell, Notebook, NotebookDraft, QueryResult, SqlCell, WorkspaceIndex, WorkspacePort } from './contract'
import { edited, message, save, type Box, type Saving } from './saving'

export type CellResult = { sql: string; running: boolean; data?: QueryResult; error?: string }
type Open = Box<Notebook> & { /** Created blank and not touched yet. */ blank?: boolean }

export const outdated = 'O serviço de dados é de uma versão anterior. Atualize-o para usar esta tela.'
export const untitled = 'Sem título'
export const newSql = (sql = ''): SqlCell => ({ id: crypto.randomUUID(), tipo: 'sql', titulo: '', sql, vista: 'tabela', recolhido: false })
const draftOf = ({ titulo, descricao, pasta, celulas }: Notebook): NotebookDraft =>
  ({ titulo: titulo.trim() || untitled, descricao, pasta, celulas })

/** What the person keeps: the list of folders, files and notebooks, and the open notebook. Reads nothing until the area opens. */
export function useWorkspace(port: WorkspacePort | undefined, active: boolean) {
  const [index, setIndex] = useState<WorkspaceIndex>()
  const [doc, setDoc] = useState<Notebook>()
  const [saving, setSaving] = useState<Saving>('saved')
  const [results, setResults] = useState<Record<string, CellResult>>({})
  const [failure, setFailure] = useState('')
  /** What was just created, so its name can be typed right away. */
  const [fresh, setFresh] = useState('')
  const box = useRef<Open>(undefined)
  const runs = useRef(new Map<string, number>())

  const refresh = useCallback(async () => {
    if (!port) return
    try {
      const next = await port.list()
      if (!next.arquivos) throw { message: outdated }
      setIndex(next)
      setFailure('')
    } catch (error) { setFailure(message(error, 'Não foi possível abrir o workspace.')) }
  }, [port])

  const way = useMemo(() => ({
    send: (doc: Notebook) => port!.saveNotebook(doc.id, { ...draftOf(doc), revisao: doc.revisao }),
    open: (current: Box<Notebook>) => box.current === current,
    tell: (state: Saving, reason?: string) => {
      setSaving(state)
      if (reason || state === 'saved') setFailure(reason ?? '')
      if (state !== 'saved' || !box.current) return
      const { id, titulo, descricao, pasta, alterado_em } = box.current.doc
      setIndex(old => old && { ...old, notebooks: old.notebooks.map(item => item.id === id ? { ...item, titulo: titulo.trim() || untitled, descricao, pasta, alterado_em } : item) })
    }
  }), [port])

  /** False when the open notebook still has changes only this window knows. */
  const settle = useCallback(async () => {
    const current = box.current
    if (!current) return true
    if (current.saved < current.version || current.busy) await save(current, way)
    return current.saved === current.version
  }, [way])

  const waitForSaves = useCallback(() => {
    const current = box.current
    return current && current.saved < current.version ? save(current, way) : undefined
  }, [way])

  const run = useCallback(async ({ id, sql }: SqlCell) => {
    if (!port || !sql.trim()) return
    const turns = runs.current
    const turn = (turns.get(id) ?? 0) + 1
    turns.set(id, turn)
    setResults(old => ({ ...old, [id]: { ...old[id], sql, running: true } }))
    const done = await port.query(sql).then(data => ({ data }), error => ({ error: message(error, 'Não foi possível rodar a consulta.') }))
    // An answer that arrives late, or after another notebook opened, is dropped.
    if (runs.current === turns && turns.get(id) === turn) setResults(old => ({ ...old, [id]: { sql, running: false, ...done } }))
  }, [port])

  const current = useCallback(() => box.current?.doc, [])
  /** Shows a result that came with the query, and drops any run still on its way. */
  const place = useCallback((id: string, result: CellResult) => {
    runs.current.set(id, (runs.current.get(id) ?? 0) + 1)
    setResults(old => ({ ...old, [id]: result }))
  }, [])

  const runAll = useCallback(async () => {
    const current = box.current
    for (const { id } of current?.doc.celulas ?? []) {
      const cell = box.current === current && current?.doc.celulas.find(item => item.id === id)
      if (cell && cell.tipo === 'sql') await run(cell)
    }
  }, [run])

  const show = useCallback((next: Notebook) => {
    box.current = { doc: next, version: 0, saved: 0 }
    runs.current = new Map()
    setResults({})
    setDoc(next)
    setSaving('saved')
    void runAll()
  }, [runAll])

  const act = useCallback(async <T,>(work: () => Promise<T>, otherwise: string) => {
    try {
      setFailure('')
      return await work()
    } catch (error) {
      setFailure(message(error, otherwise))
    }
  }, [])

  const creating = useRef(false)
  /** One creation at a time. */
  const create = useCallback(async <T,>(work: () => Promise<T>, otherwise: string) => {
    if (creating.current) return
    creating.current = true
    const made = await act(work, otherwise)
    creating.current = false
    return made
  }, [act])

  const wasActive = useRef(false)
  useEffect(() => {
    if (active && !wasActive.current) void refresh().then(runAll)
    wasActive.current = active
  }, [active, refresh, runAll])
  useEffect(() => () => clearTimeout(box.current?.timer), [])

  const actions = useMemo(() => {
    const edit = (change: (doc: Notebook) => Partial<NotebookDraft>) => {
      const current = box.current
      if (!current) return
      edited(current, { ...current.doc, ...change(current.doc) }, way)
      setDoc(current.doc)
      setSaving(old => old === 'conflict' ? old : 'saving')
    }
    /** True when the notebook is on the screen. */
    const openNotebook = async (id: string) => {
      if (box.current?.doc.id === id) return true
      return await act(async () => {
        if (!port || !await settle()) return false
        setFresh('')
        show(await port.openNotebook(id))
        return true
      }, 'Não foi possível abrir o notebook.') ?? false
    }
    /** False when it still has changes only this window knows. */
    const closeNotebook = async (id: string) => {
      if (box.current?.doc.id !== id) return true
      if (!await settle()) return false
      box.current = undefined
      setDoc(undefined)
      return true
    }
    const createNotebook = (input: Partial<NotebookDraft> = {}) => create(async () => {
      const open = box.current
      if (open?.blank && open.version === 0 && !input.celulas && open.doc.pasta === (input.pasta ?? null)) return open.doc.id
      if (!port || !await settle()) return
      const created = await port.createNotebook({ titulo: untitled, celulas: [newSql()], ...input })
      await refresh()
      show(created)
      box.current!.blank = !input.celulas
      setFresh(created.id)
      return created.id
    }, 'Não foi possível criar o notebook.')
    return {
      edit, openNotebook, closeNotebook, createNotebook,
      editCell: (id: string, change: Partial<SqlCell> | Partial<Cell>) => edit(({ celulas }) =>
        ({ celulas: celulas.map(cell => cell.id === id ? { ...cell, ...change } as Cell : cell) })),
      createFolder: (pai: string | null) => create(async () => {
        if (!port) return
        const { id } = await port.createFolder({ nome: 'Nova pasta', pai })
        await refresh()
        setFresh(id)
        return id
      }, 'Não foi possível criar a pasta.'),
      updateFolder: (id: string, input: { nome: string; descricao: string }) => act(async () => {
        await port?.updateFolder(id, input)
        await refresh()
      }, 'Não foi possível guardar a pasta.'),
      deleteFolder: (id: string) => act(async () => {
        await port?.deleteFolder(id)
        await refresh()
      }, 'Não foi possível apagar a pasta.'),
      /** True when it is gone. */
      deleteNotebook: (id: string) => act(async () => {
        // Another notebook may be the open one, with words not saved yet.
        const current = box.current?.doc.id === id ? box.current : undefined
        clearTimeout(current?.timer)
        await current?.busy
        await port?.deleteNotebook(id)
        if (current && box.current === current) {
          box.current = undefined
          setDoc(undefined)
        }
        await refresh()
        return true
      }, 'Não foi possível apagar o notebook.'),
      /** Leaves a conflict by keeping one side: the saved version, or this one as a new notebook. */
      resolve: (keepMine: boolean) => act(async () => {
        const mine = box.current?.doc
        if (!port || !mine) return
        const next = keepMine ? await port.createNotebook({ ...draftOf(mine), titulo: `${draftOf(mine).titulo.slice(0, 112)} (cópia)`, pasta: null }) : await port.openNotebook(mine.id)
        show(next)
        await refresh()
      }, 'Não foi possível abrir a versão guardada.')
    }
  }, [port, act, create, refresh, settle, show, way])

  return { index, doc, saving, results, failure, fresh, setFresh, current, place, run, runAll, refresh, act, create, waitForSaves, download: port?.download, ...actions }
}
export type WorkspaceState = ReturnType<typeof useWorkspace>

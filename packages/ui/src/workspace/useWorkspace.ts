import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Cell, Folder, Notebook, NotebookDraft, NotebookSummary, QueryResult, SqlCell, WorkspacePort } from './contract'

const saveDelay = 700
const retryDelay = 5000
export type Saving = 'saved' | 'saving' | 'failed' | 'conflict'
export type CellResult = { sql: string; running: boolean; data?: QueryResult; error?: string }
export type View = { folder: string | null; notebook?: undefined } | { notebook: string }
type Open = { doc: Notebook; version: number; saved: number; /** Created blank and not touched yet. */ blank?: boolean; busy?: Promise<void>; timer?: ReturnType<typeof setTimeout> }

const message = (error: unknown, otherwise: string) =>
  error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : otherwise
const code = (error: unknown) => error && typeof error === 'object' && 'code' in error ? error.code : undefined
export const untitled = 'Sem título'
export const newSql = (sql = ''): SqlCell => ({ id: crypto.randomUUID(), tipo: 'sql', titulo: '', sql, vista: 'tabela', recolhido: false })
const draftOf = ({ titulo, descricao, pasta, celulas }: Notebook): NotebookDraft =>
  ({ titulo: titulo.trim() || untitled, descricao, pasta, celulas })

/** Folders, the open notebook, its results and its saving. Reads nothing until the area opens. */
export function useWorkspace(port: WorkspacePort | undefined, active: boolean) {
  const [index, setIndex] = useState<{ pastas: Folder[]; notebooks: NotebookSummary[] }>()
  const [view, setView] = useState<View>({ folder: null })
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
      setIndex(await port.list())
      setFailure('')
    } catch (error) { setFailure(message(error, 'Não foi possível abrir o workspace.')) }
  }, [port])

  const push = useCallback((current: Open): Promise<void> => {
    clearTimeout(current.timer)
    if (!port) return Promise.resolve()
    return current.busy ??= (async () => {
      while (current.saved < current.version) {
        const { version } = current
        setSaving('saving')
        try {
          const receipt = await port.saveNotebook(current.doc.id, { ...draftOf(current.doc), revisao: current.doc.revisao })
          current.doc = { ...current.doc, ...receipt }
          current.saved = version
        } catch (error) {
          const lost = code(error) === 'conflict' || code(error) === 'not_found'
          setSaving(lost ? 'conflict' : 'failed')
          if (!lost) setFailure(`${message(error, 'O serviço não respondeu.')} O que você escreveu continua aqui.`)
          if (!lost) current.timer = setTimeout(() => { if (box.current === current) void push(current) }, retryDelay)
          return
        }
      }
      setSaving('saved')
      setFailure('')
      const { id, titulo, descricao, pasta, alterado_em } = current.doc
      setIndex(old => old && { ...old, notebooks: old.notebooks.map(item => item.id === id ? { ...item, titulo: titulo.trim() || untitled, descricao, pasta, alterado_em } : item) })
    })().finally(() => { current.busy = undefined })
  }, [port])

  /** False when the open notebook still has changes only this window knows. */
  const settle = useCallback(async () => {
    const current = box.current
    if (!current) return true
    await push(current)
    return current.saved === current.version
  }, [push])

  const waitForSaves = useCallback(() => {
    const current = box.current
    return current && current.saved < current.version ? push(current) : undefined
  }, [push])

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
    setView({ notebook: next.id })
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
  const create = useCallback(async (work: () => Promise<void>, otherwise: string) => {
    if (creating.current) return
    creating.current = true
    await act(work, otherwise)
    creating.current = false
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
      current.doc = { ...current.doc, ...change(current.doc) }
      current.version += 1
      setDoc(current.doc)
      setSaving(old => old === 'conflict' ? old : 'saving')
      clearTimeout(current.timer)
      current.timer = setTimeout(() => void push(current), saveDelay)
    }
    const openNotebook = (id: string) => act(async () => {
      if (!port || !await settle()) return
      setFresh('')
      show(await port.openNotebook(id))
    }, 'Não foi possível abrir o notebook.')
    const openFolder = async (folder: string | null) => {
      if (!await settle()) return
      box.current = undefined
      setDoc(undefined)
      setFresh('')
      setFailure('')
      setView({ folder })
      await refresh()
    }
    const createNotebook = (input: Partial<NotebookDraft> = {}) => create(async () => {
      const open = box.current
      if (open?.blank && open.version === 0 && !input.celulas && open.doc.pasta === (input.pasta ?? null)) return
      if (!port || !await settle()) return
      const created = await port.createNotebook({ titulo: untitled, celulas: [newSql()], ...input })
      await refresh()
      show(created)
      box.current!.blank = !input.celulas
      setFresh(created.id)
    }, 'Não foi possível criar o notebook.')
    return {
      edit, openNotebook, openFolder, createNotebook,
      editCell: (id: string, change: Partial<SqlCell> | Partial<Cell>) => edit(({ celulas }) =>
        ({ celulas: celulas.map(cell => cell.id === id ? { ...cell, ...change } as Cell : cell) })),
      createFolder: (pai: string | null) => create(async () => {
        if (!port) return
        const { id } = await port.createFolder({ nome: 'Nova pasta', pai })
        await openFolder(id)
        setFresh(id)
      }, 'Não foi possível criar a pasta.'),
      updateFolder: (id: string, input: { nome: string; descricao: string }) => act(async () => {
        await port?.updateFolder(id, input)
        await refresh()
      }, 'Não foi possível guardar a pasta.'),
      deleteFolder: (folder: Folder) => act(async () => {
        await port?.deleteFolder(folder.id)
        await openFolder(folder.pai)
      }, 'Não foi possível apagar a pasta.'),
      deleteNotebook: (id: string, folder: string | null) => act(async () => {
        const current = box.current
        clearTimeout(current?.timer)
        await current?.busy
        await port?.deleteNotebook(id)
        box.current = undefined
        await openFolder(folder)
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
  }, [port, act, create, push, refresh, settle, show])

  return { index, view, doc, saving, results, failure, fresh, current, place, run, runAll, refresh, waitForSaves, ...actions }
}
export type WorkspaceState = ReturnType<typeof useWorkspace>

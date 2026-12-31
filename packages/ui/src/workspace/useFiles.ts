import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CodeFile, Language, PythonResult, QueryResult, WorkspacePort } from './contract'
import { edited, message, save, type Box, type Saving } from './saving'
import type { WorkspaceState } from './useWorkspace'

export type Tab = { id: string; kind: 'file' | 'notebook' }
export type Output = { /** The code that made it. */ code: string; running: boolean; data?: QueryResult; saida?: string; error?: string }
/** How the person chose to see a result. */
export type Look = { vista?: 'tabela' | 'grafico'; grafico?: { x: string; y: string } }

export const fileName = ({ nome, tipo }: { nome: string; tipo: Language }) => `${nome}.${tipo === 'sql' ? 'sql' : 'py'}`
const without = <T,>(items: Record<string, T>, id: string) => Object.fromEntries(Object.entries(items).filter(([key]) => key !== id))
export const outputOf = (code: string, { erro, saida, ...data }: QueryResult & Partial<PythonResult>): Output =>
  ({ code, running: false, saida, ...(erro ? { error: erro } : { data }) })

function freeName(taken: string[]) {
  for (let at = 1; ; at++) {
    const name = at === 1 ? 'sem_titulo' : `sem_titulo_${at}`
    if (!taken.includes(name)) return name
  }
}

/** The open tabs. Each file keeps its text, its saving and its last result while the tab is open. */
export function useFiles(port: WorkspacePort | undefined, workspace: WorkspaceState) {
  const { act, create: once, refresh, index, setFresh, openNotebook: showNotebook, closeNotebook, createNotebook: newNotebook, deleteNotebook } = workspace
  const [tabs, setTabs] = useState<Tab[]>([])
  const [at, setAt] = useState<string>()
  const [docs, setDocs] = useState<Record<string, CodeFile>>({})
  const [saving, setSaving] = useState<Record<string, Saving>>({})
  const [outputs, setOutputs] = useState<Record<string, Output>>({})
  const [looks, setLooks] = useState<Record<string, Look>>({})
  const [failure, setFailure] = useState('')
  const boxes = useRef(new Map<string, Box<CodeFile>>())
  const turns = useRef(new Map<string, number>())
  const list = useRef<Tab[]>([])
  /** The last tab asked for: a file that opens late does not take the screen. */
  const wanted = useRef<string>(undefined)
  /** The editor on the screen, for the sidebar to write in it. */
  const field = useRef<HTMLTextAreaElement>(null)

  const wayOf = useCallback((id: string) => ({
    send: ({ texto, revisao }: CodeFile) => port!.saveFile(id, { texto, revisao }),
    open: (box: Box<CodeFile>) => boxes.current.get(id) === box,
    tell: (state: Saving, reason?: string) => {
      if (!boxes.current.has(id)) return
      setSaving(old => ({ ...old, [id]: state }))
      if (reason || state === 'saved') setFailure(reason ?? '')
    }
  }), [port])

  const waitForSaves = useCallback(() => {
    const waiting = [...boxes.current].filter(([, box]) => box.saved < box.version).map(([id, box]) => save(box, wayOf(id)))
    return waiting.length ? Promise.all(waiting).then(() => {}) : undefined
  }, [wayOf])

  useEffect(() => { const open = boxes.current; return () => open.forEach(box => clearTimeout(box.timer)) }, [])

  const actions = useMemo(() => {
    const arrange = (tabs: Tab[]) => { list.current = tabs; setTabs(tabs) }
    const select = (tab: Tab) => {
      if (!list.current.some(({ id }) => id === tab.id)) arrange([...list.current, tab])
      if (wanted.current === tab.id) setAt(tab.id)
    }
    const put = (file: CodeFile) => {
      boxes.current.set(file.id, { doc: file, version: 0, saved: 0 })
      setDocs(old => ({ ...old, [file.id]: file }))
      setSaving(old => ({ ...old, [file.id]: 'saved' }))
    }
    const drop = (id: string) => {
      clearTimeout(boxes.current.get(id)?.timer)
      boxes.current.delete(id)
      turns.current.set(id, (turns.current.get(id) ?? 0) + 1)
      setDocs(old => without(old, id))
      setOutputs(old => without(old, id))
      setLooks(old => without(old, id))
    }

    async function open(id: string) {
      wanted.current = id
      if (!boxes.current.has(id)) {
        const file = await act(async () => port?.openFile(id), 'Não foi possível abrir o arquivo.')
        if (!file) return
        if (!boxes.current.has(id)) put(file)
      }
      select({ id, kind: 'file' })
    }
    async function openNotebook(id: string) {
      wanted.current = id
      if (await showNotebook(id)) select({ id, kind: 'notebook' })
    }
    /** Brings the file without a tab, for a screen that edits it in its own place. */
    const load = (id: string) => act(async () => {
      if (!port || boxes.current.has(id)) return
      const file = await port.openFile(id)
      if (!boxes.current.has(id)) put(file)
    }, 'Não foi possível abrir o arquivo.')
    const show = (tab: Tab) => tab.kind === 'file' ? open(tab.id) : openNotebook(tab.id)

    /** Takes the tab away and shows its neighbour. */
    async function leave(id: string) {
      const position = list.current.findIndex(tab => tab.id === id)
      const rest = list.current.filter(tab => tab.id !== id)
      arrange(rest)
      if (wanted.current !== id) return
      const next = rest[Math.max(0, position - 1)]
      wanted.current = next?.id
      setAt(undefined)
      if (next) await show(next)
    }
    async function close(tab: Tab) {
      if (tab.kind === 'notebook') {
        if (!await closeNotebook(tab.id)) return
      } else {
        const box = boxes.current.get(tab.id)
        if (box && (box.saved < box.version || box.busy)) await save(box, wayOf(tab.id))
        // The words are only here: the tab stays until they are saved.
        if (box && box.saved < box.version) return
        drop(tab.id)
      }
      await leave(tab.id)
    }

    async function change(id: string, input: { nome: string } | { pasta: string | null }) {
      await act(async () => {
        await port?.saveFile(id, input)
        const box = boxes.current.get(id)
        if (box) {
          box.doc = { ...box.doc, ...input }
          setDocs(old => ({ ...old, [id]: box.doc }))
        }
        await refresh()
      }, 'Não foi possível guardar o arquivo.')
    }
    function write(id: string, texto: string) {
      const box = boxes.current.get(id)
      if (!box) return
      edited(box, { ...box.doc, texto }, wayOf(id))
      setDocs(old => ({ ...old, [id]: box.doc }))
      setSaving(old => ({ ...old, [id]: old[id] === 'conflict' ? 'conflict' : 'saving' }))
    }
    async function run(id: string) {
      const file = boxes.current.get(id)?.doc
      if (!port || !file?.texto.trim()) return
      const turn = (turns.current.get(id) ?? 0) + 1
      turns.current.set(id, turn)
      setOutputs(old => ({ ...old, [id]: { ...old[id], code: file.texto, running: true } }))
      const done = await (file.tipo === 'sql' ? port.query(file.texto) : port.runPython(file.texto))
        .then(data => outputOf(file.texto, data), error => ({ code: file.texto, running: false, error: message(error, 'Não foi possível rodar.') }))
      if (turns.current.get(id) === turn) setOutputs(old => ({ ...old, [id]: done }))
    }

    return {
      open, load, openNotebook, show, close, write, run,
      current: (id: string) => boxes.current.get(id)?.doc,
      rename: (id: string, nome: string) => change(id, { nome }),
      move: (id: string, pasta: string | null) => change(id, { pasta }),
      look: (id: string, change: Look) => setLooks(old => ({ ...old, [id]: { ...old[id], ...change } })),
      /** Shows a result that came with the code, or none, and drops any run still on its way. */
      place: (id: string, output?: Output) => {
        turns.current.set(id, (turns.current.get(id) ?? 0) + 1)
        setOutputs(old => Object.fromEntries([...Object.entries(old).filter(([key]) => key !== id), ...output ? [[id, output]] : []]))
      },
      createNotebook: async (pasta: string | null = null) => {
        const id = await newNotebook({ pasta })
        if (!id) return
        wanted.current = id
        select({ id, kind: 'notebook' })
      },
      remove: (id: string) => act(async () => {
        await port?.deleteFile(id)
        drop(id)
        await leave(id)
        await refresh()
      }, 'Não foi possível apagar o arquivo.'),
      removeNotebook: async (id: string) => { if (await deleteNotebook(id)) await leave(id) },
      /** Leaves a conflict by keeping one side: the saved version, or this one as a new file. */
      resolve: (id: string, keepMine: boolean) => act(async () => {
        const mine = boxes.current.get(id)?.doc
        if (!port || !mine) return
        const next = keepMine ? await port.createFile({ nome: `${mine.nome.slice(0, 110)}_copia`, tipo: mine.tipo, texto: mine.texto, pasta: null }) : await port.openFile(id)
        drop(id)
        put(next)
        arrange(list.current.map(tab => tab.id === id ? { ...tab, id: next.id } : tab))
        wanted.current = next.id
        setAt(next.id)
        await refresh()
      }, 'Não foi possível abrir a versão guardada.'),
      make: async (tipo: Language, taken: string[], { texto = '', nome, pasta = null, quiet = false }: { texto?: string; nome?: string; pasta?: string | null; /** Without a tab. */ quiet?: boolean } = {}) => {
        const file = await once(async () => port?.createFile({ nome: nome ?? freeName(taken), tipo, texto, pasta }), 'Não foi possível criar o arquivo.')
        if (!file) return
        put(file)
        if (!quiet) {
          wanted.current = file.id
          select({ id: file.id, kind: 'file' })
          setFresh(nome ? '' : file.id)
        }
        await refresh()
        return file.id
      },
    }
  }, [port, act, once, refresh, setFresh, showNotebook, closeNotebook, newNotebook, deleteNotebook, wayOf])

  const { make, ...rest } = actions
  return {
    ...rest, tabs, at, docs, saving, outputs, looks, failure, field, waitForSaves, download: port?.download,
    create: (tipo: Language, input?: Parameters<typeof make>[2]) => make(tipo, index?.arquivos.map(({ nome }) => nome) ?? [], input),
  }
}
export type FilesState = ReturnType<typeof useFiles>

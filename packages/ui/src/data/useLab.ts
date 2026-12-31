import { useCallback, useEffect, useRef, useState } from 'react'
import type { DataPort, LabPipeline, LabPort } from './contract'
import { reason } from './useData'

const CALM = 30_000, BUSY = 1_500
const code = (error: unknown) => (error as { code?: string } | undefined)?.code

/** The pipelines the person builds, kept fresh while the area is open. */
export function useLab(data: DataPort | undefined, active: boolean) {
  const port = data?.lab
  const [pipelines, setPipelines] = useState<LabPipeline[]>()
  /** One of them, or the form of a new one. */
  const [at, setAt] = useState<string>()
  const [failure, setFailure] = useState('')
  const [saving, setSaving] = useState(false)
  /** An older answer of the list must not undo what was just saved. */
  const changes = useRef(0)
  const busy = pipelines?.some(({ rodando }) => rodando) ?? false

  const load = useCallback(async () => {
    if (!port) return
    const before = changes.current
    try {
      const next = await port.list()
      if (changes.current === before) setPipelines(next)
    } catch (error) {
      // An older service has none; the pipelines of the sources still show.
      if (code(error) !== 'not_found') setFailure(reason(error, 'Não foi possível abrir as suas pipelines.'))
    }
  }, [port])

  useEffect(() => {
    if (!active) return
    let here = true
    let clock: ReturnType<typeof setTimeout>
    const look = async () => {
      await load()
      if (here) clock = setTimeout(() => void look(), busy ? BUSY : CALM)
    }
    void look()
    return () => { here = false; clearTimeout(clock) }
  }, [active, busy, load])

  /** One change at a time. False when it did not happen, and the screen says why. */
  const change = useCallback(async <T,>(work: (port: LabPort) => Promise<T>, otherwise: string): Promise<T | undefined> => {
    if (!port) return
    changes.current += 1
    setSaving(true)
    setFailure('')
    try {
      return await work(port)
    } catch (error) {
      setFailure(code(error) === 'conflict' ? 'Esta pipeline mudou em outra janela. Veja como ela está agora e tente de novo.' : reason(error, otherwise))
      if (code(error) === 'conflict') { changes.current += 1; void load() }
    } finally {
      changes.current += 1
      setSaving(false)
    }
  }, [port, load])
  const keep = (next: LabPipeline) => {
    setPipelines(old => [...(old ?? []).filter(({ id }) => id !== next.id), next].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')))
    return next
  }

  return {
    pipelines, pipeline: pipelines?.find(({ id }) => id === at), creating: at === 'new', failure, saving,
    go: (id: string | undefined) => { setFailure(''); setAt(id) },
    /** Goes there and keeps what went wrong on the screen. */
    show: setAt,
    create: (nome: string) => change(async port => { return keep(await port.create(nome)) }, 'Não foi possível criar a pipeline.'),
    save: (pipeline: LabPipeline, input: Omit<Parameters<LabPort['save']>[1], 'revisao'>) =>
      change(async port => keep(await port.save(pipeline.id, { ...input, revisao: pipeline.revisao })), 'Não foi possível guardar a pipeline.'),
    remove: (id: string) => change(async port => { await port.remove(id); setPipelines(old => old?.filter(item => item.id !== id)); setAt(undefined) }, 'Não foi possível apagar a pipeline.'),
    run: (id: string) => change(async port => { await port.run(id); setPipelines(old => old?.map(item => item.id === id ? { ...item, rodando: true } : item)) }, 'Não foi possível começar.'),
  }
}
export type LabState = ReturnType<typeof useLab>

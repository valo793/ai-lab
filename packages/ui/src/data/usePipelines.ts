import { useCallback, useEffect, useRef, useState } from 'react'
import { outdated } from '../workspace/useWorkspace'
import type { DataPort, Pipeline, PipelineRuns } from './contract'
import { reason } from './useData'

/** The last answers of each service, to show at once while the new one comes. */
const kept = new WeakMap<object, Map<string, unknown>>()

/** Asks once when it appears and again on demand. Use it in a component keyed by what it asks for. With `keep`, it starts with the last answer. */
export function useAnswer<T>(ask: () => Promise<T>, otherwise: string, keep?: { of: object; as: string }) {
  const { of, as = '' } = keep ?? {}
  const [data, setData] = useState(() => of && kept.get(of)?.get(as) as T | undefined)
  const [failure, setFailure] = useState('')
  const [tries, setTries] = useState(0)
  const request = useRef(ask)
  useEffect(() => {
    let here = true
    const show = (answer?: T) => {
      if (of) kept.set(of, (kept.get(of) ?? new Map<string, unknown>()).set(as, answer))
      if (here) setData(answer)
    }
    // An old answer must not hide that the new one failed.
    request.current().then(show, error => { show(); if (here) setFailure(reason(error, otherwise)) })
    return () => { here = false }
  }, [tries, otherwise, of, as])
  return { data, failure, retry: () => { setFailure(''); setTries(old => old + 1) } }
}

const CALM = 30_000, BUSY = 2_000
/** The time a run asked here has to show up in the list. */
const PATIENCE = 20_000

/** The automations and the runs of the one on the screen, kept fresh while the area is open. */
export function usePipelines(port: DataPort | undefined, active: boolean) {
  const [pipelines, setPipelines] = useState<Pipeline[]>()
  const [chosen, setChosen] = useState<string>()
  const [stageId, setStageId] = useState<string>()
  const [runs, setRuns] = useState<PipelineRuns>()
  const [failure, setFailure] = useState('')
  const [refused, setRefused] = useState('')
  const [asked, setAsked] = useState<{ after?: string; at: number }>()

  const load = useCallback(async () => {
    if (!port) return
    setFailure('')
    try {
      setPipelines(await port.pipelines())
    } catch (error) {
      const { code } = error as { code?: string }
      setFailure(code === 'not_found' ? outdated : reason(error, 'Não foi possível abrir as pipelines.'))
    }
  }, [port])
  // Each visit reads them again.
  useEffect(() => { if (active) void load() }, [active, load])

  const pipeline = pipelines?.find(({ id }) => id === chosen) ?? pipelines?.[0]
  const source = pipeline?.execucoes && pipeline.id
  const newest = runs?.itens[0]
  const waiting = Boolean(asked) && newest?.id === asked?.after
  const running = newest?.situacao === 'rodando'
  const busy = waiting || running

  useEffect(() => {
    if (!port || !active || !source) return
    let here = true
    let clock: ReturnType<typeof setTimeout>
    const look = async () => {
      try {
        const next = await port.runs(source)
        if (!here) return
        setRuns(next)
        setFailure('')
      } catch (error) {
        if (here) setFailure(reason(error, 'Não foi possível ver as execuções.'))
      }
      if (!here) return
      setAsked(old => old && Date.now() - old.at > PATIENCE ? undefined : old)
      clock = setTimeout(() => void look(), busy ? BUSY : CALM)
    }
    void look()
    return () => { here = false; clearTimeout(clock) }
  }, [port, active, source, busy])

  async function start() {
    if (!port || !source || busy) return
    setRefused('')
    setAsked({ after: newest?.id, at: Date.now() })
    try { await port.start(source) } catch (error) {
      setAsked(undefined)
      setRefused(reason(error, 'Não foi possível começar.'))
    }
  }
  const go = (id: string) => { if (id !== pipeline?.id) { setRuns(undefined); setAsked(undefined); setRefused('') } setChosen(id); setStageId(undefined) }

  return { pipelines, pipeline, stage: pipeline?.etapas.find(({ id }) => id === stageId), runs, failure: failure || refused, waiting, running, go, look: setStageId, start, retry: load }
}
export type PipelinesState = ReturnType<typeof usePipelines>

import { useCallback, useEffect, useRef, useState } from 'react'
import type { DataPort, FileContent, Pipeline, StageFile, StageFiles } from './contract'
import { outdated } from '../workspace/useWorkspace'
import { reason } from './useData'

/** The pipelines, the files of the stage on the screen and the open file. Reads nothing until the area is open. */
export function usePipelines(port: DataPort | undefined, active: boolean) {
  const [pipelines, setPipelines] = useState<Pipeline[]>()
  const [at, setAt] = useState<{ source: string; stage: string }>()
  const [files, setFiles] = useState<StageFiles>()
  const [opened, setOpened] = useState<{ file: StageFile; content?: FileContent }>()
  const [failure, setFailure] = useState('')
  // An answer only counts while the person is still where they asked for it.
  const turn = useRef(0)
  const place = useRef<typeof at>(undefined)

  const ask = useCallback(async <T,>(request: Promise<T>, otherwise: string, show: (answer: T) => void) => {
    const mine = ++turn.current
    setFailure('')
    try {
      const answer = await request
      if (mine === turn.current) show(answer)
    } catch (error) {
      if (mine === turn.current) setFailure(reason(error, otherwise))
    }
  }, [])

  const go = useCallback((source: string, stage: string) => {
    if (!port) return
    if (place.current?.source !== source || place.current.stage !== stage) setFiles(undefined)
    place.current = { source, stage }
    setAt(place.current)
    setOpened(undefined)
    void ask(port.files(source, stage), 'Não foi possível ver os arquivos desta etapa.', setFiles)
  }, [port, ask])

  const load = useCallback(() => {
    if (!port) return
    const found = port.pipelines().catch((error: { code?: string }) => { throw error.code === 'not_found' ? { message: outdated } : error })
    void ask(found, 'Não foi possível abrir as pipelines.', found => {
      setPipelines(found)
      const [first] = found
      const next = place.current ?? (first?.etapas.length ? { source: first.id, stage: first.etapas[0].id } : undefined)
      if (next) go(next.source, next.stage)
    })
  }, [port, ask, go])

  useEffect(() => { if (active) load() }, [active, load])

  function open(file: StageFile) {
    if (!port || !at) return
    setOpened({ file })
    void ask(port.file(at.source, at.stage, file.caminho), 'Não foi possível abrir este arquivo.', content => setOpened({ file, content }))
  }
  function close() {
    turn.current++
    setOpened(undefined)
    setFailure('')
  }

  const pipeline = pipelines?.find(({ id }) => id === at?.source)
  return { pipelines, pipeline, stage: pipeline?.etapas.find(({ id }) => id === at?.stage), files, opened, failure, go, open, close, retry: () => opened ? open(opened.file) : load() }
}
export type PipelinesState = ReturnType<typeof usePipelines>

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ModelInfo } from './contract'

const firstLocal = (models: ModelInfo[]) => models.find(model => !model.data_policy)?.id

export type Stage = 'connecting' | 'preparing' | 'ready' | 'failed'

/** Looks for the server until it answers, then loads the first model once. Models outside the network are never contacted here. Later it only keeps the list of models fresh. */
export function useStartup(listModels: () => Promise<ModelInfo[]>, prepareModel: (model: string) => Promise<void>) {
  const [models, setModels] = useState<ModelInfo[]>([])
  const [stage, setStage] = useState<Stage>('connecting')
  const [message, setMessage] = useState('')
  const [entered, setEntered] = useState(false)
  const asked = useRef(false)
  const revision = useRef({ request: 0 })
  const refreshModels = useCallback(async () => {
    const request = ++revision.current.request
    const found = await listModels().catch(() => [])
    if (request === revision.current.request) setModels(found)
    return found
  }, [listModels])

  const prepare = useCallback((model: string) => {
    asked.current = true
    setStage('preparing')
    prepareModel(model).then(() => setStage('ready'), (error: unknown) => {
      setMessage(error && typeof error === 'object' && 'message' in error ? String(error.message) : '')
      setStage('failed')
    })
  }, [prepareModel])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    let active = true
    const requests = revision.current
    async function refresh() {
      const found = document.hidden && asked.current ? undefined : await refreshModels()
      if (!active) return
      if (firstLocal(found ?? []) && !asked.current) prepare(firstLocal(found!)!)
      timer = setTimeout(refresh, asked.current ? 10_000 : 1000)
    }
    void refresh()
    return () => { active = false; requests.request++; clearTimeout(timer) }
  }, [refreshModels, prepare])

  return {
    models, entered, refreshModels, stage, message, model: firstLocal(models),
    onEnter: useCallback(() => setEntered(true), []),
    onRetry: () => {
      const model = firstLocal(models)
      if (model) return prepare(model)
      asked.current = false
      setStage('connecting')
    },
  }
}

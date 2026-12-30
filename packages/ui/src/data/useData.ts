import { useCallback, useEffect, useRef, useState } from 'react'
import type { DataCatalog, DataItem, DataPort } from './contract'

const reason = (error: unknown, otherwise: string) =>
  error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : otherwise

/** Reads nothing until the person opens the area. */
export function useData(port: DataPort | undefined, open: boolean) {
  const [catalog, setCatalog] = useState<DataCatalog>()
  const [selected, setSelected] = useState<string>()
  const [item, setItem] = useState<DataItem>()
  const [failure, setFailure] = useState('')
  const [deciding, setDeciding] = useState(false)
  const latest = useRef<string>(undefined)

  const select = useCallback(async (id: string) => {
    if (!port) return
    latest.current = id
    setSelected(id)
    setFailure('')
    try {
      const next = await port.item(id)
      if (latest.current === id) setItem(next)
    } catch (error) {
      if (latest.current === id) setFailure(reason(error, 'Não foi possível abrir este item.'))
    }
  }, [port])

  const load = useCallback(async () => {
    if (!port) return
    setFailure('')
    try {
      const next = await port.catalog()
      setCatalog(next)
      const id = latest.current ?? next.conceitos[0]?.id ?? next.fontes.flatMap(source => source.camadas).flatMap(layer => layer.tabelas)[0]?.id
      if (id) await select(id)
    } catch (error) {
      setFailure(reason(error, 'Não foi possível abrir os dados.'))
    }
  }, [port, select])

  const started = useRef(false)
  useEffect(() => {
    if (!open || started.current) return
    started.current = true
    void load()
  }, [open, load])

  async function decide(id: string, option: string) {
    if (!port || deciding) return
    setDeciding(true)
    setFailure('')
    try {
      const next = await port.decide(id, option)
      if (latest.current === id) setItem(next)
      setCatalog(old => old && { ...old, conceitos: old.conceitos.map(concept => concept.id === id ? { ...concept, pendente: false } : concept) })
    } catch (error) {
      setFailure(reason(error, 'Não foi possível guardar a decisão.'))
    } finally {
      setDeciding(false)
    }
  }

  return { catalog, selected, item: item?.id === selected ? item : undefined, failure, deciding, select, decide, retry: load }
}
export type DataState = ReturnType<typeof useData>

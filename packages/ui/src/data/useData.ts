import { useCallback, useEffect, useRef, useState } from 'react'
import { outdated } from '../workspace/useWorkspace'
import type { DataCatalog, DataItem, DataPort } from './contract'

export const reason = (error: unknown, otherwise: string) =>
  error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : otherwise

/** Reads nothing until something on the screen needs it: the tree of tables, or also the open table. */
export function useData(port: DataPort | undefined, need: 'tree' | 'item' | undefined) {
  const [catalog, setCatalog] = useState<DataCatalog>()
  const [selected, setSelected] = useState<string>()
  /** Every table seen, to show it at once while it is read again. */
  const [items, setItems] = useState<Record<string, DataItem>>({})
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
      setItems(old => ({ ...old, [id]: next }))
    } catch (error) {
      setItems(({ ...old }) => { delete old[id]; return old })
      if (latest.current === id) setFailure(reason(error, 'Não foi possível abrir este item.'))
    }
  }, [port])

  const load = useCallback(async () => {
    if (!port) return
    setFailure('')
    try {
      const next = await port.catalog()
      if (!next.catalogos) throw { message: outdated }
      setCatalog(next)
      const id = latest.current ?? next.catalogos.flatMap(({ esquemas }) => esquemas).flatMap(schema => schema.tabelas)[0]?.id
      if (id && need === 'item') await select(id)
    } catch (error) {
      setFailure(reason(error, 'Não foi possível abrir os dados.'))
    }
  }, [port, select, need])

  // Sources change while the app is open, so each visit reads them again.
  useEffect(() => { if (need) void load() }, [need, load])

  async function decide(id: string, option: string) {
    if (!port || deciding) return
    setDeciding(true)
    setFailure('')
    try {
      const next = await port.decide(id, option)
      setItems(old => ({ ...old, [id]: next }))
      setCatalog(old => old && { catalogos: old.catalogos.map(item => ({ ...item, esquemas: item.esquemas.map(schema => ({ ...schema, tabelas: schema.tabelas.map(table => table.id === id ? { ...table, pendente: false } : table) })) })) })
    } catch (error) {
      setFailure(reason(error, 'Não foi possível guardar a decisão.'))
    } finally {
      setDeciding(false)
    }
  }

  return { catalog, selected, item: selected === undefined ? undefined : items[selected], failure, deciding, select, decide, retry: load }
}
export type DataState = ReturnType<typeof useData>

import { useCallback, useEffect, useRef, useState } from 'react'
import { outdated } from '../workspace/useWorkspace'
import type { DataCatalog, DataItem, DataPort } from './contract'

export const reason = (error: unknown, otherwise: string) =>
  error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : otherwise

/** Reads nothing until something on the screen needs it: the tree of tables, or also the open table. */
export function useData(port: DataPort | undefined, need: 'tree' | 'item' | undefined) {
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
      if (latest.current === id) setItem(next)
      setCatalog(old => old && { catalogos: old.catalogos.map(item => ({ ...item, esquemas: item.esquemas.map(schema => ({ ...schema, tabelas: schema.tabelas.map(table => table.id === id ? { ...table, pendente: false } : table) })) })) })
    } catch (error) {
      setFailure(reason(error, 'Não foi possível guardar a decisão.'))
    } finally {
      setDeciding(false)
    }
  }

  return { catalog, selected, item: item?.id === selected ? item : undefined, failure, deciding, select, decide, retry: load }
}
export type DataState = ReturnType<typeof useData>

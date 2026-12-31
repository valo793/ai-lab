import { useCallback, useEffect, useRef, useState } from 'react'
import type { Connection, ConnectionsPort } from './contract'

/** What the app knows about each tunnel, always fresh. `onSaved` runs after the person changes one. */
export function useConnections(port: ConnectionsPort, onSaved: () => void) {
  const [items, setItems] = useState<Connection[]>([])
  const request = useRef(0)
  const refresh = useCallback(async () => {
    const mine = ++request.current
    const found = await port.list().catch(() => undefined)
    if (found && mine === request.current) setItems(found)
  }, [port])
  useEffect(() => {
    void refresh()
    return port.subscribe(() => void refresh())
  }, [port, refresh])
  const model = items.find(({ id }) => id === 'ia')
  return {
    items,
    /** Why the model does not answer. */
    problem: model?.motivo || (model?.estado === 'vazia' ? 'Ainda não sei em qual máquina ele está.' : undefined),
    save: async (...change: Parameters<ConnectionsPort['save']>) => {
      await port.save(...change)
      await refresh()
      onSaved()
    },
  }
}
export type ConnectionsState = ReturnType<typeof useConnections>

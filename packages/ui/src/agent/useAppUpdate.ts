import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppUpdater, AvailableUpdate, RestartRisk } from './contract'

const EVERY = 30 * 60 * 1000
const reason = (error: unknown, fallback: string) => (error as { message?: string } | null)?.message || fallback

/** One search shared by the button on top and the settings. The app restarts by itself only if the user would lose nothing they were not told about. */
export function useAppUpdate(updater: AppUpdater, risk: RestartRisk) {
  const [version, setVersion] = useState('')
  const [update, setUpdate] = useState<AvailableUpdate | null>(null)
  const [phase, setPhase] = useState<'found' | 'downloading' | 'ready' | 'restarting'>('found')
  const [percent, setPercent] = useState(0)
  const [problem, setProblem] = useState('')
  const [open, setOpen] = useState(false)
  /** The answer to a search the user asked for. */
  const [search, setSearch] = useState<{ state: 'idle' | 'looking' | 'current' } | { state: 'failed'; message: string }>({ state: 'idle' })
  const latest = useRef({ risk, phase })
  useEffect(() => { latest.current = { risk, phase } })

  const find = useCallback(async () => {
    if (latest.current.phase !== 'found') return null
    const found = await updater.check()
    if (latest.current.phase === 'found') setUpdate(found)
    return found
  }, [updater])

  useEffect(() => {
    // Without internet the next search may work, and only a search the user asked for reports it.
    const quietly = () => void find().catch(() => {})
    updater.version().then(setVersion, () => {})
    quietly()
    const timer = setInterval(quietly, EVERY)
    return () => clearInterval(timer)
  }, [updater, find])

  async function look() {
    if (search.state === 'looking') return
    setSearch({ state: 'looking' })
    try {
      setSearch({ state: await find() ? 'idle' : 'current' })
    } catch (error) {
      setSearch({ state: 'failed', message: reason(error, 'Não foi possível procurar uma versão nova') })
    }
  }

  async function restart() {
    setProblem('')
    setPhase('restarting')
    try { await updater.restart() } catch (error) {
      setProblem(reason(error, 'Não foi possível atualizar. Tente de novo.'))
      setPhase('ready')
    }
  }

  async function download() {
    const accepted = risk
    setProblem('')
    setPercent(0)
    setPhase('downloading')
    try {
      await updater.download(setPercent)
    } catch (error) {
      setProblem(reason(error, 'Não foi possível atualizar. Tente de novo.'))
      setPhase('found')
      return
    }
    const now = latest.current.risk
    if (now === null || (now !== 'task' && now === accepted)) await restart()
    else {
      setPhase('ready')
      setOpen(true)
    }
  }

  return { version, update, phase, percent, problem, risk, open, setOpen, search, look, download, restart }
}

export type AppUpdateState = ReturnType<typeof useAppUpdate>

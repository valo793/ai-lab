import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '../conversation'
import { Popover } from '../controls'
import type { Dictation } from './contract'
import { hasMicrophone, microphoneProblem, recordMicrophone, type Recorder, type Recording } from './record'

const LIMIT = 5 * 60
const BARS = 56
type Phase = 'idle' | 'starting' | 'recording' | 'transcribing'
type Setup = 'offer' | 'downloading' | 'ready'

/**
 * Speech to text for one draft at a time. `onText` receives what was said and the place it belongs to,
 * so changing conversation while speaking never puts the words in the wrong one.
 */
export function useDictation({ service, place, onText, onProblem, record = recordMicrophone }: {
  service?: Dictation
  place: string
  onText: (text: string, place: string) => void
  onProblem: (message: string) => void
  record?: Recorder
}) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [setup, setSetup] = useState<Setup>('offer')
  const [open, setOpen] = useState(false)
  const [megabytes, setMegabytes] = useState(0)
  const [percent, setPercent] = useState(0)
  const [problem, setProblem] = useState('')
  const recording = useRef<Recording | null>(null)
  const from = useRef('')
  // Each attempt has a number: an answer from a cancelled one is ignored.
  const attempt = useRef(0)
  const latest = useRef({ onText, onProblem, phase })
  useEffect(() => { latest.current = { onText, onProblem, phase } })

  const cancel = useCallback(() => {
    attempt.current += 1
    recording.current?.cancel()
    recording.current = null
    setPhase('idle')
  }, [])

  const finish = useCallback(async () => {
    const current = recording.current
    if (!current || !service) return
    recording.current = null
    const mine = attempt.current
    setPhase('transcribing')
    try {
      const text = await service.transcribe(await current.stop())
      if (mine !== attempt.current) return
      if (text) latest.current.onText(text, from.current)
      else latest.current.onProblem('Não ouvi nada. Fale mais perto do microfone e tente de novo.')
    } catch (error) {
      if (mine !== attempt.current) return
      latest.current.onProblem((error as { message?: string } | null)?.message || 'Não foi possível transcrever. Tente falar de novo.')
    }
    setPhase('idle')
  }, [service])

  async function listen() {
    const mine = ++attempt.current
    setOpen(false)
    onProblem('')
    from.current = place
    setPhase('starting')
    try {
      const started = await record()
      if (mine !== attempt.current) return started.cancel()
      recording.current = started
      setPhase('recording')
      void started.lost.then(() => { if (recording.current === started) void finish() })
    } catch (error) {
      if (mine !== attempt.current) return
      setPhase('idle')
      onProblem(microphoneProblem(error))
    }
  }

  async function press(next: boolean) {
    if (!next || setup === 'downloading') return setOpen(next)
    if (!service || phase !== 'idle') return
    onProblem('')
    try {
      const status = await service.status()
      if (status.ready) return await listen()
      if (record === recordMicrophone && !await hasMicrophone()) return onProblem(microphoneProblem({ name: 'NotFoundError' }))
      setMegabytes(status.megabytes)
      setSetup('offer')
      setOpen(true)
    } catch { onProblem('Não foi possível abrir o ditado. Tente de novo.') }
  }

  async function download() {
    if (!service) return
    setProblem('')
    setPercent(0)
    setSetup('downloading')
    try {
      await service.prepare(setPercent)
      setSetup('ready')
      setOpen(true)
    } catch (error) {
      setProblem((error as { message?: string } | null)?.message || 'O download parou. Tente de novo.')
      setSetup('offer')
      setOpen(true)
    }
  }

  // The words said so far go to the conversation where they were said.
  useEffect(() => { if (recording.current && place !== from.current) void finish() }, [place, finish])
  useEffect(() => cancel, [cancel])

  return { phase, active: phase !== 'idle', setup, open, megabytes, percent, problem, recording, cancel, finish, press, download, listen, close: () => setOpen(false) }
}

type State = ReturnType<typeof useDictation>

export function DictateButton({ dictation, disabled }: { dictation: State; disabled: boolean }) {
  const { setup, percent, problem, megabytes, close } = dictation
  const downloading = setup === 'downloading'
  const label = downloading ? `Ditar, baixando ${percent}%` : 'Ditar'
  return <Popover label={label} title={label} className="icon-button dictate-button" panelClass="update-panel dictate-panel"
    open={dictation.open && !disabled} onOpenChange={next => void dictation.press(next)} disabled={disabled}
    trigger={<><Icon name="mic" />{downloading && <svg className="dictate-ring" viewBox="0 0 34 34" aria-hidden="true">
      <circle cx="17" cy="17" r="15" pathLength="100" strokeDasharray={`${Math.max(3, percent)} 100`} /></svg>}</>}>
    {setup === 'ready' ? <><h2>Pronto para ditar</h2>
      <p className="update-version">Clique, fale e revise o texto. Nada é enviado sozinho.</p></>
      : <><h2>Fale em vez de digitar</h2>
        <p className="update-version">Sua voz vira texto aqui no seu PC. O áudio não sai dele e não fica guardado.</p></>}
    {downloading && <progress aria-label="Download" max={100} value={percent} />}
    {setup !== 'ready' && <p className="update-hint" role="status">{downloading ? `${percent}% de ${megabytes} MB. Pode continuar usando enquanto baixa.`
      : `Precisa baixar ${megabytes} MB, só desta vez.`}</p>}
    {problem && <p className="update-problem" role="alert">{problem}</p>}
    {!downloading && <div className="update-actions">
      <button type="button" onClick={close}>Agora não</button>
      <button type="button" className="primary" onClick={() => void (setup === 'ready' ? dictation.listen() : dictation.download())}>
        {setup === 'ready' ? 'Começar a falar' : problem ? 'Tentar de novo' : 'Baixar'}</button>
    </div>}
  </Popover>
}

/** Takes the place of the composer buttons while the microphone is on. */
export function DictationBar({ dictation }: { dictation: State }) {
  const { phase, recording, cancel, finish } = dictation
  const bars = useRef<HTMLDivElement>(null)
  const done = useRef<HTMLButtonElement>(null)
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (phase !== 'recording') return
    done.current?.focus()
    const start = Date.now()
    const levels = Array<number>(BARS).fill(0)
    const timer = setInterval(() => {
      levels.push(recording.current?.level() ?? 0)
      levels.shift()
      Array.from(bars.current?.children ?? []).forEach((bar, at) => { (bar as HTMLElement).style.setProperty('--level', String(levels[at])) })
      const passed = Math.floor((Date.now() - start) / 1000)
      setSeconds(passed)
      if (passed >= LIMIT) void finish()
    }, 80)
    return () => clearInterval(timer)
  }, [phase, recording, finish])

  const listening = phase === 'recording'
  return <div className="dictation-bar" role="group" aria-label="Ditado">
    <button type="button" className="icon-button" aria-label="Descartar ditado" title="Descartar (Esc)" onClick={cancel}><Icon name="close" /></button>
    <p className="dictation-status" role="status" data-listening={listening || undefined}>
      <span className={phase === 'transcribing' ? 'working-text' : undefined}>
        {listening ? 'Ouvindo' : phase === 'transcribing' ? 'Transcrevendo' : 'Ligando o microfone'}</span></p>
    <div className="dictation-wave" ref={bars} aria-hidden="true">{listening && Array.from({ length: BARS }, (_, at) => <i key={at} />)}</div>
    {listening && <span className="elapsed" title="Até 5 minutos por vez">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>}
    <button type="button" ref={done} className="primary send-button" aria-label="Concluir ditado" title="Concluir (Enter)" disabled={!listening} onClick={() => void finish()}><Icon name="check" /></button>
  </div>
}

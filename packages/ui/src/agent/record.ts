export interface Recording {
  /** Loudness right now, from 0 to 1. */
  level(): number
  /** Settles if the microphone goes away on its own. */
  lost: Promise<void>
  /** Turns the microphone off and returns mono 16-bit samples at 16 kHz. */
  stop(): Promise<Uint8Array>
  cancel(): void
}
export type Recorder = () => Promise<Recording>

const RATE = 16_000
const problems: Record<string, string> = {
  NotFoundError: 'Nenhum microfone encontrado. Conecte um e tente de novo.',
  NotAllowedError: 'O microfone está bloqueado. Libere em Configurações do Windows, Privacidade e segurança, Microfone.',
  NotReadableError: 'O microfone não respondeu. Veja se outro programa está usando e tente de novo.',
}

export async function hasMicrophone() {
  const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? []
  return devices.some(device => device.kind === 'audioinput')
}

export const microphoneProblem = (error: unknown) =>
  problems[(error as { name?: string } | null)?.name ?? ''] ?? 'Não foi possível usar o microfone. Tente de novo.'

export const recordMicrophone: Recorder = async () => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true, autoGainControl: true } })
  const context = new AudioContext({ sampleRate: RATE })
  const release = () => {
    stream.getTracks().forEach(track => track.stop())
    void context.close().catch(() => {})
  }
  try {
    const analyser = context.createAnalyser()
    analyser.fftSize = 512
    context.createMediaStreamSource(stream).connect(analyser)
    const wave = new Float32Array(analyser.fftSize)
    const recorder = new MediaRecorder(stream)
    const parts: Blob[] = []
    recorder.ondataavailable = event => parts.push(event.data)
    const lost = new Promise<void>(resolve => { recorder.onstop = () => resolve() })
    recorder.start()
    return {
      lost,
      level() {
        analyser.getFloatTimeDomainData(wave)
        return Math.min(1, Math.sqrt(wave.reduce((sum, value) => sum + value * value, 0) / wave.length) * 6)
      },
      async stop() {
        try {
          if (recorder.state !== 'inactive') recorder.stop()
          await lost
          stream.getTracks().forEach(track => track.stop())
          const sound = await context.decodeAudioData(await new Blob(parts).arrayBuffer())
          const samples = Int16Array.from(sound.getChannelData(0), value => Math.max(-1, Math.min(1, value)) * 32767)
          return new Uint8Array(samples.buffer)
        } finally { release() }
      },
      cancel() {
        if (recorder.state !== 'inactive') recorder.stop()
        release()
      },
    }
  } catch (error) {
    release()
    throw error
  }
}

/** Puts what was said where the cursor is, with one space around it when needed. */
export function joinSpoken(text: string, spoken: string, from = text.length, to = from) {
  const before = text.slice(0, from), after = text.slice(to)
  const start = before + (before && !/\s$/.test(before) ? ' ' : '') + spoken
  return { value: start + (after && !/^[\s.,;:!?)]/.test(after) ? ' ' : '') + after, caret: start.length }
}

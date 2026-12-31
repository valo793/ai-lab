import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Startup } from './agent/Startup'
import { LetterStar } from './Star'
import * as drawing from './starDrawing'

const { drawLetters, FULL_DETAIL } = drawing
const pose = { yaw: 2.66, time: 9 }

function contextoFalso() {
  const letras: { letra: string; x: number; y: number; fonte: number; cor: string }[] = []
  const contexto = {
    font: '',
    fillStyle: '',
    clearRect: () => { letras.length = 0 },
    fillText(letra: string, x: number, y: number) {
      letras.push({ letra, x, y, fonte: Number.parseFloat(this.font.split(' ')[1]), cor: this.fillStyle })
    },
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(contexto as unknown as CanvasRenderingContext2D)
  return () => [...letras]
}

function quadrosControlados(reduzirMovimento = false) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let proximo = 0
  const pendentes = new Map<number, FrameRequestCallback>()
  vi.stubGlobal('matchMedia', (consulta: string) => ({ matches: reduzirMovimento && consulta === '(prefers-reduced-motion: reduce)' }))
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
    pendentes.set(++proximo, callback)
    return proximo
  }))
  const cancelar = vi.fn((id: number) => { pendentes.delete(id) })
  vi.stubGlobal('cancelAnimationFrame', cancelar)
  return {
    cancelar,
    pendentes,
    avancar(agora: number) {
      vi.runOnlyPendingTimers()
      const callbacks = [...pendentes.values()]
      pendentes.clear()
      callbacks.forEach(callback => callback(agora))
    },
  }
}

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('desenha poucas letras grandes no início e muitas pequenas no detalhe máximo', () => {
  const letras = contextoFalso()
  const canvas = document.createElement('canvas')
  drawLetters(canvas, { ...pose, cell: 6, rows: 32, detail: 0 })
  const inicial = letras()
  drawLetters(canvas, { ...pose, cell: 6, rows: 32, detail: FULL_DETAIL })
  const final = letras()

  expect(inicial.length).toBeGreaterThan(0)
  expect(final.length).toBeGreaterThan(inicial.length * 4)
  expect(Math.min(...inicial.map(letra => letra.fonte))).toBeGreaterThan(Math.max(...final.map(letra => letra.fonte)) * 4)
})

it('usa cada vez mais letras e reduz a menor fonte durante o refinamento', () => {
  const letras = contextoFalso()
  const canvas = document.createElement('canvas')
  const desenhos = [0, FULL_DETAIL / 3, FULL_DETAIL * 2 / 3, FULL_DETAIL].map(detail => {
    drawLetters(canvas, { ...pose, cell: 6, rows: 32, detail })
    return letras()
  })

  for (const [index, anterior] of desenhos.slice(0, -1).entries()) {
    const seguinte = desenhos[index + 1]
    expect(seguinte.length).toBeGreaterThan(anterior.length)
    expect(Math.min(...seguinte.map(letra => letra.fonte))).toBeLessThan(Math.min(...anterior.map(letra => letra.fonte)))
  }
})

it('repete o desenho na mesma pose e muda o desenho em outra pose', () => {
  const letras = contextoFalso()
  const canvas = document.createElement('canvas')
  const opcoes = { ...pose, cell: 6, rows: 32 } as const
  drawLetters(canvas, opcoes)
  const primeiro = letras()
  expect(primeiro.length).toBeGreaterThan(0)
  drawLetters(canvas, { ...opcoes, yaw: pose.yaw + 1 })
  expect(letras()).not.toEqual(primeiro)
  drawLetters(canvas, opcoes)
  expect(letras()).toEqual(primeiro)
})

it('continua funcionando quando o canvas não oferece contexto 2D', () => {
  const quadros = quadrosControlados()
  const contexto = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  render(<LetterStar />)

  expect(() => quadros.avancar(100)).not.toThrow()
  expect(contexto).toHaveBeenCalledWith('2d')
})

it('mantém o mesmo desenho entre quadros com reduzir movimento', () => {
  const quadros = quadrosControlados(true)
  const letras = contextoFalso()
  render(<LetterStar />)
  quadros.avancar(100)
  const primeiro = letras()
  expect(primeiro.length).toBeGreaterThan(0)

  quadros.avancar(1100)
  expect(letras()).toEqual(primeiro)
})

it('cancela o quadro pendente ao desmontar a estrela', () => {
  const quadros = quadrosControlados()
  const { unmount } = render(<LetterStar />)
  vi.runOnlyPendingTimers()
  expect(quadros.pendentes.size).toBe(1)
  const [pendente] = quadros.pendentes.keys()

  unmount()

  expect(quadros.cancelar).toHaveBeenCalledWith(pendente)
  expect(quadros.pendentes.size).toBe(0)
})

it('não desenha nem pede quadros seguidos enquanto está escondida', () => {
  const quadros = quadrosControlados()
  const letras = contextoFalso()
  const visivel = vi.fn(() => false)
  HTMLCanvasElement.prototype.checkVisibility = visivel
  render(<LetterStar />)
  quadros.avancar(100)
  expect(letras()).toEqual([])
  vi.advanceTimersByTime(499)
  expect(quadros.pendentes.size).toBe(0)
  visivel.mockReturnValue(true)
  quadros.avancar(700)
  expect(letras().length).toBeGreaterThan(0)
  Reflect.deleteProperty(HTMLCanvasElement.prototype, 'checkVisibility')
})

it('refina a estrela da abertura sem voltar atrás e só conclui quando o modelo está pronto', () => {
  const quadros = quadrosControlados()
  const agora = vi.spyOn(performance, 'now')
  const desenhar = vi.spyOn(drawing, 'drawLetters')
  const props = { onEnter: vi.fn(), onRetry: vi.fn() }
  const { rerender } = render(<Startup stage="connecting" {...props} />)
  const detalhes: number[] = []
  const avancar = (...tempos: number[]) => {
    for (const tempo of tempos) {
      desenhar.mockClear()
      agora.mockReturnValue(tempo)
      quadros.avancar(tempo)
      expect(desenhar).toHaveBeenCalledTimes(1)
      const detalhe = desenhar.mock.calls[0][1].detail ?? FULL_DETAIL
      expect(detalhe).toBeGreaterThanOrEqual(detalhes.at(-1) ?? 0)
      detalhes.push(detalhe)
    }
  }

  avancar(100, 200, 500, 1000, 3000)
  rerender(<Startup stage="preparing" {...props} />)
  avancar(3100, 4000, 8000, 20_000, 60_000, 180_000, 240_000)
  expect(detalhes.at(-1)).toBeGreaterThan(detalhes[0])
  expect(Math.max(...detalhes)).toBeLessThan(FULL_DETAIL)

  rerender(<Startup stage="ready" {...props} />)
  avancar(240_100, 240_200, 240_300, 240_400, 240_500)
  expect(detalhes.at(-1)).toBeGreaterThanOrEqual(FULL_DETAIL)
})

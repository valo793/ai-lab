import { useEffect, useRef } from 'react'
import { drawLetters, drawSolid, FULL_DETAIL, type Pose, type Rows } from './starDrawing'

const TURN_SECONDS = 24
/** Where the star rests when the system asks for no motion. The window icon uses the same pose. */
const STILL: Pose = { yaw: 2.66, time: 9 }

/** Redraws at a calm pace, only while the window is visible. */
function useTurning(draw: (canvas: HTMLCanvasElement, pose: Pose, still: boolean) => void, framesPerSecond: number) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const latest = useRef(draw)
  useEffect(() => { latest.current = draw })
  useEffect(() => {
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    let frame = 0, last = -Infinity
    function tick(now: number) {
      frame = requestAnimationFrame(tick)
      const still = Boolean(motion?.matches)
      if (!canvas.current || now - last < 1000 / (still ? 2 : framesPerSecond)) return
      last = now
      const time = now / 1000
      latest.current(canvas.current, still ? STILL : { yaw: .3 + time * Math.PI * 2 / TURN_SECONDS, time }, still)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [framesPerSecond])
  return canvas
}

/** The small one, for the top bar. */
export function Mark() {
  const canvas = useTurning((target, pose) => drawSolid(target, { ...pose, size: Math.round(28 * devicePixelRatio) }), 15)
  return <canvas ref={canvas} className="mark" aria-hidden="true" />
}

/** The star in letters. `detail` runs from 0 (a few huge letters) to FULL_DETAIL and is read on every frame. */
export function LetterStar({ rows = 24, detail }: { rows?: Rows; detail?: () => number }) {
  const canvas = useTurning((target, pose, still) => {
    const cell = (target.clientWidth || rows * 10) * devicePixelRatio / rows / 2
    drawLetters(target, { ...pose, rows, cell, detail: still || !detail ? FULL_DETAIL : detail() })
  }, 25)
  return <canvas ref={canvas} className="letter-star" aria-hidden="true" />
}

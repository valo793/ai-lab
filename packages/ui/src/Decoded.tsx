import { useEffect, useRef } from 'react'

const signs = [...'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワン設計未来情報変換探索技術世界信号知識電力機構星海形態創造研究分析開発山川水空心花夢語文字']
const sign = () => signs[Math.floor(Math.random() * signs.length)]
const step = 42
const time = 420

/** The letters settle from left to right out of changing Japanese signs. The real letters are always there, so width and reading do not change. */
function decode(node: HTMLElement, text: string): () => void {
  const letters = [...text].map(letter => {
    const span = document.createElement('span')
    span.className = 'glyph'
    span.textContent = letter
    return span
  })
  node.replaceChildren(...letters)
  // A sign is wider than a letter: a new one only starts where the previous one ended.
  const room = parseFloat(getComputedStyle(node).fontSize) * .86
  let last = -Infinity
  const signed = letters.map(span => {
    const middle = span.offsetLeft + span.offsetWidth / 2
    if (!span.textContent?.trim() || middle - last < room) return false
    last = middle
    return true
  })
  const started = performance.now()
  let turn = -1
  let frame = requestAnimationFrame(function draw(now) {
    const progress = Math.min(1, (now - started) / time)
    if (progress === 1) return end()
    const next = Math.floor((now - started) / step)
    if (next !== turn) {
      turn = next
      letters.forEach((span, at) => {
        if (progress >= .16 + at / Math.max(1, letters.length - 1) * .67) { span.dataset.settled = ''; delete span.dataset.sign }
        else if (signed[at]) span.dataset.sign = sign()
      })
    }
    frame = requestAnimationFrame(draw)
  })
  function end() {
    cancelAnimationFrame(frame)
    node.textContent = text
  }
  return end
}

/** Text that turns into Japanese signs and back when the button around it is pointed at. */
export function Decoded({ children: text }: { children: string }) {
  const node = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const button = node.current?.closest('button')
    let stop: (() => void) | undefined
    function start() {
      if (!node.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      stop?.()
      stop = decode(node.current, text)
    }
    button?.addEventListener('pointerenter', start)
    button?.addEventListener('focus', start)
    return () => {
      button?.removeEventListener('pointerenter', start)
      button?.removeEventListener('focus', start)
      stop?.()
    }
  }, [text])
  return <span ref={node} className="decoded">{text}</span>
}

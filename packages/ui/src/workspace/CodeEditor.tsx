import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react'
import type { Language } from './contract'

const words = {
  sql: 'select|from|where|group|by|order|having|limit|offset|join|left|right|full|inner|outer|cross|on|using|as|with|union|all|distinct|case|when|then|else|end|and|or|not|in|is|null|like|ilike|between|exists|asc|desc|over|partition|filter|interval|cast|true|false|qualify|except|intersect|date',
  python: 'and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield|None|True|False|print',
}
const tokens = {
  sql: new RegExp(`(--.*|/\\*[^]*?\\*/)|('(?:[^']|'')*'?)|\\b(${words.sql})\\b`, 'gi'),
  python: new RegExp(`(#.*)|("""[^]*?(?:"""|$)|'''[^]*?(?:'''|$)|"(?:\\\\.|[^"\\\\\\n])*"?|'(?:\\\\.|[^'\\\\\\n])*'?)|\\b(${words.python})\\b`, 'g'),
}
type Part = { text: string; kind?: 'comment' | 'text' | 'word' }

/** The coloured pieces of each line. A comment or text that crosses lines is split between them. */
export function lines(code: string, language: Language): Part[][] {
  const result: Part[][] = [[]]
  const add = (text: string, kind?: Part['kind']) => text.split('\n').forEach((piece, at) => {
    if (at) result.push([])
    if (piece) result.at(-1)!.push({ text: piece, kind })
  })
  let at = 0
  for (const match of code.matchAll(tokens[language])) {
    add(code.slice(at, match.index))
    add(match[0], match[1] ? 'comment' : match[2] ? 'text' : 'word')
    at = match.index + match[0].length
  }
  add(code.slice(at))
  return result
}

export const Code = ({ code, language }: { code: string; language: Language }) => <>{lines(code, language).map((line, at) =>
  <span className="code-line" key={at}>{line.map(({ text, kind }, part) => kind ? <span key={part} data-code={kind}>{text}</span> : text)}</span>)}</>

/** Writes at the cursor and keeps Ctrl+Z working. */
export function insert(field: HTMLTextAreaElement, text: string) {
  field.focus()
  if (document.execCommand?.('insertText', false, text)) return
  field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end')
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

/** The visible text is a coloured copy under a see-through field, so typing stays native. */
export function CodeEditor({ language, label, value, onChange, onRun, placeholder, numbered = false, field }: {
  language: Language; label: string; value: string; onChange: (value: string) => void; onRun: () => void; placeholder?: string
  /** Fills its space with numbered lines and takes over Tab, like a code editor. */ numbered?: boolean; field?: RefObject<HTMLTextAreaElement | null>
}) {
  const shown = useRef<HTMLPreElement>(null)
  // The browser scrolls to the cursor before the coloured lines grow, and not at all after `insert`.
  useLayoutEffect(() => {
    const field = shown.current?.nextElementSibling
    if (!numbered || !(field instanceof HTMLTextAreaElement) || document.activeElement !== field) return
    shown.current!.children[field.value.slice(0, field.selectionEnd).split('\n').length - 1]?.scrollIntoView?.({ block: 'nearest' })
  }, [numbered, value])
  function type(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onRun(); return }
    if (!numbered || event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
    const target = event.currentTarget
    const step = language === 'python' ? '    ' : '  '
    // Esc gives Tab back to the page, for who moves without a mouse.
    if (event.key === 'Escape') target.dataset.leaving = ''
    else if (event.key === 'Tab' && !event.shiftKey && target.dataset.leaving === undefined) { event.preventDefault(); insert(target, step) }
    else if (event.key === 'Enter' && !event.shiftKey) {
      const line = target.value.slice(target.value.lastIndexOf('\n', target.selectionStart - 1) + 1, target.selectionStart)
      const indent = /^\s*/.exec(line)![0] + (language === 'python' && /:\s*$/.test(line) ? step : '')
      if (indent) { event.preventDefault(); insert(target, '\n' + indent) }
    }
  }
  return <div className="code-editor" data-numbered={numbered || undefined}>
    <pre ref={shown} aria-hidden="true"><Code code={value} language={language} /></pre>
    <textarea ref={field} aria-label={label} value={value} spellCheck={false} autoCapitalize="off" autoComplete="off" placeholder={placeholder}
      onChange={event => onChange(event.target.value)} onKeyDown={type} onFocus={event => { delete event.currentTarget.dataset.leaving }} /></div>
}

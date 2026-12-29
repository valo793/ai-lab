import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Select } from '../controls'
import { Icon, type IconName } from '../conversation'
import { Markdown } from '../Markdown'
import { Diff } from './Activity'
import type { AgentPort, Change } from './contract'

export type DeliveryMode = 'preview' | 'code' | 'diff'
export type DeliveredFile = { path: string; deleted: boolean; change?: Change; revision: number }
const labels = { preview: 'Prévia', code: 'Código', diff: 'Mudança' }
const widths: { value: string; label: string; icon: IconName }[] = [
  { value: '360', label: 'Celular', icon: 'phone' },
  { value: '768', label: 'Tablet', icon: 'tablet' },
  { value: 'full', label: 'Computador', icon: 'desktop' },
]
const extension = (path: string) => path.split('.').at(-1)?.toLowerCase() ?? ''
export const canPreview = (path: string) => /^(html?|svg|png|jpe?g|gif|webp|md|markdown)$/.test(extension(path))
const isMarkdown = (path: string) => /^(md|markdown)$/.test(extension(path))
const isBinary = (path: string) => /^(png|jpe?g|gif|webp|ico|bmp|avif|pdf|docx?|xlsx?|pptx?|zip|gz|exe|dll|woff2?|ttf|otf)$/.test(extension(path))
const isHtml = (path: string) => /^html?$/.test(extension(path))
const usesHighlight = (path: string) => /^(js|jsx|ts|tsx|mjs|cjs|json|html?|css|py|rs|md|markdown)$/.test(extension(path))
const keywords = /\b(?:as|async|await|break|case|class|const|continue|def|else|enum|export|false|fn|for|from|function|if|impl|import|in|let|match|mod|mut|new|null|None|pass|pub|return|self|static|struct|throw|trait|true|type|use|var|while|with)\b/
const tokens = /<!--.*?(?:-->|$)|\/\*.*?(?:\*\/|$)|\/\/.*|#[ \t].*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[+-]?\b\d+(?:\.\d+)?\b|\b[\p{L}_][\p{L}\p{N}_]*\b/gu

const htmlTokens = /(?<comment><!--.*?(?:-->|$))|(?<tag><\/?[\w!][\w:.-]*(?:[^"'<>]|"[^"]*"|'[^']*')*\/?>)/g
const htmlTagTokens = /(?<tag>^<\/?[\w!][\w:.-]*|\/?>$)|(?<string>"[^"]*"|'[^']*')|(?<attribute>[\w:.-]+)/g
const cssTokens = /(?<comment>\/\*.*?(?:\*\/|$))|(?<string>"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(?:^|(?<=[{;]))\s*(?<property>[-\w]+)(?=\s*:)/g

function colorTokens(line: string, pattern: RegExp, render: (token: string, kind: string, index: number) => ReactNode) {
  const result = []
  let end = 0
  for (const match of line.matchAll(pattern)) {
    const entry = Object.entries(match.groups ?? {}).find(([, value]) => value !== undefined)
    if (!entry) continue
    const [kind, token] = entry
    const start = match.index + match[0].lastIndexOf(token)
    result.push(line.slice(end, start), render(token, kind, start))
    end = start + token.length
  }
  return [...result, line.slice(end)]
}

const syntaxSpan = (token: string, kind: string, index: number) => <span className={'syntax-' + kind} key={index}>{token}</span>

function highlight(line: string, path: string) {
  if (extension(path) === 'css') return colorTokens(line, cssTokens, syntaxSpan)
  if (isHtml(path)) {
    const inlineStyle = line.match(/^(<style[^>]*>)(.*)(<\/style>)$/i)
    if (inlineStyle) return <>{syntaxSpan(inlineStyle[1], 'tag', 0)}{colorTokens(inlineStyle[2], cssTokens, syntaxSpan)}{syntaxSpan(inlineStyle[3], 'tag', line.length)}</>
    return colorTokens(line, htmlTokens, (token, kind, index) => kind === 'tag'
      ? <span key={index}>{colorTokens(token, htmlTagTokens, syntaxSpan)}</span> : syntaxSpan(token, kind, index))
  }
  if (!usesHighlight(path)) return line
  if (extension(path) === 'py' && line.trimStart().startsWith('#')) return <span className="syntax-comment">{line}</span>
  let offset = 0
  const result = []
  for (const item of line.matchAll(tokens)) {
    const [word] = item
    const start = item.index
    result.push(line.slice(offset, start))
    offset = start + word.length
    const style = /^(?:\/\/|\/\*|<!--|#)/.test(word) ? 'comment' :
      /^["']/.test(word) ? 'string' : /^[\d+-]/.test(word) ? 'number' : keywords.test(word) ? 'keyword' : ''
    result.push(style ? <span className={'syntax-' + style} key={start}>{word}</span> : word)
  }
  result.push(line.slice(offset))
  return result
}

function PreviewFrame({ path, url, screen }: { path: string; url?: string; screen: string }) {
  const frameArea = useRef<HTMLDivElement>(null)
  const [available, setAvailable] = useState(0)
  const width = screen === 'full' ? undefined : Number(screen)
  const scale = width && available ? Math.min(1, available / width) : 1

  useLayoutEffect(() => {
    const area = frameArea.current
    if (!area) return
    const measure = () => setAvailable(area.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    return () => observer.disconnect()
  }, [])

  return <div className="delivery-frame" ref={frameArea}>
    <iframe sandbox="allow-scripts" referrerPolicy="no-referrer" title={'Prévia de ' + path} src={url} tabIndex={-1}
      style={{ width: width ?? '100%', height: `${100 / scale}%`, transform: `translateX(-50%) scale(${scale})` }} />
  </div>
}

export function Delivery({ port, session, files, path, mode, viewport, onSelect, onClose }: {
  port: AgentPort; session: string; files: DeliveredFile[]; path: string; mode: DeliveryMode; viewport?: string
  onSelect: (path: string, mode: DeliveryMode) => void; onClose: () => void
}) {
  const file = files.find(item => item.path === path)
  const [width, setWidth] = useState<number>()
  const [screen, setScreen] = useState(viewport ?? 'full')
  const [wrap, setWrap] = useState(false)
  const [refresh, reload] = useState(0)
  const [copied, setCopied] = useState('')
  const [loaded, setLoaded] = useState<{ key: string; text?: string; url?: string; error?: string }>()
  const panel = useRef<HTMLElement>(null)
  const focusClose = useRef<HTMLButtonElement>(null)
  const revision = file?.revision
  const key = JSON.stringify([path, mode, refresh, revision])
  const current = loaded?.key === key ? loaded : undefined
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(''), 1600)
    return () => clearTimeout(timer)
  }, [copied])

  async function copyCode(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied('Copiado')
    } catch {
      setCopied('Falha ao copiar')
    }
  }
  const tabs: DeliveryMode[] = []
  if (!file?.deleted && canPreview(path) && (isMarkdown(path) ? port.read_code : port.open_preview)) tabs.push('preview')
  if (!file?.deleted && !isBinary(path) && port.read_code) tabs.push('code')
  if (file?.change) tabs.push('diff')
  const active = tabs.includes(mode) ? mode : tabs[0]

  useEffect(() => {
    const previous = document.activeElement
    focusClose.current?.focus()
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus() }
  }, [])

  useEffect(() => {
    if (active === 'diff' || !active) return
    let disposed = false
    let token: string | undefined
    const close = (value: string) => void port.close_preview?.({ token: value }).catch(() => {})
    const input = { session_id: session, path }
    const result = active === 'code' || isMarkdown(path) ?
      port.read_code?.(input).then(text => ({ text })) :
      port.open_preview?.(input).then(opened => {
        if (disposed) close(opened.token)
        else token = opened.token
        return { url: opened.url }
      })
    void result?.then(data => { if (!disposed) setLoaded({ key, ...data }) }).catch((error: unknown) => {
      const message = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : 'Arquivo indisponível.'
      if (!disposed) setLoaded({ key, error: message })
    })
    return () => { disposed = true; if (token) close(token) }
  }, [active, path, key, port, session])

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onClose()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [onClose])

  const maximum = () => Math.max(360, (panel.current?.parentElement?.clientWidth || window.innerWidth) - 230)
  const resize = (next: number) => setWidth(Math.min(Math.max(360, next), maximum()))
  return <aside className="delivery" aria-label="Arquivos entregues" ref={panel} style={{ '--delivery-width': width ? width + 'px' : undefined } as CSSProperties}>
    <div className="delivery-grip" role="separator" aria-label="Largura do painel" aria-orientation="vertical"
      aria-valuemin={360} aria-valuemax={maximum()} aria-valuenow={Math.min(maximum(), width ?? Math.max(360, Math.round(window.innerWidth / 2)))}
      tabIndex={0} onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)}
      onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId) && panel.current) resize(panel.current.getBoundingClientRect().right - event.clientX) }}
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        resize(event.key === 'Home' ? 360 : event.key === 'End' ? maximum() : (panel.current?.clientWidth ?? 360) + (event.key === 'ArrowLeft' ? 24 : -24))
      }} />
    <header className="delivery-header">
      <Select label="Arquivo alterado" options={files.map(item => ({ value: item.path, label: item.path }))} value={path}
        onChange={value => onSelect(value, 'code')} empty="Arquivos alterados" />
      <button ref={focusClose} type="button" className="icon-button" aria-label="Fechar painel" onClick={onClose}><Icon name="close" /></button>
    </header>
    <div className="delivery-tools">
      <div className="delivery-modes" role="group" aria-label="Visualização">{tabs.map(tab => <button type="button" className="button-quiet" key={tab}
        aria-pressed={active === tab} onClick={() => { setCopied(''); onSelect(path, tab) }}>{labels[tab]}</button>)}</div>
      {active === 'preview' && <div className="delivery-actions">
        {isHtml(path) && <div className="delivery-modes" role="group" aria-label="Largura da prévia">{widths.map(item =>
          <button type="button" className="icon-button" key={item.value} title={item.label} aria-label={item.label}
            aria-pressed={screen === item.value} onClick={() => setScreen(item.value)}><Icon name={item.icon} /></button>)}</div>}
        <button type="button" className="icon-button" title="Recarregar" aria-label="Recarregar" onClick={() => reload(i => i + 1)}><Icon name="reload" /></button>
      </div>}
      {active === 'code' && <div className="delivery-actions">
        <button type="button" className="icon-button" title="Quebrar linhas" aria-label="Quebrar linhas" aria-pressed={wrap} onClick={() => setWrap(value => !value)}><Icon name="wrap" /></button>
        <button type="button" className="icon-button" title={copied || 'Copiar'} aria-label="Copiar" disabled={current?.text === undefined}
          onClick={() => { if (current?.text !== undefined) void copyCode(current.text) }}><Icon name={copied === 'Copiado' ? 'check' : 'copy'} /></button>
        <span className="delivery-copy-status" role="status">{copied}</span>
      </div>}
    </div>
    <div className="delivery-body" tabIndex={0}>
      {!active && <p className="muted">Nenhum arquivo disponível.</p>}
      {active === 'diff' && file?.change && <Diff change={file.change} state="ok" badge="Aplicada" full />}
      {active && active !== 'diff' && (!current ? <p role="status">Carregando…</p> : current.error ? <p role="status">{current.error}</p> :
        active === 'code' ? <pre className="delivery-code" data-wrap={wrap || undefined}><code>{current.text?.split(/\r?\n/).map((line, index) =>
          <span className="delivery-line" key={index}><span aria-hidden="true">{index + 1}</span><span>{highlight(line, path)}</span></span>)}</code></pre> :
        isMarkdown(path) ? <div className="answer"><Markdown preview>{current.text ?? ''}</Markdown></div> :
        <PreviewFrame key={key} path={path} url={current.url} screen={isHtml(path) ? screen : 'full'} />)}
    </div>
  </aside>
}

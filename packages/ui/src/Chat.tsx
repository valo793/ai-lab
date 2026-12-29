import { useEffect, useRef, useState } from 'react'
import { Markdown } from './Markdown'
import { Notice, Popover, Select, Sidebar } from './controls'
import { LetterStar, Mark } from './Star'
import { Icon, narrowLayout, submitOnEnter, useConversationScroll } from './conversation'

type Message = { id: string; prompt: string; text: string; interrupted?: boolean }
type Conversation = { id: string; title: string; messages: Message[] }
const storageKey = 'ai-lab:chat:v1'
const answer = 'Posso ajudar a organizar o próximo passo.\n\n**Comece pelo objetivo.** Descreva o resultado esperado e compartilhe o contexto que deve orientar a resposta.\n\n- Defina a entrega.\n- Liste as restrições.\n- Escolha como verificar o resultado.'

function loadHistory(): Conversation[] {
  try {
    const stored = localStorage.getItem(storageKey)
    return stored ? JSON.parse(stored) : []
  } catch {
    return []
  }
}

export function Chat() {
  const [history, setHistory] = useState(loadHistory)
  const [selected, setSelected] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(() => !window.matchMedia(narrowLayout).matches)
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState('')
  const [offline, setOffline] = useState(false)
  const [error, setError] = useState(false)
  const [model, setModel] = useState('demonstracao')
  const [generating, setGenerating] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [menu, setMenu] = useState(false)
  const [rename, setRename] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const active = history.find(item => item.id === selected)
  const scroll = useConversationScroll(active?.messages, selected)

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(history)) } catch { /* storage unavailable */ }
  }, [history])
  useEffect(() => () => {
    if (timer.current !== null) clearInterval(timer.current)
  }, [])

  function updateMessage(conversationId: string, messageId: string, patch: Partial<Message>) {
    setHistory(items => items.map(item => item.id === conversationId ? {
      ...item, messages: item.messages.map(message => message.id === messageId ? { ...message, ...patch } : message),
    } : item))
  }

  function stop() {
    if (timer.current === null || !active) return
    clearInterval(timer.current)
    timer.current = null
    const message = active.messages.at(-1)
    if (message) updateMessage(active.id, message.id, { interrupted: true })
    setGenerating(false)
  }

  function send() {
    const prompt = draft.trim()
    if (!prompt || timer.current !== null) return
    if (offline) {
      setError(true)
      return
    }
    const conversationId = active?.id ?? crypto.randomUUID()
    const message: Message = { id: crypto.randomUUID(), prompt, text: '' }
    setHistory(items => active ? items.map(item => item.id === conversationId ?
      { ...item, messages: [...item.messages, message] } : item) :
      [{ id: conversationId, title: prompt.replace(/\s+/g, ' ').slice(0, 56), messages: [message] }, ...items])
    setSelected(conversationId)
    scroll.jump()
    setDraft('')
    setError(false)
    setGenerating(true)
    let count = 0
    timer.current = setInterval(() => {
      count += 9
      updateMessage(conversationId, message.id, { text: answer.slice(0, count) })
      if (count >= answer.length && timer.current !== null) {
        clearInterval(timer.current)
        timer.current = null
        setGenerating(false)
      }
    }, 58)
  }

  function openConversation(id: string | null) {
    scroll.jump()
    setSelected(id)
    setDraft('')
    setError(false)
    setDeleting(false)
    setRename(null)
    if (window.matchMedia(narrowLayout).matches) setHistoryOpen(false)
    composer.current?.focus()
  }

  return <div className="conversation-shell">
    <header className="conversation-top">
      <button type="button" className="icon-button" aria-expanded={historyOpen} aria-controls="history"
        aria-label={historyOpen ? 'Ocultar histórico' : 'Mostrar histórico'} onClick={() => setHistoryOpen(!historyOpen)}><Icon name="sidebar" /></button>
      <Mark />
      <h1>{active?.title ?? 'AI Lab'}</h1>
      <span className="simulation-tag">Simulado</span>
      <div className="top-actions">
        <Popover label={offline ? 'Serviço indisponível' : 'Serviço disponível'} side="bottom" align="end" className="pill" open={menu} onOpenChange={setMenu}
          trigger={<><span className="dot" data-state={offline ? 'failed' : 'ok'} /><span>{offline ? 'Serviço indisponível' : 'Serviço disponível'}</span><Icon name="chevron" /></>}>
          <label className="check"><input type="checkbox" checked={offline} onChange={event => setOffline(event.target.checked)} /> Simular indisponibilidade</label>
          {active && <div className="option-list">
            <button onClick={() => { setRename(active.title); setDeleting(false); setMenu(false) }} disabled={generating}><Icon name="edit" />Renomear conversa</button>
            <button onClick={() => { setDeleting(true); setRename(null); setMenu(false) }} disabled={generating}><Icon name="trash" />Excluir conversa</button>
          </div>}
        </Popover>
      </div>
    </header>
    <div className="conversation-layout">
      <Sidebar id="history" label="Histórico de conversas" open={historyOpen} onClose={() => setHistoryOpen(false)} newLabel="Nova conversa"
        onNew={() => openConversation(null)} searchLabel="Buscar conversas" query={query} onQuery={setQuery} disabled={generating}
        listLabel="Conversas" empty="Suas conversas aparecem aqui.">
        {history.filter(item => item.title.toLocaleLowerCase('pt-BR').includes(query.trim().toLocaleLowerCase('pt-BR'))).map(item =>
          <li key={item.id}><button className="session" aria-current={item.id === selected ? 'true' : undefined}
            disabled={generating} onClick={() => openConversation(item.id)}><span className="session-text"><span>{item.title}</span></span></button></li>)}
      </Sidebar>
      <main className="conversation-pane" aria-label="Conversa">
        {active && rename !== null && <form className="inline-panel" onSubmit={event => {
            event.preventDefault()
            if (!rename.trim()) return
            setHistory(items => items.map(item => item.id === active.id ? { ...item, title: rename.trim() } : item))
            setRename(null)
          }}>
            <label>Nome da conversa <input value={rename} onChange={event => setRename(event.target.value)} /></label>
            <div className="actions"><button type="button" className="button-outline" onClick={() => setRename(null)}>Cancelar</button><button type="submit" className="primary">Salvar</button></div>
          </form>}
          {active && deleting && <div className="inline-panel">
            <p>Excluir permanentemente “{active.title}”?</p>
            <div className="actions"><button className="button-outline" onClick={() => setDeleting(false)}>Cancelar</button>
              <button className="primary" onClick={() => { setHistory(items => items.filter(item => item.id !== active.id)); openConversation(null) }}>Excluir</button></div>
          </div>}
        <div className="feed" ref={scroll.feed} onScroll={scroll.onScroll}>
          <div className="reading-column" key={selected}>
            {!active && <div className="welcome"><LetterStar /><h2>Como posso ajudar?</h2><p>Escreva abaixo para começar.</p></div>}
            {active?.messages.map(message => <article className="exchange" key={message.id}>
              <p className="prompt">{message.prompt}</p>
              <div className="answer"><Markdown>{message.text}</Markdown>
                {message.interrupted && <p className="muted">Geração interrompida.</p>}
              </div>
            </article>)}
            {generating && <p className="working" role="status"><span className="working-text">Escrevendo</span></p>}
          </div>
        </div>
        <div className="composer-dock">
          {scroll.away && <button className="jump-button" onClick={scroll.jump}><Icon name="arrow" /> Ir para o fim</button>}
          {error && <Notice onClose={() => setError(false)}>Serviço indisponível. Seu rascunho foi mantido. Tente novamente quando o serviço voltar.</Notice>}
          <form className="composer" onSubmit={event => { event.preventDefault(); send() }}>
            <textarea aria-label="Mensagem" ref={composer} value={draft} onChange={event => setDraft(event.target.value)}
              onKeyDown={submitOnEnter} placeholder="Escreva sua mensagem…" rows={1} />
            <div className="composer-footer">
              <Select label="Modelo" icon="model" options={[{ value: model, label: 'Demonstração', hint: 'Respostas prontas, sem modelo real.' }]} value={model} onChange={setModel} disabled={generating} />
              <span className="composer-space" />
              {generating ? <button className="send-button" type="button" aria-label="Interromper" onClick={stop}><Icon name="stop" /></button> :
                <button className="primary send-button" type="submit" aria-label={error ? 'Tentar novamente' : 'Enviar'}
                  disabled={!draft.trim()}><Icon name="send" /></button>}
            </div>
          </form>
        </div>
      </main>
    </div>
  </div>
}

import { useEffect, useRef, useState } from 'react'
import { modelOption } from '../agent/models'
import { Select } from '../controls'
import { Icon } from '../conversation'
import type { Language, Notebook, SqlCell } from './contract'
import type { AskState } from './useAsk'

const slow = 15

/** Says that the model is working, and why it takes long when it does. */
export function Writing({ changing = false, language = 'sql', thinking = false }: { changing?: boolean; language?: Language; /** It may only answer, without code. */ thinking?: boolean }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const clock = setInterval(() => setSeconds(old => old + 1), 1000)
    return () => clearInterval(clock)
  }, [])
  return <p className="ws-writing" role="status"><span>{thinking ? 'Pensando' : `${changing ? 'Mudando' : 'Escrevendo'} ${language === 'sql' ? 'a consulta' : 'o código'}`}…</span>
    {seconds >= slow && <small>Se o modelo estava desligado, ele leva até 2 minutos para responder a primeira vez.</small>}</p>
}

export function AskBar({ ask, doc }: { ask: AskState; doc: Notebook }) {
  const field = useRef<HTMLTextAreaElement>(null)
  const target = doc.celulas.find((cell): cell is SqlCell => cell.id === ask.target && cell.tipo === 'sql')
  const targetId = target?.id
  useEffect(() => { if (targetId) field.current?.focus() }, [targetId])
  const send = () => void ask.ask(ask.text, target)
  return <div className="ws-dock">
    {ask.notice && <p className="ws-notice" role="alert"><Icon name="alert" /><span>{ask.notice}</span></p>}
    <form className="composer ws-askbar" onSubmit={event => { event.preventDefault(); send() }}>
      {target && <p className="ws-target"><Icon name="edit" /><span>Mudar: {target.titulo || 'consulta sem título'}</span>
        <button type="button" className="icon-button" aria-label="Fazer uma pergunta nova" title="Fazer uma pergunta nova" onClick={() => ask.aim()}><Icon name="close" /></button></p>}
      <div className="ws-askline">
        <textarea ref={field} rows={1} aria-label="Pergunta para a IA" value={ask.text} maxLength={4000} disabled={Boolean(ask.pending)}
          placeholder={ask.pending ? 'Aguarde a resposta…' : target ? 'O que mudar? Exemplo: só no cartão' : 'Pergunte em português ou escreva SQL'}
          onChange={event => ask.write(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send() } }} />
        <Select label="Modelo do notebook" icon="model" options={ask.models.map(id => modelOption(id))} value={ask.model} onChange={ask.choose} disabled={Boolean(ask.pending)} empty="Sem modelo" />
        {/* The keys keep React from turning the clicked stop button into the send button, which would submit the form. */}
        {ask.pending ? <button key="stop" type="button" className="send-button" aria-label="Parar" title="Parar" onClick={ask.stop}><Icon name="stop" /></button> :
          <button key="send" type="submit" className="primary send-button" aria-label="Perguntar" title="Perguntar" disabled={!ask.text.trim()}><Icon name="send" /></button>}
      </div>
    </form>
  </div>
}

import { useEffect, useRef } from 'react'
import { modelOption } from '../agent/models'
import { Select } from '../controls'
import { Icon } from '../conversation'
import { count } from '../data/format'
import { Markdown } from '../Markdown'
import { ResultCard } from './ResultCard'
import { LetterStar, Mark } from '../Star'
import { Writing } from './AskBar'
import type { CodeFile } from './contract'
import { FileBadge } from './parts'
import type { FileAskState } from './useFileAsk'
import { fileName } from './useFiles'

const aboutCode = ['Explique o que este código faz', 'Deixe este código mais simples']

/** The chat beside the code. What it writes goes straight to the file, already run. */
export function Assistant({ file, ask, focus, onClose }: { file: CodeFile; ask: FileAskState; focus: boolean; onClose: () => void }) {
  const { text, turns, pending, last } = ask.of(file.id)
  const talk = useRef<HTMLDivElement>(null)
  const written = Boolean(file.texto.trim())
  useEffect(() => { talk.current?.scrollTo?.({ top: talk.current.scrollHeight }) }, [turns])
  const send = (request: string) => void ask.ask(file.id, request)
  return <aside className="assistant" aria-label="Assistente">
    <header><Mark /><strong>Assistente</strong>
      {turns.length > 0 && <button type="button" className="icon-button" aria-label="Limpar a conversa" title="Limpar a conversa" disabled={pending} onClick={() => ask.clear(file.id)}><Icon name="trash" /></button>}
      <button type="button" className="icon-button" aria-label="Fechar o assistente" title="Fechar" onClick={onClose}><Icon name="close" /></button></header>
    <div className="assistant-talk" ref={talk} role="log" aria-label="Conversa com o assistente" tabIndex={0}>
      {turns.length === 0 && <div className="assistant-empty"><LetterStar rows={24} />
        <h3>{written ? 'O que fazer com este arquivo?' : 'O que você quer saber?'}</h3>
        <p>{written ? 'Peça uma mudança ou pergunte sobre o código.' : `Pergunte em português. Eu escrevo ${file.tipo === 'sql' ? 'o SQL' : 'o Python'} e já rodo.`}</p>
        {written && ask.model && <div>{aboutCode.map(request => <button type="button" className="button-outline" key={request} onClick={() => send(request)}>{request}</button>)}</div>}</div>}
      {turns.map((turn, at) => <article key={at}>
        <p className="assistant-asked">{turn.text}</p>
        {turn.pending && <div className="assistant-thinking"><Mark /><Writing thinking /></div>}
        {turn.reply && <div className="answer"><Markdown>{turn.reply}</Markdown></div>}
        {turn.change && <div className="assistant-change" data-undone={turn.change.undone || undefined}><FileBadge tipo={file.tipo} />
          <p><strong>{fileName(file)}</strong><small data-failed={turn.change.failed && !turn.change.undone || undefined}>{turn.change.undone ? 'Desfeito' :
            turn.change.failed ? 'Escrevi, mas ainda não roda' : turn.change.rows === undefined ? 'Rodou' : `Rodou, ${count(turn.change.rows, 'linha', 'linhas')}`}</small></p>
          {turn === last && !pending && <button type="button" className="button-quiet" title="Voltar ao que estava" onClick={() => ask.undo(file.id, turn)}><Icon name="undo" />Desfazer</button>}</div>}
        {turn.change?.data && !turn.change.undone && <ResultCard title={turn.change.title} data={turn.change.data} view={/gr[áa]fico/i.test(turn.text) ? 'chart' : undefined} />}
        {turn.failure && <div className="assistant-failure" role="alert"><p>{turn.failure}</p>
          {at === turns.length - 1 && <button type="button" className="button-outline" onClick={() => void ask.ask(file.id, turn.text, turn.error)}>Tentar de novo</button>}</div>}
      </article>)}
    </div>
    <form className="composer" onSubmit={event => { event.preventDefault(); send(text) }}>
      <textarea rows={1} autoFocus={focus} aria-label="Pedido para a IA" value={text} maxLength={4000}
        placeholder={written ? 'Peça uma mudança ou pergunte' : 'Diga o que quer saber'} onChange={event => ask.write(file.id, event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(text) } }} />
      <div className="composer-footer">
        <Select label="Modelo" icon="model" options={ask.models.map(id => modelOption(id))} value={ask.model} onChange={ask.choose} disabled={pending} empty="Sem modelo" />
        <span className="composer-space" />
        {/* The keys keep React from turning the clicked stop button into the send button, which would submit the form. */}
        {pending ? <button key="stop" type="button" className="send-button" aria-label="Parar" title="Parar" onClick={ask.stop}><Icon name="stop" /></button> :
          <button key="send" type="submit" className="primary send-button" aria-label="Pedir" title="Pedir" disabled={!text.trim() || !ask.model}><Icon name="send" /></button>}
      </div>
    </form>
  </aside>
}

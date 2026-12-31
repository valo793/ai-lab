import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Icon, type IconName } from '../conversation'
import { message } from '../workspace/saving'
import type { Connection, LinkState, ServiceId } from './contract'
import type { ConnectionsState } from './useConnections'

export const services: Record<ServiceId, { name: string; hint: string; icon: IconName; /** Usual port. */ port?: number }> = {
  ia: { name: 'Modelo', hint: 'Responde às conversas e escreve as consultas.', icon: 'model', port: 10100 },
  dados: { name: 'Dados', hint: 'Consultas, Catálogo, Ontologia e Pipeline.', icon: 'data' },
  conversas: { name: 'Conversas', hint: 'Guarda o histórico no servidor.', icon: 'chat' },
  modelos: { name: 'Modelos de fora', hint: 'Leva aos provedores que você cadastrou.', icon: 'spark' },
}
const states: Record<LinkState, { label: string; dot: string }> = {
  ligada: { label: 'Conectado', dot: 'ok' }, conectando: { label: 'Conectando…', dot: 'running' }, falhou: { label: 'Sem conexão', dot: 'failed' },
  parada: { label: 'Programa desligado', dot: 'waiting' }, vazia: { label: 'Não configurado', dot: 'idle' }, fora: { label: 'Configurado fora do app', dot: 'idle' },
}

function Edit({ item, known, onSave, onClose }: { item: Connection; /** Another machine already in use. */ known: string; onSave: ConnectionsState['save']; onClose: () => void }) {
  const id = useId()
  const [machine, setMachine] = useState(item.maquina || known)
  const [port, setPort] = useState(String(item.porta ?? services[item.id].port ?? ''))
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState('')
  async function save(target: Parameters<ConnectionsState['save']>[1]) {
    setSaving(true)
    setFailure('')
    try {
      await onSave(item.id, target)
      onClose()
    } catch (reason) {
      setFailure(message(reason, 'Não foi possível guardar. Tente de novo.'))
      setSaving(false)
    }
  }
  return <form className="connection-form" onSubmit={event => { event.preventDefault(); void save({ maquina: machine.trim(), porta: Number(port) }) }}>
    <div><label htmlFor={`${id}-machine`}>Máquina</label>
      <input className="settings-input" id={`${id}-machine`} autoFocus required maxLength={255} spellCheck={false} autoComplete="off" placeholder="usuario@servidor" value={machine} onChange={event => setMachine(event.target.value)} /></div>
    <div><label htmlFor={`${id}-port`}>Porta</label>
      <input className="settings-input" id={`${id}-port`} required inputMode="numeric" pattern="[0-9]{1,5}" title="Um número até 65535" autoComplete="off" value={port} onChange={event => setPort(event.target.value)} /></div>
    <footer>{item.porta !== null && <button type="button" className="button-quiet" disabled={saving} onClick={() => void save(null)}><Icon name="trash" />Tirar</button>}
      <button type="button" className="button-outline" disabled={saving} onClick={onClose}>Cancelar</button>
      <button type="submit" className="primary" disabled={saving}>{saving ? 'Guardando…' : 'Guardar'}</button></footer>
    {failure && <p className="settings-error" role="alert">{failure}</p>}
  </form>
}

export function Connections({ state: { items, save } }: { state: ConnectionsState }) {
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const [editing, setEditing] = useState<ServiceId>()
  const known = items.find(item => item.id !== 'ia' && item.maquina)?.maquina ?? ''
  useLayoutEffect(() => { if (!editing) heading.current?.focus() }, [editing])
  return <section className="settings-body" aria-labelledby={`${id}-title`}>
    <h3 tabIndex={-1} ref={heading} id={`${id}-title`}>Conexões</h3>
    <p className="settings-lead">O app abre os túneis até os seus servidores e refaz se caírem. Ele usa a chave SSH que já está neste computador.</p>
    <ul className="connections">{items.map(item => {
      const { name, hint, icon } = services[item.id]
      const { label, dot } = states[item.estado]
      return <li key={item.id} data-editing={editing === item.id || undefined}>
        <div className="connection"><Icon name={icon} />
          <p><strong>{name}</strong><small>{item.porta === null ? hint : `${item.maquina}, porta ${item.porta}`}</small></p>
          <span className="connection-state" role="status" aria-label={`${name}: ${label}`}><span className="dot" data-state={dot} />{label}</span>
          {editing !== item.id && item.estado !== 'fora' && (item.porta === null ? <button type="button" className="button-outline" aria-label={`Configurar ${name}`} onClick={() => setEditing(item.id)}>Configurar</button> :
            <button type="button" className="icon-button" aria-label={`Editar ${name}`} title="Editar" onClick={() => setEditing(item.id)}><Icon name="edit" /></button>)}</div>
        {item.motivo && editing !== item.id && <p className="connection-reason">{item.motivo}</p>}
        {editing === item.id && <Edit item={item} known={item.id === 'ia' ? '' : known} onSave={save} onClose={() => setEditing(undefined)} />}
      </li>
    })}</ul>
  </section>
}

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from '../conversation'
import { UpdateDetails } from './AppUpdate'
import type { AppUpdateState } from './useAppUpdate'
import { accessLevels, defaultAccess, saveDefaultAccess } from './access'
import { Connections } from './Connections'
import type { CustomModels, ModelInfo } from './contract'
import { ModelSettings, type ModelSettingsPreview } from './ModelSettings'
import type { ConnectionsState } from './useConnections'

export type SettingsSection = 'permissoes' | 'conexoes' | 'modelos' | 'atualizacao'
const sections: { id: SettingsSection; label: string; icon: IconName }[] = [
  { id: 'permissoes', label: 'Permissões', icon: 'shieldCheck' },
  { id: 'conexoes', label: 'Conexões', icon: 'plug' },
  { id: 'modelos', label: 'Modelos de fora', icon: 'model' },
  { id: 'atualizacao', label: 'Atualização', icon: 'reload' },
]

function AccessSettings() {
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const [access, setAccess] = useState(defaultAccess)
  const [kept, setKept] = useState(true)
  useLayoutEffect(() => { heading.current?.focus() }, [])
  return <section className="settings-body" aria-labelledby={`${id}-title`}>
    <h3 tabIndex={-1} ref={heading} id={`${id}-title`}>Permissões</h3>
    <p className="settings-lead" id={`${id}-lead`}>Escolha como o agente começa em cada conversa com uma pasta. Dá para trocar depois, dentro da conversa.</p>
    <div className="settings-access" role="radiogroup" aria-label="Permissão padrão" aria-describedby={`${id}-lead`}>
      {accessLevels.map(level => <label className="settings-card" key={level.value}>
        <input type="radio" name={id} checked={access === level.value} aria-labelledby={`${id}-${level.value}`}
          aria-describedby={`${id}-${level.value}-hint`} onChange={() => {
            setAccess(level.value)
            setKept(saveDefaultAccess(level.value))
          }} />
        <Icon name={level.icon} />
        <span><strong id={`${id}-${level.value}`}>{level.label}</strong><small id={`${id}-${level.value}-hint`}>{level.hint}</small></span>
      </label>)}
    </div>
    {kept ? <p className="settings-hint">Vale para as próximas conversas. As que já estão abertas continuam como estão.</p> :
      <p className="settings-error" role="alert">Não foi possível guardar a escolha neste computador.</p>}
  </section>
}

function UpdateSettings({ state }: { state: AppUpdateState }) {
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const { version, update, search, look } = state
  const looking = search.state === 'looking'
  useLayoutEffect(() => { heading.current?.focus() }, [])
  return <section className="settings-body" aria-labelledby={`${id}-title`}>
    <h3 tabIndex={-1} ref={heading} id={`${id}-title`}>Atualização</h3>
    <p className="settings-lead">O app procura uma versão nova ao abrir e a cada 30 minutos. Nada é baixado sem você pedir.</p>
    <div className="settings-version">
      <p><span>Versão instalada</span><strong>{version || 'Desconhecida'}</strong></p>
      {!update && <button type="button" className="button-outline" aria-disabled={looking} onClick={() => void look()}>
        {looking ? <span className="settings-spinner" aria-hidden="true" /> : <Icon name="reload" />}{looking ? 'Procurando…' : 'Procurar atualização'}</button>}
    </div>
    {update ? <div className="settings-update"><h4>Versão nova disponível</h4><UpdateDetails state={state} /></div> :
      search.state === 'failed' ? <p className="settings-error" role="alert">{search.message}. Confira a internet e tente de novo.</p> :
        <p className="settings-found" role="status">{search.state === 'current' && <><Icon name="check" />Você já está na versão mais nova.</>}</p>}
  </section>
}

/** Covers the conversation, which stays as it was underneath. */
export function Settings({ initial, appUpdate, connections, customModels, models, selected, startAdding, preview, onClose }: {
  initial: SettingsSection
  appUpdate?: AppUpdateState
  connections?: ConnectionsState
  customModels?: CustomModels
  models: ModelInfo[]
  selected: string
  startAdding?: boolean
  preview?: ModelSettingsPreview
  onClose: () => void
}) {
  const id = useId()
  const screen = useRef<HTMLDivElement>(null)
  const available = (item: SettingsSection) => item === 'permissoes' || Boolean({ conexoes: connections, modelos: customModels, atualizacao: appUpdate }[item])
  const [section, setSection] = useState<SettingsSection>(available(initial) ? initial : 'permissoes')
  const [direct, setDirect] = useState(true)

  useLayoutEffect(() => {
    function keepFocus(event: FocusEvent) {
      if (event.target instanceof Node && !screen.current?.contains(event.target)) screen.current?.querySelector('h3')?.focus()
    }
    document.addEventListener('focusin', keepFocus)
    return () => document.removeEventListener('focusin', keepFocus)
  }, [])

  function keys(event: KeyboardEvent) {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      onClose()
    }
    if (event.key !== 'Tab') return
    const radios = new Set([...screen.current?.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked') ?? []]
      .map(input => input.name))
    const items = [...screen.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)') ?? []]
      .filter(item => !item.closest('[hidden]') && (!(item instanceof HTMLInputElement) || item.type !== 'radio' ||
        item.checked || !radios.has(item.name)))
    const edge = event.shiftKey ? items[0] : items.at(-1)
    if (document.activeElement !== edge) return
    event.preventDefault()
    const target = event.shiftKey ? items.at(-1) : items[0]
    target?.focus()
  }

  return createPortal(<div className="settings-screen" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} ref={screen} onKeyDown={keys}>
    <header className="conversation-top" data-tauri-drag-region="deep">
      <button type="button" className="button-quiet settings-back" onClick={onClose}><Icon name="arrow" />Voltar à conversa</button>
      <h2 id={`${id}-title`}>Configurações</h2>
    </header>
    <div className="settings-layout">
      <nav aria-label="Seções das configurações">{sections.filter(item => available(item.id)).map(item =>
        <button type="button" key={item.id} aria-current={section === item.id ? 'page' : undefined} onClick={() => {
          setSection(item.id)
          setDirect(false)
        }}><Icon name={item.icon} />{item.label}{item.id === 'atualizacao' && appUpdate?.update && <span className="nav-news" role="img" aria-label="versão nova" />}</button>)}</nav>
      <div className="settings-content">
        {section === 'modelos' && customModels ? <ModelSettings settings={customModels} models={models} selected={selected}
          startAdding={direct && startAdding} preview={direct ? preview : undefined} /> :
          section === 'conexoes' && connections ? <Connections state={connections} /> :
          section === 'atualizacao' && appUpdate ? <UpdateSettings state={appUpdate} /> : <AccessSettings />}
      </div>
    </div>
  </div>, document.body)
}

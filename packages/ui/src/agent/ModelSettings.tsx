import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../conversation'
import { modelOption } from './models'
import type { CustomModels, ModelInfo, ModelPolicy, ModelProvider } from './contract'

const PROVIDERS: [ModelProvider, string][] = [
  ['openrouter', 'OpenRouter'], ['openai', 'OpenAI'], ['anthropic', 'Anthropic'],
  ['gemini', 'Google Gemini'], ['groq', 'Groq'], ['mistral', 'Mistral'], ['other', 'Outro']
]
const LEVELS = {
  trains: { label: 'Guarda e treina', hint: 'Usa o que você envia para treinar modelos.', icon: 'alert' },
  retains: { label: 'Guarda, mas não treina', hint: 'Armazena o que você envia.', icon: 'shield' },
  no_retention: { label: 'Não guarda', hint: 'Descarta o que você envia após responder.', icon: 'shieldCheck' },
  unknown: { label: 'Não sei', hint: 'Vou tratar como se treinasse', icon: 'shieldQuestion' }
} as const

type Step = 'list' | 'key' | 'model' | 'data'
type Catalog = Awaited<ReturnType<CustomModels['discover']>>
type Field = 'key' | 'provider' | 'base' | 'model' | 'policy' | 'remove'
type Feedback = { field: Field; text: string }
type Busy = 'discover' | 'save' | 'remove'

export type ModelSettingsPreview = {
  step: Exclude<Step, 'list'>
  provider?: ModelProvider
  catalog?: Catalog
  model?: string
  error?: boolean
  searching?: boolean
}

function suggest(key: string): ModelProvider | '' {
  if (key.startsWith('sk-or-')) return 'openrouter'
  if (key.startsWith('sk-ant-')) return 'anthropic'
  if (key.startsWith('sk-')) return 'openai'
  if (key.startsWith('AIza')) return 'gemini'
  if (key.startsWith('gsk_')) return 'groq'
  return ''
}

function failure(error: unknown, field: Field): Feedback & { code: string } {
  const detail = error && typeof error === 'object' ? error as { code?: unknown; message?: unknown } : {}
  const code = typeof detail.code === 'string' ? detail.code : ''
  const message = typeof detail.message === 'string' ? detail.message.trim() : ''
  const fallback = {
    key: 'Confira a chave e o provedor.',
    provider: 'Confira o provedor escolhido.',
    base: 'Confira o endereço do provedor.',
    model: 'Confira o nome do modelo.',
    policy: 'Tente adicionar o modelo de novo.',
    remove: 'Tente apagar o modelo de novo.'
  }[field]
  const responses: Record<string, Feedback> = {
    invalid_key: { field: 'key', text: 'O provedor recusou a chave. Confira e tente de novo.' },
    invalid_key_source: { field: 'key', text: 'A chave guardada não pôde ser usada. Informe uma chave ou escolha outra do mesmo endereço.' },
    upstream: { field: 'model', text: 'O provedor não enviou a lista. Digite o nome do modelo.' },
    vault_unavailable: { field, text: 'O serviço ainda não foi preparado para guardar chaves. Peça a quem cuida dele para configurar.' },
    conflict: { field, text: 'A lista de modelos mudou. Tente de novo.' },
    vault_full: { field, text: 'O limite de modelos foi atingido. Apague um modelo para abrir espaço.' },
    invalid_arguments: { field, text: fallback },
    invalid_provider: { field, text: fallback },
    invalid_model: { field: 'model', text: 'Confira o nome do modelo e tente de novo.' }
  }
  const normalized = code === 'discovery_failed' || code.startsWith('upstream_') ? 'upstream' :
    code === 'vault_conflict' ? 'conflict' : code
  // The service sanitizes its messages. Only display established phrases that fit the UI vocabulary.
  const safeMessages = new Set(['Modelo não encontrado.', 'A lista de modelos mudou. Tente de novo.'])
  return { code: normalized, ...responses[normalized] ?? { field, text: safeMessages.has(message) ? message : fallback } }
}

export function ModelSettings({ settings, models, onClose, selected, startAdding, preview }: {
  settings: CustomModels
  models: ModelInfo[]
  onClose: () => void
  selected: string
  startAdding?: boolean
  preview?: ModelSettingsPreview
}) {
  const id = useId()
  const panel = useRef<HTMLElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const keyInput = useRef<HTMLInputElement>(null)
  const modelInput = useRef<HTMLInputElement>(null)
  const confirmation = useRef<HTMLButtonElement>(null)
  const listFocus = useRef('')
  const request = useRef(0)
  const editedProvider = useRef(false)
  const [step, setStep] = useState<Step>(preview?.step ?? (startAdding ? 'key' : 'list'))
  const [provider, setProvider] = useState<ModelProvider | ''>(preview?.provider ?? '')
  const [base, setBase] = useState('')
  const [hasKey, setHasKey] = useState(false)
  const [visible, setVisible] = useState(false)
  const [source, setSource] = useState('')
  const [catalog, setCatalog] = useState<Catalog | undefined>(preview?.catalog)
  const [query, setQuery] = useState(preview?.model ?? '')
  const [active, setActive] = useState(-1)
  const [model, setModel] = useState(preview?.model ?? '')
  const [policy, setPolicy] = useState<ModelPolicy>('unknown')
  const [busy, setBusy] = useState<Busy | null>(preview?.searching ? 'discover' : null)
  const [feedback, setFeedback] = useState<Feedback | null>(preview?.error ? failure({ code: 'invalid_key' }, 'key') : null)
  const [removing, setRemoving] = useState('')
  const [beforeSave, setBeforeSave] = useState<Set<string> | null>(null)

  const screen = settings.enabled ? step : 'list'
  const label = PROVIDERS.find(([value]) => value === provider)?.[1]
  const sources = label ? models.filter(item => item.custom && item.data_policy?.provider === label) : []
  const fresh = beforeSave && models.find(item => !beforeSave.has(item.id))?.id
  const needsKey = !source && !catalog?.discovery_token
  const locked = model.endsWith(':free') && (provider === 'openrouter' ||
    (provider === 'other' && URL.canParse(base) && new URL(base).hostname === 'openrouter.ai'))
  const term = query.trim()
  const matches = useMemo(() => {
    const search = term.toLowerCase()
    return catalog?.models.slice(0, 400).filter(item => `${item.name} ${item.id}`.toLowerCase().includes(search)) ?? []
  }, [catalog, term])
  const manual = Boolean(term && !matches.some(item => item.id.toLowerCase() === term.toLowerCase() ||
    item.name.toLowerCase() === term.toLowerCase()))
  const choices = manual ? [{ id: term, name: '', manual: true }, ...matches] : matches
  const listed = Boolean(catalog?.models.length)
  const focused = choices[active]

  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0
    if (screen === 'key' && keyInput.current) keyInput.current.focus()
    else if (screen === 'model') modelInput.current?.focus()
    else heading.current?.focus()
  }, [screen])

  useLayoutEffect(() => {
    if (removing) confirmation.current?.focus()
    else if (listFocus.current) {
      const origin = [...panel.current?.querySelectorAll<HTMLButtonElement>('[data-remove]') ?? []]
        .find(button => button.dataset.remove === listFocus.current)
      listFocus.current = ''
      const target = origin ?? heading.current
      target?.focus()
    }
  }, [removing])

  const attachKey = useCallback((input: HTMLInputElement | null) => {
    keyInput.current = input
    return () => {
      if (input) input.value = ''
      keyInput.current = null
    }
  }, [])

  useLayoutEffect(() => {
    function keepFocus(event: FocusEvent) {
      if (event.target instanceof Node && !panel.current?.contains(event.target)) heading.current?.focus()
    }
    document.addEventListener('focusin', keepFocus)
    return () => {
      document.removeEventListener('focusin', keepFocus)
      request.current += 1
    }
  }, [])

  useLayoutEffect(() => {
    if (fresh) body.current?.querySelector('[data-fresh]')?.scrollIntoView?.({ block: 'nearest' })
  }, [fresh])

  useEffect(() => {
    if (!fresh) return
    const timer = window.setTimeout(() => setBeforeSave(null), 2100)
    return () => window.clearTimeout(timer)
  }, [fresh])

  function clearKey() {
    if (keyInput.current) keyInput.current.value = ''
    setHasKey(false)
    setVisible(false)
  }

  function close() {
    request.current += 1
    clearKey()
    onClose()
  }

  function back() {
    if (busy === 'save' || busy === 'remove') return
    request.current += 1
    clearKey()
    setBusy(null)
    setFeedback(null)
    if (screen === 'data') setStep('model')
    else if (screen === 'model') setStep('key')
    else if (screen === 'key') setStep('list')
    else if (removing) cancelRemoval()
    else close()
  }

  function start() {
    setRemoving('')
    setFeedback(null)
    editedProvider.current = false
    setProvider('')
    setBase('')
    setSource('')
    setCatalog(undefined)
    setQuery('')
    setModel('')
    setActive(-1)
    setPolicy('unknown')
    setStep('key')
  }

  function takeKey() {
    const value = keyInput.current?.value.trim()
    clearKey()
    return value
  }

  function openModels(found?: Catalog) {
    setCatalog(found)
    setQuery('')
    setActive(-1)
    setModel('')
    setPolicy('unknown')
    setStep('model')
  }

  async function discover() {
    if (busy) return
    if (!provider) return setFeedback({ field: 'provider', text: 'Escolha o provedor da chave.' })
    if (provider === 'other' && (!URL.canParse(base.trim()) || new URL(base.trim()).protocol !== 'https:')) {
      return setFeedback({ field: 'base', text: 'Informe um endereço que comece com https://.' })
    }
    setFeedback(null)
    if (source) {
      clearKey()
      openModels()
      return
    }
    const key = takeKey()
    if (!key) {
      keyInput.current?.focus()
      return setFeedback({ field: 'key', text: 'Digite a chave do provedor.' })
    }
    const pending = ++request.current
    setBusy('discover')
    try {
      const found = await settings.discover({ provider, base_url: provider === 'other' ? base.trim() : undefined, key })
      if (pending === request.current) openModels(found)
    } catch (error) {
      if (pending !== request.current) return
      const issue = failure(error, provider === 'other' ? 'base' : 'key')
      if (issue.code === 'upstream') {
        openModels()
        setFeedback({ field: 'model', text: 'O provedor não enviou a lista. Digite o nome do modelo.' })
      } else {
        setFeedback(issue)
        if (issue.field === 'key') keyInput.current?.focus()
      }
    } finally {
      if (pending === request.current) setBusy(null)
    }
  }

  function pick(value: string) {
    if (!value) return
    setModel(value)
    setQuery(value)
    setActive(-1)
    setFeedback(null)
    setStep('data')
  }

  async function save() {
    if (busy || !provider) return
    const key = takeKey()
    if (needsKey && !key) {
      keyInput.current?.focus()
      return setFeedback({ field: 'key', text: 'Digite a chave para adicionar o modelo.' })
    }
    const ids = new Set(models.map(item => item.id))
    const pending = ++request.current
    setBusy('save')
    setFeedback(null)
    try {
      await settings.add({
        provider, base_url: provider === 'other' ? base.trim() : undefined,
        ...(source ? { key_from: source } : catalog?.discovery_token ? { discovery_token: catalog.discovery_token } : { key }),
        model, name: catalog?.models.find(item => item.id === model)?.name, policy: locked ? 'trains' : policy
      })
      if (pending !== request.current) return
      setBeforeSave(ids)
      setStep('list')
    } catch (error) {
      if (pending !== request.current) return
      const issue = failure(error, 'policy')
      setFeedback(issue)
      if (issue.field === 'key') {
        setSource('')
        setStep('key')
      } else if (issue.field === 'model' && issue.code === 'invalid_model') setStep('model')
      else if (issue.field === 'model') setFeedback({ field: 'policy', text: 'O provedor não respondeu. Tente adicionar o modelo de novo.' })
    } finally {
      if (pending === request.current) setBusy(null)
    }
  }

  async function remove(id: string) {
    if (busy) return
    const pending = ++request.current
    setBusy('remove')
    setFeedback(null)
    try {
      await settings.remove(id)
      if (pending === request.current) {
        listFocus.current = id
        setRemoving('')
      }
    } catch (error) {
      if (pending === request.current) setFeedback(failure(error, 'remove'))
    } finally {
      if (pending === request.current) {
        setBusy(null)
        confirmation.current?.focus()
      }
    }
  }

  function cancelRemoval() {
    listFocus.current = removing
    setFeedback(null)
    setRemoving('')
  }

  function modelKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      pick(focused?.id ?? choices[0]?.id ?? term)
    }
    if (!listed || !choices.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    event.preventDefault()
    const next = active < 0 ? (event.key === 'ArrowDown' ? 0 : choices.length - 1)
      : (active + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
    setActive(next)
    document.getElementById(`${id}-option-${next}`)?.scrollIntoView?.({ block: 'nearest' })
  }

  function dialogKeys(event: KeyboardEvent) {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      back()
    }
    if (event.key !== 'Tab') return
    const radios = new Set([...panel.current?.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked') ?? []]
      .map(input => input.name))
    const items = [...panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)') ?? []]
      .filter(item => !item.closest('[hidden]') && (!(item instanceof HTMLInputElement) || item.type !== 'radio' ||
        item.checked || !radios.has(item.name)))
    const first = items[0]
    const last = items.at(-1)
    if ((event.shiftKey && (document.activeElement === first || document.activeElement === heading.current)) ||
      (!event.shiftKey && document.activeElement === last)) {
      event.preventDefault()
      const target = event.shiftKey ? last : first
      target?.focus()
    }
  }

  function errorAt(field: Field) {
    return feedback?.field === field ? <p className="settings-error" id={`${id}-${field}-error`} role="alert">{feedback.text}</p> : null
  }

  function fieldError(field: Field) {
    return { 'aria-invalid': feedback?.field === field || undefined,
      'aria-describedby': feedback?.field === field ? `${id}-${field}-error` : undefined }
  }

  function keyField() {
    return <div>
      {screen !== 'key' && <label htmlFor={`${id}-key`}>Chave de API</label>}
      <div className="settings-key">
        <input id={`${id}-key`} ref={attachKey} type={visible ? 'text' : 'password'} autoComplete="off" spellCheck={false}
          aria-label={screen === 'key' ? 'Chave de API' : undefined} placeholder="Cole aqui"
          autoCapitalize="none" maxLength={4096} readOnly={Boolean(busy)} {...fieldError('key')}
          onChange={event => {
            const value = event.currentTarget.value.trim()
            setHasKey(Boolean(value))
            if (screen === 'key' && !editedProvider.current) setProvider(suggest(value))
            if (feedback?.field === 'key') setFeedback(null)
          }} />
        <button type="button" className="icon-button" aria-label={visible ? 'Ocultar chave' : 'Mostrar chave'}
          title={visible ? 'Ocultar chave' : 'Mostrar chave'} onClick={() => setVisible(!visible)}>
          <Icon name={visible ? 'eyeOff' : 'eye'} />
        </button>
      </div>
      {errorAt('key')}
    </div>
  }

  const submit = screen === 'key' ? discover : screen === 'model'
    ? () => pick(focused?.id ?? choices[0]?.id ?? term) : save
  const number = { key: 1, model: 2, data: 3 }
  const title = { key: 'Cole a chave de API', model: 'Escolha o modelo', data: 'O que o provedor faz com o que você envia?' }

  return createPortal(<div className="settings-overlay">
    <section className="model-settings" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}
      ref={panel} onKeyDown={dialogKeys}>
      <header>
        <div>
          <h2 id={`${id}-title`}>Configurações</h2>
          {screen !== 'list' && <p className="settings-progress">Adicionar modelo · {number[screen]} de 3</p>}
        </div>
        <button type="button" className="icon-button" aria-label="Fechar configurações" title="Fechar"
          onClick={close}><Icon name="close" /></button>
      </header>
      <form onSubmit={event => { event.preventDefault(); if (screen !== 'list') void submit() }} noValidate>
        <div className="settings-body" ref={body}>
          <h3 tabIndex={-1} ref={heading} id={`${id}-step`}>{screen === 'list' ? 'Modelos de fora' : title[screen]}</h3>
          {screen === 'list' && (!settings.enabled || !models.length) && <div className="settings-empty">
            <span><Icon name="model" /></span>
            <div>
              <p>{settings.enabled ? 'Nenhum modelo de fora cadastrado.' : 'O serviço de modelos ainda não está disponível.'}</p>
              <p className="settings-hint">{settings.enabled ? 'Use Adicionar modelo para começar.' : 'Confira se o seu servidor está ligado e atualizado.'}</p>
            </div>
          </div>}
          {screen === 'list' && settings.enabled && models.length > 0 && <ul className="settings-models">
            {models.map(item => {
              const level = item.policy ?? (item.data_policy?.trains_on_data ? 'trains' : 'unknown')
              const name = modelOption(item.id, item.data_policy, item.name).label
              const confirming = removing === item.id
              return <li key={item.id} data-fresh={fresh === item.id || undefined}>
                <div className="settings-model-row">
                  <div className="settings-model-title">
                    <strong title={name}>{name}</strong>
                    <span className="settings-model-meta">
                      {item.data_policy?.provider ?? 'Local'}
                      <span className="settings-level" data-policy={level}><Icon name={LEVELS[level].icon} />{LEVELS[level].label}</span>
                    </span>
                  </div>
                  {!item.custom ? <span className="settings-included">Incluído</span> : confirming ?
                    <button type="button" ref={confirmation} className="button-quiet settings-confirm"
                      aria-describedby={selected === item.id ? `${id}-in-use` : undefined}
                      aria-disabled={busy === 'remove'} onClick={() => void remove(item.id)}>
                      {busy === 'remove' ? 'Apagando…' : 'Apagar?'}</button> :
                    <button type="button" className="icon-button settings-trash" aria-label={`Apagar ${name}`} title="Apagar"
                      data-remove={item.id} disabled={busy === 'remove'} onClick={() => {
                        setFeedback(null)
                        setRemoving(item.id)
                      }}><Icon name="trash" /></button>}
                </div>
                {confirming && <div className="settings-removal">
                  {selected === item.id && <p id={`${id}-in-use`}>Você está usando este modelo. Depois de apagar, escolha outro para continuar.</p>}
                  {errorAt('remove')}
                  <button type="button" className="button-quiet" disabled={busy === 'remove'} onClick={cancelRemoval}>Cancelar</button>
                </div>}
              </li>
            })}
          </ul>}
          {screen === 'key' && <div className="settings-fields">
            {!source && keyField()}
            <div role="radiogroup" aria-labelledby={`${id}-provider-label`} {...fieldError('provider')}>
              <p className="settings-label" id={`${id}-provider-label`}>Provedor</p>
              <div className="settings-providers">
                {PROVIDERS.map(([value, name]) => <label className="settings-card" key={value} data-provider={value}>
                  <input type="radio" name={`${id}-provider`} checked={provider === value} disabled={Boolean(busy)}
                    aria-labelledby={`${id}-provider-${value}`}
                    aria-describedby={value === 'other' ? `${id}-other-hint` : undefined}
                    onChange={() => {
                      editedProvider.current = true
                      setProvider(value)
                      setSource('')
                      setFeedback(null)
                    }} /><span id={`${id}-provider-${value}`}>{name}</span>
                  {value === 'other' && <small id={`${id}-other-hint`}>Informe o endereço</small>}
                </label>)}
              </div>
              {errorAt('provider')}
            </div>
            {provider === 'other' && <div>
              <label htmlFor={`${id}-base`}>Endereço do provedor</label>
              <input id={`${id}-base`} className="settings-input" type="url" placeholder="https://" autoComplete="off"
                value={base} readOnly={Boolean(busy)} {...fieldError('base')} onChange={event => setBase(event.target.value)} />
              {errorAt('base')}
            </div>}
            {sources.length > 0 && <div className="settings-sources">
              <label className="settings-source">
                <input type="checkbox" checked={Boolean(source)} disabled={Boolean(busy)}
                  onChange={event => {
                    clearKey()
                    setSource(event.target.checked ? sources[0].id : '')
                    setFeedback(null)
                  }} /> Usar a chave já guardada
              </label>
              {source && provider === 'other' && <p className="settings-hint">Informe o mesmo endereço usado no cadastro da chave.</p>}
              {source && sources.length > 1 && <div className="settings-source-options" role="radiogroup" aria-label="Chave guardada">
                {sources.map(item => <label className="settings-source" key={item.id}>
                  <input type="radio" name={`${id}-source`} checked={source === item.id} disabled={Boolean(busy)}
                    onChange={() => setSource(item.id)} />{item.name ?? item.id}
                </label>)}
              </div>}
            </div>}
          </div>}
          {screen === 'model' && <div>
            {!listed && !feedback && <p className="settings-hint" id={`${id}-manual`}>Digite o nome do modelo como aparece no provedor.</p>}
            <div className={listed ? 'settings-search' : undefined}>
              {listed && <Icon name="search" />}
              <input id={`${id}-model`} ref={modelInput} className="settings-input" autoComplete="off" spellCheck={false}
                aria-label={listed ? 'Buscar modelo' : 'Nome do modelo'}
                maxLength={512} value={query} onChange={event => { setQuery(event.target.value); setActive(-1) }}
                onKeyDown={modelKeys} {...fieldError('model')}
                aria-describedby={feedback?.field === 'model' ? `${id}-model-error` : listed ? undefined : `${id}-manual`}
                role={listed ? 'combobox' : undefined} aria-expanded={listed ? true : undefined}
                aria-autocomplete={listed ? 'list' : undefined} aria-controls={listed ? `${id}-catalog` : undefined}
                aria-activedescendant={listed && focused ? `${id}-option-${active}` : undefined} />
            </div>
            {errorAt('model')}
            {listed && <ul className="settings-catalog" role="listbox" id={`${id}-catalog`} aria-label="Modelos encontrados">
              {choices.map((item, index) => <li key={item.id} id={`${id}-option-${index}`} role="option"
                aria-selected={item.id === model} data-active={index === active || undefined}
                onMouseDown={event => event.preventDefault()} onClick={() => pick(item.id)}>
                {'manual' in item ? <span>Usar “{item.id}”</span> : <><span>{item.name}</span><small>{item.id}</small></>}
              </li>)}
            </ul>}
          </div>}
          {screen === 'data' && <div className="settings-fields">
            <div role="radiogroup" aria-labelledby={`${id}-step`} {...fieldError('policy')}>
              <div className="settings-policies">
                {(Object.keys(LEVELS) as ModelPolicy[]).map(value => <label className="settings-card" key={value}>
                  <input type="radio" name={`${id}-policy`} checked={(locked ? 'trains' : policy) === value}
                    disabled={Boolean(busy) || (locked && value !== 'trains')} onChange={() => setPolicy(value)} />
                  <span className="settings-policy-icon" data-policy={value}><Icon name={LEVELS[value].icon} /></span>
                  <span><strong>{LEVELS[value].label}</strong><small>{LEVELS[value].hint}</small></span>
                </label>)}
              </div>
              {locked && <p className="settings-hint">Os modelos :free do OpenRouter sempre guardam e treinam.</p>}
              {errorAt('policy')}
            </div>
            {needsKey && keyField()}
            <p className="settings-notice"><Icon name="alert" /><span>Os dados saem da sua rede em qualquer opção. O provedor pode cobrar pelo uso.</span></p>
          </div>}
        </div>
        <footer>
          {screen !== 'list' && <button type="button" className="button-outline" disabled={busy === 'save'} onClick={back}>Voltar</button>}
          {screen === 'list' && settings.enabled && <button type="button" className="primary" disabled={busy === 'remove'} onClick={start}>
            <Icon name="plus" />Adicionar modelo</button>}
          {screen !== 'list' && <button type="submit" className="primary settings-next"
            disabled={Boolean(busy) || (screen === 'key' && (!provider || (!hasKey && !source))) ||
              (screen === 'model' && !term && !focused)} data-loading={Boolean(busy) || undefined}>
            {busy && <span className="settings-spinner" aria-hidden="true" />}
            <span role={busy ? 'status' : undefined}>{busy === 'discover' ? 'Buscando…' : busy === 'save' ? 'Adicionando…' :
              screen === 'data' ? 'Adicionar modelo' : 'Continuar'}</span>
          </button>}
          {screen === 'list' && !settings.enabled && <button type="button" className="button-outline" onClick={close}>Fechar</button>}
        </footer>
      </form>
    </section>
  </div>, document.body)
}

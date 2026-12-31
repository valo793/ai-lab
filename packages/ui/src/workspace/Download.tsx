import { useState } from 'react'
import type { FileFormat, Language, WorkspacePort } from './contract'
import { Menu } from './parts'
import { message } from './saving'
import { outdated } from './useWorkspace'

/** Keeps the whole result as a file: the screen shows only its first rows. Key it by the result. */
export function Download({ download, name, code, language }: { download?: WorkspacePort['download']; name: string; code: string; language: Language }) {
  const [state, setState] = useState<{ busy?: boolean; text?: string; failed?: boolean }>({})
  if (!download) return null
  const save = (format: FileFormat) => {
    setState({ busy: true, text: 'Preparando…' })
    download(name, code, language, format).then(saved => setState(saved ? { text: `Salvo: ${saved}` } : {}), error =>
      setState({ failed: true, text: error?.code === 'not_found' ? outdated : message(error, 'Não foi possível baixar o resultado.') }))
  }
  return <>
    <span className="ws-download" role="status" data-failed={state.failed || undefined}>{state.text}</span>
    <Menu label="Baixar resultado" icon="download" disabled={state.busy} items={[
      { label: 'Excel', icon: 'file', hint: 'Todas as linhas, em planilha', onChoose: () => save('xlsx') },
      { label: 'CSV', icon: 'file', hint: 'Todas as linhas, para qualquer programa', onChoose: () => save('csv') },
    ]} />
  </>
}

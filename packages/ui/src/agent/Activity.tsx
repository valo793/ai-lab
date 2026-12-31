import { useEffect, useState, type ReactNode } from 'react'
import { Icon, type IconName } from '../conversation'
import type { AgentEvent, Change, Command } from './contract'
import { readableCommand } from './reducer'

export type Request = Extract<AgentEvent, { type: 'approval_requested' }>
export type Tool = Extract<AgentEvent, { type: 'tool_requested' }>
export type State = 'running' | 'waiting' | 'ok' | 'failed' | 'idle'

const errorText: Record<string, string> = {
  denied: 'Não permitido.', read_only: 'Esta conversa está em Só leitura.', stale_file: 'O arquivo mudou desde a leitura.', not_found: 'Não encontrado.', no_match: 'O trecho a trocar não foi encontrado.',
  ambiguous_match: 'O trecho a trocar aparece mais de uma vez.', outside_root: 'Fora da pasta do projeto.', secret_blocked: 'Arquivo protegido por conter segredos.',
  command_not_allowed: 'Comando não permitido.', timeout: 'Passou do tempo limite.', cancelled: 'Interrompido.', not_text: 'Não é um arquivo de texto.',
  too_large: 'Arquivo grande demais.', invalid_arguments: 'Pedido inválido do modelo.', query_failed: 'A consulta não rodou.', io: 'Não respondeu.',
}
const tools: Record<string, [IconName, string, string]> = {
  read_file: ['file', 'Lendo', 'Leu'], search_files: ['search', 'Procurando', 'Procurou'], list_files: ['folder', 'Listando arquivos', 'Listou arquivos'],
  git_status: ['changes', 'Consultando o Git', 'Consultou o Git'], edit_file: ['edit', 'Editando', 'Editou'], create_file: ['edit', 'Criando', 'Criou'],
  query_data: ['data', 'Consultando seus dados', 'Consultou seus dados'], show_result: ['table', 'Montando o resultado', 'Montou o resultado'],
  delete_file: ['edit', 'Excluindo', 'Excluiu'], run_command: ['tool', 'Rodando um comando', 'Rodou um comando'],
}

function quoted(parts: string[]) {
  return parts.map(part => /^[\w./:@=+-]+$/.test(part) ? part : JSON.stringify(part)).join(' ')
}
export const fullCommand = (command: Command) => quoted([command.program, ...command.args])
/** Short form for reading: `npm test` instead of the resolved node.exe and npm-cli.js paths. */
export function commandLine(command: Command) {
  const { name, args } = readableCommand(command)
  return quoted([name, ...args])
}
export const seconds = (ms: number) => ms < 60_000 ? `${(ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s` :
  `${Math.floor(ms / 60_000)} min ${Math.floor(ms / 1000) % 60} s`

/** Numbers each line as in the file: removed lines by the old numbering, the others by the new one. */
type DiffLine = { text: string; number?: number; kind?: 'diff-add' | 'diff-remove' }
function numberedLines(diff: string) {
  let before = NaN
  let after = NaN
  return diff.replace(/\n$/, '').split('\n').flatMap((text): DiffLine[] => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
    if (hunk) {
      before = Number(hunk[1])
      after = Number(hunk[2])
      return []
    }
    if (/^(--- |\+\+\+ )/.test(text) && Number.isNaN(after)) return []
    if (text.startsWith('\\')) return [{ text: 'Sem quebra de linha no fim do arquivo' }]
    if (text.startsWith('-')) return [{ text, number: before++, kind: 'diff-remove' }]
    if (text.startsWith('+')) return [{ text, number: after++, kind: 'diff-add' }]
    before += 1
    return [{ text, number: after++ }]
  })
}

function StateIcon({ state }: { state: State }) {
  if (state === 'running') return <span className="spinner" aria-hidden="true" />
  if (state === 'ok' || state === 'failed') return <span className={`state-${state}`}><Icon name={state === 'ok' ? 'check' : 'close'} /></span>
  return null
}

export function Diff({ change, badge, state, full, onOpen }: { change: Change; badge: string; state: State; full?: boolean; onOpen?: () => void }) {
  const lines = numberedLines(change.diff)
  const visibleLines = onOpen ? lines.slice(0, 8) : lines
  return <details className="block" open={full || !!onOpen || lines.length <= 24}>
    <summary><Icon name="edit" /><code className="change-path" title={change.path}><bdi>{change.path}</bdi></code>
      <span className="counts"><span className="added">+{change.added}</span> <span className="removed">−{change.removed}</span></span>
      <span className="badge" data-state={state}>{badge}</span><Icon name="chevron" /></summary>
    <pre className="diff" data-compact={onOpen ? true : undefined} aria-label={`Diff de ${change.path}`}>{visibleLines.map((line, index) => <span key={index}
      className={line.kind} data-line={line.number || undefined}>{line.text}{'\n'}</span>)}</pre>
    {onOpen && <button type="button" className="button-quiet diff-open" onClick={onOpen}>Ver mudança completa</button>}
  </details>
}

export function toolLabel(tool: Tool, done?: boolean): ReactNode {
  const subject = tool.summary === tool.tool || tool.tool === 'run_command' ? '' : tool.summary
  const [, doing, past] = tools[tool.tool] ?? ['tool', 'Usando ferramenta', 'Usou ferramenta']
  return <>{done ? past : doing}{subject && <> <code>{subject}</code></>}</>
}

/** One line per action. It opens only when there is something more to see. */
export function ToolRow({ tools: group, events, active }: { tools: Tool[]; events: AgentEvent[]; active: boolean }) {
  const tool = group[0]
  const result = events.filter(event => event.type === 'tool_finished').findLast(event => event.call_id === tool.call_id)
  const state: State = result ? result.ok ? 'ok' : 'failed' : active ? 'running' : 'idle'
  const reason = result?.error_code ? errorText[result.error_code] ?? result.error_code : ''
  const line = <><Icon name={tools[tool.tool]?.[0] ?? 'tool'} />
    <span className="row-text">{group.length > 1 ? `Leu ${group.length} arquivos` : toolLabel(tool, Boolean(result))}</span>
    {reason && <span className="muted">{reason}</span>}{state !== 'ok' && <StateIcon state={state} />}</>
  if (group.length === 1) return <div className="row">{line}</div>
  return <details className="row-group"><summary className="row">{line}<Icon name="chevron" /></summary>
    <ul>{group.map(item => <li key={item.seq}><code>{item.summary}</code></li>)}</ul></details>
}

export function CommandBlock({ request, events, decision, waiting, active }: {
  request: Request & { command: Command }; events: AgentEvent[]; decision?: 'approve' | 'deny'; waiting: boolean; active: boolean
}) {
  const { command, call_id } = request
  const output = events.filter(event => event.type === 'command_output').filter(event => event.call_id === call_id)
  const end = events.filter(event => event.type === 'command_finished').findLast(event => event.call_id === call_id)
  const passed = end?.exit_code === 0 && !end.timed_out
  const live = active && decision === 'approve' && !end
  const state: State = end ? passed ? 'ok' : 'failed' : waiting ? 'waiting' : live ? 'running' : 'idle'
  const status = end ? `${passed ? 'passou' : end.timed_out ? 'tempo esgotado' : 'falhou'} em ${seconds(end.duration_ms)}` :
    waiting ? 'Aguardando' : decision === 'deny' ? 'Recusado' : live ? 'Rodando' : 'Encerrado'
  return <details className="block" key={live ? 'live' : 'still'} open={live || (end && !passed) || undefined}>
    <summary><Icon name="tool" /><code>{commandLine(command)}</code><span className="badge" data-state={state}>{status}</span><Icon name="chevron" /></summary>
    <div className="block-body">
      <p className="muted">Em <code>{command.cwd}</code> · limite de {command.timeout_s} s{end?.exit_code != null && ` · código ${end.exit_code}`}{end?.truncated && ' · saída cortada'}</p>
      {(['stdout', 'stderr'] as const).map(stream => {
        const chunks = output.filter(event => event.stream === stream)
        return chunks.length > 0 && <pre key={stream} aria-label={stream}>{chunks.map(event => event.chunk).join('')}</pre>
      })}
      {!output.length && end && <p className="muted">Sem saída.</p>}
    </div>
  </details>
}

export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const total = Math.max(0, Math.floor((now - since) / 1000)) * 1000
  return <span className="elapsed" aria-hidden="true">{seconds(total)}</span>
}

import type { AgentEvent, Command } from './contract'

export interface AgentState {
  session_id: string
  seq: number
  events: AgentEvent[]
}

export function reduceAgentEvent(state: AgentState, event: AgentEvent): AgentState {
  if (state.session_id !== event.session_id || event.seq <= state.seq) return state
  return { session_id: state.session_id, seq: event.seq, events: [...state.events, event] }
}

export function verifiedCommand(events: AgentEvent[]) {
  const lastChange = events.findLast(event => event.type === 'change_applied' || event.type === 'change_reverted')
  const requests = events.filter(event => event.type === 'approval_requested' && event.kind === 'command')
  const verified = requests.findLast(request => {
    if (!request.command || request.seq <= (lastChange?.seq ?? -1) || !isVerification(request.command)) return false
    const result = events.filter(event => event.type === 'command_finished').findLast(event =>
      event.task_id === request.task_id && event.call_id === request.call_id && event.seq > request.seq)
    return result?.exit_code === 0 && !result.timed_out
  })
  return verified?.command
}

const npmCli = /[/\\]npm[/\\]bin[/\\]npm-cli\.js$/i

/** Undoes the executor's path resolution: `node.exe ...npm-cli.js test` becomes `npm test`. */
export function readableCommand({ program, args }: Command): { name: string; args: string[] } {
  const name = (program.split(/[/\\]/).at(-1) ?? program).toLowerCase().replace(/\.(exe|cmd|bat)$/, '')
  return name === 'node' && npmCli.test(args[0] ?? '') ? { name: 'npm', args: args.slice(1) } : { name, args }
}

function isVerification(command: Command) {
  const { name, args } = readableCommand(command)
  if (args.some(arg => /^(--version|--help|-V|-v|-h)$/.test(arg))) return false
  if (name === 'node') return args.some(arg => /^--test(=|$)/.test(arg) || /(^|[/\\])(tests?|__tests__)[/\\]|\.(test|spec)\.[cm]?[jt]s$/i.test(arg))
  if (name === 'python' || name === 'python3') return args[0] === '-m' && ['pytest', 'unittest'].includes(args[1])
  if (name === 'pytest') return true
  if (name === 'cargo') return ['test', 'check', 'clippy', 'build'].includes(args[0])
  if (name === 'npm' || name === 'pnpm' || name === 'yarn') {
    return ['test', 'typecheck', 'lint', 'build'].includes(args[0] === 'run' ? args[1] : args[0])
  }
  return false
}

export function commandVerified(events: AgentEvent[]): boolean {
  return Boolean(verifiedCommand(events))
}

import type { AgentEvent } from './contract'

type Request = Extract<AgentEvent, { type: 'tool_requested' }>
type Result = Extract<AgentEvent, { type: 'result_shown' }>
type Message = Extract<AgentEvent, { type: 'assistant_text' }>

export const resultTools = new Set(['query_data', 'show_result'])

export function transcript(events: readonly AgentEvent[]) {
  const tasks = new Map<string, AgentEvent[]>()
  for (const event of events) {
    const task = tasks.get(event.task_id)
    if (task) task.push(event)
    else tasks.set(event.task_id, [event])
  }

  const hidden = new Set<number>()
  const previous = new Map<number, Result[]>()
  for (const task of tasks.values()) {
    const queries = new Map<string, Request>()
    const shown = new Set<string>()
    const failed = new Map<string, number>()
    const kept: Result[] = []
    const replaced: Result[] = []
    let latestQuery: Request | undefined
    let latestResult: Result | undefined
    let text: Message | undefined
    let finished = false

    for (const event of task) {
      switch (event.type) {
        case 'assistant_text': text = event; break
        case 'tool_requested':
          if (text && resultTools.has(event.tool)) hidden.add(text.seq)
          text = undefined
          if (event.tool === 'query_data') {
            queries.set(event.call_id, event)
            latestQuery = event
          }
          break
        case 'tool_finished':
          if (!event.ok) failed.set(event.call_id, event.seq)
          break
        case 'result_shown': {
          latestResult = event
          if (!queries.has(event.call_id)) break
          shown.add(event.call_id)
          const prior = event.retry && kept.pop()
          if (prior) {
            hidden.add(prior.seq)
            replaced.push(prior)
          }
          kept.push(event)
          break
        }
        case 'task_finished': finished = true; break
      }
    }

    if (!finished && text?.next_tool && resultTools.has(text.next_tool)) hidden.add(text.seq)
    const waiting = !finished && (!text || text.next_tool !== undefined)
    if (waiting) for (const result of kept) hidden.add(result.seq)
    else if (kept.length && replaced.length) previous.set(kept[0].seq, replaced)

    for (const query of queries.values()) {
      const failure = failed.get(query.call_id)
      if ((waiting ? query !== latestQuery : shown.has(query.call_id)) ||
        (latestResult && failure !== undefined && failure < latestResult.seq)) hidden.add(query.seq)
    }
  }
  return { hidden, previous }
}

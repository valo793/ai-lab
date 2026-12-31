export type Saving = 'saved' | 'saving' | 'failed' | 'conflict'
/** An open document and how much of it the service already has. */
export interface Box<Doc> { doc: Doc; version: number; saved: number; busy?: Promise<void>; timer?: ReturnType<typeof setTimeout> }

const saveDelay = 700
const retryDelay = 5000

export const message = (error: unknown, otherwise: string) =>
  error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : otherwise
const code = (error: unknown) => error && typeof error === 'object' && 'code' in error ? error.code : undefined

interface Way<Doc> {
  /** Sends the document and returns what the service changed in it. */
  send: (doc: Doc) => Promise<Partial<Doc>>
  tell: (state: Saving, failure?: string) => void
  /** False once the document closed, so that nobody keeps trying to save it. */
  open: (box: Box<Doc>) => boolean
}

/** Sends until nothing is left, one request at a time. A failure tries again by itself; a conflict waits for the person. */
export function save<Doc>(box: Box<Doc>, way: Way<Doc>): Promise<void> {
  clearTimeout(box.timer)
  return box.busy ??= (async () => {
    while (box.saved < box.version) {
      const { version } = box
      way.tell('saving')
      try {
        const receipt = await way.send(box.doc)
        box.doc = { ...box.doc, ...receipt }
        box.saved = version
      } catch (error) {
        if (code(error) === 'conflict' || code(error) === 'not_found') return way.tell('conflict')
        way.tell('failed', `${message(error, 'O serviço não respondeu.')} O que você escreveu continua aqui.`)
        box.timer = setTimeout(() => { if (way.open(box)) void save(box, way) }, retryDelay)
        return
      }
    }
    way.tell('saved')
  })().finally(() => { box.busy = undefined })
}

export function edited<Doc>(box: Box<Doc>, doc: Doc, way: Way<Doc>) {
  box.doc = doc
  box.version += 1
  clearTimeout(box.timer)
  box.timer = setTimeout(() => void save(box, way), saveDelay)
}

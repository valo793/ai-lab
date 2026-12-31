import { useCallback, useEffect, useRef, useState } from 'react'
import { edited, save, type Box, type Saving } from '../workspace/saving'
import { outdated } from '../workspace/useWorkspace'
import type { Concept, ConceptDraft, DataPort, Ontology } from './contract'
import { reason } from './useData'

type Doc = Omit<Ontology, 'conceitos'> & { conceitos: ConceptDraft[] }
const needsValue = ({ operador }: ConceptDraft['filtros'][number]) => operador !== 'vazio' && operador !== 'preenchido'
export const complete = (filter: ConceptDraft['filtros'][number]) => !needsValue(filter) || Boolean(filter.valor.trim())
export const conceptAddress = (ontology: string, concept: string) => `ontologia.${ontology}.${concept}`

/** What the person says the tables mean. Every change is saved by itself, like in a notebook. */
export function useOntologies(data: DataPort | undefined, active: boolean) {
  const port = data?.ontologies
  const [docs, setDocs] = useState<Doc[]>()
  /** What the service found in each concept, by address. It is as old as the last save. */
  const [facts, setFacts] = useState<Record<string, Concept>>({})
  const [saving, setSaving] = useState<Record<string, Saving>>({})
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const [at, setAt] = useState<string>()
  const [concept, setConcept] = useState<string>()
  const boxes = useRef(new Map<string, Box<Doc>>())

  const learn = useCallback((ontologies: Ontology[]) => setFacts(old => ({ ...old,
    ...Object.fromEntries(ontologies.flatMap(({ conceitos }) => conceitos).map(item => [item.endereco, item])) })), [])
  const show = useCallback(() => setDocs([...boxes.current.values()].map(({ doc }) => doc).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))), [])

  const load = useCallback(async () => {
    if (!port) return
    setFailure('')
    try {
      const next = await port.list()
      const old = boxes.current
      // What was written here and is not saved yet wins over the list.
      boxes.current = new Map(next.map(doc => { const box = old.get(doc.id); return [doc.id, box && box.saved < box.version ? box : { doc, version: 0, saved: 0 }] }))
      learn(next)
      show()
    } catch (error) {
      setFailure((error as { code?: string } | undefined)?.code === 'not_found' ? outdated : reason(error, 'Não foi possível abrir as ontologias.'))
    }
  }, [port, learn, show])
  useEffect(() => { if (active) void load() }, [active, load])

  const way = useCallback((id: string) => ({
    async send({ revisao, nome, descricao, conceitos }: Doc) {
      const answer = await port!.save(id, { revisao, nome, descricao, conceitos: conceitos.map(item => ({ ...item, filtros: item.filtros.filter(complete) })) })
      learn([answer])
      return { revisao: answer.revisao, alterado_em: answer.alterado_em }
    },
    tell(state: Saving, why = '') {
      setSaving(old => ({ ...old, [id]: state }))
      setFailure(state === 'conflict' ? 'Esta ontologia mudou em outra janela. Aqui está como ela ficou.' : why)
      if (state === 'conflict') { boxes.current.delete(id); void port!.list().then(next => {
        const doc = next.find(item => item.id === id)
        if (doc) boxes.current.set(id, { doc, version: 0, saved: 0 })
        learn(next)
        show()
      }, () => {}) }
    },
    open: (box: Box<Doc>) => boxes.current.get(id) === box,
  }), [port, learn, show])

  const edit = useCallback((id: string, change: (doc: Doc) => Partial<Doc>) => {
    const box = boxes.current.get(id)
    if (!box) return
    edited(box, { ...box.doc, ...change(box.doc) }, way(id))
    show()
  }, [way, show])

  const act = async <T,>(work: (port: NonNullable<DataPort['ontologies']>) => Promise<T>, otherwise: string) => {
    if (!port) return
    setBusy(true)
    setFailure('')
    try { return await work(port) } catch (error) { setFailure(reason(error, otherwise)) } finally { setBusy(false) }
  }
  const waitForSaves = useCallback(() => {
    const pending = [...boxes.current].filter(([, box]) => box.saved < box.version)
    return pending.length ? Promise.all(pending.map(([id, box]) => save(box, way(id)))).then(() => {}) : undefined
  }, [way])

  const ontology = at === 'new' ? undefined : docs?.find(({ id }) => id === at) ?? docs?.[0]
  return {
    docs, ontology, concept: ontology?.conceitos.find(({ id }) => id === concept), facts, failure, busy,
    creating: at === 'new' || docs?.length === 0, saving: ontology && saving[ontology.id],
    go(id: string, inside?: string) { setAt(id); setConcept(inside) },
    pick: setConcept, edit, waitForSaves, retry: load,
    editConcept: (id: string, which: string, change: Partial<ConceptDraft>) => edit(id, ({ conceitos }) => ({ conceitos: conceitos.map(item => item.id === which ? { ...item, ...change } : item) })),
    create: (nome: string) => act(async port => {
      const doc = await port.create(nome)
      boxes.current.set(doc.id, { doc, version: 0, saved: 0 })
      show()
      setConcept(undefined)
      setAt(doc.id)
    }, 'Não foi possível criar a ontologia.'),
    remove: (id: string) => act(async port => {
      const box = boxes.current.get(id)
      clearTimeout(box?.timer)
      await box?.busy
      await port.remove(id)
      boxes.current.delete(id)
      show()
      setAt(undefined)
    }, 'Não foi possível apagar a ontologia.'),
  }
}
export type OntologiesState = ReturnType<typeof useOntologies>
export type OntologyDoc = Doc

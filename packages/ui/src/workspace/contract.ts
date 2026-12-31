import type { DataField, DataValue } from '../data/contract'

export interface Folder { id: string; nome: string; descricao: string; pai: string | null }
export interface UsedData {
  id: string; nome: string; tipo: 'conceito' | 'tabela'
  fontes: { nome: string; camada: string; tabelas: number }[]
  /** The person's choice that shapes this concept. */
  regra?: { pergunta: string; resposta: string; pendente: boolean }
}
export interface NotebookSummary {
  id: string; pasta: string | null; titulo: string; descricao: string; alterado_em: string
  usa: UsedData[]; perguntas: string[]
}
export type Language = 'sql' | 'python'
export interface FileSummary { id: string; pasta: string | null; /** Without the extension: the language says it. */ nome: string; tipo: Language; alterado_em: string }
export interface CodeFile extends FileSummary { texto: string; revisao: number }
export interface TextCell { id: string; tipo: 'texto'; texto: string }
export interface SqlCell {
  id: string; tipo: 'sql'; titulo: string; sql: string; vista: 'tabela' | 'grafico'
  /** Hides the SQL and leaves only the question and the answer. */
  recolhido: boolean
  grafico?: { x: string; y: string }
  /** What the query counts, in the words of the AI that wrote it. Gone when a person changes the SQL. */
  leitura?: string
}
export type Cell = TextCell | SqlCell
export interface NotebookDraft { titulo: string; descricao: string; pasta: string | null; celulas: Cell[] }
export interface Notebook extends NotebookDraft { id: string; revisao: number; alterado_em: string }
export type ResultColumn = Pick<DataField, 'nome' | 'tipo' | 'formato'>
export interface QueryResult { colunas: ResultColumn[]; linhas: DataValue[][]; /** There were more rows than these. */ cortado: boolean; usa: UsedData[]; /** Oldest reading among its sources. */ atualizado_em?: string; /** One of them stopped answering. */ parada?: boolean; ms?: number }
export interface PythonResult extends QueryResult { /** What the code printed. */ saida: string; /** Why it stopped, with the line. */ erro?: string }
export interface WorkspaceIndex { pastas: Folder[]; notebooks: NotebookSummary[]; arquivos: FileSummary[]; /** The service can run Python. */ python: boolean }

export interface Question {
  pergunta: string
  hoje: string
  linguagem: Language
  /** Queries already in the notebook, for questions like "e só no cartão?". */
  anteriores: { titulo: string; sql: string }[]
  /** The query or file to change, and why it did not run. */
  codigo?: string
  erro?: string
  /** What was already said about this file, for "explique melhor". */
  conversa?: { pedido: string; resposta: string }[]
}
export interface Answer {
  titulo: string; leitura: string
  /** Empty when the data does not exist or the person only asked about the code; `aviso` has the words. */
  codigo: string
  aviso: string; resultado: (QueryResult & Partial<PythonResult>) | null; erro: string | null
}

export type FileFormat = 'csv' | 'xlsx'

export interface WorkspacePort {
  list(): Promise<WorkspaceIndex>
  createFolder(input: { nome: string; pai: string | null }): Promise<{ id: string }>
  updateFolder(id: string, input: { nome: string; descricao: string }): Promise<unknown>
  deleteFolder(id: string): Promise<unknown>
  createNotebook(input: Partial<NotebookDraft> & { titulo: string }): Promise<Notebook>
  openNotebook(id: string): Promise<Notebook>
  /** Fails with the code `conflict` when another window saved first. */
  saveNotebook(id: string, input: NotebookDraft & { revisao: number }): Promise<{ revisao: number; alterado_em: string }>
  deleteNotebook(id: string): Promise<unknown>
  createFile(input: { nome: string; tipo: Language; texto: string; pasta: string | null }): Promise<CodeFile>
  openFile(id: string): Promise<CodeFile>
  /** Changes only what is given. A new text needs the revision and fails with `conflict` like a notebook. */
  saveFile(id: string, input: { texto: string; revisao: number } | { nome: string } | { pasta: string | null }): Promise<{ revisao: number; alterado_em: string }>
  deleteFile(id: string): Promise<unknown>
  runPython(code: string): Promise<PythonResult>
  /** Only reads; one query at a time. */
  query(sql: string): Promise<QueryResult>
  /** Runs the code again and keeps every row in a file that the person chooses. Returns its name, or nothing when they give up. */
  download?(name: string, code: string, language: Language, format: FileFormat): Promise<string | null>
  /** A local model writes the query or the Python and it already runs. Without this nothing offers the AI. */
  ask?(question: Question, model: string): Promise<Answer>
  stopAsking?(): Promise<void>
}

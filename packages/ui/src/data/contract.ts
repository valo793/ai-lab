export type DataValue = string | number | boolean | null
export interface DataSummary { /** The whole address: catalog.schema.table. */ id: string; nome: string; descricao: string }
export interface DataEntry extends DataSummary { tipo: 'conceito' | 'tabela'; /** A choice only the person can make is still open. */ pendente: boolean }
export interface DataSchema { id: string; descricao: string; erro?: string; tabelas: DataEntry[] }
export interface DataCatalog { catalogos: { id: string; esquemas: DataSchema[] }[] }
export interface DataField { nome: string; tipo: string; descricao: string; formato?: 'reais'; exemplo: DataValue }
export interface LineageStep extends DataSummary { tipo: DataEntry['tipo']; /** Null when it could not be counted. */ linhas: number | null }
interface DataContent extends DataSummary {
  linhas: number
  periodo?: { de: string; ate: string }
  campos: DataField[]
  amostra: DataValue[][]
  /** Columns from the origin to who uses it. This item is alone in one of them. */
  linhagem: LineageStep[][]
  notebooks: DataSummary[]
  arquivos: { id: string; nome: string; tipo: 'sql' | 'python' }[]
  /** When the source was last read. Absent when the service has the files itself. */
  atualizado_em?: string
  /** The source stopped answering, so this data is old. */
  parada?: boolean
}
export interface DataDecision {
  pergunta: string; em_uso: string; decidida: boolean
  opcoes: { id: string; nome: string; exemplo: string }[]
}
export interface DataConcept extends DataContent {
  tipo: 'conceito'; sql: string; entra: string[]
  fora: { texto: string; linhas: number }[]
  decisao?: DataDecision
}
export interface DataTable extends DataContent { tipo: 'tabela' }
export type DataItem = DataConcept | DataTable

export interface PipelineStage { id: string; nome: string; descricao: string; tabelas: { id: string; nome: string; linhas: number }[]; /** The files with the code of this stage. */ codigo: string[]; tem_arquivos: boolean }
export interface Pipeline { id: string; nome: string; descricao: string; etapas: PipelineStage[]; /** Absent when the source does not tell its runs. */ execucoes?: { pode_rodar: boolean } }
export interface PipelineRun {
  id: string; inicio: string; fim: string | null; situacao: 'rodando' | 'certo' | 'aviso' | 'falhou'; codigo: number | null
  /** What that exit code means, when the source explains it. */
  motivo: string | null
  /** What the program wrote. */
  registro: { quando: string; texto: string }[]
  /** The files this run touched. */
  novidades: { nome: string; texto: string }[]
}
export interface PipelineRuns { agenda: { ligada: boolean; proxima: string | null }; itens: PipelineRun[] }
interface FileInfo { /** The name the person knows, when the one on the disk is only a code. */ titulo?: string; nome: string; tamanho: number; alterado_em: string }
export interface StageFile extends FileInfo { caminho: string }
export interface StageFiles { /** Where they are, in the machine of the source. */ pasta: string; itens: StageFile[]; cortado: boolean }
export type FileContent = FileInfo & (
  | { grande: true; formato?: undefined }
  | { formato: 'binario' }
  | { formato: 'pdf'; base64: string }
  | { formato: 'csv' | 'parquet'; colunas: { nome: string; tipo: string }[]; linhas: DataValue[][]; cortado: boolean }
  | { formato: 'json' | 'texto'; texto: string; cortado: boolean })

export interface DataPort {
  catalog(): Promise<DataCatalog>
  item(id: string): Promise<DataItem>
  pipelines(): Promise<Pipeline[]>
  /** From the newest to the oldest. */
  runs(source: string): Promise<PipelineRuns>
  start(source: string): Promise<unknown>
  code(source: string, stage: string): Promise<{ nome: string; texto: string }[]>
  files(source: string, stage: string): Promise<StageFiles>
  file(source: string, stage: string, path: string): Promise<FileContent>
  /** Returns the concept as it reads after the choice. */
  decide(id: string, option: string): Promise<DataItem>
}

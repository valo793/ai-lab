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

export interface DataPort {
  catalog(): Promise<DataCatalog>
  item(id: string): Promise<DataItem>
  /** Returns the concept as it reads after the choice. */
  decide(id: string, option: string): Promise<DataItem>
}

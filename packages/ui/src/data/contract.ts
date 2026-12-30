export type DataValue = string | number | boolean | null
export interface DataSummary { id: string; nome: string; descricao: string }
export interface DataLayer { id: string; nome: string; descricao: string; erro?: string; tabelas: DataSummary[] }
export interface DataCatalog {
  conceitos: (DataSummary & { /** A choice only the person can make is still open. */ pendente: boolean })[]
  fontes: { id: string; nome: string; camadas: DataLayer[]; /** Last time a copied source was checked. Absent when the service reads the source itself. */ atualizado_em?: string }[]
}
export interface DataField { nome: string; tipo: string; descricao: string; formato?: 'reais'; exemplo: DataValue }
interface DataContent extends DataSummary {
  linhas: number
  periodo?: { de: string; ate: string }
  campos: DataField[]
  amostra: DataValue[][]
  /** Notebooks that read from it. */
  notebooks?: DataSummary[]
}
export interface DataDecision {
  pergunta: string; em_uso: string; decidida: boolean
  opcoes: { id: string; nome: string; exemplo: string }[]
}
export interface DataConcept extends DataContent {
  tipo: 'conceito'; sql: string; entra: string[]
  fora: { texto: string; linhas: number }[]
  origem: (DataSummary & { onde: string })[]
  decisao?: DataDecision
}
export interface DataTable extends DataContent { tipo: 'tabela'; onde: string; usado_em: DataSummary[] }
export type DataItem = DataConcept | DataTable

export interface DataPort {
  catalog(): Promise<DataCatalog>
  item(id: string): Promise<DataItem>
  /** Returns the concept as it reads after the choice. */
  decide(id: string, option: string): Promise<DataItem>
}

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

/** The pipelines the person builds. They only write in the `lab` catalog. */
export type Layer = 'bronze' | 'silver' | 'gold'
export interface LabStep { id: string; /** The workspace file with its code. */ arquivo: string; nome: string; tipo: 'sql' | 'python'; esquema: Layer; tabela: string }
export interface LabRunStep {
  passo: string; nome: string; tabela: string; situacao: 'esperando' | 'rodando' | 'certo' | 'falhou' | 'pulado'
  inicio: string | null; fim: string | null; linhas: number | null; erro: string | null; saida: string | null
}
export interface LabRun { id: string; inicio: string; fim: string | null; situacao: 'rodando' | 'certo' | 'falhou'; origem: 'pedido' | 'horario'; passos: LabRunStep[] }
export interface LabSchedule { /** HH:MM, every day. */ hora: string; fuso: string }
export interface LabPipeline {
  id: string; nome: string; /** Where its new files go. */ pasta: string | null; horario: LabSchedule | null; passos: LabStep[]
  revisao: number; alterado_em: string; rodando: boolean; proxima: string | null; ultima: LabRun | null
}
export type LabStepDraft = Pick<LabStep, 'arquivo' | 'esquema' | 'tabela'> & { id?: string }
export interface LabPort {
  list(): Promise<LabPipeline[]>
  create(nome: string): Promise<LabPipeline>
  /** Changes only what is given. Fails with the code `conflict` when another window saved first. */
  save(id: string, input: { revisao: number; nome?: string; horario?: LabSchedule | null; passos?: LabStepDraft[] }): Promise<LabPipeline>
  /** Its tables go too; the files stay. */
  remove(id: string): Promise<unknown>
  run(id: string): Promise<{ id: string }>
  /** From the newest to the oldest. */
  runs(id: string): Promise<LabRun[]>
}

/** What the tables mean: concepts taken from them, and how one leads to another. They read as `ontologia.<ontology>.<concept>`. */
export type FilterOperator = 'igual' | 'diferente' | 'maior' | 'menor' | 'contem' | 'vazio' | 'preenchido'
export interface ConceptField { /** The column in the base. It also identifies the field. */ coluna: string; /** The column in the concept. */ nome: string; descricao: string }
export interface ConceptFilter { coluna: string; operador: FilterOperator; /** Empty when the operator needs none. */ valor: string }
export interface ConceptLink { id: string; nome: string; /** The field, by its column in the base, that holds the key of the target. */ coluna: string; /** Another concept of the same ontology. */ alvo: string }
export interface ConceptDraft {
  /** The last part of the address. It never changes, so queries keep working after a new name. */
  id: string; nome: string; descricao: string
  /** The address of the table or concept it comes from. */
  base: string
  /** The field that identifies each row, by its column in the base. */
  chave: string | null
  campos: ConceptField[]; filtros: ConceptFilter[]; ligacoes: ConceptLink[]
  /** Where it is on the map. */
  x: number; y: number
}
export interface Concept extends Omit<ConceptDraft, 'ligacoes'> {
  endereco: string
  /** Why it cannot be read now. */
  erro: string | null
  linhas: number | null
  /** Rows whose key is empty or belongs to another row too. */
  repetidas: number | null
  /** `preenchidas` rows have the field, and `encontradas` of them find their target. */
  ligacoes: (ConceptLink & { preenchidas: number | null; encontradas: number | null })[]
}
export interface Ontology { id: string; nome: string; descricao: string; revisao: number; alterado_em: string; conceitos: Concept[] }
export interface OntologyPort {
  list(): Promise<Ontology[]>
  create(nome: string): Promise<Ontology>
  /** Changes only what is given. Fails with the code `conflict` when another window saved first. */
  save(id: string, input: { revisao: number; nome?: string; descricao?: string; conceitos?: ConceptDraft[] }): Promise<Ontology>
  remove(id: string): Promise<unknown>
}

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
  lab: LabPort
  ontologies: OntologyPort
}

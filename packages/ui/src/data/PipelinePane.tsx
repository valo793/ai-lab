import { useEffect, useMemo } from 'react'
import { Notice } from '../controls'
import { Icon } from '../conversation'
import { SchemaIcon } from './CatalogTree'
import type { FileContent, StageFile } from './contract'
import { Address } from './DataPane'
import { count, readAt, size } from './format'
import { Rows } from './Rows'
import type { PipelinesState } from './usePipelines'

function Pdf({ base64, name }: { base64: string; name: string }) {
  const address = useMemo(() => URL.createObjectURL(new Blob([Uint8Array.from(atob(base64), letter => letter.charCodeAt(0))], { type: 'application/pdf' })), [base64])
  useEffect(() => () => URL.revokeObjectURL(address), [address])
  return <iframe className="pipe-pdf" title={name} src={address} />
}

function Content({ file, name }: { file: FileContent; name: string }) {
  if (!file.formato) return <p className="muted">Este arquivo é grande demais para abrir aqui.</p>
  if (file.formato === 'binario') return <p className="muted">Este tipo de arquivo não abre aqui.</p>
  if (file.formato === 'pdf') return <Pdf base64={file.base64} name={name} />
  if ('linhas' in file) return <>{file.linhas.length ? <Rows fields={file.colunas} rows={file.linhas} /> : <p className="muted">O arquivo não tem linhas.</p>}
    {file.cortado && <p className="data-note">Mostrando as primeiras {file.linhas.length} linhas.</p>}</>
  return <><pre className="data-sql pipe-text" tabIndex={0}>{file.texto}</pre>
    {file.cortado && <p className="data-note">O arquivo continua. Aqui aparece só o começo.</p>}</>
}

const known = ({ titulo, nome }: Pick<StageFile, 'titulo' | 'nome'>) => titulo ?? nome

export function PipelinePane({ state, onTable }: { state: PipelinesState; onTable: (id: string) => void }) {
  const { pipelines, pipeline, stage, files, opened, failure } = state
  const nothing = pipelines && !pipeline
  return <section className="data-pane" aria-label="Pipeline" aria-busy={!failure && !nothing && !(opened ? opened.content : files)}>
    <div className="data-column" key={opened ? opened.file.caminho : pipeline?.id}>
      {opened && stage ? <>
        <button type="button" className="button-quiet pipe-back" onClick={state.close}><Icon name="chevron" />{stage.nome}</button>
        <div className="data-title"><h1>{known(opened.file)}</h1></div>
        <Address id={opened.file.caminho} label="Copiar caminho" />
        <p className="muted pipe-facts">{size(opened.file.tamanho)} · {readAt(opened.file.alterado_em)}</p>
      </> : pipeline && <>
        <div className="data-title"><h1>{pipeline.nome}</h1></div>
        {pipeline.descricao && <p className="data-lead">{pipeline.descricao}</p>}
        <div className="flow-scroll"><ol className="flow pipe-flow" aria-label="Etapas">{pipeline.etapas.map(({ id, nome, descricao }) => <li key={id}>
          <button type="button" aria-current={id === stage?.id ? 'true' : undefined} onClick={() => state.go(pipeline.id, id)}>
            <strong className="flow-schema"><SchemaIcon id={id} />{nome}</strong><small>{descricao}</small></button></li>)}</ol></div>
      </>}
      {failure && <div className="data-failure"><Notice>{failure}</Notice><button type="button" className="button-outline" onClick={state.retry}>Tentar de novo</button></div>}
      {nothing && <div className="data-empty"><h1>Nenhuma pipeline ainda</h1><p className="data-lead">Quando uma fonte tiver etapas, elas aparecem aqui.</p></div>}
      {!failure && !nothing && !(opened ? opened.content : files) && <p className="muted data-loading" role="status">Abrindo…</p>}
      {opened?.content && <Content file={opened.content} name={known(opened.file)} />}
      {!opened && stage && files && <>
        <section className="pipe-files" aria-labelledby="pipe-files"><h2 id="pipe-files">Arquivos</h2>
          <Address id={files.pasta} label="Copiar pasta" />
          {files.itens.length ? <ul className="data-links">{files.itens.map(file => <li key={file.caminho}><button type="button" title={file.caminho} onClick={() => state.open(file)}>
            <Icon name="file" /><span>{known(file)}</span><small>{size(file.tamanho)}</small><small>{readAt(file.alterado_em)}</small></button></li>)}</ul>
            : <p className="muted">Nenhum arquivo nesta etapa.</p>}
          {files.cortado && <p className="data-note">Mostrando os {files.itens.length} arquivos mais novos.</p>}</section>
        {stage.tabelas.length > 0 && <section className="data-used"><h2>Tabelas desta etapa</h2><ul className="data-links">{stage.tabelas.map(({ id, linhas }) => <li key={id}><button type="button" onClick={() => onTable(id)}>
          <Icon name="table" /><span>{id}</span><small>{count(linhas, 'linha', 'linhas')}</small></button></li>)}</ul></section>}
      </>}
    </div>
  </section>
}

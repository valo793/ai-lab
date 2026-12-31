import { useEffect, useMemo, useState } from 'react'
import { Notice } from '../controls'
import { Icon } from '../conversation'
import { Code } from '../workspace/CodeEditor'
import type { DataPort, FileContent, PipelineStage, StageFile } from './contract'
import { Address, Tabs } from './DataPane'
import { count, readAt, size } from './format'
import { Rows } from './Rows'
import { useAnswer } from './usePipelines'

const Waiting = ({ failure, retry }: { failure: string; retry: () => void }) => failure
  ? <div className="data-failure"><Notice>{failure}</Notice><button type="button" className="button-outline" onClick={retry}>Tentar de novo</button></div>
  : <p className="muted data-loading" role="status">Abrindo…</p>

type Place = { port: DataPort; source: string; stage: PipelineStage }

function StageCode({ port, source, stage }: Place) {
  const { data, ...answer } = useAnswer(() => port.code(source, stage.id), 'Não foi possível ler o código.', { of: port, as: `codigo ${source} ${stage.id}` })
  const [at, setAt] = useState(0)
  if (!data) return <Waiting {...answer} />
  const file = data[at]
  return <>
    {data.length > 1 && <div className="ws-switch pipe-switch" role="group" aria-label="Arquivos de código">{data.map(({ nome }, index) =>
      <button type="button" key={nome} aria-pressed={index === at} title={nome} onClick={() => setAt(index)}>{nome.split('/').at(-1)}</button>)}</div>}
    <pre className="data-sql pipe-code" tabIndex={0} aria-label={file.nome}>{/\.(py|sql)$/.test(file.nome) ? <Code code={file.texto} language={file.nome.endsWith('.py') ? 'python' : 'sql'} /> : file.texto}</pre>
  </>
}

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

const known = ({ titulo, nome }: StageFile) => titulo ?? nome

function OpenFile({ port, source, stage, file, onClose }: Place & { file: StageFile; onClose: () => void }) {
  const { data, ...answer } = useAnswer(() => port.file(source, stage.id, file.caminho), 'Não foi possível abrir este arquivo.')
  return <>
    <button type="button" className="button-quiet pipe-back" onClick={onClose}><Icon name="chevron" />Arquivos</button>
    <h2>{known(file)}</h2>
    <Address id={file.caminho} label="Copiar caminho" />
    {data ? <Content file={data} name={known(file)} /> : <Waiting {...answer} />}
  </>
}

function StageFiles(place: Place) {
  const { port, source, stage } = place
  const { data, ...answer } = useAnswer(() => port.files(source, stage.id), 'Não foi possível ver os arquivos desta etapa.', { of: port, as: `arquivos ${source} ${stage.id}` })
  const [opened, setOpened] = useState<StageFile>()
  if (opened) return <OpenFile {...place} file={opened} onClose={() => setOpened(undefined)} />
  if (!data) return <Waiting {...answer} />
  return <>
    <Address id={data.pasta} label="Copiar pasta" />
    {data.itens.length ? <ul className="data-links pipe-files">{data.itens.map(file => <li key={file.caminho}><button type="button" title={file.caminho} onClick={() => setOpened(file)}>
      <Icon name="file" /><span>{known(file)}</span><small>{size(file.tamanho)}</small><small>{readAt(file.alterado_em)}</small></button></li>)}</ul>
      : <p className="muted">Nenhum arquivo nesta etapa.</p>}
    {data.cortado && <p className="data-note">Mostrando os {data.itens.length} arquivos mais novos.</p>}
  </>
}

/** What a stage of the automation is made of. */
export function StagePane({ onTable, ...place }: Place & { onTable: (id: string) => void }) {
  const { stage } = place
  const tabs = [
    ...stage.codigo.length ? [{ name: 'Código', content: <StageCode {...place} /> }] : [],
    ...stage.tabelas.length ? [{ name: 'Tabelas', content: <ul className="data-links">{stage.tabelas.map(({ id, linhas }) => <li key={id}><button type="button" onClick={() => onTable(id)}>
      <Icon name="table" /><span>{id}</span><small>{count(linhas, 'linha', 'linhas')}</small></button></li>)}</ul> }] : [],
    ...stage.tem_arquivos ? [{ name: 'Arquivos', content: <StageFiles {...place} /> }] : [],
  ]
  return tabs.length ? <Tabs tabs={tabs} /> : <p className="muted">Esta etapa não tem mais nada para mostrar.</p>
}

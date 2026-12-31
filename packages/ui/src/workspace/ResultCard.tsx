import { useState } from 'react'
import { count } from '../data/format'
import { drawn, model } from './chartModel'
import type { Language, QueryResult } from './contract'
import { Download } from './Download'
import type { Look } from './useFiles'
import type { WorkspaceState } from './useWorkspace'
import { View, ViewTools } from './Views'

/** A chart or table inside a conversation. */
export function ResultCard({ title, data, view, reading, code, language = 'sql', download }: {
  title: string; data: QueryResult; view?: 'chart' | 'table'; reading?: string; code?: string; language?: Language; download?: WorkspaceState['download']
}) {
  const [look, setLook] = useState<Look>({})
  const vista = look.vista ?? ((view === 'chart' ? model(data) : !view && drawn(data)) ? 'grafico' : 'tabela')
  const rows = data.linhas.length
  return <figure className="result-card" aria-label={title}>
    <figcaption><strong>{title}</strong>{rows > 0 && <ViewTools data={data} look={{ ...look, vista }} onChange={change => setLook(old => ({ ...old, ...change }))} />}</figcaption>
    <View data={data} look={{ ...look, vista }} title={title} />
    {reading && <p className="result-reading">{reading}</p>}
    <footer>{rows > 0 && <span>{data.cortado ? `Só as primeiras ${count(rows, 'linha', 'linhas')}` : count(rows, 'linha', 'linhas')}</span>}
      {code && rows > 0 && download && <Download download={download} name={title} code={code} language={language} />}
      {code && <details><summary>{language === 'sql' ? 'Ver o SQL' : 'Ver o Python'}</summary><pre>{code}</pre></details>}</footer>
  </figure>
}

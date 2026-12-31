import { memo, useState, type ComponentPropsWithoutRef } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

function CodeBlock({ children, node, ...props }: ComponentPropsWithoutRef<'pre'> & {
  node?: { children: unknown[] }
}) {
  const [status, setStatus] = useState('')
  const code = node?.children[0] as { children?: { value?: string }[] } | undefined
  const text = code?.children?.map(child => child.value ?? '').join('') ?? ''
  return <div className="code-block">
    <div className="code-tools">
      <span role="status">{status}</span>
      <button type="button" onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setStatus('Código copiado')
        } catch {
          setStatus('Não foi possível copiar')
        }
      }}>Copiar código</button>
    </div>
    <pre {...props}>{children}</pre>
  </div>
}

export const Markdown = memo(function Markdown({ children, preview = false }: { children: string; preview?: boolean }) {
  return <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} components={{
    pre: CodeBlock,
    ...(preview && { a: ({ children }) => <span>{children}</span> }),
    img: ({ alt }) => alt ? <span>{alt}</span> : null,
  }}>{children}</ReactMarkdown>
})

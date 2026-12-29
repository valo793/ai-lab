import { Icon } from '../conversation'
import type { AttachmentMetadata } from './contract'

export type DraftAttachment = AttachmentMetadata & { id: string; data?: string; error?: string }

const textTypes = /^(txt|md|markdown|json|jsonl|csv|tsv|html|htm|css|svg|js|jsx|mjs|cjs|ts|tsx|py|rs|toml|yaml|yml|xml|sql|sh|ps1|log|ini)$/i
const acceptedTypes = 'Tipos aceitos: texto UTF-8, PNG, JPG e WebP.'
const blocked = /^(?:\.env|id_)|(?:\.pem|\.key|\.pfx|\.p12|\.kdbx)$|^(?:\.ssh|\.aws|\.npmrc|\.netrc|\.git|\.gnupg|\.docker|\.git-credentials|credentials|credentials\.json|secrets\.json|appsettings\.secrets\.json)$/i
const png = [137, 80, 78, 71, 13, 10, 26, 10]
const jpg = [255, 216, 255]
const starts = (bytes: Uint8Array, prefix: number[]) => prefix.every((byte, index) => bytes[index] === byte)
export const isImage = (file: AttachmentMetadata) => file.mime.startsWith('image/')

export async function loadAttachment(file: File): Promise<DraftAttachment> {
  const ext = file.name.includes('.') ? file.name.split('.').at(-1)?.toLowerCase() : undefined
  const mime = ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'text/plain'
  const item = { id: crypto.randomUUID(), name: file.name, size: file.size, mime }
  const reject = (error: string) => ({ ...item, error })
  if (blocked.test(file.name)) return reject('Arquivo protegido pela política de segredos.')
  if (/[\\/]/.test(file.name)) return reject('Use apenas o nome do arquivo.')
  if (mime === 'text/plain' && ext !== undefined && !textTypes.test(ext)) return reject(ext.toUpperCase() + ' ainda não é aceito')
  if (file.size > (isImage(item) ? 5 * 1024 * 1024 : 256 * 1024)) return reject(isImage(item) ? 'Imagem acima de 5 MB.' : 'Texto acima de 256 KB.')

  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (isImage(item)) {
      const valid = mime === 'image/png' ? starts(bytes, png) : mime === 'image/jpeg' ? starts(bytes, jpg) :
        starts(bytes, [82, 73, 70, 70]) && starts(bytes.subarray(8), [87, 69, 66, 80])
      if (!valid) return reject('Assinatura de imagem inválida.')
    } else {
      if (starts(bytes, [37, 80, 68, 70, 45])) return reject('PDF ainda não é aceito')
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      if (Array.from(text).some(char => /\p{Cc}/u.test(char) && !'\t\r\n'.includes(char))) return reject('Use um arquivo de texto UTF-8.')
    }
    let binary = ''
    for (let index = 0; index < bytes.length; index += 8192) binary += String.fromCharCode(...bytes.subarray(index, index + 8192))
    return { ...item, data: btoa(binary) }
  } catch {
    return reject('Não foi possível ler o arquivo como texto UTF-8 ou imagem.')
  }
}

const sizeLabel = (size: number) => size < 1024 ? size + ' B' :
  new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(size >= 1024 ** 2 ? size / 1024 ** 2 : size / 1024)
    + (size >= 1024 ** 2 ? ' MB' : ' KB')

export function AttachmentList({ files, onRemove }: { files: (AttachmentMetadata | DraftAttachment)[]; onRemove?: (id: string) => void }) {
  if (!files.length) return null
  return <ul className="attachment-list" aria-label="Anexos">{files.map((file, index) => {
    const draft = 'id' in file ? file : undefined
    return <li key={draft?.id ?? index} data-rejected={draft?.error ? true : undefined} title={draft?.error ? acceptedTypes : undefined}>
      {!draft?.error && draft?.data && isImage(file) ? <img className="attachment-thumbnail" src={`data:${file.mime};base64,${draft.data}`} alt="" width={36} height={36} /> : <Icon name={draft?.error ? 'alert' : 'file'} />}
      <span><strong title={draft?.error ? file.name + ' · ' + acceptedTypes : file.name}>{file.name}</strong>
        <small>{sizeLabel(file.size)}{draft?.error && <> · {draft.error} · Não será enviado</>}</small></span>
      {draft && onRemove && <button type="button" className="icon-button" onClick={() => onRemove(draft.id)} aria-label={'Remover ' + file.name}><Icon name="close" /></button>}
    </li>
  })}</ul>
}

import type { Option } from '../controls'

/** `org/repo/Muse-Glimmer-1.5-30B-IQ2_XXS.gguf` reads as `Muse Glimmer 1.5 30B`, with the quantization as a detail. */
export function modelOption(id: string): Option {
  const file = (id.split('/').at(-1) ?? id).replace(/\.gguf$/i, '')
  const [, name, detail] = /^(.+?)[-_.]((?:qat[-_])?(?:UD[-_])?I?Q\d\w*)$/i.exec(file) ?? [, file, '']
  return { value: id, label: name.replace(/(?<=\w)-(?=\w)/g, ' '), hint: detail ? `Compactação ${detail}` : undefined, icon: 'model' }
}

import type { Option } from '../controls'
import type { DataPolicy } from './contract'

/** Reads `org/repo/Muse-Glimmer-1.5-30B-IQ2_XXS.gguf` as `Muse Glimmer 1.5 30B` and `externo:nvidia/nemotron-3-ultra-550b-a55b:free` as `Nemotron 3 Ultra`. */
export function modelOption(id: string, policy?: DataPolicy | null, displayName?: string | null): Option {
  const file = (id.split('/').at(-1) ?? id).replace(/\.gguf$/i, '')
  if (policy || file.endsWith(':free')) return {
    value: id, icon: 'alert', warn: true, hint: policy?.trains_on_data === false ? 'Sai da sua rede' : 'Sai da sua rede e treina com seus dados',
    label: displayName ?? file.replace(/:free$/, '').replace(/-\d+b-a\d+b$/, '').split('-').map(word => word === 'vl' ? 'VL' : word.charAt(0).toUpperCase() + word.slice(1)).join(' '),
  }
  const [, name, detail] = /^(.+?)[-_.]((?:qat[-_])?(?:UD[-_])?I?Q\d\w*)$/i.exec(file) ?? [, file, '']
  return { value: id, label: name.replace(/(?<=\w)-(?=\w)/g, ' '), hint: detail ? `Compactação ${detail}` : undefined, icon: 'model' }
}

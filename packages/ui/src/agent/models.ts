import type { Option } from '../controls'
import type { DataPolicy, ModelInfo } from './contract'

/** Reads `nemotron-3-ultra-550b-a55b:free` as `Nemotron 3 Ultra`. */
function words(file: string) {
  return file.replace(/:free$/, '').replace(/-\d+b-a\d+b$/, '').split('-').map(word => word === 'vl' ? 'VL' : word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

/** Some providers send the id as the name. Keeps real names and reads `org/model` ids. */
export function readableName(name: string) {
  return /^\S+\/[^\s/]+$/.test(name) ? words(name.slice(name.lastIndexOf('/') + 1)) : name
}

/** Reads `org/repo/Muse-Glimmer-1.5-30B-IQ2_XXS.gguf` as `Muse Glimmer 1.5 30B` and `externo:nvidia/nemotron-3-ultra-550b-a55b:free` as `Nemotron 3 Ultra`. */
export function modelOption(id: string, policy?: DataPolicy | null, displayName?: string | null): Option {
  const file = (id.split('/').at(-1) ?? id).replace(/\.gguf$/i, '')
  if (policy || file.endsWith(':free')) return {
    value: id, icon: 'alert', warn: true, hint: policy?.trains_on_data === false ? 'Sai da sua rede' : 'Sai da sua rede e treina com seus dados',
    label: displayName ? readableName(displayName) : words(file),
  }
  const [, name, detail] = /^(.+?)[-_.]((?:qat[-_])?(?:UD[-_])?I?Q\d\w*)$/i.exec(file) ?? [, file, '']
  return { value: id, label: name.replace(/(?<=\w)-(?=\w)/g, ' '), hint: detail ? `Compactação ${detail}` : undefined, icon: 'model' }
}

/** Names a model of a conversation. A registered model has a random id, so its name comes from the list. */
export function modelName(id: string, models: ModelInfo[]) {
  const known = models.find(item => item.id === id || item.id === `externo:${id}`)
  if (known) return modelOption(known.id, known.data_policy, known.name).label
  return /^(externo:)?custom\//.test(id) ? 'modelo apagado' : modelOption(id).label
}

import type { Option } from '../controls'
import type { IconName } from '../conversation'
import type { Access } from './contract'

export const accessLevels: (Option & { value: Access; hint: string; icon: IconName })[] = [
  { value: 'read_only', label: 'Só leitura', hint: 'Lê e explica. Não muda nada nem pede para mudar.', icon: 'eye' },
  { value: 'ask', label: 'Perguntar antes', hint: 'Pede sua permissão para mudar arquivos ou rodar comandos.', icon: 'shieldQuestion' },
  { value: 'edit', label: 'Editar direto', hint: 'Muda arquivos sem perguntar. Excluir e rodar comandos ainda pedem permissão.', icon: 'edit' },
]
export const accessLevel = (access: Access) => accessLevels.find(item => item.value === access) ?? accessLevels[1]

const key = 'ai-lab.acesso-padrao'

/** What new conversations start with, on this computer. */
export function defaultAccess(): Access {
  try {
    return accessLevel(localStorage.getItem(key) as Access).value
  } catch { return 'ask' }
}

/** Tells whether the choice will still be here the next time the app opens. */
export function saveDefaultAccess(access: Access) {
  try {
    localStorage.setItem(key, access)
    return true
  } catch { return false }
}

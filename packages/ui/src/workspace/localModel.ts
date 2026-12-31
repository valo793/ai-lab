import { useState } from 'react'

const key = 'ai-lab.modelo-do-notebook'
const saved = () => { try { return localStorage.getItem(key) ?? '' } catch { return '' } }

/** The date where the person is, not in UTC. */
export const today = () => new Date().toLocaleDateString('sv-SE')

/** The model that writes queries and Python, the same in every screen. */
export function useLocalModel(models: string[]) {
  const [chosen, setChosen] = useState(saved)
  return {
    model: models.includes(chosen) ? chosen : models[0] ?? '',
    choose: (id: string) => { setChosen(id); try { localStorage.setItem(key, id) } catch { /* the choice still holds until the app closes */ } },
  }
}

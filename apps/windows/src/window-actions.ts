/** Waits for the conversations being saved, but never more than three seconds. */
export function afterSaving(waitForSaves: () => Promise<void> | undefined) {
  const pending = waitForSaves()
  if (!pending) return
  let timer: ReturnType<typeof setTimeout>
  const deadline = new Promise<void>(resolve => { timer = setTimeout(resolve, 3000) })
  return Promise.race([pending.catch(() => {}), deadline]).finally(() => clearTimeout(timer))
}

export function closeAfterSaving(waitForSaves: () => Promise<void> | undefined) {
  let closing = false
  return (event: { preventDefault(): void }) => {
    if (closing) {
      event.preventDefault()
      return
    }
    closing = true
    return afterSaving(waitForSaves)
  }
}

export function fullscreenToggle(window: {
  isFullscreen(): Promise<boolean>
  setFullscreen(on: boolean): Promise<void>
}, changed: (on: boolean) => void) {
  let tail = Promise.resolve()
  return () => {
    tail = tail.then(async () => {
      const next = !await window.isFullscreen()
      await window.setFullscreen(next)
      changed(next)
    }).catch(error => console.error('Não foi possível alternar a tela cheia.', error))
    return tail
  }
}

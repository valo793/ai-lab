import { expect, it } from 'vitest'
import { build } from 'vite'
import { rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { checkBundle } from '../scripts/check-bundle.mjs'

it('gera somente o chat no bundle de produção', async () => {
  const outDir = fileURLToPath(new URL('../.cache/bundle-test/', import.meta.url))
  try {
    await build({ configLoader: 'native', logLevel: 'error', build: { outDir } })
    await expect(checkBundle(outDir)).resolves.toBeUndefined()
  } finally {
    await rm(outDir, { recursive: true, force: true })
  }
}, 30000)

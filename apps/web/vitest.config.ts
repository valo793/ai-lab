import { defineConfig } from 'vitest/config'

export default defineConfig({ cacheDir: '.cache/vitest', test: { fsModuleCachePath: '.cache/vitest-modules', pool: 'threads', environment: 'node', setupFiles: ['../../packages/ui/vitest.setup.ts'] } })

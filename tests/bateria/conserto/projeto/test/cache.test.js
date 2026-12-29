import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Cache } from '../src/cache.js'

test('guarda e lê', () => {
  const cache = new Cache({ maximo: 2, validade: 100, agora: () => 0 })
  cache.guardar('a', 1)
  assert.equal(cache.ler('a'), 1)
})

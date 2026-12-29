import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Cache } from '../src/cache.js'
let hora = 0
const novo = maximo => { hora = 0; return new Cache({ maximo, validade: 100, agora: () => hora }) }
test('ler conta como uso', () => { const c = novo(2); c.guardar('a', 1); c.guardar('b', 2); c.ler('a'); c.guardar('c', 3); assert.deepEqual([c.ler('a'), c.ler('b'), c.ler('c')], [1, undefined, 3]) })
test('regravar não derruba outra', () => { const c = novo(2); c.guardar('a', 1); c.guardar('b', 2); c.guardar('b', 3); assert.deepEqual([c.ler('a'), c.ler('b'), c.tamanho], [1, 3, 2]) })
test('regravar conta como uso', () => { const c = novo(2); c.guardar('a', 1); c.guardar('b', 2); c.guardar('a', 3); c.guardar('c', 4); assert.deepEqual([c.ler('a'), c.ler('b')], [3, undefined]) })
test('vence no instante exato', () => { const c = novo(2); c.guardar('a', 1); hora = 99; assert.equal(c.ler('a'), 1); hora = 100; assert.equal(c.ler('a'), undefined) })
test('ler não renova', () => { const c = novo(2); c.guardar('a', 1); hora = 60; c.ler('a'); hora = 120; assert.equal(c.ler('a'), undefined) })

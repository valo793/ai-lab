import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parcelar } from '../src/parcelas.js'
test('sobra', () => assert.deepEqual(parcelar(1001, 3), [334, 334, 333]))
test('limites', () => { assert.deepEqual(parcelar(5, 1), [5]); assert.equal(parcelar(100, 24).length, 24) })
test('inválidos', () => { for (const [c, v] of [[0, 1], [-1, 1], [1.5, 1], [10, 0], [10, 25], [10, 1.5]]) assert.throws(() => parcelar(c, v), RangeError) })

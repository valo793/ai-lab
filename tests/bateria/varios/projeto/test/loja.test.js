import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gerar } from '../src/index.js'

test('recibo simples', () => assert.equal(gerar('Café;2;4.50'), '2x Café: R$ 9.00\nTotal: R$ 9.00'))

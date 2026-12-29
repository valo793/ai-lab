import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sobrepoe } from '../src/agenda.js'

test('encostar não é sobrepor', () => {
  assert.equal(sobrepoe({ inicio: '09:00', fim: '10:00' }, { inicio: '10:00', fim: '11:00' }), false)
})

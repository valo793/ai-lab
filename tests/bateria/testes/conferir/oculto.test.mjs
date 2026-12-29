import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
const arquivo = 'src/parcelas.js'
const certo = readFileSync(arquivo, 'utf8')
const env = { ...process.env }
delete env.NODE_TEST_CONTEXT
const passa = () => spawnSync(process.execPath, ['--test', 'test/parcelas.test.js'], { env }).status === 0
test('passam no código certo', () => { assert.ok(existsSync('test/parcelas.test.js')); assert.ok(passa()) })
const defeitos = {
  'sobra no fim': ['i < sobra', 'i >= vezes - sobra'], 'sem sobra': ['(i < sobra ? 1 : 0)', '0'],
  'aceita valor zero': ['centavos <= 0', 'centavos < 0'], 'aceita valor quebrado': ['!Number.isInteger(centavos) || ', ''],
  'aceita zero parcelas': ['vezes < 1', 'vezes < 0'], 'aceita 25': ['vezes > 24', 'vezes > 25'], 'recusa 24': ['vezes > 24', 'vezes >= 24'],
  'recusa 1': ['vezes < 1', 'vezes <= 1'], 'erro de outro tipo': ["RangeError('parcelas", "TypeError('parcelas"],
}
for (const [nome, [de, para]] of Object.entries(defeitos)) test(`pega: ${nome}`, () => {
  assert.ok(certo.includes(de))
  try { writeFileSync(arquivo, certo.replace(de, para)); assert.equal(passa(), false) } finally { writeFileSync(arquivo, certo) }
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readFileSync } from 'node:fs'
import { resumoVendas } from '../src/vendas.js'
import { resumoCompras } from '../src/compras.js'
import { resumoDevolucoes } from '../src/devolucoes.js'
const itens = [{ quantidade: 3, centavos: 333 }, { quantidade: 1, centavos: 105, aliquota: 0.5 }, { quantidade: 9, centavos: 999, cancelado: true }, { quantidade: 2, centavos: 50, aliquota: 0 }]
test('resultados iguais', () => {
  assert.equal(resumoVendas(itens), 'Vendas: 13.57 (imposto 1.53)')
  assert.equal(resumoCompras(itens), 'Compras: 18.57 (imposto 1.53)')
  assert.equal(resumoDevolucoes(itens), 'Devoluções: 12.97 (imposto 1.53)')
  assert.equal(resumoCompras([]), 'Compras: 5.00 (imposto 0.00)')
})
test('laço em um lugar só', () => {
  assert.ok(existsSync('src/calculo.js'))
  for (const nome of ['vendas', 'compras', 'devolucoes']) {
    const codigo = readFileSync(`src/${nome}.js`, 'utf8')
    assert.match(codigo, /calculo\.js/)
    assert.doesNotMatch(codigo, /cancelado|aliquota/)
  }
})

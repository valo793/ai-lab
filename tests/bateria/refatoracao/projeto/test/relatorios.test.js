import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resumoVendas } from '../src/vendas.js'

test('vendas', () => assert.equal(resumoVendas([{ quantidade: 2, centavos: 1000 }]), 'Vendas: 22.00 (imposto 2.00)'))

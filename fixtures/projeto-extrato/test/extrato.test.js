import test from 'node:test'
import assert from 'node:assert/strict'
import { lerCsv } from '../src/csv.js'
import { paraCentavos } from '../src/valor.js'
import { resumoMensal } from '../src/resumo.js'

test('lê campo entre aspas com ponto e vírgula', () => {
  assert.deepEqual(lerCsv('a;b\n1;"x;y"\n'), [{ a: '1', b: 'x;y' }])
})
test('converte valores brasileiros', () => {
  assert.equal(paraCentavos('1.234,56'), 123456)
  assert.equal(paraCentavos('R$ 5,90'), 590)
})
test('resume por mês em ordem', () => {
  assert.deepEqual(resumoMensal('data;valor\n05/01/2027;10,00\n03/12/2026;-4,50\n04/12/2026;20,00\n'), [
    { mes: '2026-12', entradas: 2000, saidas: 450, saldo: 1550 },
    { mes: '2027-01', entradas: 1000, saidas: 0, saldo: 1000 },
  ])
})

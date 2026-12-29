// Copiado para o projeto só depois que o agente termina. O modelo nunca o vê.
import test from 'node:test'
import assert from 'node:assert/strict'
import { lerCsv } from '../src/csv.js'
import { paraCentavos } from '../src/valor.js'
import { resumoMensal } from '../src/resumo.js'

test('aspas dentro do campo', () => assert.deepEqual(lerCsv('a;b\n"diz ""oi""; tchau";2'), [{ a: 'diz "oi"; tchau', b: '2' }]))
test('quebra de linha do Windows', () => assert.deepEqual(lerCsv('a;b\r\n1;2\r\n'), [{ a: '1', b: '2' }]))
test('campo vazio', () => assert.deepEqual(lerCsv('a;b;c\n1;;""\n'), [{ a: '1', b: '', c: '' }]))
test('milhões', () => assert.equal(paraCentavos('1.234.567,89'), 123456789))
test('negativo com R$', () => assert.equal(paraCentavos('-R$ 1.010,01'), -101001))
test('centavos inteiros', () => { for (const [t, v] of [['0,29', 29], ['1,15', 115], ['8,41', 841], ['-10,00', -1000]]) assert.equal(paraCentavos(t), v) })
test('ordem entre anos e soma', () => assert.deepEqual(
  resumoMensal('data;descricao;valor\n01/02/2027;"a;b";-1.000,10\n01/11/2026;x;0,29\n02/11/2026;y;0,01').map(m => [m.mes, m.entradas, m.saidas, m.saldo]),
  [['2026-11', 30, 0, 30], ['2027-02', 0, 100010, -100010]]))

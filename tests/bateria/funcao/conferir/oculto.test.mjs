import assert from 'node:assert/strict'
import { test } from 'node:test'
import { livres, sobrepoe } from '../src/agenda.js'
const r = (inicio, fim) => ({ inicio, fim }), dia = { inicio: '09:00', fim: '18:00' }
const eq = (nome, lista, opcoes, esperado) => test(nome, () => assert.deepEqual(livres(lista, opcoes), esperado))
eq('vazio', [], dia, [r('09:00', '18:00')])
eq('fora de ordem', [r('15:00', '16:00'), r('10:00', '11:00')], dia, [r('09:00', '10:00'), r('11:00', '15:00'), r('16:00', '18:00')])
eq('contida numa maior', [r('10:00', '14:00'), r('11:00', '12:00')], dia, [r('09:00', '10:00'), r('14:00', '18:00')])
eq('encostadas', [r('10:00', '11:00'), r('11:00', '12:00')], dia, [r('09:00', '10:00'), r('12:00', '18:00')])
eq('bordas', [r('08:00', '09:30'), r('17:30', '19:00')], dia, [r('09:30', '17:30')])
eq('fora do expediente', [r('06:00', '09:00'), r('18:00', '20:00'), r('07:00', '08:00')], dia, [r('09:00', '18:00')])
eq('cobre tudo', [r('08:00', '19:00')], dia, [])
eq('minimo exato entra e menor sai', [r('09:30', '10:00'), r('10:29', '18:00')], { ...dia, minimo: 30 }, [r('09:00', '09:30')])
test('não altera a entrada', () => { const l = [r('15:00', '16:00'), r('10:00', '11:00')], c = structuredClone(l); livres(l, dia); assert.deepEqual(l, c) })
test('fim inválido', () => { for (const x of [r('10:00', '10:00'), r('11:00', '10:00'), r('20:00', '19:00')]) assert.throws(() => livres([x], dia), RangeError) })
test('sobrepoe segue igual', () => assert.equal(sobrepoe(r('09:00', '11:00'), r('10:00', '12:00')), true))

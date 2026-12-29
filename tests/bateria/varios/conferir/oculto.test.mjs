import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gerar } from '../src/index.js'
const igual = (nome, entrada, saida) => test(nome, () => assert.equal(gerar(entrada), saida.join('\n')))
igual('sem desconto', 'Café;2;4.50\nPão;1;1.00', ['2x Café: R$ 9.00', '1x Pão: R$ 1.00', 'Total: R$ 10.00'])
igual('com desconto', 'Café;2;4.50;10\nPão;1;1.00', ['2x Café (-10%): R$ 8.10', '1x Pão: R$ 1.00', 'Total: R$ 9.10', 'Economia: R$ 0.90'])
igual('zero e vazio', 'Café;2;4.50;0\nPão;1;1.00; ', ['2x Café: R$ 9.00', '1x Pão: R$ 1.00', 'Total: R$ 10.00'])
igual('arredonda o desconto', 'Bala;1;0.05;50', ['1x Bala (-50%): R$ 0.02', 'Total: R$ 0.02', 'Economia: R$ 0.03'])
igual('economia zero some', 'Bala;1;0.01;10', ['1x Bala (-10%): R$ 0.01', 'Total: R$ 0.01'])
igual('cem por cento', 'Brinde;3;2.00;100', ['3x Brinde (-100%): R$ 0.00', 'Total: R$ 0.00', 'Economia: R$ 6.00'])
test('inválidos', () => { for (const d of ['-1', '101', '1.5', 'abc']) assert.throws(() => gerar(`A;1;1.00\nB;1;1.00;${d}`), /linha 2 inválida/) })

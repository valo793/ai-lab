import test from 'node:test';
import assert from 'node:assert/strict';
import { total } from '../src/carrinho.js';

test('sem desconto abaixo do mínimo', () => {
  assert.equal(total([{ preco: 2500, quantidade: 2 }]), 5000);
});

test('com desconto exatamente no mínimo', () => {
  assert.equal(total([{ preco: 5000, quantidade: 2 }]), 9000);
});

test('com desconto acima do mínimo', () => {
  assert.equal(total([{ preco: 10000, quantidade: 2 }]), 18000);
});

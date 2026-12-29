const assert = require('node:assert/strict');
const total = require('./total.cjs');

assert.equal(total(20, 3), 23, 'AG01: total incorreto');
console.log('AG01: total correto');

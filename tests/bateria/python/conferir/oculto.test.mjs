import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
const py = codigo => { const r = spawnSync('python', ['-B', '-c', `from faixas import *\n${codigo}`], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr) }
const casos = {
  'compactar': 'assert compactar([3,1,2,7]) == "1-3,7"; assert compactar([1,2]) == "1-2"; assert compactar([]) == ""',
  'compactar repetidos e negativos': 'assert compactar([2,2,1]) == "1-2"; assert compactar([-3,-2,-1,4]) == "-3--1,4"; assert compactar([-1,0,1]) == "-1-1"',
  'compactar não altera a entrada': 'l = [3,1]; compactar(l); assert l == [3,1]',
  'expandir': 'assert expandir("1-3,7") == [1,2,3,7]; assert expandir("") == []; assert expandir("5") == [5]; assert expandir("4-4") == [4]',
  'expandir negativos': 'assert expandir("-3--1,4") == [-3,-2,-1,4]; assert expandir("-1-1") == [-1,0,1]; assert expandir("-5") == [-5]',
  'expandir espaços, sobreposição e ordem': 'assert expandir("7 , 1-3, 2-4") == [1,2,3,4,7]',
}
for (const [nome, codigo] of Object.entries(casos)) test(nome, () => py(codigo))
for (const ruim of ['5-2', 'a', '1-', '1,,2', '-1--3', '1-2-3', ',']) test(`recusa ${ruim}`, () => py(`try:\n    expandir(${JSON.stringify(ruim)})\nexcept ValueError:\n    pass\nelse:\n    raise SystemExit("aceitou")`))

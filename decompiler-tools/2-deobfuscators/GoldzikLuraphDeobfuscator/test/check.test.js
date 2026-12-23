'use strict';
// lib/check.js: results that are not the program although every function was recovered
const { problemOf } = require('../lib/check');
const { Suite } = require('./harness');

const suite = new Suite('check');
const expect = (title, problem, wanted) => suite.check(title, wanted === null ? problem === null : wanted.test(problem), problem);
const locals = n => Array.from({ length: n }, (_, i) => `local v${i} = ${i}`).join('\n');
const residue = 'print(1)\nlocal function f(...)\n  return (nil)(__vm_regfile_1, 2, select("#", ...))\nend\nprint(f())';

expect('nothing is wrong', problemOf('local a = 1\nprint(a)', 'luau'), null);
expect('nothing at all', problemOf('', 'luau'), null);
expect('an object of the interpreter', problemOf(residue, 'luau'), /line 3 .*part of the interpreter/);
expect('lines above the text', problemOf(residue, 'luau', { above: 2 }), /line 5 /);
expect('gaps that are known already', problemOf(residue, 'luau', { isWhole: false }), null);
expect('200 variables', problemOf(locals(200), 'luau'), null);
expect('201 variables', problemOf(locals(201), 'luau'), /line 1 has 201 local variables/);
expect('syntax of another host', problemOf('for i = 1, 3 do\n  if i > 1 then continue end\nend', 'lua51'), /not valid as lua51, it uses continue \(line 2\)/);
suite.finish();

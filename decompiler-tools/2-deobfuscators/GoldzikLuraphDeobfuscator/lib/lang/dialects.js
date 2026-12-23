'use strict';
/*
 * Which dialect of Lua has which syntax. The parser reads all of them at once, so whether a program fits one is asked here.
 *
 *   dialectsOf(ast)         -> [dialect]         dialects whose grammar the program fits
 *   foreign(ast, dialect)   -> [{ what, line }]  what the dialect does not have, one entry per kind of construct
 *   DIALECT_OF_HOST[host]                        host profile (rt/profiles.js) -> dialect of its scripts
 */
const { eachNode } = require('../rt/analysis');

const DIALECTS = ['luau', 'lua51', 'luajit', 'lua52', 'lua53', 'lua54', 'cfx'];
const DIALECT_OF_HOST = { roblox: 'luau', fivem: 'cfx', lua51: 'lua51', luajit: 'luajit', lua53: 'lua53', lua54: 'lua54' };

const LUAU = ['luau'], CFX = ['cfx'], LUAJIT = ['luajit'];
const LUA53 = ['lua53', 'lua54', ...CFX], WITH_GOTO = ['luajit', 'lua52', ...LUA53];

// node type or operator -> [dialects, what it is called in a message]
const STATEMENTS = {
  continue: [LUAU, 'continue'], type: [LUAU, 'a type definition'], compound: [[...LUAU, ...CFX], 'a compound assignment'],
  goto: [WITH_GOTO, 'goto'], label: [WITH_GOTO, 'a label'], localin: [CFX, 'in-unpacking'], assignin: [CFX, 'in-unpacking'], defer: [CFX, 'defer'],
};
const EXPRESSIONS = {
  ifexp: [LUAU, 'an if-then-else expression'], interp: [LUAU, 'an interpolated string'], cast: [LUAU, 'a type cast'],
  int64: [LUAJIT, 'a 64 bit number'], imag: [LUAJIT, 'an imaginary number'],
};
const OPERATORS = {
  '//': [[...LUAU, ...LUA53], 'the operator //'],
  ...Object.fromEntries(['&', '|', '~', '<<', '>>'].map(op => [op, [LUA53, `the operator ${op}`]])),
};

/** visit([dialects, name], statement) for everything that is not part of every dialect */
function eachSpecial(ast, visit) {
  let statement = null;
  const seen = rule => { if (rule) visit(rule, statement); };
  for (const f of ast.funcs) {
    eachNode(f, s => { statement = s; seen(STATEMENTS[s.t]); }, e => seen(e.op ? OPERATORS[e.op] : EXPRESSIONS[e.t]));
  }
}

function dialectsOf(ast) {
  let fitting = ast.dialect === 'lua51' ? ['lua51'] : DIALECTS; // others read its strings in another way
  eachSpecial(ast, ([dialects]) => { fitting = fitting.filter(d => dialects.includes(d)); });
  return fitting;
}

function foreign(ast, dialect) {
  const found = new Map();
  eachSpecial(ast, ([dialects, what], statement) => {
    if (!dialects.includes(dialect) && !found.has(what)) found.set(what, { what, line: ast.src.slice(0, statement.p).split('\n').length });
  });
  return [...found.values()];
}

module.exports = { DIALECTS, DIALECT_OF_HOST, dialectsOf, foreign };

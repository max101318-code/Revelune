'use strict';
// Small functions the output declares in front of everything else when it needs something its dialect does not have.
const A = require('./ast');

/** local function pack(...) return { n = select("#", ...), ... } end */
function pack() {
  const n = A.call(A.global('select'), [A.str('#'), A.vararg()]);
  return A.func([], true, [A.sReturn([A.table([{ k: A.str('n'), v: n }, { k: null, v: A.vararg() }])])]);
}

/**
 * The steps of a generic for, one with every call, for loops whose header is not in one place. Luau loops over tables as well: there is no
 * iterator to call then.
 *
 *   local function iterate(...)
 *     local iterator, state, first = ...
 *     return coroutine.wrap(function()
 *       for key, value, third, fourth in iterator, state, first do coroutine.yield(key, value, third, fourth) end
 *     end)
 *   end
 */
function iterate() {
  const header = ['iterator', 'state', 'first'].map(name => A.binding(name)), values = ['key', 'value', 'third', 'fourth'].map(name => A.binding(name, 'loop'));
  const from = name => A.field(A.global('coroutine'), name);
  const loop = A.sForIn(values, header.map(A.local), [A.sCall(A.call(from('yield'), values.map(A.local)))]);
  return A.func([], true, [A.sLocal(header, [A.vararg()]), A.sReturn([A.call(from('wrap'), [A.func([], false, [loop])])])]);
}
iterate.VALUES = 4;

module.exports = { pack, iterate };

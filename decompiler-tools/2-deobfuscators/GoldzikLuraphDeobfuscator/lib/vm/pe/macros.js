'use strict';
// Helpers of the VM that stand for a macro of the source text. Where a call of one stays in the program, it gets the macro's name back.
const { strip } = require('./analyse');

const isVararg = e => strip(e).t === 'vararg';
const callOf = (e, name) => {
  const c = e && strip(e);
  return c && c.t === 'call' && c.f.t === 'global' && (name === undefined || c.f.v === name) ? c : null;
};
// the value of `function(...) return <value> end`
const result = f => (f && f.t === 'func' && f.va && !f.params.length && f.body.length === 1 && f.body[0].t === 'return' && f.body[0].r.length === 1 ? f.body[0].r[0] : null);

// LPH_NO_UPVALUES(f): the function reaches f through its environment instead of an upvalue,
//   function(...) return setfenv(function(...) return NAME(...) end, setmetatable({NAME = ...}, {__index = getfenv((...))})) end
function hidesUpvalues(node) {
  const wrap = callOf(result(node), 'setfenv'), inner = wrap && callOf(result(strip(wrap.a[0])));
  const env = wrap && callOf(wrap.a[1], 'setmetatable'), fields = env && strip(env.a[0]);
  if (!inner || !fields || fields.t !== 'table' || inner.a.length !== 1 || !isVararg(inner.a[0])) return false;
  return fields.it.length === 1 && !!fields.it[0].k && fields.it[0].k.v === inner.f.v && isVararg(fields.it[0].v);
}

/** @returns {string|null} name of the macro a function object of the VM stands for */
function macroOf(world, f) {
  if (typeof f !== 'function' || !f.node) return null;
  const known = world.macros.get(f);
  if (known !== undefined) return known;
  const name = hidesUpvalues(f.node) ? 'LPH_NO_UPVALUES' : null;
  world.macros.set(f, name);
  return name;
}

module.exports = { macroOf };

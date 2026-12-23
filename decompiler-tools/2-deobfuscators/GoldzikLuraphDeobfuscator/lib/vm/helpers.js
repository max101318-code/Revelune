'use strict';
/*
 * Functions of the interpreter that code outside of the VM calls (native.js). What they do is found out by looking for effects in their source
 * and then trying them:
 *
 *   number   calculates with numbers: 32 bit multiplication, wrapping. The protection carries keys through every function with them.
 *   pack     function(...) return { n = select("#", ...), ... } end
 *   spread   function(vm, list) return unpack(list, 1, list.n) end
 *   store    function(vm, list, n, ...) list[n + 1], list[n + 2], ... = ... end: the items of a table constructor
 */
const RT = require('../rt/runtime');
const { eachStat, eachExpr, subExprs, strip } = require('./pe/analyse');

const { LuaTable } = RT;
const NUMBERS = /^(bit32\.\w+|math\.(?!random)\w+)$/;
const LISTS = /^(table\.(pack|unpack|move)|unpack|select)$/;
const STATEMENTS = new Set(['local', 'assign', 'compound', 'if', 'while', 'repeat', 'fornum', 'do', 'break', 'continue', 'return', 'call']);
const EXPRESSIONS = new Set(['num', 'str', 'nil', 'true', 'false', 'local_', 'vararg', 'bin', 'un', 'paren', 'cast', 'ifexp', 'index', 'call', 'method', 'table']);

/**
 * Can the function only read its arguments, call harmless builtins and (when `stores`) change tables it was given? `vm` is the table of the
 * interpreter, which helpers get as their first argument.
 */
function harmless(f, vm, stores, seen = new Set()) {
  if (f.lname) return NUMBERS.test(f.lname) || LISTS.test(f.lname);
  if (!f.node) return false;
  if (seen.has(f)) return true;
  seen.add(f);
  const { node } = f, scope = f.scope();
  const params = new Set(node.params);
  const captured = b => scope[`${b.name.replace(/[^A-Za-z0-9_]/g, '_')}$${b.id}`];
  const isVM = e => e.t === 'local_' && (e.b === node.params[0] || (node.free.has(e.b) && captured(e.b) === vm));
  const member = k => {
    const v = vm.get(k);
    return typeof v === 'number' || (typeof v === 'function' && harmless(v, vm, stores, seen));
  };
  let ok = true;
  const refuse = () => { ok = false; };
  eachStat(node.body, s => {
    if (!STATEMENTS.has(s.t)) return refuse();
    for (const l of s.t === 'assign' ? s.l : s.t === 'compound' ? [s.l] : []) {
      const target = strip(l);
      if (target.t === 'local_' ? node.free.has(target.b) : !stores || target.t !== 'index' || !params.has(strip(target.o).b) || isVM(strip(target.o))) refuse();
    }
    for (const e of subExprs(s)) {
      eachExpr(e, x => {
        if (!EXPRESSIONS.has(x.t)) return refuse();
        if (x.t === 'index' && isVM(strip(x.o))) {
          const k = strip(x.k);
          if ((k.t !== 'num' && k.t !== 'str') || !member(k.v)) refuse();
        } else if (x.t === 'method' && !(isVM(strip(x.o)) && member(x.name))) refuse();
        return undefined;
      });
    }
    return undefined;
  }, false);
  return ok;
}

const NONE = Symbol('error');
const attempt = (exec, f, args) => {
  try { return exec.call(f, args); } catch (e) { if (e instanceof RT.LuaError) return NONE; throw e; }
};
const listOf = (...items) => {
  const t = new LuaTable();
  items.forEach((v, i) => { if (v !== undefined) t.set(i + 1, v); });
  t.set('n', items.length);
  return t;
};
const same = (a, b) => a !== NONE && a.length === b.length && a.every((v, i) => v === b[i]);
const isPack = r => r !== NONE && r.length === 1 && r[0] instanceof LuaTable && r[0].get(1) === 'a' && r[0].get(2) === undefined && r[0].get(3) === 'b' && r[0].get('n') === 3;

const known = new WeakMap(); // function -> role

/** @returns {'number'|'pack'|'spread'|'store'|null} `method`: the function gets the interpreter's table as its first argument */
function roleOf(f, vm, method, exec) {
  const key = method ? 'method' : 'plain';
  let roles = known.get(f);
  if (!roles) known.set(f, roles = {});
  if (roles[key] === undefined) roles[key] = tryOut(f, vm, method, exec);
  return roles[key];
}

function tryOut(f, vm, method, exec) {
  if (f.lname) return NUMBERS.test(f.lname) ? 'number' : f.lname === 'table.pack' ? 'pack' : null;
  const self = method ? [vm] : [];
  if (!harmless(f, vm, true)) return null;
  const run = (...args) => attempt(exec, f, [...self, ...args]);
  if (isPack(run('a', undefined, 'b'))) return 'pack';
  if (same(run(listOf('a', undefined, 'b')), ['a', undefined, 'b']) && same(run(listOf()), [])) return 'spread';
  const target = listOf('x', 'y');
  if (same(run(target, 2, 'a', 'b'), []) && target.get(1) === 'x' && target.get(3) === 'a' && target.get(4) === 'b' && target.get(5) === undefined) return 'store';
  const numbers = [run(5, 3, 2, 1), run(4294967295, 7, 9, 2), run(0, 0, 0, 0)];
  return harmless(f, vm, false) && numbers.every(r => r !== NONE && r.length === 1 && typeof r[0] === 'number') ? 'number' : null;
}

module.exports = { roleOf };

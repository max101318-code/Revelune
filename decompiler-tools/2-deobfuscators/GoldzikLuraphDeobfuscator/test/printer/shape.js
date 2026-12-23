'use strict';
/*
 * shape(ast, integers) -> text that is equal for two trees if and only if they are the same program: without positions and names
 * of variables, with the few spellings a printer may choose from (math.huge, 1 / 3 for the number it is) reduced to one.
 * integers: the dialect tells 1 from 1.0
 */
const SKIPPED = new Set(['p', 'id', 'free', 'parent', 'fn', 'self', 'declares', 'funcs']);

function shape(ast, integers = false) {
  const numbers = new Map(); // binding -> number in the order of appearance

  const binding = b => {
    if (!numbers.has(b)) numbers.set(b, numbers.size);
    return `$${numbers.get(b)}${b.attr ? `<${b.attr}>` : ''}`;
  };
  const number = (v, node = {}) => `#${Object.is(v, -0) ? '-0' : v}${integers && node.fl && Number.isInteger(v) ? 'f' : ''}${integers && node.i64 !== undefined ? BigInt.asUintN(64, BigInt(node.i64)) : ''}`;
  const isBinding = x => x && typeof x === 'object' && !x.t && 'name' in x;

  const visit = (x, key) => {
    if (x === null || x === undefined) return '-';
    if (typeof x !== 'object') return JSON.stringify(x);
    if (Array.isArray(x)) return `[${x.map(y => visit(y)).join()}]`;
    if (isBinding(x)) return binding(x);
    if (x.t === 'num') return number(x.v, x);
    if (x.t === 'local_') return binding(x.b);
    if (x.t === 'bin' && x.op === '/' && x.l.t === 'num' && x.r.t === 'num') return number(x.l.v / x.r.v);
    if (x.t === 'index' && x.o.t === 'global' && x.o.v === 'math' && x.k.v === 'huge') return number(Infinity);
    if (x.t === 'un' && x.op === '-' && x.e.t !== 'num') {
      const inner = visit(x.e);
      if (/^#(?!-)[^,]*$/.test(inner)) return inner === '#NaN' ? inner : '#-' + inner.slice(1);
    }
    if (x.t === 'func') return `func(${x.params.map(binding).join()}${x.va ? ',...' : ''}){${x.body.map(s => visit(s)).join(';')}}`;
    if (x.t === 'localfunc') return `localfunc ${binding(x.b)} ${visit(x.f)}`;
    if (x.t === 'interp') return `interp[${merged(x.parts).map(p => visit(p)).join()}]`;
    const fields = Object.keys(x).filter(k => k !== 't' && !SKIPPED.has(k) && x[k] !== undefined && x[k] !== false).sort();
    return `${x.t || key || ''}(${fields.map(k => `${k}=${visit(x[k], k)}`).join()})`;
  };
  const main = ast.main || ast;
  return main.body.map(s => visit(s)).join('\n');
}

// `a``b` parts next to each other are one text
function merged(parts) {
  const out = [];
  for (const p of parts) {
    if (typeof p === 'string' && typeof out[out.length - 1] === 'string') out[out.length - 1] += p;
    else if (p !== '') out.push(p);
  }
  return out;
}

module.exports = { shape };

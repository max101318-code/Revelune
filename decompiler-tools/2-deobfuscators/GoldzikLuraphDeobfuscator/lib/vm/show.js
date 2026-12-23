'use strict';
// Text form of residual code for debugging: expressions, statements, nodes of the evaluator's graph and blocks of the exported IR.

const quote = s => {
  const t = s.length > 120 ? s.slice(0, 120) + '...' : s;
  return '"' + t.replace(/[\x00-\x1f\\"\x7f-\xff]/g, c => (c === '"' || c === '\\' ? '\\' + c : c === '\n' ? '\\n' : '\\' + c.charCodeAt(0))) + '"';
};
const number = v => (typeof v === 'object' ? Object.keys(v)[0] : Object.is(v, -0) ? '-0' : String(v));

function up(u) { return u.kind === 'reg' ? 'r' + u.r : u.kind === 'up' ? 'up' + u.i : '=' + expr(u.e); }

function object(o) {
  if (typeof o === 'function') return o.node ? `<vm function ${o.node.id}>` : '<function>';
  const n = o && o.constructor ? o.constructor.name : typeof o;
  return n === 'LuaTable' ? `<vm table #${o.len()}>` : n === 'LuaBuffer' ? `<vm buffer ${o.u8.length}>` : `<${n}>`;
}

function expr(e) {
  if (!e) return '?';
  switch (e.t) {
    case 'nil': case 'true': case 'false': return e.t;
    case 'num': return number(e.v);
    case 'str': return quote(e.v);
    case 'reg': return 'r' + e.i;
    case 'var': return e.n;
    case 'up': return 'up' + e.i + (e.off ? '+' + e.off : '');
    case 'param': return 'p' + e.i;
    case 'va': return `...[${e.from}]`;
    case 'res': return `R${e.id}.${e.i}`;
    case 'mres': return `R${e.id}...`;
    case 'tailidx': return `${expr(e.tail)}[${e.i}]`;
    case 'taillen': return `#(${expr(e.tail)})`;
    case 'global': return e.v;
    case 'index': return e.k.t === 'str' && /^[A-Za-z_]\w*$/.test(e.k.v) ? `${expr(e.o)}.${e.k.v}` : `${expr(e.o)}[${expr(e.k)}]`;
    case 'bin': return `(${expr(e.l)} ${e.op} ${expr(e.r)})`;
    case 'un': return e.op === 'not' ? `not ${expr(e.e)}` : e.op + expr(e.e);
    case 'call': return `${expr(e.f)}(${e.a.map(expr).join(', ')})`;
    case 'table': return `{${e.it.map(x => (x.k === null ? '' : `[${expr(x.k)}]=`) + expr(x.v)).join(', ')}}`;
    case 'ifexp': return `(if ${expr(e.c)} then ${expr(e.a)} else ${expr(e.b)})`;
    case 'closure': return `${e.fn}[${e.ups.map(up).join(',')}]`;
    case 'object': return object(e.o);
  }
  return `<${e.t}>`;
}

function stmt(s) {
  switch (s.t) {
    case 'set': return `${expr(s.d)} = ${expr(s.e)}`;
    case 'mcall': return `R${s.id} = ${expr(s.e)}`;
    case 'call': return expr(s.e);
    case 'setidx': return `${expr({ t: 'index', o: s.o, k: s.k })} = ${expr(s.v)}`;
    case 'setlist': return `setlist ${expr(s.o)} @${s.start} {${s.vals.map(expr).concat(s.tail ? [expr(s.tail)] : []).join(', ')}}`;
    case 'close': return `close r${s.i}`;
    case 'closeall': return 'closeall';
    case 'geninit': return `gen${s.d} = iter(${s.a.map(expr).join(', ')})`;
    case 'gennext': return `R${s.id} = next gen${s.d}`;
  }
  return `<${s.t}>`;
}

function lines(x, indent, out) {
  for (const s of x.stmts || []) out.push(indent + stmt(s));
  const t = x.term;
  if (!t) out.push(indent + '?');
  else if (t.t === 'goto') out.push(`${indent}-> ${t.to !== null && typeof t.to === 'object' ? t.to.id : t.to}`);
  else if (t.t === 'return') out.push(`${indent}return ${t.e.map(expr).join(', ')}`);
  else if (t.t === 'if') {
    out.push(`${indent}if ${expr(t.c)}`); lines(t.a, indent + '  ', out);
    out.push(`${indent}else`); lines(t.b, indent + '  ', out);
  } else out.push(`${indent}UNKNOWN ${t.msg}`);
  return out;
}

function node(n) { return `[${n.id}]${n.base ? ` pc ${n.base.pc}` : ' entry'}\n${lines(n, '  ', []).join('\n')}`; }
function block(b) { return `[${b.id}] pc ${b.pc}\n${lines(b, '  ', []).join('\n')}`; }

// a value of the evaluator
function value(v) {
  if (v === undefined) return 'nil';
  if (typeof v === 'string') return quote(v);
  if (v === null || typeof v !== 'object') return typeof v === 'function' ? v.lname || object(v) : String(v);
  if (v.key) return v.key;
  if (v.e) return expr(v.e);
  if ('truth' in v) return `?${v.truth === undefined ? '' : v.truth}${v.h ? '#' + v.h : ''}${v.c ? ':' + v.c.fn.id : ''}${v.m ? '.' + v.m : ''}`;
  return object(v);
}

module.exports = { value, expr, stmt, node, block };

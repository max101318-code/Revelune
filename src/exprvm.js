'use strict';
// Decompiles the tiny stack VM used by ZERO-style obfuscators:  VM({ {"L","x"},{"NOT"},{"ORJ",6},... }, {x = x})
// back into a plain Lua expression, folding constants (so the always-true junk predicates vanish).
// Semantics are taken from the interpreter itself:  ANDJ n: if top is falsy jump to n (keep it) else pop;  ORJ is the mirror.

const { eolAt } = require('./eol');

const KW = new Set(['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while', 'continue']);
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BIN = { ADD: ['+', 6, 'l'], SUB: ['-', 6, 'l'], MUL: ['*', 7, 'l'], DIV: ['/', 7, 'l'], MOD: ['%', 7, 'l'], IDIV: ['//', 7, 'l'],
  POW: ['^', 10, 'r'], CAT: ['..', 5, 'r'], EQ: ['==', 3, 'l'], NE: ['~=', 3, 'l'], LT: ['<', 3, 'l'], LE: ['<=', 3, 'l'], GT: ['>', 3, 'l'], GE: ['>=', 3, 'l'] };
const CMP = new Set(['EQ', 'NE', 'LT', 'LE', 'GT', 'GE']);

// ---- values -------------------------------------------------------------
const C = {
  num: (v) => ({ k: 'num', v, prec: v < 0 || Object.is(v, -0) ? 8 : 11, bool: false }),
  str: (v) => ({ k: 'str', v, prec: 11, bool: false }),
  bool: (v) => ({ k: 'bool', v, prec: 11, bool: true }),
  nil: () => ({ k: 'nil', prec: 11, bool: false }),
  expr: (text, prec, bool = false) => ({ k: 'expr', text, prec, bool }),
};
function luaStr(s) {
  let o = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x22) o += '\\"'; else if (c === 0x5c) o += '\\\\'; else if (c === 10) o += '\\n'; else if (c === 13) o += '\\r'; else if (c === 9) o += '\\t';
    else if (c >= 0x20 && c < 0x7f) o += s[i]; else o += '\\' + String(c).padStart(3, '0');
  }
  return o + '"';
}
function numText(v) { return Number.isInteger(v) ? String(v) : String(v); }
function text(x) {
  switch (x.k) {
    case 'num': return numText(x.v);
    case 'str': return luaStr(x.v);
    case 'bool': return x.v ? 'true' : 'false';
    case 'nil': return 'nil';
    default: return x.text;
  }
}
const isConst = (x) => x.k !== 'expr';
const truthy = (x) => !(x.k === 'nil' || (x.k === 'bool' && !x.v));
const wrap = (x, min) => (x.prec >= min ? text(x) : '(' + text(x) + ')');

function foldBin(op, a, b) {
  if (a.k === 'num' && b.k === 'num') {
    const x = a.v, y = b.v; let v;
    switch (op) {
      case 'ADD': v = x + y; break; case 'SUB': v = x - y; break; case 'MUL': v = x * y; break;
      case 'DIV': if (y === 0) return null; v = x / y; break;
      case 'MOD': if (y === 0) return null; v = x - Math.floor(x / y) * y; break;
      case 'IDIV': if (y === 0) return null; v = Math.floor(x / y); break;
      case 'POW': v = Math.pow(x, y); break;
      case 'EQ': return C.bool(x === y); case 'NE': return C.bool(x !== y);
      case 'LT': return C.bool(x < y); case 'LE': return C.bool(x <= y);
      case 'GT': return C.bool(x > y); case 'GE': return C.bool(x >= y);
      default: return null;
    }
    return Number.isFinite(v) && Math.abs(v) < 2 ** 53 ? C.num(v) : null;
  }
  if (a.k === 'str' && b.k === 'str') {
    if (op === 'CAT') return C.str(a.v + b.v);
    if (op === 'EQ') return C.bool(a.v === b.v);
    if (op === 'NE') return C.bool(a.v !== b.v);
  }
  return null;
}

function binary(opName, a, b) {
  const f = foldBin(opName, a, b);
  if (f) return f;
  const [sym, p, assoc] = BIN[opName];
  const l = wrap(a, assoc === 'r' ? p + 1 : p);
  const r = wrap(b, assoc === 'r' ? p : p + 1);
  return C.expr(`${l} ${sym} ${r}`, p, CMP.has(opName));
}

function logic(kind, a, b, cond) { // kind 'and' | 'or'
  if (isConst(a)) {
    if (kind === 'and') return truthy(a) ? b : a;
    return truthy(a) ? a : b;
  }
  // X and true  /  X or false  collapse when X is boolean-typed, or when only truthiness is observed (if/while condition)
  if ((a.bool || cond) && isConst(b) && b.k === 'bool') {
    if (kind === 'and' && b.v === true) return a;
    if (kind === 'or' && b.v === false) return a;
  }
  const p = kind === 'and' ? 2 : 1;
  return C.expr(`${wrap(a, p)} ${kind} ${wrap(b, p)}`, p, a.bool && b.bool);
}

// ---- running the bytecode symbolically ----------------------------------
// bc: [[op, arg], ...]  env: { name: valueObject }   returns value object or throws
function symRun(bc, env, from, to, depth = 0, cond = false) {
  if (!Array.isArray(bc) || bc.length > 100000) throw new Error('bad bytecode size');
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > bc.length + 1 || from > to) throw new Error('bad bytecode range');
  if (depth > 200) throw new Error('too deep');
  const st = [];
  const pop = () => { if (!st.length) throw new Error('stack underflow'); return st.pop(); };
  let pc = from;
  while (pc < to) {
    const ins = bc[pc - 1]; pc++;
    if (!Array.isArray(ins) || typeof ins[0] !== 'string') throw new Error('bad instruction');
    const op = ins[0], arg = ins[1];
    if (op === 'P') st.push(typeof arg === 'number' ? C.num(arg) : typeof arg === 'string' ? C.str(arg) : typeof arg === 'boolean' ? C.bool(arg) : (() => { throw new Error('bad const'); })());
    else if (op === 'PN') st.push(C.nil());
    else if (op === 'L') st.push(Object.prototype.hasOwnProperty.call(env, arg) ? env[arg] : C.nil());
    else if (op === 'G') st.push(IDENT.test(arg) && !KW.has(arg) ? C.expr(arg, 11) : C.expr(`_G[${luaStr(arg)}]`, 11));
    else if (op === 'IDX') { const k = pop(), t = pop(); st.push(C.expr(`${wrap(t, 11)}[${text(k)}]`, 11)); }
    else if (op === 'F') { const t = pop(); st.push(IDENT.test(arg) && !KW.has(arg) ? C.expr(`${wrap(t, 11)}.${arg}`, 11) : C.expr(`${wrap(t, 11)}[${luaStr(arg)}]`, 11)); }
    else if (op === 'UNM') { const a = pop(); st.push(a.k === 'num' ? C.num(-a.v) : C.expr('-' + wrap(a, 8), 8)); }
    else if (op === 'NOT') { const a = pop(); st.push(isConst(a) ? C.bool(!truthy(a)) : C.expr('not ' + wrap(a, 8), 8, true)); }
    else if (op === 'LEN') { const a = pop(); st.push(a.k === 'str' ? C.num(a.v.length) : C.expr('#' + wrap(a, 8), 8)); }
    else if (BIN[op]) { const b = pop(), a = pop(); st.push(binary(op, a, b)); }
    else if (op === 'ANDJ' || op === 'ORJ') {
      const target = arg;
      if (!Number.isInteger(target) || target <= pc - 1 || target > to) throw new Error('bad jump');
      const left = pop();
      const kind = op === 'ANDJ' ? 'and' : 'or';
      const skipsRight = isConst(left) && (kind === 'and' ? !truthy(left) : truthy(left));
      if (skipsRight) st.push(left);
      else {
        const right = symRun(bc, env, pc, target, depth + 1, cond);
        st.push(logic(kind, left, right, cond));
      }
      pc = target;
    } else throw new Error('unknown op ' + op);
  }
  if (st.length !== 1) throw new Error('unbalanced');
  return st[0];
}

// ---- parsing the call site ----------------------------------------------
function skipWs(s, i) { while (i < s.length && /\s/.test(s[i])) i++; return i; }

function parseString(s, i) { // s[i] is a quote
  const q = s[i]; let j = i + 1, out = '';
  while (j < s.length && s[j] !== q) {
    if (s[j] === '\\') {
      const n = s[j + 1];
      if (/\d/.test(n)) { const m = /^\d{1,3}/.exec(s.slice(j + 1, j + 4)); out += String.fromCharCode(Number(m[0])); j += 1 + m[0].length; continue; }
      const map = { n: '\n', r: '\r', t: '\t', '\\': '\\', '"': '"', "'": "'", a: '\x07', b: '\b', f: '\f', v: '\v', 0: '\0' };
      if (!(n in map)) throw new Error('bad escape');
      out += map[n]; j += 2; continue;
    }
    out += s[j++];
  }
  if (s[j] !== q) throw new Error('unterminated string');
  return [out, j + 1];
}

function parseValue(s, i) {
  i = skipWs(s, i);
  const c = s[i];
  if (c === '{') {
    const arr = []; i = skipWs(s, i + 1);
    while (s[i] !== '}') {
      const [v, j] = parseValue(s, i); arr.push(v); i = skipWs(s, j);
      if (s[i] === ',' || s[i] === ';') i = skipWs(s, i + 1); else if (s[i] !== '}') throw new Error('bad table');
    }
    return [arr, i + 1];
  }
  if (c === '"' || c === "'") return parseString(s, i);
  const m = /^(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|nil)/.exec(s.slice(i, i + 40));
  if (!m) throw new Error('bad value');
  const t = m[1];
  return [t === 'true' ? true : t === 'false' ? false : t === 'nil' ? null : Number(t), i + t.length];
}

// scans one Lua expression (balanced) up to a top-level ',' or closing brace/paren
function scanExpr(s, i) {
  const start = i; let d = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'") { i = parseString(s, i)[1]; continue; }
    if (c === '[' && /^\[=*\[/.test(s.slice(i, i + 10))) throw new Error('long string in env');
    if (c === '(' || c === '{' || c === '[') d++;
    else if (c === ')' || c === '}' || c === ']') { if (d === 0) break; d--; }
    else if ((c === ',' || c === ';') && d === 0) break;
    i++;
  }
  return [s.slice(start, i).trim(), i];
}

function parseEnv(s, i) { // {name = expr, ...}
  i = skipWs(s, i); if (s[i] !== '{') throw new Error('env not a table');
  i = skipWs(s, i + 1); const env = {};
  while (s[i] !== '}') {
    const m = /^([A-Za-z_]\w*)\s*=\s*/.exec(s.slice(i, i + 80));
    if (!m) throw new Error('env entry');
    const [e, j] = scanExpr(s, i + m[0].length);
    if (!e) throw new Error('empty env value');
    env[m[1]] = /^[A-Za-z_]\w*$/.test(e) || /^[A-Za-z_][\w.]*$/.test(e) ? C.expr(e, 11) : C.expr(e, 0);
    i = skipWs(s, j); if (s[i] === ',' || s[i] === ';') i = skipWs(s, i + 1);
  }
  return [env, i + 1];
}

function protectedSpans(source) {
  const spans = [];
  for (let i = 0; i < source.length;) {
    const start = i;
    if (source[i] === '-' && source[i + 1] === '-') {
      const m = /^--\[(=*)\[/.exec(source.slice(i, i + 64));
      if (m) {
        const close = ']' + m[1] + ']';
        const end = source.indexOf(close, i + m[0].length);
        i = end < 0 ? source.length : end + close.length;
      } else {
        const end = eolAt(source, i + 2);
        i = end < 0 ? source.length : end;
      }
      spans.push([start, i]);
      continue;
    }
    if (source[i] === '"' || source[i] === "'") {
      const quote = source[i++];
      while (i < source.length) {
        if (source[i] === '\\') i += 2;
        else if (source[i++] === quote) break;
      }
      spans.push([start, Math.min(i, source.length)]);
      continue;
    }
    if (source[i] === '[') {
      const m = /^\[(=*)\[/.exec(source.slice(i, i + 64));
      if (m) {
        const close = ']' + m[1] + ']';
        const end = source.indexOf(close, i + m[0].length);
        i = end < 0 ? source.length : end + close.length;
        spans.push([start, i]);
        continue;
      }
    }
    i++;
  }
  return spans;
}

// finds every  NAME({...},{...})  and replaces it with the recovered expression
function inlineCalls(source, name) {
  if (!IDENT.test(name)) return { text: source, ok: 0, failed: 0 };
  const call = new RegExp(`\\b${name}\\s*\\(`, 'g');
  const protectedAreas = protectedSpans(source);
  let spanIndex = 0, out = '', i = 0, ok = 0, failed = 0;
  for (;;) {
    call.lastIndex = Math.max(call.lastIndex, i);
    const match = call.exec(source);
    if (!match) { out += source.slice(i); break; }
    const at = match.index;
    const open = source.indexOf('(', at + name.length);
    while (spanIndex < protectedAreas.length && protectedAreas[spanIndex][1] <= at) spanIndex++;
    if (spanIndex < protectedAreas.length && protectedAreas[spanIndex][0] <= at) continue;
    const prev = source[at - 1];
    if (prev && /[\w.:]/.test(prev)) continue;
    try {
      let j = skipWs(source, open + 1);
      const [bc, j1] = parseValue(source, j);
      j = skipWs(source, j1); if (source[j] !== ',') throw new Error('no env');
      const [env, j2] = parseEnv(source, j + 1);
      j = skipWs(source, j2); if (source[j] !== ')') throw new Error('extra args');
      if (!Array.isArray(bc) || !bc.every((x) => Array.isArray(x) && typeof x[0] === 'string')) throw new Error('bad bytecode');
      const before = out + source.slice(i, at);
      const cond = /\b(?:if|elseif|while)\s*$/.test(before) && /^\s*(?:then|do)\b/.test(source.slice(j + 1));
      const res = symRun(bc, env, 1, bc.length + 1, 0, cond);
      out += source.slice(i, at) + (res.prec >= 11 ? text(res) : '(' + text(res) + ')');
      i = j + 1;
      call.lastIndex = i;
      ok++;
    } catch (e) {
      failed++;
    }
  }
  return { text: out, ok, failed };
}

module.exports = { inlineCalls, symRun, C, text };

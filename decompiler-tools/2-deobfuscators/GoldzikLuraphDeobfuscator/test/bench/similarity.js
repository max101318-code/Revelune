'use strict';
/*
 * Name- and layout-independent similarity of two Lua files.
 *
 *   node test/bench/similarity.js <a.lua> <b.lua> [--diff N]
 *
 * Both files are reduced to a list of statement "heads": locals become `_`, nested function bodies follow as separate lines, and spellings
 * that a decompiler cannot know (x += 1 / x = x + 1, local f = function / local function f, "a" .. "b", folded numbers) are unified.
 *   order   2 * LCS / (n + m)  over those lines
 *   bag     the same without regard to order
 *   strings share of a's distinct string constants that occur in b
 */
const fs = require('fs');
const { parse } = require('../../lib/lang/parser');

const NEG = { '==': '~=', '~=': '==' };

function heads(src) {
  const ast = parse(src);
  const lines = [];
  const strings = new Set();
  const pending = [];

  const fold = e => {
    if (e.t === 'paren') return fold(e.e);
    if (e.t === 'un' && e.op === '-') { const v = fold(e.e); if (v.t === 'num') return { t: 'num', v: -v.v }; }
    if (e.t === 'bin' && '+-*/'.includes(e.op)) {
      const l = fold(e.l);
      const r = fold(e.r);
      if (l.t === 'num' && r.t === 'num') return { t: 'num', v: e.op === '+' ? l.v + r.v : e.op === '-' ? l.v - r.v : e.op === '*' ? l.v * r.v : l.v / r.v };
    }
    return e;
  };
  const ex = e0 => {
    const e = fold(e0);
    switch (e.t) {
      case 'nil': case 'true': case 'false': return e.t;
      case 'num': return String(+Number(e.v).toPrecision(12));
      case 'str': strings.add(e.v); return JSON.stringify(e.v);
      case 'vararg': return '...';
      case 'local_': return '_';
      case 'global': return e.v;
      case 'index': return ex(e.o) + '[' + ex(e.k) + ']';
      case 'call': return ex(e.f) + '(' + e.a.map(ex).join(',') + ')';
      case 'method': return ex(e.o) + '[' + JSON.stringify(e.name) + '](self' + e.a.map(x => ',' + ex(x)).join('') + ')';
      case 'func': pending.push(e); return 'function/' + e.params.length + (e.va ? '+' : '');
      case 'un':
        if (e.op === 'not') { const i = fold(e.e); if (i.t === 'bin' && NEG[i.op]) return ex({ ...i, op: NEG[i.op] }); if (i.t === 'un' && i.op === 'not') return ex(i.e); }
        return e.op + ' ' + ex(e.e);
      case 'bin': return '(' + ex(e.l) + e.op + ex(e.r) + ')';
      case 'ifexp': return '((' + ex(e.c) + 'and' + ex(e.a) + ')or' + ex(e.b) + ')';
      case 'table': return '{' + e.it.map(i => (i.k ? '[' + ex(i.k) + ']=' : '') + ex(i.v)).join(',') + '}';
      default: return '<' + e.t + '>';
    }
  };
  // several statements may contain functions: their bodies are listed right after the statement they occur in
  const flush = depth => { const fs_ = pending.splice(0); for (const f of fs_) { block(f.body, depth + 1); lines.push('end-function'); } };
  const put = (s, depth) => { lines.push(s); flush(depth); };
  function block(b, depth) {
    for (const s of b) {
      switch (s.t) {
        case 'local': if (s.r.length) put('_'.repeat(1) + (s.vs.length > 1 ? ',_'.repeat(s.vs.length - 1) : '') + '=' + s.r.map(ex).join(','), depth); break;
        case 'localfunc': put('_=' + ex(s.f), depth); break;
        case 'assign': put(s.l.map(ex).join(',') + '=' + s.r.map(ex).join(','), depth); break;
        case 'compound': put(ex(s.l) + '=(' + ex(s.l) + s.op.replace(/=$/, '') + ex(s.r) + ')', depth); break;
        case 'call': put(ex(s.e), depth); break;
        case 'do': block(s.b, depth); break;
        case 'while': put('while ' + ex(s.c), depth); block(s.b, depth + 1); lines.push('end'); break;
        case 'repeat': put('repeat', depth); block(s.b, depth + 1); put('until ' + ex(s.c), depth); break;
        case 'if': s.cl.forEach((c, i) => { put((i ? 'elseif ' : 'if ') + ex(c.c), depth); block(c.b, depth + 1); }); if (s.els) { lines.push('else'); block(s.els, depth + 1); } lines.push('end'); break;
        case 'fornum': put('for _=' + [s.a, s.b, s.c].filter(Boolean).map(ex).join(','), depth); block(s.body, depth + 1); lines.push('end'); break;
        case 'forin': put('for ' + s.vs.map(() => '_').join(',') + ' in ' + s.ex.map(ex).join(','), depth); block(s.body, depth + 1); lines.push('end'); break;
        case 'return': put('return ' + s.r.map(ex).join(','), depth); break;
        default: put(s.t, depth);
      }
    }
  }
  block((ast.main || ast).body || ast.main || ast, 0);
  return { lines, strings };
}

/** Length of the longest common subsequence (Hunt-Szymanski; fine for mostly similar inputs). */
function lcs(a, b) {
  const where = new Map();
  b.forEach((x, i) => { if (!where.has(x)) where.set(x, []); where.get(x).push(i); });
  const tails = [];
  for (const x of a) {
    const pos = where.get(x);
    if (!pos) continue;
    // very frequent lines ("end") would make this quadratic: use only a window of their occurrences around the current front
    const use = pos.length > 400 ? pos.filter(p => Math.abs(p - (tails.length ? tails[tails.length - 1] : 0)) < 3000).slice(-400) : pos;
    for (let k = use.length - 1; k >= 0; k--) {
      const p = use[k];
      let lo = 0;
      let hi = tails.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (tails[m] < p) lo = m + 1; else hi = m; }
      tails[lo] = p;
    }
  }
  return tails.length;
}

function similarity(srcA, srcB) {
  const A = heads(srcA);
  const B = heads(srcB);
  const count = new Map();
  for (const x of B.lines) count.set(x, (count.get(x) || 0) + 1);
  let common = 0;
  const missing = [];
  for (const x of A.lines) { const n = count.get(x) || 0; if (n) { common++; count.set(x, n - 1); } else missing.push(x); }
  const extra = [...count].filter(([, n]) => n > 0).map(([x]) => x);
  const total = A.lines.length + B.lines.length || 1;
  let hit = 0;
  for (const s of A.strings) if (B.strings.has(s)) hit++;
  const pct = x => Math.round(1000 * x) / 10;
  return { linesA: A.lines.length, linesB: B.lines.length, order: pct(2 * lcs(A.lines, B.lines) / total), bag: pct(2 * common / total), strings: pct(A.strings.size ? hit / A.strings.size : 1), missing, extra };
}

module.exports = { similarity, heads };

if (require.main === module) {
  const args = process.argv.slice(2);
  const n = args.includes('--diff') ? +args[args.indexOf('--diff') + 1] || 20 : 0;
  const r = similarity(fs.readFileSync(args[0], 'latin1'), fs.readFileSync(args[1], 'latin1'));
  console.log(`lines ${r.linesA} / ${r.linesB}   order ${r.order}%   bag ${r.bag}%   strings of A found in B ${r.strings}%`);
  if (n) { console.log('only in A:'); r.missing.slice(0, n).forEach(x => console.log('  - ' + x.slice(0, 200))); console.log('only in B:'); r.extra.slice(0, n).forEach(x => console.log('  + ' + x.slice(0, 200))); }
}

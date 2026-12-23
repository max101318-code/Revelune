'use strict';
/*
 * Readability and completeness score of a Lua/Luau source file.
 *
 *   node test/bench/score.js <file.lua>... [--json]
 *
 * The numbers are deliberately simple counts over the AST, so the same yardstick can be applied to any deobfuscator's output:
 *   unresolved   explicit "could not lift this" markers
 *   dispatchers  loops that are still a flattened state machine (one local compared with many numbers and reassigned numbers inside the loop)
 *   generic      share of local bindings whose name says nothing (v12, fn3, n7, str2, tbl, arg4 ...)
 *   hoisted      share of locals declared without a value ("local x" / "local x = nil") away from their first use
 *   lowlevel     leftovers of the VM calling convention: table.pack/unpack/move, select("#", ...)
 *   probes       leftovers of the anti-tamper code (Path2D, FromNormalId, nfdnormalize ...)
 *   residue      what else the protection can leave behind: objects of the VM, LPH_CRASH() written out as the function that hangs, values
 *                changed with a key of 32 bits, conditions compared with nil, and nil that is called or indexed: nobody writes (nil)(1), so
 *                a value was lost there, or the name of a variable
 *   deep         share of statements nested deeper than 8 blocks
 */
const fs = require('fs');
const path = require('path');
const { parse } = require('../../lib/lang/parser');

const GENERIC = /^(v|n|fn|str|tbl|arg|t|s|b|f|num|val|value|values|func|flag|bool|obj|res|result|results|var|tmp|temp|local|upval|up|reg|r|x|cond|state|unpack_|pack|list|data)_?\d*_?$/;
const LOWLEVEL = /^table\.(pack|unpack|move)$/;
const PROBE = /^(GetTangentOnCurve|GetPositionOnCurve|GetTangentOnCurveArcLength|GetPositionOnCurveArcLength|SetControlPoints|nfdnormalize|nfcnormalize|FromNormalId|FromAxis)$/;
const MARKER = /devirt|unexplored|could not lift|unlifted/i;

const VM_OBJECT = /^__[a-z]+_\w*\d$/; // names of vm/lift.js for objects that only exist inside the VM

const isNode = x => x && typeof x === 'object' && typeof x.t === 'string';
const isBinding = x => x.t === undefined && typeof x.name === 'string'; // knows its function: following it would leave the loop or block looked at
// (the same is true for the function around a function literal, `parent`)

/** Calls visit(node, depth) for every node; depth counts enclosing statement blocks. */
function walk(root, visit) {
  const stack = [[root, 0]];
  const seen = new Set();
  while (stack.length) {
    const [node, depth] = stack.pop();
    if (seen.has(node)) continue;
    seen.add(node);
    if (node.t) visit(node, depth);
    for (const key in node) {
      const child = node[key];
      if (!child || typeof child !== 'object' || key === 'free' || key === 'parent' || child instanceof Set || child instanceof Map || isBinding(child)) continue;
      if (Array.isArray(child)) {
        const block = child.length && isNode(child[0]) && /^(b|body|els)$/.test(key);
        for (const x of child) if (x && typeof x === 'object' && !isBinding(x)) stack.push([x, depth + (block ? 1 : 0)]);
      } else stack.push([child, depth]);
    }
  }
}

function dotted(e) {
  if (!e) return '';
  if (e.t === 'global') return e.v;
  if (e.t === 'index' && e.k.t === 'str') return dotted(e.o) + '.' + e.k.v;
  return '';
}

/** The variable of every comparison with a number in this condition; none if anything but one variable decides it. */
function comparedIn(c) {
  if (c.t === 'paren' || (c.t === 'un' && c.op === 'not')) return comparedIn(c.e);
  if (c.t !== 'bin') return [];
  if (c.op === 'and' || c.op === 'or') {
    const both = [comparedIn(c.l), comparedIn(c.r)];
    return both[0].length && both[0][0] === both[1][0] ? both.flat() : [];
  }
  if (!/^(<=?|>=?|==|~=)$/.test(c.op)) return [];
  if (c.l.t === 'local_' && c.r.t === 'num') return [c.l.b];
  return c.r.t === 'local_' && c.l.t === 'num' ? [c.r.b] : [];
}

/**
 * Is this loop a flattened state machine? Its state alone decides what runs next. A number in which the author keeps the mode of a script is
 * compared as often, but together with other things.
 */
function isDispatcher(loop) {
  const compared = new Map();
  const assigned = new Map();
  const add = (m, b) => m.set(b, (m.get(b) || 0) + 1);
  walk({ b: loop.b }, n => {
    if (n.t === 'if') for (const { c } of n.cl) for (const b of comparedIn(c)) add(compared, b);
    if (n.t === 'while' || n.t === 'repeat') for (const b of comparedIn(n.c)) add(compared, b);
    if (n.t === 'assign' && n.l.length === 1 && n.l[0].t === 'local_' && n.r[0] && n.r[0].t === 'num') add(assigned, n.l[0].b);
  });
  for (const [b, count] of compared) if (count >= 6 && (assigned.get(b) || 0) >= 4) return true;
  return false;
}

const isCondition = e => (e.t === 'paren' ? isCondition(e.e) : (e.t === 'un' && e.op === 'not') || (e.t === 'bin' && /^([<>]=?|[=~]=)$/.test(e.op)));
const isNil = e => e.t === 'nil' || (e.t === 'paren' && isNil(e.e));
const isKey = e => e.t === 'num' && Number.isInteger(e.v) && e.v >= 2 ** 24 && e.v < 2 ** 32;

/** How often this block calls a function literal and ends the program right behind it: LPH_CRASH() as the protection writes it. */
function crashes(block) {
  const ends = s => s && ((s.t === 'call' && dotted(s.e.f) === 'LPH_CRASH') || (s.t === 'while' && s.c.t === 'true' && !s.b.length));
  return block.filter((s, i) => s.t === 'call' && s.e.t === 'call' && s.e.f.t === 'func' && ends(block[i + 1])).length;
}

function score(src) {
  const out = { bytes: src.length, lines: src.split('\n').length, parses: true };
  let ast;
  try { ast = parse(src); } catch (e) { return { ...out, parses: false, error: String(e.message).slice(0, 120) }; }
  const c = { functions: 0, statements: 0, locals: 0, generic: 0, hoisted: 0, unresolved: 0, dispatchers: 0, gotos: 0, lowlevel: 0, probes: 0, residue: 0, deep: 0, constIfs: 0, maxDepth: 0 };
  const STAT = new Set(['local', 'localfunc', 'assign', 'compound', 'call', 'do', 'while', 'repeat', 'if', 'fornum', 'forin', 'return', 'break', 'continue', 'goto']);
  const bind = (b, novalue) => { if (!b || !b.name || b.name === '_') return; c.locals++; if (GENERIC.test(b.name)) c.generic++; if (novalue) c.hoisted++; };
  walk(ast.main || ast, (n, depth) => {
    if (STAT.has(n.t) && !(n.t === 'call' && !n.e)) { c.statements++; if (depth > 8) c.deep++; if (depth > c.maxDepth) c.maxDepth = depth; }
    for (const x of [n, ...(n.t === 'if' ? n.cl : [])]) for (const key of ['b', 'body', 'els']) if (Array.isArray(x[key])) c.residue += crashes(x[key]);
    switch (n.t) {
      case 'global': if (VM_OBJECT.test(n.v)) c.residue++; break;
      case 'bin': if (/^[=~]=$/.test(n.op) && ((n.l.t === 'nil' && isCondition(n.r)) || (n.r.t === 'nil' && isCondition(n.l)))) c.residue++; break;
      case 'func': c.functions++; n.params.forEach(b => bind(b)); break;
      case 'local': n.vs.forEach((b, i) => bind(b, !n.r.length || (n.r.length === n.vs.length && n.r[i].t === 'nil'))); break;
      case 'localfunc': bind(n.b); break;
      case 'fornum': bind(n.v); break;
      case 'forin': n.vs.forEach(b => bind(b)); break;
      case 'while': case 'repeat': if (isDispatcher(n)) c.dispatchers++; break;
      case 'goto': c.gotos++; break;
      case 'if': for (const x of n.cl) if (x.c.t === 'true' || x.c.t === 'false') c.constIfs++; break;
      case 'str': if (MARKER.test(n.v)) c.unresolved++; break;
      case 'method': if (PROBE.test(n.name)) c.probes++; if (isNil(n.o)) c.residue++; break;
      case 'index': if (n.k.t === 'str' && PROBE.test(n.k.v)) c.probes++; if (isNil(n.o)) c.residue++; break;
      case 'call':
        if (n.f && isNil(n.f)) c.residue++;
        if (n.f && LOWLEVEL.test(dotted(n.f))) c.lowlevel++;
        if (n.f && dotted(n.f) === 'bit32.bxor' && n.a.some(isKey)) c.residue++;
        break;
    }
  });
  const pct = (a, b) => b ? Math.round(1000 * a / b) / 10 : 0;
  return { ...out, ...c, genericPct: pct(c.generic, c.locals), hoistedPct: pct(c.hoisted, c.locals), deepPct: pct(c.deep, c.statements) };
}

module.exports = { score };

if (require.main === module) {
  const args = process.argv.slice(2);
  const files = args.filter(a => !a.startsWith('--'));
  const cols = ['parses', 'lines', 'functions', 'unresolved', 'dispatchers', 'gotos', 'genericPct', 'hoistedPct', 'lowlevel', 'probes', 'residue', 'deepPct', 'maxDepth'];
  const rows = files.map(f => ({ file: path.basename(f), ...score(fs.readFileSync(f, 'latin1')) }));
  if (args.includes('--json')) console.log(JSON.stringify(rows, null, 1));
  else {
    console.log('file'.padEnd(34), cols.map(x => x.padStart(11)).join(''));
    for (const r of rows) console.log(r.file.slice(0, 33).padEnd(34), cols.map(x => String(r[x] === undefined ? '-' : r[x]).padStart(11)).join(''), r.error || '');
  }
}

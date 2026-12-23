'use strict';
// Prints a function in the working form of the decompiler (lib/dec/code.js), before any pass has changed it:
//   node dev/code.js <program.json> <function id>      the program comes from dev/dump.js --ir
const fs = require('fs');
const { deserialize } = require('../lib/ir/ir');
const { UpvalueMap } = require('../lib/ir/upvalues');
const { lower } = require('../lib/dec/lower');
const { tidy } = require('../lib/dec/cfg');

const variable = x => (x ? `${x.origin || 'x'}_${x.id}` : '_');

function expr(e) {
  const sub = x => (x.t === 'bin' || x.t === 'ifexp' ? `(${expr(x)})` : expr(x));
  switch (e.t) {
    case 'nil': case 'true': case 'false': return e.t;
    case 'num': return String(e.v);
    case 'str': return JSON.stringify(e.v);
    case 'global': return e.v;
    case 'v': return variable(e.x);
    case 'up': return 'u' + e.i;
    case 'index': return `${sub(e.o)}[${expr(e.k)}]`;
    case 'bin': return `${sub(e.l)} ${e.op} ${sub(e.r)}`;
    case 'un': return (e.op === 'not' ? 'not ' : e.op) + sub(e.e);
    case 'ifexp': return `if ${expr(e.c)} then ${expr(e.a)} else ${expr(e.b)}`;
    case 'call': return `${sub(e.f)}(${e.a.map(expr).join(', ')})`;
    case 'method': return `${sub(e.o)}:${e.name}(${e.a.map(expr).join(', ')})`;
    case 'table': return `{${e.it.map(x => (x.k ? `[${expr(x.k)}]=` : '') + expr(x.v)).join(', ')}}`;
    case 'closure': return `closure ${e.fn}(${e.ups.map(u => (u.x ? '&' + variable(u.x) : u.i ? '&u' + u.i : '=' + expr(u.e))).join(', ')})`;
    case 'vararg': return `...[${e.skip}]`;
    case 'arg': return `arg${e.i}`;
    case 'nargs': return `#...[${e.skip}]`;
    case 'many': return variable(e.x) + '*';
    case 'count': return '#' + variable(e.x);
  }
  return `<${e.t}>`;
}

function stmt(s) {
  const list = a => a.map(e => (e ? expr(e) : 'nil')).join(', ');
  switch (s.t) {
    case 'set': return `${variable(s.x)} = ${expr(s.e)}`;
    case 'mset': return `${s.xs.map(variable).join(', ')}${s.open ? ' ' + variable(s.open) + '*' : ''} = ${expr(s.e)}`;
    case 'setup': return `u${s.i} = ${expr(s.e)}`;
    case 'setglobal': return `${s.v} = ${expr(s.e)}`;
    case 'setidx': return `${expr(s.o)}[${expr(s.k)}] = ${expr(s.v)}`;
    case 'setlist': return `${expr(s.o)}[${s.start}..] = ${list(s.vals)}${s.tail ? ', ' + expr(s.tail) : ''}`;
    case 'eval': return expr(s.e);
    case 'close': return `close ${variable(s.x)}`;
    case 'geninit': return `${variable(s.x)} = iterate ${list(s.a)}`;
    case 'gennext': return `${s.xs.map(variable).join(', ')} = next ${expr(s.d)}`;
    case 'forprep': return `prepare ${s.loop.kind} ${list(s.a)}`;
    case 'fornext': return `for ${s.xs.map(variable).join(', ')}`;
    case 'note': return '-- ' + s.s;
  }
  return `<${s.t}>`;
}

function term(t) {
  switch (t.t) {
    case 'goto': return `-> ${t.to.id}`;
    case 'if': return `if ${expr(t.c)} -> ${t.a.id} else ${t.b.id}${t.near ? ` (near ${t[t.near].id})` : ''}`;
    case 'return': return `return ${t.e.map(expr).join(', ')}`;
    case 'for': return `body ${t.body.id} exit ${t.exit.id}`;
  }
  return `<${t.t} ${t.msg || ''}>`;
}

function showCode(f) {
  const out = [`function ${f.id}(${f.params.map(variable).join(', ')}${f.vararg ? ', ...' : ''}) entry ${f.entry && f.entry.id}`];
  for (const b of f.blocks) {
    out.push(`  [${b.id}]${b.pc === null || b.pc === undefined ? '' : ' pc ' + b.pc}  <- ${b.preds.map(p => p.id).join(' ')}`);
    for (const s of b.stmts) out.push('    ' + stmt(s));
    out.push('    ' + term(b.term));
  }
  return out.join('\n');
}

const [file, id] = process.argv.slice(2);
const program = deserialize(fs.readFileSync(file, 'utf8'));
const lowered = lower(program.fns[id], { upvalues: new UpvalueMap(program), isFixedGlobal: () => false }, String(program.main) === id);
tidy(lowered);
console.log(showCode(lowered));

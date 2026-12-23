'use strict';
// Files with more in them than one protected program (lib/vm/parts.js).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Suite } = require('./harness');
const { generate } = require('./vmgen');
const { parse } = require('../lib/lang/parser');
const printer = require('../lib/lang/printer');
const { partsOf, join } = require('../lib/vm/parts');
const { deobfuscate } = require('../lib/pipeline');
const { Host } = require('../lib/verify/host');

const suite = new Suite('parts');
const same = (label, got, wanted) => suite.check(label, got === wanted, `expected ${JSON.stringify(wanted)}, got ${JSON.stringify(got)}`);
const DATA = `"LPH${'x'.repeat(40)}"`; // stands for an encoded program
const HEADER = '-- This file was generated using Luraph Obfuscator v14.2\n';

/** The parts of a source: P for a program, S for other statements, with their text. */
const parts = source => partsOf({ source, ast: parse(source), version: null });
const show = source => parts(source).map(p => (p.protected ? 'P: ' : 'S: ') + p.source.replace(/--[^\n]*/g, '').replace(/LPHx+/g, 'LPH').replace(/\s+/g, ' ').trim()).join(' | ');

suite.test('what belongs together', () => {
  same('one program', show(`${HEADER}return run(${DATA})`), 'P: return run("LPH")');
  same('statements in front', show(`local n = 1 Request = function() n = 2 end\n${HEADER}return run(${DATA})`), 'S: local n = 1 Request = function() n = 2 end | P: return run("LPH")');
  same('a walk through a list in front', show(`function walk(list) local i = 1 while true do local v = list[i] i = i + 1 if not v then break end print(v) end end\n${HEADER}return run(${DATA})`),
    'S: function walk(list) local i = 1 while true do local v = list[i] i = i + 1 if not v then break end print(v) end end | P: return run("LPH")');
  same('two programs', show(`${HEADER}(function() run(${DATA}) end)(...)\n;(function() go(${DATA}) end)(...)`), 'P: (function() run("LPH") end)(...) ; | P: (function() go("LPH") end)(...)');
  same('a loader of several statements', show(`${HEADER}local a = string.char local d = ${DATA} local function f(x) return a(x) end return f(d)`),
    'P: local a = string.char local d = "LPH" local function f(x) return a(x) end return f(d)');
  same('a loader that uses a global', show(`${HEADER}data = ${DATA} return run(data)`), 'P: data = "LPH" return run(data)');
  same('a leftover of the loader', show(`${HEADER}local unused = select return run(${DATA})`), `P: local unused = select return run("LPH")`);
  same('no program', show('local a = 1 print(a) b = 2'), 'P: local a = 1 print(a) b = 2');
});
suite.test('lines and columns of a program stay', () => {
  const source = `key = "a"\n${HEADER}  return run(${DATA})`, [, program] = parts(source);
  same('position', String(program.source.indexOf('return')), String(source.indexOf('return')));
  same('lines', String(program.source.split('\n').length), String(source.split('\n').length));
});
suite.test('programs behind one another', () => {
  const bodies = ['local a = 1 print(a)', 'if x then return 1 end', 'return 2'].map(s => ({ body: parse(s).main.body, isProgram: true }));
  const text = printer.print({ main: { t: 'func', params: [], va: true, body: join(bodies) } }, { dialect: 'luau' }).replace(/\s+/g, ' ').trim();
  same('text', text, 'do local a = 1 print(a) end (function(...) if x then return 1 end end)(...) return 2');
});

/** What the pipeline makes of a source. */
function recover(source) {
  const file = path.join(os.tmpdir(), `deobf-parts-${process.pid}.lua`);
  fs.writeFileSync(file, source, 'latin1');
  try {
    return deobfuscate(file);
  } finally {
    fs.rmSync(file, { force: true });
  }
}

suite.test('a program that cannot be started is a gap next to another one', () => {
  const { source, report } = recover(`${HEADER}(function() run(${DATA}) end)(...)\n;${generate('print("fine")', { style: 'v14', seed: 3, host: 'luau' })}`);
  same('report', `${report.programs} ${report.complete}/${report.functions} ${report.incomplete} ${report.failures.length}`, '2 1/2 1 1');
  suite.check('text', /^error\("devirtualizer: a protected program of this file is missing here/m.test(source) && source.includes('print("fine")'), source);
});
suite.test('a file with two protected programs and a statement in front', () => {
  const first = generate('local t = {} for i = 1, 3 do t[i] = i * 2 end print("first", table.concat(t, " "), key)', { style: 'v14', seed: 3, host: 'luau' });
  const second = generate('local function f(x) if x > 1 then return x * f(x - 1) end return 1 end print("second", f(5))', { style: 'v14', seed: 7, host: 'luau' });
  const at = parse(first).main.body.at(-1).p; // its last statement returns what the program returns, which only the end of a file can do
  const { source, report } = recover(`key = "k" .. 1\n${HEADER}${first.slice(0, at)};${first.slice(at + 'return'.length)}\n;${second}`);
  same('programs', String(report.programs), '2');
  same('functions', `${report.complete}/${report.functions}, ${report.incomplete} incomplete`, '3/3, 0 incomplete');
  const host = new Host({ steps: 1e6 });
  host.run(host.compile(source, 'Script'));
  same('what it prints', host.events.map(e => e.args[0]).join('\n'), 'first 2 4 6 k1\nsecond 120');
});

// Two things that look alike: a statement of its own is taken over as it is, one inside of the loader is said to be there.
suite.test('statements that somebody put in front of a program or into its loader', () => {
  const added = 'loadstring(game:GetObjects("rbxassetid://1")[1]:GetAttribute("code"))()', note = '-- added to the loader of the protected script by somebody, runs before the program:';
  const script = generate('print("first")', { style: 'v14', seed: 3, host: 'luau' }), inside = `(function(...) ${added} ${script} end)(...)`;
  const first = recover(`${HEADER}${added}\n${script}`);
  same('in front', first.source.trim(), `${added}\nprint("first")`);
  same('nothing to say about it', String(first.report.added), 'undefined');
  const second = recover(`${HEADER}return ${inside}`);
  same('in the loader', second.source.trim(), `${note}\n${added}\n\nprint("first")`);
  same('number', String(second.report.added), '1');
  const third = recover(`${HEADER}${inside}\n;${generate('print("second")', { style: 'v14', seed: 7, host: 'luau' })}`);
  same('order with a second program', third.source.replace(/\s+/g, ' ').trim(), `${note} ${added} print("first") print("second")`);
});

// A script can ask whether its loader has run: what the loader has set is a part of the program then.
suite.test('globals that the loader sets and the program reads', () => {
  const script = generate('local mark = getfenv()["!mark"] getfenv()["!mark"] = nil print(mark == loadstring, limit)', { style: 'v14', seed: 3, host: 'luau' });
  const { source } = recover(`${HEADER}return (function(...) getfenv()[("kram!"):reverse()], limit, unused = loadstring, 5, "x" ${script} end)(...)`);
  const [note, ...lines] = source.trim().split('\n');
  same('note', note, '-- the loader of the protected script leaves this for the program:');
  same('statements', lines.slice(0, lines.indexOf('')).sort().join(' '), 'getfenv()["!mark"] = loadstring limit = 5');
});

suite.finish();

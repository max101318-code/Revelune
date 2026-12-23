'use strict';
// The loader finds the main closure of protected scripts for every host, without running the program in it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { load, LoadError, hostsFor } = require('../lib/vm/load');
const { readSource } = require('../lib/vm/source');
const { parse, lex } = require('../lib/lang/parser');
const RT = require('../lib/rt/runtime');
const { generate } = require('./vmgen');
const { Suite } = require('./harness');

const suite = new Suite('load');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'deobf-load-'));
const file = path.join(directory, 'script.lua');
const from = (text, options) => { fs.writeFileSync(file, text, 'latin1'); return load(file, options); };
const equal = (what, value, wanted) => { if (value !== wanted) throw new Error(`${what}: ${value} instead of ${wanted}`); };
const fails = (text, pattern) => {
  try { from(text); } catch (e) {
    if (!(e instanceof LoadError)) throw e;
    if (!pattern.test(e.message)) throw new Error(`unexpected message: ${e.message}`);
    return;
  }
  throw new Error('there should have been an error');
};

const SOURCE = 'print("program", ...) return 42';
const quoted = text => `"${text.replace(/[\\\\"\n]/g, c => (c === '\n' ? '\\n' : '\\' + c))}"`;
const PROFILE = { luau: 'roblox', luajit: 'luajit', lua51: 'lua51', lua54: 'lua54', fivem: 'fivem' };

for (const style of ['v14', 'classic']) {
  for (const host of Object.keys(PROFILE)) {
    for (let seed = 1; seed <= 8; seed++) {
      suite.test(`${style} for ${host}, seed ${seed}`, () => {
        const r = from(generate(SOURCE, { style, host, seed }), { profile: PROFILE[host] });
        if (!r.main) throw new Error('no main closure');
        const rt = RT.runtimeOf(r.globals), out = [];
        rt.output = text => out.push(text);
        equal('result', RT.tostr(r.main('a', 'b')[0]), '42');
        equal('output', out.join('').trim(), 'program\ta\tb');
      });
    }
  }
}

suite.test('the host is found by its grammar', () => {
  const hosts = text => hostsFor(parse(text)).join(' ');
  equal('no hint', hosts('local a = 1'), 'roblox luajit fivem lua54 lua51');
  equal('continue', hosts('while x do continue end'), 'roblox');
  equal('operators', hosts('return a ~ b, a << 2'), 'fivem lua54');
  equal('goto', hosts('goto e ::e::'), 'luajit fivem lua54');
  equal('Luau script', from(generate(SOURCE, { style: 'v14', host: 'luau', seed: 3 })).profile, 'roblox');
});

// Luraph puts a backslash in front of any letter when it writes for Lua 5.1, which reads "__inde\\x" as the name it is.
suite.test('letters behind a backslash, as in Lua 5.1', () => {
  const plain = generate(SOURCE, { style: 'v14', host: 'lua51', seed: 1 }), tokens = lex(plain);
  const script = tokens.map(({ k, p }, i) => {
    const text = plain.slice(p, i + 1 < tokens.length ? tokens[i + 1].p : plain.length);
    return k === 'str' && /^["']\w+["']/.test(text) ? text.replace(/[^\Wabfnrtv\d]/g, '\\$&') : text;
  }).join('');
  const old = `${script.slice(0, script.indexOf('return'))}local name = 'inde\\x', '\\up' ${script.slice(script.indexOf('return'))}`;
  for (const [what, text] of [['a program', old], ['statements in front of it', `print('\\xx')\n${old}`]]) {
    const r = from(text);
    RT.runtimeOf(r.globals).output = () => {};
    equal(`${what}, host`, r.profile, 'lua51');
    equal(`${what}, result`, RT.tostr(r.main('a', 'b')[0]), '42');
  }
  fails(`local = 5\n${old}`, /^syntax error in line 1: .* near '='/);
  // the program may still be one for Roblox, and is compared there
  equal('on another host', from(old, { profile: 'roblox' }).profile, 'roblox');
  fails(`local a = b & c while a do continue end ${old}`, /^no host can load the script/);
});

// The text around it only unpacks and runs on every host. An interpreter that computes with `bit.bxor` on a host without it stays full of unknown values.
suite.test('the host of an interpreter that comes out of loadstring', () => {
  for (const host of ['luajit', 'luau', 'fivem']) {
    for (let seed = 1; seed <= 6; seed++) {
      const r = from(generate(SOURCE, { style: 'v14', host, seed, features: { stage: true } }));
      equal(`stages, ${host}, seed ${seed}`, r.stages.length, 1);
      equal(`${host}, seed ${seed}`, r.profile, PROFILE[host]);
    }
  }
  // v7 - v9 only ask whether the library is there
  const asks = 'local xor if bit and bit.bxor then xor = bit.bxor else xor = function(a, b) return a + b end end ' + generate(SOURCE, { style: 'v14', host: 'luau', seed: 1, features: { stage: false } });
  equal('a library that may be missing', from(`loadstring(${quoted(asks)})(...)`).profile, 'roblox');
});

// Nobody can tell what it loads, but the program is there.
suite.test('a statement that somebody put into the loader', () => {
  const added = 'do loadstring(game:GetObjects("rbxassetid://1")[1]:GetAttribute("code"))() end\n', script = generate(SOURCE, { style: 'v14', host: 'luau', seed: 2 });
  const r = from(added + script);
  RT.runtimeOf(r.globals).output = () => {};
  equal('statements', r.added.map(s => s.t).join(), 'call');
  equal('result', RT.tostr(r.main('a', 'b')[0]), '42');
  equal('a statement the mock host has an answer for', from('loadstring(game:HttpGet("https://example.com/"))()\n' + script).added.length, 1);
  const parts = from('run = loadstring\nrun(game:HttpGet("https://example.com/"))()\n' + script).added;
  equal('in two parts', parts.map(s => s.t).join(), 'assign,call');
  equal('without such a statement', from(script).added, undefined);
  fails('local key = game:GetObjects("rbxassetid://1")[1].Name:rep(3) assert(key == 1)\n' + script, /could not be started/); // the loader needs the value
});

// Not every file with the header of Luraph has its VM: this one carries the text as hex digits and spells the name of loadstring in pieces.
suite.test('a script that is only packed', () => {
  const source = 'print("packed, not protected") '.repeat(10), hex = Buffer.from(source).toString('hex');
  const script = call => `-- This file was generated using Luraph Obfuscator v13.5.6
    local function text(s) return (s:gsub("..", function(d) return string.char(tonumber(d, 16)) end)) end
    local data = string.sub("LPH<${hex}", 5) ${call}`;
  equal('text', from(script('getfenv()[text("6c6f6164") .. "string"](text(data), true)()')).plain, source);
  fails(script('getfenv()[text("7072696e") .. "t"](data) error("nothing loaded")'), /no known kind of interpreter/);
});

// A protection that finds something wrong with the engine never comes back.
suite.test('a script that uses the engine before its program exists', () => {
  const test = 'if not pcall(function() return game.Players.ClassName end) then while true do end end\n';
  const r = from(test + generate(SOURCE, { style: 'v14', host: 'luau', seed: 2 }), { limits: { ms: 5000 } });
  RT.runtimeOf(r.globals).output = () => {};
  equal('result', RT.tostr(r.main('a', 'b')[0]), '42');
  equal('game in the world of the evaluator', r.globals.game, undefined);
});
suite.test('a script that only looks whether there is an engine', () => {
  const test = 'if typeof(game) ~= "Instance" or type(game) ~= "userdata" or not workspace then while true do end end\n';
  const r = from(test + generate(SOURCE, { style: 'v14', host: 'luau', seed: 2 }), { limits: { ms: 5000 } });
  equal('game in the world of the evaluator', r.globals.game, undefined);
});

// The protection derives its keys from such answers: a field too few and it decrypts garbage without end.
suite.test('what a host tells about its own functions', () => {
  const FIELDS = ['source', 'short_src', 'what', 'linedefined', 'lastlinedefined', 'currentline', 'namewhat', 'nups', 'nparams', 'isvararg', 'istailcall'];
  const ask = (profile, code) => new RT.Runtime(profile).load(code)().map(v => RT.tostr(v)).join(' ');
  const facts = `local i = debug.getinfo(getmetatable) return ${FIELDS.map(f => 'i.' + f).join(', ')}`;
  equal('5.1', ask('lua51', facts), '=[C] [C] C -1 -1 -1  0 nil nil nil');
  equal('LuaJIT', ask('luajit', facts), '=[C] [C] C -1 -1 -1  0 0 true nil');
  equal('5.4', ask('lua54', facts), '=[C] [C] C -1 -1 -1  0 0 true false');
  const own = 'local u = 1 local function f(a, b, ...) return u end local i = debug.getinfo(f, "u") return i.nups, i.nparams, i.isvararg, i.source';
  equal('only what was asked for', ask('luajit', own), '1 2 true nil');
  equal('invalid option', ask('lua51', 'return pcall(debug.getinfo, print, "x")').replace(/^false .*\(/, '('), '(invalid option)');
});

// The comment in the first line proves nothing: some people cut it off, others put it in front of anything. The encrypted program does.
const HEADER = '-- This file was protected using Luraph Obfuscator v14.3 [https://lura.ph/]\n';
const NOT_LURAPH = /^this script is not protected with Luraph$/;
const ONLY_HEADER = /^this script is not protected with Luraph, although its header says so \(or its encrypted program is missing or damaged\)$/;
suite.test('scripts of other protectors', () => {
  for (const [style, seed] of [['v14', 2], ['v14', 5], ['classic', 1], ['classic', 4]]) {
    const script = generate(SOURCE, { style, host: 'luau', seed }), other = script.replace(/LPH/g, 'XYZ');
    equal(`${style}, seed ${seed}`, Boolean(from(script).main), true);
    fails(other, NOT_LURAPH); // an interpreter that could be evaluated all the same
    fails(HEADER + other, ONLY_HEADER);
    fails(`loadstring(${quoted(other)})(...)`, NOT_LURAPH);
  }
  fails(`while true do end ${generate(SOURCE, { style: 'v14', host: 'luau', seed: 2 }).replace(/LPH/g, 'XYZ')}`, NOT_LURAPH); // without running it
  fails(HEADER + 'error("must not run")', ONLY_HEADER);
  fails('getgenv()["LPH_JIT"] = function(f) return f end print(LPH_ENCSTR("text"))', NOT_LURAPH); // not protected yet
});
suite.test('names of other protectors', () => {
  const text = 'This file was obfuscated using PSU Obfuscator 4.0.A | https://www.psu.dev/', numbers = '"\\072\\101\\108"';
  const scripts = {
    'IronBrew 2': ['return run("LOL!043Q00030A3Q006C6F61", getfenv(), ...)',
      'local a=string.byte;local b=string.char;local c=string.sub;local d=table.concat;local e=table.insert;local f=math.ldexp;local g=getfenv'],
    'MoonSec V2': ["_x, Protected_by_MoonSecV2, Discord = 'discord'", 'local n = -#"psu 60fps, luraph 5fps, MoonSec V3" _msec = 1'],
    'MoonSec V3': ['([[This file was protected with MoonSec V3]]):gsub(".+", (function(a) x = a; end))'],
    PSU: [`local v = "${text}"`, `local v, n = "${text}", #"Luraph v12.6 has been released! IronBrew, Synapse Xen"`],
    'Synapse Xen': ['local SynapseXen_iIil = select'],
    'LuaObfuscator.com': ['--[[ obfuscated with LuaObfuscator.com ]] return run("LOL!043Q00030A3Q006C6F61")'],
    WeAreDevs: [`--[[ v1.0.0 https://wearedevs.net/obfuscator ]] return(function(...)local a={${numbers}}end)(...)`],
    Prometheus: [`return(function(...)local a={${numbers};${numbers}}end)(...)`, `return(function(...)local a={"",${numbers}}end)(...)`],
    'LuaShield 2.1': ['-- Protected with LuaShield 2.1.\nprint(1)'],
  };
  for (const [name, list] of Object.entries(scripts)) {
    for (const script of list) {
      const message = `this script is protected with ${name}, not with Luraph`;
      for (const line of [script, HEADER + script]) {
        try { from(line); } catch (e) { equal(line, e.message, message); continue; }
        throw new Error(`no error: ${line}`);
      }
    }
  }
  const mentions = `local note = "obfuscated using PSU Obfuscator 4.0.A" ${generate(SOURCE, { style: 'v14', host: 'luau', seed: 2 })}`;
  equal('a program of Luraph is there', Boolean(from(mentions).main), true);
});

suite.test('damaged files', () => {
  fails('return (function(...) local a = {', /^the file is incomplete: it ends in line 1, /);
  fails('local a = 1\nlocal = 5', /^syntax error in line 2/);
  const script = generate(SOURCE, { style: 'v14', host: 'luau', seed: 2 }), [data] = script.match(/"LPH(?:\\[^]|[^"\\])*"/);
  fails(script.replace(data, () => '"LPH:"'), /could not be started: .*no long text that could be the encrypted program/);
  fails(HEADER + script.replace(data, () => '""'), ONLY_HEADER);
  fails(script.replace(data, () => `"${'LPH:'.padEnd(300, 'x')}"`), /could not be started: (?!.*no long text)/);
});

// What copying does to a script: no host loads it any more, but nothing of it is missing.
suite.test('files that were damaged on their way', () => {
  const head = '-- This file was protected using Luraph Obfuscator v14.2 [https://lura.ph/]', body = generate(SOURCE, { style: 'v14', host: 'luau', seed: 4 }).trim();
  const read = text => {
    fs.writeFileSync(file, text, 'latin1');
    const { source, repaired, version } = readSource(file);
    equal('version', version, '14.2');
    RT.runtimeOf(from(text).globals).output = () => {};
    return `${repaired}: ${source === `${head}\n\n${body}`}`;
  };
  const script = `${head}\n\n${body}`;
  equal('nothing wrong', read(script), 'null: true');
  equal('one line', read(`${head} ${body}`), 'the line breaks behind its header were gone, so all of it was a comment: true');
  for (const [what, added, line, quote] of [['a sign', '%', 0, '"%"'], ['a word', '\n   end \n', 1, '"end"'], ['bytes', '\x1bLuaPfunction: 0xe326return({a = 1})()', 0, '"\\u001bLuaPfunction: 0xe326return({a = 1})()"']]) {
    const { source, repaired } = (read(`${script};${added}`), readSource(file));
    equal(what, source, `${script};${added.slice(0, added.search(/[^\s]/))}`);
    equal(what, repaired, `behind the end of the script, in line ${line + script.split('\n').length}, stood something that no host can load: ${quote}`);
  }
  equal('JSON', read(JSON.stringify({ code: script, other: 'print("hello")', list: [1, null] })), 'the script stood inside of a JSON text: true');
  equal('a JSON text', read(` ${JSON.stringify(script)}\n`), 'the script stood inside of a JSON text: true');
  fails(`${head} ${body.replace(/"/, '')}`, /^the file is damaged: the line breaks behind its header .*, and parts of the script are missing \(/);
  fails(`return 5 % local x = "LPH!abc"`, /^syntax error in line 1/);
  fails(JSON.stringify([script, script]), /^syntax error in line 1/);
  fails(`${script.slice(0, -40)} 0b`, /^the file is incomplete: it ends in line \d+, in the middle of a statement$/);
});

// The value of a variable in the place of its name: Luraph forgets the parentheses it needs in front of a method.
suite.test('methods of texts without parentheses', () => {
  const read = text => {
    fs.writeFileSync(file, text, 'latin1');
    const { source, corrected } = readSource(file);
    parse(source);
    return `${corrected}: ${source}`;
  };
  equal('values', read('return "ab":upper(), "a" .. [[b]]:rep(2), #"c" --[[ ]] :lower()'), '3: return ("ab"):upper(), "a" .. ([[b]]):rep(2), #("c" --[[ ]] ):lower()');
  equal('a statement', read('f();"ab":gsub(".", f)'), '1: f();("ab"):gsub(".", f)');
  equal('arguments of a call', read('return f"ab":upper(), f("ab")"cd":upper(), "ef":len()'), '1: return f"ab":upper(), f("ab")"cd":upper(), ("ef"):len()');
  equal('nothing to correct', read('return ("ab"):upper(), f"ab":upper()'), '0: return ("ab"):upper(), f"ab":upper()');
  fails('local a = "ab":upper()\nlocal = 5', /^syntax error in line 1: unexpected symbol near ':'/);
});

suite.test('interpreters that are not recognised', () => {
  fails(`-- Luraph v5.1\nlocal function run(data) return #data end return run("LPH!${'0'.repeat(2000)}")`, /no known kind of interpreter/);
});

suite.test('ordinary scripts', () => fails('print("hello")', NOT_LURAPH));

fs.rmSync(directory, { recursive: true });
suite.finish();

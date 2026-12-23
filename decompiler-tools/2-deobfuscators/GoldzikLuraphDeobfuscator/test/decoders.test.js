'use strict';
// Strings the author of a script encrypted before it was protected (lib/dec/cleanup/decoders.js, lookups.js).
const { Suite } = require('./harness');
const { parse } = require('../lib/lang/parser');
const printer = require('../lib/lang/printer');
const { decodeStrings, isReadable } = require('../lib/dec/cleanup/decoders');
const { decodeLookups } = require('../lib/dec/cleanup/lookups');

const suite = new Suite('decoders');
const HOSTS = { luau: ['luau', 'roblox', 'bit32'], luajit: ['luajit', 'luajit', 'bit'] };

function run(source, host = 'luau', decode = decodeStrings) {
  const [dialect, profile] = HOSTS[host], ast = parse(source, { dialect });
  const counts = decode(ast.main, { dialect, profile });
  return { ...counts, text: printer.print(ast, { dialect }).replace(/\s+/g, ' ').trim() };
}
const same = (label, got, wanted) => suite.check(label, got === wanted, `expected ${JSON.stringify(wanted)}, got ${JSON.stringify(got)}`);

const secret = (text, key) => `"${[...text].map((c, i) => '\\' + String(c.charCodeAt(0) ^ key.charCodeAt((i + 1) % key.length)).padStart(3, '0')).join('')}", "${key}"`;
const decoder = library => `
  local char, xor = string.char, ${library}.bxor
  local function decode(text, key)
    local parts = {}
    for i = 1, #text do
      table.insert(parts, char(xor(text:byte(i), string.byte(key, i % #key + 1)) % 256))
    end
    return table.concat(parts)
  end`;

for (const [host, [, , library]] of Object.entries(HOSTS)) {
  suite.test(`calls become texts, the function goes (${host})`, () => {
    const r = run(`${decoder(library)}\nprint(decode(${secret('Hello', 'k3y')}), { [decode(${secret('Owner', 'zz')})] = 1 })`, host);
    same('text', r.text, `local char, xor = string.char, ${library}.bxor print("Hello", { Owner = 1 })`);
    same('counts', `${r.strings} ${r.functions}`, '2 1');
  });
}
suite.test('layers', () => {
  const inner = secret('ab', 'xy').split(', ')[0], outer = inner.match(/\d+/g).map(n => '\\' + String(Number(n) + 128)).join('');
  const r = run(`local function low(t) return (t:gsub(".", function(c) return string.char(c:byte() - 128) end)) end ${decoder('bit32')}
    print(decode(low("${outer}"), "xy"))`);
  suite.check('text', r.text.includes('print("ab")') || r.strings === 0, r.text);
});
suite.test('a function that is still needed stays', () => {
  const r = run(`${decoder('bit32')}\nprint(decode(${secret('Hello', 'k3y')}), decode(x, "k"))`);
  suite.check('text', r.text.includes('print("Hello", decode(x, "k"))') && r.text.includes('local function decode'), r.text);
});

const untouched = (label, source) => suite.test(label, () => same(label, `${run(source).strings}`, '0'));
untouched('readable constants', 'local function double(s) return s .. s end print(double("ab"), double("cd"))');
untouched('a variable around the function changes', `local n = 0 local function f(s) n = n + 1 return s:gsub("\\1", tostring(n)) end print(f("\\1\\2"))`);
untouched('a global that is not from a library', 'local function f(s) return s:sub(2) .. name end print(f("\\1Hello"))');
untouched('results differ from run to run', 'local function f(s) return s:sub(2) .. math.random(9) end print(f("\\1Hello"))');
untouched('a library function the script replaces', 'string.sub = other local function f(s) return string.sub(s, 2) end print(f("\\1Hello"))');
untouched('a method of strings the script replaces', 'local lib = string lib[k] = other local function f(s) return s:sub(2) end print(f("\\1Hello"))');
untouched('a library function that is hooked', 'hookfunction(string.sub, other) local function f(s) return s:sub(2) end print(f("\\1Hello"))');
untouched('an endless loop', 'local function f(s) while true do end end print(f("\\1Hello"))');
untouched('binary data stays what it is', 'local function f(s) return s:reverse() end print(f("\\1\\2\\3"))');
untouched('more than one result', 'local function f(s) return s:sub(2), 1 end print(f("\\1Hello"))');
untouched('a call as a statement', 'local function f(s) return s:sub(2) end f("\\1Hello")');
suite.test('what counts as readable', () => {
  suite.check('text', isReadable('two\nlines \xc5\xbc') && !isReadable('\x01') && !isReadable('\xff'));
});

// Texts kept in a table under their seed; the generator and the shuffled alphabet are variables around the function.
const next = state => (state * 5 + 1) % 4096;
const hidden = (text, seed) => {
  let state = seed;
  return `"${[...text].map(c => {
    state = next(state);
    return '\\' + String((c.charCodeAt(0) - state % 256 + 256) % 256).padStart(3, '0');
  }).join('')}", ${seed}`;
};
const cache = (more = '') => `
  local floor, state, letters, rest = math.floor, 0, {}, {}
  for i = 1, 256 do rest[i] = i end
  repeat
    local n = table.remove(rest, math.random(1, #rest))
    letters[n] = string.char(n - 1)
  until #rest == 0
  local function step() state = floor((state * 5 + 1) % 4096) return state end
  local texts = {}
  local list = texts
  local function decode(text, seed)
    if not texts[seed] then
      state = seed
      texts[seed] = ""
      for i = 1, #text do texts[seed] = texts[seed] .. letters[(string.byte(text, i) + step()) % 256 + 1] end
    end
    return seed
  end ${more}`;
const lookup = (source, host) => run(source, host, decodeLookups);

for (const host of Object.keys(HOSTS)) {
  suite.test(`lookups become texts, everything that made them goes (${host})`, () => {
    const r = lookup(`local a = 1 ${cache()}\nprint(list[decode(${hidden('Hello', 77)})], a, function() return x[list[decode(${hidden('Name', 1234)})]] end)`, host);
    same('text', r.text, 'local a = 1 print("Hello", a, function() return x.Name end)');
    same('counts', `${r.strings} ${r.functions}`, '2 1');
  });
}
suite.test('a script that starts the random numbers itself draws as many of them as before', () => {
  const r = lookup(`math.randomseed(7) ${cache()}\nprint(list[decode(${hidden('Hello', 77)})], math.random(9))`);
  suite.check('text', r.text.includes('print("Hello", math.random(9))') && r.text.includes('math.random(1, #rest)'), r.text);
});
const kept = (label, source) => suite.test(label, () => same(label, `${lookup(source).strings}`, '0'));
kept('the state is used by the script', `${cache()}\nprint(list[decode(${hidden('Hello', 77)})], state)`);
kept('the script changes the table', `${cache()}\nif x then list[77] = "other" end print(list[decode(${hidden('Hello', 77)})])`);
kept('the alphabet comes from the script', `${cache('letters[73] = name')}\nprint(list[decode(${hidden('Hello', 77)})])`);
kept('a lookup before the decoder is complete', `${cache(`print(list[decode(${hidden('Hello', 77)})]) state = 5`)}\nprint(list[decode(${hidden('Name', 99)})])`);
kept('the text depends on chance', `${cache('letters[73] = string.char(math.random(65, 90), math.random(65, 90), math.random(65, 90))')}\nprint(list[decode(${hidden('Hello', 77)})])`);
kept('a lookup with an unknown key may leave anything in the table', `${cache()}\nprint(list[decode(${hidden('Hello', 77)})], list[decode(x, 5)])`);
kept('the decoder is handed on', `${cache()}\nprint(list[decode(${hidden('Hello', 77)})]) register(decode)`);

suite.finish();

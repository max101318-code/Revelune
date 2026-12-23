'use strict';
// lib/verify/fuzz.js: finds planted errors, finds nothing in correct code, and gets into branches that need a particular value.
const { Suite } = require('./harness');
const { compile } = require('./minicompiler');
const { fuzzFunctions, fuzzScript } = require('../lib/verify/fuzz');
const { decompile } = require('../lib/dec');
const printer = require('../lib/lang/printer');

const SCRIPT = `
local total, seen = 0, {}
local function add(item, scale)
  if not item then return nil, "nothing" end
  local price = item.price
  if type(price) == "number" and price > 0 then
    total = total + price * (scale or 1)
    seen[#seen + 1] = item
  elseif price == "free" then
    seen.free = true
  else
    warn("no price", price)
  end
  return total, #seen
end
local shop = game:GetService("Shop")
shop.Added:Connect(function(item) add(item, shop.Scale) end)
if game.PlaceId == 6284583030 then
  print("the right place", add(shop.First))
else
  add({ price = 3 }, 2)
end
print(total)
`;

const suite = new Suite('fuzz');
const print = ast => (printer.print ? printer.print(ast) : printer.make().blk((ast.main || ast).body));
const program = compile(SCRIPT, { seed: 1, style: { greater: 'keep' } });
const toSource = p => print(decompile(p, { dialect: 'luau' }));
const wrong = results => results.filter(r => r.mismatch).map(r => `${r.fn}: ${r.mismatch.expected} / ${r.mismatch.got}`);

suite.test('correct functions pass', () => {
  const results = fuzzFunctions(program, toSource);
  suite.check('both functions are tried', results.length === 2, `${results.length}`);
  suite.check('no difference', wrong(results).length === 0, wrong(results).join('; '));
  for (const r of results) suite.check(`every block of ${r.fn} is entered`, r.covered === r.blocks, `${r.covered} of ${r.blocks}`);
});

// A VM counts in steps of its own and may make engine constants at another time; both is no difference.
suite.test('loops with made-up bounds and constants of the engine', () => {
  const loops = compile(`
    local function sum(list, first, last, name)
      local total = 0
      for i = first, last do total = total + #list[i] end
      return name .. total
    end
    local function move(part, tweens, color)
      local info, goal = TweenInfo.new(0.2), { Color = color(1, 2, 3) }
      tweens:Create(part, info, goal):Play()
    end
    return sum, move`, { seed: 2 });
  const late = text => text.replace(/(\w+:Create\(.*)\b(\w+\(1, 2, 3\))/, 'local color = $2 $1color');
  const results = fuzzFunctions(loops, p => late(toSource(p)));
  suite.check('the constant comes later', /color = \w+\(1, 2, 3\) \w+:Create\(\w+, TweenInfo/.test(late(toSource(loops))), late(toSource(loops)));
  suite.check('no difference', wrong(results).length === 0, wrong(results).join('; '));
});

// Worlds in which nearly nothing is what the code expects: both sides fail, but may name another reason for it.
suite.test('a wrong start of a loop, missing elements and constructors that are no functions', () => {
  const odd = compile(`
    local function count(first)
      local n = 0
      for i = first, 3 do n = n + i end
      return n
    end
    local function visit(list) for _, item in list:GetItems() do item:Check() end end
    local function move(part, size)
      part.Info = TweenInfo.new(size)
      part.Size = UDim2.new(0, size, 0, size)
    end
    return count, visit, move`, { seed: 6, style: { numfor: 'pre', genfor: 'gen' } });
  const otherOrder = text => text.replace(/([\w.]+ = TweenInfo\.new\(\w+\))/, 'local size = UDim2.new(0, 0, 0, 0) $1');
  suite.check('a constructor comes earlier', otherOrder(toSource(odd)) !== toSource(odd), toSource(odd));
  const results = [1, 101, 201, 301].flatMap(first => fuzzFunctions(odd, p => otherOrder(toSource(p)), { first, seeds: 40, patience: 1e9 }));
  suite.check('no difference', wrong(results).length === 0, wrong(results).join('; '));
});

suite.test('variables of a function that kept its syntax tree', () => {
  const outside = compile('local function visit(list, method) return list, method end return visit', { seed: 7 });
  const [visit] = Object.values(outside.fns).filter(f => String(f.id) !== String(outside.main));
  const local = b => ({ t: 'local_', b }), call = { t: 'call', f: { t: 'index', o: local(3), k: local(1) }, a: [local(3)] };
  const loop = { t: 'forin', vs: [2, 3], ex: [{ t: 'global', v: 'next' }, local(0)], body: [{ t: 'call', e: call }] };
  Object.assign(visit, { blocks: {}, entry: null, tree: { params: [0, 1], va: false, vars: ['list', 'method', '_', 'item'], writes: [], body: [loop] } });
  const results = fuzzFunctions(outside, toSource);
  suite.check('no difference', results.length === 1 && wrong(results).length === 0, wrong(results).join('; '));
});

suite.test('library functions get made-up objects', () => {
  const made = compile(`
    local function wrap(item, class)
      local object = setmetatable(item, { __index = class })
      return object == item, #object, rawget(object, "name")
    end
    local function environment(f) getfenv(f) end
    return wrap, environment`, { seed: 3 });
  const results = fuzzFunctions(made, toSource, { first: 5 }); // in world 10 getfenv took the object for a level
  suite.check('no difference', results.length === 2 && wrong(results).length === 0, wrong(results).join('; '));
});

suite.test('a time limit is shared by all functions', () => {
  const never = name => `local function ${name}(x) if x ~= x and x == 1 then print(x) end return x end`; // no world gets into the branch
  const endless = compile(`${never('first')} ${never('second')} return first, second`, { seed: 4 });
  const results = fuzzFunctions(endless, toSource, { ms: 600, seeds: 1e5, patience: 1e5 });
  suite.check('each one gets its turn', results.length === 2 && results.every(r => r.seeds > 0 && r.seeds < 1e5), results.map(r => `${r.fn} ${r.seeds}`).join(', '));
});

suite.test('planted errors are found', () => {
  const plant = (what, from, to) => {
    const results = fuzzFunctions(program, p => {
      const text = toSource(p);
      return text.includes(from) ? text.replace(from, to) : text;
    });
    suite.check(what, wrong(results).length === 1, wrong(results).join('; ') || 'nothing found');
  };
  plant('other constant', '"free"', '"fre"');
  plant('other comparison', ' > 0', ' >= 0');
  plant('other effect', 'warn(', 'print(');
  const syntax = fuzzFunctions(program, () => 'local = 1');
  suite.check('text with syntax errors', wrong(syntax).length === 2, wrong(syntax).join('; '));
});

suite.test('whole script', () => {
  const same = fuzzScript(program, SCRIPT, { seeds: 60 });
  suite.check('no difference', !same.mismatch, JSON.stringify(same.mismatch));
  suite.check('branches of the main script are taken', same.covered > 0.9 * same.blocks, `${same.covered} of ${same.blocks}`);
  const other = fuzzScript(program, SCRIPT.replace('"the right place"', '"another place"'), { seeds: 60 });
  suite.check('the branch behind the place id is compared', other.mismatch && other.mismatch.expected.includes('another place'), JSON.stringify(other.mismatch));
});

// The loader unpacks its script with a library that a made-up world must not invent, and errors name a chunk of its own.
suite.test('script behind a loader', () => {
  const key = 90, packed = [...SCRIPT].map(c => `\\${c.charCodeAt(0) ^ key}`).join('');
  const loader = `
    local xor = bit and bit.bxor or function(a, b)
      local sum, digit = 0, 1
      while a + b > 0 do
        if a % 2 ~= b % 2 then sum = sum + digit end
        a, b, digit = math.floor(a / 2), math.floor(b / 2), digit * 2
      end
      return sum
    end
    local text = string.gsub("${packed}", ".", function(c) return string.char(xor(string.byte(c), ${key})) end)
    return loadstring(text)(...)`;
  const same = fuzzScript(program, loader, { seeds: 60 });
  suite.check('no difference', !same.mismatch, JSON.stringify(same.mismatch));
  suite.check('branches of the script are taken', same.covered > 0.9 * same.blocks, `${same.covered} of ${same.blocks}`);
});

suite.finish();

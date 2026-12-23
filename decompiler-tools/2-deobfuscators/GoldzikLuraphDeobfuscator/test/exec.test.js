'use strict';
// Details of the verification hosts' executor (lib/verify/exec.js, codegen.js, std/*) in which it once differed from Luau.
const { Suite } = require('./harness');
const { Host } = require('../lib/verify/host');
const { Restart } = require('../lib/verify/exec');
const { createHost } = require('../lib/verify/hosts');

/** Everything a script prints, and the error it ends with. `plain`: on ordinary JS functions instead of generators, where possible. */
function run(source, plain = false, dialect = 'luau') {
  const host = new Host({ steps: 1e6, plain });
  host.dialect = dialect;
  host.run(host.compile(source, 'Script'));
  return host.events.map(e => (e.kind === 'print' ? e.args[0] : `${e.kind}: ${e.args[0]}`)).join('\n');
}

const suite = new Suite('exec');
const expect = (label, source, wanted, dialect) => suite.test(label, () => {
  for (const plain of [false, true]) {
    const got = run(source, plain, dialect);
    suite.check(label, got === wanted, `expected ${JSON.stringify(wanted)}, got ${JSON.stringify(got)}${plain ? ' without generators' : ''}`);
  }
});

suite.test('guessed comparisons agree with each other in every world', () => {
  for (let world = 0; world < 4; world++) {
    const host = createHost('luajit', { world });
    host.run(host.compile(`for i = 1, 20 do
      local a, b = Thing["n" .. i], i % 2 == 0 and 5 or Other["n" .. i]
      if (a < b) == (a >= b) or (a < b) ~= (b > a) or (a == b) ~= (b == a) or (a == b) == (a ~= b) then print("contradiction", i) end
      if (a == 5) ~= (5 == a) or (a == "x") == (a ~= "x") then print("constant", i) end
    end`, 'Script'));
    const events = host.events.filter(e => e.kind !== 'read');
    suite.check(`world ${world}`, events.length === 0, events.slice(0, 3).map(e => e.args[0]).join(', '));
  }
});
expect('next after the last key was removed', `
  local t = { a = 1 }
  for k in next, t do t[k] = nil end
  print(next(t))`, 'nil');
expect('next with a key that never existed', 'print(pcall(next, {}, "x"))', "false invalid key to 'next'");
expect('a missing method is noticed behind the arguments', `
  local t = {}
  print(pcall(function() t:method(print("argument")) end))`,
"argument\nfalse Script:3: attempt to call missing method 'method' of table");
expect('the condition of a loop with labels sees the locals of its body', `
  local n = 0
  repeat
    local done
    ::again::
    n = n + 1
    if n < 3 then goto again end
    done = n > 4
  until done
  print(n)`, '5', 'luajit');
expect('getfenv inside of a __call metamethod', `
  local t = setmetatable({}, { __call = function(self, x) return getfenv(1) == getfenv(0), x end })
  print(t(5))`, 'true 5');
expect('tables look the same however they were filled', `
  local a, b = { nil, nil, 3 }, {}
  b[3] = 3
  print(#a == 3, #b == 0)
  error(a)`, 'true true\nerror: {[3] = 3}');
expect('until sees the locals of a body with labels', `
  local n = 0
  repeat
    n = n + 1
    local x = n * 2
    if n % 2 == 1 then goto skip end
    print(x)
    ::skip::
  until x >= 8`, '4\n8');
expect('threads, errors and iterators', `
  local function add(a, b) return a + b end
  local function total(t) local n = 0 for _, v in ipairs(t) do n = add(n, v) end return n end
  local function each(t) local i = 0 return function() i = add(i, 1) return t[i] end end
  local function fail(x) error("bad " .. tostring(x)) end
  local function where(...) fail(...) end
  local function many(a, b, c, d, e, f, g) return select("#", a, b, c, d, e, f, g), g end
  local step = coroutine.wrap(function() for i = 1, 3 do coroutine.yield(total({ i, i })) end end)
  print(step(), step(), step())
  print(pcall(where, 1))
  print(xpcall(where, function(message) return "handler: " .. message end, 2))
  for v in each({ 5, 6 }) do print(v, many(1, 2, 3, 4), many(1, 2, 3, 4, 5, 6, v)) end
  print(coroutine.isyieldable(), pcall(coroutine.isyieldable))
  print(pcall(table.sort, { 3, 2, 1 }, function() coroutine.yield() end))`,
`2 4 6
false Script:5: bad 1
false handler: Script:5: bad 2
5 7 7 5
6 7 7 6
true true true
false attempt to yield across metamethod/C-call boundary`);
suite.test('a script that waits although nobody expected it', () => {
  let error = null;
  try { run('local function pause() coroutine.yield() end pause() print("behind")', true); } catch (e) { error = e; }
  suite.check('has to start again', error instanceof Restart, String(error));
});

suite.test('the metamethods of an engine object can be called', () => {
  const host = createHost('roblox', { steps: 1e6 });
  host.run(host.compile('local meta = getrawmetatable(game) print(meta.__namecall(workspace), meta.__index(workspace, "Name"))'));
  const last = host.events[host.events.length - 1];
  suite.check('__namecall and __index', last.kind === 'print' && last.args.join(' ') === 'Workspace Workspace', JSON.stringify(last));
});

suite.finish();

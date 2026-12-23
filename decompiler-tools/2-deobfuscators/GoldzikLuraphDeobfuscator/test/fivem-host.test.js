'use strict';
// The mock host for resources of FiveM (lib/verify/generic.js): Lua 5.4 with the scheduler and the events of the game.
const { Suite } = require('./harness');
const { trace, format } = require('../lib/verify/trace');

const suite = new Suite('fivem host');
const run = source => trace(source, { host: 'fivem', calls: 1 }).events.map(e => format(e)).join('\n');
const expect = (label, source, wanted) => suite.test(label, () => {
  const got = run(source);
  suite.check(label, got === wanted, `expected ${JSON.stringify(wanted)}, got ${JSON.stringify(got)}`);
});

expect('operators of Lua 5.4', 'local n = 5 n += 2 print(n, 7 // 2, 6 & 3, 6 | 1, 6 ~ 3, ~0, 1 << 4, 256 >> 4, `adder`)', `print: 7 3 2 7 5 -1 16 16 ${require('../lib/lang/parser').parse('return `adder`', { dialect: 'cfx' }).main.body[0].r[0].v}`);
expect('integers have 64 bits', `
  local big = math.maxinteger
  print(big, big + 1 == math.mininteger, big // 2, -big, big % 10, big > 1, (0x7fffffffffffffff ~ 1) - big, 3826002271 * 16777619 & 0xffffffff, math.type(big), math.type(0.5))`,
'print: 9223372036854775807 true 4611686018427387903 -9223372036854775807 7 true -1 1579491469 integer float');
expect('libraries keep all 64 bits of an integer', `
  local n = string.unpack("<i8", "\\1\\2\\3\\4\\5\\6\\7\\8")
  print(n, n == 0x0807060504030201, string.format("%d %x", n, n), string.pack("<i8", n) == "\\1\\2\\3\\4\\5\\6\\7\\8", n .. "", tonumber(n) == n)`,
'print: 578437695752307201 true 578437695752307201 807060504030201 true 578437695752307201 true');
expect('one operand with a metamethod is enough for a comparison', `
  local t = setmetatable({}, { __eq = function() return 1 end, __lt = function() return true end, __len = function() return "long" end, __bnot = function(a, b) return a == b end })
  print(t == {}, {} == t, t < 1, #t, ~t)`, 'print: true true true long true');
expect('names of other hosts do not exist', 'print(game, bit32, getfenv, loadstring, unpack, table.create, math.pow, _ENV.print == print, _VERSION)',
  'print: nil nil nil nil nil nil nil true Lua 5.4');
expect('threads start behind the script and wait in milliseconds', 'CreateThread(function() Wait(10) print("late") end) print("first")',
  'CreateThread(<function>)\nprint: first\n[thread] Wait(10)\n[thread] print: late');
expect('events, natives and frameworks are recorded, handlers are called', `
  RegisterNetEvent("shop:buy") AddEventHandler("shop:buy", function(item) SetEntityHeading(PlayerPedId(), item) end)
  local Proxy = module("vrp", "lib/Proxy")`,
`RegisterNetEvent("shop:buy")
connect AddEventHandler "shop:buy"
module("vrp", "lib/Proxy")
[event "shop:buy"] PlayerPedId()
[event "shop:buy"] SetEntityHeading(<PlayerPedId()>, <argument of event "shop:buy">)`);
expect('load takes an environment', 'local out = {} load("x = 1", "=c", "t", out)() print(out.x, rawget(_G, "x"))', 'print: 1 nil');

suite.finish();

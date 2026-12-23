'use strict';
// The mock host for scripts of LuaJIT and plain Lua (lib/verify/generic.js): what it knows, and what it makes of everything else.
const { Suite } = require('./harness');
const { trace, format } = require('../lib/verify/trace');
const { native } = require('../lib/verify/exec');
const { Runtime } = require('../lib/rt/runtime');

const suite = new Suite('lua host');
const run = source => trace(source, { host: 'lua', calls: 1 }).events.map(e => format(e)).join('\n');
const expect = (label, source, wanted) => suite.test(label, () => {
  const got = run(source);
  suite.check(label, got === wanted, `expected ${JSON.stringify(wanted)}, got ${JSON.stringify(got)}`);
});

expect('bit operations have signed results', `
  print(bit.band(0xffffffff, 0x80000000), bit.bnot(0), bit.rshift(-1, 28), bit.lshift(1, 33), bit.arshift(-16, 2), bit.rol(0x12345678, 8))
  print(bit.tohex(255), bit.tohex(-1, 4), bit.tohex(48879, -4), bit.bswap(0x01020304), require("bit") == bit)`,
'print: -2147483648 -1 15 2 -4 878082066\nprint: 000000ff ffff BEEF 67305985 true');
expect('names of other hosts do not exist', 'print(game, bit32, buffer, Citizen, table.create, _G.workspace, _VERSION)', 'print: nil nil nil nil nil nil Lua 5.1');
expect('metamethods of Lua 5.1', `
  local t = setmetatable({ 1 }, { __eq = function() return true end, __len = function() return 5 end })
  print(t == {}, #t, t == setmetatable({}, getmetatable(t)))`, 'print: false 1 true');
suite.test('string.rep and math.log of LuaJIT take the argument that Lua 5.1 ignores', () => {
  const source = 'return string.rep("ab", 3, "-") .. (" x"):rep(2, 0) .. " " .. math.floor(math.log(8, 2) * 1000) .. " " .. math.log(1)';
  for (const [host, wanted] of Object.entries({ luajit: 'ab-ab-ab x0 x 3000 0', lua51: 'ababab x x 2079 0' })) {
    const printed = trace(`print((function() ${source} end)())`, { host, calls: 1 }).events.map(e => format(e)).join();
    suite.check(`mock host ${host}`, printed === `print: ${wanted}`, printed);
    const [value] = new Runtime(host).load(source)();
    suite.check(`runtime ${host}`, value === wanted, value);
  }
});
suite.test('a function with two names is called by the one that every host knows', () => {
  const [gmatch, sameMatch, fmod, sameMod] = new Runtime('luajit').load('return string.gmatch, string.gfind == string.gmatch, math.fmod, math.mod == math.fmod')();
  suite.check('string.gmatch', gmatch.lname === 'string.gmatch' && sameMatch, gmatch.lname);
  suite.check('math.fmod', fmod.lname === 'math.fmod' && sameMod, fmod.lname);
});
expect('goto', 'for i = 1, 3 do if i == 2 then goto continue end print(i) ::continue:: end', 'print: 1\nprint: 3');
expect('an unknown API is recorded, its handlers are called', `
  local w, h = client.screen_size()
  client.set_event_callback("paint", function(e) renderer.text(w / 2, h, e.name) end)`,
`client.screen_size()
client.set_event_callback("paint", <function>)
[callback client.set_event_callback] renderer.text(<(<client.screen_size()> / 2)>, <client.screen_size()~2>, <argument of client.set_event_callback.name>)`);
expect('wait suspends the script', 'for i = 1, 100 do wait(50) end', Array(9).fill('wait(50)').join('\n'));
expect('modules', 'local ffi = require("ffi") print(require("ffi") == ffi, type(require("bit").band)) ffi.cdef[[ int x; ]]',
'require("ffi")\nprint: true function\nffi.cdef(" int x; ")');
expect('a loop over something unknown calls it as a VM does, and it ends', `
  local text = io.open("a"):read("*a")
  for line in text:gmatch("%w+") do print(line) end
  local step, state, control = text:gmatch("%d+")
  while true do control = step(state, control) if control == nil then break end print(control) end`,
`io.open("a")
io.open():read("*a")
io.open():read():gmatch("%w+")
io.open():read():gmatch()(nil, nil)
print: <io.open():read():gmatch()()>
io.open():read():gmatch()(nil, <io.open():read():gmatch()()>)
print: <io.open():read():gmatch()()#2>
io.open():read():gmatch("%d+")
io.open():read():gmatch()#2(nil, nil)
print: <io.open():read():gmatch()#2()>
io.open():read():gmatch()#2(nil, <io.open():read():gmatch()#2()>)
print: <io.open():read():gmatch()#2()#2>`);
expect('an unknown number is not smaller than itself', `
  local level = client.level()
  print(level < level, level > level, level <= level, level >= level)`, 'client.level()\nprint: false false true true');
suite.test('what the loader asked for is forgotten when the program starts', () => {
  const source = 'local ffi = require("ffi") ffi.typeof("a") begin() print(require("ffi").typeof("b"))';
  const { events } = trace(source, { host: 'lua', calls: 0 }, host => host.G.set('begin', native('begin', () => { host.programStarts(); return []; })));
  const got = events.map(e => format(e)).join('\n'), wanted = 'require("ffi")\nffi.typeof("b")\nprint: <ffi.typeof()>';
  suite.check('events', got === wanted, `expected ${JSON.stringify(wanted)}, got ${JSON.stringify(got)}`);
});

suite.test('what a protection asks about the stack while it starts', () => {
  const source = `
    local line = tonumber(debug.traceback():match(":(%d+)[:\\r\\n]"))
    local here, builtin = debug.getinfo(1, "Sl"), debug.getinfo(print, "S")
    local t = {}
    print(line, here.currentline, here.short_src, here.func, builtin.what, builtin.short_src, debug.traceback("text"):match("^text\\nstack traceback:\\n\\t") ~= nil)
    print(pcall(debug.getinfo, 1, "?"))
    print(debug.getinfo(100), debug.setmetatable(t, { __index = { a = 1 } }) == t, t.a, debug.setmetatable(nil, nil))
    print(debug.getlocal(1, 2147483648), debug.setlocal(1, 2147483648, 1))
  `;
  const { events } = trace(source, { host: 'lua', calls: 0 }, host => { host.loading = true; });
  const got = events.map(e => format(e)).join('\n');
  const wanted = "print: 2 3 Script nil C [C] true\nprint: false invalid argument #2 to 'getinfo' (invalid option)\nprint: nil true 1 nil\nprint: nil nil";
  suite.check('events', got === wanted, `expected ${JSON.stringify(wanted)}, got ${JSON.stringify(got)}`);
});

suite.finish();

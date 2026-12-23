'use strict';
// The Lua call stack as getfenv(level), debug.info(level) and error positions see it (lib/rt/where.js).
const RT = require('../lib/rt/runtime');
const { Suite } = require('./harness');

const suite = new Suite('levels');

function run(profile, source) {
  const rt = RT.runtimeOf(RT.mkGlobals(profile));
  return rt.load(source, '=t')();
}
const expect = (title, profile, source, wanted) => suite.test(title, () => {
  const got = run(profile, source).map(v => (v === undefined ? 'nil' : String(v))).join(' ');
  if (got !== wanted) throw new Error(`got ${got}, wanted ${wanted}`);
});

const OWN = `
  local marked = setmetatable({ mark = 'own' }, { __index = getfenv(0) })
`;
expect('getfenv(n) finds the function n levels up', 'roblox', `${OWN}
  local function inner() return getfenv(1).mark, getfenv(2).mark, getfenv(3).mark, getfenv().mark end
  local function middle() local a, b, c, d = inner() return a, b, c, d end
  setfenv(middle, marked)
  local a, b, c, d = middle()
  return a, b, c, d
`, 'nil own nil nil');
expect('builtins count as levels', 'roblox', `${OWN}
  local seen
  local function compare(a, b) seen = getfenv(3).mark return a < b end
  local function sorts() table.sort({ 2, 1 }, compare) end
  setfenv(sorts, marked)
  sorts()
  local ok, m = pcall(function() return getfenv(1).mark end)
  return seen, ok, m
`, 'own true nil');
expect('deep recursion', 'roblox', `${OWN}
  local function down(n) if n == 0 then return getfenv(41).mark end local r = down(n - 1) return r end
  local function top() local r = down(39) return r end
  setfenv(top, marked)
  return top()
`, 'own');
expect('a level that does not exist', 'roblox', `
  local ok, e = pcall(getfenv, 50)
  return ok, e
`, "false invalid argument #1 to 'getfenv' (invalid level)");
expect('lines of all levels', 'roblox', `local function f()
  return debug.info(1, 'l'), debug.info(2, 'l')
end
local a, b = f()
return a, b`, '2 4');
expect('traceback', 'lua51', `local function f() return (debug.traceback('m'):gsub('%s+', ' ')) end
local r = f()
return r`, 'm stack traceback: t:1: in function <t:1> t:2: in main chunk');

// 5.1 takes any value and looks at it when there is an error to handle, the others ask for a function at once
const HANDLER = `
  local ok, e = pcall(xpcall, error, nil, 'text')
  local a, b = pcall(xpcall, error)
  return ok, e, a, b`;
expect('a handler that is no function', 'roblox', HANDLER,
  "false invalid argument #2 to 'xpcall' (function expected, got nil) false missing argument #2 to 'xpcall' (function expected)");
expect('a handler that is no function, LuaJIT', 'luajit', HANDLER,
  "false bad argument #2 to 'xpcall' (function expected, got nil) false bad argument #2 to 'xpcall' (function expected, got no value)");
expect('a handler that is no function, Lua 5.1', 'lua51', `
  local ok, a, b = pcall(xpcall, error, nil)
  local fine, result = xpcall(function() return 1 end, nil)
  return ok, a, b, fine, result, pcall(xpcall, error)`, "true false error in error handling true 1 false bad argument #2 to 'xpcall' (value expected)");
suite.finish();

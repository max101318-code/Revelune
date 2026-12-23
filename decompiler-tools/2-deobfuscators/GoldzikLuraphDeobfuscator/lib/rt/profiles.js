'use strict';
/*
 * Hosts a script can be written for.
 *   dialect   for the parser: only matters where the grammars disagree
 *   luau      Luau's library, rules and error texts
 *   version   5.1 (also LuaJIT and Luau), 5.3 or 5.4
 *   floats    a program can tell 1 from 1.0; integers have 64 bits
 *   jit       LuaJIT additions: bit library, goto, 64 bit literals
 *   globals   global names besides the ones every host has
 */
const COMMON = ['assert', 'collectgarbage', 'error', 'getmetatable', 'ipairs', 'next', 'pairs', 'pcall', 'print', 'rawequal', 'rawget', 'rawset',
  'select', 'setmetatable', 'tonumber', 'tostring', 'type', 'xpcall', 'coroutine', 'debug', 'math', 'os', 'string', 'table'];
const LUA51 = ['gcinfo', 'getfenv', 'io', 'load', 'loadstring', 'newproxy', 'require', 'setfenv', 'unpack'];
const LUA53 = ['io', 'load', 'rawlen', 'require', 'utf8'];

const PROFILES = {
  roblox: {
    luau: true, version: 5.1, floats: false, dialect: 'luau', versionText: 'Luau',
    globals: ['bit32', 'buffer', 'gcinfo', 'getfenv', 'loadstring', 'newproxy', 'rawlen', 'require', 'setfenv', 'typeof', 'unpack', 'utf8', 'warn',
      'task', 'wait', 'spawn', 'delay', 'tick', 'time', 'elapsedTime'],
  },
  lua51: { luau: false, version: 5.1, floats: false, dialect: 'lua51', versionText: 'Lua 5.1', globals: LUA51 },
  luajit: { luau: false, version: 5.1, floats: false, jit: true, dialect: 'luajit', versionText: 'Lua 5.1', globals: [...LUA51, 'bit', 'jit'] },
  lua53: { luau: false, version: 5.3, floats: true, dialect: 'lua54', versionText: 'Lua 5.3', globals: LUA53 },
  lua54: { luau: false, version: 5.4, floats: true, dialect: 'lua54', versionText: 'Lua 5.4', globals: [...LUA53, 'warn'] },
  // CfxLua: Lua 5.4 with a richer grammar, without files
  fivem: {
    luau: false, version: 5.4, floats: true, dialect: 'cfx', versionText: 'Lua 5.4', globals: ['load', 'rawlen', 'require', 'utf8', 'io'],
  },
};
for (const [name, p] of Object.entries(PROFILES)) { p.name = name; p.globals = [...COMMON, ...p.globals]; }

module.exports = { PROFILES };

'use strict';
// Argument checks of natives with the semantics and error texts of Luau's lauxlib. `args` is the argument array, n counts from 1.
// Objects of the host may offer conversions (asNumber, asString, ...): see unknown.js.
const { argError, argValueError, libError, str2num, numstr, native, LuaTable, LuaBuffer, LuaThread, HostObject } = require('../exec');

const NONE = Object.freeze([]);

/** (int)d as x64 converts it: out of range values become INT_MIN. */
const toInt = d => (d > -2147483649 && d < 2147483648 ? Math.trunc(d) + 0 : -2147483648);

function number(args, n) {
  const v = args[n - 1];
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string') {
    const x = str2num(v);
    if (x !== undefined) return x;
  }
  if (v instanceof HostObject && v.asNumber) return v.asNumber();
  throw argError(n, 'number', args);
}
/** A number that keeps all 64 bits of an integer. */
const wide = (args, n) => (typeof args[n - 1] === 'bigint' ? args[n - 1] : number(args, n));
const optNumber = (args, n, otherwise) => (args[n - 1] === undefined ? otherwise : number(args, n));
const integer = (args, n) => toInt(number(args, n));
const optInteger = (args, n, otherwise) => (args[n - 1] === undefined ? otherwise : toInt(number(args, n)));
const unsigned = (args, n) => number(args, n) >>> 0;

function string(args, n) {
  const v = args[n - 1];
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return numstr(v);
  if (typeof v === 'bigint') return String(v);
  if (v instanceof HostObject && v.asString) return v.asString();
  throw argError(n, 'string', args);
}
const optString = (args, n, otherwise) => (args[n - 1] === undefined ? otherwise : string(args, n));

function boolean(args, n) {
  if (typeof args[n - 1] !== 'boolean') throw argError(n, 'boolean', args);
  return args[n - 1];
}

function table(args, n) {
  const v = args[n - 1];
  if (v instanceof LuaTable) return v;
  if (v instanceof HostObject && v.asTable) return v.asTable();
  throw argError(n, 'table', args);
}

function func(args, n) {
  const v = args[n - 1];
  if (typeof v === 'function') return v;
  if (v instanceof HostObject && v.asFunction) return v.asFunction();
  throw argError(n, 'function', args);
}

function buffer(args, n) {
  if (!(args[n - 1] instanceof LuaBuffer)) throw argError(n, 'buffer', args);
  return args[n - 1];
}

function thread(args, n) {
  if (!(args[n - 1] instanceof LuaThread)) throw argError(n, 'thread', args);
  return args[n - 1];
}

/** luaL_checkany */
function any(args, n) {
  if (args.length < n) throw libError(`missing argument #${n}`);
  return args[n - 1];
}

/** Library table of natives: { name: function | [function, generator] | constant }. */
function library(members) {
  const t = new LuaTable();
  for (const [name, v] of Object.entries(members)) {
    if (Array.isArray(v)) t.set(name, native(name, v[0], v[1]));
    else t.set(name, typeof v === 'function' ? native(name, v) : v);
  }
  return t;
}

module.exports = {
  NONE, toInt, number, wide, optNumber, integer, optInteger, unsigned, string, optString, boolean, table, func, buffer, thread, any, library,
  argError, argValueError,
};

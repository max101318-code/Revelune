'use strict';
// The standard library of Luau for the executor.
const { LuaTable } = require('../exec');

/** Creates a globals table with the standard library. See system.js for the options. */
function createGlobals(options) {
  const G = new LuaTable();
  const base = require('./base');
  base.install(G);
  require('./string').install(G, base.tostring);
  for (const m of ['table', 'math', 'buffer', 'utf8', 'vector']) require('./' + m).install(G);
  require('./system').install(G, options);
  G.set('_VERSION', 'Luau');
  G.set('_G', new LuaTable());
  return G;
}

module.exports = { createGlobals };

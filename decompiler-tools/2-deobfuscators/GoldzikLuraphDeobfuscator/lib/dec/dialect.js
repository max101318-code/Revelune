'use strict';
// What the syntax of each output dialect offers beyond Lua 5.1.

const FEATURES = {
  lua51: {},
  luajit: { goto: true },
  lua52: { goto: true, tablePack: true },
  lua53: { goto: true, tablePack: true, integers: true },
  lua54: { goto: true, tablePack: true, integers: true },
  cfx: { goto: true, tablePack: true, integers: true, compound: true }, // Lua 5.4 with extensions
  luau: { continue: true, ifexp: true, tablePack: true, compound: true, tableLoops: true }, // tableLoops: for k, v in t do
};

/** @returns {{name, continue, goto, ifexp, compound, tablePack, integers, tableLoops}} */
function dialect(name = 'luau') {
  const features = FEATURES[name];
  if (!features) throw new Error(`unknown dialect ${name}, expected one of ${Object.keys(FEATURES).join(', ')}`);
  return { name, continue: false, goto: false, ifexp: false, compound: false, tablePack: false, integers: false, tableLoops: false, ...features };
}

module.exports = { dialect, FEATURES };

'use strict';
// Mock hosts a script can run in: createHost('roblox' | 'fivem' | 'luajit' | 'lua51' | 'lua53' | 'lua54', options), the host profiles of
// rt/profiles.js; 'lua' is another name of 'luajit'. See host.js for what a host does.

const generic = profile => () => {
  const { GenericHost } = require('./generic');
  return class extends GenericHost {
    constructor(options) { super({ ...options, profile }); }
  };
};
const KINDS = { roblox: () => require('./roblox').RobloxHost };
for (const profile of ['fivem', 'luajit', 'lua51', 'lua53', 'lua54']) KINDS[profile] = generic(profile);
KINDS.lua = KINDS.luajit;

function createHost(kind = 'roblox', options = {}) {
  if (!Object.hasOwn(KINDS, kind)) throw new Error(`unknown host '${kind}' (${Object.keys(KINDS).join(', ')})`);
  return new (KINDS[kind]())(options);
}

module.exports = { createHost, KINDS: Object.keys(KINDS) };

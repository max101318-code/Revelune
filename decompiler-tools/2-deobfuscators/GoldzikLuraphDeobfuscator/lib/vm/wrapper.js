'use strict';
/*
 * From v13.2 on the function that starts the script (see unwrap.js) can have more to do than that:
 *
 *     F1()                       v13.2 - v13.5: decrypts the constants of all other functions, right where they are
 *     getfenv()[35998] = F2      the script; the number is a random one
 *     local f = getfenv()[35998]
 *     getfenv()[35998] = nil
 *     return f(...)
 *
 * Everything the author wrote is in F2, so what stands in front of it belongs to the protection. The loader runs such a function for real until
 * F2 begins: then the constants are readable.
 */
const { World } = require('./pe/world');
const { startedBy } = require('./unwrap');

const LONGEST = 40; // more instructions than such a function has
const MOST_MS = 2000; // for them; one instruction that is not understood can take longer than the whole program
const STARTING = 5; // statements that start the script

/** Does the first function of the VM do nothing but prepare and start another one? Looks at this function only. */
function isWrapper(loaded) {
  const [main] = new World(loaded, { outline: true, runs: LONGEST, totalMs: MOST_MS }).run().fns, stmts = [];
  let n = main.error === null && main.graph ? main.graph.entry : null;
  // a program may as well go round in a loop without end
  for (let i = 0; i < LONGEST && n && n.done && n.term.t === 'goto'; i++) { stmts.push(...n.stmts); n = n.term.to; }
  if (!n || !n.done || n.term.t === 'goto') return false;
  const end = [...stmts, ...n.stmts].slice(-STARTING);
  return end.length === STARTING && startedBy({ blocks: [{ stmts: end, term: n.term }], failures: [] }) !== null;
}

module.exports = { isWrapper };

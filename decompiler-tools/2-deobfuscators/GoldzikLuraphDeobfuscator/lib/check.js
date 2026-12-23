'use strict';
// The last look at a result: what keeps the finished text from being the program, although every function was recovered.
const { peakLocals } = require('./dec/scope');
const { MAX_LOCALS } = require('./dec/idioms/blocks');
const { foreign } = require('./lang/dialects');
const { parse } = require('./lang/parser');
const { eachNode } = require('./rt/analysis');

/** Does the function use an object that exists only inside of the interpreter? lib/vm/lift.js gives them such names. */
function usesInterpreter(f) {
  let found = false;
  eachNode(f, () => {}, e => { if (e.t === 'global' && e.v.startsWith('__vm')) found = true; });
  return found;
}

/**
 * @param {string} text the result
 * @param {object} [options] isWhole: there are no gaps that are known, and the code of the protection was taken out;
 *   above: lines that will be put above the text
 * @returns {string|null} the problem, in words for the user
 */
function problemOf(text, dialect, { isWhole = true, above = 0 } = {}) {
  const ast = parse(text, { dialect }), { funcs } = ast, line = f => text.slice(0, f.body[0].p).split('\n').length + above;
  // happens when --dialect names another one than that of the script
  const strange = foreign(ast, dialect);
  if (strange.length) return `not valid as ${dialect}, it uses ${strange.map(s => `${s.what} (line ${s.line + above})`).join(', ')}`;
  const crowded = funcs.find(f => peakLocals(f) > MAX_LOCALS);
  if (crowded) {
    return `no host loads it, the function around line ${line(crowded)} has ${peakLocals(crowded)} local variables at the same time (${MAX_LOCALS} are allowed)`;
  }
  const unfinished = isWhole && funcs.find(usesInterpreter);
  return unfinished ? `the function around line ${line(unfinished)} still uses a part of the interpreter` : null;
}

module.exports = { problemOf };

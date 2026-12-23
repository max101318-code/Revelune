'use strict';
/*
 * The oldest interpreters (v1 - v3) have their dispatch loop in the VM function itself, all later ones in a function of its own that the VM
 * function calls. The evaluator needs the second form, because the call shows where the preparations end:
 *
 *   function(...) <preparations> while true do <dispatch> end <return the results> end
 *   function(...) <preparations> return (function() while true do <dispatch> end <return the results> end)() end
 *
 * Works on the text of the script; line numbers stay the same.
 */
const { recordInterpreters, eachExprIn } = require('./shape');

const OPEN = 'return (function() ', CLOSE = ' end)() ', END = 'end';

function separateLoops(source, ast) {
  const edits = [];
  for (const { node, runner, loop, byTable } of recordInterpreters(ast)) {
    const at = node.body.indexOf(loop), end = node.e - END.length;
    if (node !== runner || !byTable || at < 0 || source.slice(end, node.e) !== END) continue;
    let varargs = false; // they belong to the VM function
    eachExprIn(node.body.slice(at), e => { if (e.t === 'vararg') varargs = true; }, false);
    if (!varargs) edits.push([loop.p, OPEN], [end, CLOSE]);
  }
  let text = source;
  for (const [at, inserted] of edits.sort((a, b) => b[0] - a[0])) text = text.slice(0, at) + inserted + text.slice(at);
  return text;
}

module.exports = { separateLoops };

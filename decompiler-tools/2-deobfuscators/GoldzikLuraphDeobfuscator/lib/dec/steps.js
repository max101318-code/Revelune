'use strict';
// A bug in one step must not cost the user the whole script. Clean-up, idioms and names consist of steps that turn a correct tree into another
// correct one, so the result is still right without one of them, only harder to read. A step may fail when half of its work is done, therefore
// the work starts again from the tree as it was, and this time the step is left out. Without errors all of this costs one copy of the tree.
const { duplicate } = require('./scope');

const MAX_FUNCTIONS = 3; // a step that fails for more functions is left out for all of them, because every new start takes time

/**
 * @param {object} main function node at the root of the tree, which is changed in place
 * @param {(step: Function) => any} work does what it does in step(name, run, fn): `run` is the step, `fn` the function it works on if it is only one.
 *   A step that is left out returns undefined.
 * @param {(error: Error) => void} [onError] hears of every error. Without it nothing is left out and errors reach the caller.
 * @returns {any} what `work` returns, undefined if it failed outside of its steps: then the tree is what it was
 */
function inSteps(main, work, onError) {
  if (!onError) return work((name, run) => run());
  const before = duplicate(main), failed = new Map(); // name of a step -> ids of the functions it failed for, null when it worked on all
  const isLeftOut = (name, id) => failed.has(name) && (failed.get(name).has(null) || failed.get(name).has(id) || failed.get(name).size > MAX_FUNCTIONS);
  for (;;) {
    let current = null;
    const step = (name, run, fn = null) => {
      const id = fn && fn.id;
      if (isLeftOut(name, id)) return undefined;
      current = { name, id };
      const result = run();
      current = null;
      return result;
    };
    try {
      return work(step);
    } catch (error) {
      onError(error);
      Object.assign(main, duplicate(before));
      if (!current) return undefined;
      failed.set(current.name, (failed.get(current.name) || new Set()).add(current.id));
    }
  }
}

module.exports = { inSteps, MAX_FUNCTIONS };

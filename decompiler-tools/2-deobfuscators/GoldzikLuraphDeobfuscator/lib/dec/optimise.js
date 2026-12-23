'use strict';
// The order of the passes over one function.
const { tidy } = require('./cfg');
const { mergeCopies } = require('./copies');
const tails = require('./tails');
const { order, dominators, findLoops } = require('./graph');
const { splitWebs } = require('./webs');
const { propagate } = require('./propagate');
const { unflatten } = require('./thread');
const { box, settleCaptures } = require('./captures');
const { rebuild } = require('./rebuild');
const { reduceLogic } = require('./logic');
const { skipRepeatedTests, joinTested } = require('./retest');
const { dropSettled } = require('./settled');
const { closeDetours } = require('./detours');
const { findForLoops, joinRanges } = require('./loops');
const { recount, inferNumbers } = require('./code');

const MAX_ROUNDS = 12;

/** @param host { mayWrite(fn, i), dialect } */
function optimise(f, host) {
  const mayWrite = (fn, i) => host.mayWrite(fn, i);
  const lifetimes = () => {
    order(f);
    dominators(f);
    const conflicts = splitWebs(f);
    propagate(f, mayWrite);
    return conflicts;
  };

  tidy(f);
  if (mergeCopies(f)) tidy(f);
  // control flow first: with flattened control flow all lifetimes look connected
  lifetimes();
  while (unflatten(f)) {
    tidy(f);
    lifetimes();
  }
  tidy(f);
  const conflicts = lifetimes();
  if (conflicts.length) {
    box(f, conflicts);
    lifetimes();
  }
  dominators(f);
  findLoops(f);
  settleCaptures(f);
  lifetimes();
  if (tails.mergeSteps(f)) {
    tidy(f);
    lifetimes();
  }
  for (let round = 0; round < MAX_ROUNDS && findForLoops(f, () => recount(f, mayWrite)); round++) {
    tidy(f);
    lifetimes();
  }
  if (tails.mergeTails(f)) { // in front of retest.js: a copy of a test often knows the answer
    tidy(f);
    lifetimes();
  }
  joinRanges(f);
  // not `||`: both have to run
  if ([joinTested(f), skipRepeatedTests(f)].includes(true)) {
    tidy(f);
    lifetimes();
  }

  findLoops(f);
  if (dropSettled(f)) {
    tidy(f);
    lifetimes();
  }

  // expressions: every branch that disappears makes longer blocks, and those give larger expressions
  for (let round = 0; round < MAX_ROUNDS; round++) {
    inferNumbers(f);
    const rebuilder = rebuild(f);
    if (!reduceLogic(f, rebuilder, host.dialect) && !tails.mergeTails(f) && !closeDetours(f)) break;
    tidy(f);
    lifetimes();
  }
  tidy(f);
  return f;
}

module.exports = { optimise };

'use strict';
/*
 * Negation of conditions. `a < b` has no opposite because of NaN: where the decompiler turns a branch around, it writes `not (a < b)`.
 * The VMs are less careful. They test `a >= b` with an instruction that jumps when a < b, and nobody writes `not (a < b)`; so where the
 * branch of the source is known (`near` in DESIGN.md) its condition is `a >= b`. Such a comparison is marked `isTurned`: its own opposite
 * is a < b, without a `not`. The byte code of Lua itself has an instruction for each of the two (`exact` in DESIGN.md): there somebody did
 * write `not (a < b)`, and comparisons marked `isExact` are never turned.
 */

const OPPOSITE = { '==': '~=', '~=': '==' };
const TURNED = { '<': '>=', '>=': '<', '>': '<=', '<=': '>' };
const SWAPPED = { '<': '>', '>': '<', '<=': '>=', '>=': '<=' };

const isOrdering = e => e.t === 'bin' && TURNED[e.op] !== undefined;
const isLogic = e => e.t === 'bin' && (e.op === 'and' || e.op === 'or');

// Is `not a or not b` better than `not (a and b)`? Yes, unless an operand would become `not (x < y)`.
function isEasy(e) {
  return isLogic(e) ? isEasy(e.l) && isEasy(e.r) : !isOrdering(e) || e.isTurned === true;
}

const turn = e => ({ ...e, op: TURNED[e.op], isTurned: !e.isTurned });

/** Opposite of a condition; only its truth counts, not its value. */
function negate(e) {
  switch (e.t) {
    case 'nil': case 'false': return { t: 'true' };
    case 'true': return { t: 'false' };
    case 'un': if (e.op === 'not') return e.e; break;
    case 'bin':
      if (OPPOSITE[e.op]) return { ...e, op: OPPOSITE[e.op] };
      if (e.isTurned) return turn(e);
      if (isLogic(e) && isEasy(e)) return { ...e, op: e.op === 'and' ? 'or' : 'and', l: negate(e.l), r: negate(e.r) };
  }
  return { t: 'un', op: 'not', e };
}

/** The comparisons of a condition whose test is the one of the source. */
function asWritten(e) {
  if (isOrdering(e)) return { ...e, isExact: true };
  if (isLogic(e)) return { ...e, l: asWritten(e.l), r: asWritten(e.r) };
  return e.t === 'un' && e.op === 'not' ? { ...e, e: asWritten(e.e) } : e;
}

/** Opposite of a condition the source had the other way round. */
function oppose(e) {
  if (isOrdering(e) && !e.isExact) return turn(e);
  if (isLogic(e)) return { ...e, op: e.op === 'and' ? 'or' : 'and', l: oppose(e.l), r: oppose(e.r) };
  return negate(e);
}

module.exports = { negate, oppose, asWritten, isOrdering, isLogic, OPPOSITE, SWAPPED };

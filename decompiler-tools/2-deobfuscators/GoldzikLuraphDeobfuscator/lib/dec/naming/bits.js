'use strict';
// Bit operations written with plain arithmetic, as in every SHA-256 that has to run without bit32: what the function calculates is its name.
const { unparen, mentions } = require('./nodes');

const WORD = 4294967296;
const isNumber = (e, ...values) => {
  e = unparen(e);
  return Boolean(e) && e.t === 'num' && values.includes(e.v);
};
const isBin = (e, op) => Boolean(e) && e.t === 'bin' && e.op === op;
const inWord = e => (isBin(unparen(e), '%') && isNumber(unparen(e).r, WORD) ? unparen(unparen(e).l) : unparen(e)); // x % 2 ^ 32 -> x

const SHIFTS = /^(?:lshift|rshift)$/;
const OPERATIONS = /^(?:bxor|band|bor|bnot|lshift|rshift|lrotate|rrotate)$/;
const PARAMS = { bnot: ['number'], lshift: ['number', 'shift'], rshift: ['number', 'shift'], lrotate: ['number', 'shift'], rrotate: ['number', 'shift'] };

/** Name of the operation a function made of arithmetic does, null for all other functions. named(n, g): the same for a function it calls. */
function operation(s, named) {
  if (!s.params.length || !s.returns.length || s.stats.length > 24) return null;
  const last = s.behind(s.returns[s.returns.length - 1]), first = e => mentions(e, s.params[0]);
  const callsOf = test => s.exprs.map(e => (e.t === 'call' ? [e, named(s.n, s.n.c.callee(e))] : null)).filter(x => x && x[1] && test.test(x[1]) && s.n.c.callee(x[0]) !== s.f);

  if (s.params.length === 1) return isBin(last, '-') && isNumber(last.l, WORD - 1) && s.param(last.r) === 0 ? 'bnot' : null;
  if (s.params.length === 2) {
    if (isBin(last, '%') && isNumber(last.r, WORD) && shifts(s, unparen(last.l), '*')) return 'lshift'; // number * 2 ^ shift % 2 ^ 32
    if (s.is(last, 'math.floor') && shifts(s, unparen(last.a[0]), '/')) return 'rshift';
    const turned = rotates(s, last, named);
    if (turned) return turned;
    const bitwise = s.loops.length ? digits(s) : null;
    if (bitwise) return bitwise;
  }
  // (a + b - bxor(a, b)) / 2
  const [difference] = s.exprs.filter(e => isBin(e, '/') && isNumber(e.r, 2)).map(e => unparen(e.l));
  if (difference && /^[-+]$/.test(difference.op || '') && callsOf(/^bxor$/).some(([e]) => unparen(difference.r) === e)) return difference.op === '-' ? 'band' : 'bor';
  // several numbers, or a limit in front of it: still the same operation
  const inner = callsOf(OPERATIONS), names = new Set(inner.map(x => x[1]));
  const plain = e => {
    e = inWord(e);
    if (e.t === 'num' || s.param(e) >= 0 || inner.some(x => x[0] === e) || (e.t === 'call' && s.n.c.callee(e) === s.f)) return true;
    const v = e.t === 'local_' && s.param(e) < 0 && s.n.vars.get(e.b); // result = bxor(a, b); if c then result = bxor(result, c, ...) end
    return Boolean(v) && v.defs.length > 1 && v.defs.every(d => d.e && plain(unparen(d.e)));
  };
  if (names.size === 1 && !s.loops.length && s.returns.every(e => plain(s.behind(e))) && inner.every(([e]) => e.a.some(a => first(s.behind(a))))) return [...names][0];
  const right = inner.filter(x => x[1] === 'rshift'); // rshift, which is lshift for a negative number
  return names.size === 2 && [...names].every(x => SHIFTS.test(x)) && right.some(([e]) => s.param(e.a[1]) === 1) && s.returns.every(e => plain(s.behind(e))) ? 'rshift' : null;
}

// number * 2 ^ shift, (number % 2 ^ 32) / 2 ^ shift
const shifts = (s, e, op) => isBin(e, op) && isBin(unparen(e.r), '^') && isNumber(unparen(e.r).l, 2) && s.param(unparen(e.r).r) === 1 && mentions(e.l, s.params[0]);

// rshift(number, shift) + lshift(number, 32 - shift), or bor of the two
function rotates(s, e, named) {
  e = inWord(e);
  const parts = isBin(e, '+') ? [e.l, e.r].map(unparen) : e.t === 'call' && e.a.length === 2 && /(?:^|\.)bor$/.test(s.n.global(e.f)) ? e.a.map(unparen) : [];
  const names = parts.map(x => (x.t === 'call' ? named(s.n, s.n.c.callee(x)) || s.n.global(x.f).replace(/^bit(?:32)?\./, '') : ''));
  if (!names.includes('lshift') || !names.includes('rshift')) return null;
  const rest = parts.find(x => x.a[1] && isBin(unparen(x.a[1]), '-') && isNumber(unparen(x.a[1]).l, 32));
  return rest ? (names[parts.indexOf(rest)] === 'lshift' ? 'rrotate' : 'lrotate') : null;
}

// Goes through both numbers digit by digit: (a % 2 + b % 2) % 2
function digits(s) {
  const isDigit = (e, i) => {
    e = s.behind(e);
    return isBin(e, '%') && isNumber(e.r, 2) && s.param(e.l) === i;
  };
  const both = (l, r) => (isDigit(l, 0) && isDigit(r, 1)) || (isDigit(l, 1) && isDigit(r, 0));
  for (const e of s.exprs) {
    if (isBin(e, '~=') && both(e.l, e.r)) return 'bxor';
    if (isBin(e, '%') && isNumber(e.r, 2) && isBin(unparen(e.l), '+') && both(unparen(e.l).l, unparen(e.l).r)) return 'bxor';
    if (!/^(?:==|>)$/.test(e.op || '') || !isBin(unparen(e.l), '+') || !both(unparen(e.l).l, unparen(e.l).r)) continue;
    if (isNumber(e.r, e.op === '==' ? 2 : 1)) return 'band';
    if (isNumber(e.r, e.op === '==' ? 1 : 0)) return e.op === '==' ? 'bxor' : 'bor';
  }
  return null;
}

module.exports = { operation, PARAMS };

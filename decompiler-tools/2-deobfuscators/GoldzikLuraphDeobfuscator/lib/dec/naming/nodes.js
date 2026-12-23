'use strict';
// Small questions about AST nodes that all naming rules ask.
const { eachSub } = require('../scope');

const unparen = e => {
  while (e && e.t === 'paren') e = e.e;
  return e;
};
const isNil = e => !e || e.t === 'nil';
const isTrue = e => Boolean(e) && e.t === 'true';
const isFalse = e => Boolean(e) && e.t === 'false';
const isBool = e => isTrue(e) || isFalse(e);
/** Is this the variable b? */
const refers = (e, b) => Boolean(e) && e.t === 'local_' && e.b === b;
/** The field name of "x.Name", null for x[i]. */
const fieldOf = e => (e && e.t === 'index' && e.k.t === 'str' ? e.k.v : null);

/** Are both the same variable, constant, field of the same thing or call with the same arguments? */
function sameAs(a, b) {
  a = unparen(a);
  b = unparen(b);
  if (!a || !b || a.t !== b.t) return false;
  const all = (x, y) => x.length === y.length && x.every((e, i) => sameAs(e, y[i]));
  switch (a.t) {
    case 'local_': return a.b === b.b;
    case 'global': case 'str': case 'num': return a.v === b.v;
    case 'true': case 'false': case 'nil': return true;
    case 'index': return sameAs(a.o, b.o) && sameAs(a.k, b.k);
    case 'call': return sameAs(a.f, b.f) && all(a.a, b.a);
    case 'method': return a.name === b.name && sameAs(a.o, b.o) && all(a.a, b.a);
    case 'bin': return a.op === b.op && sameAs(a.l, b.l) && sameAs(a.r, b.r);
  }
  return false;
}

/** Does the variable b occur in the expression? */
function mentions(e, b) {
  let found = false;
  const look = x => {
    if (refers(x, b)) found = true;
    if (!found) eachSub(x, look);
  };
  if (e) look(e);
  return found;
}

/** while isMenuOpen do task.wait() end */
const onlyWaits = loop => loop.b.length > 0 && loop.b.every(s => {
  const { t, f, name } = s.t === 'call' ? s.e : s;
  return (t === 'method' && name === 'Wait') || (t === 'call' && /^(?:wait|Wait)$/.test(f.t === 'global' ? f.v : fieldOf(f)));
});

// Methods of strings: text:sub(1, 3)
const TEXT_METHODS = /^(?:sub|gsub|lower|upper|match|find|byte|format|rep|reverse|split|len|gmatch)$/;

module.exports = { onlyWaits, mentions, sameAs, unparen, isNil, isTrue, isFalse, isBool, refers, fieldOf, TEXT_METHODS };

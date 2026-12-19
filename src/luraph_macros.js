'use strict';
// Luraph v15 lets the author pick protections per script (`LPH_ATTRIBUTES(ONYX,
// TRANSFORM(INLINE, UNROLL), ...)`) and the shipped runtime carries a prelude of
// identity macros for them. The call itself is `LPH_ATTRIBUTES(...)` - the VM ate the
// real arguments - so all a restored file still shows is which macro *vocabulary* it
// ships. That is what this module reports; it deliberately does not claim those names
// were the options the author enabled.
//
// Text level on purpose: the marker list usually sits inside a
// `loadstring([[...]])` body, i.e. inside a string, not in the token stream.
// Bare attribute words (VM, NONE, EXTRACT ...) are ordinary identifiers in other
// scripts, so they are only counted when the same file also carries an LPH_ macro.

const ATTRIBUTE_WORDS = ['OPAL', 'ONYX', 'NONE', 'FAST', 'SECURE', 'PRESET', 'ENCRYPT', 'OPTIMIZE',
  'ERROR_HANDLING', 'CONTROL_FLOW', 'EXTRACT', 'INLINE', 'UNROLL', 'NO_UPVALUES', 'TRANSFORM', 'VM'];

function markers(text) {
  const src = String(text || '');
  const found = [];
  const add = (n) => { if (!found.includes(n)) found.push(n); };
  const lph = /\bLPH_[A-Z0-9_]+\b/g;
  let m;
  while ((m = lph.exec(src))) add(m[0]);
  if (found.length) {
    for (const w of ATTRIBUTE_WORDS) if (new RegExp(`\\b${w}\\b`).test(src)) add(w);
  }
  return found;
}

module.exports = { markers, ATTRIBUTE_WORDS };

'use strict';

const { visible: V } = require('./i18n');

// What the pipeline promises the user about its own last-mile text work is one sentence:
// "whitespace only, no token changed". Until now that was asserted in a message and proved
// offline over the sample corpus (tools/astclean_regression.js), which says nothing about
// the file sitting on the user's Desktop right now. This module is that proof, run per file.
//
// The claim being checked is deliberately narrow and it is the strongest one available:
// the significant-token sequence of the text before a whitespace-only rewrite has to be the
// sequence after it, token for token. Nothing here compares meaning - two Lua programs can
// share a token stream and disagree on everything (that is what an obfuscated file is), and
// no amount of token counting proves a deobfuscated script behaves like the protected one.
// What it does prove is that the formatter, which is the last thing to touch the text before
// it is delivered, did not change the program.

const { tokenize } = require('./luafmt');

const COMMENT = { lcomment: 1, bcomment: 1, shebang: 1 };

// `kind:value` per token, joined - so `1` as a number never equals `1` inside a string.
function signature(text, withComments) {
  const out = [];
  for (const tk of tokenize(text)) {
    if (!withComments && COMMENT[tk.kind]) continue;
    out.push(`${tk.kind}:${tk.t}`);
  }
  return out;
}

const tokens = (text, withComments = true) => signature(text, withComments).join('\n');

// Where two token streams stop agreeing. Reported as the surrounding tokens rather than an
// index, because an index into a 1.6 MB file tells the reader nothing they can act on.
function firstDifference(before, after, withComments = true) {
  const a = signature(before, withComments);
  const b = signature(after, withComments);
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] === b[i]) continue;
    const ctx = (s) => s.slice(Math.max(0, i - 2), i + 3).join(' ');
    return { at: i, of: Math.max(a.length, b.length), before: ctx(a), after: ctx(b) };
  }
  if (a.length === b.length) return null;
  const tail = (s) => s.slice(n, n + 3).join(' ');
  return { at: n, of: Math.max(a.length, b.length),
           before: a.length > b.length ? tail(a) : '', after: b.length > a.length ? tail(b) : '' };
}

// The gate used before a beautified file is handed over: the token stream has to come back
// the same, or the rewrite is refused. A lost comment is not a changed program, so the two
// reasons are named apart - but both refuse, because the promise the pipeline makes is about
// every token, not just the ones that execute.
function conserved(before, after) {
  const code = firstDifference(before, after, false);
  if (code) return { ok: false, why: 'code', diff: code };
  const all = firstDifference(before, after, true);
  if (all) return { ok: false, why: 'comment', diff: all };
  return { ok: true, tokens: signature(before, true).length, why: null, diff: null };
}

// One line a reader can act on: an index into a 1.6 MB file is useless, the tokens around
// the disagreement are not.
function describe(diff) {
  if (!diff) return '';
  const clip = (s) => (s.length > 90 ? `…${s.slice(-90)}` : s);
  if (!diff.before || !diff.after) {
    return V(`token #${diff.at}: ${diff.before ? `only before: ${clip(diff.before)}`
                                              : `only after: ${clip(diff.after)}`}`);
  }
  return V(`token #${diff.at}: before [${clip(diff.before)}] after [${clip(diff.after)}]`);
}

module.exports = { tokens, signature, firstDifference, conserved, describe };

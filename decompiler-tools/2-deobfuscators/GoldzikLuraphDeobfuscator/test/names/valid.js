'use strict';
/*
 * Checks that a tree is well formed after the passes have moved things around:
 *   - every variable is declared once and only used where its declaration is visible
 *   - no node occurs in two places (a later pass would change both)
 *   - break and continue stand inside a loop, return / break / continue at the end of their block
 *   - no function needs more than 200 locals at once
 *
 *   problems(main) -> [text]
 */
const { declared, loopVars, eachSub, eachExpr, eachBody, peakLocals } = require('../../lib/dec/scope');

const LAST = new Set(['return', 'break', 'continue']);

function problems(main) {
  const found = [];
  const seen = new Set(); // nodes
  const known = new Set(); // bindings ever declared
  const visible = new Set();
  const report = text => { if (found.length < 20) found.push(text); };
  const once = (node, what) => {
    if (seen.has(node)) report(`${what} occurs twice`);
    seen.add(node);
  };

  function declare(b) {
    if (known.has(b)) report(`${b.name} is declared twice`);
    known.add(b);
    visible.add(b);
  }

  function expression(e) {
    if (!e || typeof e.t !== 'string') return report(`not an expression: ${JSON.stringify(e)}`);
    once(e, `expression ${e.t}`);
    if (e.t === 'local_' && !visible.has(e.b)) report(`${e.b.name} is used outside its scope`);
    if (e.t === 'func') return func(e);
    eachSub(e, expression);
  }

  function func(f) {
    if (peakLocals(f) > 200) report(`${peakLocals(f)} locals in one function`);
    for (const p of f.params) declare(p);
    block(f.body, false);
    for (const p of f.params) visible.delete(p);
  }

  function block(list, inLoop, condition) {
    once(list, 'block');
    const own = [];
    list.forEach((s, i) => {
      once(s, `statement ${s.t}`);
      if (LAST.has(s.t) && i < list.length - 1) report(`${s.t} in the middle of a block`);
      if ((s.t === 'break' || s.t === 'continue') && !inLoop) report(`${s.t} outside a loop`);
      if (s.t === 'localfunc') {
        declare(s.b);
        own.push(s.b);
      }
      if (s.t !== 'repeat') eachExpr(s, expression);
      for (const b of s.t === 'local' ? declared(s) : []) {
        declare(b);
        own.push(b);
      }
      const inner = loopVars(s);
      inner.forEach(declare);
      eachBody(s, (b, role) => block(b, inLoop || role === 'loop' || role === 'repeat', s.t === 'repeat' ? s.c : null));
      for (const b of inner) visible.delete(b);
    });
    if (condition) expression(condition);
    for (const b of own) visible.delete(b);
  }

  func(main);
  return found;
}

module.exports = { problems };

'use strict';
// Things that are told apart by a field: if item.Type == "Sword" then swords[item.Name] = item elseif item.Type == "Gun" then ... end
const { unparen, fieldOf } = require('./nodes');
const { eachSub, eachExpr, eachBody } = require('../scope');

const SORT = /(?:^t|T)ype$|(?:^c|C)ategory$|(?:^k|K)ind$|(?:^r|R)arity$/;
const text = e => (e.t === 'str' ? e.v : '');

function tested(e) {
  e = unparen(e);
  if (e.t !== 'bin') return null;
  if (e.op === 'and') return tested(e.l) || tested(e.r);
  if (e.op !== '==') return null;
  const l = unparen(e.l), r = unparen(e.r);
  return (SORT.test(fieldOf(l) || '') && text(r)) || (SORT.test(fieldOf(r) || '') && text(l)) || null;
}

function collect(main) {
  const found = new Map();
  const block = (list, sort) => {
    const expr = e => {
      if (e.t === 'func') block(e.body, null);
      else eachSub(e, expr);
    };
    for (const s of list) {
      if (sort) found.set(s, sort);
      eachExpr(s, expr);
      if (s.t === 'if') {
        for (const { c, b } of s.cl) block(b, tested(c) || sort);
        if (s.els) block(s.els, sort);
      } else eachBody(s, body => block(body, sort));
    }
  };
  block(main.body, null);
  return found;
}

/** "Sword" when the statement only happens to things of this sort, else undefined. */
function sortOf(n, s) {
  if (!n.sorts) n.sorts = collect(n.c.main.node);
  return n.sorts.get(s);
}

module.exports = { sortOf };

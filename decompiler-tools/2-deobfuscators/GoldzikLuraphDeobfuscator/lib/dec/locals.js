'use strict';
/*
 * Places the declarations of local variables: in the innermost statement list around all uses, at the first of them, but outside of
 * every loop that hands the value on from one iteration to the next. Everything else is a fresh variable per iteration, which is
 * also what closures made in the loop expect.
 */
const A = require('./ast');

class Declarer {
  constructor(params) {
    this.known = new Set(params); // declared by something else than `local`: parameters, loop variables, flags
    this.places = new Map(); // binding -> { list, at }
  }

  // info of a statement list: { list, up, at: index of the statement around it in the list above, depth, live }
  scan(list, up = null, at = 0, live = null) {
    const info = { list, up, at, live, depth: up ? up.depth + 1 : 0, declare: null };
    if (!up) this.root = info;
    list.forEach((s, i) => this.statement(s, info, i));
    return info;
  }

  statement(s, info, i) {
    const inner = (list, live) => this.scan(list, info, i, live);
    const exprs = a => { for (const e of a) this.expr(e, info, i); };
    switch (s.t) {
      case 'local': exprs(s.r); s.vs.forEach(b => this.known.add(b)); return;
      case 'assign': exprs(s.l); exprs(s.r); return;
      case 'call': this.expr(s.e, info, i); return;
      case 'return': exprs(s.r); return;
      case 'do': inner(s.b); return;
      case 'if': for (const c of s.cl) { this.expr(c.c, info, i); inner(c.b); } if (s.els) inner(s.els); return;
      case 'while': this.expr(s.c, info, i); inner(s.b, s.live); return;
      case 'fornum': exprs(s.c ? [s.a, s.b, s.c] : [s.a, s.b]); this.known.add(s.v); inner(s.body, s.live); return;
      case 'forin': exprs(s.ex); s.vs.forEach(b => this.known.add(b)); inner(s.body, s.live); return;
    }
  }

  expr(e, info, i) {
    switch (e.t) {
      case 'local_': this.mention(e.b, info, i); return;
      case 'index': this.expr(e.o, info, i); this.expr(e.k, info, i); return;
      case 'bin': this.expr(e.l, info, i); this.expr(e.r, info, i); return;
      case 'un': case 'paren': this.expr(e.e, info, i); return;
      case 'ifexp': this.expr(e.c, info, i); this.expr(e.a, info, i); this.expr(e.b, info, i); return;
      case 'call': this.expr(e.f, info, i); for (const x of e.a) this.expr(x, info, i); return;
      case 'method': this.expr(e.o, info, i); for (const x of e.a) this.expr(x, info, i); return;
      case 'table': for (const x of e.it) { if (x.k) this.expr(x.k, info, i); this.expr(x.v, info, i); } return;
      case 'func': for (const b of e.free) this.mention(b, info, i); return;
    }
  }

  mention(b, info, i) {
    if (this.known.has(b)) return;
    let place = this.places.get(b);
    if (!place) { this.places.set(b, { info, at: i }); return; }
    // the innermost list around both
    while (place.info !== info) {
      if (place.info.depth >= info.depth) { place.at = place.info.at; place.info = place.info.up; } else { i = info.at; info = info.up; }
    }
    place.at = Math.min(place.at, i);
  }

  declare(isOwn) {
    const lists = new Map();
    for (const [b, place] of this.places) {
      if (this.known.has(b) || !isOwn(b)) continue;
      for (let l = place.info; l; l = l.up) if (l.live && l.live.has(b)) { place.info = l.up; place.at = l.at; }
      const { info } = place;
      if (!lists.has(info)) lists.set(info, new Map());
      const at = lists.get(info);
      if (!at.has(place.at)) at.set(place.at, []);
      at.get(place.at).push(b);
    }
    for (const [info, at] of lists) this.insert(info.list, at);
  }

  insert(list, at) {
    const old = list.splice(0);
    old.forEach((s, i) => {
      const names = at.get(i);
      if (names) s = this.convert(s, names, list);
      list.push(s);
    });
  }

  // `x = e` as the first mention of x becomes `local x = e`; everything else is declared in front
  convert(s, names, list) {
    const rest = new Set(names);
    if (s.t === 'assign' && s.l.every(e => e.t === 'local_' && rest.has(e.b)) && new Set(s.l.map(e => e.b)).size === s.l.length) {
      const targets = s.l.map(e => e.b), mentioned = new Set();
      mentionedIn(s.r, mentioned);
      if (!targets.some(b => mentioned.has(b))) {
        targets.forEach(b => rest.delete(b));
        s = s.r[0].t === 'func' && targets.length === 1 ? A.sLocalFunc(targets[0], s.r[0]) : A.sLocal(targets, s.r);
      } else if (targets.length === 1 && s.r[0].t === 'func') {
        rest.delete(targets[0]);
        s = A.sLocalFunc(targets[0], s.r[0]);
      }
    }
    if (rest.size) list.push(A.sLocal([...rest], []));
    return s;
  }
}

function mentionedIn(exprs, out) {
  const go = e => {
    switch (e.t) {
      case 'local_': out.add(e.b); return;
      case 'index': go(e.o); go(e.k); return;
      case 'bin': go(e.l); go(e.r); return;
      case 'un': case 'paren': go(e.e); return;
      case 'ifexp': go(e.c); go(e.a); go(e.b); return;
      case 'call': go(e.f); e.a.forEach(go); return;
      case 'method': go(e.o); e.a.forEach(go); return;
      case 'table': for (const x of e.it) { if (x.k) go(x.k); go(x.v); } return;
      case 'func': for (const b of e.free) out.add(b); return;
    }
  };
  exprs.forEach(go);
}

/**
 * Adds `local` statements to the body of a function.
 * @param {object[]} body statements; loops carry `live`, the set of bindings that keep their value from one iteration to the next
 * @param {object[]} params parameter bindings
 * @param {(b) => boolean} isOwn false for bindings of enclosing functions
 */
function declareLocals(body, params, isOwn) {
  const d = new Declarer(params);
  d.scan(body);
  d.declare(isOwn);
}

module.exports = { declareLocals };

'use strict';
// One walk over the AST that records, for every variable and function, where its values come from and how it is used.
// names.js and its rule modules only look at these records, never at the tree as a whole.
const { eachSub, eachExpr, eachBody } = require('../scope');

// role: 'param' | 'local' | 'func' (local function) | 'num' (numeric loop) | 'gen' (generic loop)
// defs: [{e, i, s, loop}]  value sources: the i-th result of expression e (e is null for "local x" without a value)
// uses: [{r, p, x, F, s, loop}]  r = role of the use, p = parent node, x = detail:
//   field name | setfield {name, v} | idx key | setidx {k, v} | key object | method name | call | arg index | bin side | un | cond | item {k, table}
//   init variable | assign target | ret index | iter | for | stat
class V {
  constructor(b, role, F, order) {
    this.b = b; this.role = role; this.F = F; this.order = order;
    this.defs = []; this.uses = []; this.writes = 0; this.captured = false; this.loop = null; this.loopIndex = 0; this.paramIndex = -1;
    this.fn = null; this.decl = null; this.declIndex = 0; this.compound = false;
    this.kind = null; this.name = null; this.score = 0; this.alts = null; this.udim2 = false;
  }
}

// A function: params, returned lists, call sites, what it does (acts), the variable or field that holds it.
class F {
  constructor(node, parent, order) {
    this.node = node; this.parent = parent; this.order = order;
    this.params = []; this.rets = []; this.calls = []; this.acts = []; this.results = [];
    this.v = null; this.slot = null; this.role = null; this.p = null; this.x = null; this.stat = null; this.inline = false;
    this.loops = []; this.looped = false; // while and repeat loops; is there a loop of any kind?
    this.name = null; this.score = 0; this.alts = null; this.busy = false; this.ctx = null;
    this.globals = new Set(); // globals used in it or in a function inside
  }
}

// A named field of a table ("tbl.Notify"): the function stored there, everything assigned to it.
class Slot { constructor(path, name) { this.path = path; this.name = name; this.fn = null; this.fns = 0; this.defs = []; } }

const RUNS_NOW = new Set(['pcall', 'xpcall', 'spawn', 'delay', 'task.spawn', 'task.defer', 'task.delay', 'coroutine.wrap', 'coroutine.create',
  'CreateThread', 'Citizen.CreateThread', 'SetTimeout', 'Citizen.SetTimeout']);

class Collector {
  constructor(main) {
    this.vars = new Map(); this.funcs = []; this.slots = new Map(); this.byName = new Map(); this.globals = new Set(); this.calls = [];
    this.sets = []; this.raw = []; this.byNode = new Map(); this.order = 0; this.callees = new Map(); this.aliases = new Map();
    this.valueOf = new Map(); // call -> variable that gets its (first) result
    this.placeOf = new Map(); // call -> where its result goes: { r, p, x } as in the uses of a variable
    this.F = null; this.s = null; this.loop = null;
    this.main = this.func(main, null, null, 'main', null);
    this.link();
  }

  variable(b, role) {
    const v = new V(b, role, this.F, this.order++); this.vars.set(b, v); return v;
  }
  get(b) { return this.vars.get(b) || this.variable(b, 'local'); }

  // ---- expressions ----
  use(b, r, p, x) {
    const v = this.get(b); if (this.F !== v.F) v.captured = true;
    v.uses.push({ r, p, x, F: this.F, s: this.s, loop: this.loop });
  }

  expr(e, r, p, x) {
    switch (e.t) {
      case 'nil': case 'true': case 'false': case 'num': case 'str': case 'vararg': return;
      case 'local_': this.use(e.b, r, p, x); return;
      case 'global': this.usesGlobal(e.v); return;
      case 'raw': this.raw.push(e.s); return;
      case 'paren': this.expr(e.e, r, p, x); return;
      case 'func': this.func(e, r, p, x, this.s); return;
      case 'index':
        if (e.k.t === 'str') {
          this.expr(e.o, 'field', e, e.k.v);
          this.coordinate(e);
        }
        else { this.expr(e.o, 'idx', e, e.k); this.expr(e.k, 'key', e, e.o); }
        return;
      case 'call':
        this.placeOf.set(e, { r, p, x, s: this.s });
        this.calls.push({ node: e, F: this.F, s: this.s, loop: this.loop }); this.act('call', e);
        this.expr(e.f, 'call', e, null); e.a.forEach((a, i) => this.expr(a, 'arg', e, i)); return;
      case 'method':
        this.calls.push({ node: e, F: this.F, s: this.s, loop: this.loop }); this.act('method', e);
        this.expr(e.o, 'method', e, e.name); e.a.forEach((a, i) => this.expr(a, 'arg', e, i)); return;
      case 'bin':
        // a value flows through "x or default" and "x and x.y" to wherever the whole expression goes
        if (e.op === 'or') { this.expr(e.l, r, p, x); this.note(e.l, 'cond', e); this.expr(e.r, r, p, x); return; }
        if (e.op === 'and') { this.expr(e.l, 'cond', e, null); this.expr(e.r, r, p, x); return; }
        this.expr(e.l, 'bin', e, 'l'); this.expr(e.r, 'bin', e, 'r'); return;
      case 'un': this.expr(e.e, e.op === 'not' ? 'cond' : 'un', e, e.op); return;
      case 'ifexp': this.expr(e.c, 'cond', e, null); this.expr(e.a, r, p, x); this.expr(e.b, r, p, x); return;
      case 'table': for (const it of e.it) { if (it.k) this.expr(it.k, 'tkey', e, it); this.expr(it.v, 'item', e, it); } return;
      default: eachSub(e, y => this.expr(y, 'other', e, null));
    }
  }
  // x.Y.Offset: only a UDim2 has that
  coordinate({ o, k }) {
    if (!/^(?:Scale|Offset)$/.test(k.v) || o.t !== 'index' || o.o.t !== 'local_' || !/^(?:X|Y|Width|Height)$/.test(o.k.v)) return;
    this.get(o.o.b).udim2 = true;
  }
  usesGlobal(name) { this.globals.add(name); for (let f = this.F; f; f = f.parent) f.globals.add(name); }
  note(e, r, p) { if (e.t === 'local_') this.use(e.b, r, p, null); }

  // Something the function (or a closure it runs right away) does.
  act(k, node, value) { for (let f = this.F; f; f = f.inline ? f.parent : null) f.acts.push({ k, node, value, loop: this.loop, s: this.s }); }

  func(node, r, p, x, s) {
    const f = new F(node, this.F, this.funcs.length); this.funcs.push(f); this.byNode.set(node, f);
    f.role = r; f.p = p; f.x = x; f.stat = s;
    f.inline = r === 'arg' && p.t === 'call' && RUNS_NOW.has(globalPath(p.f)) || (r === 'call');
    const old = [this.F, this.s, this.loop]; this.F = f; this.loop = null;
    node.params.forEach((b, i) => { const v = this.variable(b, 'param'); v.paramIndex = i; f.params.push(v); });
    this.block(node.body);
    [this.F, this.s, this.loop] = old;
    return f;
  }

  // ---- statements ----
  define(b, e, i, s) { const v = this.get(b); this.result(v, e, i); v.defs.push({ e, i, s, loop: this.loop, F: this.F }); return v; }

  result(v, e, i) {
    while (e && (e.t === 'paren' || (e.t === 'bin' && (e.op === 'and' || e.op === 'or')))) e = e.t === 'paren' ? e.e : e.op === 'and' ? e.r : e.l;
    if (e && !i && (e.t === 'call' || e.t === 'method')) this.valueOf.set(e, v);
  }

  // Pairs targets with the expressions giving their values; the last call or ... fills the rest.
  values(n, r, f) {
    for (let i = 0; i < n; i++) {
      if (i < r.length - 1 || (i === r.length - 1)) f(i, r[i], 0);
      else { const last = r[r.length - 1]; const multi = last && (last.t === 'call' || last.t === 'method' || last.t === 'vararg'); f(i, multi ? last : null, multi ? i - r.length + 1 : 0); }
    }
  }

  block(list) { for (const s of list) this.stat(s); }

  body(list, loop) { const old = this.loop; if (loop) this.loop = loop; this.block(list); this.loop = old; }

  stat(s) {
    this.s = s;
    switch (s.t) {
      case 'local': {
        const vs = s.vs.map(b => this.variable(b, 'local')); vs.forEach((v, i) => { v.decl = s; v.declIndex = i; });
        s.r.forEach((e, i) => this.expr(e, 'init', s, vs[i] || null)); this.s = s;
        this.values(vs.length, s.r, (i, e, k) => { this.result(vs[i], e, k); vs[i].defs.push({ e, i: k, s, loop: this.loop, F: this.F, first: true }); });
        return;
      }
      case 'localfunc': {
        const v = this.variable(s.b, 'func'); v.decl = s; v.defs.push({ e: s.f, i: 0, s, loop: this.loop, F: this.F, first: true });
        this.func(s.f, 'init', s, v, s); return;
      }
      case 'assign': {
        this.values(s.l.length, s.r, (i, e, k) => {
          const l = s.l[i];
          if (l.t === 'local_') { const v = this.define(l.b, e, k, s); v.writes++; if (this.F !== v.F) v.captured = true; } else {
            this.act('set', l, e); if (e) this.sets.push([l, e]);
            if (l.t === 'index') {
              if (l.k.t === 'str') this.expr(l.o, 'setfield', l, { name: l.k.v, v: e }); else { this.expr(l.o, 'setidx', l, { k: l.k, v: e }); this.expr(l.k, 'key', l, l.o); }
            } else if (l.t === 'global') this.usesGlobal(l.v);
          }
        });
        s.r.forEach((e, i) => { this.s = s; this.expr(e, 'assign', s, s.l[i] || null); }); return;
      }
      case 'compound': {
        const l = s.l;
        if (l.t === 'local_') { const v = this.define(l.b, { t: 'bin', op: s.op, l, r: s.r }, 0, s); v.writes++; v.compound = true; if (this.F !== v.F) v.captured = true; } else {
          this.act('set', l, { t: 'bin', op: s.op, l, r: s.r }); this.expr(l, 'other', s, null);
        }
        this.expr(s.r, 'bin', { t: 'bin', op: s.op, l, r: s.r }, 'r'); return;
      }
      case 'call': this.expr(s.e, 'stat', s, null); return;
      case 'return': this.F.rets.push(s.r); s.r.forEach((e, i) => { this.s = s; this.expr(e, 'ret', s, i); }); return;
      case 'if': for (const c of s.cl) { this.s = s; this.expr(c.c, 'cond', s, null); this.body(c.b, null); } if (s.els) this.body(s.els, null); return;
      case 'while': this.F.looped = true; this.F.loops.push(s); this.expr(s.c, 'cond', s, null); this.body(s.b, s); return;
      case 'repeat': this.F.looped = true; this.F.loops.push(s); this.body(s.b, s); this.s = s; this.expr(s.c, 'cond', s, null); return;
      case 'do': this.body(s.b, null); return;
      case 'fornum': {
        this.F.looped = true;
        this.expr(s.a, 'for', s, 'a'); this.expr(s.b, 'for', s, 'b'); if (s.c) this.expr(s.c, 'for', s, 'c');
        const v = this.variable(s.v, 'num'); v.loop = s; this.body(s.body, s); return;
      }
      case 'forin': {
        this.F.looped = true;
        s.ex.forEach((e, i) => this.expr(e, i === 0 && s.ex.length === 1 ? 'iter' : i === 1 ? 'iter' : 'other', s, null));
        s.vs.forEach((b, i) => { const v = this.variable(b, 'gen'); v.loop = s; v.loopIndex = i; }); this.body(s.body, s); return;
      }
      case 'break': case 'continue': case 'goto': case 'label': case 'comment': case 'blank': case 'type': return;
      case 'localin': { // local a, b in t (CfxLua): fields of t under the variables' own names
        this.expr(s.e, 'other', s, null);
        s.vs.forEach((b, i) => { const v = this.variable(b, 'local'); v.decl = s; v.declIndex = i; v.fixed = true; });
        return;
      }
      case 'rawst': this.raw.push(s.s); return;
      default: eachExpr(s, e => this.expr(e, 'other', s, null)); eachBody(s, b => this.body(b, null));
    }
  }

  // ---- links between functions, fields and calls ----
  // "L12.Module.Notify" for a field path that starts at a local, "Gstring.format" for a global one; constant aliases are followed.
  path(e, depth = 0) {
    switch (e.t) {
      case 'global': return 'G' + e.v;
      case 'paren': return this.path(e.e, depth);
      case 'index': { if (e.k.t !== 'str') return null; const p = this.path(e.o, depth); return p && p + '.' + e.k.v; }
      case 'local_': {
        const v = this.vars.get(e.b); if (!v) return null;
        if (this.aliases.has(v)) return this.aliases.get(v);
        let alias = 'L' + v.order;
        this.aliases.set(v, alias); // stops at cycles
        if (v.defs.length === 1 && v.role === 'local' && v.defs[0].e && v.defs[0].i === 0 && depth < 8) {
          const d = v.defs[0].e; if (d.t === 'index' || d.t === 'global' || d.t === 'local_') { const p = this.path(d, depth + 1); if (p) alias = p; }
        }
        if (v.defs.length === 1 && v.role === 'local' && v.defs[0].e) {
          const lib = this.library(v.defs[0].e, v.defs[0].i);
          if (lib) alias = 'G' + lib;
        }
        this.aliases.set(v, alias);
        return alias;
      }
    }
    return null;
  }
  // The library the i-th result of a call is: require("ffi"), pcall(require, "ffi"), try("ffi") when try is a function around require
  library(e, i) {
    const x = this.required(e, i), name = x && x.t === 'str' ? x.v.toLowerCase().replace(/^gamesense\//, '') : '';
    return Object.prototype.hasOwnProperty.call(LIBRARIES, name) ? LIBRARIES[name] : null;
  }
  /** The argument that names the module when the i-th result of the call is a loaded module, else null. */
  required(e, i = 0) {
    while (e && e.t === 'paren') e = e.e;
    if (!e || e.t !== 'call') return null;
    const f = e.f.t === 'paren' ? e.f.e : e.f;
    if (f.t === 'global') {
      if (f.v === 'require') return i === 0 ? e.a[0] || null : null;
      return f.v === 'pcall' && i === 1 && isRequire(e.a[0]) ? e.a[1] || null : null;
    }
    if (i !== 0) return null;
    const own = f.t === 'func' ? this.byNode.get(f) : f.t === 'local_' && this.vars.get(f.b) ? this.vars.get(f.b).fn : null;
    const k = own ? this.requires(own) : -1;
    return k >= 0 ? e.a[k] || null : null;
  }
  /** The parameter that a small function around require hands to it, -1 for all other functions. */
  requires(f) {
    if (f.requires !== undefined) return f.requires;
    f.requires = -1;
    if (f.acts.length > 6 || !f.rets.some(r => r.length)) return -1;
    for (const { k, node } of f.acts) {
      const x = k !== 'call' ? null : isRequire(node.f) ? node.a[0] : node.f.t === 'global' && node.f.v === 'pcall' && isRequire(node.a[0]) ? node.a[1] : null;
      if (x && x.t === 'local_') f.requires = f.params.findIndex(p => p.b === x.b);
    }
    return f.requires;
  }
  slot(path) {
    let s = this.slots.get(path);
    if (!s) { // a global function is its own field: "Gclamp"
      const dot = path.lastIndexOf('.');
      s = new Slot(path, dot >= 0 ? path.slice(dot + 1) : path[0] === 'G' ? path.slice(1) : '');
      this.slots.set(path, s);
    }
    return s;
  }
  store(path, e) {
    const s = this.slot(path); s.defs.push(e);
    if (e.t === 'func') {
      const f = this.byNode.get(e); s.fn = f; s.fns++; if (!f.slot) f.slot = s;
      const l = this.byName.get(s.name) || []; l.push(f); this.byName.set(s.name, l);
    } else if (e.t === 'table') this.fields(path, e);
    else if (e.t === 'local_') { const v = this.vars.get(e.b); if (v && v.fn) { s.fn = v.fn; s.fns++; } }
  }
  fields(path, table) { for (const it of table.it) if (it.k && it.k.t === 'str') this.store(path + '.' + it.k.v, it.v); }

  link() {
    for (const v of this.vars.values()) {
      const fs = v.defs.filter(d => d.e && d.e.t !== 'nil');
      if (fs.length === 1 && fs[0].e.t === 'func') { v.fn = this.byNode.get(fs[0].e); v.fn.v = v; }
    }
    for (const v of this.vars.values()) {
      for (const d of v.defs) if (d.e && d.e.t === 'table') this.fields('L' + v.order, d.e);
    }
    for (const [target, value] of this.sets) { const p = this.path(target); if (p) this.store(p, value); }
    for (const c of this.calls) { const f = this.callee(c.node); if (f) f.calls.push(c); }
    for (const v of this.vars.values()) for (const d of v.defs) if (d.e && (d.e.t === 'call' || d.e.t === 'method')) { const f = this.callee(d.e); if (f) f.results.push({ v, i: d.i }); }
  }

  // The function a call runs, when that is known.
  callee(c) {
    const known = this.callees.get(c);
    if (known !== undefined) return known;
    let f = null;
    if (c.t === 'call') {
      const e = c.f.t === 'paren' ? c.f.e : c.f;
      if (e.t === 'local_') { const v = this.vars.get(e.b); f = v && v.fn || null; } else if (e.t === 'func') f = this.byNode.get(e) || null;
      if (!f && (e.t === 'index' || e.t === 'local_' || e.t === 'global')) { const p = this.path(e); const s = p && this.slots.get(p); if (s && s.fns === 1) f = s.fn; }
      if (!f && e.t === 'index' && e.k.t === 'str') f = this.unique(e.k.v);
    } else {
      const p = this.path(c.o), s = p && this.slots.get(p + '.' + c.name); if (s && s.fns === 1) f = s.fn;
      if (!f) f = this.unique(c.name);
    }
    this.callees.set(c, f);
    return f;
  }
  unique(name) { const l = this.byName.get(name); return l && l.length === 1 && name.length > 3 ? l[0] : null; }
}

// Libraries that some hosts have as globals and others load: require("ffi").new is ffi.new, require("socket.http").request is http.request.
const LIBRARIES = { ffi: 'ffi', bit: 'bit', bit32: 'bit32', json: 'json', cjson: 'cjson', 'cjson.safe': 'cjson', dkjson: 'json', rapidjson: 'json', lunajson: 'json', http: 'http',
  'socket.http': 'http', 'ssl.https': 'https', socket: 'socket', lfs: 'lfs', lpeg: 'lpeg', vector: 'vector', base64: 'base64', clipboard: 'clipboard',
  pui: 'pui', csgo_weapons: 'csgo_weapons', antiaim_funcs: 'antiaim_funcs', images: 'images', entity: 'entity' };
const isRequire = e => Boolean(e) && e.t === 'global' && e.v === 'require';

// "string.format" for a call through globals, '' otherwise.
function globalPath(e) {
  if (e.t === 'global') return e.v;
  if (e.t === 'index' && e.k.t === 'str') { const p = globalPath(e.o); return p && p + '.' + e.k.v; }
  return '';
}

module.exports = { Collector, V, F, Slot, globalPath };

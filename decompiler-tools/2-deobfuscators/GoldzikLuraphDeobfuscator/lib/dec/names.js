'use strict';
/*
 * Gives the local variables of a decompiled script the names a person would choose.
 *
 *   renameLocals(ast, { target, onError }) -> { renamed, functions, kept }      target: 'roblox' (default), 'fivem', 'lua51', ...
 *   separateNames(ast)                                                          keeps the names, only what hides something needed gets a number
 *
 * naming/infer.js proposes names, this file hands them out: no name hides a variable that is needed, a global the script uses, a builtin
 * or a keyword, so every reference keeps its meaning whatever the proposals are. The result is checked once more at the end.
 * Two variables in sight of each other share a name only where nobody can take one for the other: in a function that does not mention
 * the outer one, for results that are done with before the next one is declared (local args = ..., local success, err = ...), for the same
 * thing fetched again (local character = player.Character), and in "local size = size or 5", which may hide the parameter it takes over
 * when nobody asks for the parameter afterwards. In the same way "local syn = syn" may hide the global it keeps.
 *
 * With onError a variable whose rules fail gets a name of last resort, and all of them keep the names they have when something else fails.
 */
const { eachSub, eachExpr, eachBody, declared, loopVars } = require('./scope');
const { Namer } = require('./naming/infer');
const { KEYWORDS, BUILTINS, cap, isId } = require('./naming/words');
const { unparen, sameAs } = require('./naming/nodes');
const { inSteps } = require('./steps');

// Names of last resort, by role and kind of value.
const FALLBACK = { string: 'text', number: 'number', boolean: 'flag', table: 'list', function: 'callback', instance: 'object', vector: 'vector3' };
const MACHINE_NAME = /^(?:v|p|r|l|a|t|f|u|up|var|arg|reg|tmp|fn|func|local|upval|param|_)_?\d+(?:_\d+)*$|^[Il1O0_]{4,}$|^_0x[0-9a-f]+$/i;
const WEAK = 28; // below this score a proposal is no better than a fallback name
// Results that are used on the spot: the next one of the same block may have the same name, as in every hand-written script.
const ON_THE_SPOT = new Set(['args', 'success', 'ok', 'err', 'result', 'results', 'response', 'request', 'returned', 'packed', 'tween', 'tweenInfo', 'match',
  'found', 'choice', 'text', 'number', 'flag', 'value', 'list', 'object', 'item', 'entry', 'data', 'json', 'contents', 'body', 'url', 'distance', 'info', 'payload',
  'headers', 'embed', 'message', 'byte', 'bits', 'char', 'remainder', 'difference', 'ratio', 'failed', 'isDone', 'startIndex', 'endIndex']);

// Where the variables are declared, mentioned and out of sight again: numbers that count up in the order of the source.
class Places {
  constructor(main) {
    this.now = 0;
    this.vars = new Map(); // binding -> { from, to, uses }
    this.globals = new Map(); // name -> where it is mentioned
    this.functions = new Map(); // function node -> { from, to }
    this.function(main);
  }

  function(node) {
    const place = { from: ++this.now, to: 0 };
    this.functions.set(node, place);
    this.block(node.body, node.params, null);
    place.to = ++this.now;
  }

  expr(e) {
    if (e.t === 'func') this.function(e);
    else if (e.t === 'local_') {
      const place = this.vars.get(e.b);
      if (place) place.uses.push(++this.now);
    } else if (e.t === 'global') this.globals.set(e.v, [...(this.globals.get(e.v) || []), ++this.now]);
    else eachSub(e, x => this.expr(x));
  }

  block(list, extra, after) {
    const open = [];
    const show = b => { const place = { from: ++this.now, to: 0, uses: [] }; this.vars.set(b, place); open.push(place); };
    extra.forEach(show);
    for (const s of list) {
      if (s.t === 'localfunc') show(s.b);
      if (s.t !== 'repeat') eachExpr(s, x => this.expr(x));
      if (s.t !== 'localfunc') declaredBy(s).forEach(show);
      if (s.t === 'repeat') this.block(s.b, [], s.c);
      else eachBody(s, body => this.block(body, loopVars(s), null));
    }
    if (after) this.expr(after);
    this.now++;
    for (const place of open) place.to = this.now;
  }

  /** Is the variable mentioned between two places? */
  mentioned(b, from, to) {
    const place = this.vars.get(b);
    return !place || place.uses.some(p => p > from && p < to);
  }

  /** Is a global of this name mentioned where the variable can be seen? */
  needsGlobal(name, b) {
    const place = this.vars.get(b);
    return !place || (this.globals.get(name) || []).some(p => p > place.from && p < place.to);
  }

  /** Of two variables of a block: is the first one done with when the second one is declared? */
  follow(a, b) {
    const x = this.vars.get(a), y = this.vars.get(b);
    if (!x || !y) return false;
    return x.from < y.from ? !this.mentioned(a, y.from, y.to) : !this.mentioned(b, x.from, x.to);
  }
}

class Assigner {
  constructor(main, namer) {
    this.namer = namer;
    this.vars = namer.vars;
    this.visible = new Map(); // name -> variable, for everything in scope at the current position
    this.places = new Places(main);
    this.used = new Set(namer.c.globals); // names that stand for a global somewhere in the script
    for (const text of namer.c.raw) for (const w of text.match(/[A-Za-z_]\w*/g) || []) this.used.add(w);
    this.forbidden = new Set([...KEYWORDS, ...BUILTINS, ...this.used]);
    this.blank = this.forbidden.has('_') ? null : '_';
    this.renamed = 0;
    this.function(main);
  }

  function(node) {
    this.block(node.body, node.params, node);
  }

  // Names everything declared directly in the block (with the loop variables or parameters in front of it), best proposals first,
  // then goes through the nested blocks and functions with the names visible there.
  block(list, extra, func) {
    const group = extra.map(b => this.vars.get(b));
    for (const s of list) for (const b of declaredBy(s)) group.push(this.vars.get(b));
    this.name(group, func);

    const shown = [];
    const show = b => {
      if (b.name === '_') return;
      shown.push([b.name, this.visible.get(b.name)]);
      this.visible.set(b.name, this.vars.get(b));
    };
    extra.forEach(show);
    const expr = e => {
      if (e.t === 'func') this.function(e);
      else eachSub(e, expr);
    };
    for (const s of list) {
      declaredBy(s).forEach(show);
      if (s.t !== 'repeat') eachExpr(s, expr);
      eachBody(s, body => this.block(body, loopVars(s), null));
      if (s.t === 'repeat') eachExpr(s, expr);
    }
    for (const [name, old] of shown.reverse()) {
      if (old) this.visible.set(name, old);
      else this.visible.delete(name);
    }
  }

  name(group, func) {
    const taken = new Map(); // name -> variables of this block
    const best = new Map(); // of two parameters with the same name the first gets it: function(position, otherPosition)
    for (const v of group) if (v.role === 'param' && v.name && v.score >= WEAK) best.set(v.name, Math.max(best.get(v.name) || 0, v.score));
    const rank = v => (v.role === 'param' && v.score >= WEAK && best.get(v.name)) || v.score;
    const order = group.map((v, i) => [v, i]).sort((a, b) => rank(b[0]) - rank(a[0]) || a[1] - b[1]);
    const give = (v, name) => {
      if (name !== '_') taken.set(name, [...(taken.get(name) || []), v]);
      if (v.b.name !== name) this.renamed++;
      v.b.name = name;
    };
    const done = new Set(), heirs = new Map(); // variable -> the local that takes its value and its name
    for (const v of group) {
      const w = takenOver(this.vars, v);
      if (w && (w.name === v.name || !v.name || v.score < WEAK) && w.name && w.score >= WEAK) heirs.set(w, v);
    }
    for (const v of heirs.values()) done.add(v);
    for (const [v] of order) {
      if (done.has(v)) continue;
      const together = this.results(v, taken);
      for (const [w, name] of together || [[v, this.choose(v, taken, func)]]) {
        give(w, name);
        done.add(w);
      }
    }
    for (const [w, v] of heirs) give(v, w.b.name === '_' || w.b.name === 'self' ? this.choose(v, taken, func) : w.b.name);
  }

  // local r2, g2, b2 = hexToRgb(hex): when one of these letters needs a number, all of them get the same
  results(v, taken) {
    if (v.role !== 'local' || !v.decl || v.decl.vs.length < 2 || v.decl.r.length !== 1) return null;
    const all = v.decl.vs.map(b => this.vars.get(b)).filter(w => !this.blank || !isPlaceholder(w));
    if (all.length < 2 || !all.includes(v) || !all.every(w => w.name && w.name.length < 3 && w.score >= WEAK && isId(w.name))) return null;
    const later = new Map(taken), names = all.map(w => {
      const name = this.choose(w, later, null);
      later.set(name, [...(later.get(name) || []), w]);
      return name;
    });
    const kinds = new Set(names.map((name, i) => (name === all[i].name ? 'plain' : /^\w{1,2}?\d+$/.test(name) ? name.replace(/^\D+/, '') : 'other')));
    if (kinds.size === 1) return all.map((w, i) => [w, names[i]]);
    const isFree = name => !taken.has(name) && !this.visible.has(name) && !this.forbidden.has(name);
    for (const w of all) { // originX, originY, originZ
      for (const name of (w.alts || []).filter(x => x.endsWith(cap(w.name)) && x.length > w.name.length)) {
        const prefix = name.slice(0, -w.name.length);
        if (all.every(x => isFree(prefix + cap(x.name)))) return all.map(x => [x, prefix + cap(x.name)]);
      }
    }
    for (let i = 2; i < 100; i++) {
      if (all.every(w => isFree(w.name + i))) return all.map(w => [w, w.name + i]);
    }
    return null;
  }

  choose(v, taken, func) {
    const free = name => (!taken.has(name) || this.mayFollow(taken.get(name), v, name)) && (!this.visible.has(name) || this.isApart(this.visible.get(name), v)) &&
      (!this.forbidden.has(name) || this.mayHide(v, name));
    if (v.name === 'self' && func && v.b === func.params[0]) {
      if (free('self')) return 'self';
      if (func.self && !this.usesOuter(func, this.visible.get('self'))) return 'self';
      func.self = false; // "function t:m()" would hide the outer self it needs
    }
    if (this.blank && isPlaceholder(v)) return '_';
    const proposals = v.name && v.score >= WEAK ? [v.name, ...(v.alts || [])] : [];
    for (const name of proposals) if (isId(name) && free(name)) return name;
    if (proposals.length && (v.role === 'gen' || v.role === 'param')) {
      const other = 'other' + cap(v.name);
      const isPair = taken.has(v.name) && /^(?:creature|npc|position|coords|version)$/.test(v.name); // function(position, otherPosition)
      if ((isPair || /^(player|ped|vehicle|part|character|entity|object|item|child)$/.test(v.name)) && free(other)) return other;
    }
    return this.numbered(proposals.find(isId) || this.fallback(v), free);
  }

  // local args = { "Buy" } remote:FireServer(unpack(args)) local args = { "Sell" } ...
  mayFollow(others, v, name) {
    return !v.fn && others.every(w => !w.fn && (ON_THE_SPOT.has(name) || isFetchedAgain(w, v)) && this.places.follow(w.b, v.b));
  }

  // Is the variable in sight one of an outer function, which the function of the new variable has nothing to do with?
  isApart(outer, v) {
    if (outer.F === v.F || outer.fn || v.fn) return false;
    const place = this.places.functions.get(v.F.node);
    return !!place && !this.places.mentioned(outer.b, place.from, place.to);
  }

  // Globals whose name a local takes in everybody's code: local ffi = require("ffi"), local syn = syn, RegisterCommand("x", function(source, args)
  mayHide(v, name) {
    if (KEYWORDS.has(name)) return false;
    if (isKept(v, name)) return !this.namer.c.raw.length && !this.places.needsGlobal(name, v.b);
    if (name === 'source') return v.role === 'param' && !v.F.globals.has(name) && !this.namer.c.raw.length;
    const d = v.defs.length === 1 && v.defs[0].e;
    return !this.used.has(name) && !!d && d.t === 'call' && d.f.t === 'global' && d.f.v === 'require' && !!d.a[0] && d.a[0].t === 'str' && d.a[0].v.split(/[./\\]/).pop() === name;
  }

  fallback(v) {
    if (v.fn) return 'fn';
    return FALLBACK[v.kind] || (v.role === 'param' ? 'arg' : 'value');
  }

  numbered(base, free) {
    if (base !== 'fn' && base !== 'arg' && free(base)) return base;
    const stem = /\d$/.test(base) ? base + '_' : base;
    let i = base === 'fn' || base === 'arg' ? 1 : 2;
    while (!free(stem + i)) i++;
    return stem + i;
  }

  // Does the function, or one inside it, use the variable?
  usesOuter(func, v) {
    if (!v) return false;
    const f = this.namer.c.byNode.get(func);
    for (const u of [...v.uses, ...v.defs]) for (let g = u.F; g; g = g.parent) if (g === f) return true;
    return false;
  }
}

// local size = size or 5: the parameter whose only use this is, or null
function takenOver(vars, v) {
  if (v.role !== 'local' || !v.decl || v.decl.t !== 'local' || v.decl.vs.length !== 1 || v.decl.r.length !== 1) return null;
  const e = unparen(v.decl.r[0]), isDefault = e.t === 'bin' && e.op === 'or', from = isDefault ? unparen(e.l) : e, w = from.t === 'local_' ? vars.get(from.b) : null;
  if (!isDefault && v.defs.length > 1) return null; // it goes on from there
  return w && w.role === 'param' && w.F === v.F && !w.defs.length && !v.fn && w.uses.every(u => u.s === v.decl) ? w : null;
}

// local character = player.Character ... local character = player.Character: the same thing once more
function isFetchedAgain(a, b) {
  const [x, y] = [a, b].map(v => (v.role === 'local' && v.defs.length === 1 && !v.defs[0].i ? v.defs[0].e : null));
  return Boolean(x && y) && sameAs(x, y);
}

// local syn = syn: does the variable keep the global of this name?
function isKept(v, name) {
  const e = v.role === 'local' && v.decl && v.decl.t === 'local' && v.defs.length === 1 && !v.defs[0].i ? unparen(v.defs[0].e) : null;
  return Boolean(e) && e.t === 'global' && e.v === name;
}

// CfxLua's "local a, b in t" takes fields by name: its variables cannot be renamed, the collector marks them.
const declaredBy = s => (s.t === 'localin' ? s.vs : declared(s));

// A variable that only fills a position: "for _, v in", "local _, y = f()"
function isPlaceholder(v) {
  if (v.uses.length || v.captured) return false;
  if (v.role === 'num' || v.role === 'gen') return !v.defs.length;
  if (v.role === 'param') return !v.defs.length && v.score < 80;
  return v.role === 'local' && v.defs.length <= 1 && !!v.decl && v.decl.vs.length > 1;
}

// Resolves every name the way Lua does and collects the variables that hide one they must not hide.
class Resolver {
  constructor(main) {
    this.scope = new Map(); // name -> variables called that, innermost last
    this.open = []; // names in scope, in order
    this.wrong = new Set();
    this.block(main.body, main.params, null);
  }

  show(b) {
    const stack = this.scope.get(b.name);
    if (stack) stack.push(b);
    else this.scope.set(b.name, [b]);
    this.open.push(b.name);
  }

  find(name) {
    const stack = this.scope.get(name);
    return stack && stack.length ? stack[stack.length - 1] : null;
  }

  expr(e) {
    if (e.t === 'func') this.block(e.body, e.params, null);
    else if (e.t === 'local_') {
      const b = this.find(e.b.name);
      if (b !== e.b) this.wrong.add(b || e.b);
    } else if (e.t === 'global') {
      const b = this.find(e.v);
      if (b) this.wrong.add(b);
    } else eachSub(e, x => this.expr(x));
  }

  // after: condition of a repeat loop, it sees the locals of the body
  block(list, extra, after) {
    const mark = this.open.length;
    for (const b of extra) this.show(b);
    for (const s of list) {
      if (s.t === 'localfunc') this.show(s.b);
      if (s.t === 'repeat') {
        this.block(s.b, [], s.c);
        continue;
      }
      eachExpr(s, x => this.expr(x));
      if (s.t !== 'localfunc') for (const b of declaredBy(s)) this.show(b);
      eachBody(s, body => this.block(body, loopVars(s), null));
    }
    if (after) this.expr(after);
    while (this.open.length > mark) this.scope.get(this.open.pop()).pop();
  }
}

/** Variables whose name hides another one that is needed there. */
const conflicts = main => new Resolver(main).wrong;

/** The decompiler gives the parts of a variable that it splits the name of the whole: v24, v24_2, .. */
function separateNames(ast) {
  const main = ast.main || ast, original = new Map();
  let wrong = conflicts(main);
  for (let i = 2; wrong.size && i < 1000; i++) {
    for (const b of wrong) {
      if (!original.has(b)) original.set(b, b.name);
      b.name = `${original.get(b)}_${i}`;
    }
    wrong = conflicts(main);
  }
}

function looksNamed(namer) {
  let good = 0, all = 0;
  for (const v of namer.vars.values()) {
    if (v.b.name === '_' || v.b.name === 'self') continue;
    all++;
    if (!MACHINE_NAME.test(v.b.name) && v.b.name.length > 2) good++;
  }
  return all > 0 && good >= all * 0.6;
}

function choose(main, { target = 'roblox', keep, onError }) {
  const namer = new Namer(main, target), functions = namer.c.funcs.length;
  if (keep !== false && looksNamed(namer)) return { renamed: 0, functions, kept: true };
  namer.infer(onError);
  return { renamed: new Assigner(main, namer).renamed, functions, kept: false };
}

function renameLocals(ast, opt = {}) {
  const main = ast.main || ast, chosen = inSteps(main, () => choose(main, opt), opt.onError);
  separateNames(main); // nothing is left to do for new names, unless there is a bug in the assignment above
  return chosen || { renamed: 0, functions: 0, kept: true };
}

module.exports = { renameLocals, separateNames, conflicts, Assigner };

'use strict';
/*
 * Expressions -> text: where parentheses are needed or help, and how to break what does not fit on one line.
 *
 * pieces(e) is the only place that knows how a node is spelled: a list of strings and sub-expressions. Everything else works on it:
 *   wide(e)     columns of the one-line form, Infinity if there is none (functions, tables a person would open)
 *   line(e)     the one-line form
 *   outline(e)  widths of the lines when functions and tables open right where they stand: "f(a, function()" ... "end)"
 *   put(e, ..)  the best form for a position on the page
 * The layout is that of StyLua: operators and methods start a line, arguments and fields get one line each, a function or table that
 * ends an argument list stays on the line of the call.
 */
const { LEVEL, syntaxOf, numberText, isFamous, stringText, quoted } = require('./literals');

const OPERATORS = {
  or: 1, and: 2, '<': 3, '>': 3, '<=': 3, '>=': 3, '~=': 3, '==': 3, '|': 4, '~': 5, '&': 6, '<<': 7, '>>': 7,
  '..': 9, '+': 10, '-': 10, '*': 11, '/': 11, '//': 11, '%': 11, '^': 14,
};
const RIGHT_ASSOCIATIVE = new Set(['..', '^']);
const COMPARISONS = new Set(['<', '>', '<=', '>=', '~=', '==']);
const BIT_OPERATORS = new Set(['|', '~', '&', '<<', '>>']);
// bit32.band, and local names of it: band, bitBand, bit_and
const BIT_FUNCTION = /^(?:bit(?:32|wise)?_?)?(?:band|bor|bxor|bnot|btest|tobit|bswap|bit_?x?or|bit_?and|bit_?not|[lra]?r?shift|(?:left|right)_?shift|[lr]rotate|ro[lr])$/i;
const BIT_FIELD = /^bit32\.(?:extract|replace)$/;
const SHIFTS = /shift|rotate|ro[lr]|extract|replace/i; // only the first argument is a pattern of bits

const PREFIXES = new Set(['local_', 'global', 'index', 'call', 'method', 'paren', 'raw']); // what may stand in front of . : [ (
const SUFFIXES = new Set(['index', 'call', 'method']);

const columns = s => (/[\x80-\xff]/.test(s) ? s.replace(/[\x80-\xbf]/g, '').length : s.length);

class Expressions {
  /** options: dialect, width: longest line, indent: text of one step, name: binding -> text */
  constructor({ dialect = 'luau', width = 120, indent = '\t', name = b => b.name } = {}) {
    this.syntax = syntaxOf(dialect);
    this.limit = width;
    this.room = Math.ceil(width / 2); // what a statement gets at least, see block() in printer.js
    this.indent = indent;
    this.step = indent === '\t' ? 4 : indent.length;
    this.name = name;
    this.strings = new Map();
    this.widths = new Map();
    this.outlines = new Map();
    this.rows = new Set(); // tables that are entries of a list
    this.tests = new Set(); // expressions of which only the truth matters
    this.masks = new Set(); // numbers that are patterns of bits
    this.words = new Set(); // numbers of a table of such patterns
    this.trials = 0; // nested calls of best()
  }

  margin(ind) { return this.indent.repeat(ind); }

  // ---- parentheses ----
  number(e) { return numberText(e, this.syntax, this.words.has(e) ? 'word' : this.masks.has(e)); }

  level(e) {
    switch (e.t) {
      case 'bin': return OPERATORS[e.op];
      case 'un': return LEVEL.minus;
      case 'num': return this.number(e).level;
      case 'ifexp': case 'cast': return 0;
      default: return LEVEL.atom;
    }
  }

  // Must the operand of `op` stand in parentheses, or is it easier to read with them? side: 'l' or 'r'
  wrapped(e, op, side) {
    const own = this.level(e), outer = OPERATORS[op];
    if (own === LEVEL.atom) return false;
    if (own === 0) return true;
    if (own === LEVEL.minus) return e.op === 'not' ? COMPARISONS.has(op) || (side === 'l' && op === '^') : side === 'l' && op === '^';
    const inner = e.t === 'num' ? '/' : e.op;
    if (own < outer) return true;
    if (own === outer) {
      if (side === (RIGHT_ASSOCIATIVE.has(op) ? 'l' : 'r') || COMPARISONS.has(op) || op === '^') return true;
      return inner !== op && (inner === '%' || op === '%'); // (a * b) % c
    }
    return op === '..' || BIT_OPERATORS.has(op) || BIT_OPERATORS.has(inner) || (op === 'or' && inner === 'and' && side === 'r');
  }

  // a + b - c -> [{ e: a }, { op: '+', e: b }, { op: '-', e: c }], each with `wrap`: in parentheses
  chain(e) {
    const right = RIGHT_ASSOCIATIVE.has(e.op), level = OPERATORS[e.op], list = [];
    let op = null;
    for (;;) {
      const [near, far] = right ? [e.r, e.l] : [e.l, e.r];
      if (right) list.push({ op, e: far, wrap: this.wrapped(far, e.op, 'l') });
      else list.unshift({ op: e.op, e: far, wrap: this.wrapped(far, e.op, 'r') });
      const wrap = this.wrapped(near, e.op, right ? 'r' : 'l');
      op = e.op;
      if (near.t === 'bin' && !wrap && OPERATORS[near.op] === level) {
        e = near;
        continue;
      }
      if (right) list.push({ op, e: near, wrap });
      else list.unshift({ op: null, e: near, wrap });
      return list;
    }
  }

  // Only the truth of e matters
  test(e) {
    this.tests.add(e);
    if (e.t === 'bin' && (e.op === 'and' || e.op === 'or')) {
      this.test(e.l);
      this.test(e.r);
    } else if (e.t === 'un' && e.op === 'not') this.test(e.e);
    return e;
  }

  // "a and b or c" chooses a value; in a test, or with more alternatives, (a and b) is one of them
  alternatives(e) {
    const list = this.chain(e);
    if (e.op === 'or' && list[0].e.t === 'bin' && list[0].e.op === 'and') {
      list[0].wrap = list.length > 2 || this.tests.has(e) || list[1].e.op === 'and';
    }
    return list;
  }

  // ---- spelling ----
  string(s) {
    let text = this.strings.get(s);
    if (text === undefined) this.strings.set(s, text = stringText(s, this.syntax));
    return text;
  }

  pieces(e) {
    switch (e.t) {
      case 'nil': case 'true': case 'false': return [e.t];
      case 'num': return [this.number(e).text];
      case 'str': return [this.string(e.v)];
      case 'vararg': return ['...'];
      case 'local_': return [this.name(e.b)];
      case 'global': return [e.v];
      case 'raw': return [e.s];
      case 'paren': return ['(', e.e, ')'];
      case 'index': case 'call': case 'method': return [...this.prefix(e.t === 'call' ? e.f : e.o), ...this.suffix(e)];
      case 'func': return [this.header(e), ' end'];
      case 'table': return e.it.length ? ['{ ', ...separated(e.it.map(x => (x.k ? [...this.key(x), x.v] : [x.v]))), ' }'] : ['{}'];
      case 'un': return this.unary(e);
      case 'bin': return this.alternatives(e).flatMap(({ op, e: x, wrap }) => [...(op ? [` ${op} `] : []), ...(wrap ? ['(', x, ')'] : [x])]);
      case 'ifexp': return ['if ', this.test(e.c), ' then ', e.a, ...this.otherwise(e.b)];
      case 'interp': return this.interpolated(e);
      case 'int64': return [e.v + (e.u ? 'ULL' : 'LL')];
      case 'imag': return [e.v + 'i'];
      case 'cast': return [...this.prefix(e.e, LITERALS), ` :: ${e.ty}`];
    }
    throw new Error(`the printer does not know the expression ${e.t}`);
  }

  prefix(e, more) { return PREFIXES.has(e.t) || (more && more.has(e.t)) ? [e] : ['(', e, ')']; }

  suffix(e) {
    const safe = e.safe ? '?' : '';
    switch (e.t) {
      case 'index': return e.k.t === 'str' && this.syntax.isName(e.k.v) ? [`${safe}.${e.k.v}`] : [`${safe}[`, ...this.bracketed(e.k), ']'];
      case 'method': return [`${safe}:${e.name}(`, ...this.list(e.a), ')'];
      default: this.markBits(e); return [`${safe}(`, ...this.list(e.a), ')'];
    }
  }

  list(exprs) { return separated(exprs.map(e => [e])); }
  key(x) { return x.k.t === 'str' && this.syntax.isName(x.k.v) ? [`${x.k.v} = `] : ['[', ...this.bracketed(x.k), '] = ']; }
  // t[ [[text]] ]: the brackets must not touch
  bracketed(e) {
    let first = e;
    while (typeof first !== 'string') [first] = this.pieces(first);
    return first[0] === '[' ? [' ', e, ' '] : [e];
  }

  unary(e) {
    const x = e.e, own = this.level(x), op = e.op === 'not' ? 'not ' : e.op;
    const twice = e.op === '-' && ((x.t === 'un' && x.op === '-') || (x.t === 'num' && own === LEVEL.minus)); // "--" starts a comment
    if (e.op === 'not') this.test(x);
    return own < LEVEL.minus || twice || (x.t === 'bin' && x.op === '^') ? [op, '(', x, ')'] : [op, x];
  }

  otherwise(e) { return e.t === 'ifexp' ? [' elseif ', this.test(e.c), ' then ', e.a, ...this.otherwise(e.b)] : [' else ', e]; }

  interpolated(e) { return ['`', ...e.parts.flatMap(p => (typeof p === 'string' ? [quoted(p, this.syntax, '`')] : ['{', p, '}'])), '`']; }

  header(f, name = '', params = f.params) {
    const list = params.map(b => this.typed(b));
    if (f.va) list.push('...' + (f.vaTy ? ': ' + f.vaTy : ''));
    return `${f.attrs ? f.attrs + ' ' : ''}function${name && ' ' + name}${f.generics || ''}(${list.join(', ')})${f.ret ? ': ' + f.ret : ''}`;
  }

  typed(b) { return this.name(b) + (b.attr ? ` <${b.attr}>` : '') + (b.ty ? ': ' + b.ty : ''); }

  // bit32.band(x, 255) -> bit32.band(x, 0xFF)
  markBits(e) {
    const { f, a } = e;
    const name = f.t === 'index' && f.k.t === 'str' ? f.k.v : f.t === 'local_' ? this.name(f.b) : f.t === 'global' ? f.v : '';
    if (!BIT_FUNCTION.test(name) && !(f.t === 'index' && f.o.t === 'global' && BIT_FIELD.test(`${f.o.v}.${name}`))) return;
    for (const x of SHIFTS.test(name) ? a.slice(0, 1) : a) if (x.t === 'num') this.masks.add(x);
  }

  // ---- measuring ----
  wide(e) {
    let w = this.widths.get(e);
    if (w === undefined) this.widths.set(e, w = this.measure(e));
    return w;
  }

  measure(e) {
    if (e.t === 'func' && e.body.length) return Infinity;
    if (e.t === 'table') this.prepareTable(e);
    if (e.t === 'bin' && BIT_OPERATORS.has(e.op)) for (const x of /[<>]/.test(e.op) ? [e.l] : [e.l, e.r]) if (x.t === 'num') this.masks.add(x);
    let w = 0;
    for (const p of this.pieces(e)) w += typeof p !== 'string' ? this.wide(p) : p.includes('\n') ? Infinity : columns(p);
    return e.t === 'table' && w < Infinity && this.isOpen(e, w) ? Infinity : w;
  }

  prepareTable({ it }) {
    for (const x of it) if (!x.k && x.v.t === 'table') this.rows.add(x.v);
    // the round constants of a hash function
    if (it.length > 7 && it.every(x => !x.k && x.v.t === 'num' && Number.isInteger(x.v.v) && x.v.v >= 0 && x.v.v < 2 ** 32) && it.some(x => isFamous(x.v.v))) {
      for (const x of it) this.words.add(x.v);
    }
  }

  // Would a person give every field its own line although the table fits on one?
  isOpen(e, w) {
    if (w <= 40) return false;
    const keyed = e.it.filter(x => x.k).length;
    if (this.rows.has(e)) return keyed > 8;
    const nested = e.it.filter(x => x.v.t === 'table' && x.v.it.length).length;
    if (nested > 1) return true;
    if (!keyed) return w > 100;
    return keyed > 3 || w > (keyed === 3 || nested ? 60 : 80);
  }

  line(e) {
    const out = [];
    const write = x => { for (const p of this.pieces(x)) if (typeof p === 'string') out.push(p); else write(p); };
    write(e);
    return out.join('');
  }

  // Width of a list on one line, with its commas
  wideList(list) { return list.reduce((w, e) => w + this.wide(e) + 2, list.length ? -2 : 0); }

  outline(e) {
    let o = this.outlines.get(e);
    if (o === undefined) this.outlines.set(e, o = this.sketch(e));
    return o;
  }

  sketch(e) {
    if (this.wide(e) < Infinity) return [this.wide(e)];
    if (e.t === 'func') return [columns(this.header(e)), 3];
    if (e.t === 'table') return [1, 1];
    if ((e.t === 'call' || e.t === 'method') && !this.huggable(e.a)) return null;
    const lines = [0];
    for (const p of this.pieces(e)) if (!this.addOutline(lines, p)) return null;
    return lines;
  }

  addOutline(lines, p) {
    const o = typeof p !== 'string' ? this.outline(p) : p.includes('\n') ? [columns(p.slice(0, p.indexOf('\n'))), columns(p.slice(p.lastIndexOf('\n') + 1))] : [columns(p)];
    if (!o) return false;
    lines[lines.length - 1] += o[0];
    lines.push(...o.slice(1));
    return true;
  }

  // The same for "a, b, c"
  outlineOfList(list) {
    if (this.wideList(list) < Infinity) return [this.wideList(list)];
    if (!this.huggable(list)) return null;
    const lines = [0];
    for (const p of this.list(list)) if (!this.addOutline(lines, p)) return null;
    return lines;
  }

  // f(a, function() ... end), f({ ... }, true), xpcall(function() ... end, function() ... end)
  huggable(args) {
    const open = args.filter(a => this.wide(a) === Infinity);
    if (open.length > 1 && !open.every(a => a.t === 'func' || a.t === 'table')) return false;
    const behind = args.slice(args.indexOf(open[0]) + 1).filter(a => !open.includes(a));
    return open.length <= 3 && behind.length <= 2 && this.wideList(behind) <= 40;
  }

  fits(outline, ind, col, tail) {
    const last = outline.length - 1, margin = ind * this.step;
    return outline.every((w, i) => (i ? margin : col) + w + (i === last ? tail : 0) <= this.limit);
  }

  // The text that belongs to the outline
  hug(e, ind) {
    if (this.wide(e) < Infinity) return this.line(e);
    if (e.t === 'func') return this.func(e, ind);
    if (e.t === 'table') return this.table(e, ind);
    return this.pieces(e).map(p => (typeof p === 'string' ? p : this.hug(p, ind))).join('');
  }

  // ---- layout ----
  // e starts at column `col` of a line indented by `ind` steps, `tail` more columns have to follow its end.
  // rest: indentation of the lines that go on with an operator or a method.
  put(e, ind, col, tail = 0, rest = ind + 1) {
    if (col + this.wide(e) + tail <= this.limit) return this.line(e);
    const outline = this.outline(e);
    if (outline && outline.length > 1 && this.fits(outline, ind, col, tail)) return this.hug(e, ind);
    switch (e.t) {
      case 'table': return e.it.length ? this.table(e, ind) : '{}';
      case 'index': case 'call': case 'method': return this.suffixed(e, ind, col, tail, rest);
      case 'bin': return this.operators(e, ind, col, tail, rest);
      case 'ifexp': return this.choice(e, ind, col, rest);
      case 'un': {
        const [op, ...operand] = this.unary(e);
        return op + this.operand(e.e, operand.length > 1, ind, col + op.length, tail, rest);
      }
      case 'paren': return '(' + this.put(e.e, ind, col + 1, tail + 1, rest) + ')';
    }
    return this.hug(e, ind);
  }

  // A line of its own: "\n" + margin + e
  below(e, ind, tail = 0, rest = ind + 1) { return `\n${this.margin(ind)}${this.put(e, ind, ind * this.step, tail, rest)}`; }

  operand(e, wrap, ind, col, tail, rest) {
    if (!wrap) return this.put(e, ind, col, tail, rest);
    if (col + this.wide(e) + 2 + tail <= this.limit) return `(${this.line(e)})`;
    if (e.t !== 'bin' && e.t !== 'ifexp') return `(${this.put(e, ind, col + 1, tail + 1, rest)})`;
    return `(${this.below(e, ind + 1, 0, ind + 1)}\n${this.margin(ind)})`;
  }

  operators(e, ind, col, tail, rest) {
    const parts = this.alternatives(e);
    if (COMPARISONS.has(e.op)) return this.comparison(parts, ind, col, tail, rest);
    const lines = e.op === 'and' || e.op === 'or' ? parts.map(p => [p]) : this.packed(parts, col, rest * this.step);
    const last = lines.length - 1;
    return lines.map((line, i) => {
      let text = '';
      let at = i ? rest * this.step : col;
      line.forEach((p, k) => {
        const op = p.op ? (k ? ` ${p.op} ` : `${p.op} `) : '';
        const end = i === last && k === line.length - 1 ? tail : 0;
        const part = op + this.operand(p.e, p.wrap, i ? rest : ind, at + op.length, end, i ? rest + 1 : rest);
        at = this.advance(at, part);
        text += part;
      });
      return text;
    }).join('\n' + this.margin(rest));
  }

  // Terms of a sum or a concatenation: as many on a line as fit, but a label stays with its value and every "\n" starts a line
  packed(parts, first, margin) {
    const width = p => this.wide(p.e) + (p.wrap ? 2 : 0) + (p.op ? p.op.length + 2 : 0);
    const isText = p => p !== undefined && p.e.t === 'str';
    const groups = [];
    parts.forEach((p, i) => {
      const label = isText(p) && !isText(parts[i - 1]) && parts.slice(i + 1).some(x => !isText(x));
      if (!groups.length || (p.op === '..' ? label : true)) groups.push([p]);
      else groups[groups.length - 1].push(p);
    });
    const lines = [groups[0]];
    let at = first + groups[0].reduce((w, p) => w + width(p), 0);
    for (const g of groups.slice(1)) {
      const w = g.reduce((sum, p) => sum + width(p), 0);
      const newline = isText(g[0]) && g[0].e.v[0] === '\n';
      if (newline || at + w > this.limit) {
        lines.push(g);
        at = margin + w;
      } else {
        lines[lines.length - 1] = lines[lines.length - 1].concat(g);
        at += w;
      }
    }
    return lines;
  }

  // The longer side is broken inside if it can be, else the operator goes to the next line.
  comparison([left, right], ind, col, tail, rest) {
    const short = this.wide(right.e) + (right.wrap ? 2 : 0) + right.op.length + 2;
    if (short <= 45 && this.breakable(left.e)) {
      const value = ` ${right.op} ${this.operand(right.e, right.wrap, ind, 0, 0, rest)}`;
      return this.operand(left.e, left.wrap, ind, col, tail + short, rest) + value;
    }
    const op = `\n${this.margin(rest)}${right.op} `;
    return this.operand(left.e, left.wrap, ind, col, 0, rest) + op +
      this.operand(right.e, right.wrap, rest, rest * this.step + right.op.length + 1, tail, rest + 1);
  }

  breakable(e) {
    if (e.t === 'bin') return true;
    if (e.t === 'un' || e.t === 'paren') return this.breakable(e.e);
    if (!SUFFIXES.has(e.t)) return false;
    return (e.t !== 'index' && (e.a.length > 1 || (e.a.length === 1 && this.breakable(e.a[0])))) || this.breakable(e.t === 'call' ? e.f : e.o) ||
      this.steps(e).length > 2;
  }

  choice(e, ind, col, rest) {
    const margin = '\n' + this.margin(rest), at = rest * this.step;
    let out = 'if ' + this.put(e.c, ind, col + 3, 0, rest + 1);
    for (;; e = e.b) {
      out += margin + 'then ' + this.put(e.a, rest, at + 5, 0, rest + 1);
      if (e.b.t !== 'ifexp') return out + margin + 'else ' + this.put(e.b, rest, at + 5, 0, rest + 1);
      out += margin + 'elseif ' + this.put(e.b.c, rest, at + 7, 0, rest + 1);
    }
  }

  // ---- a.b:c(x):d(y) ----
  // The parts between which a line may be broken: each ends with a call and all but the first start with "." or ":"
  steps(e) {
    const links = [];
    for (; SUFFIXES.has(e.t); e = e.t === 'call' ? e.f : e.o) links.unshift(e);
    const steps = [];
    let open = true;
    for (const link of links) {
      if (open && (!steps.length || link.t !== 'call')) steps.push([]);
      steps[steps.length - 1].push(link);
      open = link.t !== 'index';
    }
    // a trailing .Position stays with the call in front of it
    if (steps.length > 1 && !open && steps[steps.length - 1].every(l => l.t === 'index')) steps.splice(-2, 2, steps.slice(-2).flat());
    steps.head = e;
    return steps;
  }

  suffixed(e, ind, col, tail, rest) {
    const steps = this.steps(e), last = steps[steps.length - 1];
    const call = last.filter(l => l.t !== 'index').pop();
    const together = () => this.linked(steps, false, ind, col, tail, rest), stepwise = () => this.linked(steps, true, ind, col, tail, rest);
    if (steps.length < 2) return together();
    const plain = call && call.a.every(a => !this.breakable(a) && a.t !== 'table' && a.t !== 'func');
    return this.best(steps.length > 2 || plain ? [stepwise, together] : [together, stepwise], col, tail);
  }

  // stepwise: every step gets its own line
  linked(steps, stepwise, ind, col, tail, rest) {
    const links = steps.flat(), starts = new Set(stepwise ? steps.slice(1).map(s => s[0]) : []);
    let out = this.operand(steps.head, !PREFIXES.has(steps.head.t), ind, col, 2, rest);
    let line = ind;
    let at = this.advance(col, out);
    links.forEach((link, i) => {
      if (starts.has(link)) {
        line = rest;
        out += '\n' + this.margin(rest);
        at = rest * this.step;
      }
      const text = this.link(link, line, at, this.following(links, i + 1, starts, tail));
      out += text;
      at = this.advance(at, text);
    });
    return out;
  }

  // The first of the forms, unless a later one has fewer columns beyond the limit or saves some lines
  best(forms, col, tail) {
    if (this.trials > 2) return forms[0]();
    this.trials++;
    let best = null, least = Infinity;
    for (const [nr, form] of forms.entries()) {
      const text = form(), lines = text.split('\n');
      let cost = lines.length + nr * 4;
      lines.forEach((line, i) => {
        const end = (i ? this.advance(0, '\n' + line) : col + columns(line)) + (i === lines.length - 1 ? tail : 0);
        cost += Math.max(0, end - this.limit) * 100;
      });
      if (cost < least) [best, least] = [text, cost];
    }
    this.trials--;
    return best;
  }

  // Columns that have to follow on the same line: up to the next argument list that could be opened
  following(links, from, starts, tail) {
    let w = 0;
    for (let i = from; i < links.length; i++) {
      const link = links[i];
      if (starts.has(link)) return w;
      if (link.t === 'index') w += this.suffix(link).reduce((sum, p) => sum + (typeof p === 'string' ? columns(p) : Math.min(this.wide(p), 40)), 0);
      else {
        w += (link.t === 'method' ? link.name.length + 1 : 0) + 1;
        if (link.a.length) return w;
        w++;
      }
    }
    return w + tail;
  }

  link(link, ind, col, tail) {
    if (link.t === 'index') return this.suffix(link).map(p => (typeof p === 'string' ? p : this.put(p, ind, col, tail))).join('');
    const name = this.suffix(link)[0].slice(0, -1);
    return name + this.args(link.a, ind, col + name.length, tail);
  }

  // "(" ... ")" with the opening parenthesis at column `col`
  args(list, ind, col, tail) {
    if (!list.length) return '()';
    const w = this.wideList(list) + 2, outline = this.outlineOfList(list);
    const text = () => `(${list.map(a => this.hug(a, ind)).join(', ')})`;
    if (outline && this.fits(outline, ind, col + 1, tail + 1)) return text();
    const last = list[list.length - 1], before = list.slice(0, -1), lead = this.wideList(before) + (before.length ? 2 : 0);
    if (last.t === 'table' && last.it.length && col + 2 + lead <= this.limit) return `(${before.map(a => this.line(a) + ', ').join('')}${this.table(last, ind)})`;
    if (list.length === 1 && this.isText(last, w)) return text(); // f("https://...") is as good as it gets
    if (list.length > 4 && list.every(isNumber)) return `(\n${this.filled(list, ind + 1, '')}\n${this.margin(ind)})`;
    if (this.isParameterList(list) && (ind + 1) * this.step + w - 2 <= this.limit) return `(\n${this.margin(ind + 1)}${list.map(a => this.line(a)).join(', ')}\n${this.margin(ind)})`;
    const open = () => `(${list.map((a, i) => this.below(a, ind + 1, i < list.length - 1 ? 1 : 0)).join(',')}\n${this.margin(ind)})`;
    if (list.length > 1 || !SUFFIXES.has(last.t)) return open();
    return this.best([open, () => `(${this.put(last, ind, col + 1, tail + 1)})`], col, tail);
  }

  // ui.new_slider("AA", "Angles", "Pitch " .. state, -89, 89, 0, true, "\u00b0"): short values, a line for each would only waste space
  isParameterList(list) {
    return list.length > 5 && list.every(a => this.wide(a) <= 32) && list.filter(a => isNumber(a) || LITERALS.has(a.t) || a.t === 'local_').length * 2 > list.length;
  }

  // Is most of it one string that cannot be broken?
  isText(e, w) {
    if (e.t === 'str' || e.t === 'interp') return true;
    let longest = 0;
    const visit = x => { for (const p of this.pieces(x)) if (typeof p !== 'string') visit(p); else if (x.t === 'str') longest = Math.max(longest, p.length); };
    if (w < Infinity) visit(e);
    return longest > w / 2;
  }

  table(e, ind) {
    const { it } = e, inner = ind + 1, margin = this.margin(inner);
    if (it.length > 6 && it.every(x => !x.k && isNumber(x.v))) return `{\n${this.filled(it.map(x => x.v), inner, ',')}\n${this.margin(ind)}}`;
    const fields = it.map(x => {
      if (!x.k) return margin + this.put(x.v, inner, inner * this.step, 1);
      const key = this.key(x).map(p => (typeof p === 'string' ? p : this.hug(p, inner))).join('').replace(/ $/, '');
      return margin + key + this.value([x.v], inner, inner * this.step + columns(key), 1);
    });
    return `{\n${fields.join(',\n')},\n${this.margin(ind)}}`;
  }

  // Numbers: as many on a line as fit, 32 bit words in rows of eight
  filled(list, ind, end) {
    const lines = [], room = Math.min(this.limit - ind * this.step, this.words.has(list[0]) ? 8 * '0x00000000, '.length : 80);
    let line = '';
    list.forEach((e, i) => {
      const text = this.line(e) + (i < list.length - 1 ? ',' : end);
      if (line && line.length + text.length + 1 > room) {
        lines.push(line);
        line = text;
      } else line += (line && ' ') + text;
    });
    return [...lines, line].map(l => this.margin(ind) + l).join('\n');
  }

  // What stands behind "=" (which ends at column `col`): on the same line, or below when it fits there in one piece
  value(list, ind, col, tail = 0) {
    const w = this.wideList(list), margin = (ind + 1) * this.step;
    if (col + 1 + w + tail <= this.limit) return ' ' + list.map(e => this.line(e)).join(', ');
    if (margin + w + tail <= this.limit && (list.length > 1 || this.hangs(list[0]))) return `\n${this.margin(ind + 1)}${list.map(e => this.line(e)).join(', ')}`;
    if (list.length === 1) return ' ' + this.put(list[0], ind, col + 1, tail);
    const outline = this.outlineOfList(list);
    if (outline && outline.length > 1 && this.fits(outline, ind, col + 1, tail)) return ' ' + list.map(e => this.hug(e, ind)).join(', ');
    return list.map((e, i) => this.below(e, ind + 1, i < list.length - 1 ? 1 : tail)).join(',');
  }

  hangs(e) {
    switch (e.t) {
      case 'bin': case 'table': case 'func': case 'ifexp': return false;
      case 'call': case 'method': {
        const last = e.a[e.a.length - 1];
        return !last || (last.t !== 'table' && (e.a.length < 3 || this.wideList(e.a) * 2 < this.wide(e)));
      }
    }
    return true;
  }

  // Column behind `text` that starts at column `col`
  advance(col, text) {
    const at = text.lastIndexOf('\n');
    if (at < 0) return col + columns(text);
    const line = text.slice(at + 1), indent = /^\t*/.exec(line)[0].length;
    return columns(line) + indent * (this.step - 1);
  }
}

const LITERALS = new Set(['nil', 'true', 'false', 'num', 'str', 'vararg', 'table', 'func', 'interp']);
const isNumber = e => e.t === 'num' || (e.t === 'un' && e.op === '-' && e.e.t === 'num');

function separated(groups) {
  return groups.flatMap((g, i) => (i ? [', ', ...g] : g));
}

module.exports = { Expressions, OPERATORS, columns };

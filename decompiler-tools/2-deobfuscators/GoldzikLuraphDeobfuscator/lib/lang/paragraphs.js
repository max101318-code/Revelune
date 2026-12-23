'use strict';
/*
 * Blank lines between the statements of a block, where an author would put them: around functions and other long statements,
 * between groups of declarations, between the objects a script builds one after the other.
 *
 *   blankLines(list, texts) -> [boolean]      texts[i] is the printed form of list[i]; true: an empty line in front of it
 *                                             a statement with .endsParagraph always has an empty line behind it
 *
 * What belongs together stays together: a value and the test of it, a table and the loop that fills it.
 */
const { eachSub, eachExpr, eachBody } = require('../dec/scope');

const SMALL = 6; // lines of a block that needs no paragraphs
const CHANGES = new Set(['assign', 'compound', 'call']);
const LIBRARIES = /^(?:table|string|math|bit32|bit|coroutine|os|task|utf8|buffer|debug)$/;

// Instance.new("UICorner", frame) is about the frame
const madeFor = e => (e.a.length === 2 && e.f.t === 'index' && e.f.o.t === 'global' && e.f.o.v === 'Instance' ? e.a[1] : null);

// The variable an expression starts from: a binding, or the name of a global
function root(e) {
  for (;;) {
    switch (e.t) {
      case 'local_': return e.b;
      case 'global': return e.v;
      case 'index': case 'method': e = e.o; break;
      case 'call': e = madeFor(e) || e.f; break;
      case 'paren': e = e.e; break;
      default: return null;
    }
  }
}

// What the statement is about: the variable it declares, the object it changes or calls
function subject(s) {
  switch (s.t) {
    case 'local': return s.vs[0];
    case 'localfunc': return s.b;
    case 'assign': return root(s.l[0]);
    case 'compound': return root(s.l);
    case 'call': {
      const { e } = s, name = e.t === 'call' ? root(e) : null;
      return typeof name === 'string' && LIBRARIES.test(name) && e.a.length ? root(e.a[0]) : root(e);
    }
  }
  return null;
}

// Every variable the statement mentions, in nested blocks and functions too
function variables(s) {
  const found = new Set();
  const expr = e => {
    if (e.t === 'local_') found.add(e.b);
    else if (e.t === 'global') found.add(e.v);
    else if (e.t === 'func') e.body.forEach(stat);
    else eachSub(e, expr);
  };
  const stat = x => { eachExpr(x, expr); eachBody(x, b => b.forEach(stat)); };
  stat(s);
  return found;
}

const isFunction = s => s.t === 'localfunc' || ((s.t === 'assign' || s.t === 'local') && s.r.length === 1 && s.r[0].t === 'func');
const holdsFunction = e => {
  if (e.t === 'func') return true;
  if (e.t === 'paren' || e.t === 'un') return holdsFunction(e.e);
  return (e.t === 'call' || e.t === 'method') && e.a.some(holdsFunction);
};
const makesTable = e => e.t === 'table' || (e.t === 'bin' && e.op === 'or' && makesTable(e.r));
const isJump = s => s.t === 'return' || s.t === 'break' || s.t === 'continue' || s.t === 'goto';

// Declarations of the same kind form a group: services, modules, objects, state
function category(s) {
  if (s.t !== 'local') return s.t;
  if (s.r.length !== 1) return s.r.length ? 'object' : 'forward';
  let [e] = s.r;
  if (e.t === 'call' && e.f.t === 'global' && e.f.v === 'cloneref' && e.a.length === 1) [e] = e.a;
  if (e.t === 'method' && /^(?:GetService|FindService)$/.test(e.name)) return 'service';
  if (e.t === 'call') {
    const name = root(e);
    if (name === 'require' || name === 'loadstring' || name === 'load') return 'module';
  }
  if (e.t === 'global' || (e.t === 'index' && e.o.t === 'global' && LIBRARIES.test(e.o.v))) return 'alias';
  return e.t === 'call' || e.t === 'method' || e.t === 'index' || e.t === 'bin' || e.t === 'local_' ? 'object' : 'state';
}

class Paragraphs {
  constructor(list, texts) {
    this.list = list;
    this.texts = texts;
    this.heights = texts.map(t => t.split('\n').length);
    this.total = this.heights.reduce((a, b) => a + b, 0);
    this.subjects = list.map(subject);
    this.used = list.map(() => null);
    this.groups = this.runs(i => this.subjects[i] !== null && this.subjects[i] === this.subjects[i - 1]);
    this.categories = list.map(category);
    this.kinds = this.runs(i => list[i].t === 'local' && this.categories[i] === this.categories[i - 1]);
    this.shorts = this.runs(() => true);
    this.finished = [];
    list.forEach((s, i) => this.finished.push(this.finishes(i)));
  }

  isLong(i) { return this.heights[i] > 1; }

  // { from, size } of the run of one-line statements that i belongs to; joined(i): i goes on with what i - 1 started
  runs(joined) {
    const runs = [];
    this.list.forEach((s, i) => {
      const last = runs[i - 1];
      if (i && !this.isLong(i) && !this.isLong(i - 1) && joined(i)) {
        last.size++;
        runs.push(last);
      } else runs.push({ from: i, size: 1 });
    });
    return runs;
  }

  mentions(i, variable) {
    if (!this.used[i]) this.used[i] = variables(this.list[i]);
    return this.used[i].has(variable);
  }

  // Short statements behind a long declaration that finish it: local frame = create("Frame", { ... }) frame.Parent = gui
  // -> the index of the declaration, or -1
  finishes(i) {
    if (!i || this.isLong(i) || !CHANGES.has(this.list[i].t) || isFunction(this.list[i])) return -1;
    const at = this.finished[i - 1] >= 0 ? this.finished[i - 1] : i - 1, made = this.list[at];
    if (!this.isLong(at) || (made.t !== 'local' && made.t !== 'assign') || made.r.some(holdsFunction)) return -1;
    if (made.t === 'local') return made.vs.some(v => this.mentions(i, v) && this.isAbout(i, v)) ? at : -1;
    return this.names(at, this.texts[i]) ? at : -1;
  }

  // Does the text contain the target of assignment i, "self.frame" for example?
  names(i, text) {
    const name = this.texts[i].slice(0, this.texts[i].indexOf(' = ')), found = text.indexOf(name);
    return found >= 0 && !/\w/.test(text[found + name.length] || '');
  }

  // Statement i mentions the variable; is that more than a use of something the variable contains, or a line of a group of its own?
  isAbout(i, variable) {
    const s = this.list[i];
    if (this.subjects[i] !== variable) return this.groups[i].size === 1;
    if (s.t !== 'call' || s.e.t !== 'method') return true;
    return s.e.o.t === 'local_' || s.e.a.some(a => root(a) === variable);
  }

  // Does statement i go on with what the one in front of it declared, changed or called?
  related(i) {
    const p = this.list[i - 1];
    const made = p.t === 'local' ? p.vs : p.t === 'assign' ? p.l.map(root) : [this.subjects[i - 1]];
    return made.some(v => v !== null && (this.mentions(i, v) || this.subjects[i] === v));
  }

  gap(i) {
    const p = this.list[i - 1], n = this.list[i];
    if (p.t === 'comment' || p.t === 'label') return false;
    if (p.endsParagraph) return true; // statements of another origin end here, see pipeline.js
    if ((isFunction(p) && this.isLong(i - 1)) || (isFunction(n) && this.isLong(i))) return true;
    if (this.total <= SMALL || this.finished[i] >= 0) return false;
    if (this.isLong(i - 1) || this.finished[i - 1] >= 0) return !(p.t !== 'if' && n.t === 'if' && this.tests(i));
    if (this.isLong(i)) return !this.related(i) || this.shorts[i - 1].size > 2 || this.beginsObject(i);
    return this.changesTopic(i, p, n);
  }

  // "frame.Parent = gui" and "local corner = create("UICorner", { Parent = frame, ... })"
  beginsObject(i) {
    const p = this.list[i - 1], n = this.list[i];
    return n.t === 'local' && n.r.length > 0 && p.t === 'assign' && p.l.every(e => e.t === 'index') && root(n.r[0]) !== this.subjects[i - 1];
  }

  // "local ok, result = pcall(function() ... end)" and "if not ok then"
  tests(i) {
    const p = this.list[i - 1];
    if (p.t !== 'local' && p.t !== 'assign') return false;
    if (this.isLong(i - 1) && p.r.some(makesTable)) return false; // settings, not a question
    if (p.t === 'assign' && p.l[0].t === 'index') return this.names(i - 1, this.texts[i].split('\n', 1)[0]);
    const own = new Set(p.t === 'local' ? p.vs : p.l.map(root));
    let found = false;
    const visit = e => {
      if ((e.t === 'local_' && own.has(e.b)) || (e.t === 'global' && own.has(e.v))) found = true;
      eachSub(e, visit);
    };
    visit(this.list[i].cl[0].c);
    return found;
  }

  // Both statements are one line long
  changesTopic(i, p, n) {
    if (isJump(n)) return false;
    const before = this.groups[i - 1], after = this.groups[i];
    if (before !== after && (before.size > 2 || after.size > 2)) return !(before.size === 1 && this.related(i));
    if (p.t !== 'local' && n.t === 'local') return this.total > 12 && !this.related(i); // the next step begins
    if (p.t === 'local' && n.t === 'local') {
      const own = this.kinds[i - 1], next = this.kinds[i];
      return own !== next && (own.size > 1 || next.size > 2) && this.total > 10 && (this.categories[i - 1] === 'service' || next.size > 1);
    }
    return p.t === 'local' && this.kinds[i - 1].size > 2 && !this.related(i);
  }
}

function blankLines(list, texts) {
  if (list.length < 2) return list.map(() => false);
  const paragraphs = new Paragraphs(list, texts);
  return list.map((s, i) => i > 0 && paragraphs.gap(i));
}

module.exports = { blankLines };

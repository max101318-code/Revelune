'use strict';
/*
 * AST of lang/parser.js -> source text.
 *
 *   print(ast, { dialect, width, indent }) -> text     the whole script; indentation: tabs for Luau, four spaces elsewhere
 *   make({ name, dialect, ... })                       -> { ex(e), st(s), blk(list) } for tools that print single nodes
 *
 * The same tree always gives the same text, and parsing that text gives the same tree again: layout only moves white space,
 * parentheses that change nothing and commas behind the last field of a table.
 */
const { Expressions, columns } = require('./expressions');
const { stringText, syntaxOf, quoted } = require('./literals');
const paragraphs = require('./paragraphs');

class Printer extends Expressions {
  constructor(options = {}) {
    const { dialect = 'luau' } = options;
    super({ indent: dialect === 'luau' ? '\t' : '    ', ...options, dialect });
  }

  // Statements indented by `ind` steps, each line with its line break
  block(list, ind) {
    const margin = this.margin(ind), texts = [], { limit } = this;
    // deep inside of many blocks a statement still gets half a line, else every argument would stand on a line of its own
    this.limit = Math.max(limit, ind * this.step + this.room);
    list.forEach((s, i) => {
      const text = this.statement(s, ind);
      texts.push(text[0] === '(' && i && endsLikeCall(texts[i - 1]) ? ';' + text : text); // "f\n(g)()" would call f
    });
    this.limit = limit;
    const gaps = paragraphs.blankLines(list, texts);
    return texts.map((text, i) => (gaps[i] ? '\n' : '') + margin + text + '\n').join('');
  }

  statement(s, ind) {
    const at = ind * this.step, end = `${this.margin(ind)}end`;
    switch (s.t) {
      case 'local': return this.assigned('local ' + s.vs.map(b => this.typed(b)).join(', '), s.r, ind);
      case 'localfunc': return `local ${this.func(s.f, ind, this.name(s.b))}`;
      case 'assign': return this.functionStatement(s, ind) || this.assigned(this.targets(s.l, ind), s.r, ind);
      case 'compound': return this.assigned(this.targets([s.l], ind), [s.r], ind, s.op + '=');
      case 'call': return this.put(s.e, ind, at);
      case 'do': return `do\n${this.block(s.b, ind + 1)}${end}`;
      case 'while': return `${this.condition('while', s.c, 'do', ind)}\n${this.block(s.b, ind + 1)}${end}`;
      case 'repeat': return `repeat\n${this.block(s.b, ind + 1)}${this.margin(ind)}until ${this.put(this.test(s.c), ind, at + 6)}`;
      case 'if': return this.branches(s, ind) + end;
      case 'fornum': return this.loop(`for ${this.typed(s.v)} =`, [s.a, s.b, ...(s.c ? [s.c] : [])], s.body, ind) + end;
      case 'forin': return this.loop(`for ${s.vs.map(b => this.typed(b)).join(', ')} in`, s.ex, s.body, ind) + end;
      case 'return': return s.r.length ? 'return' + this.results(s.r, ind, at + 6) : 'return';
      case 'break': case 'continue': return s.t;
      case 'goto': return `goto ${s.n}`;
      case 'label': return `::${s.n}::`;
      case 'comment': return comment(s.s).join('\n' + this.margin(ind));
      case 'rawst': case 'type': return s.s;
      case 'localin': return `local ${s.vs.map(b => this.typed(b)).join(', ')} in ${this.put(s.e, ind, at)}`;
      case 'assignin': return `${this.targets(s.l, ind)} in ${this.put(s.e, ind, at)}`;
      case 'defer': return `defer\n${this.block(s.b, ind + 1)}${end}`;
    }
    throw new Error(`the printer does not know the statement ${s.t}`);
  }

  assigned(head, values, ind, op = '=') {
    if (!values.length) return head;
    return `${head} ${op}${this.value(values, ind, ind * this.step + this.advance(0, head) + op.length + 1)}`;
  }

  targets(list, ind) { return list.map(e => this.hug(e, ind)).join(', '); }

  // function name() ... end    function a.b.c() ... end    function a.b:c() ... end
  functionStatement(s, ind) {
    const [l] = s.l, [f] = s.r;
    if (s.l.length !== 1 || s.r.length !== 1 || f.t !== 'func') return null;
    const path = this.path(l);
    if (!path || (path.length > 1 && !s.declares && f.name === undefined && !f.self)) return null;
    if (path.length > 1 && f.params.length && this.name(f.params[0]) === 'self' && !f.params[0].ty) {
      const name = path.pop();
      return this.func(f, ind, `${path.join('.')}:${name}`, f.params.slice(1));
    }
    return this.func(f, ind, path.join('.'));
  }

  path(e) {
    if (e.t === 'global') return [e.v];
    if (e.t === 'local_') return [this.name(e.b)];
    if (e.t !== 'index' || e.safe || e.k.t !== 'str' || !this.syntax.isName(e.k.v)) return null;
    const path = this.path(e.o);
    return path && [...path, e.k.v];
  }

  func(f, ind, name = '', params = f.params) {
    let head = this.header(f, name, params);
    if (params.length > 1 && ind * this.step + columns(head) > this.limit) {
      const open = head.indexOf('(', f.attrs ? f.attrs.length : 0) + 1, close = head.length - (f.ret ? f.ret.length + 3 : 1);
      const list = params.map(b => this.typed(b)).concat(f.va ? ['...'] : []);
      head = `${head.slice(0, open)}\n${list.map(p => this.margin(ind + 1) + p).join(',\n')}\n${this.margin(ind)}${head.slice(close)}`;
    }
    return f.body.length ? `${head}\n${this.block(f.body, ind + 1)}${this.margin(ind)}end` : `${head} end`;
  }

  // if a then    or, when that is too long,    if <line break> a <line break> and b <line break> then
  condition(word, e, end, ind) {
    this.test(e);
    const col = ind * this.step + word.length + 1, outline = this.outline(e);
    if (outline && this.fits(outline, ind, col, end.length + 1)) return `${word} ${this.hug(e, ind)} ${end}`;
    return `${word}${this.below(e, ind + 1, 0, ind + 1)}\n${this.margin(ind)}${end}`;
  }

  branches(s, ind) {
    const margin = this.margin(ind);
    const parts = s.cl.map((c, i) => `${this.condition(i ? 'elseif' : 'if', c.c, 'then', ind)}\n${this.block(c.b, ind + 1)}`);
    if (s.els) parts.push(`else\n${this.block(s.els, ind + 1)}`);
    return parts.join(margin);
  }

  loop(head, list, body, ind) {
    const range = this.results(list, ind, ind * this.step + columns(head), 3);
    return `${head}${range} do\n${this.block(body, ind + 1)}`;
  }

  // The list behind return or in: " a, b"
  results(list, ind, col, tail = 0) {
    if (list.length === 1) return ' ' + this.put(list[0], ind, col + 1, tail);
    const outline = this.outlineOfList(list);
    if (outline && this.fits(outline, ind, col + 1, tail)) return ' ' + list.map(e => this.hug(e, ind)).join(', ');
    return ' ' + list.map((e, i) => {
      const end = i < list.length - 1 ? 1 : tail;
      return i ? this.below(e, ind + 1, end) : this.put(e, ind, col + 1, end);
    }).join(',');
  }
}

// Could a "(" on the next line belong to this statement?
function endsLikeCall(text) {
  if (/[)\]]$/.test(text)) return true;
  const word = /(?:^|[^\w])([A-Za-z_]\w*)$/.exec(text);
  return word !== null && !/^(?:end|nil|true|false|break|continue|return)$/.test(word[1]) && !/^local [\w, ]*$/.test(text);
}

/** Lines of a comment. It ends with its line, and a carriage return ends a line in Lua as well. */
const comment = text => text.split(/\r\n?|\n/).map(line => `-- ${line.replace(/[\x00-\x08\x0b-\x1f\x7f]+/g, ' ')}`.trimEnd());

function print(ast, options = {}) {
  const main = ast.main || ast;
  return new Printer(options).block(main.body, 0);
}

function make(options = {}) {
  const printer = new Printer(options);
  return {
    ex: e => printer.put(e, 0, 0),
    st: s => printer.block([s], 0),
    blk: list => printer.block(list, 0),
  };
}

const luau = syntaxOf('luau');
module.exports = { print, comment, make, Printer, qstr: s => quoted(s, luau), isId: luau.isName, stringText };

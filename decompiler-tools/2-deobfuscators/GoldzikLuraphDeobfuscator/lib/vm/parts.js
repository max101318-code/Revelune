'use strict';
/*
 * What a file consists of. Usually that is one protected program and nothing else. Some files have more in them: statements in front of the
 * program (a function of the host that gets replaced, a variable with a key), or several protected programs behind one another.
 *
 *   partsOf({ source, ast, version }) -> [{ source, ast, version, protected, whole, beside }], in the order in which they run
 *     source, ast  the text of the file in which everything that belongs to other parts is blank, so that every line and column stays what
 *                  it was; the file itself when it is one program as usual
 *     protected    a protected program, false: statements to be taken over as they are
 *     whole        the text of the file
 *     beside       is there a program of Luraph in one of the other parts?
 *   join([{ body, isProgram }]) -> statements of the whole script; the body of a program was a function of its own
 *
 * Statements that share a variable belong together: the loaders up to v12 consist of several statements.
 */
const { parse } = require('../lang/parser');
const { walk, eachBody, declared, isConst } = require('../dec/scope');
const { dispatchLoops, hasHandlers } = require('./pe/analyse');
const { isMarked } = require('./origin');

/** Does a string constant look like an encoded program: long, or longer than a word of any language? */
const isData = s => s.length >= 1000 || (s.length >= 200 && !/\s/.test(s)) || s.startsWith('LPH');

/** `while true do local v = list[i] i = i + 1` begins like the loop of an interpreter, but people write that, too. The handlers tell them apart. */
const isInterpreter = f => dispatchLoops(f).some(hasHandlers);

/** What the statements have to do with each other and with the protection: [{ protected, uses: Set of keys, makes: Set of keys }] */
function describe(body) {
  const owner = new Set(body.flatMap(declared));
  return body.map(s => {
    const it = { protected: false, uses: new Set(), makes: new Set(declared(s)) };
    walk([s], {
      func: f => { if (isInterpreter(f)) it.protected = true; },
      stat: x => { if (x.t === 'assign') for (const l of x.l) if (l.t === 'global') it.makes.add(l.v); },
      expr: e => {
        if (e.t === 'local_' && owner.has(e.b)) it.uses.add(e.b);
        else if (e.t === 'global') it.uses.add(e.v);
        else if (e.t === 'str' && isData(e.v)) it.protected = true;
      },
    });
    return it;
  });
}

/** Number of the group each statement is in; the group of a loader is made of all the statements it needs. */
function groupsOf(facts) {
  const group = facts.map((_, i) => i), makers = new Map();
  const find = i => (group[i] === i ? i : (group[i] = find(group[i])));
  facts.forEach((f, i) => { for (const k of f.makes) makers.set(k, [...(makers.get(k) || []), i]); });
  facts.forEach((f, i) => { for (const k of [...f.uses, ...f.makes]) for (const j of makers.get(k) || []) group[find(j)] = find(i); });
  return facts.map((_, i) => find(i));
}

// local x = string.byte behind the header, used by nobody: a leftover of the loader
const isLeftover = s => s.t === 'local' && s.r.every(e => isConst(e) || e.t === 'global' || (e.t === 'index' && e.o.t === 'global' && isConst(e.k)));

function partsOf({ source, ast, version }) {
  const { body } = ast.main, whole = [{ source, ast, version, protected: true }];
  if (body.length < 2) return whole;
  const facts = describe(body), groups = groupsOf(facts);
  const programs = new Set(groups.filter((g, i) => facts[i].protected));
  if (!programs.size) return whole;

  const header = source.search(/Luraph/), parts = []; // parts: [{ indexes of statements, protected }]
  body.forEach((s, i) => {
    const g = groups[i], last = parts[parts.length - 1];
    if (programs.has(g)) { // its last statement starts the program
      if (groups.lastIndexOf(g) === i) parts.push({ list: body.map((_, k) => k).filter(k => groups[k] === g), protected: true });
    } else if (s.p < header || !isLeftover(s)) {
      if (last && !last.protected) last.list.push(i);
      else parts.push({ list: [i], protected: false });
    }
  });
  if (parts.length < 2) return whole;
  const blank = text => text.replace(/[^\n]/g, ' ');
  const made = parts.map(({ list, protected: isProtected }) => {
    let text = '', from = 0;
    body.forEach((_, i) => {
      const end = i + 1 < body.length ? body[i + 1].p : source.length;
      text += list.includes(i) ? blank(source.slice(from, body[i].p)) + source.slice(body[i].p, end) : blank(source.slice(from, end));
      from = end;
    });
    return { source: text, ast: parse(text, { dialect: ast.dialect }), version, protected: isProtected, whole: source };
  });
  const marked = made.filter(part => part.protected && isMarked(part.ast));
  return made.map(part => ({ ...part, beside: marked.some(other => other !== part) }));
}

/** Does a body return on its own, outside of the functions in it? */
function returns(body) {
  return body.some(s => {
    let found = s.t === 'return';
    eachBody(s, b => { found = found || returns(b); });
    return found;
  });
}

function join(bodies) {
  return bodies.flatMap(({ body, isProgram }, i) => {
    if (!isProgram || i === bodies.length - 1 || !body.length) return body;
    // what follows runs whatever this program returns, and does not see its variables
    if (!returns(body)) return [{ t: 'do', b: body }];
    const f = { t: 'func', params: [], va: true, body };
    return [{ t: 'call', e: { t: 'call', f: { t: 'paren', e: f }, a: [{ t: 'vararg' }] } }];
  });
}

module.exports = { partsOf, join };

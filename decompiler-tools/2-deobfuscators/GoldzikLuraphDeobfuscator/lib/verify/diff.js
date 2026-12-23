'use strict';
// Compares the trace of a protected script with that of its deobfuscated version.
//
//   const { diff, report } = require('./lib/verify/diff');
//   const r = diff(traceOfOriginal, traceOfOutput, { reads: false });
//   r.same, r.score            no difference at all; share of the actions both have (0 .. 1)
//   r.differences              [{ type: 'missing' | 'extra' | 'changed', where, original, output, before: [lines] }]
//   r.tolerated                actions that only one side has and that nobody could notice, see below
//   console.log(report(r))
//
// Actions are compared in order within one context (main script, each handler, each callback). Contexts are independent of each other,
// because the protection prologue of the original can shift the time at which threads run.
//
// Four things are not compared literally:
//   - Numbers of objects. The original creates objects of its own, so its Frame#2 may be Frame#1 of the output. Names are matched without
//     the number first, then the pairs must fit together: one object of the original is one object of the output.
//   - Positions in error messages, and which of two operands an error names first: they depend on how the code was compiled.
//   - The error of a script that calls LPH_CRASH(), or LPH_ENCFUNC() with a key nobody knows, and that of a numeric loop without numbers.
//   - What the protection does and nobody can see: objects that never became part of the game and were destroyed again, and connections
//     whose handler never did anything. They are only skipped where the other side lacks them, and only when the trace of the original
//     could not be started with its program (`prologue` in trace.js); otherwise the protection is not in there anyway.
// A run that was cut off (step budget) is compared as far as it got.
const { align } = require('./align');
const { format } = require('./trace');

// ---- what is compared ---------------------------------------------------------------------------------------------------------------

const OBJECT = /"(?:[^"\\]|\\.)*"|\b[A-Z]\w*#\d+/g;

/** Text without the numbers of objects; the full names are added to `objects`. */
function anonymous(text, objects) {
  return text.replace(OBJECT, m => {
    if (m[0] === '"') return m;
    objects.push(m);
    return m.slice(0, m.indexOf('#') + 1);
  });
}

// `(internal)`, and nothing at all in v9.2, is what the protection reports for an instruction whose line it does not know
const POSITION = /(?:Luraph Script|LPH|Script|\[string \\?"[^"\n]*?\\?"\]):(?:\d+|\(internal\)|(?=:)):? ?/g;

/** Error texts without what depends on the compiler. */
function neutral(text) {
  return text.replace(POSITION, '')
    .replace(/attempt to call missing method '[^'\n]*' of [\w.]+/g, 'attempt to call a nil value')
    .replace(/attempt to concatenate [\w.]+ with [\w.]+/g, 'attempt to concatenate')
    .replace(/attempt to compare ([\w.]+) <=? ([\w.]+)/g, (_, a, b) => `attempt to compare ${[a, b].sort().join(' and ')}`);
}

/**
 * LPH_CRASH() destroys the VM of a protected script, which then dies with an error nobody can foresee, or spins: a thread that used up its steps
 * at the place where the other one calls LPH_CRASH() can have done the same. It can also be busy with something long, so this proves nothing.
 * Where the author's pcall() catches the error, the other script goes on: what it does from there on is marked (`beyond`, host.js), and lies behind
 * the end of a thread that spins.
 * LPH_ENCFUNC(key, data) is a function that only the right key decrypts, for example one that a server sends. The original tries it with whatever
 * the mock host has answered, which ends with some error as well.
 */
const isUnforeseeable = event => event.kind === 'error' && event.args.some(a => /LPH_(?:CRASH|ENCFUNC)/.test(a));
const spins = event => event.kind === 'note' && event.name === 'step budget';
/** The interpreter computes with the bounds of a numeric loop itself. When one is no number it dies of that, where `for` has an error of its own. */
function isBadLoop(vm, loop) {
  const [, type] = /invalid 'for' [\w ]+ \(number expected, got (\w+)\)$/.exec(loop.args[0]) || [];
  return Boolean(type) && /attempt to (?:perform arithmetic|compare) /.test(vm.args[0]) && vm.args[0].split(/\W+/).includes(type);
}
const SPINNING = 'error (LPH_CRASH)'; // the text of that error in a trace
const STRANGE = 0.1; // score of two runs that have next to nothing in common

/** Trace -> Map: context -> [{ event, text, name, objects }] */
function contexts(trace, reads) {
  const groups = new Map();
  for (const event of trace.events) {
    if ((event.kind === 'note' && !spins(event)) || (event.kind === 'read' && !reads)) continue;
    const where = anonymous(event.where, []);
    if (!groups.has(where)) groups.set(where, []);
    if (spins(event)) {
      groups.get(where).push({ event, name: SPINNING, text: SPINNING, objects: [] });
      continue;
    }
    const objects = [];
    const name = `${event.kind} ${anonymous(event.name, objects)}`;
    const args = event.args.map(a => anonymous(neutral(a), objects)).join(', ');
    if (event.result) anonymous(event.result, objects);
    groups.get(where).push({ event, name, text: `${name}(${args})`, objects });
  }
  return groups;
}

// ---- what nobody can notice --------------------------------------------------------------------------------------------------------------

const PRIVATE = /^(?:Instance\.new|.*#\d+:(?:Destroy|SetControlPoints))$/;

/** Objects of a trace that never touched anything but each other and were destroyed: { has(event) } */
function temporaries(trace) {
  const root = new Map(); // union-find over object names
  const find = o => {
    while (root.get(o) !== o) o = root.get(o);
    return o;
  };
  const visible = new Set();
  const destroyed = new Set();
  const members = new Map(); // event -> its objects
  for (const event of trace.events) {
    if (event.kind === 'note' || event.kind === 'read') continue;
    const objects = [];
    [event.name, ...event.args, event.result || ''].forEach(t => anonymous(t, objects));
    if (!objects.length) continue;
    members.set(event, objects);
    for (const o of objects) if (!root.has(o)) root.set(o, o);
    for (const o of objects) root.set(find(o), find(objects[0]));
    if (/:Destroy$/.test(event.name)) destroyed.add(objects[0]);
    const joins = event.kind === 'set' && /\.Parent$/.test(event.name) && objects.length < 2 && event.args[0] !== 'nil';
    const quiet = event.kind === 'set' || event.kind === 'connect' || (event.kind === 'call' && PRIVATE.test(event.name));
    if (joins || !quiet || event.where) objects.forEach(o => visible.add(o));
  }
  const bad = new Set([...visible].map(find));
  const good = new Set([...destroyed].map(find).filter(o => !bad.has(o)));
  return { has: event => members.has(event) && good.has(find(members.get(event)[0])) };
}

/** Connections whose handler never showed any effect. */
function idleConnections(trace) {
  const busy = new Set();
  for (const e of trace.events) if (e.kind !== 'read' && e.kind !== 'note') busy.add(e.where);
  return { has: e => e.kind === 'connect' && !busy.has(`on ${e.name}`) };
}

function unnoticeable(trace) {
  const sets = [temporaries(trace), idleConnections(trace)];
  return event => event.kind === 'read' || sets.some(s => s.has(event));
}

// ---- comparison ------------------------------------------------------------------------------------------------------------------------------

/** Aligns from the end: what the original does in addition is at its beginning. A run that was cut off has no end to start from. */
function match(a, b, cut) {
  const texts = list => list.map(x => x.text);
  if (cut.a || cut.b) return align(texts(a), texts(b));
  return align(texts(a).reverse(), texts(b).reverse()).map(([i, j]) => [a.length - 1 - i, b.length - 1 - j]).reverse();
}

/** One-to-one assignment of the objects of both traces. */
class Assignment {
  constructor() {
    this.ab = new Map();
    this.ba = new Map();
  }

  /** The first pair of names that contradicts what is known, or null. */
  conflict(a, b) {
    for (let i = 0; i < a.length; i++) {
      const [x, y] = [this.ab.get(a[i]), this.ba.get(b[i])];
      if ((x !== undefined && x !== b[i]) || (y !== undefined && y !== a[i])) return [a[i], b[i]];
    }
    a.forEach((o, i) => {
      this.ab.set(o, b[i]);
      this.ba.set(b[i], o);
    });
    return null;
  }
}

/**
 * What somebody put in front of the program or into its loader runs before the program starts, so it is not in the trace of the original. The
 * result has it at its beginning. Returns the number of these actions there; what the protection only did for itself is none of them.
 */
function countAdded(output, original) {
  const before = { events: original.prologue.actions };
  const hidden = unnoticeable(before);
  let n = 0;
  for (const { event, text } of contexts(before, false).get('') || []) if (n < output.length && output[n].text === text && !hidden(event)) n++;
  return n;
}

/** Compares one context. */
function compareContext(where, a, b, cut, hidden, objects, result) {
  const pairs = match(a, b, cut);
  const spinning = a.some(x => spins(x.event));
  const differences = [];
  const before = (list, i) => list.slice(Math.max(0, i - 3), i).map(x => format(x.event, { where: false }));
  const add = (type, i, j) => differences.push({
    type, where, order: j >= 0 ? j : i,
    original: i < a.length && type !== 'extra' ? format(a[i].event, { where: false }) : '',
    output: j < b.length && type !== 'missing' ? format(b[j].event, { where: false }) : '',
    before: type === 'extra' ? before(b, j) : before(a, i),
  });

  const gap = (fromA, toA, fromB, toB, last) => {
    const extra = [];
    for (let j = fromB; j < toB; j++) extra.push(j);
    for (let i = fromA; i < toA; i++) {
      if (spins(a[i].event)) continue;
      const at = extra.findIndex(j => b[j].name === a[i].name);
      if (at >= 0 && a[i].event.kind === 'error' && (isUnforeseeable(b[extra[at]].event) || isBadLoop(a[i].event, b[extra[at]].event))) {
        result.matched++;
        extra.splice(at, 1);
      } else if (at >= 0 && !hidden.a(a[i].event)) {
        add('changed', i, extra[at]);
        result.changed++;
        extra.splice(at, 1);
      } else if (hidden.a(a[i].event)) {
        result.tolerated.original++;
      } else if (last && cut.b) {
        result.unknown.original++;
      } else {
        add('missing', i, -1);
        result.missing++;
      }
    }
    for (const j of extra) {
      if (spins(b[j].event)) continue;
      if (hidden.b(b[j].event)) result.tolerated.output++;
      else if ((last && cut.a) || (spinning && b[j].event.beyond)) result.unknown.output++;
      else {
        add('extra', -1, j);
        result.extra++;
      }
    }
  };

  let [x, y] = [0, 0];
  for (const [i, j] of pairs) {
    gap(x, i, y, j, false);
    const wrong = objects.conflict(a[i].objects, b[j].objects);
    if (wrong) {
      add('changed', i, j);
      differences[differences.length - 1].note = `${wrong[0]} is ${wrong[1]} here, but not elsewhere`;
      result.changed++;
    } else if (!spins(a[i].event) && !spins(b[j].event)) {
      result.matched++;
    }
    [x, y] = [i + 1, j + 1];
  }
  gap(x, a.length, y, b.length, true);
  result.differences.push(...differences);
}

function diff(original, output, { reads = false } = {}) {
  const result = {
    ran: true, // false: one of the scripts could not be run at all
    same: false, score: 0, matched: 0, missing: 0, extra: 0, changed: 0,
    tolerated: { original: 0, output: 0 }, // only on one side, but unnoticeable
    unknown: { original: 0, output: 0 }, // behind the point where the other run was cut off
    differences: [], notes: [],
  };
  for (const [name, t] of [['original', original], ['output', output]]) {
    const ran = t.status !== 'unreadable' && t.status !== 'failed';
    if (!ran) result.ran = false;
    if (t.stopped) result.notes.push(`the ${name} ${ran ? 'was cut off' : 'did not run'}: ${t.stopped}`);
  }
  if (!result.ran) return result;

  const [a, b] = [contexts(original, reads), contexts(output, reads)];
  const cut = { a: original.stopped !== '', b: output.stopped !== '' };
  const strict = Boolean(original.prologue);
  const hidden = strict ? { a: () => false, b: () => false } : { a: unnoticeable(original), b: unnoticeable(output) };
  if (reads) for (const side of ['a', 'b']) {
    const quiet = hidden[side];
    hidden[side] = e => (e.kind === 'read' ? side === 'a' : quiet(e));
  }
  const objects = new Assignment();
  for (const where of new Set([...a.keys(), ...b.keys()])) {
    const output = b.get(where) || [];
    const added = strict && where === '' ? countAdded(output, original) : 0;
    result.matched += added;
    compareContext(where, a.get(where) || [], output.slice(added), cut, hidden, objects, result);
  }
  const wrong = result.missing + result.extra + 2 * result.changed;
  const all = 2 * result.matched + wrong;
  result.score = all ? (2 * result.matched) / all : 1;
  result.same = wrong === 0;
  // The protection of a script can take longer than the whole budget. What it did says nothing about the program behind it.
  const [begun, expected] = [a, b].map(side => (side.get('') || [{ text: '' }])[0].text);
  if (original.status === 'stopped' && result.score < STRANGE && begun !== expected) {
    result.ran = false;
    result.notes.push('until then it did nothing that the result does');
  }
  return result;
}

/** Text of a result: verdict, then the first differences. */
function report(r, { limit = 10, width = 220 } = {}) {
  const cutText = s => (s.length > width ? `${s.slice(0, width)}...` : s);
  const lines = [...r.notes];
  if (!r.ran) return [...lines, 'not compared'].join('\n');
  const counts = [`${r.matched} equal`];
  for (const k of ['missing', 'extra', 'changed']) if (r[k]) counts.push(`${r[k]} ${k}`);
  const skipped = r.tolerated.original + r.tolerated.output;
  if (skipped) counts.push(`${skipped} unnoticeable ones skipped`);
  if (r.unknown.original + r.unknown.output) counts.push(`${r.unknown.original + r.unknown.output} after the cut`);
  const same = r.notes.length ? 'same behaviour as far as both ran' : 'same behaviour';
  lines.push(`${r.same ? same : `different (score ${r.score.toFixed(3)})`}: ${counts.join(', ')}`);
  for (const d of r.differences.slice(0, limit)) {
    lines.push('', `${d.type}${d.where ? ` in ${d.where}` : ''}${d.note ? ` (${d.note})` : ''}`);
    d.before.forEach(l => lines.push(`      ${cutText(l)}`));
    if (d.original) lines.push(`  - ${cutText(d.original)}`);
    if (d.output) lines.push(`  + ${cutText(d.output)}`);
  }
  if (r.differences.length > limit) lines.push('', `... ${r.differences.length - limit} more differences`);
  return lines.join('\n');
}

module.exports = { diff, report };

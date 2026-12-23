'use strict';
/*
 * Differential tests in made-up worlds (invented.js). One run of a script in a faithful host only shows what happens to be done there; here
 * every seed is another world, and seeds are tried until no new block of the code is entered for a while.
 *
 *   fuzzFunctions(program, toSource, options)   every function on its own, called with made-up arguments and upvalues: the IR (executed by
 *                                               ir/interp.js) against toSource(program), the decompiled text. A difference is an error of
 *                                               the decompiler or of the clean-up passes.
 *   fuzzScript(program, original, options)      the whole protected script against its IR. A difference is an error of the evaluator.
 *     options: seeds, patience (seeds without a new block before giving up), ms (CPU time), only: [function id], onResult, first (seed)
 *
 * Result: { fn, seeds, blocks, covered, entered: Set, mismatch: null | { seed, at, expected, got, before, source } }, for fuzzFunctions an
 * array of them. `mismatch` describes the first event (trace entry, see host.js) in which the two runs differ.
 */
const { InventedHost } = require('./invented');
const { hintsOf } = require('./hints');
const { compile } = require('./codegen');
const { native } = require('./exec');
const { cpuNow } = require('../rt/clock');
const { parse } = require('../lang/parser');
const printer = require('../lang/printer');
const interp = require('../ir/interp');
const IR = require('../ir/ir');

const FUNCTION_LIMITS = { steps: 3e5, sliceSteps: 3e5, maxEvents: 400, maxThreads: 60 };
const SCRIPT_LIMITS = { steps: 2e8, sliceSteps: 3e7, maxEvents: 3000, maxThreads: 300 };

const print = ast => (printer.print ? printer.print(ast) : printer.make().blk((ast.main || ast).body));

// ---- programs --------------------------------------------------------------------------------------------------------------

/** Ids of the functions that can come into being when `id` runs, `id` first. */
function functionsWithin(program, id) {
  const found = new Set([String(id)]);
  for (const f of found) {
    const fn = program.fns[f];
    if (fn) for (const c of IR.facts(fn).closures) found.add(String(c.fn));
  }
  return [...found];
}

/** A program whose main function makes a closure of function `id` over made-up upvalues, calls it and shows what came of all that. */
function isolate(program, id) {
  const { E: e, S: s, T: t, Up } = IR;
  const target = program.fns[id];
  const input = (what, i, result) => s.mcall(result, e.call(e.global('__input'), [e.str(what + i), e.bool(what === 'arg' && i > target.nparams)]));
  const upvalues = Array.from({ length: target.nups }, (_, i) => i + 1); // upvalue i lives in register i, the closure in register 0
  const args = Array.from({ length: target.nparams + (target.vararg ? 2 : 0) }, (_, i) => i + 1);
  const stmts = [
    ...upvalues.flatMap(i => [input('up', i, `u${i}`), s.set(e.reg(i), e.res(`u${i}`, 1))]),
    s.set(e.reg(0), e.closure(target.id, upvalues.map(Up.reg))),
    ...args.map(i => input('arg', i, `a${i}`)),
    s.call(e.call(e.global('__ready'), [])),
    s.mcall('r', e.call(e.reg(0), args.map(i => e.res(`a${i}`, 1)))),
    s.mcall('end', e.call(e.global('__seen'), [...upvalues.map(e.reg), e.mres('r')])),
  ];
  const fns = { fuzz: IR.fn('fuzz', { blocks: { 0: IR.block(0, stmts, t.return([])) } }) };
  for (const f of functionsWithin(program, id)) if (program.fns[f]) fns[f] = program.fns[f];
  fns[id] = { ...target, parent: 'fuzz' };
  return { main: 'fuzz', fns, target: program.target, notes: [] };
}

/** The program with a report in front of every block and branch of the functions `ids`: { program, blocks: their number }. */
function instrument(program, ids) {
  const { E: e, S: s } = IR, fns = { ...program.fns };
  let blocks = 0;
  const mark = (name, b) => {
    blocks++;
    const { term } = b, stmts = [s.call(e.call(e.global('__block'), [e.str(name)])), ...b.stmts];
    return { ...b, stmts, term: term.t === 'if' ? { ...term, a: mark(name + 'a', term.a), b: mark(name + 'b', term.b) } : term };
  };
  for (const id of ids) {
    const marked = Object.entries(fns[id].blocks).map(([k, b]) => [k, mark(`${id}/${k}`, b)]);
    fns[id] = { ...fns[id], blocks: Object.fromEntries(marked) };
  }
  return { program: { ...program, fns }, blocks };
}

// ---- runs ------------------------------------------------------------------------------------------------------------------

/**
 * What two equal programs may word differently: positions, the name the protection gives its chunk or a loader the code it unpacks (none
 * is the text itself), and the special text for calling a method that does not exist (a VM looks the method up first and then calls nil).
 */
const plain = text => text
  .replace(/\[string "[^\n]*?"\]:\d+: /g, '')
  .replace(/(?:\bLuraph )?\bScript:(?:\d*|\(internal\)): /g, '')
  .replace(/attempt to iterate over (?=a \w+ value)/g, 'attempt to call ')
  .replace(/attempt to call missing method '[^']*' of [\w ]+/g, 'attempt to call a nil value')
  .replace(/\(Luraph (?=attempt |invalid |bad |missing |unable )/g, '(');

const describe = e => plain(`${e.kind} ${e.name}(${e.args.join(', ')})${e.where ? ` in ${e.where}` : ''}`);

/** One run of a compiled program (environment -> main function): { events: [text], stopped: which budget ended it, or null }. */
function run(program, options, entered) {
  const host = new InventedHost(options);
  host.G.set('__input', native('', (name, extra) => [host.invent(name, extra ? 'one of several' : 'input', name)]));
  host.G.set('__block', native('', id => { entered.add(id); return []; }));
  host.G.set('__ready', native('', () => { host.settled = true; return []; }));
  host.G.set('__seen', native('', (...values) => {
    host.record('end', '', values);
    host.addCallbacks('result', values);
    return [];
  }));
  host.run(program(host.env));
  if (!host.stopped) host.drive(2);
  return { events: host.events.filter(e => e.kind !== 'note').map(describe), stopped: host.stopped || null };
}

// `nil:m(f())`: a VM fails in front of the arguments and Luau behind them, so the same error comes earlier or later
const isLookup = event => /^error \(attempt to index [\w ]+ with '/.test(event);
const failsLater = (early, late, i) => isLookup(early.events[i]) && late.events.includes(early.events[i], i);

// a VM runs a numeric for step by step: a bound that is no number fails in its first addition or comparison, which name other types
const BOUND = /invalid 'for' [\w ]+ \(number expected, got \w+\)/;
const STEP = /attempt to (?:perform arithmetic \((?:add|sub)\) on \w+(?: and \w+)?|compare \w+ <=? \w+)/;
const same = (x, y) => x === y || x.replace(BOUND, 'no number') === y.replace(STEP, 'no number') || x.replace(STEP, 'no number') === y.replace(BOUND, 'no number');

/** Index of the first difference, -1 when there is none. A run that a budget ended only has to agree as far as it got. */
function compare(a, b) {
  const common = Math.min(a.events.length, b.events.length);
  for (let i = 0; i < common; i++) {
    if (!same(a.events[i], b.events[i])) return failsLater(a, b, i) || failsLater(b, a, i) ? -1 : i;
  }
  if (a.events.length === b.events.length) return -1;
  return (a.events.length < b.events.length ? a : b).stopped ? -1 : common;
}

/** Runs both programs in one world after the other. `marked` is the one that reports its blocks. */
function search({ expected, got, marked, blocks, hints, limits }, options) {
  const { seeds, patience, first = 1, ms = Infinity } = options;
  const result = { seeds: 0, blocks, covered: 0, entered: new Set(), mismatch: null }, started = cpuNow();
  for (let seed = first, idle = 0; seed < first + seeds && idle < patience && cpuNow() - started < ms; seed++) {
    const before = result.entered.size, world = { seed, hints, ...limits };
    const a = run(expected, world, expected === marked ? result.entered : new Set());
    const b = run(got, world, got === marked ? result.entered : new Set());
    const at = compare(a, b);
    result.seeds++;
    if (at >= 0) {
      const event = r => (at < r.events.length ? r.events[at] : `nothing more${r.stopped ? ` (${r.stopped})` : ''}`);
      result.mismatch = { seed, at, expected: event(a), got: event(b), before: a.events.slice(Math.max(0, at - 3), at) };
      break;
    }
    if (result.entered.size > before) idle = 0;
    else idle += result.entered.size < blocks ? 1 : patience / 6; // with everything covered a few more worlds are enough
  }
  result.covered = result.entered.size;
  return result;
}

const compileText = source => compile(parse(source), 'Script');

function fuzzFunction(program, id, toSource, options) {
  const alone = isolate(program, id), marked = instrument(alone, [String(id)]);
  let source, got;
  try {
    source = toSource(alone);
    got = compileText(source);
  } catch (e) {
    const mismatch = { seed: 0, at: 0, expected: 'source text without syntax errors', got: e.stack.split('\n').slice(0, 3).join(' '), before: [], source };
    return { fn: String(id), seeds: 0, blocks: marked.blocks, covered: 0, entered: new Set(), mismatch };
  }
  const expected = compileText(print(interp.toAst(marked.program)));
  const hints = hintsOf(functionsWithin(program, id).map(f => program.fns[f]).filter(Boolean));
  const setup = { expected, got, marked: expected, blocks: marked.blocks, hints, limits: FUNCTION_LIMITS };
  const result = { fn: String(id), ...search(setup, { seeds: 400, patience: 100, ...options }) };
  if (result.mismatch) result.mismatch.source = source;
  return result;
}

/** With a time limit every function gets an equal share of what is left, those with the fewest functions inside (the cheapest) first. */
function fuzzFunctions(program, toSource, options = {}) {
  const results = [], until = cpuNow() + (options.ms || Infinity);
  const ids = [...options.only || Object.keys(program.fns).filter(id => id !== String(program.main))];
  if (options.ms) {
    const size = new Map(ids.map(id => [id, functionsWithin(program, id).length]));
    ids.sort((a, b) => size.get(a) - size.get(b));
  }
  for (const [i, id] of ids.entries()) {
    const left = until - cpuNow();
    if (left <= 0) break;
    const result = fuzzFunction(program, id, toSource, { ...options, ms: left / (ids.length - i) });
    results.push(result);
    if (options.onResult) options.onResult(result);
  }
  return results;
}

/**
 * Libraries of LuaJIT. A loader looks for them first and calculates with what it finds, so they are only made up for a program that uses
 * them itself: with made-up results the loader would unpack something else.
 */
const LUAJIT = ['bit', 'jit', 'ffi'];

function missingLibraries(program) {
  const used = new Set(), expr = e => IR.walkExpr(e, x => { if (x.t === 'global') used.add(x.v); });
  for (const f of IR.functionsOf(program)) for (const b of IR.blocksOf(f)) IR.walkBlock(b, { expr });
  return LUAJIT.filter(name => !used.has(name));
}

function fuzzScript(program, original, options = {}) {
  const marked = instrument(program, Object.keys(program.fns)), hints = hintsOf(Object.values(program.fns));
  const got = compileText(print(interp.toAst(marked.program))), limits = { ...SCRIPT_LIMITS, missing: missingLibraries(program) };
  const setup = { expected: compileText(original), got, marked: got, blocks: marked.blocks, hints, limits };
  return { fn: String(program.main), ...search(setup, { seeds: 1000, patience: 40, ...options }) };
}

module.exports = { fuzzFunctions, fuzzScript, isolate, instrument };

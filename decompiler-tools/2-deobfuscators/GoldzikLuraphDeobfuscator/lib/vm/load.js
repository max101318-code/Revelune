'use strict';
/*
 * From the file to the main closure of the protected program.
 *
 * The script runs in our own runtime the way its host would run it: unpacking stages that end in loadstring, the deserialiser of the
 * bytecode, checks of the host, the maker of closures. Interpreters are recognised by their dispatch loop, and the program is the first
 * closure of one that is called with the arguments of the script (or the first one at all if the script does not pass its arguments on,
 * v11 - v12). There the run stops: nothing of the program itself gets executed. When that function is only a prologue that decrypts the
 * real script (v15), bootstrap.js goes on from there. Loaders that ask the engine for more than its name (v14.6 - v14.9: objects, their
 * layout, enums) run in the mock host of bootstrap.js from their beginning.
 *
 *   load(file, { profile, limits, date, input }) -> { main, globals, profile, version, stages, plain, prologue, notes }
 *     date      what os.time() says when a prologue runs in the mock host (seconds since 1970), see bootstrap.js
 *     input     { source, ast, version, whole, beside } when the file has been read already, see parts.js
 *     main      closure of the interpreter that stands for the main function (.node, .scope())
 *     globals   environment of the run, from mkGlobals()
 *     profile   host the script was made for (rt/profiles.js): given, or found by trying
 *     stages    sources that were passed to loadstring on the way
 *     plain     source text of the program, if there is no interpreter at all; main is missing then
 *     prologue  the function that started the program, if it was not the first one
 *     notes     what the user should know, for example why the program behind a prologue was not reached
 *     added     statements (syntax trees) that somebody put into the loader of the script; they run before the program
 *     left      globals that the loader has set when the program starts: [{ name, statement }], the assignment as a syntax tree
 *     unreached the program behind a prologue was not reached, because of this
 *     conversation  then: the requests and messages of the prologue in the mock host, a line of text for each
 *   LoadError: there is nothing to work with; the message is meant for the user, see source.js
 */
const { dialectsOf, DIALECT_OF_HOST } = require('../lang/dialects');
const { eachNode } = require('../rt/analysis');
const RT = require('../rt/runtime');
const A = require('../dec/ast');
const { NAME } = require('../dec/names-syntax');
const { PROFILES, lacking } = require('./hosts');
const { isInterpreter } = require('./pe/analyse');
const { eachExpr, subBlocks, subExprs } = require('./pe/syntax');
const records = require('./records');
const { recordInterpreters } = require('./records/shape');
const { separateLoops } = require('./records/separate');
const { enterScript, runFromStart, isPrologue } = require('./bootstrap');
const { isMarked, protectorOf, notLuraph } = require('./origin');
const { readSource, LoadError, notStarted, OTHER_SYNTAX, UNKNOWN } = require('./source');
const { isWrapper } = require('./wrapper');

// ---- hosts ----------------------------------------------------------------------------------------------------------------------------------

// One run may take that long. Some versions run their deserialiser on their own interpreter, with millions of instructions.
const LIMITS = { steps: 4e9, ms: 25000 };
const UNPACKING_MS = 5000; // v7 - v9 need less than a second for it

/** Hosts whose grammar the program fits. */
function hostsFor(ast) {
  const dialects = dialectsOf(ast);
  return PROFILES.filter(host => dialects.includes(DIALECT_OF_HOST[host]));
}

/** Fields of globals the code names, `bit.bxor` for example. */
function fieldsIn(ast) {
  const found = new Set();
  for (const f of ast.funcs) {
    eachNode(f, () => {}, e => { if (e.t === 'index' && e.o.t === 'global' && e.k.t === 'str') found.add(`${e.o.v}.${e.k.v}`); });
  }
  return found;
}

/** Those of them the code cannot do without: `if bit and bit.bxor then` asks for the library first. */
function neededIn(ast) {
  const uses = new Map(); // global -> how often it is named, less the times a field of it is
  const count = (name, n) => uses.set(name, (uses.get(name) || 0) + n);
  for (const f of ast.funcs) {
    eachNode(f, () => {}, e => {
      if (e.t === 'global') count(e.v, 1);
      else if (e.t === 'index' && e.o.t === 'global' && e.k.t === 'str') count(e.o.v, -1);
    });
  }
  return [...fieldsIn(ast)].filter(name => !uses.get(name.split('.')[0]));
}

/**
 * The hosts in the order in which they are worth trying: a script that computes with `bit.bxor` or looks at functions with `debug.getinfo` was not
 * made for a host without these functions, even if it can be started there. A script that asks for the libraries of several hosts tells nothing.
 */
function likeliestFirst(hosts, ast) {
  const missing = lacking(hosts, fieldsIn(ast));
  return [...hosts].sort((a, b) => missing.get(a) - missing.get(b));
}

/**
 * Hosts that are more likely than the one an interpreter was started on: it came out of loadstring and needs functions which that one does not
 * have. The text around it only unpacks and runs everywhere. The hosts in front of that one were tried already.
 */
function likelier(hosts, { profile, needed }) {
  const missing = lacking(hosts, needed);
  return missing.get(profile) ? hosts.slice(hosts.indexOf(profile) + 1).filter(host => !missing.get(host)) : [];
}

// ---- one run -------------------------------------------------------------------------------------------------------------------------------

// thrown through the running script when there is nothing more to learn from it
class Stop {
  constructor(result) { this.result = result; }
}

/** Functions whose call starts an interpreter: the dispatch loop is in the function itself or in a function without parameters inside of it. */
function interpretersIn(ast) {
  const found = new Set();
  for (const f of ast.funcs) {
    if (!isInterpreter(f)) continue;
    found.add(f);
    if (!f.params.length && !f.va && f.parent && f.parent !== ast.main) found.add(f.parent);
  }
  for (const { node, runner } of recordInterpreters(ast)) found.add(node).add(runner);
  return found;
}

/** Does a string constant look like an encoded program: long, or longer than a word of any language? */
const isData = s => s.length >= 1000 || (s.length >= 200 && !/\s/.test(s)) || s.startsWith('LPH');

/**
 * loads: the chunk can start other programs, mayLoad: it can reach loadstring without naming it, getfenv()["load" .. "string"],
 * data: length of the longest string that may be a program, passes: it hands its arguments on.
 */
function usesOf(ast) {
  const uses = { loads: false, mayLoad: false, data: 0, passes: false };
  for (const f of ast.funcs) {
    eachNode(f, () => {}, e => {
      if (e.t === 'global' && (e.v === 'loadstring' || e.v === 'load')) uses.loads = true;
      else if (e.t === 'global' && e.v === 'getfenv') uses.mayLoad = true;
      else if (e.t === 'str' && isData(e.v)) uses.data = Math.max(uses.data, e.v.length);
      else if (e.t === 'vararg' && f === ast.main) uses.passes = true;
    });
  }
  return uses;
}

/**
 * Statements somebody put into the loader of a protected script, `loadstring(game:GetObjects(id)[1].Source)()` for example: calls whose results
 * nobody needs, that use the engine and nothing of the loader. Statements that share a global with them belong to them, `run = loadstring` in
 * front of `run(game:HttpGet(url))()`. What they load is not known, but the program starts without them as well.
 * `remove`: takes them out of the tree.
 */
function additions(ast, engine, remove = false) {
  const [name] = engine.split('.'), candidates = [];
  /** Names of the globals in a statement; null if it uses something of the loader. */
  const globalsOf = s => {
    const names = new Set();
    let own = false;
    for (const part of subExprs(s)) eachExpr(part, e => {
      if (e.t === 'global') names.add(e.v);
      if (e.t === 'local_' || e.t === 'func' || e.t === 'vararg') own = true;
    });
    return own ? null : names;
  };
  const look = list => {
    for (const s of list) {
      const sets = s.t === 'assign' && s.l.length === 1 && s.l[0].t === 'global' ? s.l[0].v : null;
      const names = sets !== null || s.t === 'call' ? globalsOf(s) : null;
      if (names) candidates.push({ s, list, sets, names, added: names.has(name) });
      else subBlocks(s).forEach(look);
    }
  };
  ast.funcs.forEach(f => look(f.body));
  const made = new Set(candidates.map(c => c.sets)), shared = new Set();
  for (let before = -1; before < shared.size;) {
    before = shared.size;
    for (const c of candidates) {
      c.added = c.added || [...c.names].some(n => shared.has(n));
      if (c.added) c.names.forEach(n => { if (made.has(n)) shared.add(n); });
    }
  }
  const found = candidates.filter(c => c.added);
  if (remove) found.forEach(({ s, list }) => list.splice(list.indexOf(s), 1));
  return found.map(c => c.s);
}

/**
 * The globals a loader has set, as far as they can be written down: constants, and functions of the host under another name. One loader of v14.3 keeps
 * loadstring in getfenv()[",,,,,"], and its script starts only if it finds it there.
 */
function globalsSet(env, before) {
  const names = new Map([...before].reverse().map(([name, value]) => [value, name])), found = [];
  for (const name of env.keys()) {
    const v = env.get(name), isValue = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
    if (typeof name !== 'string' || v === before.get(name) || !(isValue || names.has(v))) continue;
    const place = NAME.test(name) ? A.global(name) : A.field(A.call(A.global('getfenv'), []), name);
    const value = !isValue ? A.global(names.get(v)) : typeof v === 'string' ? A.str(v) : typeof v === 'number' ? A.num(v) : v ? A.TRUE() : A.FALSE();
    found.push({ name, statement: A.sAssign([place], [value]) });
  }
  return found;
}

/** `without`: name of an engine object; statements that somebody added to the loader and that use it are left out. */
function run(source, profile, limits, without = null) {
  const globals = RT.mkGlobals(profile), rt = RT.runtimeOf(globals), untouched = new Map(rt.env.keys().map(name => [name, rt.env.get(name)]));
  const args = [new RT.LuaTable(), new RT.LuaTable()]; // values nobody else has
  const chunks = [], needed = new Set(); // sources, and the functions of libraries that the ones behind the first need
  let interpreters = false, carried = 0;
  let marked = false; // is there a program of Luraph in one of the chunks?
  let passed = true; // do the arguments of the script reach the program?
  let wrapper = null; // function of the interpreter that only starts the program
  let doubtful = 0; // number of the chunk that only runs because it may load another one
  const reaches = a => a[0] === args[0] && a[1] === args[1];
  rt.output = () => {};
  let added = [];
  const onChunk = (chunk, ast) => {
    chunks.push(ast.src);
    if (chunks.length > 1) for (const name of neededIn(ast)) needed.add(name);
    if (without !== null && chunks.length === 1) added = additions(ast, without, true);
    if (!hostsFor(ast).includes(profile)) throw new Stop({ error: OTHER_SYNTAX });
    const own = interpretersIn(ast), uses = usesOf(ast);
    marked = marked || isMarked(ast);
    if (own.size && !marked) throw new Stop({ error: UNKNOWN, foreign: true });
    for (const f of own) { chunk.watched.add(f); interpreters = true; }
    if (!interpreters && !(uses.loads && uses.data)) {
      if (ast.src.length * 4 < carried) return; // too short to be what the script carries (as hex digits or \ddd): a test of loadstring
      if (!uses.data) throw new Stop({ plain: ast.src });
      if (!uses.mayLoad) throw new Stop({ error: UNKNOWN });
      doubtful = chunks.length;
    }
    carried = Math.max(carried, uses.data);
    // tests of loadstring and small helpers do not count, only what brings the program closer
    if (own.size || (uses.loads && uses.data)) passed = passed && uses.passes;
    chunk.entered = (closure, a) => { if (closure !== wrapper && (reaches(a) || !(passed || wrapper))) throw new Stop({ main: closure }); };
  };
  const attempt = start => {
    rt.onChunk = onChunk;
    rt.R.onOpaque = name => { throw new Stop({ error: `the script needs the engine: ${name}`, engine: name }); };
    rt.limit(limits);
    try {
      rt.withEngine(start);
      return { error: interpreters ? 'the script ended without starting its program' : UNKNOWN };
    } catch (e) {
      if (e instanceof Stop) return e.result;
      if (doubtful === chunks.length && (e instanceof RT.LuaError || e instanceof RangeError)) return { error: UNKNOWN };
      if (e instanceof RT.LuaError) return { error: RT.tostr(e.value) };
      if (e instanceof RangeError) return { error: e.message };
      throw e;
    } finally {
      rt.limit();
      rt.onChunk = rt.R.onOpaque = null;
    }
  };
  const result = attempt(() => rt.load(source, '=Script')(...args)), left = globalsSet(rt.env, untouched);
  /** Lets the function `first` run until it starts another one with the arguments of the script. */
  const proceed = first => { wrapper = first; return attempt(() => first(...args)); };
  return { ...result, globals, profile, stages: chunks.slice(1), needed, interpreters, marked, carried, proceed, left, ...(added.length ? { added } : {}) };
}

/** The program itself, when the first function of the VM only prepares and starts it. That of v6 - v12 has nothing to prepare, see unwrap.js. */
function enterProgram({ proceed, needed, ...loaded }) {
  if (isPrologue(loaded.main) || records.fits(loaded.main) || !isWrapper(loaded)) return loaded;
  const { main, error } = proceed(loaded.main);
  if (main) return { ...loaded, main, prologue: loaded.main };
  return { ...loaded, notes: [`the constants of the program may still be encrypted: ${error}`] };
}

// ---- all hosts -----------------------------------------------------------------------------------------------------------------------------

function load(file, options = {}) {
  const { source: text, ast, version, whole = text, beside = false } = options.input || readSource(file), source = separateLoops(text, ast), failures = [];
  const limits = { ...LIMITS, ...options.limits }, foreign = () => new LoadError(notLuraph(whole, version));
  let marked = beside || isMarked(ast);
  if (!marked) { // the program may still be packed, unless somebody else has signed the script
    const { data, loads, mayLoad } = usesOf(ast);
    if (!data || !(loads || mayLoad) || protectorOf(whole)) throw foreign();
    limits.ms = Math.min(limits.ms, UNPACKING_MS);
  }
  const inMockHost = ({ profile, stages }) => {
    const globals = RT.mkGlobals(profile), { main, stopped } = runFromStart(source, globals, options);
    if (main) return { main, globals, profile, version, stages };
    failures.push(`mock host: ${stopped}`);
    return null;
  };
  // A loader that somebody added something to may be one that needs no engine by itself.
  const withoutAdditions = ({ profile, engine }) => {
    if (!additions(ast, engine).length) return null;
    const r = run(source, profile, limits, engine);
    return r.main ? enterScript({ ...enterProgram(r), version }, source, options) : null;
  };
  let stuck = null; // run on Roblox that started an interpreter, but did not get to the program
  let emptied = false; // is there an interpreter, but nothing it could run?
  const hosts = options.profile ? [options.profile] : likeliestFirst(hostsFor(ast), ast);
  for (const profile of hosts) {
    let r = run(source, profile, limits);
    for (const other of r.main ? likelier(hosts, r) : []) {
      const there = run(source, other, limits);
      if (there.main) { r = there; break; }
    }
    marked = marked || r.marked;
    if (r.foreign || (r.plain !== undefined && !marked)) throw foreign();
    if (r.main) return enterScript({ ...enterProgram(r), version }, source, options);
    if (r.error === undefined) return { ...r, version };
    failures.push(`${profile}: ${r.error}`);
    if (r.interpreters && r.carried <= 'LPH:'.length) emptied = true; // the interpreter of v15 has this text itself, for its error messages
    if (r.engine) { // asked while unpacking, decompressing or loading
      const found = withoutAdditions(r) || (marked ? inMockHost(r) : null);
      if (found) return found;
    } else if (profile === 'roblox' && r.interpreters) stuck = r;
  }
  if (stuck) {
    const found = inMockHost(stuck);
    if (found) return found;
  }
  if (!marked) throw foreign();
  throw new LoadError(notStarted(failures, emptied), { version, attempts: failures });
}

module.exports = { load, LoadError, hostsFor };

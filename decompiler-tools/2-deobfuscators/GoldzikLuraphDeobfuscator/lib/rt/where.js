// Not strict on purpose: V8 hides a strict function and all of its callers from CallSite.getFunction(). Lua code may ask which
// function runs at a level (debug.info, getfenv), so all modules whose functions can be on the stack above Lua code are sloppy.
//
// The Lua call stack, recovered from the JS stack only when somebody asks (error messages, debug.*, getfenv(level)).
// Compiled functions are scripts named "lua:<n>"; line i of such a script holds code of Lua line lines[i].
// Builtins call Lua values through a function named luaCall, which marks a C function level (in coroutines: luaPcall, luaXpcall);
// luaResume marks the base of a coroutine; below luaHandler comes the stack of the error that the handler of an xpcall is running for.
const { LuaError } = require('./value');

const scripts = new Map(); // script name -> { lines, chunk: { name }, node }
let nextScript = 0;

function register(info) {
  const name = `lua:${++nextScript}`;
  scripts.set(name, info);
  return name;
}

// JS stack frames from `below` (a function on the stack) on, without that function
function callSites(limit, below) {
  const { prepareStackTrace, stackTraceLimit } = Error;
  Error.stackTraceLimit = limit;
  Error.prepareStackTrace = (_, sites) => sites;
  const holder = {};
  Error.captureStackTrace(holder, below);
  const sites = holder.stack;
  Error.prepareStackTrace = prepareStackTrace;
  Error.stackTraceLimit = stackTraceLimit;
  return sites;
}

// ---- errors under xpcall ----
const ERROR_FRAMES = 200;
LuaError.capture = () => callSites(ERROR_FRAMES, LuaError);
const handled = []; // the errors whose handlers are running, innermost last

/** calls the handler of an xpcall for the error e, as if it ran where the error happened */
function luaHandler(handler, value, e) {
  handled.push(e);
  try { return handler(value); } finally { handled.pop(); }
}

// ---- levels ----
// a level is { script, line, f }: script null and line -1 for C functions, f undefined if it cannot be told
const cLevel = f => ({ script: null, line: -1, f: f && (f.builtin || f) });

// the closure behind a JS function of a script: late and generator versions name it (compile.js)
const closureOf = f => f && (f.closure || (f.node ? f : undefined));

// Level of a Lua function. V8 needs a while to find out the line, and getfenv() does not care about it.
class LuaLevel {
  constructor(script, site) { this.script = script; this.site = site; this.f = closureOf(site.getFunction()); }
  get line() { return this.script.lines[this.site.getLineNumber() - 1] || 0; }
}

// The levels in a list of frames, innermost first, as soon as `enough` of them are known; atError: the C function in which it starts counts as well
function levelsIn(sites, atError, enough) {
  const out = [];
  let open = null, top = atError; // open: C level whose function comes next
  for (const s of sites) {
    if (out.length >= enough && open === null) return { out, complete: true };
    const script = scripts.get(s.getFileName());
    if (script) {
      out.push(new LuaLevel(script, s));
      open = null;
      top = false;
      continue;
    }
    const name = s.getFunctionName();
    if (name === 'luaCall') {
      out.push(open = cLevel(undefined));
      top = false;
    } else if (name === 'luaPcall' || name === 'luaXpcall') { // the native frames between generators are strict, too
      const f = s.getFunction();
      out.push(cLevel(f));
      open = null;
      top = false;
    } else if (name === 'luaResume') {
      return { out, complete: true };
    } else if (name === 'luaHandler') {
      const e = handled[handled.length - 1];
      return { out: e.sites ? out.concat(levelsIn(e.sites, true, enough - out.length).out) : out, complete: true };
    } else {
      const f = s.getFunction();
      if (!f || !f.lname) continue;
      if (open) { open.f = f.builtin || f; open = null; } else if (top) out.push(cLevel(f));
      top = false;
    }
  }
  return { out, complete: false };
}

/**
 * levels of the running Lua stack, innermost first, at least `depth` of them if there are so many. Every frame costs microseconds, and some
 * scripts ask for their environment whenever they decode a constant: the first look is a short one.
 */
function levels(depth) {
  for (let limit = 3 + 2 * depth; ; limit *= 4) {
    const sites = callSites(limit, levels), { out, complete } = levelsIn(sites, false, depth);
    if (complete || sites.length < limit) return out;
  }
}

/** The Lua function that called the running builtin `f`, undefined if something else did. Much cheaper than levels(1), which captures a stack. */
const callerOf = f => closureOf(f.caller);

// what luaO_chunkid makes of a chunk name
function chunkId(name) {
  if (name[0] === '=' || name[0] === '@') return name.slice(1);
  const nl = name.search(/[\r\n]/);
  const first = nl < 0 ? name : name.slice(0, nl);
  const MAX = 60 - '[string "..."]'.length - 1;
  return nl < 0 && first.length <= MAX ? `[string "${first}"]` : `[string "${first.slice(0, MAX)}..."]`;
}

/** "chunk:line: " of the Lua function at a level (1 = innermost), "" for C functions and beyond the end of the stack */
function where(level) {
  const l = levels(level)[level - 1];
  return l && l.script ? `${chunkId(l.script.chunk.name)}:${l.line}: ` : '';
}

/** the same for a JS exception that is not a LuaError, found in the text of its stack */
function whereThrown(e) {
  const m = /\blua:(\d+):(\d+)/.exec(e.stack), script = m && scripts.get(`lua:${m[1]}`);
  return script ? `${chunkId(script.chunk.name)}:${script.lines[m[2] - 1] || 0}: ` : '';
}

module.exports = { register, levels, callerOf, luaHandler, where, whereThrown, chunkId };

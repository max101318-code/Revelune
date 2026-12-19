'use strict';

// Restoring a name that the obfuscator threw away is only worth printing when it is
// provable. The text rule in astclean can prove `local P = math` while P is used as
// `P.floor` everywhere, but real VM files re-declare the same short names inside
// (`local P = s:byte(k) return P + 1`), and a text scan cannot tell the two apart -
// so it refuses, and on the user's own files it never reported a single alias.
//
// Luau's own parser can: `bin/luau-ast` resolves every variable reference to the
// declaration that binds it. Two references with the same declaration location are the
// same variable, no matter how many other `P`s the file has. This module asks the
// parser, classifies each reference of a candidate alias, and only reports the bindings
// whose every use is a library access. A candidate is a local bound to a library global
// (`local P = math`) or to one of its members (`local char = string.char`), and only while
// the file never writes that global itself - `math = {}` or `string.char = f` would make the
// name something else, and so would the same statement spelled through the alias or through
// the environment table (see libraryWrites). Each group is printed as its own declaration
// (`local P, G = math, table`), so a short name the file reuses deeper down cannot be
// mistaken for it: the note names the declaration, not the name.
// Cheap too: 120 ms spawn + 50 ms parse for 1.7 MB.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { luauAst } = require('./harness');

// globals whose only useful form is `NAME.field`, and globals called directly
const LIBS = new Set(['math', 'table', 'string', 'os', 'io', 'bit32', 'utf8', 'coroutine',
  'debug', 'game', 'workspace', 'shares']);
const FUNCS = new Set(['setmetatable', 'getmetatable', 'tonumber', 'tostring', 'type', 'pcall',
  'xpcall', 'rawget', 'rawset', 'rawlen', 'select', 'unpack', 'require', 'print', 'warn',
  'assert', 'error', 'next', 'ipairs', 'pairs', 'loadstring', 'load']);

const MAX_JSON = 1 << 29;   // 512 MB of AST text: far above any script we handle

function astOf(text) {
  const exe = luauAst();
  if (!exe || !fs.existsSync(exe)) return null;
  let file;
  try {
    file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'deobalias_')), 'a.lua');
    fs.writeFileSync(file, Buffer.from(text, 'latin1'));
    // Two attempts, and only ever after a failed first one. Both notes go silent when the parser
    // cannot answer, and a spawn that loses on a busy console - which is what `npm test` is, with the
    // engine suites running next to it - used to cost the whole claim without a trace. Retrying costs
    // the ~170 ms only in the case where the first answer was unusable. A failed spawn reports a
    // non-zero or absent status, so that one test covers both kinds of failure; truncated output is
    // caught by the parse below it.
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = spawnSync(exe, [file], {
        encoding: 'latin1', timeout: 120000, maxBuffer: MAX_JSON,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (r.status !== 0) continue;
      let j;
      try {
        j = JSON.parse(r.stdout);
      } catch {
        continue;
      }
      if (j && j.root) return j.root;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (file) { try { fs.unlinkSync(file); } catch {} }
  }
}

// Both notes ask the same question of the same bytes, and each parser call is a process spawn
// (~170 ms). One entry is enough because the two calls are back to back on one text, and the key
// is that text in full, so a stale entry cannot exist by construction - a different file simply
// misses and re-parses.
let lastParse = null;
function rootOf(text) {
  if (lastParse && lastParse.text === text) return lastParse.root;
  const root = astOf(text);
  lastParse = { text, root };
  return root;
}

function eachNode(n, fn, parent, key) {
  if (Array.isArray(n)) {
    for (const x of n) eachNode(x, fn, parent, key);
    return;
  }
  if (!n || typeof n !== 'object') return;
  fn(n, parent, key);
  for (const k of Object.keys(n)) {
    if (k === 'type') continue;
    eachNode(n[k], fn, n, k);
  }
}

// one entry per `local a, b = math, table` that binds at least one known library
function collectBinds(root, byLoc, stmts) {
  eachNode(root, (n) => {
    if (n.type !== 'AstStatLocal' || !Array.isArray(n.vars) || !Array.isArray(n.values)) return;
    if (n.vars.length !== n.values.length) return;
    let group = null;
    for (let i = 0; i < n.vars.length; i++) {
      const v = n.vars[i], val = n.values[i];
      if (!v || v.type !== 'AstLocal' || !val) continue;
      // `local P = math` names the library itself, `local char = string.char` one member of it.
      // Both are the same claim about the same global, so both need the write check below.
      const base = val.type === 'AstExprGlobal' ? val.global
        : val.type === 'AstExprIndexName' && val.expr && val.expr.type === 'AstExprGlobal'
          ? val.expr.global : null;
      if (!base || (!LIBS.has(base) && !FUNCS.has(base))) continue;
      const field = base === val.global ? null : val.index;
      const lib = field ? `${base}.${field}` : base;
      // `local type = type` renames nothing: the note exists to recover a name the obfuscator
      // threw away, so a bind whose local already spells its library is noise about ordinary Lua
      if (v.name === lib) continue;
      const b = { alias: v.name, base, lib, call: FUNCS.has(base) || !!field,
        used: 0, bad: null, group: null };
      if (!group) { group = []; stmts.push(group); }
      b.group = group;
      group.push(b);
      byLoc.set(v.location, b);
    }
  });
}

// Every library global the file writes itself - `math = {}`, `table.insert = f`,
// `string["char"] = f`, `function bit32.bxor() end`, and the same statements spelled another
// way: through the alias (`P.floor = nil`, `function P.char() end`), through the shared
// environment (`_G.math = {}`, `_G["math"] = {}`), or through `rawset` (`rawset(string,
// "char", f)`). After any of those a name bound to that library is not the library any more,
// so nothing about it may be claimed. Writing a field of some *other* table (`t.floor = 1`)
// is not a write to the library, and a shadowing `local math = …` needs no rule here: the
// parser then reports the bind's value as a local, and only a global value is a library bind.
// What is left unprovable: a computed key (`_G[k] = f`, `rawset(_G, k, f)`) - which library it
// rewrites depends on a value this pass does not evaluate - and a sandboxed environment, where
// `getfenv()`/`setfenv` can put `math` somewhere other than `_G`; both can only ever leave a
// claim standing, never invent one.
function constKey(k) {
  if (typeof k === 'string') return k;
  return k && k.type === 'AstExprConstantString' ? k.value : null;
}

// which library a table expression reads back: a global by its own name, an alias bound to a
// library, or `_G` when the write reaches the environment table itself
function readBack(node, byLoc) {
  if (!node) return null;
  if (node.type === 'AstExprGlobal') return node.global;
  if (node.type === 'AstExprLocal' && node.local) {
    const b = byLoc.get(node.local.location);
    return b ? b.base : null;
  }
  if (node.type === 'AstExprIndexName' || node.type === 'AstExprIndexExpr') {
    return readBack(node.expr, byLoc);
  }
  return null;
}

// the library a write lands on: the table being written, or - for `_G`, whose fields *are* the
// globals - the name the write spells as its key
function writtenLibrary(node, byLoc) {
  if (!node) return null;
  const table = readBack(node.type === 'AstExprIndexName' || node.type === 'AstExprIndexExpr'
    ? node.expr : node, byLoc);
  if (table !== '_G') return table;
  return constKey(node.type === 'AstExprIndexName' || node.type === 'AstExprIndexExpr'
    ? node.index : null);
}

// The ladder pass asks the same question with two spellings excused, because they mean something
// different there: rebinding a LOCAL (`f = string`, then later `f = table`) is not a write into a
// library - the walk judges each site by the binding in force at that statement - and `X[1] = X`
// with a numeric key is the ladder's own bookkeeping, which stores the table into itself and cannot
// replace a named member like `string.char`. Nothing else is excused: `math = {}`, `P.floor = nil`,
// `_G["math"] = {}`, `rawset(string, "char", f)` and `function bit32.bxor() end` still dirty the
// library exactly as they do for the file-wide alias.
function isSelfStore(stmt) {
  if (!stmt || stmt.type !== 'AstStatAssign') return false;
  if ((stmt.vars || []).length !== 1 || (stmt.values || []).length !== 1) return false;
  const target = stmt.vars[0], value = stmt.values[0];
  if (!target || target.type !== 'AstExprIndexExpr') return false;
  if (!target.index || target.index.type !== 'AstExprConstantNumber') return false;
  const table = target.expr, same = (a, b) => (a && b && a.type === b.type
    && (a.type === 'AstExprLocal' ? localLoc(a) === localLoc(b)
      : a.type === 'AstExprGlobal' && a.global === b.global));
  return same(table, value);
}

function libraryWrites(root, byLoc, ladderShapes) {
  const dirty = new Set();
  const mark = (library) => {
    if (library && (LIBS.has(library) || FUNCS.has(library))) dirty.add(library);
  };
  eachNode(root, (n) => {
    if (n.type === 'AstStatAssign' && Array.isArray(n.vars)) {
      if (ladderShapes && isSelfStore(n)) return;
      n.vars.forEach((t) => {
        if (ladderShapes && t && t.type === 'AstExprLocal') return;
        mark(writtenLibrary(t, byLoc));
      });
    } else if (n.type === 'AstStatFunction') {
      mark(writtenLibrary(n.name, byLoc));
    } else if (n.type === 'AstExprCall' && Array.isArray(n.args)
      && readBack(n.func, byLoc) === 'rawset') {
      const table = readBack(n.args[0], byLoc);
      mark(table === '_G' ? constKey(n.args[1]) : table);
    }
  });
  return dirty;
}

// A reference to a library alias is safe to report while it only ever reaches a field of
// that library (`P.floor`, `Y.char`, `P["floor"]`) or, for a callable global, is the
// function being called (`L("2")`). Anything else - passed on, returned, indexed for a
// value, reassigned, captured - means the code could see something other than the library.
function classify(b, node, parent, key) {
  if (b.bad) return;
  if (!parent) { b.bad = 'top level'; return; }
  if (parent.type === 'AstExprIndexName' && parent.expr === node) { b.used++; return; }
  if (parent.type === 'AstExprIndexExpr' && parent.expr === node) { b.used++; return; }
  if (parent.type === 'AstExprCall' && parent.func === node && b.call) { b.used++; return; }
  b.bad = `${parent.type}${key ? ' as ' + key : ''}`;
}

function proof(text) {
  const root = rootOf(text);
  if (!root) return null;         // no parser to ask: the caller must not claim anything
  const byLoc = new Map();
  const stmts = [];
  collectBinds(root, byLoc, stmts);
  if (!byLoc.size) return [];
  // drop every bind whose library the file rewrote, before any use of it is counted: a bind
  // with no use left never reaches the report.
  const dirty = libraryWrites(root, byLoc);
  for (const [loc, b] of byLoc) if (dirty.has(b.base)) byLoc.delete(loc);
  if (!byLoc.size) return [];
  eachNode(root, (n, parent, key) => {
    if (n.type !== 'AstExprLocal' || !n.local) return;
    const b = byLoc.get(n.local.location);
    if (b) classify(b, n, parent, key);
  });
  const out = [];
  for (const group of stmts) {
    const ok = group.filter((b) => !b.bad && b.used);
    if (!ok.length) continue;
    out.push({
      decl: `local ${ok.map((b) => b.alias).join(', ')} = ${ok.map((b) => b.lib).join(', ')}`,
      items: ok.map((b) => ({ alias: b.alias, lib: b.lib })),
    });
  }
  // A name two groups both claim means the reader cannot tell them apart by name, which is
  // the one thing this note has to get right, so both claims are dropped.
  const claims = new Map();
  for (const g of out) for (const it of g.items) claims.set(it.alias, (claims.get(it.alias) || 0) + 1);
  return out.map((g) => {
    const keep = g.items.filter((it) => claims.get(it.alias) === 1);
    if (!keep.length) return null;
    return {
      decl: `local ${keep.map((b) => b.alias).join(', ')} = ${keep.map((b) => b.lib).join(', ')}`,
      items: keep,
    };
  }).filter(Boolean);
}

// ---- MoonVeil's ladder sites, read one at a time ------------------------------------
// The brand signature counts `X={[0b10]=0b11,[0b11]=Y}X[1]=X` (src/signatures.json), which says
// HOW MANY bindings the generator rebound but not WHAT each one was. Each site is preceded, in the
// same function body, by straight-line reads of the library (`f=string` then `_,b=f.gsub,f.char`),
// so the value a given site swallowed can be resolved for THAT site - which is a different, weaker
// claim than the file-wide alias above, and the reason it survives on a file where the alias rule
// correctly reports nothing: these short names really are rebound over and over, but each ladder
// site stands where its own read is the binding in force.
//
// What this walk refuses, and why:
//   - a site whose name is not read back by the very next statement (`X[1]=X`) is not this shape,
//     and the ordinary two-key table `{[2]=3,[3]=b}` is not claimed either;
//   - the right side is read before the left side is written, because the site is
//     self-referential: `b = {[0b10]=0b11,[0b11]=b}` asks what `b` WAS;
//   - a nested function body or a branch is its own scope: bindings made inside never leak out, and
//     a name whose binding moved or vanished inside one is treated as unknown afterwards, since the
//     branch may not have run and the closure may run later;
//   - a library the file rewrote anywhere (libraryWrites, read through EVERY binding each local
//     ever had rather than the last one) takes all of that library's sites out; rebinding a local
//     and the ladder's own `X[1]=X` are excluded from that question, for the reasons in
//     libraryWrites;
//   - a value this walk cannot read (a call, an arithmetic expression, a member of a member) leaves
//     that site reported as unresolved rather than guessed.
//
// On the user's MoonVeil 2.0.23 carrier the file holds 45 ladder sites, this walk reaches 43 of
// them (two sit where the walk does not follow), and 21 name a library function. 少報 is the only
// direction the misses go: an unreadable site is counted as unresolved, never invented.
function isNum(x, v) { return !!x && x.type === 'AstExprConstantNumber' && x.value === v; }
function localLoc(e) { return e && e.type === 'AstExprLocal' && e.local ? e.local.location : null; }

// the parser spells a statement list two ways: an AstStatBlock carries `body` as the list itself,
// while a function or an `if` carries `body` as that block. Reading only one of the two quietly
// walks an empty program, which is the difference between 0 sites and 45. Every caller reaches the
// list through the node that owns it, so `.body` is asked twice and no call passes an array here.
function statementsOf(node) {
  if (!node) return [];
  if (Array.isArray(node.body)) return node.body;
  return statementsOf(node.body);
}

// a library global, a member of one, or a name this walk has read as one of those
function readLibrary(e, bind) {
  if (!e) return null;
  if (e.type === 'AstExprGlobal') return LIBS.has(e.global) || FUNCS.has(e.global) ? e.global : null;
  if (e.type === 'AstExprLocal') return bind.get(localLoc(e)) || null;
  if (e.type === 'AstExprIndexName' && e.op === '.') {
    const base = readLibrary(e.expr, bind);
    return base && LIBS.has(base) ? `${base}.${e.index}` : null;
  }
  return null;
}

function ladderTable(node) {
  if (!node || node.type !== 'AstExprTable' || !Array.isArray(node.items) || node.items.length !== 2) return null;
  const [a, b] = node.items;
  if (!a || !b) return null;
  // The keys are the whole shape test: a positional item (`{3, b}`) carries no `key` at all, so the
  // same line that asks for `2` and `3` already refuses it - a separate `kind` check would be a guard
  // no input can reach, and an unreachable guard is one nothing can prove.
  if (!isNum(a.key, 2) || !isNum(a.value, 3) || !isNum(b.key, 3)) return null;
  return b.value;
}

// `X[1]=X` - the read-back half of the shape, which is what makes it a ladder and not a table
function readsItselfBack(stmt, loc) {
  if (!stmt || stmt.type !== 'AstStatAssign') return false;
  if ((stmt.vars || []).length !== 1 || (stmt.values || []).length !== 1) return false;
  const target = stmt.vars[0], value = stmt.values[0];
  if (!target || target.type !== 'AstExprIndexExpr') return false;
  return localLoc(target.expr) === loc && isNum(target.index, 1) && localLoc(value) === loc;
}

function addUnion(unions, loc, lib) {
  const set = unions.get(loc) || new Set();
  set.add(lib);
  unions.set(loc, set);
}

function walkStat(n, st, next) {
  if (!n || typeof n !== 'object') return;
  if (n.type === 'AstStatAssign' || n.type === 'AstStatLocal') {
    const vars = n.vars || [], vals = n.values || [];
    const locs = vars.map((v, i) => (n.type === 'AstStatLocal'
      ? (v && v.type === 'AstLocal' ? v.location : null) : localLoc(v)));
    vals.forEach((v) => scanExpr(v, st));
    const read = vals.map((v) => readLibrary(v, st.bind));
    // the site has to be judged before the write lands on the same name
    if (n.type === 'AstStatAssign' && vars.length === 1 && vals.length === 1 && locs[0]) {
      const wrapped = ladderTable(vals[0]);
      if (wrapped && localLoc(wrapped) === locs[0] && readsItselfBack(next, locs[0])) {
        st.sites.push({ name: vars[0].local.name, lib: readLibrary(vars[0], st.bind) });
      }
    }
    locs.forEach((loc, i) => {
      if (!loc) return;
      if (read[i]) { st.bind.set(loc, read[i]); addUnion(st.unions, loc, read[i]); }
      else st.bind.delete(loc);
    });
    return;
  }
  if (n.type === 'AstStatCompoundAssign') {
    scanExpr(n.value, st);
    (n.vars || []).forEach((v) => { const l = localLoc(v); if (l) st.bind.delete(l); });
    return;
  }
  if (n.type === 'AstStatBlock') { walkBody(statementsOf(n), st); return; }
  // Every statement that owns a block hands it over as a child of its own: the parser spells an
  // `if` with `thenbody`/`elsebody`, a `while`/`repeat`/`for` with `body`, and those names are not
  // interchangeable - reading `if.body` finds nothing and the whole branch goes unwalked, which is
  // how a real carrier lost the sites sitting in its dispatch tree. So the blocks are collected by
  // type rather than by key, and every other child is read as an expression in this scope.
  const blocks = [];
  Object.keys(n).forEach((k) => {
    if (k === 'type') return;
    if (n[k] && n[k].type === 'AstStatBlock') blocks.push(n[k]);
    else scanExpr(n[k], st);
  });
  blocks.forEach((b) => withScope(statementsOf(b), st));
}

function scanExpr(x, st) {
  if (Array.isArray(x)) { x.forEach((y) => scanExpr(y, st)); return; }
  if (!x || typeof x !== 'object') return;
  if (x.type === 'AstExprFunction') { withScope(statementsOf(x.body), st); return; }
  for (const k of Object.keys(x)) if (k !== 'type') scanExpr(x[k], st);
}

function withScope(body, st) {
  const saved = st.bind;
  st.bind = new Map(saved);
  // A closure can run at any later time, and a branch can be skipped, so a name this scope touched
  // is unknown where the statement came from. The binding map is the whole record of what a scope
  // touched - every write the walk makes either sets an entry or deletes one - so comparing the map
  // with what it entered with catches both halves. Reading only the entries still present was bug
  // #178: `local g = function() if x then b = t end end` erased `b` from the closure's copy and the
  // caller went on claiming what `b` used to hold. What is deliberately NOT propagated is a write of
  // the same library (`b = string.char` where `b` already held `string.char`): running that closure
  // leaves the same claim true, so it cannot make an outer site wrong.
  const inner = new Map();
  const walkIn = (list) => {
    for (let i = 0; i < list.length; i++) {
      const before = new Map(st.bind);
      walkStat(list[i], st, list[i + 1]);
      before.forEach((lib, loc) => { if (st.bind.get(loc) !== lib) inner.set(loc, true); });
    }
  };
  walkIn(body);
  const restored = saved;
  inner.forEach((_v, loc) => restored.delete(loc));
  st.bind = restored;
}

function walkBody(body, st) {
  for (let i = 0; i < body.length; i++) walkStat(body[i], st, body[i + 1]);
}

function ladders(text) {
  const root = rootOf(text);
  if (!root) return null;                       // no parser: the caller must not claim anything
  const st = { bind: new Map(), unions: new Map(), sites: [] };
  walkBody(statementsOf(root), st);
  if (!st.sites.length) return { total: 0, named: [], unresolved: 0 };
  // which sites survive the library-write check depends on the library, and `libraryWrites` reads
  // one binding per declaration while this walk needs every binding the name ever had - so the
  // union is handed over as the map and each base library is asked on its own. The third argument
  // tells that pass this is the ladder question: rebinding a local and the ladder's own `X[1]=X`
  // are not writes into a library there (see libraryWrites).
  const dirtyFor = (base) => {
    const asMap = { get: (loc) => { const s = st.unions.get(loc); if (!s || !s.has(base)) return undefined; return { base }; } };
    return libraryWrites(root, asMap, true).has(base);
  };
  const cache = new Map();
  const named = [];
  for (const site of st.sites) {
    if (!site.lib) continue;
    const base = site.lib.split('.')[0];
    if (!cache.has(base)) cache.set(base, dirtyFor(base));
    if (cache.get(base)) continue;
    named.push(site.lib);
  }
  const counts = new Map();
  named.forEach((lib) => counts.set(lib, (counts.get(lib) || 0) + 1));
  return {
    total: st.sites.length,
    unresolved: st.sites.length - named.length,
    named: [...counts].map(([lib, count]) => ({ lib, count })).sort((a, b) => a.lib.localeCompare(b.lib)),
  };
}

module.exports = { proof, ladders, LIBS, FUNCS };

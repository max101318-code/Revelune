'use strict';
/*
 * Luraph's macros (LPH_NO_VIRTUALIZE, LPH_JIT, LPH_ENCSTR, ...) are replaced while a script is protected. Scripts that also have to run
 * unprotected define functions with the same names that do nothing; these definitions survive and are of no use in the result:
 *
 *   LPH_JIT = function(f) return f end      loadstring("function LPH_JIT(f) return f end ...")()
 *
 * They are removed and what is left of the calls, LPH_JIT(f), becomes f. LPH_ENCFUNC(key, data) stays: that is a function nobody can decrypt
 * without the key, see vm/pe/sealed.js.
 */
const { walk, eachSub, eachExpr, mapSub, mapExpr, mapBodies, isConst } = require('../scope');
const { parse } = require('../../lang/parser');

const MACRO = /^LPH_[A-Z_]+$/;
const KEPT = /^LPH_(CRASH|OBFUSCATED|LINE|HOOK_FIX)$/; // these mean something in the result
const isEncrypted = e => e.f.v === 'LPH_ENCFUNC' && e.a.length > 0 && e.a[0].t !== 'func';

// function(x, ...) return x end, function() end, function() return {} end
function isShim(f) {
  if (f.t !== 'func') return false;
  if (!f.body.length) return true;
  const [s] = f.body;
  if (f.body.length > 1 || s.t !== 'return' || s.r.length > 1) return false;
  const [e] = s.r;
  return !e || e.t === 'vararg' || (e.t === 'local_' && f.params.includes(e.b)) || (e.t === 'table' && !e.it.length) || isConst(e);
}

/** Globals a chunk of macro definitions sets, null when it does anything else. */
function shimsOf(text) {
  if (!/LPH_/.test(text)) return null;
  let main;
  try {
    ({ main } = parse(text));
  } catch {
    return null;
  }
  const names = [];
  for (const s of main.body) {
    if (s.t !== 'assign' || !s.l.every(l => l.t === 'global') || !s.r.every(e => isConst(e) || isShim(e))) return null;
    names.push(...s.l.map(l => l.v));
  }
  return names;
}

/** Removes the definitions and unwraps the calls. Returns { definitions: [names], calls: number }. */
function removeMacros(main) {
  const definitions = new Set(), used = new Set();
  let calls = 0;

  // which of these globals does the script use for anything but calls of macros?
  const loaded = s => {
    const e = s.t === 'call' && s.e.t === 'call' ? s.e.f : null;
    if (!e || e.t !== 'call' || e.f.t !== 'global' || !/^(loadstring|load)$/.test(e.f.v) || !e.a.length || e.a[0].t !== 'str') return null;
    return shimsOf(e.a[0].v);
  };
  const isMacroCall = e => e.t === 'call' && e.f.t === 'global' && MACRO.test(e.f.v) && !KEPT.test(e.f.v) && !isEncrypted(e);
  walk(main.body, { expr: e => {
    if (e.t === 'global') used.add(e.v);
    if (isMacroCall(e)) calls++;
  } });

  const unwrap = e => {
    if (e.t === 'func') {
      block(e.body);
      return e;
    }
    mapSub(e, unwrap);
    if (!isMacroCall(e)) return e;
    if (/^LPH_(NO_VIRTUALIZE|JIT|JIT_MAX|JIT_ULTRA|NO_UPVALUES|ENCFUNC|ENCSTR|ENCNUM|ENCBUF|REWRITE)$/.test(e.f.v) && e.a.length) return e.a[0];
    return e;
  };
  const defines = s => s.t === 'assign' && s.l.length === 1 && s.l[0].t === 'global' && MACRO.test(s.l[0].v) && isShim(s.r[0]);
  const block = list => {
    for (let i = 0; i < list.length; i++) {
      const s = list[i], names = loaded(s);
      if (names && names.every(n => MACRO.test(n) || !used.has(n))) {
        names.filter(n => MACRO.test(n)).forEach(n => definitions.add(n));
        list.splice(i--, 1);
        continue;
      }
      if (defines(s)) {
        definitions.add(s.l[0].v);
        list.splice(i--, 1);
        continue;
      }
      mapExpr(s, unwrap);
      mapBodies(s, b => { block(b); return b; });
      // if not LPH_OBFUSCATED then <definitions> end
      if (s.t === 'if' && !s.els && s.cl.every(c => !c.b.length && isPlainTest(c.c)) && definitions.size) list.splice(i--, 1);
    }
  };
  if (calls || [...used].some(n => MACRO.test(n) || /^(loadstring|load)$/.test(n)) || hasDefinition(main)) block(main.body);
  return { definitions: [...definitions], calls };
}

function hasDefinition(main) {
  let found = false;
  walk(main.body, { stat: s => { if (s.t === 'assign' && s.l.some(l => l.t === 'global' && MACRO.test(l.v))) found = true; } });
  return found;
}

// not LPH_OBFUSCATED, LPH_JIT == nil: a test of names without calls
function isPlainTest(e) {
  let plain = true, macro = false;
  const look = x => {
    if (x.t === 'global' && MACRO.test(x.v)) macro = true;
    if (x.t === 'call' || x.t === 'method') plain = false;
    eachSub(x, look);
  };
  look(e);
  return plain && macro;
}

module.exports = { removeMacros, eachExpr };

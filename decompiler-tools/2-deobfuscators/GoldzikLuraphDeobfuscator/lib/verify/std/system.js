'use strict';
// os, debug and loadstring of Luau. Time comes from the host's virtual clock.
const E = require('../exec');
const A = require('./args');
const { LuaTable, LuaThread, X, native } = E;
const { NONE } = A;

// ---- os ----

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const two = n => String(n).padStart(2, '0');

function dayOfYear(d) {
  return Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5) + 1;
}

/** strftime in the C locale; undefined for an unknown conversion. */
function strftime(c, d) {
  const h12 = d.getUTCHours() % 12 || 12;
  switch (c) {
    case 'a': return DAYS[d.getUTCDay()].slice(0, 3);
    case 'A': return DAYS[d.getUTCDay()];
    case 'b': case 'h': return MONTHS[d.getUTCMonth()].slice(0, 3);
    case 'B': return MONTHS[d.getUTCMonth()];
    case 'c': return `${strftime('a', d)} ${strftime('b', d)} ${String(d.getUTCDate()).padStart(2)} ${strftime('X', d)} ${d.getUTCFullYear()}`;
    case 'd': return two(d.getUTCDate());
    case 'D': case 'x': return `${two(d.getUTCMonth() + 1)}/${two(d.getUTCDate())}/${two(d.getUTCFullYear() % 100)}`;
    case 'F': return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
    case 'H': return two(d.getUTCHours());
    case 'I': return two(h12);
    case 'j': return String(dayOfYear(d)).padStart(3, '0');
    case 'm': return two(d.getUTCMonth() + 1);
    case 'M': return two(d.getUTCMinutes());
    case 'n': return '\n';
    case 'p': return d.getUTCHours() < 12 ? 'AM' : 'PM';
    case 'r': return `${two(h12)}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} ${strftime('p', d)}`;
    case 'R': return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
    case 'S': return two(d.getUTCSeconds());
    case 't': return '\t';
    case 'T': case 'X': return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
    case 'w': return String(d.getUTCDay());
    case 'y': return two(d.getUTCFullYear() % 100);
    case 'Y': return String(d.getUTCFullYear());
    case 'z': return '+0000';
    case 'Z': return 'UTC';
    case '%': return '%';
  }
  return undefined;
}

function osLibrary(clock) {
  return {
    clock: () => [clock.cpu()],
    difftime: (...a) => [A.number(a, 1) - A.optNumber(a, 2, 0)],
    time(...a) {
      if (a[0] === undefined) return [Math.floor(clock.unix())];
      const t = A.table(a, 1);
      const get = (k, otherwise) => {
        const v = E.num(t.get(k));
        if (v !== undefined) return Math.trunc(v);
        if (otherwise === undefined) throw E.libError(`field '${k}' missing in date table`);
        return otherwise;
      };
      const [sec, min, hour, day, month, year] = [get('sec', 0), get('min', 0), get('hour', 12), get('day'), get('month'), get('year')];
      const ms = Date.UTC(year, month - 1, day, hour, min, sec);
      return [Number.isFinite(ms) ? ms / 1000 : undefined];
    },
    date(...a) {
      let fmt = A.optString(a, 1, '%c');
      const time = a[1] === undefined ? Math.floor(clock.unix()) : A.number(a, 2);
      if (fmt[0] === '!') fmt = fmt.slice(1);
      const d = new Date(Math.trunc(time) * 1000);
      if (time < 0 || Number.isNaN(d.getTime())) return [undefined];
      if (!fmt.startsWith('*t')) {
        return [fmt.replace(/%([\s\S])?/g, (_, c) => {
          const s = c === undefined ? undefined : strftime(c, d);
          if (s === undefined) throw A.argValueError(1, 'invalid conversion specifier');
          return s;
        })];
      }
      const t = new LuaTable();
      const fields = {
        sec: d.getUTCSeconds(), min: d.getUTCMinutes(), hour: d.getUTCHours(), day: d.getUTCDate(), month: d.getUTCMonth() + 1,
        year: d.getUTCFullYear(), wday: d.getUTCDay() + 1, yday: dayOfYear(d), isdst: false,
      };
      for (const k in fields) t.set(k, fields[k]);
      return [t];
    },
  };
}

// ---- debug ----

/** Frame of a suspended thread, or null: level 0 is its innermost function. */
function threadFrame(co, level) {
  const f = E.frameFunction(co.frames[co.ci - level]);
  return level >= 0 && level < co.ci && f ? { f, line: -1 } : null;
}

const nameOf = f => (f && f.node ? f.node.name || '' : (f && f.lname) || '');

/** debug.info(...a) as far as the script gets to see it: `host` see install(). */
function info(a, host) {
  const co = a[0] instanceof LuaThread ? a.shift() : null;
  const what = a[0];
  let at;
  if (typeof what === 'number') {
    if (what < 0) throw A.argValueError(1, "level can't be negative");
    at = co && co !== X.th ? threadFrame(co, Math.trunc(what)) : E.levelInfo(Math.trunc(what));
  } else if (typeof what === 'function' && !co) {
    at = { f: what, line: what.node ? E.lineOf(what.node) : -1 };
  } else {
    throw A.argValueError(1, 'function or level expected');
  }
  const options = A.string(a, 2);
  if (!at) return NONE;
  const { f } = at;
  const out = [];
  const seen = new Set();
  for (const c of options) {
    if (seen.has(c)) throw A.argValueError(2, 'duplicate option');
    seen.add(c);
    switch (c) {
      case 's': out.push(f && f.node ? E.chunkOf(f) : '[C]'); break;
      case 'l': out.push(host.lineOf(at)); break;
      case 'n': out.push(f && f.node && !host.showsFrames() ? '' : nameOf(f)); break;
      case 'f': out.push(f || undefined); break;
      case 'a': out.push(f && f.node ? f.node.params.length : 0, f && f.node ? f.node.va : true); break;
      default: throw A.argValueError(2, 'invalid option');
    }
  }
  return out;
}

function traceback(a, host) {
  const co = a[0] instanceof LuaThread ? a.shift() : null;
  const level = A.optInteger(a, 2, co ? 0 : 1);
  if (level < 0) throw A.argValueError(2, "level can't be negative");
  const message = A.optString(a, 1, undefined);
  let s = message === undefined ? '' : message + '\n';
  if (!host.showsFrames()) return [`${s}Script:1\n`];
  for (let i = level; i < level + 200; i++) {
    const at = co && co !== X.th ? threadFrame(co, i) : E.levelInfo(i);
    if (!at) break;
    const name = nameOf(at.f);
    s += at.f && at.f.node ? `${E.chunkOf(at.f)}:${at.line}` : '[C]';
    s += `${name ? ` function ${name}` : ''}\n`;
  }
  return [s];
}

const debugLibrary = {
  profilebegin: (...a) => { A.string(a, 1); return NONE; },
  profileend: () => NONE,
};

/** The label under which the memory of the running script is counted; setting it gives the one before. */
function memoryCategory() {
  const usual = 'Default';
  let current = usual;
  return {
    setmemorycategory(...a) {
      const before = current;
      current = A.string(a, 1);
      return [before];
    },
    resetmemorycategory: () => { current = usual; return NONE; },
    getmemorycategory: () => [current],
  };
}

/**
 * `host` = { cpu(), unix(), lineOf(level), showsFrames() }, see host.js; `compile(source, chunkname)` returns a function or throws a syntax error
 * with .message.
 */
function install(G, { host, compile }) {
  G.set('os', A.library(osLibrary(host)));
  G.set('debug', A.library({ info: (...a) => info(a, host), traceback: (...a) => traceback(a, host), ...debugLibrary, ...memoryCategory() }));
  G.set('loadstring', native('loadstring', (...a) => {
    const source = A.string(a, 1);
    const name = A.optString(a, 2, source);
    try {
      return [compile(source, name)];
    } catch (e) {
      if (e.name !== 'LuaSyntaxError') throw e;
      return [undefined, `${E.chunkId(name)}:${e.line}: ${e.reason}`];
    }
  }));
}

module.exports = { install, strftime };

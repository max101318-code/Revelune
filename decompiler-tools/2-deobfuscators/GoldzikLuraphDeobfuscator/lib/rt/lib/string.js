// Not strict on purpose, see where.js.
// string library
const { LuaTable } = require('../value');
const { NONE } = require('../support');
const { matcher } = require('../pattern');
const P = require('../pack');
const { format } = require('../format');

const SPECIALS = /[\^$*+?.([%-]/;
const NIL = [undefined];
// eslint-disable-next-line no-control-regex
const ASCII = /^[\0-\x7f]*$/;

module.exports = (R, A) => {
  const { fail, tostr, index, luaCall, style } = R;
  const { luau, version, floats, jit } = style;
  const lastMatchRule = version >= 5.3 && !luau; // 5.3.3+ does not match an empty string right behind the previous match

  // start position for find/match (0-based), or -1 behind the end
  function startOf(s, init, name) {
    let i = init === undefined ? 1 : A.int(init, 3, name);
    if (i < 0) i = Math.max(1, s.length + i + 1);
    else if (i === 0) i = 1;
    return i > s.length + 1 ? -1 : i - 1;
  }
  function run(p, s, from) {
    try {
      return matcher(p).exec(s, from);
    } catch (e) {
      if (e.value === undefined) throw e;
      throw fail(e.value); // adds the position
    }
  }

  const lib = {
    byte(s, i, j) {
      if (typeof s !== 'string') s = A.str(s, 1, 'byte', arguments.length);
      if (typeof i !== 'number') i = A.optInt(i, 1, 2, 'byte');
      if (j === undefined || j === i) {
        const c = s.charCodeAt(i < 0 ? i + s.length : i - 1);
        return c === c ? [c] : NONE;
      }
      j = A.int(j, 3, 'byte');
      if (i < 0) i = Math.max(1, i + s.length + 1);
      else if (i === 0) i = 1;
      if (j < 0) j += s.length + 1;
      else if (j > s.length) j = s.length;
      const r = [];
      for (; i <= j; i++) r.push(s.charCodeAt(i - 1));
      return r;
    },
    char(...codes) {
      for (let i = 0; i < codes.length; i++) {
        const c = codes[i];
        if (!(c >= 0 && c <= 255) || typeof c !== 'number') {
          codes[i] = A.int(c, i + 1, 'char');
          if (codes[i] < 0 || codes[i] > 255) throw A.argError(i + 1, 'char', luau || version < 5.2 ? 'invalid value' : 'value out of range');
        }
      }
      return [String.fromCharCode(...codes)];
    },
    sub(s, i, j) {
      if (typeof s !== 'string') s = A.str(s, 1, 'sub', arguments.length);
      const n = s.length;
      i = typeof i === 'number' ? Math.trunc(i) : A.int(i, 2, 'sub', arguments.length);
      j = j === undefined ? -1 : typeof j === 'number' ? Math.trunc(j) : A.int(j, 3, 'sub');
      if (i < 0) i = Math.max(1, n + i + 1);
      else if (i === 0) i = 1;
      if (j < 0) j += n + 1;
      else if (j > n) j = n;
      return [i > j ? '' : s.slice(i - 1, j)];
    },
    len(s) { return [typeof s === 'string' ? s.length : A.str(s, 1, 'len', arguments.length).length]; },
    lower(s) {
      s = A.str(s, 1, 'lower', arguments.length);
      return [ASCII.test(s) ? s.toLowerCase() : s.replace(/[A-Z]+/g, x => x.toLowerCase())];
    },
    upper(s) {
      s = A.str(s, 1, 'upper', arguments.length);
      return [ASCII.test(s) ? s.toUpperCase() : s.replace(/[a-z]+/g, x => x.toUpperCase())];
    },
    reverse(s) {
      s = A.str(s, 1, 'reverse', arguments.length);
      return [Buffer.from(s, 'latin1').reverse().toString('latin1')];
    },
    rep(s, n, sep) {
      s = A.str(s, 1, 'rep', arguments.length);
      n = A.int(n, 2, 'rep', arguments.length);
      sep = luau || (version < 5.2 && !jit) || sep === undefined ? '' : A.str(sep, 3, 'rep');
      if (n <= 0) return [''];
      if ((s.length + sep.length) * n > 2 ** 29) throw fail('resulting string too large');
      return [sep ? (s + sep).repeat(n - 1) + s : s.repeat(n)];
    },
    find(s, p, init, plain) {
      s = A.str(s, 1, 'find', arguments.length);
      p = A.str(p, 2, 'find', arguments.length);
      const from = startOf(s, init, 'find');
      if (from < 0) return NIL;
      if ((plain !== undefined && plain !== false) || !SPECIALS.test(p)) {
        const at = s.indexOf(p, from);
        return at < 0 ? NIL : [at + 1, at + p.length];
      }
      const m = run(p, s, from);
      return m === null ? NIL : [m.start + 1, m.end, ...m.caps];
    },
    match(s, p, init) {
      s = A.str(s, 1, 'match', arguments.length);
      p = A.str(p, 2, 'match', arguments.length);
      const from = startOf(s, init, 'match'), m = from < 0 ? null : run(p, s, from);
      return m === null ? NIL : m.caps.length ? m.caps : [s.slice(m.start, m.end)];
    },
    gmatch(s, p) {
      s = A.str(s, 1, 'gmatch', arguments.length);
      p = A.str(p, 2, 'gmatch', arguments.length);
      if (p[0] === '^') p = '%' + p; // no anchor here
      let at = 0, last = -1;
      return [() => {
        while (at <= s.length) {
          const m = run(p, s, at);
          if (m === null) { at = s.length + 1; break; }
          at = m.end === m.start ? m.end + 1 : m.end;
          if (lastMatchRule && m.end === last) { if (at <= m.end) at = m.end + 1; continue; }
          last = m.end;
          return m.caps.length ? m.caps : [s.slice(m.start, m.end)];
        }
        return NIL;
      }];
    },
    gsub(s, p, repl, max) {
      s = A.str(s, 1, 'gsub', arguments.length);
      p = A.str(p, 2, 'gsub', arguments.length);
      const kind = typeof repl;
      if (kind === 'number') repl = tostr(repl);
      else if (kind !== 'string' && kind !== 'function' && !(repl instanceof LuaTable)) {
        throw A.typeError(3, 'gsub', luau ? 'string/function/table' : 'string/function/table', repl, arguments.length);
      }
      max = max === undefined ? Infinity : A.int(max, 4, 'gsub');
      const literal = typeof repl === 'string' && !repl.includes('%');
      let out = '', n = 0, at = 0, last = -1; // at: end of what has been copied
      for (let from = 0; n < max && from <= s.length;) {
        const m = run(p, s, from);
        if (m === null) break;
        const { start, end, caps } = m;
        if (lastMatchRule && end === last && start === end) {
          from = end + 1;
          if (p[0] === '^') break;
          continue;
        }
        n++;
        last = end;
        const whole = s.slice(start, end);
        let v;
        if (literal) v = repl;
        else if (typeof repl === 'string') v = expand(repl, whole, caps);
        else {
          if (typeof repl === 'function') v = luaCall(repl, ...(caps.length ? caps : [whole]))[0];
          else v = index(repl, caps.length ? caps[0] : whole);
          if (v === undefined || v === false) v = whole;
          else if (typeof v !== 'string') {
            if (R.type(v) !== 'number') throw fail(`invalid replacement value (a ${R.type(v)})`);
            v = tostr(v);
          }
        }
        out += s.slice(at, start) + v;
        at = end;
        from = end === start ? end + 1 : end;
        if (p[0] === '^') break;
      }
      return [out + s.slice(at), n];
    },
    format(...args) { return [format(args, R, A)]; },
  };

  // %0 - %9 and %% in a replacement string
  function expand(repl, whole, caps) {
    return repl.replace(/%([^]?)/g, (_, d) => {
      if (d === '0') return whole;
      if (d >= '1' && d <= '9') {
        if (d === '1' && !caps.length) return whole;
        if (+d > caps.length) throw fail(`invalid capture index${luau || version >= 5.3 ? ` %${d} in replacement string` : ''}`);
        return tostr(caps[d - 1]);
      }
      if (d === '%' || (!luau && version < 5.2)) return d;
      throw fail("invalid use of '%' in replacement string");
    });
  }

  const helpers = name => ({
    luau,
    int: (v, arg) => (typeof v === 'bigint' ? v : A.int(v, arg + 1, name)),
    float: (v, arg) => A.num(v, arg + 1, name),
    str: (v, arg) => A.str(v, arg + 1, name),
    bad: (arg, msg) => `${luau ? 'invalid' : 'bad'} argument #${arg} to '${name}' (${msg})`,
    fromBig: v => (floats ? R.fromBig(v) : Number(v)),
    fromFloat: v => (floats ? R.toFloat(v) : v),
  });
  const located = work => { try { return work(); } catch (e) { throw e.value === undefined ? e : fail(e.value); } };
  const packing = {
    pack(fmt, ...args) { return [located(() => P.pack(A.str(fmt, 1, 'pack', arguments.length), args, helpers('pack')))]; },
    packsize(fmt) { return [located(() => P.packsize(A.str(fmt, 1, 'packsize', arguments.length), luau, helpers('packsize').bad))]; },
    unpack(fmt, s, pos) {
      fmt = A.str(fmt, 1, 'unpack', arguments.length);
      s = A.str(s, 2, 'unpack', arguments.length);
      let at = pos === undefined ? 1 : A.int(pos, 3, 'unpack');
      if (at < 0) at = Math.max(at + s.length + 1, 0);
      if (at < 1 || at > s.length + 1) throw A.argError(3, 'unpack', 'initial position out of string');
      return located(() => P.unpack(fmt, s, at - 1, helpers('unpack')));
    },
  };
  if (luau || version >= 5.3) Object.assign(lib, packing);
  if (luau) {
    lib.split = (s, sep) => {
      s = A.str(s, 1, 'split', 1);
      sep = A.optStr(sep, ',', 2, 'split');
      return [LuaTable.from(sep === '' ? [...s] : s.split(sep))];
    };
  } else lib.dump = () => { throw fail('unable to dump given function'); };
  if (version < 5.2 && !luau) lib.gfind = lib.gmatch;
  return lib;
};

// Not strict on purpose, see where.js.
// string.format
const { toFix, toExp, general, exponent, hexFloat, special } = require('./numfmt');
const { LuaFloat } = require('./value');

const SPEC = /%([-+ #0]*)(\d*)(\.\d*)?([a-zA-Z%*])?/y;
const plain = v => (v instanceof LuaFloat ? v.v : Number(v));

function pad(s, width, flags, zeros) {
  if (s.length >= width) return s;
  if (flags.includes('-')) return s.padEnd(width);
  if (!zeros || !flags.includes('0')) return s.padStart(width);
  const sign = /^[-+ ]?(0[xX])?/.exec(s)[0];
  return sign + s.slice(sign.length).padStart(width - sign.length, '0');
}

const signed = (s, flags) => (s[0] === '-' ? s : flags.includes('+') ? '+' + s : flags.includes(' ') ? ' ' + s : s);

function floatText(c, n, precision, flags) {
  if (!Number.isFinite(n)) return special(n);
  const p = precision === undefined ? 6 : precision;
  switch (c) {
    case 'f': case 'F': return toFix(n, p) + (flags.includes('#') && p === 0 ? '.' : '');
    case 'e': {
      const s = toExp(n, p), at = s.indexOf('e');
      return s.slice(0, at) + exponent(+s.slice(at + 1));
    }
    case 'g': return general(n, p, flags.includes('#'));
    default: return hexFloat(n, precision);
  }
}

// %q as each host writes it
function quoted(s, R) {
  const { luau, version } = R.style;
  if (typeof s !== 'string') {
    if (luau || version < 5.4) return null;
    if (typeof s === 'number' && Number.isInteger(s)) return s === -(2 ** 63) ? '0x8000000000000000' : String(s);
    if (typeof s === 'bigint') return String(s);
    if (typeof s === 'number' || s instanceof LuaFloat) {
      const n = plain(s);
      return n === Infinity ? '1e9999' : n === -Infinity ? '-1e9999' : n !== n ? '(0/0)' : hexFloat(n);
    }
    return s === undefined || typeof s === 'boolean' ? R.tostr(s) : null;
  }
  if (luau || version < 5.2) {
    return '"' + s.replace(/["\\\n\r\0]/g, c => ({ '"': '\\"', '\\': '\\\\', '\n': '\\\n', '\r': '\\r', '\0': '\\000' })[c]) + '"';
  }
  const control = (c, i) => { const code = String(c.charCodeAt(0)); return '\\' + (/[0-9]/.test(s[i + 1] || '') ? code.padStart(3, '0') : code); };
  // eslint-disable-next-line no-control-regex
  return '"' + s.replace(/["\\\n]|[\0-\x1f\x7f]/g, (c, i) => (c === '"' || c === '\\' || c === '\n' ? '\\' + c : control(c, i))) + '"';
}

// args[0] is the format; A: argument checks
function format(args, R, A) {
  const f = A.str(args[0], 1, 'format', args.length), { luau, version } = R.style;
  let out = '', n = 1, i = 0;
  for (;;) {
    const at = f.indexOf('%', i);
    if (at < 0) return out + f.slice(i);
    out += f.slice(i, at);
    SPEC.lastIndex = at;
    const m = SPEC.exec(f), [whole, flags, w, p, c] = m;
    i = at + whole.length;
    if (c === '%' && whole === '%%') { out += '%'; continue; }
    const invalid = () => R.fail(version >= 5.4 && !luau ? `invalid conversion '${whole}' to 'format'` : `invalid option '%${c || ''}' to 'format'`);
    if (c === undefined || c === '%' || (c === '*' && (!luau || whole !== '%*'))) throw invalid();
    if (w.length > 2 || (p && p.length > 3) || flags.length > 5) throw R.fail('invalid format (width or precision too long)');
    const k = ++n, v = args[k - 1], width = +w || 0, precision = p === undefined ? undefined : +p.slice(1);
    if (k > args.length) throw A.argError(k, 'format', luau ? 'missing value' : 'no value');
    switch (c) {
      case 'c': out += pad(String.fromCharCode(A.int(v, k, 'format') & 255), width, flags); break;
      case 'd': case 'i': {
        const x = typeof v === 'bigint' ? v : A.int(v, k, 'format');
        let s = String(typeof x === 'number' && Math.abs(x) >= 1e21 ? BigInt(x) : x);
        if (precision !== undefined) s = (s[0] === '-' ? '-' : '') + (precision === 0 && x === 0 ? '' : s.replace('-', '').padStart(precision, '0'));
        out += pad(signed(s, flags), width, flags, precision === undefined);
        break;
      }
      case 'u': case 'o': case 'x': case 'X': {
        const x = typeof v === 'bigint' ? v : BigInt(A.int(v, k, 'format'));
        let s = BigInt.asUintN(64, x).toString(c === 'u' ? 10 : c === 'o' ? 8 : 16);
        if (precision !== undefined) s = precision === 0 && x === 0n ? '' : s.padStart(precision, '0');
        if (flags.includes('#') && x !== 0n && c !== 'u') s = (c === 'o' ? '0' : '0x') + s;
        if (c === 'X') s = s.toUpperCase();
        out += pad(s, width, flags, precision === undefined);
        break;
      }
      case 'a': case 'A': case 'e': case 'E': case 'f': case 'F': case 'g': case 'G': {
        if ((c === 'a' || c === 'A') && (luau || version < 5.2)) throw invalid();
        const x = A.num(v, k, 'format');
        let s = signed(floatText(c.toLowerCase(), x, precision, flags), flags);
        if (c === 'E' || c === 'G' || c === 'A') s = s.toUpperCase();
        out += pad(s, width, flags, Number.isFinite(x));
        break;
      }
      case 's': {
        let s = luau || version < 5.2 ? A.str(v, k, 'format') : R.tostr(v);
        if (precision !== undefined) s = s.slice(0, precision);
        out += pad(s, width, flags);
        break;
      }
      case 'q': {
        const s = quoted(v, R);
        out += s === null ? quoted(A.str(v, k, 'format'), R) : s;
        break;
      }
      case '*': out += R.tostr(v); break;
      case 'p':
        if (luau || version < 5.4) throw invalid();
        out += pad(v === undefined || typeof v === 'boolean' || typeof v === 'number' ? '(null)' : R.tostr(v).replace(/^.*: /, ''), width, flags);
        break;
      default: throw invalid();
    }
  }
}

module.exports = { format };

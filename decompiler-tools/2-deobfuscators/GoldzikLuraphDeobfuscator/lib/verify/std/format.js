'use strict';
// string.format, string.pack and friends.
const { libError, integerValue } = require('../exec');
const A = require('./args');
const F = require('../../rt/numfmt');

const pad = (s, width, left, zero) => {
  if (s.length >= width) return s;
  if (left) return s.padEnd(width);
  if (!zero) return s.padStart(width);
  const sign = /^[+\- ]?(?:0[xX])?/.exec(s)[0];
  return sign + s.slice(sign.length).padStart(width - sign.length, '0');
};

function quoted(s) {
  let r = '"';
  for (const c of s) {
    if (c === '"' || c === '\\' || c === '\n') r += '\\' + c;
    else if (c === '\r') r += '\\r';
    else if (c === '\0') r += '\\000';
    else r += c;
  }
  return r + '"';
}

/** 64 bit integer a number is converted to: C's (long long)v. */
const toBig = v => (typeof v === 'bigint' ? v : Number.isFinite(v) ? BigInt.asIntN(64, BigInt(Math.trunc(v))) : -(1n << 63n));

/** printf conversion of an integer. */
function integerText(v, conv, precision, flags) {
  const n = toBig(v);
  let digits;
  let sign = '';
  if (conv === 'd' || conv === 'i') {
    digits = (n < 0n ? -n : n).toString();
    if (n < 0n) sign = '-';
    else if (flags.includes('+')) sign = '+';
    else if (flags.includes(' ')) sign = ' ';
  } else {
    const u = BigInt.asUintN(64, n);
    digits = u.toString(conv === 'o' ? 8 : conv === 'u' ? 10 : 16);
    if (conv === 'X') digits = digits.toUpperCase();
    if (flags.includes('#') && u !== 0n) sign = conv === 'o' ? '0' : conv === 'u' ? '' : '0' + conv;
  }
  if (precision !== undefined) digits = digits.padStart(precision, '0');
  return sign + digits;
}

function floatText(v, conv, precision, flags) {
  const lower = conv.toLowerCase();
  let s;
  if (!Number.isFinite(v)) {
    s = F.special(v);
  } else if (lower === 'f') {
    s = F.toFix(v, precision === undefined ? 6 : precision);
  } else if (lower === 'e') {
    const [m, e] = F.toExp(v, precision === undefined ? 6 : precision).split('e');
    s = m + F.exponent(Number(e));
  } else if (lower === 'g') {
    s = F.general(v, precision === undefined ? 6 : precision, flags.includes('#'));
  } else {
    s = F.hexFloat(v, precision);
  }
  if (Object.is(v, -0) && s[0] !== '-') s = '-' + s;
  if (s[0] !== '-') s = (flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '') + s;
  return conv === lower ? s : s.toUpperCase();
}

const SPEC = /^([-+ #0]*)(\d*)(?:\.(\d*))?([\s\S])?/;

function format(tostring) {
  return (...a) => {
    const fmt = A.string(a, 1);
    let arg = 1;
    let out = '';
    for (let i = 0; i < fmt.length;) {
      const at = fmt.indexOf('%', i);
      if (at < 0) {
        out += fmt.slice(i);
        break;
      }
      out += fmt.slice(i, at);
      if (fmt[at + 1] === '%') {
        out += '%';
        i = at + 2;
        continue;
      }
      if (fmt[at + 1] === '*') {
        if (++arg > a.length) throw libError(`missing argument #${arg}`);
        out += tostring(a[arg - 1]);
        i = at + 2;
        continue;
      }
      const [spec, flags, width, precision, conv] = SPEC.exec(fmt.slice(at + 1, at + 40));
      if (flags.length > 5) throw libError('invalid format (repeated flags)');
      if (width.length > 2 || (precision || '').length > 2) throw libError('invalid format (width or precision too long)');
      if (++arg > a.length) throw libError(`missing argument #${arg}`);
      const prec = precision === undefined ? undefined : Number(precision);
      let s;
      switch (conv) {
        case 'c': s = String.fromCharCode(A.integer(a, arg) & 255); break;
        case 'd': case 'i': case 'o': case 'u': case 'x': case 'X': s = integerText(A.wide(a, arg), conv, prec, flags); break;
        case 'e': case 'E': case 'f': case 'F': case 'g': case 'G': case 'a': case 'A': s = floatText(A.number(a, arg), conv, prec, flags); break;
        case 'q': s = quoted(A.string(a, arg)); break;
        case 's': {
          s = A.string(a, arg);
          if (prec !== undefined) s = s.slice(0, prec);
          break;
        }
        default: throw libError(conv === undefined ? "invalid option '%" : `invalid option '%${conv}' to 'format'`);
      }
      const zero = flags.includes('0') && !(prec !== undefined && 'diouxX'.includes(conv));
      out += width ? pad(s, Number(width), flags.includes('-'), zero && conv !== 's') : s;
      i = at + 1 + spec.length;
    }
    return [out];
  };
}

// ---- pack / unpack ----

const NATIVE_ALIGN = 8;
const SIZE_T = 4; // Luau packs lengths with 32 bits

/** Reads the options of a pack format one by one. */
class PackFormat {
  constructor(fmt) {
    this.fmt = fmt;
    this.i = 0;
    this.little = true;
    this.maxAlign = 1;
  }

  digits(otherwise) {
    const m = /^\d+/.exec(this.fmt.slice(this.i, this.i + 12));
    if (!m) return otherwise;
    this.i += m[0].length;
    return Number(m[0]);
  }

  limit(otherwise) {
    const n = this.digits(otherwise);
    if (n > 16 || n <= 0) throw libError(`integral size (${n}) out of limits [1,16]`);
    return n;
  }

  /** Option at the position: { kind, size }. */
  option() {
    const c = this.fmt[this.i++];
    switch (c) {
      case 'b': return { kind: 'int', size: 1 };
      case 'B': return { kind: 'uint', size: 1 };
      case 'h': return { kind: 'int', size: 2 };
      case 'H': return { kind: 'uint', size: 2 };
      case 'l': return { kind: 'int', size: 8 };
      case 'L': return { kind: 'uint', size: 8 };
      case 'j': return { kind: 'int', size: 4 };
      case 'J': return { kind: 'uint', size: 4 };
      case 'T': return { kind: 'uint', size: SIZE_T };
      case 'f': return { kind: 'float', size: 4 };
      case 'd': case 'n': return { kind: 'float', size: 8 };
      case 'i': return { kind: 'int', size: this.limit(4) };
      case 'I': return { kind: 'uint', size: this.limit(4) };
      case 's': return { kind: 'string', size: this.limit(SIZE_T) };
      case 'c': {
        const size = this.digits(-1);
        if (size === -1) throw libError("missing size for format option 'c'");
        return { kind: 'char', size };
      }
      case 'z': return { kind: 'zstr', size: 0 };
      case 'x': return { kind: 'padding', size: 1 };
      case 'X': return { kind: 'align', size: 0 };
      case ' ': break;
      case '<': case '=': this.little = true; break;
      case '>': this.little = false; break;
      case '!': this.maxAlign = this.limit(NATIVE_ALIGN); break;
      default: throw libError(`invalid format option '${c}'`);
    }
    return { kind: 'none', size: 0 };
  }

  /** Next option with the padding its alignment needs at offset `total`. */
  next(total) {
    const o = this.option();
    let align = o.size;
    if (o.kind === 'align') {
      if (this.i >= this.fmt.length) throw libError("invalid next option for option 'X'");
      const n = this.option();
      align = n.size;
      if (n.kind === 'char' || align === 0) throw libError("invalid next option for option 'X'");
    }
    o.pad = 0;
    if (align > 1 && o.kind !== 'char') {
      if (align > this.maxAlign) align = this.maxAlign;
      if (align & (align - 1)) throw libError('format asks for alignment not power of 2');
      o.pad = (align - (total & (align - 1))) & (align - 1);
    }
    return o;
  }

  get done() { return this.i >= this.fmt.length; }
}

const bytesOf = (big, size, little) => {
  let s = '';
  for (let i = 0; i < size; i++) {
    const b = String.fromCharCode(Number(BigInt.asUintN(8, big >> BigInt(8 * i))));
    s = little ? s + b : b + s;
  }
  return s;
};

function floatBytes(v, size, little) {
  const dv = new DataView(new ArrayBuffer(8));
  if (size === 4) dv.setFloat32(0, v, little);
  else dv.setFloat64(0, v, little);
  let s = '';
  for (let i = 0; i < size; i++) s += String.fromCharCode(dv.getUint8(i));
  return s;
}

function pack(...a) {
  const f = new PackFormat(A.string(a, 1));
  let out = '';
  let arg = 1;
  while (!f.done) {
    const o = f.next(out.length);
    out += '\0'.repeat(o.pad);
    switch (o.kind) {
      case 'int': case 'uint': {
        const n = A.wide(a, ++arg);
        const big = n === Infinity || n === -Infinity || n !== n ? 0n : toBig(n);
        if (o.size < 8) {
          const lim = 1n << BigInt(8 * o.size - (o.kind === 'int' ? 1 : 0));
          const fits = o.kind === 'int' ? -lim <= big && big < lim : BigInt.asUintN(64, big) < lim;
          if (!fits) throw A.argValueError(arg, o.kind === 'int' ? 'integer overflow' : 'unsigned overflow');
        }
        out += bytesOf(big, o.size, f.little);
        break;
      }
      case 'float': out += floatBytes(A.number(a, ++arg), o.size, f.little); break;
      case 'char': {
        const s = A.string(a, ++arg);
        if (s.length > o.size) throw A.argValueError(arg, 'string longer than given size');
        out += s.padEnd(o.size, '\0');
        break;
      }
      case 'string': {
        const s = A.string(a, ++arg);
        if (o.size < 4 && s.length >= 2 ** (8 * o.size)) throw A.argValueError(arg, 'string length does not fit in given size');
        out += bytesOf(BigInt(s.length), o.size, f.little) + s;
        break;
      }
      case 'zstr': {
        const s = A.string(a, ++arg);
        if (s.includes('\0')) throw A.argValueError(arg, 'string contains zeros');
        out += s + '\0';
        break;
      }
      case 'padding': out += '\0'; break;
    }
  }
  return [out];
}

function packsize(...a) {
  const f = new PackFormat(A.string(a, 1));
  let total = 0;
  while (!f.done) {
    const o = f.next(total);
    if (o.kind === 'string' || o.kind === 'zstr') throw A.argValueError(1, 'variable-length format');
    total += o.pad + o.size;
    if (total > 0x7fffffff) throw A.argValueError(1, 'format result too large');
  }
  return [total];
}

function integerFrom(s, at, size, little, signed) {
  let big = 0n;
  for (let i = 0; i < size; i++) big = (big << 8n) | BigInt(s.charCodeAt(little ? at + size - 1 - i : at + i));
  if (signed) big = BigInt.asIntN(8 * size, big);
  if (size > 8 && BigInt.asIntN(64, big) !== big && BigInt.asUintN(64, big) !== big) {
    throw libError(`${size}-byte integer does not fit into Lua Integer`);
  }
  return big;
}

function unpack(...a) {
  const f = new PackFormat(A.string(a, 1));
  const s = A.string(a, 2);
  let pos = A.optInteger(a, 3, 1);
  pos = (pos > 0 ? pos : pos === 0 ? 1 : pos < -s.length ? 1 : s.length + pos + 1) - 1;
  if (pos > s.length) throw A.argValueError(3, 'initial position out of string');
  const out = [];
  while (!f.done) {
    const o = f.next(pos);
    if (o.pad + o.size > s.length - pos) throw A.argValueError(2, 'data string too short');
    pos += o.pad;
    switch (o.kind) {
      case 'int': case 'uint': out.push(integerValue(integerFrom(s, pos, o.size, f.little, o.kind === 'int'))); break;
      case 'float': {
        const dv = new DataView(new ArrayBuffer(8));
        for (let i = 0; i < o.size; i++) dv.setUint8(i, s.charCodeAt(pos + i));
        out.push(o.size === 4 ? dv.getFloat32(0, f.little) : dv.getFloat64(0, f.little));
        break;
      }
      case 'char': out.push(s.substr(pos, o.size)); break;
      case 'string': {
        const n = Number(integerFrom(s, pos, o.size, f.little, false));
        if (n > s.length - pos - o.size) throw A.argValueError(2, 'data string too short');
        out.push(s.substr(pos + o.size, n));
        pos += n;
        break;
      }
      case 'zstr': {
        const e = s.indexOf('\0', pos);
        if (e < 0) throw A.argValueError(2, 'unfinished string for format \'z\'');
        out.push(s.slice(pos, e));
        pos = e + 1;
        break;
      }
    }
    pos += o.size;
  }
  out.push(pos + 1);
  return out;
}

module.exports = { format, pack, packsize, unpack };

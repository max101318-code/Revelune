// Not strict on purpose, see where.js.
// string.pack / string.unpack / string.packsize
const { LuaError } = require('./value');

const NATIVE_ALIGN = 8;
const SIZES = { b: 1, B: 1, h: 2, H: 2, l: 8, L: 8, j: 8, J: 8, T: 8 };
const LUAU_SIZES = { ...SIZES, j: 4, J: 4, T: 4 };

function parse(fmt, luau, bad) {
  const items = [];
  const argError = msg => new LuaError(bad(1, msg));
  let i = 0, little = true, maxAlign = 1;
  const number = def => {
    let n = '';
    while (fmt.charCodeAt(i) >= 48 && fmt.charCodeAt(i) <= 57) n += fmt[i++];
    return n === '' ? def : +n;
  };
  const limited = def => {
    const n = number(def);
    if (n > 16 || n <= 0) throw new LuaError(`integral size (${n}) out of limits [1,16]`);
    return n;
  };
  const next = () => {
    const c = fmt[i++];
    switch (c) {
      case 'b': case 'B': case 'h': case 'H': case 'l': case 'L': case 'j': case 'J':
      case 'T':
        return { k: c >= 'a' ? 'int' : 'uint', size: (luau ? LUAU_SIZES : SIZES)[c] };
      case 'i': return { k: 'int', size: limited(4) };
      case 'I': return { k: 'uint', size: limited(4) };
      case 'f': return { k: 'float', size: 4 };
      case 'd': case 'n': return { k: 'double', size: 8 };
      case 's': return { k: 'str', size: limited(luau ? 4 : 8) };
      case 'c': {
        const n = number(-1);
        if (n < 0) throw new LuaError("missing size for format option 'c'");
        return { k: 'chars', size: n };
      }
      case 'z': return { k: 'zstr', size: 0 };
      case 'x': return { k: 'pad', size: 1 };
      case 'X': return { k: 'align', size: 0 };
      case ' ': return null;
      case '<': case '=': little = true; return null;
      case '>': little = false; return null;
      case '!': maxAlign = limited(NATIVE_ALIGN); return null;
      default: throw new LuaError(`invalid format option '${c}'`);
    }
  };
  while (i < fmt.length) {
    const it = next();
    if (it === null) continue;
    let align = it.size;
    if (it.k === 'align') {
      const of = i < fmt.length ? next() : null;
      if (of === null || of.k === 'chars' || of.size === 0) throw argError("invalid next option for option 'X'");
      align = of.size;
    }
    it.little = little;
    it.align = 1;
    if (align > 1 && ['int', 'uint', 'float', 'double', 'str', 'align'].includes(it.k)) {
      align = Math.min(align, maxAlign);
      if (align & (align - 1)) throw argError('format asks for alignment not power of 2');
      it.align = align;
    }
    items.push(it);
  }
  return items;
}

let cache = new Map();
function items(fmt, luau, bad) {
  const key = luau ? fmt : '\0' + fmt;
  let r = cache.get(key);
  if (r === undefined) {
    if (cache.size > 500) cache = new Map();
    cache.set(key, r = parse(fmt, luau, bad));
  }
  return r;
}

const padding = (pos, align) => (align <= 1 ? 0 : (align - (pos & (align - 1))) & (align - 1));
const scratch = new DataView(new ArrayBuffer(8));
const chars = String.fromCharCode;

function intBytes(v, size, little) {
  // v: JS number (integral) or bigint
  if (size <= 4 && typeof v === 'number') {
    const u = v >>> 0;
    if (size === 4) return little ? chars(u & 255, (u >>> 8) & 255, (u >>> 16) & 255, u >>> 24) : chars(u >>> 24, (u >>> 16) & 255, (u >>> 8) & 255, u & 255);
    if (size === 1) return chars(u & 255);
    if (size === 2) return little ? chars(u & 255, (u >>> 8) & 255) : chars((u >>> 8) & 255, u & 255);
  }
  let b = BigInt.asUintN(size * 8, BigInt(v)), s = '';
  for (let i = 0; i < size; i++) { const c = chars(Number(b & 255n)); s = little ? s + c : c + s; b >>= 8n; }
  return s;
}

// h: { luau, int(value, arg) -> number|bigint, float(value, arg) -> number, str(value, arg) -> string, bad(arg, msg) -> message }
function pack(fmt, args, h) {
  let out = '', a = 0;
  for (const it of items(fmt, h.luau, h.bad)) {
    if (it.align > 1) out += '\0'.repeat(padding(out.length, it.align));
    switch (it.k) {
      case 'int': case 'uint': {
        const v = h.int(args[a], ++a);
        if (it.size < 8) {
          const top = 2 ** (it.size * 8);
          if (it.k === 'int' ? v < -top / 2 || v >= top / 2 : v < 0 || v >= top) {
            throw new LuaError(h.bad(a, it.k === 'int' ? 'integer overflow' : 'unsigned overflow'));
          }
        }
        out += intBytes(v, it.size, it.little);
        break;
      }
      case 'float': case 'double': {
        const v = h.float(args[a], ++a);
        if (it.k === 'float') scratch.setFloat32(0, v, it.little); else scratch.setFloat64(0, v, it.little);
        for (let i = 0; i < it.size; i++) out += chars(scratch.getUint8(i));
        break;
      }
      case 'chars': {
        const s = h.str(args[a], ++a);
        if (s.length > it.size) throw new LuaError(h.bad(a, 'string longer than given size'));
        out += s + '\0'.repeat(it.size - s.length);
        break;
      }
      case 'str': {
        const s = h.str(args[a], ++a);
        if (it.size < 6 && s.length >= 2 ** (it.size * 8)) throw new LuaError(h.bad(a, 'string length does not fit in given size'));
        out += intBytes(s.length, it.size, it.little) + s;
        break;
      }
      case 'zstr': {
        const s = h.str(args[a], ++a);
        if (s.includes('\0')) throw new LuaError(h.bad(a, 'string contains zeros'));
        out += s + '\0';
        break;
      }
      case 'pad': out += '\0'; break;
    }
  }
  return out;
}

function readInt(s, p, size, little, signed) {
  if (size <= 4) {
    let v = 0;
    if (little) for (let i = size - 1; i >= 0; i--) v = v * 256 + s.charCodeAt(p + i);
    else for (let i = 0; i < size; i++) v = v * 256 + s.charCodeAt(p + i);
    return signed && v >= 2 ** (size * 8 - 1) ? v - 2 ** (size * 8) : v;
  }
  let b = 0n;
  for (let i = 0; i < size; i++) b = (b << 8n) | BigInt(s.charCodeAt(little ? p + size - 1 - i : p + i));
  if (size > 8) {
    const low = BigInt.asIntN(64, b), rest = b >> 64n;
    if (rest !== 0n && !(signed && low < 0n && rest === (1n << BigInt(size * 8 - 64)) - 1n)) throw new LuaError(`${size}-byte integer does not fit into Lua Integer`);
    b = BigInt.asUintN(64, b);
  }
  return signed ? BigInt.asIntN(Math.min(64, size * 8), b) : b;
}

// h.fromBig(bigint) -> Lua value, h.fromFloat(number) -> Lua value; pos is 0-based
function unpack(fmt, s, pos, h) {
  const out = [];
  const need = n => { if (n > s.length - pos) throw new LuaError(h.bad(2, 'data string too short')); };
  for (const it of items(fmt, h.luau, h.bad)) {
    const pad = padding(pos, it.align);
    if (pad + it.size > s.length - pos) throw new LuaError(h.bad(2, 'data string too short'));
    pos += pad;
    switch (it.k) {
      case 'int': case 'uint': {
        const v = readInt(s, pos, it.size, it.little, it.k === 'int');
        out.push(typeof v === 'bigint' ? h.fromBig(v) : v);
        break;
      }
      case 'float': case 'double':
        for (let i = 0; i < it.size; i++) scratch.setUint8(i, s.charCodeAt(pos + i));
        out.push(h.fromFloat(it.k === 'float' ? scratch.getFloat32(0, it.little) : scratch.getFloat64(0, it.little)));
        break;
      case 'chars': out.push(s.substr(pos, it.size)); break;
      case 'str': {
        const n = Number(readInt(s, pos, it.size, it.little, false));
        need(it.size + n);
        out.push(s.substr(pos + it.size, n));
        pos += n;
        break;
      }
      case 'zstr': {
        const e = s.indexOf('\0', pos);
        if (e < 0) throw new LuaError(h.bad(2, 'unfinished string for format \'z\''));
        out.push(s.slice(pos, e));
        pos = e + 1;
        break;
      }
    }
    pos += it.size;
  }
  out.push(pos + 1);
  return out;
}

function packsize(fmt, luau, bad) {
  let n = 0;
  for (const it of items(fmt, luau, bad)) {
    if (it.k === 'str' || it.k === 'zstr') throw new LuaError(bad(1, luau ? 'variable-length format' : 'variable-size format in packsize'));
    n += padding(n, it.align) + it.size;
  }
  return n;
}

module.exports = { pack, unpack, packsize };

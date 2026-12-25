'use strict';

// Support for "loadstring logger" dumps (.txt / .lua).
//
// A logger run records every string passed to loadstring() and writes it back
// out as a tiny wrapper script, e.g.
//
//   --[[ some-logger 3000 ... ]]
//   local ok_1, err_2 = pcall(function()
//       local load_1 = loadstring("return setmetatable({c=function(p,G,...)...")()
//   end)
//
// The payload is the VM chunk Luraph hands to loadstring, stored as an escaped
// Lua string literal. The pipeline wants that chunk as plain source, so this
// module finds the loadstring("...") / loadstring([==[...]==]) literals,
// decodes them exactly as the Lua lexer would, and returns the decoded chunks.
// Nothing here executes any code.

const LOADSTRING_CALL = /\bloadstring\s*\(\s*/g;

// Decode a quoted Lua string literal body (without the surrounding quotes).
// Works on 'latin1' text: one JS char == one byte, as the rest of the tool does.
function decodeQuoted(body) {
  const out = [];
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '\\') { out.push(c); continue; }
    const n = body[++i];
    switch (n) {
      case 'n': out.push('\n'); break;
      case 't': out.push('\t'); break;
      case 'r': out.push('\r'); break;
      case 'a': out.push('\x07'); break;
      case 'b': out.push('\b'); break;
      case 'f': out.push('\f'); break;
      case 'v': out.push('\v'); break;
      case '\\': out.push('\\'); break;
      case '"': out.push('"'); break;
      case "'": out.push("'"); break;
      case '\n': out.push('\n'); break;
      case '\r':
        out.push('\n');
        if (body[i + 1] === '\n') i++;
        break;
      case 'x': {
        const h = body.substr(i + 1, 2);
        if (!/^[0-9a-fA-F]{2}$/.test(h)) throw new Error('bad \\x escape');
        out.push(String.fromCharCode(parseInt(h, 16)));
        i += 2;
        break;
      }
      case 'z':
        while (i + 1 < body.length && /\s/.test(body[i + 1])) i++;
        break;
      case 'u': {
        const m = /^\{([0-9a-fA-F]+)\}/.exec(body.slice(i + 1));
        if (!m) throw new Error('bad \\u escape');
        out.push(Buffer.from(String.fromCodePoint(parseInt(m[1], 16)), 'utf8').toString('latin1'));
        i += m[0].length;
        break;
      }
      default:
        if (n >= '0' && n <= '9') {
          let digits = n;
          while (digits.length < 3 && /[0-9]/.test(body[i + 1] || '')) digits += body[++i];
          const v = parseInt(digits, 10);
          if (v > 255) throw new Error('decimal escape too large');
          out.push(String.fromCharCode(v));
        } else {
          throw new Error('invalid escape \\' + n);
        }
    }
  }
  return out.join('');
}

// Read one string literal starting at `pos`. Returns { value, end } or null.
function readLiteral(src, pos) {
  const q = src[pos];
  if (q === '"' || q === "'") {
    let i = pos + 1;
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') { i += 2; continue; }
      if (c === q) return { value: decodeQuoted(src.slice(pos + 1, i)), end: i + 1 };
      if (c === '\n') return null; // unescaped newline: not a valid literal
      i++;
    }
    return null;
  }
  if (q === '[') {
    const m = /^\[(=*)\[/.exec(src.slice(pos, pos + 64));
    if (!m) return null;
    const close = ']' + m[1] + ']';
    const start = pos + m[0].length;
    const end = src.indexOf(close, start);
    if (end < 0) return null;
    let value = src.slice(start, end);
    if (value[0] === '\r') value = value.slice(value[1] === '\n' ? 2 : 1);
    else if (value[0] === '\n') value = value.slice(1);
    return { value, end: end + close.length };
  }
  return null;
}

// Every loadstring(<literal>) payload in `source`, in order of appearance.
function extractLoadstringPayloads(source) {
  const found = [];
  LOADSTRING_CALL.lastIndex = 0;
  let m;
  while ((m = LOADSTRING_CALL.exec(source)) !== null) {
    const at = m.index + m[0].length;
    let lit = null;
    try { lit = readLiteral(source, at); } catch (e) { lit = null; }
    if (lit && lit.value.length > 0) {
      found.push(lit.value);
      LOADSTRING_CALL.lastIndex = lit.end;
    }
  }
  return found;
}

const VM_START = /return\s+setmetatable\s*\(\s*\{/;

// A dump is "wrapper-only" when the script is little more than the logger
// header plus loadstring(<literal>) calls (its payload dwarfs the rest).
// Returns { source, note } with the decoded VM chunk, or null if `source` is
// not a logger dump (the caller then keeps the file as it is).
function unwrapLoadstringDump(source) {
  if (!/\bloadstring\s*\(\s*(["'\[])/.test(source.slice(0, 65536))) return null;
  const payloads = extractLoadstringPayloads(source);
  if (payloads.length === 0) return null;

  const vmChunks = payloads.filter(p => VM_START.test(p.slice(0, 4096)));
  if (vmChunks.length === 0) return null;

  const total = vmChunks.reduce((n, p) => n + p.length, 0);
  // Real scripts that merely call loadstring("...") on a small string must not be
  // replaced by it: require the payload to be the bulk of the file.
  if (total < source.length * 0.5) return null;

  vmChunks.sort((a, b) => b.length - a.length);
  const best = vmChunks[0];
  const note = `loadstring dump: ${payloads.length} payload(s), ${vmChunks.length} VM chunk(s); ` +
    `using the largest (${best.length} bytes)` +
    (vmChunks.length > 1 ? `; ${vmChunks.length - 1} other chunk(s) ignored` : '');
  return { source: best, note };
}

module.exports = { unwrapLoadstringDump, extractLoadstringPayloads, decodeQuoted };

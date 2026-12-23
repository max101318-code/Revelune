'use strict';
// Numbers <-> text with C semantics (printf rounds exact ties to even, JS rounds them up).

// true if the decimal expansion of |n| ends exactly with a 5 behind `digits` significant digits (digits >= 1)
function isTie(n, digits) {
  const s = Math.abs(n).toExponential(100).replace('.', '');
  return s[digits] === '5' && /^0*e/.test(s.slice(digits + 1));
}

// %.<p>e without padding of the exponent: like Number.toExponential
function toExp(n, p) {
  if (p > 100) { const s = n.toExponential(100), e = s.indexOf('e'); return s.slice(0, e) + '0'.repeat(p - 100) + s.slice(e); }
  let s = n.toExponential(p);
  if (p < 100 && isTie(n, p + 1)) {
    const e = s.indexOf('e');
    if ((s.charCodeAt(e - 1) - 48) % 2 === 1) { // rounded up to an odd digit: the even neighbour is one below
      const m = BigInt(s.slice(0, e).replace(/[.-]/g, '')) - 1n;
      let d = String(m).padStart(p + 1, '0');
      if (p) d = d[0] + '.' + d.slice(1);
      s = (n < 0 ? '-' : '') + d + s.slice(e);
    }
  }
  return s;
}

// %.<p>f
function toFix(n, p) {
  if (Math.abs(n) >= 1e21) return BigInt(n) + (p ? '.' + '0'.repeat(p) : '');
  if (p > 100) return n.toFixed(100) + '0'.repeat(p - 100);
  let s = n.toFixed(p);
  if (n < 0 && s[0] !== '-') s = '-' + s; // -0.0001 with %.2f prints -0.00
  const x = Math.abs(n) * 2 ** 40;
  if (n !== 0 && Number.isInteger(x) && p <= 40) { // only such numbers can be exact ties here
    const exp = Math.floor(Math.log10(Math.abs(n)));
    let digits = exp + 1 + p; // significant digits that are kept
    if (Math.abs(n) >= 10 ** (exp + 1)) digits++;
    if (digits >= 0 && (digits === 0 ? Math.abs(n) * 10 ** p === 0.5 : isTie(n, digits))) {
      const last = s.charCodeAt(s.length - 1) - 48;
      if (last % 2 === 1) {
        const m = BigInt(s.replace(/[.-]/g, '')) - 1n;
        let d = String(m).padStart(p + 1, '0');
        if (p) d = d.slice(0, -p) + '.' + d.slice(-p);
        s = (n < 0 ? '-' : '') + d;
      }
    }
  }
  return s;
}

const exponent = e => `e${e < 0 ? '-' : '+'}${String(Math.abs(e)).padStart(2, '0')}`;

// %.<p>g; keepZeros is the '#' flag
function general(n, p, keepZeros) {
  if (p === 0) p = 1;
  if (n === 0) {
    const z = keepZeros && p > 1 ? '0.' + '0'.repeat(p - 1) : '0';
    return Object.is(n, -0) ? '-' + z : z;
  }
  let s = toExp(n, p - 1);
  const at = s.indexOf('e'), e = +s.slice(at + 1);
  const trim = x => (keepZeros || !x.includes('.') ? x : x.replace(/\.?0+$/, ''));
  if (e < -4 || e >= p) return trim(s.slice(0, at)) + exponent(e);
  // same digits, written without exponent
  const neg = s[0] === '-', d = s.slice(neg ? 1 : 0, at).replace('.', '');
  s = e < 0 ? '0.' + '0'.repeat(-e - 1) + d : d.length > e + 1 ? d.slice(0, e + 1) + '.' + d.slice(e + 1) : d;
  return (neg ? '-' : '') + trim(s);
}

// %a as glibc prints it
function hexFloat(n, p) {
  const sign = n < 0 || Object.is(n, -0) ? '-' : '';
  n = Math.abs(n);
  if (n === 0) return `${sign}0x0${p ? '.' + '0'.repeat(p) : ''}p+0`;
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, n);
  const bits = dv.getBigUint64(0);
  let e = Number(bits >> 52n), m = bits & 0xfffffffffffffn;
  let lead = 1n;
  if (e === 0) { lead = 0n; e = 1; }
  m |= lead << 52n;
  if (p !== undefined && p < 13) {
    const drop = BigInt(4 * (13 - p)), half = 1n << (drop - 1n), rest = m & ((1n << drop) - 1n);
    m >>= drop;
    if (rest > half || (rest === half && (m & 1n))) m += 1n;
    m <<= drop;
  }
  let frac = (m & 0xfffffffffffffn).toString(16).padStart(13, '0');
  frac = p === undefined ? frac.replace(/0+$/, '') : frac.slice(0, p).padEnd(p, '0');
  const x = e - 1023;
  return `${sign}0x${m >> 52n}${frac ? '.' + frac : ''}p${x < 0 ? '-' : '+'}${Math.abs(x)}`;
}

function special(n) { return n !== n ? 'nan' : n > 0 ? 'inf' : '-inf'; }

// Luau's tostring: the shortest text that reads back as the same number
function numstr(n) {
  if (Number.isInteger(n)) {
    if (n === 0) return Object.is(n, -0) ? '-0' : '0';
    if (n < 1e21 && n > -1e21) return String(n);
  } else if (!Number.isFinite(n)) return special(n);
  return String(n).replace(/e([+-])(\d)$/, 'e$10$2');
}

// tostring of Lua 5.x and LuaJIT: %.14g
function numstr14(n) {
  if (Number.isInteger(n) && n < 1e14 && n > -1e14) return n === 0 && Object.is(n, -0) ? '-0' : String(n);
  return Number.isFinite(n) ? general(n, 14) : special(n);
}

// text -> number as tonumber() and string arithmetic read it; undefined if it is not a numeral. Only LuaJIT knows 0b101 here.
function parseNumber(s, binary = false) {
  s = s.replace(/^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g, '');
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return Number(s);
  const m = /^([+-]?)0([xXbB])([0-9a-fA-F]*)(?:\.([0-9a-fA-F]*))?(?:[pP]([+-]?\d+))?$/.exec(s);
  if (!m) {
    if (!/^[+-]?(inf|infinity|nan)$/i.test(s)) return undefined;
    return /nan/i.test(s) ? NaN : s[0] === '-' ? -Infinity : Infinity;
  }
  const digits = m[3] + (m[4] || '');
  if (!digits) return undefined;
  let v;
  if (m[2] === 'b' || m[2] === 'B') {
    if (!binary || !/^[01]+$/.test(digits) || m[4] !== undefined || m[5]) return undefined;
    v = Number(BigInt('0b' + digits));
  } else v = Number(BigInt('0x' + digits)) * 2 ** (Number(m[5] || 0) - 4 * (m[4] || '').length);
  return m[1] === '-' ? -v : v;
}

module.exports = { toExp, toFix, general, exponent, hexFloat, special, numstr, numstr14, parseNumber };

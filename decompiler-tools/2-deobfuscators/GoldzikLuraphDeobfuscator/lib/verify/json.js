'use strict';
// JSON for HttpService and FiveM's json library. Texts are byte strings.
const { LuaTable, numstr } = require('./exec');

const quote = s => `"${s.replace(/["\\\x00-\x1f]/g, c => {
  const short = { '"': '\\"', '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' }[c];
  return short || `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
})}"`;

/** `other(v)` gives the text for values JSON does not know, or throws. */
function encode(v, other, depth = 0) {
  if (v === undefined) return 'null';
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'number') return Number.isFinite(v) ? numstr(v) : v !== v ? 'NaN' : v > 0 ? 'Infinity' : '-Infinity';
  if (typeof v === 'string') return quote(v);
  if (!(v instanceof LuaTable) || depth > 60) return other(v);
  const n = v.len();
  const keys = v.keys();
  if (keys.length === 0) return '[]';
  if (n > 0) return `[${Array.from({ length: n }, (_, i) => encode(v.get(i + 1), other, depth + 1)).join(',')}]`;
  return `{${keys.map(k => `${quote(typeof k === 'string' ? k : numstr(k))}:${encode(v.get(k), other, depth + 1)}`).join(',')}}`;
}

function fromJs(v) {
  if (v === null) return undefined;
  if (typeof v === 'string') return Buffer.from(v, 'utf8').toString('latin1');
  if (typeof v !== 'object') return v;
  const t = new LuaTable();
  if (Array.isArray(v)) v.forEach((x, i) => t.set(i + 1, fromJs(x)));
  else for (const k of Object.keys(v)) t.set(Buffer.from(k, 'utf8').toString('latin1'), fromJs(v[k]));
  return t;
}

/** Throws a SyntaxError for malformed text. */
const decode = s => fromJs(JSON.parse(Buffer.from(s, 'latin1').toString('utf8')));

module.exports = { encode, decode };

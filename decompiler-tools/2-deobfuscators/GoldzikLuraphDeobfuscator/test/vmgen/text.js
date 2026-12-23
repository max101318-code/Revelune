'use strict';
/*
 * Text of the generated scripts. The interpreters are written as Lua templates in which `$name` stands for an identifier (or for a piece of
 * text registered with `alias`, e.g. a payload); Names.expand replaces all of them in one go.
 */
const { lex } = require('../../lib/lang/parser');
const { random } = require('../minicompiler');

const RESERVED = new Set(['if', 'do', 'in', 'or', 'os', 'io', '_G', 'and', 'end', 'for', 'nil', 'not', 'bit', 'try', 'new', 'let']);
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_';
const DIGITS = '0123456789';

/** One independent random generator per purpose, so that switching one feature leaves the other choices alone. */
function streams(seed) {
  return purpose => {
    let h = seed >>> 0;
    for (const c of purpose) h = (Math.imul(h ^ c.charCodeAt(0), 0x5bd1e995) ^ (h >>> 13)) >>> 0;
    return random(h);
  };
}

function shuffle(list, rng) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

class Names {
  constructor(rng, readable) {
    this.rng = rng;
    this.readable = readable;
    this.known = new Map();
    this.used = new Set();
    this.counter = 0;
  }

  of(name) {
    if (!this.known.has(name)) this.known.set(name, this.readable ? `v_${name}` : this.fresh());
    return this.known.get(name);
  }
  fresh() {
    for (let tries = 0; ; tries++) {
      let id = this.rng.pick(LETTERS);
      for (let n = 1 + (tries > 40) + (this.used.size > 40); n > 1 || this.rng.chance(0.3); n--) id += this.rng.pick(LETTERS + DIGITS);
      if (!this.used.has(id) && !RESERVED.has(id) && !/^_+$/.test(id)) {
        this.used.add(id);
        return id;
      }
    }
  }
  /** `$name` will be replaced by exactly this text. */
  alias(name, text) {
    this.known.set(name, text);
    return `$${name}`;
  }
  /** Alias for a long text without a name of its own. */
  hide(text) { return this.alias(`_text${++this.counter}`, text); }

  expand(template) { return template.replace(/\$([A-Za-z_]\w*)/g, (_, name) => this.of(name)); }
}

/** Lua string literal for any byte string; the result is plain ASCII. */
function quote(bytes) {
  return `"${bytes.replace(/[^ -!#-[\]-~]/g, (c, i) => {
    if (c === '\n') return '\\n';
    if (c === '"' || c === '\\') return '\\' + c;
    const digits = String(c.charCodeAt(0));
    return '\\' + (/[0-9]/.test(bytes[i + 1] || '') ? digits.padStart(3, '0') : digits);
  })}"`;
}

/** Lua literal of a number that reads back as exactly this value. */
function number(v) {
  if (v === Infinity) return '1e999';
  if (v < 0 || Object.is(v, -0)) return `-${number(-v)}`;
  return String(v);
}

// The spellings Luraph uses for small integers: hexadecimal, binary, with separators
function spell(v, host, rng) {
  const odd = [() => `0x${v.toString(16)}`, () => `0X${v.toString(16).toUpperCase()}`];
  const separated = s => s.replace(/(?<=.)(?=.)|$/g, () => '_'.repeat(rng.chance(0.3) ? rng.range(1, 2) : 0));
  if (host.dialect === 'luau') {
    odd.push(() => `0b${separated(v.toString(2))}`, () => `0B${separated(v.toString(2))}`, () => `0X_${separated(v.toString(16))}`, () => separated(String(v)));
  }
  return rng.chance(0.4) ? String(v) : rng.pick(odd)();
}

/** Last touches on a finished script, which must not contain comments: number spellings and the removal of all layout. */
function finish(source, { host, numerals, minify, rng }) {
  if (!numerals && !minify) return source;
  const tokens = lex(source, { dialect: host.dialect }), out = [];
  let previous = '', last = ''; // kind and last character of the token before
  for (let i = 0; i < tokens.length - 1; i++) {
    const { k, v, p } = tokens[i];
    let text = source.slice(p, tokens[i + 1].p);
    const layout = /\s*$/.exec(text)[0];
    text = text.slice(0, text.length - layout.length);
    if (k === 'num' && numerals && /^\d+$/.test(text) && v < 2 ** 31) text = spell(v, host, rng);
    if (!minify) {
      out.push(text, layout);
      continue;
    }
    const glued = /\w/.test(last) && /\w/.test(text[0]);
    const ambiguous = (last === '-' && text[0] === '-') || (previous === 'num' && text[0] === '.') || (last === '[' && text[0] === '[');
    if (glued || ambiguous) out.push(' ');
    out.push(text);
    [previous, last] = [k, text[text.length - 1]];
  }
  return `${out.join('')}\n`;
}

module.exports = { streams, shuffle, Names, quote, number, finish };

'use strict';
// Lua patterns (lstrlib.cpp) on byte strings.
const { libError } = require('../exec');

const MAX_CAPTURES = 32;
const MAX_DEPTH = 200;
const POSITION = -2; // capture "()"
const OPEN = -1;

const code = (s, i) => s.charCodeAt(i);

/** Character classes: %a, %d ... of the C locale. */
const CLASS = {
  a: c => (c | 32) >= 97 && (c | 32) <= 122,
  d: c => c >= 48 && c <= 57,
  l: c => c >= 97 && c <= 122,
  u: c => c >= 65 && c <= 90,
  s: c => c === 32 || (c >= 9 && c <= 13),
  w: c => CLASS.a(c) || CLASS.d(c),
  x: c => CLASS.d(c) || ((c | 32) >= 97 && (c | 32) <= 102),
  p: c => (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126),
  c: c => c < 32 || c === 127,
  g: c => c > 32 && c < 127,
};

function matchClass(c, cl) {
  const lower = cl | 32;
  const f = CLASS[String.fromCharCode(lower)];
  if (!f || !((lower >= 97 && lower <= 122))) return cl === c;
  return f(c) !== (cl >= 65 && cl <= 90);
}

class Matcher {
  constructor(s, p) {
    this.s = s;
    this.p = p;
    this.start = []; // captures
    this.size = [];
    this.depth = 0;
    this.steps = 0;
  }

  /** Index behind the single-character class at p. */
  classEnd(p) {
    const pat = this.p;
    if (p >= pat.length) throw libError('malformed pattern (missing class)');
    const c = pat[p++];
    if (c === '%') {
      if (p >= pat.length) throw libError("malformed pattern (ends with '%')");
      return p + 1;
    }
    if (c === '[') {
      if (pat[p] === '^') p++;
      do {
        if (p >= pat.length) throw libError("malformed pattern (missing ']')");
        if (pat[p++] === '%' && p < pat.length) p++;
      } while (pat[p] !== ']' || p >= pat.length);
      return p + 1;
    }
    return p;
  }

  /** Set [...] from p (the bracket) to end (the closing bracket). */
  matchSet(c, p, end) {
    const pat = this.p;
    let positive = true;
    if (pat[p + 1] === '^') {
      positive = false;
      p++;
    }
    while (++p < end) {
      if (pat[p] === '%') {
        p++;
        if (matchClass(c, code(pat, p))) return positive;
      } else if (pat[p + 1] === '-' && p + 2 < end) {
        if (code(pat, p) <= c && c <= code(pat, p + 2)) return positive;
        p += 2;
      } else if (code(pat, p) === c) return positive;
    }
    return !positive;
  }

  single(s, p, end) {
    if (s >= this.s.length) return false;
    const c = code(this.s, s);
    switch (this.p[p]) {
      case '.': return true;
      case '%': return matchClass(c, code(this.p, p + 1));
      case '[': return this.matchSet(c, p, end - 1);
    }
    return code(this.p, p) === c;
  }

  /** Matches the pattern from p at s; returns the end of the match or -1. */
  match(s, p) {
    if (this.depth++ >= MAX_DEPTH) throw libError('pattern too complex');
    try {
      return this.matchHere(s, p);
    } finally {
      this.depth--;
    }
  }

  matchHere(s, p) {
    const pat = this.p;
    for (;;) {
      if (p === pat.length) return s;
      switch (pat[p]) {
        case '(': return pat[p + 1] === ')' ? this.startCapture(s, p + 2, POSITION) : this.startCapture(s, p + 1, OPEN);
        case ')': return this.endCapture(s, p + 1);
        case '$':
          if (p + 1 === pat.length) return s === this.s.length ? s : -1;
          break;
        case '%': {
          const next = pat[p + 1];
          if (next === 'b') {
            s = this.balanced(s, p + 2);
            if (s === -1) return -1;
            p += 4;
            continue;
          }
          if (next === 'f') {
            p += 2;
            if (pat[p] !== '[') throw libError("missing '[' after '%f' in pattern");
            const end = this.classEnd(p);
            const before = s === 0 ? 0 : code(this.s, s - 1);
            const here = s < this.s.length ? code(this.s, s) : 0;
            if (this.matchSet(before, p, end - 1) || !this.matchSet(here, p, end - 1)) return -1;
            p = end;
            continue;
          }
          if (next >= '0' && next <= '9') {
            const i = this.checkCapture(next);
            const text = this.s.substr(this.start[i], this.size[i]);
            if (!this.s.startsWith(text, s)) return -1;
            s += text.length;
            p += 2;
            continue;
          }
        }
      }
      const end = this.classEnd(p);
      const suffix = pat[end];
      if (suffix === '?') {
        if (this.single(s, p, end)) {
          const r = this.match(s + 1, end + 1);
          if (r !== -1) return r;
        }
        p = end + 1;
        continue;
      }
      if (suffix === '+') return this.single(s, p, end) ? this.maxExpand(s + 1, p, end) : -1;
      if (suffix === '*') return this.maxExpand(s, p, end);
      if (suffix === '-') return this.minExpand(s, p, end);
      if (!this.single(s, p, end)) return -1;
      s++;
      p = end;
    }
  }

  maxExpand(s, p, end) {
    let i = 0;
    while (this.single(s + i, p, end)) i++;
    for (; i >= 0; i--) {
      const r = this.match(s + i, end + 1);
      if (r !== -1) return r;
    }
    return -1;
  }

  minExpand(s, p, end) {
    for (;;) {
      const r = this.match(s, end + 1);
      if (r !== -1) return r;
      if (!this.single(s, p, end)) return -1;
      s++;
    }
  }

  balanced(s, p) {
    if (p + 1 >= this.p.length) throw libError("malformed pattern (missing arguments to '%b')");
    if (this.s[s] !== this.p[p] || s >= this.s.length) return -1;
    const open = this.p[p];
    const close = this.p[p + 1];
    let depth = 1;
    while (++s < this.s.length) {
      if (this.s[s] === close) {
        if (--depth === 0) return s + 1;
      } else if (this.s[s] === open) depth++;
    }
    return -1;
  }

  startCapture(s, p, what) {
    if (this.start.length >= MAX_CAPTURES) throw libError('too many captures');
    this.start.push(s);
    this.size.push(what);
    const r = this.match(s, p);
    if (r === -1) {
      this.start.pop();
      this.size.pop();
    }
    return r;
  }

  endCapture(s, p) {
    let i = this.size.length - 1;
    while (i >= 0 && this.size[i] !== OPEN) i--;
    if (i < 0) throw libError('invalid pattern capture');
    this.size[i] = s - this.start[i];
    const r = this.match(s, p);
    if (r === -1) this.size[i] = OPEN;
    return r;
  }

  checkCapture(digit) {
    const i = code(digit, 0) - 49;
    if (i < 0 || i >= this.start.length || this.size[i] === OPEN) throw libError(`invalid capture index %${i + 1}`);
    return i;
  }

  reset() {
    this.start.length = 0;
    this.size.length = 0;
    this.depth = 0;
  }

  capture(i, from, to) {
    if (i >= this.start.length) {
      if (i !== 0) throw libError('invalid capture index');
      return this.s.slice(from, to);
    }
    const n = this.size[i];
    if (n === OPEN) throw libError('unfinished capture');
    return n === POSITION ? this.start[i] + 1 : this.s.substr(this.start[i], n);
  }

  /** All captures, or the whole match when there are none. */
  captures(from, to, wholeIfNone = true) {
    const n = this.start.length === 0 && wholeIfNone ? 1 : this.start.length;
    const r = [];
    for (let i = 0; i < n; i++) r.push(this.capture(i, from, to));
    return r;
  }
}

/** First match at or after `init` (0-based): { from, to, m } or null. */
function search(s, p, init) {
  const anchor = p[0] === '^';
  const m = new Matcher(s, anchor ? p.slice(1) : p);
  for (let from = init; from <= s.length; from++) {
    m.reset();
    const to = m.match(from, 0);
    if (to !== -1) return { from, to, m };
    if (anchor) break;
  }
  return null;
}

module.exports = { Matcher, search };

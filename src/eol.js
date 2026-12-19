'use strict';

// Lua and Luau both end a line comment and a short string at a lone `\r`, not only at `\n`:
// `bin/luau.exe` runs `a\rb` (three CR-terminated statements) as three statements, and it rejects
// a raw `\r` inside `"..."` with the same `Malformed string` it gives a raw `\n`. Its LINE
// NUMBERING is a different matter - the counter it prints in an error advances at `\n` only, so
// every error in a CR-terminated file is quoted as line 1 - which is why the header quotes the
// stop reason and nothing in this project asserts a particular line number for such a file.
// A lexer that reads only `\n` sees the whole file as ONE comment token once the first line is a
// `--` header, which silently costs every token-based pass: the brand is not detected, the
// static rules read no code, and the conservation gate that promises "no token changed" compares
// one comment against one comment and reports success.
//
// `\r\n` deliberately does NOT count as an end here: the pair is one break, its `\n` is found on
// the next step, and the `\r` stays inside the token exactly as it did before this module
// existed - so every CRLF file keeps the byte positions (and the delivered line endings) it had.
function isEol(src, i) {
  return src[i] === '\n' || (src[i] === '\r' && src[i + 1] !== '\n');
}

// Index of the line terminator at or after `from`, or -1 when the line runs to the end.
function eolAt(src, from) {
  for (let i = Math.max(0, from); i < src.length; i++) if (isEol(src, i)) return i;
  return -1;
}

// How many lines a reader of this file has: one more per break, `\r\n` counting once. This is NOT
// the number Luau prints in an error - that one only advances at `\n` - it is the count the
// `minified` feature and the delivered "N lines re-laid-out" claim are about, and a CR-terminated
// script really does have thousands of lines there.
function countLines(src) {
  let n = 1;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '\r') { n++; if (src[i + 1] === '\n') i++; }
    else if (src[i] === '\n') n++;
  }
  return n;
}

// The text of each line, break characters removed - for the places that count or compare LINES
// rather than scan tokens: the delivered header's "N lines changed", and the classifier that
// decides whether a file has any content left. `split('\n')` made a CR-terminated script ONE
// line, which reads as "nothing but a comment" in the first and as UNRESOLVED in the second.
function splitLines(src) {
  const out = [];
  let start = 0;
  for (let i = 0; i < src.length; i++) {
    if (!isEol(src, i)) continue;
    out.push(src.slice(start, i));
    if (src[i] === '\r' && src[i + 1] === '\n') i++;
    start = i + 1;
  }
  out.push(src.slice(start));
  return out;
}

// The same rule for a Buffer of the file's own bytes, where the pipeline keeps the script before
// it is decoded - a Buffer's `indexOf(0x0a)` alone strands a CR-terminated first line.
function eolAtBytes(buf, from) {
  for (let i = Math.max(0, from); i < buf.length; i++) {
    if (buf[i] === 0x0a) return i;
    if (buf[i] === 0x0d && buf[i + 1] !== 0x0a) return i;
  }
  return -1;
}

module.exports = { isEol, eolAt, countLines, splitLines, eolAtBytes };

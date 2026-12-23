'use strict';
/*
 * The file of the user -> { source, ast, version, corrected, repaired }; when nothing can be done with it, a LoadError says why in one sentence.
 *
 *   source     byte string: one character per byte
 *   ast        from lang/parser.js
 *   version    what the header of the protector says, null without one
 *   corrected  number of mistakes of the protector that are no longer in the source, see addParentheses
 *   repaired   what was wrong with the file, when it was damaged on its way (damage.js), else null
 */
const fs = require('fs');
const { parse, lex, LuaSyntaxError } = require('../lang/parser');
const { protectorOf, notLuraph } = require('./origin');
const { repair } = require('./damage');

/** There is nothing to work with. The message is meant for the user; `version` and `attempts` (one text per host) if they are known. */
class LoadError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.expected = true;
    Object.assign(this, details);
  }
}

// Files that are something else, by their first bytes. Scripts of other protectors: see origin.js.
const FOREIGN = [
  [/^\s*$/, 'the file is empty'],
  [/^\x1b(?:Lua|LJ)/, 'this is compiled Lua bytecode, not the source text of a script'],
  [/^FXAP/, 'this file is encrypted by the asset escrow of FiveM, not protected with Luraph'],
  [/^\s*<(?:!doctype|html|\?xml)/i, 'this is a web page, not a script (download the raw file)'],
];

/** Editors and PowerShell on Windows like to save text as UTF-16. */
function decode(bytes) {
  const mark = bytes.length > 1 ? bytes.readUInt16LE(0) : 0;
  if (mark !== 0xfeff && mark !== 0xfffe) return bytes.toString('latin1');
  const text = (mark === 0xfeff ? bytes : Buffer.from(bytes.subarray(0, bytes.length & ~1)).swap16()).toString('utf16le').slice(1);
  return /[^\0-\xff]/.test(text) ? Buffer.from(text, 'utf8').toString('latin1') : text;
}

// Behind one of these a text is the argument of a call: f "a":b() is (f "a"):b().
const CALLED = new Set(['id', 'str', ')', ']', '}']);

/**
 * Luraph puts the value of a variable that is never assigned again in the place of its name, also where a method is called: what was
 * `local digits = "01" return digits:find(x)` became `return "01":find(x)` in a function outside of the VM (v14.7). That is no Lua, so no host
 * loads the script, but it can only mean one thing.
 * @returns {{text: string, count: number}} the source with parentheses around such texts, and how many there are
 */
function addParentheses(source) {
  const tokens = lex(source);
  let text = '', from = 0, count = 0;
  tokens.forEach(({ k, p }, i) => {
    if (k !== 'str' || tokens[i + 1].k !== ':' || tokens[i + 2].k !== 'id' || (i > 0 && CALLED.has(tokens[i - 1].k))) return;
    const end = tokens[i + 1].p;
    text += `${source.slice(from, p)}(${source.slice(p, end)})`;
    from = end;
    count++;
  });
  return { text: text + source.slice(from), count };
}

// What is wrong with "inde\x" and "\up" everywhere but in Lua 5.1. For it Luraph writes a backslash in front of any letter.
const NO_ESCAPE = new Set(['hexadecimal digit expected', 'invalid UTF-8 escape']);

/** The source without the backslashes that mean nothing in Lua 5.1, but something to every later one. */
function withoutEscapes(source) {
  const tokens = lex(source, { dialect: 'lua51' });
  let text = '', from = 0;
  tokens.forEach(({ k, p }, i) => {
    if (k !== 'str' || source[p] === '[') return;
    const end = tokens[i + 1].p;
    text += source.slice(from, p) + source.slice(p, end).replace(/\\([^])/g, (escape, c) => ('xzu'.includes(c) ? c : escape));
    from = end;
  });
  return text + source.slice(from);
}

function read(source, dialect = 'any') {
  try {
    return { source, ast: parse(source, { dialect }), corrected: 0, repaired: null };
  } catch (error) {
    if (!(error instanceof LuaSyntaxError)) throw error;
    if (dialect === 'any' && NO_ESCAPE.has(error.reason)) return read(withoutEscapes(source), 'lua51');
    try {
      const { text, count } = addParentheses(source);
      if (count) return { source: text, ast: parse(text, { dialect }), corrected: count, repaired: null };
    } catch (e) { // something else is wrong with it, maybe already with its tokens
      if (!(e instanceof LuaSyntaxError)) throw e;
    }
    throw error;
  }
}

/** Byte string -> { source, ast, corrected, repaired }. The error of a source that cannot be read is the one of the parser. */
function parseSource(source) {
  let found = null, error = null;
  try {
    found = read(source);
    if (found.ast.main.body.length) return found;
  } catch (e) {
    if (!(e instanceof LuaSyntaxError)) throw e;
    error = e;
  }
  const repaired = repair(source, error);
  if (repaired) {
    try {
      return { ...read(repaired.source), repaired: repaired.what };
    } catch (e) {
      if (!(e instanceof LuaSyntaxError)) throw e;
      throw new LoadError(`the file is damaged: ${repaired.what}, and parts of the script are missing (${e.reason}${e.near ? ` near ${e.near}` : ''})`, { version: versionOf(source) });
    }
  }
  if (error) throw error;
  return found;
}

function readSource(file) {
  const source = decode(fs.readFileSync(file));
  for (const [pattern, message] of FOREIGN) if (pattern.test(source)) throw new LoadError(message);
  const version = versionOf(source);
  try {
    return { ...parseSource(source), version };
  } catch (e) {
    if (!(e instanceof LuaSyntaxError)) throw e;
    if (!/LPH[^\w\s]/.test(source) && protectorOf(source)) throw new LoadError(notLuraph(source, version));
    throw new LoadError(explain(e, source), { version });
  }
}

function versionOf(source) {
  const m = /Luraph(?: Obfuscator)?,? v?(\d+(?:\.\d+)*)/i.exec(source.slice(0, 2000));
  return m ? m[1] : null;
}

function explain(e, source) {
  const controls = source.slice(0, 4000).replace(/[^\0-\x08\x0e-\x1f]/g, '').length;
  if (controls > Math.min(source.length, 4000) / 50) return 'this is not a text file';
  if (!e.eof) return `syntax error in line ${e.line}: ${e.reason}${e.near ? ` near ${e.near}` : ''}`;
  if (/^unfinished/.test(e.reason)) return `the file is incomplete: it ends inside of a string or comment that begins in line ${e.line}`;
  const missing = /^(.*) expected(.*)$/s.exec(e.reason);
  return `the file is incomplete: it ends in line ${e.line}, ${missing ? `where ${missing[1]} is missing${missing[2]}` : 'in the middle of a statement'}`;
}

const OTHER_SYNTAX = 'syntax of another host', UNKNOWN = 'no known kind of interpreter in the script';

/**
 * attempts: "host: what went wrong" for every host that was tried; the last one is the most thorough one
 * emptied: the interpreter is there, but no text that could be a program for it. Then the errors are about missing data, which nobody can see
 * from "buffer expected, got table".
 */
function notStarted(attempts, emptied) {
  const reasons = attempts.map(text => ({ text, reason: text.slice(text.indexOf(': ') + 2) })).filter(x => x.reason !== OTHER_SYNTAX);
  if (!reasons.length) return 'no host can load the script: it has syntax that only one of them knows, and syntax that only others know';
  if (reasons.every(x => x.reason === UNKNOWN)) return `not supported, there is ${UNKNOWN}`;
  const told = reasons.find(x => x.text.startsWith('mock host: ')) || reasons.find(x => x.reason !== UNKNOWN);
  const why = `the program could not be started: ${told.reason.replace(/^[\w ]*:\d+: /, '')} (${told.text.slice(0, told.text.indexOf(': '))})`;
  return emptied ? `${why}; the file has an interpreter, but no long text that could be the encrypted program: it may have been cut out` : why;
}

module.exports = { readSource, parseSource, LoadError, notStarted, OTHER_SYNTAX, UNKNOWN };

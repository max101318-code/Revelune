'use strict';

// Nothing should reach the user's disk unless Luau can read it back. A 1.6 MB obfuscated
// script is a long way from the tokenizer, and one bad edit there turns the whole file into
// a syntax error the user then tries to run. This module is the last gate: it asks
// `bin/luau-ast` to parse a candidate and, when several candidates exist, hands back the
// best one that actually parses.
//
// The check is parse-only (no execution, no type checking) and cheap: 0.3s for 800 KB.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { luauAst } = require('./harness');
const { visible } = require('./i18n');

// luau-ast says "Parse errors were encountered:" and then the actual position on the next
// line; both together are what tells the user where to look.
//
// The quoted fragment is a character from the file being checked, so this text is a quote of
// a stranger's bytes and goes through the same display rule as every other one: a script
// whose first byte is 0x1b makes Luau print got '<ESC>', and that sentence is later pasted
// into a console line and into the delivered file's header comment. Left raw it would retitle
// the window, clear it, or start a header line the reader then believes is ours.
function firstError(stderrText) {
  const lines = String(stderrText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return 'parse error';
  const where = lines.length > 1 ? lines.slice(1, 3).join(' / ') : '';
  return visible(`${lines[0]}${where ? ` ${where}` : ''}`).slice(0, 200);
}

// ok=false only when the verifier exists and says no; ok=null when we have no verifier
// to ask, which must never be reported as a failure.
//
// `encoding` has to be the one the caller will write the delivered file with, or the gate
// checks different bytes than the user receives: a candidate read as 'utf8' and re-encoded
// as latin1 turns every non-ASCII byte (Chinese strings, emoji) into junk Luau, and the run
// then blames the input file for a mistake the gate made itself.
function check(text, encoding) {
  if (!text || !text.trim()) return { ok: true, error: null, skipped: false };
  const exe = luauAst();
  if (!exe || !fs.existsSync(exe)) return { ok: null, error: null, skipped: true };
  let file;
  let dir;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deobchk_'));
    file = path.join(dir, 'candidate.lua');
    fs.writeFileSync(file, Buffer.from(text, encoding || 'latin1'));
    // stdout is the whole AST as JSON: ignore it, only the exit code and stderr matter.
    const r = spawnSync(exe, [file], { encoding: 'latin1', timeout: 120000, maxBuffer: 1 << 20, stdio: ['ignore', 'ignore', 'pipe'] });
    if (r.error) return { ok: null, error: String(r.error.message || r.error).slice(0, 120), skipped: true };
    return { ok: r.status === 0, error: r.status === 0 ? null : firstError(r.stderr), skipped: false };
  } catch {
    return { ok: null, error: null, skipped: true };
  } finally {
    if (file) { try { fs.unlinkSync(file); } catch {} }
    if (dir) { try { fs.rmdirSync(dir); } catch {} }
  }
}

// Preference order: the nicest text first. Returns the first candidate Luau accepts, with
// noVerifier=true and the nicest candidate when there is no verifier to ask. Only when the
// verifier ran and refused every candidate does the most original text come back, together
// with the error of the *best* candidate so the header can say which is which.
function pick(candidates, encoding) {
  const list = candidates.filter((c) => typeof c.text === 'string');
  if (!list.length) return { text: '', label: list[0] && list[0].label, reverted: false, error: null, unparseableInput: false, skipped: true, noVerifier: false };
  let noVerifier = true;
  let firstErr = null;
  let firstLabel = null;
  for (let i = 0; i < list.length; i++) {
    const v = check(list[i].text, encoding);
    if (v.skipped) continue;
    noVerifier = false;
    if (v.ok) {
      return {
        text: list[i].text, label: list[i].label, reverted: i > 0,
        error: i > 0 ? firstErr : null, failedLabel: i > 0 ? firstLabel : null,
        unparseableInput: false, skipped: false, noVerifier: false,
      };
    }
    if (firstErr === null) { firstErr = v.error; firstLabel = list[i].label; }
  }
  // Two very different reasons to reach here, and the right answer is opposite for each.
  if (noVerifier) {
    // No bin/luau-ast to ask (not provisioned yet, deleted by an antivirus): nothing was
    // ever refused, so the nicest candidate stands. Returning the last one here silently
    // undoes the layout the log line just announced.
    const best = list[0];
    return {
      text: best.text, label: best.label, reverted: false,
      error: null, failedLabel: null,
      unparseableInput: false, skipped: true, noVerifier: true,
    };
  }
  // The verifier ran and refused every candidate: the input was never valid Luau, so the
  // most original text is returned together with the error of the *best* candidate.
  const last = list[list.length - 1];
  return {
    text: last.text, label: last.label, reverted: last !== list[0],
    error: firstErr, failedLabel: firstLabel,
    unparseableInput: true, skipped: false, noVerifier: false,
  };
}

module.exports = { check, pick, firstError };

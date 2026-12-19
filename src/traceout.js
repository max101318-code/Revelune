'use strict';

const os = require('os');
const path = require('path');
const { visible, viewToText } = require('./i18n');

function stmtCount(body) {
  const m = /-- (\d+) statements recorded/.exec(body);
  return m ? parseInt(m[1], 10) : 0;
}

function takeLine(body, name) {
  const re = new RegExp(`\\x00${name} ([^\\n]*)\\n`);
  const m = re.exec(body);
  if (!m) return [null, body];
  return [m[1], body.slice(0, m.index) + body.slice(m.index + m[0].length)];
}

function takeStrings(body) {
  const marker = '\x00ENVLOG-STRINGS\n';
  const idx = body.indexOf(marker);
  if (idx !== -1) {
    return [body.slice(0, idx), body.slice(idx + marker.length)];
  }
  return [body, null];
}

function header(inputPath, notes = []) {
  let h = '';
  for (const n of notes) h += `-- ${n}\n`;
  return h;
}

// The first line envlog prints is `-- run status: <how the run ended>`; it is the
// only thing that says the trace stops where it stops because the run was cut short.
// tidy() removes it from the trace body, so read it out before that happens.
function runStatus(body) {
  const lines = viewToText(body).split('\n');
  // The capture is `[\s\S]*` with no `$`: JS `.` refuses `\r`, U+2028 and U+2029, and `$`
  // without `m` demands the very end of the string - so a Lua error message carrying one of
  // those (a script with a CR inside a string literal, quoted back by `error()`) made this
  // match fail *entirely*, and the delivered file lost the stop reason while statusLine()
  // below, which is unanchored, still printed it. The trace's own `\n` was already consumed
  // by the split, so what is left is data inside the message: visible() flattens a CR, and a
  // U+2028 - a break to neither Lua nor to the header's own readers - stays one character
  // inside this same comment line.
  const m = /^--\s*run status:\s*([\s\S]*)/.exec(lines[0] || '');
  if (!m) return '';
  // a Lua message continues with its own traceback on the indented lines below; the
  // reason is the first line, and quoting a temp path into the header helps nobody.
  // visible() is what keeps a control byte from the script (an escape sequence, or the
  // NULs of a mis-marked UTF-16 file) from becoming either a console command or a second
  // header line that the dispatcher's own reader later trusts.
  return visible(m[1]).slice(0, 160);
}

// Where the sandbox could not decide a comparison it records `-- condition: a < b
// (assumed true)` and takes a guess. tidy() strips those lines from the trace body,
// so collect them here: every one is a place where only the branch that ran survives.
function assumedConditions(body) {
  const seen = new Set();
  for (const line of viewToText(body).split('\n')) {
    const m = /^\s*--\s*condition:\s*([\s\S]*\bassumed\b[\s\S]*)/.exec(line);
    if (m) seen.add(visible(m[1]));
  }
  return [...seen];
}

function statusLine(body) {
  const first = viewToText(body).split('\n')[0] || '';
  process.stderr.write('[*] ' + visible(first.replace(/^--\s*/, '')) + '\n');
}

module.exports = { stmtCount, takeLine, takeStrings, header, statusLine, runStatus, assumedConditions };

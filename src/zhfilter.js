'use strict';
// Translates known progress/diagnostic lines written to stderr (by Node and, via
// zhfilter.py, by the Python engine). Unknown lines pass through untouched, and
// the rules only match whole lines, so Luau code/error text is never altered.
const fs = require('fs');
const path = require('path');

const RULES = JSON.parse(fs.readFileSync(path.join(__dirname, 'zh_rules.json'), 'utf8'))
  .map(([re, out]) => [new RegExp(re), out]);

function translateLine(line) {
  for (const [re, out] of RULES) {
    if (re.test(line)) return line.replace(re, out);
  }
  return line;
}

function translate(text) {
  // A line from a piped Windows child (luau.exe, a Python engine) ends with CRLF. Every rule is
  // `$`-anchored and JS `.` never matches `\r`, so without this the line stays English while the
  // Python copy of this filter translates it - the same run, two different wordings.
  return text.split('\n').map((line) => {
    const cr = line.endsWith('\r') ? '\r' : '';
    return translateLine(cr ? line.slice(0, -1) : line) + cr;
  }).join('\n');
}

function install() {
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk, ...rest) => {
    if (typeof chunk === 'string') chunk = translate(chunk);
    return orig(chunk, ...rest);
  };
  // the Python engine inherits stderr: make it emit UTF-8 and load zhfilter.py too
  process.env.PYTHONIOENCODING = process.env.PYTHONIOENCODING || 'utf-8';
  process.env.DEOB_LANG = 'zh';
}

module.exports = { translate, translateLine, install };

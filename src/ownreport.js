'use strict';
// Recognise the report block this project writes at the top of every file it delivers,
// so a second pass can replace it instead of stacking another one on top.
//
// The input a drag-and-drop user re-drops most often is the file this tool already handed
// back (to try another engine, or by accident). Every writer here prepends a `-- Devirtualization
// status:` block, and the block from the previous pass was still sitting at the top of the
// body, so the delivered file grew exactly one report per run - while [桌面] placement and
// auto-decompile.py's restore_status() read only the newest one. A file dropped ten times
// carried ten contradictory reports.
//
// The shapes are derived from the message catalogue rather than typed out again here: every
// `hdr*` key, in both languages, contributes the text its line really starts with. A new
// header line is therefore recognised by the same rule that added it, and a missing language
// entry shows up as a test failure rather than as a silently unrecognised block.
//
// What is deliberately NOT matched: a protector's own banner (`-- This file was protected
// using ...`). It is evidence about the file, not our report, and it stays exactly where it
// is. The only exposure is a user comment that begins with the same words one of our labels
// begins with, inside a file whose very first line is our status line - i.e. a file this tool
// wrote - and callers must gate on that before stripping anything.

const i18n = require('./i18n');

// the line every report starts with; `\w+` then `(` is how both languages render it
const STATUS_LINE = /^-- devirtualization status: \w+ ?\(?/i;
// the lines that are not catalogue text
const EXTRA_LINES = ['-- devirtualization status:', '-- run status:', '-- engine:', '--   '];

// A message that starts with a number is the case the '1' rendering cannot see: the prefix stored
// here says `-- 這個檔案有 1 個位址`, while the line a real file gets is `-- 這個檔案有 123 個位址`,
// which does not start with it. Measured over the whole catalogue (both languages, every `hdr*` key
// rendered with one-digit and with five-digit arguments): 14 lines only match while their count
// happens to be a single digit, and an unrecognised line does not just stay behind - the scan walks
// from the top and stops there, so every report line under it survives the re-drop too.
// The fix is in how the prefix is *derived*, not in the messages: render each message twice, with
// 1 and with 12345, and keep the part the two agree on. Everything after a count is therefore
// dropped from the rule, and a message whose own text is the first thing it says still contributes
// its full label.
function rendered(v) {
  return typeof v === 'function' ? String(v('1', '1', '1', '1', '1')) : String(v);
}

function renderedWide(v) {
  return typeof v === 'function' ? String(v('12345', '12345', '12345', '12345', '12345')) : String(v);
}

function commonPrefix(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return a.slice(0, i);
}

// A prefix that ends in the middle of a number is a rule that only holds for the numbers that
// start with those digits: `這個檔案有 1` matches 1 and 12345 but not 7 or 99. So the digit run the
// two renderings agree on is dropped as well, and the rule stops before the count starts.
function beforeCount(s) {
  let i = s.length;
  while (i > 0 && /[0-9]/.test(s[i - 1])) i--;
  return s.slice(0, i);
}

// A message that OPENS with its count (`-- 42 address(es) are written …`) has no prefix to keep: the
// rule cut at the count would be `-- `, which starts every comment line in the file. Such a line is
// recognised by the fixed text that CONTINUES it instead, and to find that text the count has to be
// seen as a hole rather than as a digit - `1` is both the placeholder and a number a real file can
// carry. So the catalogue is re-rendered with a sentinel argument: every hole shows up as one
// character that can never appear in a header line, and the run of ordinary text after the first one
// is the rule. Measured over the whole catalogue: six messages open with their count
// (en hdrRoleMutated/hdrRoleSent/hdrRolePrefixed/hdrFoldNew, zh hdrRoleSent/hdrRolePrefixed).
const HOLE = '\u0001';

function renderedHoles(v) {
  return typeof v === 'function' ? String(v(HOLE, HOLE, HOLE, HOLE, HOLE)) : String(v);
}

function countContinuations() {
  const out = [];
  for (const lang of ['en', 'zh']) {
    const table = i18n.rawMessages(lang);
    for (const key of Object.keys(table)) {
      if (!key.startsWith('hdr')) continue;
      const s = renderedHoles(table[key]);
      if (!s.startsWith(HOLE)) continue;
      const rest = s.slice(HOLE.length).replace(/^[\s,、]+/, '');
      const next = rest.indexOf(HOLE);
      // 60 characters is a bound on the rule, not a match requirement: it is already several words
      // of our own prose, and the next hole is a list of addresses no line begins the same way at.
      const head = rest.slice(0, next >= 0 ? Math.min(next, 60) : 60).trim().toLowerCase();
      if (head.length >= 2 && !out.includes(head)) out.push(head);
    }
  }
  return out;
}

function prefixes() {
  const out = new Set(EXTRA_LINES);
  for (const lang of ['en', 'zh']) {
    const table = i18n.rawMessages(lang);
    for (const key of Object.keys(table)) {
      if (!key.startsWith('hdr')) continue;
      const s = beforeCount(commonPrefix(rendered(table[key]), renderedWide(table[key])));
      // every NOTE:/注意: sentence we emit shares one prefix, so keep the rule short: a
      // function-valued message would otherwise contribute its placeholder text (`在 1 秒`),
      // which no real line ever matches.
      if (/^(NOTE|注意)[:：]/i.test(s)) { out.add('-- note:'); out.add('-- 注意:'); continue; }
      const cut = s.search(/[:：]/);
      const head = (cut > 1 ? s.slice(0, cut) : s.slice(0, 12)).trim();
      // Two characters is the real floor: a short label that genuinely starts a header line
      // (`混淆器`, i.e. `-- 混淆器: Luraph`) has to be matched, and a false hit here is already
      // confined to a file whose first line is our own status line - a file this tool wrote.
      if (head.length >= 2) out.add(('-- ' + head).toLowerCase());
    }
  }
  return [...out];
}

const HEADS = prefixes();
const LED_BY_COUNT = countContinuations();
// `-- ` and the count that leads the line; the text after it is what the rules above compare.
const COUNT_LED = /^-- [\d,]+[ \t]*/;

function isReportLine(line) {
  const low = line.toLowerCase();
  if (HEADS.some((p) => low.startsWith(p))) return true;
  const m = COUNT_LED.exec(low);
  return !!m && LED_BY_COUNT.some((p) => low.startsWith(p, m[0].length));
}

/**
 * Drop a leading report block this project wrote, counting the lines removed.
 *
 * Returns the text untouched unless its very first line is a status line, so a normal script
 * (banner comments and all) can never be edited by this function. Repeated blocks - the pile
 * a re-dropped file carries - are removed one after another until the body starts.
 *
 * `text` is the pipeline's latin1 view of the file's bytes (src/equivcheck and every engine see
 * that same view), so the Chinese half of the catalogue only reads as Chinese after a UTF-8
 * decode. Classify the decoded lines, then cut the same line numbers out of the original view:
 * a byte 0x0A never appears inside a valid UTF-8 sequence, so the two views always split at the
 * same places. Text that is not valid UTF-8 decodes to replacement characters, matches no
 * prefix, and is therefore left alone - which is the safe direction.
 */
function strip(text) {
  const lines = text.split('\n');
  const first = Buffer.from(lines[0] || '', 'latin1').toString('utf8');
  if (!STATUS_LINE.test(first)) return { text, dropped: 0 };
  const decoded = Buffer.from(text, 'latin1').toString('utf8').split('\n');
  let i = 0;
  while (i < lines.length && isReportLine(decoded[i] !== undefined ? decoded[i] : lines[i])) i++;
  return { text: lines.slice(i).join('\n'), dropped: i };
}

module.exports = { strip, isReportLine, STATUS_LINE, reportPrefixes: () => HEADS.slice() };

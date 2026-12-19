'use strict';
// Which existing file this program is allowed to replace.
//
// Measured 2026-10-11 while running the reachable-source classes end to end: a hand-run
// `node deob.js sample/<file>.lua` delivers into `<input folder>/output/`, and that folder
// ships hand-made reference answers. The run replaced one of them - 312,367 bytes became 73 -
// printed nothing about it, and exited 0. The bytes came back from the previous release's zip;
// without that zip they would have been gone. `node deobx.js` (the route a dropped folder and
// the dispatcher both use) has the same shape one step further along: it names its own result
// `deob_output/<stem>.out.lua`, and a file already sitting there is overwritten the same way.
//
// So: an existing file is replaceable when its first line is this tool's own status report, and
// is not replaceable otherwise. That is the same recogniser #130 uses to replace a report block
// instead of stacking a second one (src/ownreport.js), which is why a new header shape needs no
// change here: the rule that adds a header is the rule that recognises it.
//
// That recogniser has one exception, and it is here because the exception is the expensive case:
// `<tool root>/sample/output/` holds the answer corpus this project re-runs its own outputs
// against. Those files DO carry our status line, because we wrote them - but they were checked
// by hand afterwards, so "we wrote it" does not mean "this run may rewrite it". Inside that
// corridor an existing file is never replaceable, and the run delivers beside it like any other
// name it does not own.
//
// Two things this deliberately does NOT claim:
//   * a file this tool wrote and somebody then re-saved (Notepad's "Unicode" adds a UTF-16 mark,
//     and any mark keeps the first bytes from matching). It is treated as theirs and left alone;
//     declining to replace a file a person opened and saved is the safe direction, not a bug.
//   * the `.log.txt` beside a result, which is a copy of what the console already printed and has
//     no report line to match, so re-running still replaces it in place.
//
// `reserve()` moves to `<name> (2)<ext>`, `(3)`... because that is how the desktop side and
// auto-decompile.py's claim_out() already spell "this one did not fit".
//
// Measured 2026-10-11 (scratch/p457_probe263.log) about that walk, three claims this file used to
// make in prose and now states from the numbers:
//   * the chain has to skip anything it cannot write INTO. A folder sitting at `<name> (2)` is not
//     a free name: `blocked()` used to answer "may write" for it, reserve() returned it, the run
//     announced its own delivery there, and then the write died with EISDIR - so the user got a
//     "[!] ...delivers to X (2).lua" sentence pointing at a path that holds a directory, no result
//     at all, and exit 1. Inside the walk a non-file is therefore blocked ('notfile') and the walk
//     continues. The name the CALLER handed in is still answered "free", because refusing to write
//     onto a folder the user named is the right outcome there: inventing `<folder> (2)` beside it
//     would turn a refusal into a result nobody asked for (tests/deobx.test.js pins that).
//   * a long path is not a hole, so no stat-error guard ships. At dest = 259 characters every
//     candidate reported ENOENT from stat and every one of those writes succeeded, with the user's
//     own file intact: Node/libuv on this machine extends >260-char paths transparently. Treating
//     a failed stat as "not ours, keep out" would have refused names that are simply absent.
//   * the walk terminates by existing, not by a cap: 200 booked slots were passed in 67 ms and
//     237 ms on the two runs of that measurement, and a folder is finite, so a free name always
//     turns up. No ceiling is added for it - #262's ceiling was different: there the loop had a
//     cap it could reach and then returned a name it had already declared unusable.

const fs = require('fs');
const path = require('path');
const ownreport = require('./ownreport');

// The answer corpus, spelled from this module's own location so the installed copy, the
// merged-work tree and a test run all mean the same folder: it is the one that ships in the zip.
const ANSWER_CORRIDOR = path.resolve(__dirname, '..', 'sample', 'output');

function inAnswerCorridor(p) {
  const rel = path.relative(ANSWER_CORRIDOR, path.resolve(p));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// Only the head of the file is read: a reference answer can be several megabytes and the answer
// never depends on the rest. latin1 keeps one code unit per byte (this is a byte test, not a
// decode), and src/ownreport.js decodes that same first line the same way it does for a strip.
function isOurDelivery(p) {
  let fd = -1;
  try {
    fd = fs.openSync(p, 'r');
    const buf = Buffer.alloc(512);
    const n = fs.readSync(fd, buf, 0, 512, 0);
    const first = Buffer.from(buf.slice(0, n).toString('latin1').split('\n')[0], 'latin1').toString('utf8');
    return ownreport.STATUS_LINE.test(first);
  } catch (e) {
    return false;
  } finally {
    if (fd >= 0) { try { fs.closeSync(fd); } catch (e) { /* already gone */ } }
  }
}

/**
 * Why this run may not write `p`, or null when it may.
 *
 * A path that is absent is free to write. Anything that is on disk and is not a report we wrote
 * is somebody else's ('foreign'); a report we wrote inside the answer corridor is
 * ('corridor'); a free name of our own outside it is ours to replace.
 *
 * A *directory* depends on who is asking. `inChain` (a candidate `reserve()` invented) answers
 * 'notfile': the walk wants a name it can put a file in, and a folder there means this slot is
 * taken. Without it (the destination the caller named) it answers null, so the caller's own write
 * is what notices it was handed a folder - inventing `<folder> (2)` and delivering a file nobody
 * asked for would turn a refusal into a result.
 */
function blocked(p, inChain) {
  let st = null;
  try { st = fs.statSync(p); } catch (e) { return null; }
  if (!st.isFile()) return inChain ? 'notfile' : null;
  if (!isOurDelivery(p)) return 'foreign';
  return inAnswerCorridor(p) ? 'corridor' : null;
}

/**
 * Return the path to write to, moving aside when `dest` is blocked.
 * `announce(was, now, why)` is called once, only when the delivery actually moved, and `why`
 * picks the sentence: both entry points have to say *why* the plain name was not used, and the
 * reason differs ('somebody else's file' vs 'a reference answer this project keeps'). The reason
 * announced is the one for `dest`, not for the slot the walk stopped at - a folder at `(2)` is a
 * reason to keep walking, not a reason anyone needs printed.
 */
function reserve(dest, announce) {
  const why = blocked(dest);
  if (!why) return dest;
  const ext = path.extname(dest);
  const stem = dest.slice(0, dest.length - ext.length);
  for (let i = 2; ; i++) {
    const cand = `${stem} (${i})${ext}`;
    if (!blocked(cand, true)) {
      if (typeof announce === 'function') announce(dest, cand, why);
      return cand;
    }
  }
}

module.exports = { isOurDelivery, inAnswerCorridor, blocked, reserve, ANSWER_CORRIDOR };

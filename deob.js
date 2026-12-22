#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const detectModule = require('./src/detect');
const driver = require('./src/driver');
const status = require('./src/status');
const engines = require('./src/engines');
const fingerprint = require('./src/fingerprint');
const staticPass = require('./src/static');
const bytecode = require('./src/bytecode');
const bcconsts = require('./src/bcconsts');
const astclean = require('./src/astclean');
const verify = require('./src/verify');
const equivcheck = require('./src/equivcheck');
const shebang = require('./src/shebang');
const aliasProof = require('./src/alias');
const remotefold = require('./src/remotefold');
const mvcontainer = require('./src/mvcontainer');
const ownreport = require('./src/ownreport');
const delivery = require('./src/delivery');
const config = require('./src/config');
const { format } = require('./src/luafmt');
const { splitLines } = require('./src/eol');
const { t, setLang, installConsoleGuard } = require('./src/i18n');
// before anything can print: a diagnostic that quotes a byte from the input (Luau's own
// parse error naming the character it choked on) must not be able to drive the console.
installConsoleGuard();
const STATUS_COUNTS = { FULLY_RESOLVED: 0, PARTIALLY_RESOLVED: 0, TRACE_ONLY: 0, UNRESOLVED: 0 };

const SUPPORTED_EXTENSIONS = ['.lua', '.luau', '.txt'].concat(bytecode.BYTECODE_EXTENSIONS);

// Whitespace-only re-indent of the finished file, so what lands on the Desktop reads
// like hand-written source instead of engine output. The claim in that message is checked
// here rather than assumed: equivcheck proves the token stream survived the rewrite for
// this file, and a rewrite that fails it is refused. If format() ever throws we hand back
// the text as it was rather than a half-formatted file.
//
// The claim itself is NOT written here. verified() below may still hand back one of the
// earlier candidates when Luau refuses the laid-out text, and a truncated script hits that
// every time - the log used to say 「已重新縮排」 for a file whose layout was never
// delivered. So beautify records what it would claim and settleLayout() says it out loud
// once the winning candidate is known, or says the opposite. The line count is the number
// of lines the rewrite actually changed, not the length of the output.
//
// The pairing is the contract: every call site feeds its result straight into verified(),
// which consumes the record through settleLayout(), so a claim never outlives the pass that
// made it.
let pendingLayout = null;
let pendingCleanup = null;   // { text, stats } - same contract, set by claimCleanup()

function beautify(text, args) {
  if (args.noBeautify || !text.trim()) return text;
  let out;
  try { out = format(text); } catch { return text; }
  if (!out || out === text) return text;
  const same = equivcheck.conserved(text, out);
  if (!same.ok) {
    process.stderr.write(t('beautifyRefused', same.why, equivcheck.describe(same.diff)) + '\n');
    return text;
  }
  // splitLines, not `split('\n')`: a script whose lines end at a lone CR is ONE element to the
  // latter, so every line of the output compared against `undefined` and the console claimed the
  // pass had rewritten the whole file when it had only re-indented a few lines.
  const before = splitLines(text);
  const after = splitLines(out);
  let changed = 0;
  for (let i = 0; i < after.length; i++) if (after[i] !== before[i]) changed++;
  pendingLayout = { text: out, changed, tokens: same.tokens };
  return out;
}

// Called by verified() with the text that is really going out. Silence is only correct when
// no layout pass ran; if one did and lost, the user has to be told the file kept its input
// layout rather than left believing the opposite.
//
// The cleanup pass makes the same kind of claim - "N constants folded" describes edits, and
// edits the parse gate later took back are not in the user's file - so it settles here too.
// Returns whether the cleanup reached the delivered bytes, which is what a header line needs.
function settleLayout(chosen) {
  const p = pendingLayout;
  pendingLayout = null;
  if (!p) return;
  if (chosen === p.text) process.stderr.write(t('beautified', p.changed, p.tokens) + '\n');
  else process.stderr.write(t('layoutNotDelivered') + '\n');
}

function settle(chosen) {
  const q = pendingCleanup;
  const laid = pendingLayout && pendingLayout.text;
  pendingCleanup = null;
  let delivered = false;
  if (q && (chosen === q.text || chosen === laid)) {
    delivered = true;
    process.stderr.write(t('astcleanDone', q.stats.folded,
      q.stats.simplified + q.stats.semicolons, q.stats.deadRemoved, q.stats.unwrapped) + '\n');
  }
  settleLayout(chosen);
  return delivered;
}

// Park the cleanup claim instead of printing it: the winning candidate is not known yet.
// Returns true when the cleaned text is what the caller should hand on.
function claimCleanup(c) {
  if (!c || !c.stats || !c.stats.total) return false;
  pendingCleanup = { text: c.text, stats: c.stats };
  return true;
}

// Text-on-text rewrites (the cleanup passes) are the only place where one bad splice can
// turn a whole file into a syntax error, so nothing goes out the door until Luau itself has
// read it. Candidates are tried nicest-first and the header always says which one won.
// The gate is a real dependency, not a formality: when bin/luau-ast is missing the nicest
// candidate still ships, and that has to be said out loud rather than logged as a success.
// `encoding` is how this candidate set turns into bytes on the way out; the gate has to
// encode them the same way or it certifies a file the user never receives.
let gateMissingSaid = false;   // one warning per run: it is about this machine, not this file

function verified(cands, encoding) {
  const r = verifiedPick(cands, encoding);
  r.cleanupDelivered = settle(r.text);
  return r;
}

function verifiedPick(cands, encoding) {
  const r = verify.pick(cands, encoding);
  if (r.noVerifier) {
    if (!gateMissingSaid) {
      gateMissingSaid = true;
      process.stderr.write(t('verifySkipped') + '\n');
    }
    return r;
  }
  if (!r.error) return r;
  process.stderr.write(t(r.unparseableInput ? 'verifyBothBad' : 'verifyRevert', r.error) + '\n');
  return r;
}

function verifyNote(r) {
  if (!r) return '';
  if (r.noVerifier) return `-- ${t('hdrVerifySkipped')}\n`;
  if (!r.error) return '';
  return `-- ${t(r.unparseableInput ? 'hdrVerifyUnparseable' : 'hdrVerifyReverted', r.error)}\n`;
}

// Junk code is built to make a cleanup loop forever or balloon the file, so every cleanup
// call gets the same wall budget and the result is refused when it grew the text.
function cleanPass(src, args) {
  const c = astclean.clean(src, { deadlineMs: (args.staticBudget || 120) * 1000 });
  if (c.stats.stopped === 'budget') process.stderr.write(t('staticStopped', args.staticBudget || 120) + '\n');
  if (c.stats.stopped === 'bloat') process.stderr.write(t('staticBloat', c.stats.bloatDropped) + '\n');
  return c;
}

function stoppedNote(c, args) {
  if (!c || !c.stats || !c.stats.stopped) return '';
  return c.stats.stopped === 'budget'
    ? `-- ${t('hdrStaticStopped', args.staticBudget || 120)}\n`
    : `-- ${t('hdrStaticBloat', c.stats.bloatDropped)}\n`;
}

// ---- the in-place string fold (#235) ------------------------------------------------------------
// A string decoder the file provably computes gets its own call sites replaced by the literal they
// return, inside the text: the reader sees `game:HttpGet("https://…")` where the file had `D(1)`.
// src/remotefold.js refuses every call whose value the text does not pin - a pool name written
// anywhere else, a library the file overwrote, a byte that is not printable text, a spelling that
// would not parse - so `folded` and `notFolded` are counts of writes and refusals, and no program
// ran to produce them. The decoder stays in the file, so the script is still the same program.
// --no-static switches this off with the other passes that only read the text.
function stringFold(text, args) {
  if (args.noStatic) return null;
  try { return remotefold.foldIntoText(text); } catch { return null; }
}

// When the pass ran, say what it did - but only for the candidate the parse gate actually chose,
// the same contract #154/#156 set for layout and cleanup. In every folded candidate set the one
// text the fold did not write is the input itself, so that is what the choice is compared against.
function settleFold(sf, chosen, source) {
  if (!sf) return false;
  const landed = chosen !== source;
  process.stderr.write(t(landed ? 'stringFoldTable' : 'stringFoldKept',
    landed ? sf.stats.folded : 0, landed ? sf.stats.notFolded : 0,
    sf.stats.decoders, sf.stats.carriers) + '\n');
  return landed;
}

function stringFoldNote(sf, landed) {
  if (!sf || !landed) return '';
  return `-- ${t('hdrStringFold', sf.stats.folded, sf.stats.notFolded)}\n`;
}

// The obfuscator's variable names are gone for good, but a library alias is provable: the
// local is bound once to a standard library and never rebound anywhere in the file. The
// code keeps its one-letter names; the reader is told what they mean.
const ALIAS_MAX = 8;   // header lines the user actually reads

function aliasNote(text) {
  // The parser-backed proof resolves which declaration each use refers to, so a file that
  // reuses `P` deeper down still gets its outer `local P = math` reported. Without the
  // parser the text rule is all we have, and it stays silent on exactly those files.
  let groups = aliasProof.proof(text);
  if (groups === null) {
    groups = astclean.aliasMap(text).map((x) => ({ decl: `local ${x.alias} = ${x.lib}` }));
  }
  if (!groups.length) return '';
  const map = groups.slice(0, ALIAS_MAX).map((g) => g.decl).join('; ')
    + (groups.length > ALIAS_MAX ? ` (+${groups.length - ALIAS_MAX})` : '');
  process.stderr.write(t('aliasTable', map) + '\n');
  return `-- ${t('hdrAliases', map)}\n`;
}

// MoonVeil rebinds the same short names every few lines, so a file-wide alias is unprovable there -
// which is correct, and leaves the reader with nothing. What IS provable one site at a time is what
// each of its binding tables swallowed, because the library read that feeds it is in scope at that
// statement. The note therefore reports counts per library and says plainly that the *letter* is not
// an alias; only that expression at that site is. Silent unless the ladder shape is present, and
// silent when the parser is missing (the same no-claim rule as above, with no text fallback: a token
// scan cannot tell which of the repeated `b`s a given site read).
function ladderNote(text) {
  const r = aliasProof.ladders(text);
  if (!r || !r.named.length) return '';
  const libs = r.named.slice(0, ALIAS_MAX).map((x) => `${x.lib}${x.count > 1 ? `×${x.count}` : ''}`).join(', ')
    + (r.named.length > ALIAS_MAX ? ` (+${r.named.length - ALIAS_MAX})` : '');
  process.stderr.write(t('ladderTable', libs, r.named.reduce((a, x) => a + x.count, 0), r.total) + '\n');
  return `-- ${t('hdrLadders', libs, r.named.reduce((a, x) => a + x.count, 0), r.total)}\n`;
}

// A program can be completed outside the file it starts in: the script fetches text over the
// network at run time and hands it to loadstring/load. What is claimed is only what the text shows
// (src/remotefold.js), and the shape says nothing about who protected it - a plain script that
// loads its modules from a public URL matches the same three ingredients, which is exactly why no
// host name is consulted anywhere. Nothing is fetched here: the addresses are printed and the user
// decides. Secret-looking query parameters are masked on the way out, the same rule the dispatcher
// applies to a link it echoes, because a delivered header is a file that gets screenshotted.
const REMOTE_URLS = 6;      // header lines the user actually reads
const REMOTE_STRINGS = 12;

// null when the analysis cannot finish: no analysis, no claim.
function remoteFacts(text) {
  try { return remotefold.analyze(text); } catch { return null; }
}

// Which of the four true things about the fold this file is: it exposed an address, it exposed
// none because every folded address was already plaintext, it held no address, or there was no
// pool at all. Picking one of these is the whole difference between a claim and a boast, so the
// branch is a fact about the returned counts and nothing else.
function remoteFoldNote(r) {
  if (r.newUrls.length) return t('hdrFoldNew', r.newUrls.length, r.pools.length, r.decodedStrings);
  if (r.decodedUrls.length) return t('hdrFoldDup', r.pools.length, r.decodedStrings);
  if (r.pools.length) return t('hdrFoldNoAddr', r.pools.length, r.decodedStrings);
  return t('hdrFoldNone');
}

// Roles are a claim about which address the file itself sends into a string-executing call, so they
// ride on `proven` and nowhere else. `executed` empty is its own honest answer: the edge is provable,
// the address that walks it is not.
function remoteRoleNote(r) {
  if (r.level !== 'proven') return '';
  const tag = (u) => `「${remotefold.displayUrl(u)}」`;
  const cut = (list) => list.slice(0, REMOTE_URLS).map(tag).join(' ')
    + (list.length > REMOTE_URLS ? ` (+${list.length - REMOTE_URLS})` : '');
  const exec = r.executed || [];
  // Two sets the file itself puts its addresses in, each printed with its own count and its own
  // list: an address can be in three of them at once (measured on one real loader that both posts
  // to and executes the same address), so no line here may subtract from or add to another.
  const lines = [];
  const sent = r.sentUrls || [];
  const prefixed = r.prefixedUrls || [];
  if (!exec.length) lines.push(t('hdrRoleNone'));
  else {
    const other = r.urls.filter((u) => !exec.includes(u));
    lines.push(other.length
      ? t('hdrRemoteRoles', cut(exec), exec.length, cut(other), other.length)
      : t('hdrRemoteRolesAll', cut(exec), exec.length));
    const mut = (r.executedMutated || []).filter((u) => exec.includes(u));
    if (mut.length) lines.push(t('hdrRoleMutated', cut(mut), mut.length));
  }
  if (sent.length) lines.push(t('hdrRoleSent', cut(sent), sent.length));
  if (prefixed.length) lines.push(t('hdrRolePrefixed', cut(prefixed), prefixed.length));
  if (exec.length) lines.push(t('hdrRemoteBehaviour', exec.length));
  return lines.map((line) => `-- ${line}\n`).join('');
}

function remoteNote(text, facts) {
  const r = facts === undefined ? remoteFacts(text) : facts;
  if (!r || !r.level) return '';
  const urls = r.urls.slice(0, REMOTE_URLS).map((u) => `「${remotefold.displayUrl(u)}」`).join(' ')
    + (r.urls.length > REMOTE_URLS ? ` (+${r.urls.length - REMOTE_URLS})` : '');
  const strings = [];
  for (const p of r.pools) for (const s of p.strings) strings.push(remotefold.show(s.value));
  const list = strings.slice(0, REMOTE_STRINGS).map((s) => `「${s}」`).join(' ');
  const more = strings.length > REMOTE_STRINGS ? ` (+${strings.length - REMOTE_STRINGS})` : '';
  process.stderr.write(t('remoteTable', r.level, r.urls.length, r.newUrls.length, r.pools.length, r.decodedStrings) + '\n');
  if (r.level === 'proven') {
    process.stderr.write(t('roleTable', r.executed.length, r.urls.length, (r.executedMutated || []).length) + '\n');
    const nSent = (r.sentUrls || []).length, nPref = (r.prefixedUrls || []).length;
    if (nSent || nPref) process.stderr.write(t('roleDetail', nSent, nPref) + '\n');
  }
  const body = r.level === 'proven'
    ? t('hdrRemoteProven', r.via, urls, r.urls.length, remoteFoldNote(r))
    : t('hdrRemoteNamed', urls, r.urls.length, r.fetchApis.join(', '), r.execCalls);
  // the verdict first: it names the pools, and an empty pool list is not a claim about strings
  return `-- ${body}\n` + remoteRoleNote(r) + (strings.length ? `-- ${t('hdrRemoteStrings', list, more)}\n` : '');
}

// 'fully resolved' is a claim about the program, and a program whose rest arrives over the network
// at run time is not fully in hand. Only the provable edge demotes a status: at `named` the fetch
// itself is unproven, so ordinary code that merely has a URL and a loadstring in it keeps its word.
function remoteStatus(statusWord, facts) {
  return facts && facts.level === 'proven' && statusWord === status.FULLY ? status.PARTIAL : statusWord;
}

// The same cap from the other side: when the bytes this step was handed come out of a static lift
// that cannot show its own result is complete (Tool.unproven_lift), "no shell survives in this file"
// is still only about what is left, not about what came back. Statements the earlier lift dropped
// are not in the file and never will be, so no finding of THIS step can put them back.
// Not a re-measurement - this program has no way to count what another program never wrote down.
function liftCapStatus(statusWord, unproven) {
  if (statusWord !== status.FULLY) return statusWord;
  return (unproven || missingEnginesClaimed()) ? status.PARTIAL : statusWord;
}

// A MoonVeil carrier hides its program outside Lua text: two of the carrier's own methods turn one
// long literal back into the bytes its VM runs. src/mvcontainer.js calls those two methods - roles
// derived by behaviour, never by letter - in stock `bin/luau.exe`, with the carrier's bootstrap
// method excluded by name, so the loader never starts, nothing is fetched, and no `game` is needed.
// What is reported is the payload's size and the text constants readable out of it; the instruction
// stream is NOT restored (2.0.23 re-encodes its ISA and nothing here devirtualizes it), which is
// what the header says in the user's language.
// This is the one analysis in this file that executes code from the input, so `--static-only` - the
// user's instruction that this run executes nothing - skips it entirely.
// The claim is about the file this run was *handed*, which is not always the file it delivers: on
// the trace route the body below is a behaviour trace of the carrier, not the carrier. So the facts
// are computed once, from this run's input, and threaded into whichever header the route writes -
// re-reading the delivered text would describe an intermediate and run the carrier's decoders twice.
function mvFacts(text, args) {
  if (args && args.staticOnly) {
    // Refusing the analysis is not the whole answer: the shape is read from the file's bytes without
    // calling anything, so a static-only run can still say that a carrier is sitting in front of it
    // and was left closed by the user's own switch. Silent would be the #143 failure again - a mode
    // that chose to do nothing, reporting nothing at all.
    if (mvcontainer.shape(text)) process.stderr.write(t('mvStaticClosed') + '\n');
    return null;
  }
  try { return mvcontainer.recover(text); } catch { return null; }
}

const MV_WHY = {
  shape: 'mvWhyShape', blob: 'mvWhyBlob', roles: 'mvWhyRoles', timeout: 'mvWhyTimeout',
  crash: 'mvWhyCrash', length: 'mvWhyLength', hex: 'mvWhyHex', 'no-luau': 'mvWhyNoLuau',
  size: 'mvWhySize',
};
const MV_OFFSET_WIDTH = 5;   // 4 MB of payload is 0x400000, five digits plus the 0x

function mvNote(mv) {
  if (!mv) return '';
  if (!mv.ok) {
    // an unmapped reason is a refusal this wording cannot describe, so it stays unprinted rather
    // than being given a cause the run did not hit
    const key = MV_WHY[mv.reason];
    if (!key) return '';
    const why = t(key);
    process.stderr.write(t('mvRefusedTable', why) + '\n');
    return `-- ${t('hdrMvRefused', why)}\n`;
  }
  process.stderr.write(t('mvTable', mv.k1, mv.k2, mv.size, mv.md5, mv.kept) + '\n');
  const more = mv.listTotal > mv.listed.length ? ` (+${mv.listTotal - mv.listed.length})` : '';
  const lines = [t('hdrMvContainer', mv.k1, mv.k2, mv.entry, mv.size, mv.md5)];
  if (mv.listed.length) lines.push(t('hdrMvStrings', mv.kept, mv.distinct, mv.listed.length, more));
  lines.push(t('hdrMvFraming'));
  if (mv.masked) lines.push(t('hdrMvMasked', mv.masked));
  const out = lines.map((line) => `-- ${line}\n`).join('');
  if (!mv.listed.length) return out;
  // The list itself: `--   ` lines are already part of the report block this project strips on a
  // re-drop (src/ownreport.js EXTRA_LINES), so 219 payload strings cannot become 219 lines of
  // permanent header on the next run.
  return out + `-- ${t('hdrMvListHeader')}\n` + mv.listed.map((r) =>
    `--   0x${r.off.toString(16).toUpperCase().padStart(MV_OFFSET_WIDTH, '0')}  ${r.len}  ${r.shown}\n`).join('');
}

// Last honest deliverable when the behaviour trace produced nothing: the input
// itself with its constant noise folded and its layout readable. The header states
// which pass ran, what it changed, and that the obfuscation itself is still in there.
// `pre` is a fold already computed by the caller (the pass-through route decides it before it
// knows which route the file takes); recomputing it here would be the same work twice.
// `mv` is the carrier finding already computed for this run's input, for the same reason: null
// there is an answer (no carrier, or --static-only), not a missing value.
function staticFallback(source, final, label, args, reasonKey, pre, mv) {
  const sf = pre === undefined ? stringFold(source, args) : pre;
  let text = sf ? sf.text : source, folded = null;
  if (!args.noAstclean) {
    const c = cleanPass(text, args);
    if (c.stats.total) { folded = { text: c.text, stats: { folded: c.stats.folded, simplified: c.stats.simplified, deadRemoved: c.stats.deadRemoved, unwrapped: c.stats.unwrapped }, stopped: stoppedNote(c, args) }; text = c.text; }
  }
  const pretty = beautify(text, args);
  const v = verified([
    { text: pretty, label: 'cleanup + layout' },
    ...(folded && folded.text !== pretty ? [{ text: folded.text, label: 'cleanup' }] : []),
    ...(sf && (!folded || folded.text !== sf.text) ? [{ text: sf.text, label: 'pool fold' }] : []),
    { text: source, label: 'original input' },
  ], 'latin1');
  text = v.text;
  const foldLanded = settleFold(sf, text, source);
  const stats = text === source ? null : folded && folded.stats;
  const statusWord = stats || foldLanded ? 'PARTIALLY_RESOLVED' : 'UNRESOLVED';
  // The pass line names only what reached the delivered bytes - the rule #154/#156 set for the
  // cleanup counts. A file whose fold the parse gate took back used to read `static pass: astclean`
  // with nothing edited at all, and the fold route brings a lot of files here that used to leave
  // through the pass-through branch, where no such line existed.
  const passName = [foldLanded ? 'pool fold' : '', stats ? 'astclean' : ''].filter(Boolean).join(' + ');
  const passLine = passName
    ? `-- ${t('hdrStaticPass')}: ${passName}${stats ? ` (${t('hdrStats')}: ${JSON.stringify(stats)})` : ''}`
    : '';
  const header = [
    `-- Devirtualization status: ${statusWord} (${t(statusWord)})`,
    `-- ${t('hdrObf')}: ${label}`,
    passLine,
    stringFoldNote(sf, foldLanded),
    verifyNote(v),
    aliasNote(text),
    ladderNote(text),
    remoteNote(text),
    mvNote(mv),
    stats ? folded.stopped : '',
    `-- ${t(reasonKey)}`,
    '',
  ].map((l) => String(l).replace(/\n+$/, '')).filter((l) => l !== '').join('\n') + '\n';
  // header is UTF-8 text; the body keeps the script's original bytes (latin1)
  fs.writeFileSync(final, shebang.order(Buffer.from(header, 'utf8'), Buffer.from(text, 'latin1')));
  STATUS_COUNTS[statusWord]++;
  process.stderr.write(t('result', final, t(statusWord)) + '\n');
  return final;
}

// The most common input a drag-and-drop user feeds this tool is a script that is not
// obfuscated at all. It used to be executed in the sandbox anyway, and what came back was
// the behaviour trace: the statements that produced values, with function definitions and a
// chunk's own `return M` - a module's whole public API - dropped, stamped FULLY_RESOLVED.
// luau-ast cannot catch that (`print(3)` parses), so the only defence is not to run the
// file when none of the three independent detectors found anything to lift. The beautifier
// is the one edit kept: equivcheck proves its token stream is the input's.
// In a chained run the dispatcher hands a step the file an *earlier* step produced, so this
// route's "nothing was detected in your input" sentence would be about bytes the user never
// dropped in. Measured 2026-10-09 on Ironveil's sample: the engine's 16,768-byte output went
// through main_launcher, which delivered 18,212 bytes claiming 「下面這份就是原始輸入本身」 while
// the user's file on disk is 123,142 bytes. The dispatcher names that step with DEOB_LIFTED_BY
// (an engine key, `ironveil`). A delivered header is a claim about the user's file, so an
// unexpected value is dropped, not echoed.
function liftedBy() {
  const v = String(process.env.DEOB_LIFTED_BY || '');
  return /^[A-Za-z0-9_.-]{1,32}$/.test(v) ? v : '';
}

// #285: the dispatcher's word for "the step that handed me this file is a static lift nobody
// could prove complete". It is a cap on what this route may claim, not a re-measurement - we
// have no way to count statements an external program never wrote down. Measured 2026-10-13:
// leakd_prom delivered 243 bytes of a 10-statement program (its own `statements=5`) with an
// empty warning list, and main_launcher, finding no shell left in those bytes, stamped the
// result 完全還原 and the plan's last step was skipped as unnecessary.
function liftedUnproven() {
  const v = String(process.env.DEOB_LIFT_UNPROVEN || '');
  return /^[A-Za-z0-9_.-]{1,32}$/.test(v) ? v : '';
}

// The dispatcher's word for "a reader this file's own plan names never got registered on this
// machine" (see auto-decompile.py::absent_readers). Measured 2026-11-06 on the defect p689 §7.1
// handed over: the same 1,602,043 B Lua 5.1 chunk delivered 2,081,849 B here, where Java exists,
// and 1,753,537 B with `unluac` absent from the chain - and the SMALLER file carried
// `Devirtualization status: FULLY_RESOLVED`, because nothing downstream can tell an engine that
// never started from one that ran and found nothing. Like liftedUnproven() this is a cap on what
// the route may claim, not a re-measurement: we cannot count what an engine that was not run
// would have produced. The list is the engine keys only - a comma-separated allow-list of the
// same shape as #285's marker, so a stranger's filename can never be written into the header.
function missingEngines() {
  return String(process.env.DEOB_ENGINES_MISSING || '')
    .split(',').map((s) => s.trim())
    .filter((s) => /^[A-Za-z0-9_.-]{1,32}$/.test(s));
}

// Whether the dispatcher said anything at all. The cap follows the FACT, the names follow the
// filter (measured 2026-11-06, second review round Q9: with the old rule a value over 32 chars or
// holding a slash was dropped by the filter and the delivery went back to saying FULLY_RESOLVED
// while the console two lines up had already told the user a reader never started). An unnamed
// reader is still a reader that never started; it just cannot be printed.
function missingEnginesClaimed() {
  return String(process.env.DEOB_ENGINES_MISSING || '').trim().length > 0;
}

const MISSING_SHOWN = 8;   // same bound status.header() puts on `assumed`: the sentence is a
                           // summary, not a place to dump an environment variable of any length

// Which line of the header carries that finding to the user. ownreport recognises it because
// `prefixes()` derives every `-- <label>:` from the `hdr*` messages in both languages
// (tests/status.test.js walks that table and fails on a header line it cannot classify), so the
// sentence cannot be read back as a leftover shell. It is deliberately NOT also listed in
// signatures.json -> scan.own_header_lines: measured 2026-11-06 on the real delivery this cap
// writes (scratch/p690_ownheader_probe.log), both detector layers answer `no protection detected`
// identically with and without those two entries - and a shape that can never fire is an
// unmeasured claim about the detector, which is exactly what #296 threw back out of that table.
function liftCapNote(unproven) {
  let out = unproven ? `-- ${t('hdrLiftUnproven', unproven)}\n` : '';
  const missing = missingEngines();
  if (missing.length) {
    const shown = missing.slice(0, MISSING_SHOWN).join(', ');
    const rest = missing.length > MISSING_SHOWN ? ` (+${missing.length - MISSING_SHOWN} more)` : '';
    out += `-- ${t('hdrEnginesMissing', shown + rest)}\n`;
  } else if (missingEnginesClaimed()) {
    // capped but unnamed: the fact still belongs in the file the user keeps, otherwise the
    // status line says 部分還原 and nothing in the file says why
    out += `-- ${t('hdrEnginesMissing', t('hdrEnginesUnnamed'))}\n`;
  }
  return out;
}

function alreadyClean(source, final, args, brand, lifted, mv, unproven) {
  const self = lifted && !args.noAstclean && !args.noStatic
    ? astclean.selfAssignmentPass(source, { deadlineMs: (args.staticBudget || 120) * 1000 }) : null;
  const cleanedCount = self && self.stats.simplified || 0;
  const cleaned = cleanedCount ? self.text : source;
  if (cleanedCount) claimCleanup({ text: cleaned, stats: { folded: 0, simplified: cleanedCount,
    semicolons: 0, deadRemoved: 0, unwrapped: 0, total: cleanedCount } });
  const pretty = beautify(cleaned, args);
  const v = verified([
    { text: pretty, label: 'layout' },
    ...(pretty !== cleaned ? [{ text: cleaned, label: 'local self-assignment cleanup' }] : []),
    ...(cleaned !== source ? [{ text: source, label: 'original input' }] : []),
  ], 'latin1');
  const text = v.text;
  const cls = status.classify(text, {});
  // An input Luau itself refuses to parse is not a resolved file either way.
  let statusWord = cls.status === status.FULLY && v.unparseableInput ? status.PARTIAL : cls.status;
  // A brand the shared signature table can name is not "nothing to lift", even on this
  // route: the file says who protected it, and this folder just has no engine for that name.
  // Measured 2026-10-09 on an Obscura artifact, whose own `-- Obscura [6808c64474781681]`
  // line was delivered under a header claiming 完全還原 and 「沒有偵測到任何保護」. The bytes
  // stay as they are - naming a brand is no reason to run a stranger's script - but the
  // claim goes.
  if (brand && statusWord === status.FULLY) statusWord = status.UNRESOLVED;
  // The same no-claim rule one step further: a file that finishes its program with code fetched at
  // run time is not fully in hand either, and the ordinary 「沒有偵測到任何保護」 sentence would then
  // be read as 「這裡就是全部」. Only the provable edge changes the wording (see remoteStatus).
  const rf = remoteFacts(text);
  statusWord = remoteStatus(statusWord, rf);
  statusWord = liftCapStatus(statusWord, unproven);
  const st = { status: statusWord, report: cls.report };
  // Two different files can come out of this route, and the header has to say which. When the
  // parse gate refuses the layout the delivered bytes ARE the input, untouched, so the
  // "layout tidied" sentence would contradict the console line printed moments before it.
  const laidOut = pretty !== cleaned && v.text === pretty;
  const provenanceHeader = lifted && v.cleanupDelivered
    ? t('hdrAlreadyCleanLiftedCleaned', lifted, cleanedCount, laidOut)
    : t(!text.trim() ? 'hdrEmptyFile' : brand ? 'hdrBrandKept'
      : lifted ? 'hdrAlreadyCleanLifted' : rf && rf.level === 'proven' ? 'hdrAlreadyCleanRemote'
        : laidOut ? 'hdrAlreadyClean' : 'hdrAlreadyCleanAsIs',
      brand || lifted || '', laidOut);
  // Three different files can come out of this route, and the header has to say which: an
  // empty file, a file a brand names, or a pass-through that may or may not have been laid
  // out, and may or may not be the bytes the user handed us.
  const header = status.header(st) + verifyNote(v)
    + `-- ${provenanceHeader}\n`
    + liftCapNote(unproven)
    + remoteNote(text, rf)
    + mvNote(mv);
  // header is UTF-8 text; the body keeps the script's original bytes (latin1)
  fs.writeFileSync(final, shebang.order(Buffer.from(header, 'utf8'), Buffer.from(text, 'latin1')));
  STATUS_COUNTS[st.status]++;
  process.stderr.write(t('result', final, t(st.status)) + '\n');
  return final;
}

function parseArgs(argv) {
  const args = {
    inputs: [],
    output: null,
    detect: false,
    noDevirt: false,
    staticOnly: false,
    allowExecute: false,
    noAstclean: false,
    noBeautify: false,
    noStatic: false,
    configPath: null,
    noHooks: false,
    noFold: false,
    debug: false,
    strict: false,
    lang: null,
    engine: null,
    key: null,
    strings: false,
    keepHarness: false,
    keepPreamble: false,
    timeout: 90,
    budget: 30,
    jobs: 1,
    maxRuns: 12,
    devirtRounds: 200,
    devirtTimeout: 600,
    staticBudget: 120,
    executor: 'Wave',
    inputText: null,
    _explicit: new Set(),
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--detect') { args.detect = true; }
    else if (a === '--no-devirt') { args.noDevirt = true; }
    else if (a === '--static-only') { args.staticOnly = true; }
    else if (a === '--allow-execute') { args.allowExecute = true; }
    else if (a === '--no-astclean') { args.noAstclean = true; }
    else if (a === '--no-beautify') { args.noBeautify = true; }
    else if (a === '--no-static') { args.noStatic = true; }
    else if (a === '--config') { args.configPath = argv[++i]; }
    else if (a === '--no-hooks') { args.noHooks = true; }
    else if (a === '--no-fold') { args.noFold = true; }
    else if (a === '--debug') { args.debug = true; }
    else if (a === '--strict') { args.strict = true; }
    else if (a === '--lang') { args.lang = argv[++i]; }
    else if (a === '--engine') { args.engine = argv[++i]; }
    else if (a === '--key') { args.key = argv[++i]; }
    else if (a === '--strings') { args.strings = true; }
    else if (a === '--keep-harness') { args.keepHarness = true; }
    else if (a === '--keep-preamble') { args.keepPreamble = true; }
    else if (a === '-o' || a === '--output') { args.output = argv[++i]; }
    else if (a === '--timeout') { args.timeout = parseInt(argv[++i], 10); args._explicit.add('timeout'); }
    else if (a === '--budget') { args.budget = parseInt(argv[++i], 10); args._explicit.add('budget'); }
    else if (a === '--max-runs') { args.maxRuns = parseInt(argv[++i], 10); args._explicit.add('maxRuns'); }
    else if (a === '--jobs') { args.jobs = parseInt(argv[++i], 10); args._explicit.add('jobs'); }
    else if (a === '--devirt-rounds') { args.devirtRounds = parseInt(argv[++i], 10); args._explicit.add('devirtRounds'); }
    else if (a === '--devirt-timeout') { args.devirtTimeout = parseInt(argv[++i], 10); args._explicit.add('devirtTimeout'); }
    else if (a === '--static-budget') { args.staticBudget = parseInt(argv[++i], 10); args._explicit.add('staticBudget'); }
    else if (a === '--executor') { args.executor = argv[++i]; }
    else if (a === '--input-text') { args.inputText = argv[++i]; }
    else if (!a.startsWith('-')) { args.inputs.push(a); }
  }

  return args;
}

function validateArgs(args) {
  const limits = [
    ['--timeout', 'timeout', 1, 3600],
    ['--budget', 'budget', 1, 3600],
    ['--jobs', 'jobs', 1, 64],
    ['--max-runs', 'maxRuns', 1, 1000],
    ['--devirt-rounds', 'devirtRounds', 1, 10000],
    ['--devirt-timeout', 'devirtTimeout', 1, 7200],
    ['--static-budget', 'staticBudget', 1, 3600],
  ];
  for (const [flag, key, min, max] of limits) {
    if (!Number.isInteger(args[key]) || args[key] < min || args[key] > max) return t('invalidNumber', flag, min, max);
  }
  return null;
}

class Job {
  constructor(inputPath, source, args, tracePath, debug, obfuscator = '') {
    this.input = inputPath;
    this.source = source;
    this.sourcePath = inputPath;
    this.args = args;
    this.tracePath = tracePath;
    this.debug = debug;
    this.obfuscator = obfuscator;
  }

  creditHeader() {
    return '';
  }

  get base() {
    return this.tracePath.replace(/\.(deobf\.luau|luau)$/, '');
  }

  path(suffix) {
    return this.base + suffix;
  }

  wrote(p) {
    if (this.debug) process.stderr.write(`[+] wrote ${p}\n`);
  }

  write(p, text, encoding = 'utf8') {
    fs.writeFileSync(p, text, { encoding });
    this.wrote(p);
    return p;
  }

  get outdir() {
    return path.dirname(path.resolve(this.tracePath));
  }
}

function collectInputFiles(rawPaths) {
  const files = [];
  const seen = new Set();

  for (const raw of rawPaths) {
    const abs = path.resolve(raw);
    if (!fs.existsSync(abs)) {
      process.stderr.write(t('notFound', raw) + '\n');
      continue;
    }
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      const entries = fs.readdirSync(abs, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile() && SUPPORTED_EXTENSIONS.includes(path.extname(entry.name).toLowerCase())) {
          const filePath = path.join(abs, entry.name);
          if (!seen.has(filePath)) {
            seen.add(filePath);
            files.push(filePath);
          }
        }
      }
    } else if (stat.isFile()) {
      const ext = path.extname(abs).toLowerCase();
      if (!SUPPORTED_EXTENSIONS.includes(ext)) {
        process.stderr.write(t('badExt', raw, SUPPORTED_EXTENSIONS.join(', ')) + '\n');
        continue;
      }
      if (!seen.has(abs)) {
        seen.add(abs);
        files.push(abs);
      }
    }
  }

  return files;
}

// One detection pass per file, shared by the `--detect` line and the real run so the two
// can never answer differently about the same script. `clean` is the verdict behind the
// pass-through in alreadyClean(): the Luraph signatures, every engine's own token and the
// protection-feature fingerprint all came back empty. That is not an "unknown obfuscator",
// it is a script with nothing in it to lift.
const NO_PROTECTION = 'no protection detected';

function detectFacts(source) {
  const bc = bytecode.classify(source);
  const { plugin, confidence } = detectModule.detect(source);
  // the same result is reused by the run below: scanning a multi-megabyte script twice
  // bought nothing.
  const fp = !bc && plugin.name === 'generic' ? fingerprint.fingerprint(source) : null;
  const matches = engines.detectAll(engines.load(), source);
  // `soft` features (getfenv/debug, loadstring) describe which API a script calls, not
  // whether anything was hidden: sample/BloxFruit.lua is a readable 191 KB game script whose
  // only features were those two, and treating them as proof of obfuscation sent it to the
  // sandbox, which handed back 734 of its 6,764 lines.
  const hard = fp ? fp.features.filter((x) => !x.soft) : [];
  const clean = !bc && confidence === 0 && !!fp && !fp.known && !fp.staticDecoder
    && !hard.length && !matches.length;
  // `brand` is the shared signature table's own answer about this text. It is deliberately
  // NOT part of `clean`: naming a brand is not a reason to run a stranger's script, and a
  // row like `hercules` also fires on that protector's own readable source. It is a reason
  // not to claim the opposite - see alreadyClean().
  return { bc, plugin, confidence, fp, matches, clean, brand: detectModule.brandNamed(source) };
}

// The detector's own sentence about this build's capability. When it can name the protection but
// says there is no engine for it here, nothing in this run could lift that layer - by the tool's
// own claim, not by inference. It is the same string the console prints, so the verdict and the
// header cannot drift apart.
function noEngineHere(label) {
  return new RegExp(`\\(${detectModule.NO_ENGINE_HERE}\\)$`).test(String(label || ''));
}

// One way to turn a file's bytes into the text this whole pipeline works in, shared by a real
// run and by `--detect` so the two can never disagree about the same script. The pipeline
// holds a latin1 view of the bytes, so anything it is handed has to be UTF-8 (or plain ASCII)
// first:
//  - "UTF-8 with BOM" (Notepad) puts three invisible bytes in front. Luau reads them as U+FEFF
//    and fails the *whole* file, so every engine got a script it could not compile and a fine
//    file was reported 未還原 with nothing lifted.
//  - "Unicode" / "Unicode big endian" is UTF-16: every ASCII letter is two bytes with a NUL
//    beside it. No signature matched, no engine saw its own token, and what reached the user
//    was that noise with a "Luau cannot parse" note on it. The mark says which way round the
//    pairs are, so the text is converted here, once, at the only place bytes become text.
function decodeSource(absInput) {
  const raw = fs.readFileSync(absInput, 'latin1');
  if (raw.charCodeAt(0) === 0xef && raw.charCodeAt(1) === 0xbb && raw.charCodeAt(2) === 0xbf) {
    return { source: raw.slice(3), hadBom: true, utf16: null };
  }
  const le = raw.charCodeAt(0) === 0xff && raw.charCodeAt(1) === 0xfe;
  const be = raw.charCodeAt(0) === 0xfe && raw.charCodeAt(1) === 0xff;
  if (!le && !be) return { source: raw, hadBom: false, utf16: null };
  const body = Buffer.from(raw.slice(2), 'latin1');
  // A UTF-16 text is whole code units: an odd number of bytes is a file that lost half a
  // character, and dropping that byte to make the decode succeed would rewrite the user's
  // script on a guess. Same answer as [11]'s stage_bytes, which refuses it too.
  if (body.length % 2) return { source: raw, hadBom: false, utf16: null };
  if (be) body.swap16();
  const text = body.toString('utf16le');
  const utf8 = Buffer.from(text, 'utf8');
  // A stray NUL is not a character any Lua source contains, and a code unit that does not
  // survive the UTF-8 round trip (an unpaired surrogate, left by a truncated or binary file)
  // would ship as a replacement character the user never wrote. Both mean the mark was lying:
  // keep the original bytes and let the parse gate say what the file really is.
  if (/\u0000/.test(text) || utf8.toString('utf8') !== text)
    return { source: raw, hadBom: false, utf16: null };
  return { source: utf8.toString('latin1'), hadBom: false, utf16: le ? 'LE' : 'BE' };
}

// What a user re-drops most often is the file this tool already handed back. Every writer here
// prepends a `-- Devirtualization status:` report, and the report from the previous pass was
// still sitting at the top of the body, so each run added one more: ten runs, ten contradictory
// headers - while the desktop copy and the dispatcher's status reader only look at the newest one.
// Stripping happens here, at the single place bytes become text, so a run and `--detect` still
// see the same body, and every later comparison (equivcheck's token stream included) is made
// between two texts derived the same way. src/ownreport.js documents what it refuses to touch.
function readSource(absInput) {
  const out = decodeSource(absInput);
  const { text, dropped } = ownreport.strip(out.source);
  if (dropped) return { ...out, source: text, reportLines: dropped };
  return out;
}

// Where this run's delivery actually goes: src/delivery.js leaves an existing file alone unless
// this run is allowed to replace it, and the two reasons it may not need two different sentences.
function keptSentence(was, now, why) {
  return t(why === 'corridor' ? 'keptSampleTarget' : 'keptForeignTarget', was, now);
}

function reserveDelivery(dest) {
  return delivery.reserve(dest, (was, now, why) => process.stderr.write(keptSentence(was, now, why) + '\n'));
}

async function processFile(absInput, args) {
  const { source, hadBom, utf16, reportLines } = readSource(absInput);
  if (hadBom) process.stderr.write(t('bomStripped') + '\n');
  if (utf16) process.stderr.write(t('utf16Transcoded', utf16) + '\n');
  if (reportLines) process.stderr.write(t('prevReportReplaced', reportLines) + '\n');
  const facts = detectFacts(source);
  const { bc, plugin, confidence, fp, matches: hybridMatches } = facts;
  // A forced engine or --static-only is an instruction from the user, not a detection
  // result, so either one keeps the file off the pass-through even when nothing was found.
  const cleanInput = facts.clean && !args.engine && !args.staticOnly;
  // Read once for the whole run: both routes below can end up claiming 完全還原 over these bytes
  // (the pass-through and the engine route), and a value read twice could disagree between them.
  const unproven = liftedUnproven();

  // `--detect` never reaches here: main() answers it from detectFacts() and exits, so the
  // line below is the only report a run produces.

  const shownLabel = bc ? bc.label : (fp && fp.known ? fp.label : plugin.label);
  // The newline belongs to the write, not to one branch: `a ? b : c + '\n'` binds the
  // concatenation to the false branch, so the pass-through line used to run straight into the
  // next log line - the first two lines a drag-and-drop user ever sees were one line.
  // The brand row is checked before the pass-through sentence is allowed to say 「no
  // protection detected»: our own table can name the protector while no engine here lifts it,
  // and then that line would be a claim about the user's file the file itself contradicts.
  process.stderr.write((cleanInput
    ? (facts.brand ? t('brandNoEngine', facts.brand) : t('noProtection'))
    : t('detected', shownLabel, (bc || (fp && fp.known) ? 1 : confidence).toFixed(2))) + '\n');
  if (bc) process.stderr.write(t('bytecodeDetected', bc.label) + '\n');
  if (hybridMatches.length > 1) process.stderr.write(t('hybrid', hybridMatches.length) + '\n');

  const outdir = path.join(path.dirname(absInput), 'output');
  fs.mkdirSync(outdir, { recursive: true });

  const tracename = path.basename(absInput).replace(/(\.luau?|\.txt)?$/, '.deobf.luau');
  const os = require('os');
  const workdir = args.debug ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'deobf_node_'));

  const final = reserveDelivery((args.output && args.inputs.length === 1)
    ? args.output
    : path.join(outdir, path.basename(absInput)));
  // --debug keeps its side files (.src.lua, .strings.txt, .rawtrace.txt) next to the input by
  // design, and those names are not reserved here; the delivery itself is, in both modes.
  const tracePath = args.debug
    ? (args.output ? final : path.join(outdir, tracename))
    : path.join(workdir, tracename);

  fs.mkdirSync(path.dirname(path.resolve(final)), { recursive: true });

  try {
    const fixed = bc ? source : detectModule.restoreHeaderNewline(source);
    let jobSource = source;
    let sourcePath = absInput;

    // Engines and the devirtualizer are handed a *path*, so cleaned text only reaches them
    // once it is a file. The user's own file is never rewritten - the copy goes in the
    // private workdir. A transcoded or BOM-stripped script needs that copy even when the text
    // itself was not changed, because the bytes on disk are still the ones Luau refuses.
    if (fixed !== source || hadBom || utf16) {
      if (fixed !== source) process.stderr.write(t('headerSplit') + '\n');
      jobSource = fixed;
      sourcePath = path.join(workdir || outdir, path.basename(absInput) + '.src.lua');
      fs.writeFileSync(sourcePath, fixed, 'latin1');
    }

    if (plugin.name === 'luraph_v15') {
      // v15.2: rewrite two-level closure makers into the v15.0 shape before the
      // driver maps dispatchers. Exit 3 means this is not a v15.2 maker shape.
      const { execFileSync } = require('child_process');
      const { getPythonBin } = require('./src/pyenv');
      const normPath = path.join(workdir || outdir, path.basename(absInput) + '.norm.lua');
      try {
        execFileSync(getPythonBin(), ['-I', path.join(__dirname, 'core', 'obfuscators', 'luraph_v15', 'normalize152.py'),
          sourcePath, normPath], { stdio: ['ignore', 'ignore', 'inherit'] });
        jobSource = fs.readFileSync(normPath, 'latin1');
        sourcePath = normPath;
      } catch (e) {
        if (e.status !== 3) process.stderr.write(`[!] normalize152 failed: ${e.message}\n`);
      }
    }

    const job = new Job(absInput, jobSource, args, tracePath, args.debug, plugin.label);
    job.sourcePath = sourcePath;
    // Decided once, from the bytes this run holds, before any route picks a deliverable: the
    // carrier note is a finding about the input, and every route below prints the same answer.
    const mv = mvFacts(jobSource, args);

    // Nothing was found that this folder can lift, so this is the pass-through: decided
    // before the sandbox, before any engine, and before the devirtualization budget line
    // below, which would promise rounds this run is not going to run. A brand the table
    // names still belongs on this route - naming a protector is no reason to execute its
    // file - but it is not a reason to call the file unprotected either.
    if (cleanInput) {
      // Decided once, here, so the console line and the delivered header cannot disagree
      // about what this step was actually handed.
      const lifted = liftedBy();
      // #235: a pass-through whose own text holds a provable string pool is not a pass-through -
      // the fold rewrites the file, while every sentence this route prints promises the opposite
      // (「就是原始輸入本身」, 「逐字未改」). So it goes out through the static-pass header, which
      // says what changed. A file whose provenance this route has to name (a brand, or an
      // intermediate another step delivered) keeps those sentences and gets no fold: which of two
      // true claims to print is not this pass's decision to make.
      const sf = !facts.brand && !lifted ? stringFold(jobSource, args) : null;
      if (sf) {
        process.stderr.write(t('alreadyCleanFolded') + '\n');
        return staticFallback(jobSource, final, shownLabel, args, 'hdrFoldedRoute', sf, mv);
      }
      process.stderr.write(t(facts.brand ? 'alreadyCleanBrand'
        : lifted ? 'alreadyCleanLifted' : 'alreadyClean', facts.brand || lifted || '') + '\n');
      return alreadyClean(jobSource, final, args, facts.brand, lifted, mv, unproven);
    }

    // Big scripts need more than the flat 600s per devirt round: the worker was
    // being SIGTERM'd mid-round on multi-MB inputs and the run fell back to a
    // trace. Scale with input size unless the user pinned it explicitly.
    if (!args._explicit.has('devirtTimeout') && !args.noDevirt && !bc) {
      const kb = Math.max(1, Math.round(fs.statSync(sourcePath).size / 1024));
      const scaled = Math.min(1800, Math.max(600, Math.round(kb * 1.2)));
      if (scaled !== args.devirtTimeout) {
        args.devirtTimeout = scaled;
        process.stderr.write(t('devirtBudget', scaled) + '\n');
      }
    }

    let result;
    const isLuraph = plugin.name === 'luraph_v15' || plugin.name === 'luraph_v14';
    if (fp) {
      const known = fp.known && (fp.staticDecoder || engines.pick(engines.load(), source, null));
      if (known) process.stderr.write(t('plan1', fp.label) + '\n');
      else {
        // a brand we can name but have no engine for is not an "unknown obfuscator": the
        // 混淆器 line above already printed its name and version, so this one has to say
        // which of the two cases it is instead of contradicting the line before it
        process.stderr.write((fp.known ? t('plan2Brand', fp.label) : t('plan2')) + '\n');
        if (fp.features.length) for (const f of fp.features) process.stderr.write(t('planFeat', f.id, f.note) + '\n');
        else process.stderr.write(t('planNoFeat') + '\n');
      }
      // static, no-execution recovery (works for plan 1 and plan 2 alike when a decoder shape is recognised)
      if (!args.noStatic && !args.engine && fp.staticDecoder) {
        process.stderr.write(t('staticTry', fp.staticDecoder) + '\n');
        const sr = staticPass.run(source, fp);
        if (sr && !sr.failed) {
          process.stderr.write((sr.line || t('staticOk', sr.stats)) + '\n');
          let outText = sr.text;
          const beforeCleanup = outText;
          let v15 = { markers: [], macroBlocks: 0 }, cleanNote = '';
          if (!args.noAstclean) {
            const c = cleanPass(outText, args);
            if (claimCleanup(c)) outText = c.text;
            cleanNote = stoppedNote(c, args);
            v15 = { markers: c.stats.markers, macroBlocks: c.stats.macroBlocks };
          }
          const pretty = beautify(outText, args);
          const v = verified([
            { text: pretty, label: 'cleanup + layout' },
            ...(pretty !== outText ? [{ text: outText, label: 'cleanup' }] : []),
            { text: beforeCleanup, label: 'static decoder output' },
          ], 'latin1');
          outText = v.text;
          const hdr = [
            `-- Devirtualization status: PARTIALLY_RESOLVED (${t('PARTIALLY_RESOLVED')})`,
            `-- ${t('hdrObf')}: ${fp.label}`,
            `-- ${t('hdrStaticPass')}: ${sr.name}`,
            `-- ${t('hdrStats')}: ${JSON.stringify(sr.stats)}`,
            verifyNote(v),
            aliasNote(outText),
            ladderNote(outText),
            remoteNote(outText),
            mvNote(mv),
            cleanNote,
            `-- ${sr.note || t('hdrNote')}`, '',
          ].map((l) => String(l).replace(/\n+$/, '')).filter((l) => l !== '').join('\n') + '\n';
          const markLines = status.markerLines({ markers: v15.markers, macroBlockRemoved: v15.macroBlocks > 0 });
          // header is UTF-8 text; the body keeps the script's original bytes (latin1)
          fs.writeFileSync(final, shebang.order(Buffer.from(hdr + markLines, 'utf8'), Buffer.from(outText, 'latin1')));
          STATUS_COUNTS.PARTIALLY_RESOLVED++;
          process.stderr.write(t('result', final, t('PARTIALLY_RESOLVED')) + '\n');
          return final;
        }
        if (sr && sr.failed) process.stderr.write(t('staticFail', sr.reason) + '\n');
        // A brand that reaches this route only because a static pass is registered for it
        // (src/static.js -> BY_BRAND) is not a brand this folder can run: nothing here lifts that
        // shell except by reading its own text. When the pass refuses, the file has to leave through
        // the same untouched pass-through it used before the pass existed, not through the sandbox -
        // a refusal is not a reason to execute a stranger's script.
        if (!args.staticOnly && sr && sr.failed && staticPass.passForBrand(facts.brand)) {
          process.stderr.write(t('staticNoTrace', facts.brand) + '\n');
          return alreadyClean(jobSource, final, args, facts.brand, liftedBy(), mv, unproven);
        }
        if (!args.staticOnly) process.stderr.write(t('staticTrace') + '\n');
      }
    }
    if (args.staticOnly && !bc) {
      process.stderr.write(t('staticOnly') + '\n');
      const sf = stringFold(source, args);
      const from = sf ? sf.text : source;
      const cleaned = args.noAstclean ? null : cleanPass(from, args);
      claimCleanup(cleaned);
      const base = cleaned ? cleaned.text : from;
      const pretty = beautify(base, args);
      const v = verified([
        { text: pretty, label: 'cleanup + layout' },
        ...(pretty !== base ? [{ text: base, label: 'cleanup' }] : []),
        ...(sf ? [{ text: from, label: 'pool fold' }] : []),
        { text: source, label: 'original input' },
      ], 'latin1');
      // Every other route tells the user what the cleanup pass did; this one folded constants
      // and deleted dead branches in silence. settle() printed the console line only if the
      // edits survived the parse gate, and v.cleanupDelivered is the same answer for the
      // header - counts for edits the user does not have in their file would be the lie #154
      // was, in a comment they cannot argue with.
      const didClean = v.cleanupDelivered;
      // A folded file is not 「未還原」: the strings its own tables computed are now in the text.
      const foldLanded = settleFold(sf, v.text, source);
      // A previous static reader may already have lifted this file. This step's refusal to run it
      // cannot erase that work; an unproven earlier lift still caps the chain at partial.
      const statusWord = unproven ? 'PARTIALLY_RESOLVED'
        : foldLanded ? 'PARTIALLY_RESOLVED' : 'UNRESOLVED';
      const header = [
        `-- Devirtualization status: ${statusWord} (${t(statusWord)})`,
        `-- ${t('hdrObf')}: ${shownLabel}`,
        `-- ${t('hdrStaticOnly')}`,
        liftCapNote(unproven),
        stringFoldNote(sf, foldLanded),
        didClean
          ? `-- ${t('hdrStaticPass')}: astclean (${t('hdrStats')}: ${JSON.stringify({
            folded: cleaned.stats.folded, dispatcher_folds: cleaned.stats.dispatcher_folds || 0,
            simplified: cleaned.stats.simplified,
            deadRemoved: cleaned.stats.deadRemoved, unwrapped: cleaned.stats.unwrapped })})`
          : '',
        verifyNote(v),
        aliasNote(v.text),
        ladderNote(v.text),
        remoteNote(v.text),
        cleaned ? stoppedNote(cleaned, args) : '',
        '',
      ].map((l) => String(l).replace(/\n+$/, '')).filter((l) => l !== '').join('\n') + '\n';
      // `source` is a latin1 view of the file's bytes (that is how the whole pipeline holds
      // script text), so writing it back as UTF-8 would double-encode every non-ASCII byte:
      // the Chinese/emoji string literals in the user's script would arrive mangled.
      fs.writeFileSync(final, shebang.order(Buffer.from(header, 'utf8'), Buffer.from(v.text, 'latin1')));
      STATUS_COUNTS[statusWord]++;
      process.stderr.write(t('result', final, t(statusWord)) + '\n');
      return final;
    }
    let nestedChain = null;
    // Whether the bytes handed to the user are still the external engine's own output. Picking
    // an engine is not delivering one: when it fails the built-in path runs, and a header line
    // crediting that engine would describe another program's work on a file it never wrote.
    let extDelivered = false;
    // Coverage reference for the bytecode gate below: the bytes whose constants the delivery
    // must account for. Single engine = the input itself; a chain decompiles an INTERMEDIATE,
    // and the outer shell's constants are legitimately gone - only the kept stage-1 bytecode
    // (when the chain left one) is a sound reference, otherwise coverage stays unknown.
    let covRefBuf = null;
    const ext = bc || args.engine || plugin.name !== 'luraph_v15'
      ? engines.pick(engines.load(), source, args.engine) : null;
    if (bc && !ext) {
      // bytecode with no decompiler engine available: never feed binary into the Lua
      // pipeline; keep the original bytes and report clearly what is missing
      const header = [
        `-- Devirtualization status: UNRESOLVED (${t('UNRESOLVED')})`,
        `-- ${t('hdrObf')}: ${bc.label}`,
        `-- ${t('hdrBytecode')}`,
        '',
      ].join('\n');
      fs.writeFileSync(final, shebang.order(Buffer.from(header, 'utf8'), fs.readFileSync(absInput)));
      STATUS_COUNTS.UNRESOLVED++;
      process.stderr.write(t('bytecodeNoEngine') + '\n');
      process.stderr.write(t('result', final, t('UNRESOLVED')) + '\n');
      return final;
    }
    if (ext) {
      process.stderr.write(`[*] external engine: ${ext.label || ext.name}\n`);
      const out = path.join(workdir || outdir, tracename);
      const allEngines = engines.load();
      let r = engines.runChain(allEngines, ext, sourcePath, out, { key: args.key });
      if (r.log) process.stderr.write(r.log + '\n');
      let chain = (r.chain || [ext.name]).slice();
      let curOut = out;
      // Hybrid scripts layer obfuscators: stripping the outer one can reveal a second
      // signature in the output, so re-detect and cascade (bounded, never re-runs an engine).
      if (r.ok) {
        for (let round = 0; round < 3; round++) {
          const next = engines.detectAll(allEngines, fs.readFileSync(curOut, 'latin1'))
            .find((e) => !chain.includes(e.name));
          if (!next) break;
          const nxtOut = out + '.hy' + round;
          process.stderr.write(t('hybridNext', next.name) + '\n');
          const r2 = engines.runChain(allEngines, next, curOut, nxtOut, { key: args.key });
          chain = chain.concat(r2.chain || [next.name]);
          if (r2.log) process.stderr.write(r2.log + '\n');
          if (!r2.ok) break;
          curOut = nxtOut;
          r = r2;
        }
      }
      if (chain.length > 1) process.stderr.write(`[*] engine chain: ${chain.join(' -> ')}\n`);
      if (bc) {
        if (chain.length === 1) covRefBuf = Buffer.from(source, 'latin1');
        else if (r.keptBytecode && fs.existsSync(r.keptBytecode)) {
          try { covRefBuf = fs.readFileSync(r.keptBytecode); } catch {}
        }
      }
      if (r.ok && r.bytecode && chain.length === 1) {
        process.stderr.write('[!] this engine outputs Lua bytecode, not source: saved as-is, decompile it separately\n');
        const bc = (final || curOut).replace(/\.lua$/i, '') + '.luac';
        fs.copyFileSync(curOut, bc);
        process.stderr.write(`[+] result: ${bc}\n`);
        return bc;
      }
      result = r.ok ? curOut : null;
      extDelivered = !!result;
      if (!result) process.stderr.write('[!] external engine failed; falling back to the built-in path\n');
      // An engine that stripped its own layer, but could not be followed by a working
      // decompiler, still made progress - and the work folder is deleted on the way out, so
      // the stripped bytecode is copied next to the delivery file instead of going with it.
      if (r.keptBytecode && fs.existsSync(r.keptBytecode)) {
        try {
          const kept = final.replace(/\.lua$/i, '') + '.' + r.stage1 + '.luac';
          fs.copyFileSync(r.keptBytecode, kept);
          process.stderr.write(t('engineStage1', r.stage1, kept) + '\n');
        } catch {}
      }
      // Double-shelled scripts are the normal case now: an outer LuaObfuscator / Hide.lat
      // wrapper around a Luraph VM. The engine only removes the wrapper, so re-detect the
      // *output* and let the built-in lifter take it from there, instead of returning a file
      // that is still a VM one layer down. One extra layer only, and the stripped outer
      // layer is kept if the inner lift fails for any reason.
      if (result && !args.noDevirt && fs.existsSync(result)) {
        const inner = detectModule.detect(fs.readFileSync(result, 'latin1'));
        const innerIsLuraph = inner.plugin.name === 'luraph_v15' || inner.plugin.name === 'luraph_v14';
        if (inner.confidence >= 0.5 && innerIsLuraph && inner.plugin.name !== plugin.name) {
          process.stderr.write(t('nestedLayer', inner.plugin.label) + '\n');
          const dir = path.dirname(result);
          const job2 = new Job(absInput, fs.readFileSync(result, 'latin1'), args,
            path.join(dir, path.basename(absInput) + '.layer2.deobf.luau'), args.debug, inner.plugin.label);
          job2.sourcePath = path.join(dir, path.basename(absInput) + '.layer2.lua');
          fs.writeFileSync(job2.sourcePath, job2.source, 'latin1');
          const keep = result;
          try {
            result = inner.plugin.name === 'luraph_v15' ? await driver.run(job2) : await driver.runGeneric(job2);
            // This file is the built-in lifter's output, not the engine's: the engine only
            // stripped the outer wrapper. The credit line below must not claim its work.
            extDelivered = false;
            // The header is written from `job`, but layer 2 is what actually produced the
            // file, so its run facts have to travel back up with it.
            job.runStatus = job2.runStatus;
            job.assumed = job2.assumed;
            // The generic runner wrote this file, and the generic runner only executes:
            // nothing was lifted here either.
            if (inner.plugin.name !== 'luraph_v15') { job.traceOnly = true; job.devirtNever = true; }
            nestedChain = `${chain.join(' -> ')} -> ${inner.plugin.name}`;
          } catch (e) {
            result = keep;
            extDelivered = true;
            nestedChain = null;
            process.stderr.write(t('nestedFail', ((e && e.message) || String(e)).trim().split('\n').pop().slice(0, 120)) + '\n');
          }
        }
      }
    }
    if (result) {
      // handled by the external engine
    } else {
      try {
        result = isLuraph ? await driver.run(job) : await driver.runGeneric(job);
        // runGeneric executes the script and writes down what ran: that is a behaviour
        // trace, not a restored script. Nothing was lifted, so a file with no guards in
        // it is not evidence of a complete job. Only claimed when the input actually
        // looked protected - a plain readable script has nothing to lift in the first
        // place. Four ways this run knows the file it is holding was never lifted: the
        // detector has a confidence in it, the feature fingerprint recognises the shape,
        // the detector names a brand while saying this build has no engine for it
        // (confidence 0.00 and an unknown family, so neither of the first two can fire,
        // and the trace is a fraction of a file nothing was stripped from), or an engine
        // was named for this very file and then failed - which the announcement now calls
        // installed, so the limit of *this* run has to be carried by this line: a trace
        // left behind by a stranger's failed lift is no more a restoration than a trace
        // from a brand nobody supports.
        if (!isLuraph && (confidence > 0 || (fp && fp.known) || noEngineHere(shownLabel) ||
            (ext && !extDelivered))) {
          job.traceOnly = true; job.devirtNever = true;
        }
      } catch (e) {
        if (bc || args.staticOnly) throw e;
        // Losing the run entirely over a failed trace threw away a file the user can
        // still read; keep the static recovery and label it for what it is.
        process.stderr.write(t('traceFailed', ((e && e.message) || String(e)).trim().split('\n').pop().slice(0, 160)) + '\n');
        return staticFallback(jobSource, final, shownLabel, args, 'hdrTraceFailed', undefined, mv);
      }
    }

    if (final && result && fs.existsSync(result)) {
      // A latin1 view, like every other read of script text in this pipeline: the engine's
      // bytes have to survive to the deliverable unchanged, and `verified()` below hashes and
      // writes its candidates as latin1 too. Decoding here would make the gate judge
      // different bytes than the user is handed.
      let content = fs.readFileSync(result, 'latin1');
      if (/Out of local registers/.test(content.slice(0, 3000))) process.stderr.write(t('compileLimit') + '\n');
      content = content.replace(/^(\s*--(?:[ \t]*(?:Deobfuscated by|Detected obfuscation|Local names are inferred|source:|NOTE: reconstructed|during the trace)[^\n]*\n?|\s*\n))+/, '');
      const beforeCleanup = content;
      let v15 = { markers: [], macroBlocks: 0 }, cleanNote = '';
      if (!args.noAstclean) {
        const c = cleanPass(content, args);
        if (claimCleanup(c)) content = c.text;
        cleanNote = stoppedNote(c, args);
        v15 = { markers: c.stats.markers, macroBlocks: c.stats.macroBlocks };
      }
      const pretty = beautify(content, args);
      const v = verified([
        { text: pretty, label: 'cleanup + layout' },
        ...(pretty !== content ? [{ text: content, label: 'cleanup' }] : []),
        { text: beforeCleanup, label: 'engine output' },
      ], 'latin1');
      content = v.text;
      // Two things the lifted text cannot show on its own: where the instrumented
      // run stopped, and which comparisons the sandbox had to guess. classify()
      // turns either into PARTIALLY_RESOLVED so a guard-free file does not read as done.
      const cls = status.classify(content, {
        ...v15,
        runStatus: job.runStatus || '',
        assumed: job.assumed || [],
      });
      // A trace-only fallback has no devirt guards in it, so classify() would
      // call it a clean lift. It is not: it is a behaviour trace, its own claim class
      // (TRACE_ONLY) - unless it produced no readable lines at all, which stays UNRESOLVED.
      // The trace label is a separate finding from the counts, so a run that both stopped
      // early and only traced the script has to say both.
      const rf = remoteFacts(content);
      let baseStatus = cls.status;
      if (baseStatus === status.FULLY && v.unparseableInput) baseStatus = status.PARTIAL;
      // p693 constant-coverage gate: on a bytecode input, FULLY additionally requires every
      // constant the instruction stream references to appear in the delivery. Unknown
      // coverage (format not modelled / chain intermediate not held) is NOT a pass.
      let cov = null;
      if (bc) {
        const inv = covRefBuf ? bcconsts.inventory(covRefBuf) : null;
        if (inv) {
          cov = bcconsts.coverage(inv, content);
          if (!cov.ok && baseStatus === status.FULLY) baseStatus = status.PARTIAL;
        } else {
          cov = { unknown: true };
          if (baseStatus === status.FULLY) baseStatus = status.PARTIAL;
        }
      }
      if (job.traceOnly && baseStatus !== status.UNRESOLVED) baseStatus = status.TRACE_ONLY;
      const final2 = {
        ...cls,
        traceOnly: !!job.traceOnly,
        // which of the two trace stories this is: the lifter ran and gave up, or this brand
        // has no lifter here at all. `soft` features (getfenv, loadstring) are ordinary code
        // and are not evidence, exactly as the detector's own 保護特徵 line treats them.
        noDevirt: !!job.devirtNever,
        noFeature: !(fp && (fp.features || []).some((f) => !f.soft)),
        cov,
        status: liftCapStatus(remoteStatus(baseStatus, rf), unproven),
      };
      if (cls.report.runStatus && cls.report.runStatus !== 'finished')
        process.stderr.write(t('runStopped', cls.report.runStatus) + '\n');
      STATUS_COUNTS[final2.status]++;
      const engineHeader = status.header({
        ...final2,
        // the same name the 混淆器 line printed, so the file the user keeps does not go unnamed
        // while the console of the run that produced it named its protector (#250)
        brand: fp && fp.known ? fp.label : '',
      }) + verifyNote(v) + liftCapNote(unproven) + aliasNote(content) + ladderNote(content) + remoteNote(content, rf) + mvNote(mv) + cleanNote
        + (nestedChain ? `-- ${t('hdrNested', nestedChain)}\n` : '')
        + (ext && extDelivered ? `-- engine: ${ext.name} (external; ${bc
          ? 'the status above counts known unresolved markers plus the constant-coverage evidence below'
          : "the status above only counts known unresolved markers, and Luau parsing is all this tool can confirm about another program's output"})\n` : '');
      fs.writeFileSync(final, shebang.order(Buffer.from(engineHeader, 'utf8'), Buffer.from(content, 'latin1')));
      process.stderr.write(t('result', final, t(final2.status)) + '\n');
      return final;
    }
    process.stderr.write(t('noResult', path.basename(absInput)) + '\n');
    return null;
  } finally {
    if (workdir && fs.existsSync(workdir)) {
      try { fs.rmSync(workdir, { recursive: true, force: true }); } catch {}
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  // Public-release / static-by-default contract (2026-11-17): DEOB_STATIC_ONLY=1 is the
  // environment-level statement that this window executes nothing. It routes every run through
  // the SAME tested --static-only path (tests/deobx.test.js pins that route), so a direct
  // `node deob.js file` inside a public-mode window cannot bypass the dispatcher's promise.
  // --allow-execute is the explicit per-run consent that overrides the env half; an explicit
  // --static-only on the command line is never overridden by it.
  if (process.env.DEOB_STATIC_ONLY === '1' && !args.allowExecute) args.staticOnly = true;
  if (args.lang) setLang(args.lang);
  if ((args.lang || process.env.DEOB_LANG || 'zh') === 'zh') require('./src/zhfilter').install();
  const cfgInfo = config.load(args.configPath);
  if (cfgInfo.error) {
    console.error(cfgInfo.error);
    process.exit(2);
  }
  config.applyToArgs(args, cfgInfo.cfg, cfgInfo.fileLimits);
  if (cfgInfo.path && args.debug) process.stderr.write(t('configLoaded', cfgInfo.path) + '\n');
  const validationError = validateArgs(args);
  if (validationError) {
    console.error(validationError);
    process.exit(2);
  }

  if (args.inputs.length === 0) {
    console.error(t('usage'));
    process.exit(2);
  }

  const files = collectInputFiles(args.inputs);
  if (files.length === 0) {
    console.error(t('noInputs'));
    process.exit(1);
  }

  if (args.detect) {
    for (const file of files) {
      // the same bytes the run reads, through the same reader: or `--detect` and a real run of
      // one file could disagree about it.
      const source = readSource(file).source;
      const d = detectFacts(source);
      const matches = d.matches.map((e) => e.name);
      const tail = matches.length ? `\t${matches.join(',')}${matches.length > 1 ? '\tHYBRID' : ''}` : '';
      console.log(`${path.basename(file)}\t${d.bc ? 'bytecode' : d.plugin.name}\t${d.confidence.toFixed(2)}\t${d.bc ? d.bc.label : (d.clean ? (d.brand || NO_PROTECTION) : d.plugin.label)}\t${d.fp ? d.fp.label : fingerprint.fingerprint(source).label}${tail}`);
    }
    return;
  }

  if (files.length > 1 && args.output) {
    process.stderr.write(t('outputIgnored') + '\n');
  }

  let succeeded = 0;
  let failed = 0;

  const jobs = Math.max(1, Math.min(args.jobs || 1, files.length));
  if (jobs > 1) {
    process.stderr.write(t('parallel', files.length, jobs) + '\n');
    let next = 0;
    async function worker() {
      for (;;) {
        const i = next++;
        if (i >= files.length) return;
        const file = files[i];
        process.stderr.write('\n' + t('processing', file) + '\n');
        try {
          const res = await processFile(file, args);
          if (res) succeeded++; else failed++;
        } catch (err) {
          process.stderr.write(t('failedOn', path.basename(file), err.message || err) + '\n');
          failed++;
        }
      }
    }
    await Promise.all(Array.from({ length: jobs }, worker));
  } else {
    for (const file of files) {
      process.stderr.write('\n' + t('processing', file) + '\n');
      try {
        const res = await processFile(file, args);
        if (res) succeeded++;
        else failed++;
      } catch (err) {
        process.stderr.write(t('failedOn', path.basename(file), err.message || err) + '\n');
        failed++;
      }
    }
  }

  process.stderr.write('\n' + t('done', succeeded, failed, files.length) + '\n');
  process.stderr.write(t('statusLine', STATUS_COUNTS.FULLY_RESOLVED, STATUS_COUNTS.PARTIALLY_RESOLVED, STATUS_COUNTS.TRACE_ONLY, STATUS_COUNTS.UNRESOLVED) + '\n');
  if (failed > 0 && succeeded === 0) process.exit(1);
  if (args.strict && (failed > 0 || STATUS_COUNTS.PARTIALLY_RESOLVED + STATUS_COUNTS.TRACE_ONLY + STATUS_COUNTS.UNRESOLVED > 0)) process.exit(3);
}

main().catch(err => {
  process.stderr.write(t('fatal', err.message || err) + '\n');
  process.exit(1);
});

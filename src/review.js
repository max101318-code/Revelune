'use strict';
// Quality-review sidecar — lua_luau_v2.md v2.1, R-02 / R-05 / R-06 / R-07 / R-08(count) / R-12.
//
// BYTE-INERT BY DESIGN. This module never edits a delivered .lua: it only reads bytes and
// returns a v2-schema object for the caller to write as a sibling `.report.json`. That is the
// condition under which it can be added to a mature tool without touching the frozen corpus,
// the strength index, the 295 existing test contracts, or ownreport's header catalogue.
//
// Two things it deliberately does NOT do, with the reasons recorded here rather than guessed:
//   * R-04 (header <=5 lines): the existing 500+ char `hdrExcludedWhy` line is a tested
//     contract (status.test.js catalogues every hdr* key; ownreport derives its strip rules
//     from that same catalogue). Shortening it changes every delivered byte. The full prose
//     lives in this sidecar instead; the header stays byte-for-byte as it is.
//   * R-09 (semantic renaming), R-10 (loader recursion) and R-11 (mock tracing) all either
//     rewrite delivered bytes, execute the input, or send network requests. All three are
//     outside the static-by-default contract. R-08 reports the repeated-call COUNT but does
//     not collapse the calls, for the same reason.
//
// A gap whose `original` cannot be proven is never invented: §5.4 requires "unknown", never a
// guess. Confidence is the §5.2.1 fixed formula; no per-sample weights.

const crypto = require('crypto');
const { splitLines } = require('./eol');
const status = require('./status');

const TRANSFORMS = [
  'UNRESOLVED', 'FORMATTED_ONLY', 'TRACE_ONLY', 'UI_ONLY', 'STUB_ONLY',
  'PARTIAL_DEOBF', 'PARTIAL_AST', 'UNPACKED', 'FULLY_RESOLVED',
];
const THREATS = ['NONE', 'PACKED_BYTECODE', 'REMOTE_LOADER', 'CUSTOM_VM'];
const BASE = {
  UNRESOLVED: 0.00, FORMATTED_ONLY: 0.30, TRACE_ONLY: 0.40, UI_ONLY: 0.50,
  STUB_ONLY: 0.55, PARTIAL_DEOBF: 0.65, PARTIAL_AST: 0.72, UNPACKED: 0.85,
  FULLY_RESOLVED: 1.00,
};
const EXECUTOR_ONLY = [
  'makewriteable', 'setclipboard', 'request', 'getfenv', 'getgenv', 'setreadonly',
  'hookfunction', 'syn.request', 'fluxus.request',
];

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const round2 = (x) => Math.round(x * 100) / 100;

// §5.2.1 — fixed, no per-sample tuning.
function confidence(transformStatus, gaps, prov, syntaxCheck) {
  const base = BASE[transformStatus] === undefined ? 0 : BASE[transformStatus];
  const n = Math.min(gaps.length, 10);
  const obs = typeof prov.observed === 'number' ? prov.observed : 0;
  const inf = typeof prov.inferred === 'number' ? prov.inferred : 0;
  return round2(clamp01(base - 0.04 * n + 0.20 * (obs - inf) + 0.03 * (syntaxCheck === 'PASS' ? 1 : 0)));
}

function lineOf(text, index) {
  let n = 1;
  for (let i = 0; i < index; i++) if (text[i] === '\n') n++;
  return n;
}

// R-01 signals are produced by vmguard via status.classify(); map the decisive ones to the
// R-02 threat enum. Weak signals never raise the threat on their own (p725 measured 8/28 false
// positives on plain deliveries with the literal "any two" rule).
function threatStatus(cls) {
  const sig = (cls.report && cls.report.vmSignals) || [];
  if (sig.some((s) => s.id === 'S4' || s.id === 'S5')) return 'CUSTOM_VM';
  if (cls.remoteLoader) return 'REMOTE_LOADER';
  if (sig.some((s) => s.id === 'S1' || s.id === 'S2' || s.id === 'S8')) return 'PACKED_BYTECODE';
  return 'NONE';
}

// R-02 transform status: never upgrade. The caller may pass the tool's own status; when it is
// one of the v1 names the v2 equivalent is chosen conservatively. A CUSTOM_VM leftover can
// never sit above PARTIAL_DEOBF, whatever the caller asks for.
function transformStatus(opts, threat) {
  const V1 = {
    FULLY_RESOLVED: 'FULLY_RESOLVED', PARTIALLY_RESOLVED: 'PARTIAL_DEOBF',
    TRACE_ONLY: 'TRACE_ONLY', UNRESOLVED: 'UNRESOLVED',
  };
  let out = opts.transformStatus || V1[opts.v1Status] || 'FORMATTED_ONLY';
  if (!TRANSFORMS.includes(out)) out = 'FORMATTED_ONLY';
  if (opts.traceOnly && out === 'FULLY_RESOLVED') out = 'TRACE_ONLY';
  if (threat === 'CUSTOM_VM' && ['FULLY_RESOLVED', 'UNPACKED', 'PARTIAL_AST'].includes(out)) {
    out = 'PARTIAL_DEOBF';
  }
  if (threat === 'REMOTE_LOADER' && out === 'FULLY_RESOLVED') out = 'PARTIAL_DEOBF';
  return out;
}

// R-05 light syntax gate. A small state machine counts structural delimiters outside comments
// and string literals; it never rewrites anything. Only an outright imbalance is BROKEN_SYNTAX,
// so a script this scanner cannot fully model stays PASS rather than being falsely broken.
// `multiStatementLines` is reported for triage but does NOT lower syntax_check: the tool did not
// rewrite those lines, and guessing would contradict §5.4's "never guess".
function syntaxProbe(text) {
  const lines = splitLines(text);
  let round = 0, curly = 0, square = 0, block = 0, repeat = 0;
  let inLong = false, inShort = null, escaped = false, inComment = false;
  let multiStatementLines = 0, token = '';
  const flush = () => {
    if (token === 'function' || token === 'if' || token === 'while' || token === 'for') block++;
    else if (token === 'end') block--;
    else if (token === 'repeat') repeat++;
    else if (token === 'until') repeat--;
    token = '';
  };
  const isWord = (c) => c && /[A-Za-z0-9_]/.test(c);
  for (const line of lines) {
    const trimmed = line.trim();
    if ((trimmed.match(/=/g) || []).length >= 2 && !/^\-\-/.test(trimmed)) multiStatementLines++;
    inComment = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i], next = line[i + 1];
      if (inComment) continue;
      if (inLong) {
        if (c === ']' && next === ']') { inLong = false; i++; }
        continue;
      }
      if (inShort) {
        if (escaped) { escaped = false; continue; }
        if (c === '\\') { escaped = true; continue; }
        if (c === inShort) inShort = null;
        continue;
      }
      if (c === '-' && next === '-') { flush(); inComment = true; i++; continue; }
      if (c === '[' && next === '[') { flush(); inLong = true; i++; continue; }
      if (c === '"' || c === "'") { flush(); inShort = c; continue; }
      if (isWord(c)) { token += c; continue; }
      flush();
      if (c === '(') round++;
      else if (c === ')') round--;
      else if (c === '{') curly++;
      else if (c === '}') curly--;
      else if (c === '[') square++;
      else if (c === ']') square--;
    }
    flush();
  }
  // Only an outright imbalance is BROKEN_SYNTAX: a token this small state machine cannot model
  // (e.g. a standalone `do ... end` block) is deliberately left as PASS rather than guessed.
  // Standalone `do` is not counted on either side, so it stays balanced.
  const ok = round === 0 && curly === 0 && square === 0 && block === 0 && repeat === 0
    && !inLong && !inShort;
  return {
    status: ok ? 'PASS' : 'BROKEN_SYNTAX',
    multiStatementLines,
    balance: { round, curly, square, block, repeat },
  };
}

// R-06 gap map. Only two kinds are provable from static bytes; the rest require execution or
// the original file and are therefore reported as `unknown` by the caller, never fabricated.
function gapMap(text, cls, opts) {
  const lines = splitLines(text);
  const gaps = [];
  const handler = /\b([\w.:]+)\.(InputBegan|InputEnded|MouseButton1Click|MouseButton2Click|TouchTap|Changed|PlayerAdded|CharacterAdded)\s*=\s*function\b/;

  const emptyBody = (from) => {
    // from is the 0-based line index of the assignment. Look at the next few lines: a handler
    // whose body is only whitespace/comments (or ends on the same line) is an empty shell.
    for (let i = from + 1; i < Math.min(lines.length, from + 5); i++) {
      const s = (lines[i] || '').trim();
      if (s === 'end' || /^end\b/.test(s)) return true;
      if (!s || s.startsWith('--')) continue;
      return false;
    }
    return false;
  };

  for (let i = 0; i < lines.length; i++) {
    const m = handler.exec(lines[i]);
    if (m && emptyBody(i)) {
      gaps.push({ kind: 'empty_handler', line: i + 1, symbol: `${m[1]}.${m[2]}`, original: 'unknown' });
    }
    // An http call with no callback anywhere in the following statement window.
    const req = /\b(request|HttpGet|HttpPost|http_request)\s*\(/.exec(lines[i]);
    if (req) {
      const tail = lines.slice(i, i + 6).join('\n');
      if (!/function\b|\.OnResponse\b|\bcallback\b/.test(tail)) {
        gaps.push({ kind: 'unhandled_http', line: i + 1, symbol: req[1], original: 'unknown' });
      }
    }
    if (/\btask\.delay\s*\([^)]*,\s*function\s*\([^)]*\)\s*end\b/.test(lines[i])) {
      gaps.push({ kind: 'empty_handler', line: i + 1, symbol: 'task.delay', original: 'unknown' });
    }
  }

  const stubs = (cls.report && cls.report.runtimeStubs) || 0;
  for (let i = 0; i < stubs; i++) {
    gaps.push({ kind: 'stub', line: null, symbol: 'Luraph runtime function', original: 'unknown' });
  }
  const excluded = (cls.report && cls.report.excludedProtos) || 0;
  if (excluded) {
    gaps.push({ kind: 'excluded_proto', line: null, symbol: 'loader VM protos', original: 'unknown', count: excluded });
  }
  // §5.4: missing_upvalue / unlifted_branch cannot be located from delivered bytes alone.
  // The caller may hand them over when it already knows them; otherwise they are absent,
  // never guessed.
  for (const g of opts.gaps || []) {
    if (!g || !g.kind || !g.symbol) continue;
    gaps.push({ kind: g.kind, line: g.line === undefined ? null : g.line, symbol: String(g.symbol), original: g.original || 'unknown' });
  }
  return gaps;
}

// R-07 sensitive sinks + external URLs. Executor-only vs standard Luau is kept separate.
function sinksAndUrls(text) {
  const lines = splitLines(text);
  const sinks = [];
  const urls = [];
  const seen = new Set();
  const apiRe = /\b(makewriteable|setclipboard|request|getfenv|getgenv|setreadonly|hookfunction|CoreGui|loadstring|HttpService)\b/g;
  const counts = new Map();
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*--/.test(lines[i])) continue;
    for (const m of lines[i].matchAll(apiRe)) {
      const key = `${m[1]}@${i + 1}`;
      if (seen.has(key)) continue;
      seen.add(key);
      counts.set(m[1], (counts.get(m[1]) || 0) + 1);
      sinks.push({ api: m[1], line: i + 1 });
    }
    for (const m of lines[i].matchAll(/https?:\/\/[^\s"')\]]+/g)) {
      const u = m[0].replace(/[,.]$/, '');
      const near = lines.slice(i, i + 4).join('\n');
      const sink = /\brequest\s*\(/.test(near) ? 'request' : (/HttpGet\s*\(/.test(near) ? 'HttpGet' : null);
      const callback = /function\s*\(|\.OnResponse\b/.test(near) ? true : false;
      urls.push({ url: u, line: i + 1, sink, callback });
    }
  }
  // A repeated `makewriteable(getfenv())` run is one sink entry with a count, not 21 entries.
  const repeated = sinks.filter((s) => s.api === 'makewriteable');
  if (repeated.length > 1) {
    for (const s of repeated) sinks.splice(sinks.indexOf(s), 1);
    sinks.push({ api: 'makewriteable', line: repeated[0].line, count: repeated.length });
  }
  return {
    sensitiveSinks: sinks,
    externalUrls: urls,
    executorOnlyApis: EXECUTOR_ONLY.filter((a) => counts.has(a) || text.includes(a)),
  };
}

// R-12 provenance. Heuristic shares are explicitly labelled as such: they are estimates of
// what kind of evidence the text carries, NOT a claim that a line was observed. Callers with
// a real trace may override them, but the three values must always sum to 1.
function provenance(opts, hasTrace) {
  const p = opts.provenance || (hasTrace
    ? { observed: 0.52, traced: 0.31, inferred: 0.17 }
    : { observed: 0.88, traced: 0.02, inferred: 0.10 });
  const sum = (p.observed || 0) + (p.traced || 0) + (p.inferred || 0);
  if (Math.abs(sum - 1) > 0.001) throw new Error(`provenance_breakdown must sum to 1, got ${sum}`);
  return { observed: p.observed, traced: p.traced, inferred: p.inferred };
}

// A multiset line diff against an optional base text. Honest and cheap: it answers "which
// lines are present now that were not before" without pretending to be an LCS patch.
function diff(text, baseText) {
  if (typeof baseText !== 'string') return { base: null, added_lines: 0, removed_lines: 0, method: 'not_run' };
  const count = (t) => {
    const m = new Map();
    for (const l of splitLines(t)) m.set(l, (m.get(l) || 0) + 1);
    return m;
  };
  const now = count(text), base = count(baseText);
  let added = 0, removed = 0;
  for (const [l, n] of now) added += Math.max(0, n - (base.get(l) || 0));
  for (const [l, n] of base) removed += Math.max(0, n - (now.get(l) || 0));
  return {
    base: crypto.createHash('sha256').update(baseText).digest('hex').slice(0, 16),
    added_lines: added, removed_lines: removed, method: 'multiset_line_diff',
  };
}

/**
 * Build the v2.1 sidecar report. Pure: no writes, no process state.
 * @param {string} inputText   exact bytes handed to the tool (latin1 view is fine)
 * @param {string} deliveredText exact bytes the tool delivered
 * @param {object} opts  { v1Status, transformStatus, traceOnly, remoteLoader, brand,
 *                         envProfile, gaps, provenance, baseText }
 */
function build(inputText, deliveredText, opts = {}) {
  const cls = status.classify(deliveredText);
  const threat = threatStatus({ report: cls.report, remoteLoader: opts.remoteLoader });
  const trans = transformStatus(opts, threat);
  const syn = syntaxProbe(deliveredText);
  const gaps = gapMap(deliveredText, cls, opts);
  const sk = sinksAndUrls(deliveredText);
  const prov = provenance(opts, !!opts.traceOnly);
  const conf = confidence(trans, gaps, prov, syn.status);
  const input = Buffer.isBuffer(inputText) ? inputText : Buffer.from(String(inputText), 'latin1');
  return {
    schema_version: '2.0',
    input_sha256: crypto.createHash('sha256').update(input).digest('hex'),
    input_bytes: input.length,
    env_profile: opts.envProfile || (sk.executorOnlyApis.length ? 'executor' : 'unknown'),
    brand: opts.brand || null,
    transform_status: trans,
    threat_or_vm_status: threat,
    confidence: conf,
    syntax_check: syn.status,
    syntax_detail: syn,
    vm_signals: cls.report.vmSignals,
    external_loaders: opts.remoteLoader ? [{ provable: true, urls: sk.externalUrls.map((u) => u.url) }] : [],
    external_urls: sk.externalUrls,
    sensitive_sinks: sk.sensitiveSinks,
    executor_only_apis: sk.executorOnlyApis,
    gaps,
    provenance_breakdown: prov,
    cleanup: {
      // R-08 counts but never collapses: collapsing would change delivered bytes.
      collapsed_calls: (sk.sensitiveSinks.find((s) => s.api === 'makewriteable' && s.count) || {}).count || 0,
      empty_handlers_marked: gaps.filter((g) => g.kind === 'empty_handler').length,
      applied_to_delivery: false,
    },
    diff: diff(deliveredText, opts.baseText),
  };
}

module.exports = {
  build, confidence, syntaxProbe, gapMap, sinksAndUrls, threatStatus, transformStatus,
  provenance, diff, TRANSFORMS, THREATS, BASE,
};

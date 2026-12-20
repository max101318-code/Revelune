'use strict';

// The patterns below used to be literals duplicated in two languages: the Python
// dispatcher had its own copy of the same Luraph banner, and the two drifted (the
// dispatcher found v15 files by their VM shape while this file only knew the exact
// "protected using" wording). src/signatures.json is now the one table both read, so a
// signature is added once. tests/test_signatures.py fails if a pattern reappears as a
// literal anywhere else in the shipped code.
const SIG = require('./signatures.json');
const { splitLines } = require('./eol');
const ENGINES = require('./engines');
const N = SIG.node_pipeline;
const SCAN_TOKEN = SIG.scan.token_bytes;

const LURAPH_HEADER = new RegExp(N.luraph_header);
const LURAPH_VM_SHAPE = new RegExp(N.luraph_vm_shape);
const LURAPH_TOKEN = N.luraph_token;

function detectLuraph(source) {
  // A loader prelude can push the self-identifying banner past byte 500. The window is one
  // number in signatures.json so this path and the Python v15 plugin cannot drift apart.
  const bannerHead = source.slice(0, N.luraph_header_window);
  const m = LURAPH_HEADER.exec(bannerHead);
  if (m) {
    return m[1] === '15' ? 1.0 : 0.3;
  }
  const head2k = source.trimStart().slice(0, 2000);
  if (head2k.startsWith('return setmetatable({') &&
      (LURAPH_VM_SHAPE.test(head2k) || source.slice(0, SCAN_TOKEN).includes(LURAPH_TOKEN))) {
    return 0.8;
  }
  return 0.0;
}

const HEADER_LINE_RE = new RegExp(N.header_line);

// A banner-less v14 file is recognised by how it opens plus a token near it. The shapes
// are table rows (node_pipeline.luraph_v14_shapes) because they describe the same
// protector as signatures.luraph_v14 above; window 0 means the whole source.
const V14_SHAPES = (N.luraph_v14_shapes || []).map((s) => ({
  start: s.start,
  re: new RegExp(s.token),
  window: s.window || 0,
  score: s.score,
  weak: !!s.weak,
}));

// "weak" is the table's word for evidence several protectors write: every v14 shape here is
// an opening plus a library word somewhere near it, and MoonVeil's carrier opens the same
// way and rebinds bit32 too, so a MoonVeil file whose banner line was cut was reported as
// Luraph v14.x (bug 167, measured 2026-10-08: those shapes match 0 of the 2928 .lua/.luau
// files shipped here, so nothing of ours is lost by letting a protector that named itself
// win). The other protectors' own rows are read from the same table - none of them is
// duplicated here - and a Luraph row never competes with Luraph. Every row of a non-Luraph
// brand names its own brand today, so all of them count; the table's `weak` marker only
// ever appears on the Luraph rows excluded above.
const OWN_ROWS = Object.entries(SIG.signatures)
  .filter(([brand]) => !/^luraph/.test(brand))
  .map(([brand, rules]) => ({
    brand,
    rules: rules.map((r) => ({
      re: new RegExp(r.re, 'i'),
      window: r.where === 'banner' ? SIG.scan.banner_bytes : SIG.scan.token_bytes,
    })),
  }));

function namedByAnotherProtector(source) {
  for (const b of OWN_ROWS) {
    for (const r of b.rules) if (r.re.test(source.slice(0, r.window))) return b.brand;
  }
  return null;
}

// The brand rows a *report* may name. Narrower on purpose than the rows the routing decision
// reads (`weak` rows are an opening several protectors write, so they can name a family but not
// this file's brand; `where: 'token'` rows are a shape in the body, and a body shape says what a
// script resembles, not who packed it): a `banner` row - a protector writing its own name - or a
// token row the table explicitly entitles with `name: true`, which is only lawful for a protector
// that writes no name at all and whose shape was measured at zero false hits (see
// signatures.json -> _comment for the luaxen numbers that made this necessary: a shape-only brand
// otherwise reaches the user as 「沒有偵測到任何保護」 plus 完全還原 on a file still holding that shape).
const NAMED_ROWS = Object.entries(SIG.signatures).map(([brand, rules]) => ({
  brand,
  patterns: rules
    .filter((r) => !r.weak && (r.where === 'banner' || r.name === true))
    .map((r) => ({ re: new RegExp(r.re, 'i'), body: r.where !== 'banner' })),
})).filter((b) => b.patterns.length);

// The shapes of the report lines THIS project writes at the top of a restored file. A re-run of
// one of those outputs used to read our own `-- engine: luaobfuscator_ferib` line as a leftover
// shell (bug 93, on the [11] round trip); the same trap would name a brand in a header we made.
// Same table entry auto-decompile.py's without_own_header() walks, same reason.
const OWN_HEADER = (SIG.scan.own_header_lines || [])
  .map((p) => new RegExp(p, 'i'));

// The contiguous comment block at the very top: a blank or `--` line keeps it open, the first
// line of real code closes it for good. A protector's banner lives there; a name a script merely
// contains somewhere else does not.
function leadingComment(source) {
  const lines = splitLines(source.slice(0, SIG.scan.banner_bytes));
  const out = [];
  for (const line of lines) {
    const s = line.trim();
    if (s && !s.startsWith('--')) break;
    if (OWN_HEADER.some((re) => re.test(s))) continue;
    out.push(line);
  }
  return out.join('\n');
}

// The brand this text names *itself* as, or null. Not a routing decision - it only says what the
// table can prove, and callers must not claim the opposite while it holds.
//
// The two narrowings above are measured, not assumed. With every non-weak row scanned anywhere in
// the first 200 KB, this folder's own corpus has 13 files that every other detector calls clean
// yet a row still "names": sample/BloxFruit.lua (a readable 191 KB game script whose only mark is
// a `LPH_CRASH()` call on line 39), a vendored test fixture whose seventh line is
// `print(greet("77fuscator"))`, and Hercules' own VMGenerator.lua, which carries the string
// `hercules-obfuscator` in the source it emits. Banner rows inside the opening comment block
// leaves exactly one of the 13 - a file whose very first line is
// `-- Reconstructed automatically by deobfuscate.py (LuaObfuscator.com VM)`, which does name its
// own protector. An Obscura artifact (`--!nocheck`, `--!nolint`, `-- Obscura [16 hex]`) stays
// named, which is the case this function exists for.
function brandNamed(source) {
  const block = leadingComment(source);
  let body = null;
  for (const b of NAMED_ROWS) {
    for (const p of b.patterns) {
      if (!p.body) {
        if (p.re.test(block)) return b.brand;
        continue;
      }
      // an entitled shape row is a body shape, so it reads the body: same window and same
      // own-header blanking the dispatcher's detector uses, or the two layers would name
      // different brands for one file.
      if (body === null) body = withoutOwnHeader(source.slice(0, SCAN_TOKEN));
      if (p.re.test(body)) return b.brand;
    }
  }
  return null;
}

function shapeScore(source) {
  const head = source.trimStart().slice(0, 4000);
  for (const s of V14_SHAPES) {
    if (!head.startsWith(s.start)) continue;
    const hay = s.window ? source.slice(0, s.window) : source;
    if (!s.re.test(hay)) continue;
    // the shape that fired is not entitled to name the file while its own brand is written
    // in it: say nothing rather than credit the wrong protector.
    if (s.weak && namedByAnotherProtector(source)) return 0.0;
    return s.score;
  }
  return 0.0;
}

function detectLuraph14(source) {
  const m = LURAPH_HEADER.exec(source.slice(0, N.luraph_header_window));
  if (!m) return shapeScore(source);
  if (m[1] === '14') {
    if (m[2] === '7' || m[2] === '8' || m[2] === '9') return 1.0;
    return 0.5;
  }
  return 0.0;
}

function restoreHeaderNewline(source) {
  const m = HEADER_LINE_RE.exec(source);
  if (m) {
    const end = m.index + m[0].length;
    const next = source[end];
    if (next !== '' && next !== '\n' && next !== '\r') {
      return source.slice(0, end) + '\n' + source.slice(end).replace(/^[ \t]+/, '');
    }
  }
  return source;
}

const PLUGINS = [
  {
    name: 'luraph_v15',
    label: 'Luraph v15',
    detect: detectLuraph,
  },
  {
    name: 'luraph_v14',
    label: 'Luraph v14.x',
    detect: detectLuraph14,
  },
];

const UNKNOWN_SHELL_RES = SIG.unknown_shell.banner.map((p) => new RegExp(p, 'i'));

// The same scrub auto-decompile.py's without_own_header() and this file's leadingComment() do,
// for the one window the banner rules read: the contiguous comment block at the very top, with
// our own report lines blanked out (the line stays, so everything below keeps its place).
// Measured on the shipped build with the #250 header on a file: re-running one of our own
// deliveries whose protector banner had been stripped still read
// `-- obfuscator: PSU Obfuscator v4.0.A` - the line WE wrote - as that file's protector, and
// answered 「no engine for this one, behaviour trace only」 while the dispatcher's [分析] line,
// which filters, said nothing protected at all. A report line is not evidence about the user's
// file (#93/#198/#199 class), so the shared reader blanks it before any rule runs.
function withoutOwnHeader(source) {
  const lines = splitLines(source);
  let inBlock = true;
  return lines.map((line) => {
    if (!inBlock) return line;
    const s = line.trim();
    if (s.startsWith('--') && OWN_HEADER.some((re) => re.test(s))) return '';
    if (s && !s.startsWith('--')) inBlock = false;
    return line;
  }).join('\n');
}

// The ONE place the 「a shell we can name but have no engine for」 rule is applied. It used to
// live twice: here, and as a looser copy inside src/fingerprint.js that only accepted a brand
// line ending in `[`, `(`, a newline or the end of the scan. A protector that writes
// `PSU Obfuscator 4.0.A | https://…` inside a string therefore got named by this file and called
// `unknown` by that one, in the same run, for the same bytes (bug #250). Both readers now ask this
// function, so the only way their verdicts can differ is the job they are doing.
//
// One narrowing on purpose, and it is the table's own stated rule (`unknown_shell._evidence`:
// naming a protector is a claim about the user's file, so the line has to prove it) plus the one
// shape its second row leaves open. `Packer: VoidVault` is a product label, and a bare
// `protector wrote here` is English - the row allows `keyword:` or a space before the name, so
// which of the two it read is decided here by that separator. Measured with the #250 tests: the
// filler sentence `nothing a protector wrote here` otherwise yields the name `wrote here`, which
// both readers would then have agreed to print as this script's protector - and a readable file
// that is believed to be protected gets *executed*, which is not an announcement-only change.
// Proofs therefore are: a version, a `[bracket]` or a URL beside the name (row 1), or the name
// sitting directly after a colon (row 2).
// Returns { name, version, label } for the first banner that proves a brand, null otherwise.
function provableBannerBrand(source) {
  const head = withoutOwnHeader(source.slice(0, SIG.scan.banner_bytes));
  for (const rx of UNKNOWN_SHELL_RES) {
    const m = rx.exec(head);
    if (!m) continue;
    const name = (m[1] || '').trim();
    if (!name) continue;
    const version = (m[2] || '').trim();
    const proof = (m[3] || '').trim();
    const at = m[0].indexOf(name);
    const labelled = at > 0 && m[0].slice(0, at).trim().endsWith(':');
    if (!version && !proof && !labelled) continue;
    // Luraph is not a shell without an engine: the plugins above own it, and the row that names
    // it must not be re-read as some other brand (`Luraph Obfuscator v15.0` through the
    // `obfuscator:` rule alone yields the name `v15.0`).
    if (/luraph/i.test(m[0])) return null;
    return { name, version: version || null, label: `${name}${version ? ' v' + version : ''}` };
  }
  return null;
}

// The capability half of the sentence a named brand gets. NO_ENGINE_HERE is exported
// because deob.js tests that same sentence to decide whether a trace may be reported as a
// lift: two copies of a string that one reader prints and another reader matches is exactly
// how #250 started.
const NO_ENGINE_HERE = 'no engine for this one, behaviour trace only';

// Whether this machine can lift a brand it can name. An engine we may ship lives under
// decompiler-tools/, and the ones the licence does not let us ship (PSU publishes none at
// all) the user places in external/ themselves - so this is a question about the disk, and
// it is asked there rather than assumed here.
function brandCapability(brand) {
  const e = ENGINES.engineForBrand(brand);
  if (!e || !ENGINES.available(e)) return NO_ENGINE_HERE;
  return `engine for this one installed: --engine ${e.name}`;
}

function detect(source) {
  let best = { plugin: null, confidence: 0 };
  for (const p of PLUGINS) {
    const c = p.detect(source);
    if (c > best.confidence) best = { plugin: p, confidence: c };
  }
  if (best.confidence < 0.5) {
    // known obfuscators this tool has no engine for: say so instead of "unknown".
    // Same phrasings the dispatcher's [分析] line uses, so the two verdicts can only
    // differ because the layers do different jobs, not because one copy drifted.
    //
    // Whether one exists is a fact about this machine, not about the table: an engine the
    // licence lets us ship lives under decompiler-tools/, and the ones it does not (PSU) the
    // user places in external/ themselves. Saying "no engine for this one" after somebody
    // has installed exactly that engine would be the same self-contradiction #250 was about,
    // only pointed at our own capability line instead of a brand name.
    const b = provableBannerBrand(source);
    if (b) {
      return { plugin: { name: 'generic', label: `${b.label} (${brandCapability(b.name)})` }, confidence: 0 };
    }
    return { plugin: { name: 'generic', label: 'unknown obfuscator (behaviour trace only)' }, confidence: 0 };
  }
  return { plugin: best.plugin, confidence: best.confidence };
}

function byName(name) {
  const p = PLUGINS.find(x => x.name === name);
  if (!p) throw new Error(`Unknown obfuscator '${name}' (known: ${PLUGINS.map(x => x.name).join(', ')})`);
  return p;
}

module.exports = { detect, byName, restoreHeaderNewline, brandNamed, provableBannerBrand,
                   PLUGINS, NO_ENGINE_HERE, brandCapability };

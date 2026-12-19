'use strict';
// Classify a devirtualized output by scanning for explicit unresolved markers and
// by what the sandbox run itself reported (where it stopped, what it had to assume).
// Purely diagnostic: never edits code, only reports (spec section 11).

const { t, visible } = require('./i18n');
const { markers } = require('./luraph_macros');
const { splitLines } = require('./eol');
const vmguard = require('./vmguard');
const FULLY = 'FULLY_RESOLVED';
const PARTIAL = 'PARTIALLY_RESOLVED';
// p693 three-state model: a behaviour trace is its own claim class. It observed what the
// script DID; it never restored what the script IS, so it is neither PARTIAL (some lift
// landed) nor FULLY. UNRESOLVED stays for zero-restore pass-through (a trace that produced
// no readable lines at all is still UNRESOLVED - there is nothing to observe either).
const TRACE_ONLY = 'TRACE_ONLY';
const UNRESOLVED = 'UNRESOLVED';

// One line per Luraph loader VM whose protos this run left out of the conservation count; the
// number it carries is how many protos the count below does NOT cover. Written by
// core/obfuscators/luraph_v15/devirt.py (the non-payload branch of lift_program).
const EXCLUDED_PROTOS = /, (\d+) protos: not part of the script, not lifted\)/g;

function excludedProtos(text) {
  let total = 0;
  for (const m of text.matchAll(EXCLUDED_PROTOS)) total += Number(m[1]);
  return total;
}

function classify(text, opts = {}) {
  const count = (re) => (text.match(re) || []).length;
  // splitLines, not `split('\n')`: a script that ends its lines at a lone CR is one giant
  // "line" to the latter, and `meaningful === 0` below is the difference between PARTIALLY and
  // UNRESOLVED - a file with real statements in it would be reported as carrying nothing.
  const lines = splitLines(text);
  const report = {
    lines: lines.length,
    runtimeStubs: count(/error\("Luraph runtime function/g),
    unexploredSuccessors: count(/error\("devirt: unexplored successor/g),
    otherDevirtGuards: count(/error\("devirt:(?! unexplored successor)/g),
    // The v15 macro vocabulary the file ships. The AST cleanup hands over the list it
    // saw before it dropped the marker prelude, so this survives the strip.
    markers: (opts.markers || []).length ? opts.markers.slice() : markers(text),
    macroBlockRemoved: !!opts.macroBlockRemoved,
    // What the run itself reported. Neither is visible in the lifted text: the trace
    // tidy removes both lines, so the caller has to hand them over.
    runStatus: opts.runStatus || '',
    assumed: (opts.assumed || []).slice(),
    excludedProtos: excludedProtos(text),
  };
  // Quality review v2.1 R-01 / D-01: a self-written VM whose dispatch loop survives into the
  // delivered text carries no devirt marker, so the marker-only test below signed it FULLY.
  // Scan the delivered bytes structurally; only S4/S5 (a real interpreter) are decisive, and the
  // result is reported with line numbers instead of being a bare boolean.
  const vm = vmguard.scan(text);
  report.vmSignals = vm.signals;
  const guards = report.unexploredSuccessors + report.otherDevirtGuards;
  const meaningful = lines.filter((l) => l.trim() && !l.trim().startsWith('--')).length;
  const stopped = report.runStatus && report.runStatus !== 'finished';
  let status;
  if (meaningful === 0) status = UNRESOLVED;
  // 2026-11-07 (p691, the cell p690 left as the headline): a run that lifted one clean proto out
  // of a 170,950 B Luraph v15 file delivered `print("hello")` signed 完全還原 while four lines up
  // the same file said 27 protos were left out of that count and never lifted. The triple only
  // accounts for what the run chose to look at, so protos excluded from the accounting are a
  // signal of their own - measured 2026-11-07 (scratch/p691_loader_vm_scan.json): the excluded set
  // is 27 protos on one real input and 30 on another, so "not part of the script" is this run's
  // guess about the input, not a proven property of the loader. Nothing here re-widens the
  // FULLY_RESOLVED definition; it adds a case where the claim is refused.
  else if (report.runtimeStubs || guards || stopped || report.assumed.length || report.excludedProtos || vm.detected) status = PARTIAL;
  else status = FULLY;
  return { status, report };
}

function markerLines(report) {
  if (!report || !report.markers || !report.markers.length) return '';
  const out = [`-- ${t('hdrMarkers')}: ${report.markers.join(', ')}`, `-- ${t('hdrMarkersNote')}`];
  if (report.macroBlockRemoved) out.push(`-- ${t('hdrMacroBlock')}`);
  return out.join('\n') + '\n';
}

const ASSUMED_SHOWN = 8;

function header({ status, report = {}, traceOnly, noDevirt, noFeature, brand, cov }) {
  // first line stays English (machine-readable); detail lines follow the active language
  const out = [`-- Devirtualization status: ${status} (${t(status)})`];
  // The brand the terminal named has to travel with the file: a copy of a restored script is
  // what a user keeps, forwards and re-runs, and it used to carry no name at all while the
  // console two lines up had said `PSU Obfuscator v4.0.A`. Naming is not claiming: the status
  // line above still says what this build did to it (#250).
  if (brand) out.push(`-- ${t('hdrObf')}: ${brand}`);
  if (report.runStatus && report.runStatus !== 'finished') {
    // The counts below only see markers that survived into the text. A run that
    // stopped early leaves nothing behind to count, so say where it stopped
    // before the zeroes can be read as "nothing left to do".
    out.push(`-- run status: ${report.runStatus}`);
    out.push(`-- ${t('hdrRunStatus')}`);
  }
  if (status !== FULLY && status !== TRACE_ONLY) {
    out.push(`-- ${t('hdrStub')}: ${report.runtimeStubs}`);
    out.push(`-- ${t('hdrSucc')}: ${report.unexploredSuccessors}`);
    out.push(`-- ${t('hdrOther')}: ${report.otherDevirtGuards}`);
  }
  if (report.excludedProtos) {
    // Said in the header, not only in the body: the body line names the loader VM it came from,
    // and a reader who only opens the first screen of a delivered file must still learn that the
    // conservation numbers below do not cover these protos.
    out.push(`-- ${t('hdrExcluded')}: ${report.excludedProtos}`);
    out.push(`-- ${t('hdrExcludedWhy')}`);
  }
  if (report.vmSignals && report.vmSignals.length) {
    // Structural VM residue: a dispatch loop / opcode table that survived into the delivered
    // text. Report every signal with its line so the capped status is auditable, not a bare guess.
    const dec = report.vmSignals.filter((s) => s.id === 'S4' || s.id === 'S5');
    if (dec.length) {
      out.push(`-- ${t('hdrVmSignal', dec.map((s) => `${s.id}@${s.line}`).join(', '))}`);
      out.push(`-- ${t('hdrVmWhy')}`);
    }
  }
  if (report.assumed && report.assumed.length) {
    out.push(`-- ${t('hdrAssumed')}: ${report.assumed.length}`);
    for (const a of report.assumed.slice(0, ASSUMED_SHOWN)) out.push(`--   ${a.slice(0, 120)}`);
    if (report.assumed.length > ASSUMED_SHOWN) out.push(`--   ... (${report.assumed.length - ASSUMED_SHOWN} more)`);
  }
  if (cov) {
    // Independent constant-coverage evidence (src/bcconsts.js). Said in the header because
    // the FULLY claim above is only as strong as this check: a decompiler that drops a
    // statement leaves no marker for classify() to count.
    if (cov.unknown) {
      out.push(`-- ${t('hdrCoverageUnknown')}`);
    } else if (cov.ok) {
      out.push(`-- ${t('hdrCoverage')}: ${cov.checkedStrings}s/${cov.checkedNumbers}n`);
    } else {
      out.push(`-- ${t('hdrCoverageFail')}: ${cov.missingStrings.length}s/${cov.missingNumbers.length}n`);
      // missing constants are bytes from the INPUT file - neutralised like every other
      // quote of stranger text before it becomes a header line a reader trusts
      for (const s of cov.missingStrings.slice(0, 3)) out.push(`--   ${JSON.stringify(visible(s)).slice(0, 80)}`);
      for (const n of cov.missingNumbers.slice(0, 3)) out.push(`--   ${n}`);
    }
  }
  if (traceOnly) {
    // A behaviour trace has no devirt guards to count, so classify() alone would
    // read it as a clean lift. Say plainly that this is only what the VM did - and say it
    // as something else when no lift ever ran: the first wording reported a devirtualization
    // this run never began. `noFeature` is the second, separate finding - the code itself
    // showed no protection shape, so the trace is all there is and the original file holds
    // more than this one does.
    out.push(`-- ${t(noDevirt ? 'hdrNoDevirt' : 'hdrTrace')}`);
    if (noDevirt && noFeature) out.push(`-- ${t('hdrNoFeature')}`);
  }
  return out.join('\n') + '\n' + markerLines(report);
}

module.exports = { classify, header, markerLines, FULLY, PARTIAL, TRACE_ONLY, UNRESOLVED };

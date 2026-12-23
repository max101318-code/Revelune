'use strict';
// One protected script, start to finish: load -> partial evaluation -> IR -> decompiler -> clean-up -> names -> source text.
// A file can hold several programs and unprotected statements beside them (vm/parts.js): they go through this one by one up to the clean-up.
// lib/cli/worker.js runs this inside a worker thread with a large stack; everything here is synchronous.

const { load } = require('./vm/load');
const { readSource } = require('./vm/source');
const { partsOf, join } = require('./vm/parts');
const { exportProgram } = require('./vm/lift');
const { hostOf, namesOfProgram, namesOfSource, asksFor } = require('./vm/hosts');
const { decompile } = require('./dec');
const { sComment, devirtualizerError } = require('./dec/ast');
const { removeProtection } = require('./dec/cleanup');
const { improve } = require('./dec/idioms');
const { renameLocals, separateNames } = require('./dec/names');
const { DIALECT_OF_HOST } = require('./lang/dialects');
const { parse } = require('./lang/parser');
const { print, comment } = require('./lang/printer');
const { problemOf } = require('./check');
const { internalError } = require('./bugs');

const DEFAULTS = { dialect: 'auto', keepProtection: false, rename: true, budgetMs: 240000, onProgress: () => {} };

class Stopwatch {
  /** onPhase(name) is called when a phase begins */
  constructor(onPhase) {
    this.onPhase = onPhase;
    this.ms = {};
    this.started = process.hrtime.bigint();
  }

  run(name, work) {
    this.onPhase(name);
    const start = process.hrtime.bigint();
    try {
      return work();
    } finally {
      this.ms[name] = (this.ms[name] || 0) + Number(process.hrtime.bigint() - start) / 1e6;
    }
  }

  total() {
    return Number(process.hrtime.bigint() - this.started) / 1e6;
  }
}

/** The program's functions, counted the way a user cares about: his own code separately from the protection's. */
function countFunctions(program) {
  const counts = { functions: 0, complete: 0, protection: 0, failures: [] };
  for (const fn of Object.values(program.fns)) {
    if (fn.kind === 'protection') {
      counts.protection++;
      continue;
    }
    counts.functions++;
    if (fn.complete) counts.complete++;
    else for (const failure of fn.failures) counts.failures.push({ fn: fn.id, block: failure.block, msg: failure.msg });
  }
  return counts;
}

/** A script without any code: its main function does nothing but return. */
function isEmpty(program) {
  const main = program.fns[program.main];
  const idle = block => !block.stmts.length && (block.term.t === 'goto' || (block.term.t === 'return' && !block.term.e.length));
  return Boolean(main && main.complete && main.blocks && Object.values(main.blocks).every(idle));
}

/** The reader should know that the result does more than the file it was made from. */
function correction({ corrected, repaired }) {
  const notes = [];
  if (repaired) notes.push(`-- The protected file is damaged: ${repaired}. This is the result for the script without the damage.`);
  if (corrected) {
    const places = corrected === 1 ? 'in one place' : `in ${corrected} places`;
    notes.push(`-- No host can load the protected script: Luraph left out the parentheses of ("text"):find(...) ${places}. They are back in this result.`);
  }
  return notes.length ? `${notes.join('\n')}\n\n` : '';
}

function header(report) {
  if (report.empty) return '-- The protected script contains no code: its main function returns at once.\n';
  if (!report.incomplete) return '';
  if ((report.virtualised && !report.functions) || report.unreached) {
    const lines = ['Only the protection code was recovered, the program itself was not reached.'];
    if (report.unreached) lines.push(report.unreached);
    if (report.conversation) {
      lines.push('Before that it made these requests (the mock host answers them, nothing is sent) and showed these messages:');
      lines.push(...report.conversation);
    }
    return `${comment(lines.join('\n')).join('\n')}\n\n`;
  }
  const lines = report.problem ? [`-- There is a problem with this result: ${report.problem}`] : [], gaps = report.functions - report.complete;
  if (gaps) lines.push(`-- ${gaps} of ${report.functions} functions could not be recovered completely; the gaps are marked with error("devirtualizer: ...")`);
  return lines.join('\n') + '\n\n';
}

/** Statements from the loader of a protected program: they run before it, and the reader has to see where they end. */
function introduced(note, list) {
  const statements = list.map(s => ({ ...s }));
  statements[statements.length - 1].endsParagraph = true;
  return [sComment(note), ...statements];
}

/** Errors while a script is read or started get a report as well: the version is known even if nothing else is. */
function reporting(work) {
  try {
    return work();
  } catch (error) {
    error.report = { version: error.version || null, ...(error.attempts ? { attempts: error.attempts } : {}) };
    throw error;
  }
}

/**
 * Loads and evaluates the parts of a file (vm/parts.js) one after the other: part.program becomes the IR of a program, part.ast the code of
 * everything that needs no decompiler. What is found out about the functions goes to the report.
 * @returns {{names: Set<string>, host: string}} what the script reads from its host, and the host that could start it
 */
function evaluateParts(file, parts, { report, opts, watch }) {
  const names = new Set(), programs = parts.filter(part => part.protected);
  let host = null;
  // a program that is missing next to others counts as a function with a gap
  const missing = (part, reason) => {
    report.functions++;
    report.failures.push({ fn: 'main', block: null, msg: reason });
    part.ast = parse('');
    part.ast.main.body = devirtualizerError(`a protected program of this file is missing here: ${reason}`);
  };
  const start = part => {
    try {
      return watch.run('load', () => reporting(() => load(file, { input: part, ...(opts.date === undefined ? {} : { date: opts.date }) })));
    } catch (error) {
      part.failed = true;
      if (!error.expected || programs.every(p => p.failed)) throw error; // nothing of the file can be recovered
      missing(part, error.message);
      return null;
    }
  };
  const notReached = loaded => {
    report.unreached = loaded.unreached;
    if (loaded.conversation.length) report.conversation = loaded.conversation;
  };
  for (const part of parts) {
    const loaded = part.protected ? start(part) : { plain: part.source };
    if (!loaded) continue;
    if (loaded.added) {
      part.added = loaded.added;
      report.added = (report.added || 0) + loaded.added.length;
    }
    if (loaded.plain) {
      // only the header or the loader was Luraph's, or the code stands beside the program: there is no VM to remove, it just gets formatted
      if (part.protected) part.ast = watch.run('parse', () => parse(loaded.plain, { dialect: DIALECT_OF_HOST[loaded.profile] }));
      namesOfSource(part.ast).forEach(name => names.add(name));
    } else if (loaded.unreached && programs.length > 1) {
      missing(part, loaded.unreached);
    } else if (loaded.unreached && !opts.keepProtection) {
      // evaluating the prologue would only show what the clean-up removes, and can take minutes: the output says why the program is missing
      const msg = `only protection code was found, not the program itself: ${loaded.unreached}`;
      notReached(loaded);
      report.protection++;
      report.failures.push({ fn: 'main', block: null, msg });
      part.ast = parse('');
      part.virtualised = true;
    } else {
      part.program = watch.run('evaluate', () => exportProgram(loaded, {
        budgetMs: opts.budgetMs - (watch.ms.evaluate || 0),
        onFunction: functions => opts.onProgress({ phase: 'evaluate', functions }),
      }));
      namesOfProgram(part.program).forEach(name => names.add(name));
      part.left = (loaded.left || []).filter(({ name }) => asksFor(part.program, name)).map(({ statement }) => statement);
      const { functions, complete, protection, failures } = countFunctions(part.program);
      // why the program behind a prologue was not reached: then only the prologue is there, which is protection code and nothing else
      if (loaded.unreached) notReached(loaded);
      if (!functions || loaded.unreached) {
        const msg = ['only protection code was found, not the program itself', loaded.unreached].filter(Boolean).join(': ');
        failures.push({ fn: String(part.program.main), block: null, msg });
      }
      if (!functions && programs.length > 1) report.functions++;
      report.functions += functions;
      report.complete += complete;
      report.protection += protection;
      report.failures.push(...failures);
      part.failures = failures;
      part.virtualised = true;
    }
    if (part.protected) host = host || loaded.profile;
  }
  return { names, host: host || 'roblox' };
}

/** Functions whose only gaps were arms that never run, as the clean-up has proved, are complete. */
function closeGaps(report, part, removed) {
  const closed = new Set(removed.flatMap(({ gaps }) => gaps || []));
  report.complete += closed.size;
  report.failures = report.failures.filter(failure => !(part.failures.includes(failure) && closed.has(failure.fn)));
}

/** A function that the decompiler could not write because of a bug is a gap like those the evaluator leaves, and so are the functions inside. */
function addGap(report, part, error, lost) {
  const failure = { fn: lost.id, block: null, msg: internalError(error) }, { fns } = part.program;
  part.failures.push(failure);
  report.failures.push(failure);
  report.stack = report.stack || error.stack;
  const isInside = fn => fn === lost || (Boolean(fns[fn.parent]) && isInside(fns[fn.parent]));
  for (const fn of Object.values(fns)) {
    if (!fn.complete || !isInside(fn)) continue;
    fn.complete = false;
    if (fn.kind !== 'protection') report.complete--;
  }
}

/** The parts of a file as one script. */
function joinParts(parts) {
  const bodies = parts.map(({ ast, added, left, protected: isProgram }) => {
    const { body } = ast.main || ast;
    if (left && left.length) body.unshift(...introduced('the loader of the protected script leaves this for the program:', left));
    if (added) body.unshift(...introduced('added to the loader of the protected script by somebody, runs before the program:', added));
    return { body, isProgram };
  });
  return parts.length === 1 ? parts[0].ast : { main: { t: 'func', params: [], va: true, body: join(bodies) } };
}

/**
 * @param {string} file path of the protected script
 * @param {object} options dialect, keepProtection, rename: see the command line; budgetMs: time for the evaluator;
 *   onProgress({ phase, begins } | { phase, functions }): what is being done, and how many functions have been evaluated
 * @returns {{source: string, report: object}} source: byte string; report: see docs/command-line.md
 */
function deobfuscate(file, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  const watch = new Stopwatch(phase => opts.onProgress({ phase, begins: true }));
  const { parts, corrected, repaired } = watch.run('load', () => reporting(() => {
    const input = readSource(file);
    return { parts: partsOf(input), corrected: input.corrected, repaired: input.repaired };
  }));
  const report = { version: parts[0].version || null, profile: null, dialect: null, virtualised: false, functions: 0, complete: 0, protection: 0, failures: [] };
  const programs = parts.filter(part => part.protected).length;
  if (programs > 1) report.programs = programs;
  if (corrected) report.corrected = corrected;
  if (repaired) report.repaired = repaired;

  const { names, host } = evaluateParts(file, parts, { report, opts, watch });
  report.virtualised = parts.some(part => part.virtualised);
  report.profile = hostOf(names, host);
  report.dialect = opts.dialect === 'auto' ? DIALECT_OF_HOST[report.profile] || 'luau' : opts.dialect;
  const leftOut = new Map(); // work -> why a part of it was left out: a bug that makes the result harder to read, but not wrong
  const leaveOut = work => error => {
    if (!leftOut.has(work)) leftOut.set(work, `a part of the ${work} was left out, ${internalError(error)}`);
    report.stack = report.stack || error.stack;
  };
  for (const part of parts) {
    if (!part.program) continue;
    part.ast = watch.run('decompile', () => decompile(part.program, { dialect: report.dialect, onError: (error, fn) => addGap(report, part, error, fn) }));
    if (opts.keepProtection) continue;
    const removed = watch.run('cleanup', () => removeProtection(part.ast, { dialect: report.dialect, profile: report.profile, onError: leaveOut('clean-up') }));
    report.removed = (report.removed || []).concat(removed);
    closeGaps(report, part, removed);
  }
  if (report.virtualised) report.empty = parts.every(part => part.program && isEmpty(part.program));
  const ast = joinParts(parts);
  const { profile, dialect } = report;
  // a virtualised script always has a main function of its own: none at all means that it was not reached
  report.incomplete = report.functions - report.complete;
  if (report.virtualised && (!report.functions || report.unreached)) report.incomplete = Math.max(1, report.incomplete);

  watch.run('idioms', () => improve(ast, { dialect, profile, onError: leaveOut('simplification') }));
  watch.run('names', () => (opts.rename ? renameLocals(ast, { target: profile, onError: leaveOut('choice of names') }) : separateNames(ast)));
  const text = watch.run('print', () => print(ast, { dialect }));
  const note = correction(report), hasGaps = report.incomplete > 0, isLost = !text.trim() && report.virtualised && !report.empty && !hasGaps;
  const found = watch.run('check', () => (isLost ? 'nothing of the program is left after the clean-up'
    : problemOf(text, dialect, { isWhole: !hasGaps && !opts.keepProtection && !leftOut.size, above: (hasGaps ? 3 : 2) + note.split('\n').length - 1 }))); // see header()
  if (found || leftOut.size) {
    report.problem = [...leftOut.values(), ...(found ? [found] : [])].join('; ');
    report.incomplete = report.incomplete || 1;
    report.failures.push({ fn: 'main', block: null, msg: report.problem });
  }
  report.lines = text.split('\n').length;
  report.ms = Object.fromEntries(Object.entries(watch.ms).map(([name, ms]) => [name, Math.round(ms)]));
  report.ms.total = Math.round(watch.total());
  report.cpuMs = process.threadCpuUsage ? Math.round((process.threadCpuUsage().user + process.threadCpuUsage().system) / 1000) : report.ms.total;
  return { source: note + header(report) + text, report };
}

module.exports = { deobfuscate };

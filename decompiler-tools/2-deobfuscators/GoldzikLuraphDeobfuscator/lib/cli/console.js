'use strict';
// What the user sees: one line per finished script, and while scripts are running a status line on terminals.
const path = require('path');

const HOSTS = { roblox: 'Roblox', fivem: 'FiveM', luajit: 'LuaJIT', lua51: 'Lua 5.1', lua52: 'Lua 5.2', lua53: 'Lua 5.3', lua54: 'Lua 5.4' };
const LABELS = { ok: 'ok', plain: 'no VM', incomplete: 'incomplete', failed: 'FAILED', different: 'different' };
const PHASES = {
  load: 'unpacking', evaluate: 'evaluating the interpreter', decompile: 'decompiling', cleanup: 'removing the protection', idioms: 'simplifying',
  names: 'choosing names', print: 'printing', check: 'checking the result', verify: 'comparing the behaviour',
};

const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const seconds = ms => (ms < 100000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.round(ms / 1000) % 60} s`);

/** "3 of 120 functions have gaps ..." - what is wrong with a result, or what it contains */
function contents(r) {
  if (r.empty) return 'the script contains no code';
  if (!r.virtualised) return `plain code without a VM, ${count(r.lines, 'line')}`;
  if (!r.functions || r.unreached) return `only its protection code could be reached, not the program itself${r.unreached ? `: ${r.unreached}` : ''}`;
  if (r.complete < r.functions) return `${r.incomplete} of ${count(r.functions, 'function')} ${r.incomplete === 1 ? 'has' : 'have'} gaps, marked with error("devirtualizer: ...")`;
  return `${count(r.functions, 'function')}, ${count(r.lines, 'line')}`;
}

const isDifferent = entry => Boolean(entry.verify) && entry.verify.kind === 'different';
/** Is there nothing the user has to look at? */
const wentWell = entry => (entry.state === 'ok' || entry.state === 'plain') && !isDifferent(entry);

// Messages can contain text of the script: bytes of UTF-8, and it must neither break the line nor control the terminal.
function clean(text) {
  const decoded = /[\x80-\xff]/.test(text) && !/[^\x00-\xff]/.test(text) ? Buffer.from(text, 'latin1').toString('utf8') : text;
  return decoded.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]+/g, ' ');
}

/** entry: element of the report, see docs/command-line.md */
function resultLine(entry, width) {
  const label = LABELS[entry.state === 'ok' && isDifferent(entry) ? 'different' : entry.state];
  const head = `${label.padEnd(10)}  ${path.basename(entry.input).padEnd(width)}  ${seconds(entry.wallMs).padStart(7)}  `;
  if (entry.error) return head + (entry.version ? `Luraph ${entry.version}: ` : '') + clean(entry.error);
  const made = `Luraph${entry.version ? ` ${entry.version}` : ''}${entry.virtualised ? ` for ${HOSTS[entry.profile] || entry.profile}` : ''}`;
  const behaviour = entry.verify && `behaviour: ${entry.verify.verdict}`;
  return head + clean([`${made}: ${contents(entry)}`, entry.problem, behaviour].filter(Boolean).join('; '));
}

function summary(entries, ms) {
  const of = state => entries.filter(e => e.state === state).length;
  const parts = [`${of('ok') + of('plain')} of ${count(entries.length, 'script')} recovered completely`];
  if (of('incomplete')) parts.push(`${of('incomplete')} with gaps`);
  if (of('failed')) parts.push(`${of('failed')} failed`);
  const different = entries.filter(isDifferent).length;
  if (different) parts.push(`${different} ${different === 1 ? 'does' : 'do'} not behave like the original`);
  return `${parts.join(', ')} (${seconds(ms)})`;
}

class Console {
  constructor({ total, width, quiet, out = process.stdout, err = process.stderr }) {
    Object.assign(this, { total, width, quiet, out, err, finished: 0, running: new Map(), shown: false });
    this.live = !quiet && Boolean(err.isTTY);
    if (!this.live) return;
    this.timer = setInterval(() => this.draw(), 250);
    this.timer.unref();
  }

  start(input) { this.running.set(input, { since: Date.now() }); }
  progress(input, p) { Object.assign(this.running.get(input) || {}, p); }

  finish(input, entry) {
    this.running.delete(input);
    this.finished++;
    this.clear();
    if (!this.quiet || !wentWell(entry)) this.out.write(resultLine(entry, this.width) + '\n');
  }

  end(text) {
    clearInterval(this.timer);
    this.clear();
    if (text && !this.quiet) this.out.write(text + '\n');
  }

  // "3/12  big.lua: evaluating the interpreter, 123 functions, 12 s | other.lua: unpacking, 1 s"
  status() {
    const jobs = [...this.running].map(([input, { since, phase, functions }]) => {
      const steps = [PHASES[phase] || 'starting'];
      if (functions) steps.push(count(functions, 'function'));
      return `${path.basename(input)}: ${steps.concat(`${Math.round((Date.now() - since) / 1000)} s`).join(', ')}`;
    });
    return `${this.total > 1 ? `${this.finished}/${this.total}  ` : ''}${jobs.join(' | ')}`;
  }

  draw() {
    const room = (this.err.columns || 80) - 1, text = this.status();
    this.err.write(`\r${text.length > room ? text.slice(0, room - 3) + '...' : text}\x1b[K`);
    this.shown = true;
  }

  clear() {
    if (this.shown) this.err.write('\r\x1b[K');
    this.shown = false;
  }
}

module.exports = { Console, resultLine, summary, wentWell };

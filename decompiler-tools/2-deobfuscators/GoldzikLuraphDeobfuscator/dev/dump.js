'use strict';
/*
 * Evaluates a protected script and prints the residual graph of every function: what lib/vm/pe makes of it, before the decompiler.
 *
 *   node dev/dump.js <script> [--fn F12 | --main | --quiet] [--max N] [--hot] [--trace <pc>] [--date 2025-01-31] [--ir <file.json>]
 *                             [--seconds 45] [--fn-seconds 20] [--limit 55] [--stack]
 *
 *   --fn, --main    the graph of this function only; every function gets a line with its size, its time and what went wrong
 *   --quiet         no graphs at all
 *   --max           stop after this many nodes
 *   --hot           the instructions with the most variants, and which values keep the variants apart
 *   --trace         every visit of the instruction at this pc (of the function in --fn, else of the main function): its handler, the state
 *                   it starts with and what came out
 *   --date          the day a script sees whose key depends on it
 *   --ir            write the Program IR (see DESIGN.md) to this file instead, for lib/ir/ir.js, dev/code.js and dev/fuzz.js
 *   --seconds       time for the whole evaluation, --fn-seconds: for one function, --limit: for everything together
 *   --stack         internal errors end the run with their stack; normally they are one more reason for a gap
 */
const { Worker, isMainThread } = require('worker_threads');
const fs = require('fs');

const WITH_VALUE = ['--fn', '--max', '--trace', '--date', '--ir', '--seconds', '--fn-seconds', '--limit'];
const args = process.argv.slice(2);
const flag = name => args.includes(`--${name}`);
const option = (name, fallback) => (flag(name) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const say = text => fs.writeSync(1, text + '\n');
let left = Number(option('max', Infinity)); // nodes that may still be printed

if (isMainThread) {
  // checks of the host recurse as deep as the host allows: that needs a bigger stack than the main thread has
  const worker = new Worker(__filename, { argv: args, resourceLimits: { stackSizeMb: 256, maxOldGenerationSizeMb: 8000 } });
  const seconds = Number(option('limit', 55));
  const timer = setTimeout(() => { say(`stopped after ${seconds} s`); process.exit(3); }, 1000 * seconds);
  worker.on('error', error => { say(error.stack || String(error)); process.exitCode = 2; });
  worker.on('exit', () => clearTimeout(timer));
} else {
  main();
}

function main() {
  const { load } = require('../lib/vm/load');
  const { World } = require('../lib/vm/pe/world');
  const file = args.find((a, i) => !a.startsWith('--') && !WITH_VALUE.includes(args[i - 1]));
  const start = Date.now(), loaded = load(file, flag('date') ? { date: Date.parse(`${option('date')}T12:00:00Z`) / 1000 } : {}), ready = Date.now();
  if (loaded.plain) return say('no interpreter: only the header or the loader is that of the protector');
  if (loaded.unreached) say(`only the prologue, not the program: ${loaded.unreached}`);
  if (flag('ir')) return writeProgram(loaded, option('ir'));
  if (flag('trace')) trace(Number(option('trace')), option('fn', 'main'));
  const limits = { totalMs: 1000 * option('seconds', 45), fnMs: 1000 * option('fn-seconds', 20), inspect: true, lenient: !flag('stack') };
  const world = new World(loaded, limits).run();
  const end = Date.now();
  world.fns.forEach(printFunction);
  const nodes = world.fns.reduce((sum, fn) => sum + (fn.graph ? fn.graph.order.length : 0), 0);
  return say(`load ${ready - start} ms, evaluation ${end - ready} ms, ${world.fns.filter(fn => fn.complete).length} of ${world.fns.length} functions complete, ${nodes} nodes`);
}

function writeProgram(loaded, file) {
  const { exportProgram } = require('../lib/vm/lift');
  const { serialize, stats } = require('../lib/ir/ir');
  const program = exportProgram(loaded, { budgetMs: 1000 * option('seconds', 45) });
  fs.writeFileSync(file, serialize(program));
  say(JSON.stringify(stats(program)));
}

function printFunction(fn) {
  const show = require('../lib/vm/show');
  const g = fn.graph, only = option('fn', flag('main') ? 'main' : null);
  const size = g ? `${g.order.length} nodes, ${g.runs} visits, ${g.passes} passes` : 'no graph';
  say(`== ${fn.id}, parent ${fn.parent ? fn.parent.id : '-'}, ${fn.nups} upvalues, ${size}, ${Math.round(fn.ms)} ms, ${fn.complete ? 'complete' : 'INCOMPLETE'} ${fn.error || ''}`);
  if (!g) return;
  const failures = new Map();
  for (const [node, message] of g.failed) failures.set(message, [...(failures.get(message) || []), node.base ? node.base.pc : 'entry']);
  for (const [message, places] of failures) {
    say(`   ! ${message.slice(0, 200)} @ ${places.slice(0, 5).join(', ')}${places.length > 5 ? ` and ${places.length - 5} more` : ''}`);
  }
  if (flag('hot')) printHot(g);
  if (flag('quiet') || (only && fn.id !== only)) return;
  for (const node of g.order) if (left-- > 0) say(show.node(node));
}

/** The values that were asked for at an instruction, as a tree: component:number of values{value ...}. */
function printHot(g) {
  const show = require('../lib/vm/show');
  const tree = (place, depth) => {
    if (place.comp === undefined || depth > 3) return '';
    const kids = [...(place.kids || [[place.key, place.kid]])].slice(0, 5);
    return ` ${place.comp}:${place.size}{${kids.map(([key, kid]) => show.value(key) + tree(kid, depth + 1)).join(', ')}}`;
  };
  const bases = [...g.bases.values()].filter(b => b.count > 1).sort((a, b) => b.count - a.count).slice(0, 8);
  for (const b of bases) say(`   hot: pc ${b.pc}, ${b.count} variants${tree(b.tree, 0).slice(0, 700)}`);
}

function trace(pc, id) {
  const show = require('../lib/vm/show');
  const { Explorer } = require('../lib/vm/pe/explore'), { visit } = Explorer.prototype;
  const needs = node => { const list = []; for (let t = node.place.up; t; t = t.up) list.push(t.comp); return list.join(' '); };
  Explorer.prototype.visit = function visitAndTell(node) {
    if (!node.base || node.base.pc !== pc || this.fn.id !== id) return visit.call(this, node);
    say(`TRACE ${id} pc ${pc}, node ${node.id}, visit ${node.visits + 1}, ${handlerOf(this, node)}`);
    say(`  locals ${localsOf(node)}`);
    say(`  registers ${registersOf(node).slice(0, 1500)}`);
    visit.call(this, node);
    return say(`${show.node(node)}\n  needs ${needs(node)}, lost ${[...(node.lost || [])].join(' ')}${node.dead ? ', given up' : ''}`);
  };
}

/** The instruction of a node and its handler as source text. Interpreters whose instructions are records have no opcode to search for. */
function handlerOf(g, node) {
  const show = require('../lib/vm/show');
  const { handlerSource } = require('../lib/vm/pe/compile');
  const { make } = require('../lib/lang/printer');
  g.moveTo(node.memory); // the code may be encrypted in other states of the memory
  const { head, pc, code } = node.base, op = g.M.rootE[head.fetch.ops].get(pc);
  const text = `code ${code.map(show.value).join(' ')}`;
  return typeof op === 'number' ? `${text}\n${make({ name: b => `${b.name}_${b.id}` }).blk(handlerSource(head, op))}` : text;
}

function localsOf(node) {
  const show = require('../lib/vm/show');
  const { unit } = node.base.head, names = new Map([...unit.slots].map(([binding, slot]) => [slot, `${binding.name}_${binding.id}`]));
  return unit.persistent.map((slot, j) => `${names.get(slot)}=${show.value(node.state.S[j])}`).join(' ');
}

function registersOf(node) {
  const show = require('../lib/vm/show');
  const { CH } = require('../lib/vm/pe/state');
  const list = [];
  node.state.R.forEach((chunk, i) => {
    for (let j = 0; chunk && j < CH; j++) if (chunk[j] !== undefined) list.push(`r${i * CH + j}=${show.value(chunk[j])}`);
  });
  return list.join(' ');
}

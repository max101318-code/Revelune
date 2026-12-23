'use strict';
/*
 * How close do the guessed names come to the ones the author chose?
 *
 *   node test/bench/names.js <file.lua|directory>... [--target roblox] [--pairs N] [--kind other,neutral] [--role param] [--why <name>] [--out <dir>]
 *
 * Takes unprotected scripts, forgets the names of all local variables, runs lib/dec/names.js and compares the result with the original:
 *   exact     the same name; case, "_" in front and digits at the end do not count
 *   same      the same words once abbreviations are spelled out: char / character, hrp / rootPart, btn / button, ok / success
 *   part      at least one word in common: closestPlayer / player
 *   neutral   a name that claims nothing: value, text, list, callback, arg2 ...
 *   other     something else: a synonym at best, a misleading name at worst
 *
 *   --pairs   the most frequent pairs "original -> guessed" (of the kinds in --kind, default other and neutral)
 *   --why     everything the pass knew about the variables called <name> in the original
 *   --out     write the renamed scripts to this directory, to read them
 */
const fs = require('fs');
const path = require('path');
const { parse } = require('../../lib/lang/parser');
const printer = require('../../lib/lang/printer');
const { renameLocals, Assigner } = require('../../lib/dec/names');
const { Namer } = require('../../lib/dec/naming/infer');
const { words } = require('../../lib/dec/naming/words');
const { walk, declared, loopVars } = require('../../lib/dec/scope');

// Usual abbreviations and exchangeable words, spelled out. Several words are written with spaces.
const SPELLED = {
  plr: 'player', plrs: 'players', p: 'player', lp: 'local player', lplr: 'local player', me: 'local player', client: 'local player', char: 'character', chr: 'character',
  hum: 'humanoid', humanoid: 'humanoid', hrp: 'root', cam: 'camera', cf: 'cframe', pos: 'position', dist: 'distance', dir: 'direction', vel: 'velocity', rot: 'rotation',
  btn: 'button', txt: 'text', str: 'text', string: 'text', lbl: 'label', img: 'image', bg: 'background', num: 'number', val: 'value', v: 'value', idx: 'index', i: 'index',
  j: 'index', k: 'key', msg: 'message', cfg: 'config', settings: 'config', options: 'config', opts: 'config', opt: 'option', args: 'arguments', arg: 'argument', params: 'parameters',
  param: 'parameter', cb: 'callback', func: 'callback', fn: 'callback', f: 'callback', conn: 'connection', con: 'connection', connections: 'connections', conns: 'connections',
  evt: 'event', ev: 'event', err: 'error', e: 'error', ok: 'success', succ: 'success', suc: 'success', res: 'result', ret: 'result', resp: 'response', req: 'request',
  dt: 'delta', deltatime: 'delta', temp: 'temporary', tmp: 'temporary', obj: 'object', inst: 'instance', ins: 'instance', desc: 'descendant', dmg: 'damage', hp: 'health',
  tbl: 'list', t: 'list', tab: 'tab', arr: 'list', array: 'list', table: 'list', max: 'maximum', min: 'minimum', amt: 'amount', qty: 'amount', cur: 'current', curr: 'current',
  prev: 'previous', init: 'initialize', calc: 'calculate', gui: 'gui', uis: 'user input service', ts: 'tween service', rs: 'run service', vim: 'virtual input manager',
  ws: 'workspace', nm: 'name', id: 'id', lvl: 'level', exp: 'experience', xp: 'experience', wp: 'waypoint', anim: 'animation', char1: 'character', tp: 'teleport', srv: 'server',
  info: 'info', cmd: 'command', cmds: 'commands', cnt: 'count', len: 'length', sz: 'size', col: 'color', clr: 'color', colour: 'color', elem: 'element', el: 'element',
  attr: 'attribute', attrs: 'attributes', sec: 'section', secs: 'seconds', mins: 'minutes', hrs: 'hours', ply: 'player', targ: 'target', tgt: 'target', closest: 'nearest',
  gameprocessed: 'processed', gpe: 'processed', gp: 'processed', gameprocessedevent: 'processed', json: 'json', data: 'data', cooldown: 'cooldown', cd: 'cooldown',
};
const PHRASES = [
  [/\bhumanoid root part\b|\broot part\b|\bhuman(oid)? root\b/g, 'root'], [/\bdelta time\b/g, 'delta'], [/\bgame processed( event)?\b/g, 'processed'],
  [/\berror message\b/g, 'error'], [/\bis enabled\b/g, 'enabled'], [/\bsucceeded\b/g, 'success'],
];
const NEUTRAL = /^(?:value|text|number|flag|list|callback|object|arg|args|fn|vector3|item|entry|entries|items|key|data|result|results|child|content|contents|config|state|total|count|index|name|response|instance|element|lookup|position|label|other|match|first|second|third|temp|tmp|info|message|handler|helpers|Module|module|char|extra|difference|offset|ratio|remainder|attribute|path|options|v\d*)$/;
const EMPTY = new Set(['the', 'a', 'my', 'new', 'get', 'is', 'on', 'to', 'of']);

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const bare = name => name.replace(/^_+(?=\w)/, '').replace(/[\d_]+$/, '').toLowerCase() || name;

function spelled(name) {
  const list = words(name.replace(/\d+$/, '') || name).map(w => w.toLowerCase()).map(w => (Object.prototype.hasOwnProperty.call(SPELLED, w) ? SPELLED[w] : w));
  let text = list.join(' ');
  for (const [pattern, word] of PHRASES) text = text.replace(pattern, word);
  return text.split(' ').filter(Boolean);
}

function compare(original, guess) {
  if (bare(original) === bare(guess)) return 'exact';
  const a = spelled(original), b = spelled(guess);
  if (same([...a].sort(), [...b].sort())) return 'same';
  if (NEUTRAL.test(guess.replace(/_?\d+$/, '')) || guess === '_') return 'neutral';
  const stem = w => w.replace(/(ies|es|s)$/, '');
  if (a.some(w => !EMPTY.has(w) && b.some(x => stem(x) === stem(w)))) return 'part';
  return 'other';
}

/** Replaces every local name by v1, v2, ... and returns binding -> original name. */
function blind(ast) {
  const original = new Map();
  const seen = b => {
    if (original.has(b)) return;
    original.set(b, b.name);
    b.name = 'v' + original.size;
  };
  walk((ast.main || ast).body, { stat: s => { declared(s).forEach(seen); loopVars(s).forEach(seen); }, func: f => f.params.forEach(seen) });
  return original;
}

const KINDS = ['exact', 'same', 'part', 'neutral', 'other'];

function measure(source, target) {
  const ast = parse(source), original = blind(ast);
  const roles = new Map();
  for (const v of new Namer(ast.main, target).c.vars.values()) roles.set(v.b, v.fn && v.role !== 'param' ? 'func' : v.role === 'num' || v.role === 'gen' ? 'loop' : v.role);
  renameLocals(ast, { target });
  const rows = [];
  for (const [b, name] of original) if (name !== '_') rows.push({ original: name, guess: b.name, role: roles.get(b) || 'local', kind: compare(name, b.name) });
  return { rows, ast };
}

function table(rows) {
  const line = (title, list) => {
    const share = kind => ((100 * list.filter(r => r.kind === kind).length) / (list.length || 1)).toFixed(1).padStart(9);
    console.log(title.slice(0, 33).padEnd(34) + String(list.length).padStart(6) + KINDS.map(share).join(''));
  };
  console.log(''.padEnd(34) + 'names'.padStart(6) + KINDS.map(k => k.padStart(9)).join(''));
  const files = [...new Set(rows.map(r => r.file))];
  if (files.length > 1) for (const f of files) line(f, rows.filter(r => r.file === f));
  for (const role of ['param', 'local', 'func', 'loop']) line('  ' + role, rows.filter(r => r.role === role));
  line('total', rows);
}

/** Prints what the pass knew about the variables with this original name. */
function explain(source, target, wanted) {
  const ast = parse(source), original = blind(ast), namer = new Namer(ast.main, target).infer();
  new Assigner(ast.main, namer);
  const print = printer.make({ name: b => b.name });
  const cut = s => s.replace(/\s+/g, ' ').slice(0, 120);
  for (const v of namer.c.vars.values()) {
    if (original.get(v.b) !== wanted) continue;
    console.log(`\n${wanted} -> ${v.b.name}   role ${v.role}, kind ${v.kind}, proposal ${v.name} (${Math.round(v.score)}), else ${(v.alts || []).join(', ')}`);
    for (const [name, o] of [...namer.candidates(v).m].sort((a, b) => b[1].s - a[1].s)) console.log(`    ${name} ${o.s.toFixed(0)} x${o.n}${o.alt ? ' else ' + o.alt : ''}`);
    for (const d of v.defs.slice(0, 5)) console.log(`    = ${d.e ? cut(print.ex(d.e)) : 'nil'}${d.i ? ' #' + d.i : ''}`);
    for (const u of v.uses.slice(0, 8)) console.log(`    ${u.r}: ${u.s ? cut(print.st(u.s)) : ''}`);
  }
}

function main() {
  const argv = process.argv.slice(2);
  const option = (name, fallback) => {
    const i = argv.indexOf('--' + name);
    return i < 0 ? fallback : argv.splice(i, 2)[1];
  };
  const target = option('target', 'roblox'), pairs = Number(option('pairs', 0)), why = option('why', null), role = option('role', null), out = option('out', null);
  const kinds = option('kind', 'other,neutral').split(',');
  const files = argv.flatMap(p => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).filter(f => /\.luau?$/.test(f)).map(f => path.join(p, f)) : [p]));
  const rows = [];
  for (const file of files) {
    const source = fs.readFileSync(file, 'latin1');
    if (why) {
      explain(source, target, why);
      continue;
    }
    const result = measure(source, target);
    for (const r of result.rows) rows.push({ ...r, file: path.basename(file) });
    if (out) {
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, path.basename(file)), printer.make({ name: b => b.name }).blk(result.ast.main.body), 'latin1');
    }
  }
  if (why) return;
  const wanted = role ? rows.filter(r => r.role === role) : rows;
  table(wanted);
  if (!pairs) return;
  const count = new Map();
  for (const r of wanted) if (kinds.includes(r.kind)) count.set(`${r.original} -> ${r.guess.replace(/_?\d+$/, '')}`, (count.get(`${r.original} -> ${r.guess.replace(/_?\d+$/, '')}`) || 0) + 1);
  for (const [pair, n] of [...count].sort((a, b) => b[1] - a[1]).slice(0, pairs)) console.log(`${String(n).padStart(5)}  ${pair}`);
}

module.exports = { measure, compare, blind };

if (require.main === module) main();

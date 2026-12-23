'use strict';
// deob.js as a user calls it: arguments, messages, exit codes, where the results go, and scripts of known contents from start to finish.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { generate } = require('./vmgen');
const { Suite, runSource, same } = require('./harness');
const { parseArguments, UsageError } = require('../lib/cli/arguments');
const { planFiles } = require('../lib/cli/plan');
const { Console, resultLine, summary, wentWell } = require('../lib/cli/console');
const { inParallel } = require('../lib/cli/schedule');
const { warning, compareBehaviour } = require('../lib/cli/verify');
const { run } = require('../lib/cli/worker');

const suite = new Suite('cli');
const CLI = path.join(__dirname, '..', 'deob.js');
const PROGRAM = 'local function add(a, b) return a + b end\nfor i = 1, 3 do print("sum", add(i, 10)) end\nprint(#"hello")';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deobf-cli-'));
const deob = (...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: dir });
  return { code: r.status, text: r.stdout + r.stderr };
};
const write = (name, content) => {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'latin1');
  return file;
};
const read = name => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), 'latin1') : '(no such file)');
const usageError = work => {
  try {
    work();
  } catch (e) {
    if (e instanceof UsageError) return e.message;
    throw e;
  }
  return 'no error';
};
const within = work => {
  const before = process.cwd();
  process.chdir(dir);
  try { return work(); } finally { process.chdir(before); }
};

// ---- arguments ------------------------------------------------------------------------------------------------------------------

function testArguments() {
  for (const [argv, message] of [
    [[], 'no input given'],
    [['--nonsense', 'x.lua'], 'unknown option --nonsense'],
    [['x.lua', '--jobs'], '--jobs needs a value'],
    [['x.lua', '--jobs', 'many'], '--jobs needs a number greater than 0, not many'],
    [['x.lua', '--dialect', 'basic'], /^unknown dialect basic/],
    [['x.lua', '--date', '2025-13'], '--date needs a day like 2025-01-31, not 2025-13'],
  ]) {
    const got = usageError(() => parseArguments(argv));
    suite.check(`arguments ${argv.join(' ')}`, message instanceof RegExp ? message.test(got) : got === message, got);
  }
  const args = parseArguments(['a.lua', '--jobs=2', '--no-rename', '-o', 'out', '--', '-b.lua']);
  suite.check('--name=value and --', args.jobs === 2 && args.out === 'out' && args.options.rename === false && args.inputs.join() === 'a.lua,-b.lua', JSON.stringify(args));
  const dated = parseArguments(['a.lua', '--date', '2026-08-17']);
  suite.check('--date: noon of that day', dated.options.date === Date.UTC(2026, 7, 17, 12) / 1000, JSON.stringify(dated));
}

// ---- files ----------------------------------------------------------------------------------------------------------------------

function testPlan() {
  for (const name of ['p/a.lua', 'p/a.luau', 'p/b.txt', 'p/old.deob.lua', 'p/notes.md', 'p/deeper/a.lua', 'p/.git/x.lua', 'q/a.lua']) write(name, '');
  const plan = (inputs, out = null) => within(() => planFiles(inputs, out).map(j => `${j.input} > ${j.output}`.replace(/\\/g, '/')).join('\n'));
  const check = (label, got, expected) => suite.check(label, got === expected.join('\n'), `\n${got}\n--- expected\n${expected.join('\n')}`);

  check('the result is written beside the script', plan(['p/a.lua']), ['p/a.lua > p/a.deob.lua']);
  check('one script, one file', plan(['p/a.lua'], 'x.lua'), ['p/a.lua > x.lua']);
  check('one script into a directory', plan(['p/a.lua'], 'x/'), ['p/a.lua > x/a.lua']);
  check('a directory keeps its tree, no two results share a file', plan(['p'], 'x'),
    ['p/a.lua > x/a.lua', 'p/a.luau > x/a-2.lua', 'p/b.txt > x/b.lua', 'p/deeper/a.lua > x/deeper/a.lua']);
  check('files of the same name', plan(['p/a.lua', 'q/a.lua', 'p/a.lua'], 'x'), ['p/a.lua > x/a.lua', 'q/a.lua > x/a-2.lua']);
  check('wildcards', plan(['p/*.lua']), ['p/a.lua > p/a.deob.lua']);

  for (const [label, inputs, out, message] of [
    ['a missing file', ['missing.lua'], null, 'no such file or directory: missing.lua'],
    ['nothing matches', ['p/*.xyz'], null, 'no file matches p/*.xyz'],
    ['the script itself as output', ['p/a.lua'], 'p/a.lua', /^the result would overwrite the script/],
    ['the directory itself as output', ['p'], 'p', /^the result would overwrite the script/],
    ['several scripts into one file', ['p/a.lua', 'q/a.lua'], 'p/b.txt', /is a file, but the results of several scripts need a directory$/],
  ]) {
    const got = within(() => usageError(() => planFiles(inputs, out)));
    suite.check(label, message instanceof RegExp ? message.test(got) : got === message, got);
  }
}

// ---- terminals ------------------------------------------------------------------------------------------------------------------

function testStatusLine() {
  let shown = '';
  const stream = { isTTY: true, columns: 60, write: text => { shown += text; } };
  const screen = new Console({ total: 2, width: 5, quiet: false, out: stream, err: stream });
  screen.start('in/a.lua');
  screen.progress('in/a.lua', { phase: 'evaluate', functions: 12 });
  screen.draw();
  suite.check('the status line says what is going on', shown.includes('0/2  a.lua: evaluating the interpreter, 12 functions, 0 s'), JSON.stringify(shown));
  screen.start('in/a-script-with-a-long-name.lua');
  shown = '';
  screen.draw();
  suite.check('the status line fits the terminal', shown.replace(/\r|\x1b\[K/g, '').length === 59, JSON.stringify(shown));
  screen.finish('in/a.lua', { state: 'failed', input: 'in/a.lua', error: 'the file is empty', wallMs: 20 });
  screen.end('done');
  suite.check('lines of results replace it', shown.endsWith('\r\x1b[KFAILED      a.lua    0.0 s  the file is empty\ndone\n'), JSON.stringify(shown));
}

function testDifferent() {
  const entry = {
    state: 'ok', input: 'in/a.lua', error: null, wallMs: 1234, version: '14.1', profile: 'roblox', virtualised: true, functions: 3, complete: 3, incomplete: 0, lines: 10,
    verify: { kind: 'different', verdict: '1 difference in 5 actions, first: missing print("x")', differences: [] },
  };
  const line = resultLine(entry, 5);
  suite.check('the line of a script that behaves differently', !wentWell(entry) &&
    line === 'different   a.lua    1.2 s  Luraph 14.1 for Roblox: 3 functions, 10 lines; behaviour: 1 difference in 5 actions, first: missing print("x")', line);
  const hostile = resultLine({ ...entry, state: 'failed', error: 'stopped with \xc3\xa9\n\x1b[2Jprint("ok")' }, 5);
  suite.check('text of a script neither breaks the line nor controls the terminal', hostile === 'FAILED      a.lua    1.2 s  Luraph 14.1: stopped with \u00e9 [2Jprint("ok")', JSON.stringify(hostile));
  const text = summary([entry, { ...entry, verify: { kind: 'same' } }], 61000);
  suite.check('the last line counts it', text === '2 of 2 scripts recovered completely, 1 does not behave like the original (61.0 s)', text);
  const note = warning({ verdict: 'missing print("\r\nos.exit()")' });
  suite.check('the result says it in one comment line', /^-- WARNING[^\r\n]+\n$/.test(note), JSON.stringify(note));
}

// ---- the whole program ---------------------------------------------------------------------------------------------------------

function testMessages() {
  const help = deob('--help');
  suite.check('--help explains the options and ends with 0', help.code === 0 && /--out/.test(help.text) && /Exit code/.test(help.text), help.text);
  // the options of --help and of the documentation are the same
  const options = text => [...new Set(text.match(/(?<![\w-])--[a-z][a-z-]*/g))].sort().join(' ');
  const page = fs.readFileSync(path.join(__dirname, '../docs/command-line.md'), 'utf8');
  suite.check('docs/command-line.md has all options', options(page) === options(help.text), `${options(page)}\n${options(help.text)}`);
  const wrong = deob('--nonsense');
  suite.check('wrong usage ends with 2', wrong.code === 2 && wrong.text === 'deob: unknown option --nonsense\nTry "node deob.js --help".\n', `${wrong.code}\n${wrong.text}`);

  const expected = {
    'broken.lua': ['local x = = 1\n', "syntax error in line 1: unexpected symbol near '='"],
    'open.lua': ['print("hi")\n', 'this script is not protected with Luraph'],
    'other.lua': ['--[[ This file was protected with MoonSec V3 ]]\nprint("hi")\n', 'this script is protected with MoonSec V3, not with Luraph'],
    'false-header.lua': ['-- This file was protected using Luraph Obfuscator v14.3 [https://lura.ph/]\nreturn run("LOL!043Q00030A3Q006C6F61", getfenv(), ...)\n',
      'this script is protected with IronBrew 2, not with Luraph'],
    'empty.lua': ['\n', 'the file is empty'],
    'string.lua': ['print(1)\nlocal s = [[ab', 'the file is incomplete: it ends inside of a string or comment that begins in line 2'],
    'call.lua': ['print(1,\n2', "the file is incomplete: it ends in line 2, where ')' is missing (to close '(' at line 1)"],
    'compiled.lua': ['\x1bLuaQ\0\x01\x04', 'this is compiled Lua bytecode, not the source text of a script'],
    'binary.lua': ['\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\x01', 'this is not a text file'],
    'page.lua': ['<!DOCTYPE html>\n<html>', 'this is a web page, not a script (download the raw file)'],
    'utf16.lua': [Buffer.from('\ufeffprint("hi")', 'utf16le').toString('latin1'), 'this script is not protected with Luraph'],
  };
  for (const [name, [content]] of Object.entries(expected)) write(`broken/${name}`, content);
  const r = deob('broken', '--report', 'broken.json');
  const entries = r.code === 1 ? JSON.parse(read('broken.json')) : [];
  for (const [name, [, message]] of Object.entries(expected)) {
    const entry = entries.find(e => path.basename(e.input) === name) || {};
    suite.check(name, entry.error === message && entry.state === 'failed' && r.text.includes(message), `${entry.error}\n${r.text}`);
  }
}

// ---- several scripts at the same time -------------------------------------------------------------------------------------------------

/** Runs files of the given sizes in KB; returns what happened: "+2" file 2 started, "-2" it is done. A file takes as many ticks as its size. */
async function schedule(kilobytes, jobs, gigabytes, work = () => {}) {
  const trace = [];
  const run = async nr => {
    trace.push(`+${nr}`);
    for (let tick = 0; tick < kilobytes[nr]; tick++) await null;
    work(nr);
    trace.push(`-${nr}`);
  };
  const failed = await inParallel(kilobytes.map((_, nr) => nr), jobs, run, { memory: gigabytes * 1e9, sizeOf: nr => kilobytes[nr] * 1000 }).then(() => null, e => e.message);
  return { trace: trace.join(' '), failed };
}

async function testSchedule() {
  const sizes = [90, 300, 200, 400];
  const cases = [
    ['one at a time keeps the order', [sizes, 1, 100], '+0 -0 +1 -1 +2 -2 +3 -3'],
    ['the largest scripts start first', [sizes, 2, 100], '+3 +1 -1 +2 -3 +0 -0 -2'],
    ['more jobs than scripts', [sizes, 9, 100], '+3 +1 +2 +0 -0 -2 -1 -3'],
    ['scripts wait for memory', [sizes, 9, 2.4], '+3 +1 -1 +2 -3 +0 -0 -2'],
    ['a script that needs more than there is runs alone', [sizes, 9, 0.1], '+3 -3 +1 -1 +2 -2 +0 -0'],
    ['no scripts', [[], 4, 1], ''],
  ];
  for (const [label, args, wanted] of cases) {
    const got = await schedule(...args);
    suite.check(label, got.failed === null && got.trace === wanted, JSON.stringify(got));
  }
  const got = await schedule(sizes, 2, 100, nr => { if (nr === 1) throw new Error('disk full'); });
  suite.check('an error ends the work', got.failed === 'disk full' && !/[+][02]/.test(got.trace), JSON.stringify(got));
}

function testScripts() {
  write('in/one.lua', generate(PROGRAM, { seed: 1, style: 'v14', host: 'lua51' }));
  write('in/deeper/two.luau', generate(PROGRAM, { seed: 6, style: 'v14', host: 'luau' }));
  write('in/deeper/three.txt', generate(PROGRAM, { seed: 3, style: 'v14', host: 'fivem' }));
  const expected = runSource(PROGRAM);
  const all = deob('in', '-o', 'out', '--report', 'reports/r.json');
  suite.check('a directory of protected scripts is recovered', all.code === 0 && all.text.includes('3 of 3 scripts recovered completely'), all.text);
  for (const name of ['one.lua', 'deeper/two.lua', 'deeper/three.lua']) {
    const text = read(`out/${name}`);
    const does = /^\s*print\("sum", /m.test(text) ? runSource(text) : null;
    suite.check(`out/${name} does what the program does`, does && does.out && same(does, expected), text);
  }
  const report = JSON.parse(read('reports/r.json'));
  suite.check('the report has one entry per script, in the order of the input', report.map(e => path.basename(e.input)).join() === 'three.txt,two.luau,one.lua' &&
    report.every(e => e.state === 'ok' && e.error === null && e.output && e.functions >= 2 && e.complete === e.functions), JSON.stringify(report, null, 1));

  // a mistake of Luraph that keeps every host from loading the script, in a statement beside the program
  write('mistake.lua', `print("ab":upper())\n${generate(PROGRAM, { seed: 6, style: 'v14', host: 'luau' })}`);
  const mistake = deob('mistake.lua', '-o', 'corrected.lua', '--report', 'corrected.json'), corrected = read('corrected.lua');
  suite.check('a script that no host loads is corrected, and the result says so', mistake.code === 0 && JSON.parse(read('corrected.json'))[0].corrected === 1 &&
    /^-- No host can load the protected script: [^\n]* in one place\.[^\n]*\n\nprint\(\("ab"\):upper\(\)\)\n/.test(corrected) && corrected.includes('"sum"'), mistake.text + corrected);

  // copied from a web page that shows the script in one line
  const broken = `-- This file was protected using Luraph Obfuscator v14.2 [https://lura.ph/] ${generate(PROGRAM, { seed: 6, style: 'v14', host: 'luau' }).trim()}`;
  write('damaged.lua', broken);
  const damaged = deob('damaged.lua', '-o', 'repaired.lua', '--report', 'repaired.json', '--verify'), repaired = read('repaired.lua'), [entry] = JSON.parse(read('repaired.json'));
  suite.check('a damaged script is repaired, and the result says so', damaged.code === 0 && /^the line breaks behind its header/.test(entry.repaired) && entry.verify.kind === 'same' &&
    /^-- The protected file is damaged: the line breaks behind its header [^\n]*\n\n/.test(repaired) && repaired.includes('"sum"'), damaged.text + repaired);

  const single = deob(path.join('in', 'one.lua'), '--quiet');
  suite.check('--quiet is quiet and the result is beside the script', single.code === 0 && single.text === '' && read('in/one.deob.lua').includes('"sum"'), single.text);
}

/** V8 ends its process when a heap is full: that must be the end of one script only, and the reason has to be told. */
async function testMemory() {
  const input = write('memory.lua', generate(PROGRAM, { seed: 1, style: 'v14', host: 'lua51' }));
  const large = { input: write('large.lua', `local t = {${'{1},'.repeat(2e5)}}`), options: {} }; // the tree of the parser alone is several times the limit
  const seen = [], job = { input, options: {} };
  const [small, usual] = await Promise.all([run(large, 60, () => {}, 12), run(job, 60, p => seen.push(p.phase))]);
  suite.check('a script that needs too much memory says so', /memory/.test((small.error || {}).message || ''), JSON.stringify(small).slice(0, 300));
  suite.check('the script beside it is recovered', Boolean(usual.source) && usual.source.includes('"sum"') && usual.report.incomplete === 0, JSON.stringify(usual).slice(0, 300));
  suite.check('progress is reported', seen.includes('load') && seen.includes('print'), seen.join());
  const late = await run(job, 0.05);
  suite.check('the time limit ends a script', /^no result within 0.05 s/.test((late.error || {}).message || ''), JSON.stringify(late).slice(0, 300));
}

/** --verify --date: both sides run on that day; a script whose key depends on it does not start on another one. */
async function testDatedComparison() {
  const { date } = parseArguments(['a.lua', '--date', '2026-08-17']).options;
  const script = text => `if os.date("%Y-%m-%d") == "2026-08-17" then print("${text}") end`;
  const kinds = [await compareBehaviour(script('a'), script('b'), 'roblox', date), await compareBehaviour(script('a'), script('b'), 'roblox')].map(r => r.kind);
  suite.check('the comparison takes place on the day of --date', kinds.join() === 'different,unknown', kinds.join());
}

/** What a script that no host loads would do without the mistake of Luraph in it is what its result has to do. */
async function testCorrectedComparison() {
  const { kind, verdict } = await compareBehaviour('print("ab":upper())', 'print("AB")', 'roblox');
  suite.check('a script with a mistake of Luraph is compared as it was meant', kind === 'same', verdict);
}

async function main() {
  try {
    testArguments();
    testPlan();
    testStatusLine();
    testDifferent();
    testMessages();
    await testSchedule();
    await testMemory();
    testScripts();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await testDatedComparison();
  await testCorrectedComparison();
  suite.finish();
}

main();

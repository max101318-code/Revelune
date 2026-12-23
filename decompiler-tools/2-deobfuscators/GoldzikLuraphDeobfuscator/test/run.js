'use strict';
// Runs every test/*.test.js in its own process, several at a time: node test/run.js [name part]... [--jobs N]
// Tests that need protected samples look for them in the directory named by DEOBF_DATA and skip that part when it is not set.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const LIMIT_MS = 180000;

function readArgs(argv) {
  const at = argv.indexOf('--jobs');
  const jobs = at < 0 ? Math.max(1, Math.floor(os.cpus().length / 4)) : Number(argv[at + 1]);
  const wanted = argv.filter((a, i) => !a.startsWith('--') && (at < 0 || i !== at + 1));
  return { jobs, wanted };
}

function run(file) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(process.execPath, [path.join(__dirname, file)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, LIMIT_MS);
    child.on('exit', code => {
      clearTimeout(timer);
      resolve({ file, ok: code === 0 && !timedOut, note: timedOut ? 'time limit' : `exit code ${code}`, output, seconds: (Date.now() - started) / 1000 });
    });
  });
}

async function main() {
  const { jobs, wanted } = readArgs(process.argv.slice(2));
  const files = fs.readdirSync(__dirname).filter(f => f.endsWith('.test.js') && (!wanted.length || wanted.some(w => f.includes(w))));
  const queue = [...files];
  let failed = 0;
  const lane = async () => {
    for (let file; (file = queue.shift());) {
      const result = await run(file);
      if (!result.ok) failed++;
      const last = result.output.trimEnd().split('\n').pop();
      console.log(`${result.ok ? 'pass' : 'FAIL'}  ${result.file.padEnd(20)} ${result.seconds.toFixed(1).padStart(6)} s  ${result.ok ? last.slice(0, 110) : result.note}`);
      if (!result.ok) console.log(result.output.trimEnd().split('\n').slice(-40).map(l => '      ' + l).join('\n'));
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, files.length) }, lane));
  console.log(`${files.length - failed} of ${files.length} test files passed`);
  return failed ? 1 : 0;
}

main().then(code => { process.exitCode = code; });

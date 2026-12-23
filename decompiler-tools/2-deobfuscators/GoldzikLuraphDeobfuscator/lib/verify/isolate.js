'use strict';
// Runs a job in a process of its own.
//
//   const result = await isolated('./lib/verify/trace', 'trace', [source, options], { seconds: 50 });
//
// Protected scripts need three things the caller's process cannot offer:
//   - A stack of some hundred MB: their anti-tamper code recurses to the engine's limit of 20000 calls. Only a Worker can have such a stack.
//   - V8 without Maglev: that compiler keeps recompiling the interpreter functions of these scripts, which are far too big for it. Without
//     it they run three times as fast.
//   - An end: a run that takes too long is killed from outside. The step budget of the host is what normally ends a run; the time limit is
//     only a safety net and makes the result `{ failed }`.
//
// Arguments and results have to be plain data. A result { failed: text } means that the job itself broke, not the script.
const { fork } = require('child_process');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const path = require('path');

const LIMITS = { seconds: 55, memory: 3072, stack: 512 };
const CHILD = 'verify-isolated-job'; // marks the process started below

function isolated(file, name, args = [], options = {}) {
  const limits = { ...LIMITS, ...options };
  return new Promise(resolve => {
    const child = fork(__filename, [CHILD], {
      execArgv: ['--no-maglev'], serialization: 'advanced', stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true,
    });
    let result;
    const done = r => {
      if (result) return;
      result = r;
      clearTimeout(timer);
      child.kill();
      resolve(r.failed ? { failed: r.failed } : r.value);
    };
    const timer = setTimeout(() => done({ failed: `no result after ${limits.seconds} s` }), limits.seconds * 1000);
    child.on('message', done);
    child.on('error', e => done({ failed: e.message }));
    child.on('exit', code => done({ failed: `the process ended with code ${code}` }));
    child.send({ file: path.resolve(file), name, args, limits });
  });
}

/** Runs `jobs` (functions returning promises) with at most `width` at a time. Results are in the order of the jobs. */
async function parallel(jobs, width = 4) {
  const results = [];
  let next = 0;
  const lane = async () => {
    while (next < jobs.length) {
      const i = next++;
      results[i] = await jobs[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, lane));
  return results;
}

/** Process between the caller and the worker: a Worker is the only thread whose stack size can be chosen. */
function startWorker() {
  process.once('message', job => {
    const { memory, stack } = job.limits;
    const worker = new Worker(__filename, { workerData: job, resourceLimits: { stackSizeMb: stack, maxOldGenerationSizeMb: memory } });
    const reply = r => process.send(r, () => process.exit(0));
    worker.once('message', reply);
    worker.once('error', e => reply({ failed: String(e.stack || e).split('\n').slice(0, 6).join('\n') }));
  });
  process.once('disconnect', () => process.exit(1)); // the caller is gone
}

module.exports = { isolated, parallel }; // before the job starts: its module may need this one

if (!isMainThread && workerData && workerData.limits) {
  const { file, name, args } = workerData;
  parentPort.postMessage({ value: require(file)[name](...args) });
} else if (process.argv[2] === CHILD && process.send) {
  startWorker();
}

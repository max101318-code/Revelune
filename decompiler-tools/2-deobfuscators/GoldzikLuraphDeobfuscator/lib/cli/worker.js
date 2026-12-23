'use strict';
// One script in a process and a thread of its own. The thread has a stack deep enough for heavily nested code. The process is there because V8 ends
// the whole process when a heap is full or the machine has no memory left: that must not take the other scripts with it.
//
//   run({ input, options }, seconds, onProgress) -> Promise of { source, report } or { error: { message, stack? }, report }
//
// onProgress({ phase, functions }) is called a few times per second while the work goes on.
const { fork } = require('child_process');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { internalError } = require('../bugs');

const STACK_MB = 256;
const HEAP_MB = 8192;
const EVALUATION = 0.8; // share of the time limit after which the evaluator stops, so that the rest can still be printed
const CHILD = 'one-script';

/** @param heapMb most memory for the objects of one script */
function run({ input, options }, seconds, onProgress = () => {}, heapMb = HEAP_MB) {
  return new Promise(resolve => {
    const child = fork(__filename, [CHILD], { serialization: 'advanced', execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let last = {}, complaint = '';
    const finish = result => {
      clearTimeout(timer);
      child.removeAllListeners();
      child.on('error', () => {}); // what happens while it stops does not matter any more
      child.kill();
      resolve(result);
    };
    const fail = (message, stack) => finish({ error: { message, stack } });
    const busy = () => (last.phase ? `, it was busy with this: ${last.phase}` : '');
    const timer = setTimeout(() => fail(`no result within ${seconds} s${busy()} (see --timeout)`), seconds * 1000);
    child.stderr.on('data', data => { complaint = (complaint + data).slice(-4000); });
    child.on('message', message => {
      if (message.progress) onProgress(last = message.progress);
      else finish(message);
    });
    child.on('error', error => fail(`internal error: ${error.message}`, error.stack));
    child.on('close', (code, signal) => {
      if (/out of memory|Allocation failed/.test(complaint)) fail(`there was not enough memory for it${busy()}; the limit for one script is ${heapMb / 1024} GB`);
      else fail(`its process ended with ${signal || `code ${code}`}${busy()}`, complaint || undefined);
    });
    child.send({ input, options: { ...options, budgetMs: seconds * 1000 * EVALUATION }, heapMb });
  });
}

/** Inside of the process: starts the thread and passes on what it says. */
function serve() {
  process.once('message', ({ input, options, heapMb }) => {
    const worker = new Worker(__filename, { workerData: { input, options }, resourceLimits: { stackSizeMb: STACK_MB, maxOldGenerationSizeMb: heapMb } });
    worker.on('message', message => process.send(message));
    worker.on('error', error => {
      const message = error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? `it needs more than ${heapMb / 1024} GB of memory` : `internal error: ${error.message}`;
      process.send({ error: { message, stack: error.stack } });
    });
    worker.on('exit', code => process.send({ error: { message: `the worker thread ended with code ${code}` } })); // counts only without a result
  });
  process.on('disconnect', () => process.exit()); // nobody waits for the result any more
}

/** Errors that are meant for the user pass as they are; everything else is a bug of this tool and says where. */
function explain(error) {
  return error.expected ? { message: error.message } : { message: internalError(error), stack: error.stack };
}

function work({ input, options }) {
  const { deobfuscate } = require('../pipeline');
  let next = 0;
  const onProgress = progress => {
    const now = Date.now();
    if (now < next && !progress.begins) return;
    next = now + 150;
    parentPort.postMessage({ progress });
  };
  try {
    parentPort.postMessage(deobfuscate(input, { ...options, onProgress }));
  } catch (error) {
    parentPort.postMessage({ error: explain(error), report: error.report });
  }
}

if (!isMainThread && workerData && workerData.input) work(workerData);
else if (require.main === module && process.argv[2] === CHILD && process.send) serve();

module.exports = { run };

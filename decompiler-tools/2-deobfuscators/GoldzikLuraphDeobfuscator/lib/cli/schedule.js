'use strict';
// Which scripts are processed at the same time.
//
// The work on a script keeps one core busy, in part a second one (garbage collection, compiler), and needs memory in proportion to the size
// of the script. Large scripts start first: one that comes last would keep a single core busy while all others have nothing to do. A script
// waits as long as the ones before it need the memory.
const fs = require('fs');
const os = require('os');

// Measured with scripts of all versions: 200 KB need up to 0.7 GB, 600 KB up to 1.2 GB and 1.6 MB up to 3.6 GB
const needOf = bytes => 400e6 + 2100 * bytes;
const SHARE = 0.85; // of the free memory; the rest is left to other programs

const cores = () => (os.availableParallelism ? os.availableParallelism() : os.cpus().length);

/** Number of scripts at the same time that keeps all cores busy. */
const defaultJobs = () => Math.max(1, Math.ceil(cores() * 2 / 3));

/** Memory that scripts may use together. macOS counts only pages without any contents as free, which are always few. */
function memoryLimit() {
  if (process.platform === 'darwin') return os.totalmem() / 2;
  return SHARE * (process.availableMemory ? process.availableMemory() : os.freemem());
}

/**
 * Calls work(number of the file) for every file, at most `jobs` at a time. An error of work() ends it: nothing else is started.
 * @param files names of the files
 */
async function inParallel(files, jobs, work, { memory = memoryLimit(), sizeOf = file => fs.statSync(file).size } = {}) {
  const waiting = files.map((file, nr) => ({ nr, need: needOf(sizeOf(file)) }));
  if (jobs > 1) waiting.sort((a, b) => b.need - a.need || a.nr - b.nr);
  const running = new Set();
  let used = 0;
  const start = ({ nr, need }) => {
    used += need;
    const task = work(nr).finally(() => {
      used -= need;
      running.delete(task);
    });
    running.add(task);
  };
  while (waiting.length || running.size) {
    // a script that needs more than there is gets its chance alone
    while (waiting.length && running.size < jobs && (!running.size || used + waiting[0].need <= memory)) start(waiting.shift());
    await Promise.race(running);
  }
}

module.exports = { inParallel, defaultJobs };

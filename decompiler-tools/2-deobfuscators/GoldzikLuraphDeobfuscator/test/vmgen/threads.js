'use strict';
/*
 * Runs jobs in worker threads, because only a thread can be stopped from outside and have a large stack.
 *
 *   const threads = new Threads(file, { width, seconds, stackSizeMb, fresh });
 *   await threads.run(job)    -> what the function exported by `file` returns for the job,
 *                                or { failed } when it throws, takes longer than `seconds` or breaks the thread
 *   threads.close()
 *
 *   fresh   every job gets a new thread, so that nothing a job leaves behind can influence the next one
 */
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

class Threads {
  constructor(file, { width = 3, seconds = 20, stackSizeMb = 64, fresh = false } = {}) {
    this.options = { file, seconds, stackSizeMb, fresh };
    this.idle = Array.from({ length: width }, () => ({ worker: null }));
    this.waiting = [];
    this.closed = false;
  }

  async run(job) {
    const lane = this.idle.pop() || await new Promise(resolve => { this.waiting.push(resolve); });
    try {
      return this.closed ? { failed: 'not run' } : await this.answer(lane, job);
    } finally {
      const next = this.waiting.shift();
      if (next) next(lane);
      else this.idle.push(lane);
    }
  }

  answer(lane, job) {
    const { file, seconds, stackSizeMb, fresh } = this.options;
    if (!lane.worker) lane.worker = new Worker(__filename, { workerData: { file }, resourceLimits: { stackSizeMb, maxOldGenerationSizeMb: 2048 } });
    const worker = lane.worker;
    return new Promise(resolve => {
      const listeners = {
        message: result => done(result, false),
        error: e => done({ failed: String(e.stack || e) }, true),
        exit: code => done({ failed: `the thread ended with code ${code}` }, true),
      };
      const done = (result, broken) => {
        clearTimeout(timer);
        // only these: the worker has listeners of its own that open its port for the next message
        for (const [event, f] of Object.entries(listeners)) worker.off(event, f);
        if (broken || fresh) {
          worker.on('error', () => {}); // whatever still happens in there concerns nobody
          worker.terminate();
          lane.worker = null;
        }
        resolve(result);
      };
      const timer = setTimeout(() => done({ failed: `no result after ${seconds} s` }, true), seconds * 1000);
      for (const [event, f] of Object.entries(listeners)) worker.on(event, f);
      worker.postMessage(job);
    });
  }

  close() {
    this.closed = true;
    for (const lane of this.idle) if (lane.worker) lane.worker.terminate();
  }
}

module.exports = { Threads };

if (!isMainThread && workerData && workerData.file) {
  const work = require(workerData.file);
  parentPort.on('message', job => {
    let result;
    try {
      result = work(job);
    } catch (e) {
      result = { failed: String(e.stack || e) };
    }
    parentPort.postMessage(result);
  });
}

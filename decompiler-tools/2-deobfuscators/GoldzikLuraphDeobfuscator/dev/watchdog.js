'use strict';
/*
 * require('./watchdog')(seconds): ends the process when it is still running after that time, and prints where the main thread was.
 * A timer of the main thread would not do: it never runs while the thread is busy. A second thread can still stop it like a debugger.
 */
const { Worker, isMainThread, workerData } = require('worker_threads');
const { Session } = require('inspector');
const { writeSync } = require('fs');

function watch() {
  const session = new Session();
  session.connectToMainThread();
  session.on('Debugger.paused', ({ params }) => {
    const frames = params.callFrames.slice(0, 14).map(({ functionName, url, location }) => `  ${functionName} ${url.split('/').pop()}:${location.lineNumber + 1}`);
    writeSync(2, `stopped after ${workerData.seconds} s in\n${frames.join('\n')}\n`);
    process.kill(process.pid, 'SIGKILL');
  });
  session.post('Debugger.enable');
  session.post('Debugger.pause');
  setTimeout(() => process.kill(process.pid, 'SIGKILL'), 2000); // it does not stop inside native code
}

if (isMainThread) module.exports = seconds => { new Worker(__filename, { workerData: { seconds } }).unref(); };
else setTimeout(watch, workerData.seconds * 1000);

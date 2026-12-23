'use strict';
/**
 * The clock of all time limits: CPU time of the running thread in ms, so that a busy machine does not turn into missing results. The wall clock
 * where Node has no such counter.
 */
const cpuNow = process.threadCpuUsage
  ? () => { const u = process.threadCpuUsage(); return (u.user + u.system) / 1000; }
  : () => Date.now();

/** A day like 2025-01-31 as seconds since 1970, at noon UTC, so that it is the same day everywhere; undefined if the text is no day. */
function noonOf(day) {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T12:00:00Z`) : NaN;
  return Number.isNaN(ms) ? undefined : ms / 1000;
}

module.exports = { cpuNow, noonOf };

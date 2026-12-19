'use strict';
// A stand-in for `java -version` that answers after N milliseconds, so a cold JVM -
// one that is present but slow - can be tested without a JVM and without a network.
// Java itself prints its version banner on stderr and exits 0; this mimics that shape.

const wait = Number(process.argv[2] || 0);
setTimeout(() => {
  process.stderr.write('java version "1.8.0_stub"\n');
  process.exit(0);
}, wait);

'use strict';
// Where the program of a protected script begins.
//
// The loader and the protection prologue act in the same host as the program: they create objects, connect handlers and wait. None of that
// is behaviour of the program. As in vm/bootstrap.js, the original is called with an argument of our own, which only the first function of
// the program and those in front of it get to see. Whether such a function is the program or a prologue that will decrypt it does not have
// to be decided here: the recording starts again with every one whose code did not exist before.
const RT = require('../rt/runtime');
const { Watcher } = require('../vm/bootstrap');

class StartMarker extends Watcher {
  constructor(host) {
    super(host, RT.runtimeOf(RT.mkGlobals('roblox')).R);
  }

  /** A function of the interpreter was called with our argument. */
  entered(f) {
    if (this.prologue !== null && (f === this.prologue || this.isOld(f))) return;
    this.prologue = null;
    super.entered(f); // remembers which code exists by now
    this.host.programStarts();
  }
}

module.exports = { StartMarker };

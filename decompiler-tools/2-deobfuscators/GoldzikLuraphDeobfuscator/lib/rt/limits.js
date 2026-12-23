'use strict';
// Step budget of running Lua code, shared by all runtimes of the process. Compiled code executes `if (--L.n < 0) L.out()` at every
// function entry and loop iteration, so an endless loop can be stopped without help from the program.
const { Interrupt } = require('./value');
const { cpuNow } = require('./clock');

const SLICE = 1 << 22; // steps between two looks at the clock

const L = {
  n: SLICE,
  rest: Infinity, // steps left behind the current slice
  deadline: Infinity, // cpuNow() value
  onSlice: null, // called at every slice end; may throw

  out() {
    if (this.rest <= 0) {
      this.fuel = Infinity;
      throw new Interrupt('out of fuel');
    }
    this.fuel = this.rest;
    if (this.deadline !== Infinity && cpuNow() > this.deadline) {
      this.deadline = Infinity;
      throw new Interrupt('time limit exceeded');
    }
    if (this.onSlice) this.onSlice();
  },

  get fuel() { return this.rest + Math.max(0, this.n); },
  set fuel(steps) {
    this.n = Math.min(steps, SLICE);
    this.rest = steps - this.n;
  },
};

module.exports = L;

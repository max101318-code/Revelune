'use strict';
// PCG32 generator behind math.random and Random (XSH-RR, increment 105).
const MUL = 6364136223846793005n;
const INC = 105n;
const MASK = (1n << 64n) - 1n;

class Pcg32 {
  constructor(seed) {
    this.seed(seed);
  }

  seed(seed) {
    this.state = 0n;
    this.next();
    this.state = (this.state + BigInt.asUintN(64, seed)) & MASK;
    this.next();
  }

  /** 32 random bits. */
  next() {
    const old = this.state;
    this.state = (old * MUL + INC) & MASK;
    const x = Number(((old >> 18n) ^ old) >> 27n & 0xffffffffn);
    const rot = Number(old >> 59n);
    return ((x >>> rot) | (x << (-rot & 31))) >>> 0;
  }

  /** Number in [0, 1). */
  float() {
    const lo = this.next();
    const hi = this.next();
    return Number((BigInt(hi) << 32n) | BigInt(lo)) / 2 ** 64;
  }

  /** Integer in [l, u]. */
  range(l, u) {
    const span = BigInt(u - l + 1);
    return l + Number((span * BigInt(this.next())) >> 32n);
  }

  clone() {
    const g = new Pcg32(0n);
    g.state = this.state;
    return g;
  }
}

module.exports = { Pcg32 };

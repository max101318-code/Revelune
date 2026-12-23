'use strict';
/*
 * The bytecode file of the machines v13 - v15: the numbers it is written with are drawn per script, the writer here and the reader in the
 * script are built from the same table.
 */
const { ByteWriter, hexText, ascii85Text } = require('./bytes');
const { quote, shuffle } = require('./text');
const { constantKey } = require('./compiler');
const L = require('./loader');

const CONSTANT_TYPES = ['nil', 'false', 'true', 'double', 'integer', 'long', 'string'];

/** Different random numbers below `limit` for some names. */
function numbered(names, limit, rng) {
  const free = shuffle(Array.from({ length: limit }, (_, i) => i), rng);
  return Object.fromEntries(names.map((n, i) => [n, free[i]]));
}

// a generator with the full period of 256 states
function drawXor(rng) { return { seed: rng.int(256), factor: rng.int(63) * 4 + 1, step: rng.int(127) * 2 + 1 }; }

class Writer extends ByteWriter {
  /** format: { tags: { type: number }, xor: null | { seed, factor, step } } */
  constructor(format, host) {
    super();
    Object.assign(this, { format, host });
  }

  signed(v) { this.varint(v < 0 ? v + 2 ** 53 : v); }
  text(s) {
    this.varint(s.length);
    const { xor } = this.format;
    let state = xor && xor.seed;
    for (const c of s) {
      if (xor) state = (state * xor.factor + xor.step) % 256;
      this.u8(c.charCodeAt(0) ^ (xor ? state : 0));
    }
  }
  constant(k) {
    const { tags } = this.format, tag = t => this.u8(tags[t]);
    if (k.t === 'str') { tag('string'); this.text(k.v); return; }
    if (k.t !== 'num') { tag(k.t); return; }
    // -0 is a double of its own, but where integers exist it is just another way to write 0
    const isInteger = this.host.integers ? Number.isInteger(k.v) && !k.fl : Number.isInteger(k.v) && !Object.is(k.v, -0);
    if (isInteger && Math.abs(k.v) < 2 ** 52) { tag('integer'); this.signed(k.v); return; }
    if (isInteger && this.host.integers) { tag('long'); this.int64(k.i64 || BigInt(k.v)); return; }
    tag('double');
    this.double(k.v);
  }
}

/** Collects constants; the same value is stored once. Places count on from `base`, which may be set before the first constant is added. */
class ConstantTable {
  constructor() {
    this.base = 0;
    this.list = [];
    this.places = new Map();
  }
  index(k) {
    const key = constantKey(k);
    if (!this.places.has(key)) this.places.set(key, this.base + this.list.push(k));
    return this.places.get(key);
  }
}

/** Statements that read a constant into $v, for a tag in $tag. */
function readConstant(tags, host, rng) {
  const cases = {
    nil: 'nil', false: 'false', true: 'true', double: '$readDouble()', integer: '$readSigned()', string: '$readString()',
    ...(host.integers && { long: '$readLong()' }),
  };
  return shuffle(Object.keys(cases), rng).map((t, i) => `${i ? 'elseif' : 'if'} $tag == ${tags[t]} then $v = ${cases[t]}`).join('\n') + '\nend';
}

/** Loader statements that decode the payload into $data and define $pos. encoding: 'ascii85', 'hex' or 'raw' */
function unpackPayload(loader, payload, encoding, host) {
  const text = { ascii85: () => `LPH%${ascii85Text(payload)}`, hex: () => `LPH!${hexText(payload)}`, raw: () => `LPH:${payload}` }[encoding]();
  loader.define('payload', loader.names.hide(quote(text)));
  if (encoding === 'hex') loader.declare('times');
  loader.define('data', { ascii85: () => L.ascii85Decoder(host), hex: () => L.hexDecoder, raw: () => '$sub($payload, 5)' }[encoding]());
  loader.define('pos', '1');
}

module.exports = { CONSTANT_TYPES, numbered, drawXor, Writer, ConstantTable, readConstant, unpackPayload };

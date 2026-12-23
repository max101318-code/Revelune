'use strict';
/*
 * Zstandard (RFC 8878) for versions of Node without it (before 22.15): v14.7 can pack a protected script with EncodingService.
 * Checksums are not compared, and dictionaries are not supported. `store` writes a valid frame that is not compressed.
 */

const MAGIC = 0xFD2FB528, SKIPPABLE = 0x184D2A50, MAX_BLOCK = 1 << 17;
const RAW = 0, RLE = 1, COMPRESSED = 2; // types of blocks; the literals of a block have the same ones, and TREELESS
const TREELESS = 3;

const ones = n => Array(n).fill(1);
const upTo = n => Array.from({ length: n }, (_, i) => i);

// What a sequence consists of: the usual probabilities of the codes, the first value of each code and how many more bits it has
const LITERALS = {
  log: 6,
  usual: [4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1, -1, -1, -1, -1],
  base: [...upTo(16), 16, 18, 20, 22, 24, 28, 32, 40, 48, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536],
  extra: [...Array(16).fill(0), 1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
};
const MATCHES = {
  log: 6,
  usual: [1, 4, 3, 2, 2, 2, 2, 2, 2, ...ones(37), -1, -1, -1, -1, -1, -1, -1],
  base: [...upTo(32).map(n => n + 3), 35, 37, 39, 41, 43, 47, 51, 59, 67, 83, 99, 131, 259, 515, 1027, 2051, 4099, 8195, 16387, 32771, 65539],
  extra: [...Array(32).fill(0), 1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
};
const OFFSETS = {
  log: 5,
  usual: [...ones(6), 2, 2, 2, ...ones(15), -1, -1, -1, -1, -1],
  base: upTo(32).map(n => 2 ** n),
  extra: upTo(32),
};

const highestBit = n => 31 - Math.clz32(n);

function check(condition) {
  if (!condition) throw new RangeError('no valid Zstandard data');
}

/** Bits of bytes[from, to) from the first to the last. */
class Forward {
  constructor(bytes, from, to) {
    Object.assign(this, { bytes, at: from * 8, end: to * 8 });
  }

  read(count) {
    check(this.at + count <= this.end);
    let value = 0;
    for (let i = 0; i < count; i++, this.at++) value |= ((this.bytes[this.at >> 3] >> (this.at & 7)) & 1) << i;
    return value;
  }

  get nextByte() { return Math.ceil(this.at / 8); }
}

/** Bits of bytes[from, to) from the last to the first, as entropy coders read them. A 1 marks the end; in front of the data are zeros. */
class Backward {
  constructor(bytes, from, to) {
    check(to > from && bytes[to - 1] !== 0);
    Object.assign(this, { bytes, from, left: (to - from - 1) * 8 + highestBit(bytes[to - 1]) });
  }

  read(count) {
    if (count > 16) return this.read(count - 16) * 65536 + this.read(16);
    this.left -= count;
    if (this.left <= -count) return 0;
    const at = Math.max(this.left, 0), missing = at - this.left, first = this.from + (at >> 3);
    const word = this.bytes[first] | (this.bytes[first + 1] << 8) | (this.bytes[first + 2] << 16);
    return ((word >> (at & 7)) & ((1 << (count - missing)) - 1)) << missing;
  }
}

/** Decoding table of a finite state coder: symbol, bits to read and first next state for every state. */
function stateTable(probabilities, log) {
  const size = 1 << log, symbols = new Uint8Array(size), bits = new Uint8Array(size), next = new Uint16Array(size);
  const counts = probabilities.map(Math.abs);
  let top = size, at = 0;
  probabilities.forEach((p, symbol) => { if (p < 0) symbols[--top] = symbol; });
  probabilities.forEach((p, symbol) => {
    for (let i = 0; i < p; i++) {
      symbols[at] = symbol;
      do at = (at + (size >> 1) + (size >> 3) + 3) & (size - 1); while (at >= top);
    }
  });
  for (let state = 0; state < size; state++) {
    const count = counts[symbols[state]]++;
    bits[state] = log - highestBit(count);
    next[state] = (count << bits[state]) - size;
  }
  return { log, symbols, bits, next };
}

function readProbabilities(input, maxLog) {
  const log = 5 + input.read(4), list = [];
  check(log <= maxLog);
  for (let left = 1 << log; left > 0;) {
    // numbers up to left + 1: the small ones have one bit less
    const bits = highestBit(left + 1) + 1, half = (1 << (bits - 1)) - 1, short = (1 << bits) - 2 - left;
    let value = input.read(bits - 1);
    if (value >= short && input.read(1)) value += half + 1 - short;
    list.push(value - 1);
    left -= Math.abs(value - 1);
    check(left >= 0 && list.length < 256);
    if (value === 1) for (let zeros = 3; zeros === 3;) { zeros = input.read(2); list.push(...Array(zeros).fill(0)); }
  }
  return stateTable(list, log);
}

class Coder {
  constructor(table, input) {
    this.table = table;
    this.state = input.read(table.log);
  }

  get symbol() { return this.table.symbols[this.state]; }

  advance(input) { this.state = this.table.next[this.state] + input.read(this.table.bits[this.state]); }
}

class Decoder {
  constructor(bytes, limit) {
    Object.assign(this, { bytes, limit, at: 0, out: new Uint8Array(Math.min(limit, bytes.length * 4 + 1024)), length: 0 });
  }

  number(size) {
    check(this.at + size <= this.bytes.length);
    let value = 0;
    for (let i = size; i-- > 0;) value = value * 256 + this.bytes[this.at + i];
    this.at += size;
    return value;
  }

  room(size) {
    const wanted = this.length + size;
    check(wanted <= this.limit);
    if (wanted <= this.out.length) return;
    const larger = new Uint8Array(Math.min(this.limit, Math.max(wanted, this.out.length * 2)));
    larger.set(this.out.subarray(0, this.length));
    this.out = larger;
  }

  append(bytes) {
    this.room(bytes.length);
    this.out.set(bytes, this.length);
    this.length += bytes.length;
  }

  slice(size) {
    check(this.at + size <= this.bytes.length);
    this.at += size;
    return this.bytes.subarray(this.at - size, this.at);
  }

  run() {
    while (this.at < this.bytes.length) {
      const magic = this.number(4);
      if (magic >= SKIPPABLE && magic < SKIPPABLE + 16) this.slice(this.number(4));
      else this.frame(magic);
    }
    return this.out.subarray(0, this.length);
  }

  frame(magic) {
    check(magic === MAGIC);
    const flags = this.number(1), isSingle = (flags >> 5) & 1;
    if (!isSingle) this.number(1); // size of the window: everything stays in memory
    check(this.number([0, 1, 2, 4][flags & 3]) === 0);
    this.number([isSingle, 2, 4, 8][flags >> 6]);
    Object.assign(this, { start: this.length, recent: [1, 4, 8], tree: null, tables: [] });
    for (let isLast = 0; !isLast;) {
      const header = this.number(3), type = (header >> 1) & 3, size = header >> 3;
      isLast = header & 1;
      if (type === RAW) this.append(this.slice(size));
      else if (type === RLE) this.append(new Uint8Array(size).fill(this.number(1)));
      else this.block(type, this.at + size);
    }
    if (flags & 4) this.number(4);
  }

  block(type, end) {
    check(type === COMPRESSED && end <= this.bytes.length);
    const literals = this.literals();
    this.sequences(literals, end);
    this.at = end;
  }

  literals() {
    const first = this.bytes[this.at], type = first & 3, format = (first >> 2) & 3;
    if (type === RAW || type === RLE) {
      const size = format & 1 ? Math.floor(this.number(format === 1 ? 2 : 3) / 16) : this.number(1) >> 3;
      return type === RAW ? this.slice(size) : new Uint8Array(size).fill(this.number(1));
    }
    const width = [10, 10, 14, 18][format], header = Math.floor(this.number([3, 3, 4, 5][format]) / 16);
    const size = header % 2 ** width, end = this.at + Math.floor(header / 2 ** width);
    check(end <= this.bytes.length && size <= MAX_BLOCK);
    if (type !== TREELESS) this.tree = this.prefixTable(this.weights());
    check(this.tree);
    const result = new Uint8Array(size);
    if (format === 0) this.prefixCodes(end, result);
    else {
      const part = Math.ceil(size / 4), sizes = [this.number(2), this.number(2), this.number(2)];
      sizes.forEach((length, i) => this.prefixCodes(this.at + length, result.subarray(i * part, (i + 1) * part)));
      this.prefixCodes(end, result.subarray(3 * part));
    }
    return result;
  }

  weights() {
    const header = this.number(1), list = [];
    if (header >= 128) {
      const count = header - 127;
      for (const byte of this.slice(Math.ceil(count / 2))) list.push(byte >> 4, byte & 15);
      return list.slice(0, count);
    }
    const end = this.at + header, description = new Forward(this.bytes, this.at, end), table = readProbabilities(description, 6);
    const input = new Backward(this.bytes, description.nextByte, end);
    // two coders take turns until one of them would need bits that are not there
    let coder = new Coder(table, input), other = new Coder(table, input);
    while (input.left >= 0) {
      list.push(coder.symbol);
      coder.advance(input);
      [coder, other] = [other, coder];
      check(list.length < 255);
    }
    this.at = end;
    return [...list, coder.symbol];
  }

  /** Symbol and length of the code for every number of `log` bits; the weight of the last symbol follows from the others. */
  prefixTable(weights) {
    const sum = weights.reduce((n, w) => n + (w ? 2 ** (w - 1) : 0), 0), log = highestBit(sum) + 1, last = 2 ** log - sum;
    check(sum > 0 && log <= 11 && last === 2 ** highestBit(last));
    const all = [...weights, highestBit(last) + 1], symbols = new Uint8Array(1 << log), bits = new Uint8Array(1 << log);
    let at = 0;
    for (let weight = 1; weight <= log; weight++) {
      all.forEach((w, symbol) => {
        if (w !== weight) return;
        symbols.fill(symbol, at, at + 2 ** (w - 1));
        bits.fill(log + 1 - w, at, at += 2 ** (w - 1));
      });
    }
    return { log, symbols, bits };
  }

  prefixCodes(end, result) {
    const { log, symbols, bits } = this.tree, input = new Backward(this.bytes, this.at, end), mask = (1 << log) - 1;
    let state = input.read(log);
    for (let i = 0; i < result.length; i++) {
      result[i] = symbols[state];
      state = ((state << bits[state]) & mask) | input.read(bits[state]);
    }
    check(input.left === -log);
    this.at = end;
  }

  table(index, kind, mode) {
    if (mode === 0) this.tables[index] = stateTable(kind.usual, kind.log);
    else if (mode === 1) this.tables[index] = { log: 0, symbols: [this.number(1)], bits: [0], next: [0] };
    else if (mode === 2) {
      const input = new Forward(this.bytes, this.at, this.bytes.length);
      this.tables[index] = readProbabilities(input, 9);
      this.at = input.nextByte;
    }
    check(this.tables[index]);
    return this.tables[index];
  }

  sequences(literals, end) {
    let count = this.number(1), used = 0;
    if (count === 255) count = this.number(2) + 0x7F00;
    else if (count > 127) count = (count - 128) * 256 + this.number(1);
    if (count) {
      const modes = this.number(1);
      const tables = [LITERALS, OFFSETS, MATCHES].map((kind, i) => this.table(i, kind, (modes >> (6 - 2 * i)) & 3));
      const input = new Backward(this.bytes, this.at, end), [literal, offset, match] = tables.map(table => new Coder(table, input));
      const value = (kind, code) => kind.base[code] + input.read(kind.extra[code]);
      for (let i = 0; i < count; i++) {
        const distance = value(OFFSETS, offset.symbol), length = value(MATCHES, match.symbol), before = value(LITERALS, literal.symbol);
        check(used + before <= literals.length);
        this.append(literals.subarray(used, used += before));
        this.repeat(this.distance(distance, before === 0), length);
        if (i + 1 < count) for (const coder of [literal, match, offset]) coder.advance(input);
      }
      check(input.left === 0);
    }
    this.append(literals.subarray(used));
  }

  /** The numbers 1 to 3 stand for the last three distances; without literals in front they mean the next one. */
  distance(number, isShifted) {
    const { recent } = this, index = number > 3 ? 3 : number - 1 + isShifted;
    const distance = number > 3 ? number - 3 : index === 3 ? recent[0] - 1 : recent[index];
    if (index > 0) this.recent = [distance, recent[0], index === 1 ? recent[2] : recent[1]];
    return distance;
  }

  repeat(distance, length) {
    check(distance > 0 && distance <= this.length - this.start);
    this.room(length);
    // the copy may overlap what it writes, so it goes byte by byte
    for (const { out } = this, end = this.length + length; this.length < end; this.length++) out[this.length] = out[this.length - distance];
  }
}

const decompress = (bytes, limit) => new Decoder(bytes, limit).run();

function store(bytes) {
  const parts = [Buffer.from([0x28, 0xB5, 0x2F, 0xFD, 0xA0]), Buffer.alloc(4)]; // one segment, its size has four bytes
  parts[1].writeUInt32LE(bytes.length);
  for (let at = 0; at === 0 || at < bytes.length; at += MAX_BLOCK) {
    const block = bytes.subarray(at, at + MAX_BLOCK), header = block.length * 8 + (at + MAX_BLOCK >= bytes.length ? 1 : 0);
    parts.push(Buffer.from([header & 255, (header >> 8) & 255, header >> 16]), block);
  }
  return Buffer.concat(parts);
}

module.exports = { decompress, store };

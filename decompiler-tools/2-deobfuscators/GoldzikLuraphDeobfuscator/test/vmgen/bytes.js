'use strict';
/*
 * Serialised bytecode and its transport encodings.
 */

class ByteWriter {
  constructor() { this.bytes = []; }
  get length() { return this.bytes.length; }

  u8(v) { this.bytes.push(v & 255); }
  u32(v) { for (let i = 0; i < 4; i++) this.u8(Math.floor(v / 2 ** (8 * i))); }
  /** Seven bits per byte, lowest first; the high bit says that more follow. */
  varint(v) {
    while (v >= 128) {
      this.u8(128 + (v % 128));
      v = Math.floor(v / 128);
    }
    this.u8(v);
  }
  double(v) {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(v);
    this.bytes.push(...b);
  }
  int64(v) {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(BigInt.asIntN(64, BigInt(v)));
    this.bytes.push(...b);
  }
  raw(string) { for (const c of string) this.u8(c.charCodeAt(0)); }

  toString() { return Buffer.from(this.bytes).toString('latin1'); }
}

/** Two hex digits per byte; "nH" announces that the next byte occurs n times. */
function hexText(data) {
  let out = '';
  for (let i = 0; i < data.length;) {
    let n = 1;
    while (n < 9 && data[i + n] === data[i]) n++;
    if (n > 2) out += `${n}H`;
    else n = 1;
    out += data.charCodeAt(i).toString(16).toUpperCase().padStart(2, '0');
    i += n;
  }
  return out;
}

/** Ascii85 without padding rules: the data is filled up to a multiple of four bytes. "z" stands for four zero bytes. */
function ascii85Text(data) {
  let out = '';
  for (let i = 0; i < data.length; i += 4) {
    let v = 0;
    for (let j = 0; j < 4; j++) v = v * 256 + (i + j < data.length ? data.charCodeAt(i + j) : 0);
    if (v === 0) { out += 'z'; continue; }
    let group = '';
    for (let j = 0; j < 5; j++) {
      group = String.fromCharCode(33 + (v % 85)) + group;
      v = Math.floor(v / 85);
    }
    out += group;
  }
  return out;
}

/**
 * LZ77 in the flavour the loader stage unpacks: a control byte describes the next eight items, lowest bit first.
 * Bit 0: one literal byte. Bit 1: two bytes, high nibble + low byte = distance - 1 (12 bits), low nibble = length - 3.
 */
function lzText(data) {
  const out = new ByteWriter();
  const seen = new Map(); // three characters -> last positions
  let control = -1, item = 8;
  const next = bit => {
    if (item === 8) { control = out.bytes.push(0) - 1; item = 0; }
    out.bytes[control] |= bit << item++;
  };
  const remember = i => {
    const key = data.substr(i, 3);
    if (!seen.has(key)) seen.set(key, []);
    const list = seen.get(key);
    list.push(i);
    if (list.length > 16) list.shift();
  };
  for (let i = 0; i < data.length;) {
    let best = 0, from = 0;
    for (const j of seen.get(data.substr(i, 3)) || []) {
      if (i - j > 4096) continue;
      let n = 0;
      while (n < 18 && i + n < data.length && data[j + n] === data[i + n]) n++;
      if (n > best) { best = n; from = j; }
    }
    if (best < 3) {
      next(0);
      out.raw(data[i]);
      best = 1;
    } else {
      next(1);
      const distance = i - from - 1;
      out.u8((distance >> 8) * 16 + best - 3);
      out.u8(distance & 255);
    }
    for (const end = i + best; i < end; i++) remember(i);
  }
  return out.toString();
}

module.exports = { ByteWriter, hexText, ascii85Text, lzText };

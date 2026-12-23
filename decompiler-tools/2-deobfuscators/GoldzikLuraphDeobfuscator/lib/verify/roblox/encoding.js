'use strict';
// EncodingService: compression, base64 and hashes of buffers. Protected scripts unpack their own payload with it.
const crypto = require('crypto');
const zlib = require('zlib');
const zstd = require('./zstd');
const { arg } = require('./value');
const { LuaBuffer, LuaError } = require('../exec');

const MAX_OUTPUT = 1 << 28;
// Node has Zstandard from 22.15 on
const unpack = zlib.zstdDecompressSync ? bytes => zlib.zstdDecompressSync(bytes, { maxOutputLength: MAX_OUTPUT }) : bytes => zstd.decompress(bytes, MAX_OUTPUT);
const pack = zlib.zstdCompressSync ? bytes => zlib.zstdCompressSync(bytes) : zstd.store;
const HASHES = { Md5: 'md5', Sha1: 'sha1', Sha256: 'sha256' };

function bufferOf(bytes) {
  const b = new LuaBuffer(bytes.length);
  b.u8.set(bytes);
  return b;
}

const input = a => arg(a, 2, 'buffer').u8;

function decompress(a) {
  try {
    return unpack(input(a));
  } catch {
    throw new LuaError('Unable to decompress buffer: invalid data');
  }
}

/** Blake2b and Blake3 are not modelled: the host notes it and answers with zeros. */
function digest(self, item, bytes) {
  const algorithm = HASHES[item && item.name];
  if (algorithm) return crypto.createHash(algorithm).update(bytes).digest();
  self.world.host.lacks(`hash ${item && item.name}`);
  return new Uint8Array(32);
}

module.exports = {
  DecompressBuffer: (self, a) => [bufferOf(decompress(a))],
  CompressBuffer: (self, a) => [bufferOf(pack(input(a)))],
  GetDecompressedBufferSize: (self, a) => [decompress(a).length],
  Base64Encode: (self, a) => [bufferOf(Buffer.from(Buffer.from(input(a)).toString('base64'), 'latin1'))],
  Base64Decode: (self, a) => [bufferOf(Buffer.from(Buffer.from(input(a)).toString('latin1'), 'base64'))],
  ComputeBufferHash: (self, a) => [bufferOf(digest(self, a[2], input(a)))],
  ComputeStringHash: (self, a) => [Buffer.from(digest(self, a[2], Buffer.from(arg(a, 2, 'string'), 'latin1'))).toString('latin1')],
};

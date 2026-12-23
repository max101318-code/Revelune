'use strict';
// The Zstandard decoder for older versions of Node. A fixed frame is checked everywhere; where Node has Zstandard itself, both have to agree.
const zlib = require('zlib');
const { decompress, store } = require('../lib/verify/roblox/zstd');
const { Suite } = require('./harness');

const LIMIT = 1 << 20;
const TEXT = Array.from({ length: 90 }, (_, i) => `local v${i} = f(${i * i % 97}, "${(i * 7919 % 1000).toString(36)}")\n`).join('');
// TEXT at level 19 with a checksum: literals in four streams, weights and sequences with tables of their own
const FRAME = Buffer.from(`
KLUv/WRUByUOAIacTBxQb9oPP6jtNuTHshupqmpIye7uzS0MfNxMOqwBSABCAEIApi7SqO17fj4kspexONXIsudJhwfH7SGLZ8czJq9sscYNaVS2pnEZR68L
KC8hCjW01WcivMVkBiAIlCBQUIMnYAioSWAxjbQCb0BsN1HcDRejQkSk2o1JmW+2zeV1oWlKtBnfd28OmLcQzCZ59tSvSO2GwbwaKlciYesfx2SYNUaO+FPt
O/DTGMwFzPowMFNq3GFFar4+TC+yvFFupjRVuR1W5YhhXEpz13zY0kkoRov3KSv5Uuo1x5GrctL4LyMydxvbq5NOTmzeiHA0AILgslCbJWNOOL4WPN0vJpS3
OO3d0vbb5tQgJ1vxBP1tUajlXWcLRU+dJu1URHzO+hIer6LYpq1S7XPglhCpXFlVBIEJqBGA+f07kV/ZDFEFrkCi+hy1B+oMhk8b6LtrXPx8TEzf1TfqByc9
rz4iY/cM6KBx91eudnT06OjYDl0OHYlz1fr8uVR/LBV0eDlyIs9U6vPnIioDberY+Plx9amjMatrxvP8uvrQ0amjYjtqOXooy1RWvktXrbSabpCcqe2+9end
Wq3pC6AzSjRYdNQqADoHyw==`, 'base64');

// Bytes that need all kinds of blocks; the numbers are random but the same in every run
function samples() {
  let seed = 1;
  const random = n => { seed = (seed * 48271) % 0x7fffffff; return seed % n; };
  const noise = size => Buffer.from(Array.from({ length: size }, () => random(256)));
  return {
    nothing: Buffer.alloc(0),
    'one byte': Buffer.from('a'),
    zeros: Buffer.alloc(300000),
    noise: noise(140000),
    source: Buffer.from(Array.from({ length: 4000 }, (_, i) => `if x${random(50)} == ${i} then call(${random(1000)}) end\n`).join('')),
    'small numbers': Buffer.from(Array.from({ length: 60000 }, () => random(1 + random(40)))),
    'noise and repeats': Buffer.concat([noise(3000), Buffer.alloc(5000, 'abcabcd'), noise(100), Buffer.alloc(70000, 'xyz')]),
  };
}

const suite = new Suite('zstd');
const fails = work => { try { work(); return false; } catch (e) { return e instanceof RangeError; } };

suite.check('fixed frame', Buffer.from(decompress(FRAME, LIMIT)).toString() === TEXT);
suite.check('frames one after the other', decompress(Buffer.concat([FRAME, store(Buffer.from('end')), FRAME]), LIMIT).length === 2 * TEXT.length + 3);
suite.check('the limit holds', fails(() => decompress(FRAME, TEXT.length - 1)));
suite.check('no Zstandard data', fails(() => decompress(Buffer.from('return 1'), LIMIT)));
suite.check('cut off', fails(() => decompress(FRAME.subarray(0, 300), LIMIT)));

for (const [name, data] of Object.entries(samples())) {
  suite.check(`stored ${name}`, data.equals(decompress(store(data), LIMIT)));
  if (!zlib.zstdCompressSync) continue;
  suite.check(`stored ${name}, read by Node`, data.equals(zlib.zstdDecompressSync(store(data))));
  for (const level of [-5, 1, 6, 19]) {
    const packed = zlib.zstdCompressSync(data, { params: { [zlib.constants.ZSTD_c_compressionLevel]: level } });
    suite.check(`${name}, level ${level}`, data.equals(decompress(packed, LIMIT)));
  }
}
suite.finish();

'use strict';
// Hosts whose numbers have an integer and a float subtype (Lua 5.3+, FiveM): 1 and 1.0 are different constants, natives of the game take floats, and
// integers have 64 bits. Scripts are protected by test/vmgen, recovered, and both versions run in the runtime of the same host.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { generate } = require('./vmgen');
const { deobfuscate } = require('../lib/pipeline');
const RT = require('../lib/rt/runtime');
const { Suite } = require('./harness');

// see evaluator.test.js
const FEATURES = { stage: false, instructions: 'arrays', reader: 'plain' };
const SOURCE = `
local function show(...)
  local t = table.pack(...)
  for i = 1, t.n do t[i] = tostring(t[i]) .. ":" .. tostring(math.type(t[i])) end
  print(table.concat(t, " "))
end
show(1, 1.0, -1.0, 0.0, 255, 0.5, 1e15, 2 ^ 53)
show(10 / 2, 7 // 2, 7.0 // 2, 7 % 2.0, 3 | 4, 1 << 40, ~0, 5 ~ 3)
show(9007199254740993, math.maxinteger, 0x7fffffffffffffff, math.mininteger)
local alpha, step, big = 200.0, 0.25, 9007199254740993
for i = 1, 3 do alpha = alpha - step * i big = big + i end
show(alpha, big, big & 0xff)
local t = { [1.0] = "one", [2] = "two" }
show(t[1], t[2.0], #t, 1 == 1.0, 3 == 3.5)
for x = 1.0, 2.0, 0.5 do show(x) end
if alpha == 198.5 then show(alpha + 1.5) else show(alpha) end
SetTextScale(0.0, 1.0, 1)`;

function run(source, host) {
  const rt = new RT.Runtime(host), out = [];
  rt.output = text => out.push(text);
  rt.define('SetTextScale', (...a) => { out.push(a.map(v => rt.R.tostr(v)).join(' ') + '\n'); return []; });
  try {
    rt.limit({ steps: 1e6 });
    rt.load(source, '=script')();
  } catch (e) {
    if (!(e instanceof RT.LuaError)) throw e;
    out.push('error: ' + rt.R.tostr(e.value));
  } finally {
    rt.limit();
  }
  return out.join('');
}

const suite = new Suite('numbers');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'deobf-numbers-'));
try {
  for (const host of ['fivem', 'lua54']) for (const seed of [1, 2, 3]) {
    const label = `${host}, seed ${seed}`, file = path.join(folder, 'script.lua'), expected = run(SOURCE, host);
    fs.writeFileSync(file, generate(SOURCE, { style: 'v14', host, seed, features: FEATURES }), 'latin1');
    const { source, report } = deobfuscate(file);
    suite.check(`${label}: complete`, !report.incomplete, JSON.stringify(report.failures.slice(0, 3)));
    const result = run(source, host);
    suite.check(`${label}: same output`, result === expected, `expected\n${expected}\ngot\n${result}\nfrom\n${source}`);
    suite.check(`${label}: floats stay floats`, /SetTextScale\(0\.0, 1\.0, 1\)/.test(source), source.slice(-200));
  }
} finally {
  fs.rmSync(folder, { recursive: true, force: true });
}
suite.finish();

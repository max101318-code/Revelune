'use strict';
/*
 * Programs with known source, protected by test/vmgen, have to come back: complete and with the same behaviour (see vmgen/recover.js).
 *
 *   node test/recover.test.js [--all] [--open]
 *     --all     every program in every style on every host instead of one host per program and style
 *     --open    prints what the list OPEN has to contain now
 *
 * OPEN lists what does not come back yet, so that nothing else gets lost meanwhile. Whoever repairs one of them takes it off the list.
 */
const path = require('path');
const { Suite } = require('./harness');
const { programs } = require('./vmgen/programs');
const { STYLES } = require('./vmgen');
const { Threads } = require('./vmgen/threads');

const OPEN = new Set(`
v15 fivem certain-errors
v15 fivem integers
`.trim().split('\n').map(line => line.trim()));

// one case for everything that was repaired here
const REPAIRED = [
  {
    title: 'an instruction that is a table is replaced by another table',
    source: 'local function add(a, b) return a + b end\nfor i = 1, 3 do print("sum", add(i, 10)) end\nprint(#"hello")',
    style: 'v14', host: 'luau', seed: 2, features: { instructions: 'tables', selfModifying: true },
  },
  {
    // it is asked for a field more often than the registers are, and was taken for them
    title: 'the instruction is loaded into a local from before the loop',
    source: 'local function add(a, b) return a + b end\nfor i = 1, 3 do print("sum", add(i, 10)) end\nprint(#"hello")',
    style: 'v14', host: 'luau', seed: 1, features: { instructions: 'tables', outerInstruction: true },
  },
  ...['tables', 'arrays'].map(instructions => ({
    // counter() lost its parameters without a gap
    title: `the list of open registers is kept in the local that held the arguments, ${instructions}`,
    source: `
      local function counter(start, step)
        local n = start
        return function() n = n + step return n end
      end
      local list = {}
      for i = 1, 3 do list[i] = counter(i, 10) end
      print(list[1](), list[2](), list[3](), list[1]())`,
    style: 'v14', host: 'luau', seed: 1,
    features: { instructions, reusedLocals: true, parameters: false, copyCaptures: false, decoys: false, bootstrap: false },
  })),
  {
    title: 'a coroutine yields although nobody uses what the yield returns',
    source: 'local f = coroutine.wrap(function(a) coroutine.yield(a) coroutine.yield(a + 1) end)\nprint(f(1), f())',
    style: 'v14', host: 'luau', seed: 1,
  },
  {
    title: 'arithmetic with a text that is no number',
    source: 'print((pcall(function() for i = "a", 2 do end end)), (pcall(function() local a = "x" return a + 1 end)))',
    style: 'v14', host: 'luau', seed: 1,
  },
  {
    title: 'the program gives a function another environment',
    source: 'local function f() return print end\nsetfenv(f, { print = 5 })\nprint(f())',
    style: 'v14', host: 'luau', seed: 1,
  },
  {
    title: 'the program goes round in a loop without a branch or an end',
    source: 'print("start") while true do coroutine.yield() end',
    style: 'v14', host: 'luau', seed: 3,
  },
  {
    title: 'not (a > b) is no a <= b where the byte code knows both',
    source: 'local a, nan = 1, 0 / 0\nif not (a > nan) then print("not greater") end\nif a <= nan then print("less") end',
    style: 'classic', host: 'luau', seed: 1,
  },
  ...[false, true].map(antiTamper => ({
    title: `the main function decrypts the program and starts it, ${antiTamper ? 'with a key from its checks' : 'without checks'}`,
    source: 'local function add(a, b) return a + b end\nfor i = 1, 3 do print("sum", add(i, 10)) end',
    style: 'v15', host: 'luau', seed: 1, features: { wrapped: true, antiTamper },
  })),
  {
    // the blocks of the byte code are decrypted on the way: a loop that a better way to its start had cut off went on decrypting for ever
    title: 'a loop that nothing leads to any more while it changes the code',
    source: `
      local m1 = (2 - -4 % 10)
      print(false)
      print(math.floor((0 < m1 and m1 or m1) / 2), m1, false)
      local w2 = {1, m1}
      for h3 = 0, 7, 4 do
        do
          local n4 = 0
          repeat
            local fs5 = {}
            for i6 = 1, 4 do
              local v7 = w2[math.floor(-1) % #w2 + 1]
              fs5[#fs5 + 1] = function(q)
                return v7
              end
              local m1 = {(m1 + n4)}
            end
          until n4 >= 5 or 2 >= m1
          local tr14 = setmetatable({}, {
            __index = function(_, k) print("get", k) return #k end, __newindex = function(_, k, v) print("set", k, v) end,
            __add = function(_, v) print("add", v) return v end, __len = function() print("len") return 3 end,
          })
        end
      end
      print(m1)
      print(#w2, w2[1], w2[#w2])`,
    style: 'v15', host: 'luau', seed: 1014,
  },
  {
    title: 'the bit library tells the host',
    source: 'print(1 + 1)',
    style: 'v15', host: 'luajit', seed: 1, expect: { profile: 'luajit' },
  },
  // nothing tells that these are not scripts for Roblox, where the results are others
  ...['lua51', 'luajit', 'luau'].map(host => ({
    title: `results that depend on the host are not computed (${host})`,
    source: `
      print(string.rep("ab", 3, "-"), math.log(8, 2), tostring(1e15), tostring(0.1 + 0.2), tostring(2^53))
      print(string.rep("ab", 3), math.log(1), tostring(12.5), tostring(12345678901234))`,
    style: 'v15', host, seed: 2, expect: { text: ['string.rep("ab", 3, "-")', 'math.log(8, 2)', 'tostring(', '"ababab", 0, "12.5", "12345678901234"'] },
  })),
];

// a number that only depends on the name, so that a new program does not move the others to another host
const numberOf = name => [...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7);

/** Every program once per style, each time for another host. */
function* rotation(all) {
  for (const p of programs) {
    for (const [i, style] of Object.keys(STYLES).entries()) {
      if (p.styles && !p.styles.includes(style)) continue;
      const hosts = all ? p.hosts : [p.hosts[(numberOf(p.name) + i) % p.hosts.length]];
      for (const host of hosts) yield { title: `${style} ${host} ${p.name}`, name: p.name, style, host, seed: 1 };
    }
  }
}

async function main() {
  const suite = new Suite('recover'), solved = [], failing = [];
  const threads = new Threads(path.join(__dirname, 'vmgen', 'recover.js'), { width: 2, seconds: 120, stackSizeMb: 200 });
  await Promise.all([...REPAIRED, ...rotation(process.argv.includes('--all'))].map(async job => {
    const answer = await threads.run(job), problems = answer.failed ? [answer.failed] : answer.problems;
    const { profile = answer.profile, text = [] } = job.expect || {};
    if (answer.profile !== profile) problems.push(`made for ${answer.profile}`);
    problems.push(...text.filter(s => !(answer.result || '').includes(s)).map(s => `without ${s}`));
    if (problems.length) failing.push(job.title);
    if (!OPEN.has(job.title)) suite.check(job.title, !problems.length, problems.join('; '));
    else if (!problems.length) solved.push(job.title);
  }));
  threads.close();
  if (process.argv.includes('--open')) {
    console.log(failing.sort().join('\n'));
    return;
  }
  if (solved.length) console.log(`${solved.length} programs of the list OPEN come back now, take them off:\n  ${solved.join('\n  ')}`);
  suite.finish(200);
}

main();

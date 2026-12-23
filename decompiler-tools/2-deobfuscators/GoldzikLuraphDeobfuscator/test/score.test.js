'use strict';
// What test/bench/score.js calls a loop that is still a flattened state machine or a leftover of the protection, and what it must not take for one.
const { score } = require('./bench/score');

let passed = 0;
const failures = [];
function check(what, source, expected, count = 'dispatchers') {
  const found = score(source)[count];
  if (found === expected) passed++;
  else failures.push(`${what}: ${found} ${count}, expected ${expected}`);
}

const states = n => Array.from({ length: n }, (_, i) => `if s == ${i} then work(${i}) s = ${i + 1} end`).join('\n');

check('a loop that runs through numbered states', `local s = 0\nwhile s ~= 9 do\n${states(8)}\nend`, 1);
check('states that are looked for by halves', `local s = 0\nwhile true do\nif s < 4 then ${states(4)} elseif not (s >= 6 or s == 5) then s = 6 else ${states(4)} end\nend`, 1);
check('a mode of the author that is checked together with other things', `local s = 1\nwhile wait() do\n${Array.from({ length: 8 }, (_, i) => `if (s == ${i} or s == ${i + 1}) and part.Position.X < ${i} then work() s = ${i + 2} end`).join('\n')}\nend`, 0);
check('a loop with a counter', 'local n = 0\nwhile n < 10 do n = n + 1 print(n) end', 0);
check('a loop beside such code', `local s = 0\n${states(8)}\nwhile wait() do print(s) end`, 0);
check('a loop that creates a function which sees such code', `local s = 0\n${states(8)}\nwhile wait() do spawn(function() print(s) end) end`, 0);

check('an object of the VM', 'local list = __vm_table_12\nprint(list, __vm_regfile_3)', 2, 'residue');
check('LPH_CRASH() written out', 'if bad then (function() while true do end end)() LPH_CRASH() end\nif bad then (function() while true do end end)() while true do end end', 2, 'residue');
check('a value changed with a key', 'local r = bit32.bxor(f(), 431315916)', 1, 'residue');
check('a condition compared with nil', 'if (x ~= nil) == nil then print(x) end', 1, 'residue');
check('nil that is called or indexed', '(nil)(59)\nprint((nil).x, (nil)[y]);\n(nil).x = 1;\n(nil):Notify({})', 5, 'residue');
check('variables and arguments that are nil', 'local crash = nil\ncrash(nil)\nlist[1] = nil\nprint(nil == x)', 0, 'residue');
check('functions of the author that are called at once', '(function() print(1) end)()\nprint(2)', 0, 'residue');
check('a hash function of the author', 'local h = 5381\nfor i = 1, #s do h = bit32.bxor(h * 33, s:byte(i)) end\nif h == 431315916 and h ~= nil then print(__VERSION) end', 0, 'residue');

for (const f of failures) console.log('FAILED ' + f);
console.log(`score: ${passed} passed, ${failures.length} failed`);
process.exitCode = failures.length ? 1 : 0;

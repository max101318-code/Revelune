'use strict';
/*
 * Lua code that Luraph runs in the virtual machine before the script itself.
 */

// Library functions that an executor or a debugger likes to replace
const CHECKED = [
  'string.byte', 'string.sub', 'string.char', 'pcall', 'type', 'select', 'setmetatable', 'math.floor', 'table.concat', 'coroutine.wrap',
];
const PRIME = 65521;

/**
 * Anti-tamper check: everything in the list has to be a function written in C. If one is not, the script hangs in a loop without end.
 * `finish` gets the name of the variable with the checksum of all checks and its value, and returns the last statement.
 */
function antiTamper(host, rng, finish = (name, value) => `if ${name} ~= ${value} then crash(${name}) end`) {
  const luau = host.dialect === 'luau', names = luau ? [...CHECKED, 'getfenv'] : CHECKED;
  const first = rng.range(100, 90000), step = rng.range(3, 700);
  const label = name => name.split('.').pop();
  const calls = names.map((name, i) => `check(${first + i * step}, ${name}, "${label(name)}")`).join('\n');
  const checksum = names.reduce((seen, name, i) => (seen * 31 + first + i * step + label(name).length) % PRIME, 0);
  const inspect = luau ? `
    local source, line, name, parameters, isVararg = info(f, "slna")
    if source ~= expected.short_src or line ~= expected.linedefined or parameters ~= expected.nparams or isVararg ~= expected.isvararg then
      crash(number)
    end` : `
    local record = info(f, "S")
    if record.what ~= "C" or record.source ~= expected.source or record.short_src ~= expected.short_src or record.linedefined ~= expected.linedefined then
      crash(number)
    end`;
  return `
do
  local debug = debug
  assert(debug, "The debug library is required on Luau. Please open a support ticket.")
  local info = debug.${luau ? 'info' : 'getinfo'}
  local expected = { nparams = 0, source = "=[C]", namewhat = "", short_src = "[C]", isvararg = true, linedefined = -1 }
  local seen = 0
  local function crash(number)
    while true do number = number + seen end
  end
  local function check(number, f, label)
    if type(f) ~= "function" then crash(number) end
    ${inspect}
    seen = (seen * 31 + number + #label) % ${PRIME}
  end
  ${calls}
  ${finish('seen', checksum)}
end`;
}

/**
 * A function that runs before the script: it gets a function, a text and a number and calls the function with a number that depends on the
 * checksum of the text. `keyFor(index)` is the number that makes it `index`.
 */
function bootstrap(rng) {
  const text = Array.from({ length: rng.range(20, 40) }, () => String.fromCharCode(rng.range(35, 90))).join('');
  let sum = 7;
  for (const c of text) sum = (sum * 31 + c.charCodeAt(0)) % PRIME;
  return {
    text,
    keyFor: index => sum - index,
    source: `
      local begin, text, key, byte, type = ...
      local sum = 7
      for i = 1, #text do sum = (sum * 31 + byte(text, i)) % ${PRIME} end
      if type(byte) ~= "function" or type(text) ~= "string" then
        while true do sum = sum + 1 end
      end
      return begin(sum - key)`,
  };
}

/**
 * The main function of a script whose own bytecode is encrypted. The key comes from the checks (if there are any); the function decrypts the
 * beginning of the bytecode, the loader function `unlock` the rest. Globals called VM_... stand for things out of the interpreter:
 * VM_blob is the encrypted bytecode, the others are members of the loader's object.
 */
function wrapper(host, rng, checked) {
  const factor = rng.range(20, 900), step = rng.range(1, 60000), head = rng.range(16, 40);
  let key = rng.range(1, 60000);
  let checks = `local key = ${key}`;
  if (checked) checks += antiTamper(host, rng, (name, value) => { key = value; return `key = ${name}`; });
  const next = k => (k * factor + step) % PRIME;
  return {
    advance: name => `(${name} * ${factor} + ${step}) % ${PRIME}`,
    encrypt: bytes => {
      let k = key;
      return Array.from(bytes, c => { k = next(k); return String.fromCharCode((c.charCodeAt(0) + k) % 256); }).join('');
    },
    source: `
      ${checks}
      local blob, head = VM_blob, {}
      for i = 1, ${head} do
        key = (key * ${factor} + ${step}) % ${PRIME}
        head[i] = VM_char((VM_byte(blob, i) - key) % 256)
      end
      local program = VM_unlock(VM_concat(head), blob, key)
      return VM_run(program)(...)`,
  };
}

module.exports = { antiTamper, bootstrap, wrapper };

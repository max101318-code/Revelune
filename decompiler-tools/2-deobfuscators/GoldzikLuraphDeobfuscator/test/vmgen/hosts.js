'use strict';
/*
 * What the hosts of protected scripts offer to an interpreter written in Lua.
 *
 *   dialect    name of the grammar in lib/lang/parser.js
 *   bits       'bit32', 'bit' (LuaJIT, signed results), 'native' operators or null
 *   fenv       getfenv / setfenv exist, otherwise the environment is _ENV
 *   integers   numbers have an integer subtype that programs can see
 *   pack       string.unpack exists          move      table.move exists
 *   compound   `x += 1` can be written        continue  is a statement        goto  exists
 */
const HOSTS = {
  luau: {
    dialect: 'luau', bits: 'bit32', fenv: true, integers: false, pack: true, move: true, compound: true, continue: true, goto: false,
    unpack: 'unpack', load: 'loadstring', ldexp: true, utf8: true, generalIteration: true,
  },
  lua51: {
    dialect: 'lua51', bits: null, fenv: true, integers: false, pack: false, move: false, compound: false, continue: false, goto: false,
    unpack: 'unpack', load: 'loadstring', ldexp: true, utf8: false,
  },
  luajit: {
    dialect: 'luajit', bits: 'bit', fenv: true, integers: false, pack: false, move: false, compound: false, continue: false, goto: true,
    unpack: 'unpack', load: 'loadstring', ldexp: true, utf8: false,
  },
  lua54: {
    dialect: 'lua54', bits: 'native', fenv: false, integers: true, pack: true, move: true, compound: false, continue: false, goto: true,
    unpack: 'table.unpack', load: 'load', ldexp: false, utf8: true,
  },
  fivem: {
    dialect: 'cfx', bits: 'native', fenv: false, integers: true, pack: true, move: true, compound: true, continue: false, goto: true,
    unpack: 'table.unpack', load: 'load', ldexp: false, utf8: true,
  },
};
for (const [name, host] of Object.entries(HOSTS)) host.name = name;

const BIT_NAMES = ['bxor', 'band', 'bor', 'bnot', 'lshift', 'rshift'];
const WORD = 4294967296;

// Lua 5.1 has no bit operations. Numbers are combined four bits at a time through a table of all nibble pairs.
const NIBBLES = `(function()
  local $xor16, $and16 = {}, {}
  for $x = 0, 15 do
    for $y = 0, 15 do
      local $p, $q, $xr, $ar, $bit = $x, $y, 0, 0, 1
      for $i = 1, 4 do
        local $pb, $qb = $p % 2, $q % 2
        if $pb ~= $qb then $xr = $xr + $bit elseif $pb == 1 then $ar = $ar + $bit end
        $p, $q, $bit = ($p - $pb) / 2, ($q - $qb) / 2, $bit * 2
      end
      $xor16[$x * 16 + $y], $and16[$x * 16 + $y] = $xr, $ar
    end
  end
  return function($nibbles, $m, $n)
    local $r, $scale = 0, 1
    $m, $n = $m % ${WORD}, $n % ${WORD}
    while $m > 0 or $n > 0 do
      local $ml, $nl = $m % 16, $n % 16
      $r = $r + ($nibbles and $xor16 or $and16)[$ml * 16 + $nl] * $scale
      $m, $n, $scale = ($m - $ml) / 16, ($n - $nl) / 16, $scale * 16
    end
    return $r
  end
end)()`;

// Product of two 32 bit numbers modulo 2^32 without losing digits in doubles: $mul32 of the v15 machines
const MUL32 = `function($x, $y)
  local $xl, $yl = $x % 65536, $y % 65536
  return ($xl * $yl + (($x - $xl) / 65536 * $yl + $xl * (($y - $yl) / 65536)) % 65536 * 65536) % ${WORD}
end`;

/**
 * 32 bit operations of a host: `define` lists helpers as [name, Lua expression] in the order in which they have to be created,
 * the functions build the text of an operation from the texts of its operands.
 */
function bitOperations(host) {
  if (host.bits === 'native') {
    return {
      define: [],
      bxor: (a, b) => `(${a} ~ ${b})`,
      band: (a, b) => `(${a} & ${b})`,
      bor: (a, b) => `(${a} | ${b})`,
      bnot: a => `(~${a} & 4294967295)`,
      lshift: (a, n) => `(${a} << ${n} & 4294967295)`,
      rshift: (a, n) => `(${a} >> ${n})`,
      mul32: (a, b) => `(${a} * ${b} & 4294967295)`,
    };
  }
  const calls = Object.fromEntries([...BIT_NAMES, 'mul32'].map(n => [n, (...a) => `$${n}(${a.join(', ')})`]));
  if (host.bits === 'bit32') return { define: BIT_NAMES.map(n => [n, `bit32.${n}`]), ...calls };
  if (host.bits === 'bit') {
    return { define: BIT_NAMES.map(n => [n, `function(...) return bit.${n}(...) % ${WORD} end`]), ...calls };
  }
  return {
    define: [
      ['bitwise', NIBBLES],
      ['bxor', 'function($ba, $bb) return $bitwise(true, $ba, $bb) end'],
      ['band', 'function($ba, $bb) return $bitwise(false, $ba, $bb) end'],
      ['bor', `function($ba, $bb) return ($ba + $bb - $bitwise(false, $ba, $bb)) % ${WORD} end`],
      ['bnot', `function($ba) return ${WORD - 1} - $ba % ${WORD} end`],
      ['lshift', `function($ba, $bb) return $ba * 2 ^ $bb % ${WORD} end`],
      ['rshift', 'function($ba, $bb) return ($ba - $ba % 2 ^ $bb) / 2 ^ $bb end'],
    ],
    ...calls,
  };
}

module.exports = { HOSTS, bitOperations, MUL32 };

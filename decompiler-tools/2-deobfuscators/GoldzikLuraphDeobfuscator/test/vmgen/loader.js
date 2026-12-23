'use strict';
/*
 * The part of a v13 - v15 script around the interpreter: builtins, helper functions and the statements that decode the payload.
 *
 *   shape 'function'  return (function(byte, sub, 3, ...) ... end)(string.byte, string.sub, 3, ...)(...)          v13 - v14.3
 *         'members'   return ({ a = string.byte, run = function(self) ... end, ... }):run()(...)                   v14.4 and later
 *         'object'    return setmetatable({ [104] = string.byte, ... }, {}):run()(...)                              v15
 *   states            the statements run inside state machines instead of one after the other: small ones full of junk arithmetic, for
 *                     'object' a single one whose states are methods that return the number of the next state
 *
 * Helpers and loader variables are written as $name everywhere. In the member shapes they are fields: builtins of the object itself, the
 * others of a table that the methods hand around, or of the object as well.
 */
const { shuffle, quote } = require('./text');
const { stateLoop } = require('./assembler');
const { bitOperations } = require('./hosts');

const WORD = 4294967296;

class Loader {
  constructor({ names, rng, host, shape, states }) {
    Object.assign(this, { names, rng, host, shape, states });
    this.functions = shape === 'function';
    this.bits = bitOperations(host);
    this.prelude = [];
    this.builtins = new Map();
    this.steps = [];
    this.variables = [];
    this.members = [];
    this.free = shuffle(Array.from({ length: 250 }, (_, i) => i + 1), rng); // unused numeric keys of the object
    this.keys = Array.from({ length: 9 }, () => rng.int(WORD));
    for (const [name, expression] of this.bits.define) {
      if (host.bits === 'bit32') this.builtin(name, expression); else this.prelude.push(`local $${name} = ${expression}`);
    }
    if (!this.functions) names.alias('keys', `${names.of('self')}.${names.fresh()}`);
  }

  field(numeric) { return numeric ? `[${this.free.pop()}]` : `.${this.names.fresh()}`; }

  builtin(name, expression) {
    this.builtins.set(name, expression);
    if (!this.functions) this.names.alias(name, `${this.names.of('self')}${this.field(this.shape === 'object')}`);
  }
  /** Adds a method with a numeric name to the object and returns the number. */
  member(value) {
    const key = this.field(true);
    this.members.push([key, value]);
    return Number(key.slice(1, -1));
  }
  /** Numeric name of a builtin of the object, or of a variable that was declared with one. */
  keyOf(name) { return Number(/\[(\d+)\]$/.exec(this.names.of(name))[1]); }

  /** A loader variable: visible in everything that runs later, however the loader is cut up. */
  define(name, value) {
    this.declare(name);
    this.steps.push(`$${name} = ${value}`);
  }
  declare(name, numeric = this.shape === 'object' && this.rng.chance(0.5)) {
    if (this.variables.includes(name)) return;
    this.variables.push(name);
    if (this.shape === 'object') this.names.alias(name, `${this.names.of('self')}${this.field(numeric)}`);
    else if (!this.functions) this.names.alias(name, `${this.names.of('state')}[${this.variables.length}]`);
  }
  run(statements) { this.steps.push(statements); }

  sequence(statements) {
    if (!this.states || statements.length < 2) return statements.join('\n');
    // several machines of three to six statements each, like the original
    const out = [], known = Object.fromEntries(this.keys.map((k, i) => [`$keys[${i + 1}]`, k]));
    for (let i = 0; i < statements.length;) {
      const n = this.rng.range(3, 6);
      out.push(`do\n${stateLoop(statements.slice(i, i + n), this.rng, this.bits, known)}\nend`);
      i += n;
    }
    return out.join('\n');
  }

  /** The whole chunk; `result` is an expression for the main closure. */
  render(result) {
    const prelude = this.prelude.join('\n');
    const keyTable = `{ ${this.keys.join(', ')} }`;
    if (this.functions) {
      const items = [...this.builtins].map(([name, expression]) => [`$${name}`, expression]);
      for (let i = this.rng.range(3, 8); i > 0; i--) items.push([`$unused${i}`, this.rng.pick(['nil', 'false', '1', '2', '7', '"__mode"', '"<d"', '"n"', '255'])]);
      const mixed = shuffle(items, this.rng);
      return `${prelude}
return (function(${mixed.map(x => x[0]).join(', ')})
  local $keys = ${keyTable}
  local ${this.variables.map(v => `$${v}`).join(', ')}
  ${this.sequence(this.steps)}
  return ${result}
end)(${mixed.map(x => x[1]).join(', ')})(...)`;
    }

    // members: builtins, constants, methods with a few statements each and the method that calls them in order
    const main = this.names.fresh(), self = this.names.of('self').length;
    const members = [...this.members, ...[...this.builtins].map(([name, expression]) => [this.names.of(name).slice(self), expression])];
    if (this.shape === 'object' && this.states) {
      members.push([`.${main}`, `function($self)\n${this.flow(result, members)}\nend`]);
    } else {
      const object = this.shape === 'object', calls = [];
      if (!object) members.push([this.names.of('keys').slice(self), keyTable]);
      for (let i = 0; i < this.steps.length;) {
        const n = this.rng.range(1, 6), method = this.names.fresh();
        members.push([`.${method}`, `function($self${object ? '' : ', $state'})\n${this.sequence(this.steps.slice(i, i + n))}\nend`]);
        calls.push(`$self:${method}(${object ? '' : '$state'})`);
        i += n;
      }
      members.push([`.${main}`, `function($self)\n${object ? '' : 'local $state = {}\n'}${this.sequence(calls)}\nreturn ${result}\nend`]);
    }
    const fields = shuffle(members, this.rng).map(([key, value]) => `${key.replace(/^\./, '')} = ${value}`);
    const object = `{ ${fields.join(',\n')} }`;
    return `${prelude}\nreturn ${this.shape === 'object' ? `setmetatable(${object}, {})` : `(${object})`}:${main}()(...)`;
  }

  /** The steps as states of one loop; groups of neighbouring states become methods, which are added to `members`. */
  flow(result, members) {
    const { rng } = this, numbers = shuffle(Array.from({ length: 200 }, (_, i) => i), rng).slice(0, this.steps.length + 1);
    const states = this.steps.map((text, i) => ({ to: numbers[i], text: `${text}\nreturn ${numbers[i + 1]}` }));
    states.push({ to: numbers[this.steps.length], text: `return ${result}`, final: true });
    states.sort((a, b) => a.to - b.to);
    const groups = [];
    for (let i = 0; i < states.length;) {
      let n = 1;
      while (!states[i].final && n < rng.range(2, 4) && i + n < states.length && !states[i + n].final) n++;
      const group = states.slice(i, i + n);
      if (group[0].final) {
        groups.push(group[0]);
      } else {
        const method = this.names.fresh();
        members.push([`.${method}`, `function($self, $phase)\n${upTo(group)}\nend`]);
        groups.push({ to: group[n - 1].to, text: `$phase = $self:${method}($phase)` });
      }
      i += n;
    }
    return `local $phase = ${numbers[0]}\nwhile true do\n${upTo(groups)}\nend`;
  }
}

/** Binary search for $phase over sorted ranges: { to: last number of the range, text } */
function upTo(ranges) {
  if (ranges.length === 1) return ranges[0].text;
  const half = Math.ceil(ranges.length / 2);
  return `if $phase <= ${ranges[half - 1].to} then\n${upTo(ranges.slice(0, half))}\nelse\n${upTo(ranges.slice(half))}\nend`;
}

// ---- helpers -------------------------------------------------------------------------------------------------------------------------------

/** unpack(first, table, last). The recursive version hands out eight values per level and does not need a builtin. */
function unpackRange(kind, rng) {
  if (kind === 'native') return ['function($first, $list, $last) return $unpack($list, $first, $last) end'];
  const sizes = [8, 7, 6, 5, 4, 3, 2, 1];
  const branches = sizes.map((n, i) => {
    const values = Array.from({ length: n }, (_, j) => (j ? `$list[$first + ${j}]` : '$list[$first]')).join(', ');
    const condition = rng.chance(0.5) ? `$n >= ${n}` : `$n > ${n - 1}`;
    return `${i === sizes.length - 1 ? 'else' : `${i ? 'elseif' : 'if'} ${condition} then`}\nreturn ${values}, $unpackSlow($first + ${n}, $list, $last)`;
  });
  return [
    `function($first, $list, $last)
      if $first > $last then return end
      local $n = $last - $first + 1
      ${branches.join('\n')}
      end
    end`,
    `function($first, $list, $last)
      if $last - $first + 1 > 7997 then return $unpackSlow($first, $list, $last) end
      return $unpack($list, $first, $last)
    end`,
  ];
}

/** Helper functions of all interpreters: $unpackRange, $pack and, where the language can iterate over tables, $iterator. */
function helpers(loader, { host, unpack, rng }) {
  const [slow, fast] = unpackRange(unpack, rng);
  if (fast) loader.define('unpackSlow', slow);
  loader.define('unpackRange', fast || slow);
  loader.define('pack', 'function(...)\nlocal $n = $select("#", ...)\nif $n == 0 then return 0, {} end\nreturn $n, { ... }\nend');
  if (host.generalIteration) loader.define('iterator', ITERATOR);
}

// Values for `for ... in value do` without a function: Luau iterates over tables directly
const ITERATOR = `function($f, $s, $c)
  if $type($f) ~= "table" then return $f, $s, $c end
  local $meta = $getmetatable($f)
  if $meta and $meta.__iter then return $meta.__iter($f) end
  if $meta and $meta.__call then return $f, $s, $c end
  return $next, $f, nil
end`;

const hexDecoder = `$gsub($sub($payload, 5), "..", function($pair)
  if $byte($pair, 2) == 72 then
    $times = $tonumber($sub($pair, 1, 1))
    return ""
  end
  local $c = $char($tonumber($pair, 16))
  if $times then
    $c = $rep($c, $times)
    $times = nil
  end
  return $c
end)`;

function ascii85Decoder(host) {
  const bytes = host.pack ? '$pack4(">I4", $v)' : '$char($floor($v / 16777216), $floor($v / 65536) % 256, $floor($v / 256) % 256, $v % 256)';
  return `(function($s)
  $s = $gsub($s, "z", "!!!!!")
  return $gsub($s, ".....", $setmetatable({}, {
    __index = function($cache, $group)
      local $a, $b, $c, $d, $e = $byte($group, 1, 5)
      local $v = $e - 33 + ($d - 33) * 85 + ($c - 33) * 7225 + ($b - 33) * 614125 + ($a - 33) * 52200625
      $e = ${bytes}
      $cache[$group] = $e
      return $e
    end
  }))
end)($sub($payload, 5))`;
}

/** Where the decoded payload is kept in $data, and the texts that make it from a string and read places p to q of it (they count from 1). */
const STORAGE = {
  string: {
    byte: p => `$byte($data, ${p}, ${p})`,
    bytes: (p, q) => `$byte($data, ${p}, ${q})`,
    string: (p, q) => `$sub($data, ${p}, ${q})`,
  },
  bytes: {
    convert: s => `(function($s)\nlocal $list = {}\nfor $i = 1, #$s do $list[$i] = $byte($s, $i) end\nreturn $list\nend)(${s})`,
    byte: p => `$data[${p}]`,
    set: (p, v) => `$data[${p}] = ${v}`,
    bytes: (p, q) => `$unpackRange(${p}, $data, ${q})`,
    string: (p, q) => `$char($unpackRange(${p}, $data, ${q}))`,
  },
  buffer: {
    builtins: {
      fromstring: 'buffer.fromstring', readu8: 'buffer.readu8', writeu8: 'buffer.writeu8', readf64: 'buffer.readf64', readstring: 'buffer.readstring',
    },
    convert: s => `$fromstring(${s})`,
    byte: p => `$readu8($data, ${p} - 1)`,
    set: (p, v) => `$writeu8($data, ${p} - 1, ${v})`,
    string: (p, q) => `$readstring($data, ${p} - 1, ${q} - (${p}) + 1)`,
    double: '$readf64($data, $pos - 1)',
  },
};

/**
 * Functions that read the decoded payload.
 *   kind   'plain', or 'coroutine' for a generator that delivers one number per call, or 'nested' with one branch per length (v15)
 */
function readers(loader, { host, kind, xor, storage = 'string' }) {
  const at = STORAGE[storage];
  if (at.convert) loader.run(`$data = ${at.convert('$data')}`);
  loader.define('readByte', `function()\nlocal $b = ${at.byte('$pos')}\n$pos = $pos + 1\nreturn $b\nend`);
  const decode = `local $scale, $v = 1, 0
    repeat
      local $b = ${at.byte('$pos')}
      $v = $v + ($b > 127 and $b - 128 or $b) * $scale
      $scale = $scale * 128
      $pos = $pos + 1
    until $b < 128`;
  loader.define('readInt', {
    plain: `function()\n${decode}\nreturn $v\nend`,
    coroutine: `$wrap(function()\nwhile true do\n${decode}\n$yield($v)\nend\nend)`,
    nested: `function()
      local $x = ${at.byte('$pos')}
      if $x < 128 then
        $pos = $pos + 1
        return $x
      end
      local $y = ${at.byte('$pos + 1')}
      if $y < 128 then
        $pos = $pos + 2
        return $x - 128 + $y * 128
      else
        local $z = ${at.byte('$pos + 2')}
        if 128 > $z then
          $pos = $pos + 3
          return $x - 128 + ($y - 128) * 128 + $z * 16384
        end
      end
      ${decode}
      return $v
    end`,
  }[kind]);
  // values from 2^52 on stand for negative numbers
  loader.define('readSigned', 'function()\nlocal $v = $readInt()\nif $v >= 4503599627370496 then return $v - 9007199254740992 end\nreturn $v\nend');
  const packed = storage === 'string' ? '$data, $pos' : at.string && at.string('$pos', '$pos + 7');
  loader.define('readDouble', at.double || host.pack ? `function()
    local $v = ${at.double || `$unpackBytes("<d", ${packed})`}
    $pos = $pos + 8
    return $v
  end` : `function()
    local $a, $b, $c, $d, $e, $f, $g, $h = ${at.bytes('$pos', '$pos + 7')}
    $pos = $pos + 8
    local $sign = $h > 127 and -1 or 1
    local $exponent = $h % 128 * 16 + $floor($g / 16)
    local $mantissa = ((((($g % 16 * 256 + $f) * 256 + $e) * 256 + $d) * 256 + $c) * 256 + $b) * 256 + $a
    if $exponent == 2047 then return $mantissa == 0 and $sign / 0 or 0 / 0 end
    if $exponent == 0 then return $sign * $mantissa * 2 ^ -1074 end
    return $sign * ($mantissa / 4503599627370496 + 1) * 2 ^ ($exponent - 1023)
  end`);
  if (host.integers) loader.define('readLong', `function()\nlocal $v = $unpackBytes("<i8", ${packed})\n$pos = $pos + 8\nreturn $v\nend`);
  loader.define('readString', xor ? `function()
    local $n, $parts, $s = $readInt(), {}, ${xor.seed}
    for $i = 1, $n do
      $s = ($s * ${xor.factor} + ${xor.step}) % 256
      $parts[$i] = $char(${loader.bits.bxor('$readByte()', '$s')})
    end
    return $concat($parts)
  end` : `function()
    local $n = $readInt()
    $pos = $pos + $n
    return ${at.string('$pos - $n', '$pos - 1')}
  end`);
}

/** The builtins every loader needs. */
function standardBuiltins(loader, host) {
  const list = {
    byte: 'string.byte', sub: 'string.sub', gsub: 'string.gsub', char: 'string.char', match: 'string.match', rep: 'string.rep', concat: 'table.concat',
    select: 'select', setmetatable: 'setmetatable', getmetatable: 'getmetatable', type: 'type', tostring: 'tostring', tonumber: 'tonumber', error: 'error',
    pcall: 'pcall', next: 'next', wrap: 'coroutine.wrap', yield: 'coroutine.yield', floor: 'math.floor', unpack: host.unpack,
    getfenv: host.fenv ? 'getfenv' : 'getfenv or function() return _ENV end',
    setfenv: host.fenv ? 'setfenv' : 'setfenv or function($f) return $f end',
  };
  if (host.move) list.move = 'table.move';
  if (host.dialect === 'luau') list.create = 'table.create';
  if (host.pack) Object.assign(list, { pack4: 'string.pack', unpackBytes: 'string.unpack' });
  for (const [name, expression] of Object.entries(list)) loader.builtin(name, expression);
}

// ---- loader stage ----------------------------------------------------------------------------------------------------------------------------

/**
 * Packs a script: the result unpacks its text (lzText in bytes.js, as ascii85) and hands it to loadstring. Before that it feeds loadstring
 * junk that every real host rejects.
 */
function stage(names, host, text) {
  const { ascii85Text, lzText } = require('./bytes');
  const packed = lzText(text);
  const bytes = '$char($floor($v / 16777216), $floor($v / 65536) % 256, $floor($v / 256) % 256, $v % 256)';
  return `
local $byte, $char, $gsub, $sub, $floor, $concat, $load = string.byte, string.char, string.gsub, string.sub, math.floor, table.concat, ${host.load}
local $data = $gsub($gsub(${names.hide(quote(ascii85Text(packed)))}, "z", "!!!!!"), ".....", function($group)
  local $a, $b, $c, $d, $e = $byte($group, 1, 5)
  local $v = (((($a - 33) * 85 + $b - 33) * 85 + $c - 33) * 85 + $d - 33) * 85 + $e - 33
  return ${bytes}
end)
for $i, $junk in ipairs({ "\\27LuaP", tostring($char), "=" }) do
  if $load($junk) then return end
end
local $out, $n, $pos, $size = {}, 0, 1, ${packed.length}
while $pos <= $size do
  local $control = $byte($data, $pos)
  $pos = $pos + 1
  for $i = 1, 8 do
    if $pos > $size then break end
    if $control % 2 == 0 then
      $n = $n + 1
      $out[$n] = $sub($data, $pos, $pos)
      $pos = $pos + 1
    else
      local $x, $y = $byte($data, $pos, $pos + 1)
      $pos = $pos + 2
      local $from = $n - $floor($x / 16) * 256 - $y
      for $j = $from, $from + $x % 16 + 2 do
        $n = $n + 1
        $out[$n] = $out[$j]
      end
    end
    $control = $floor($control / 2)
  end
end
return $load($concat($out))(...)`;
}

module.exports = { Loader, STORAGE, hexDecoder, ascii85Decoder, helpers, readers, standardBuiltins, stage };

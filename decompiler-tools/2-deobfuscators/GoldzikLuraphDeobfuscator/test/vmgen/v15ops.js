'use strict';
/*
 * Operations of the v15 machines that operations.js does not have or does in another way.
 *
 *   v15Operations(machine, f) -> { OP: instr => [Operation] }
 *   linkOpenResults(proto)       notes for every instruction that uses open results which register they are in
 *   joinJumps(code, keep)        a test and the jump behind it become one instruction with two targets
 *   keystream(kind, region)      what DECRYPT combines the instructions of a region with, for the writer
 *   packOperand(value, number)   operand and opcode in one number, for instructions that decode themselves
 *
 * A dispatch loop ends the function with `return` and its values or, inside pcall, with the flags `is it a call?, are the values packed?`
 * followed by the first register (or the packed values) and the last register.
 */
const { closeCells } = require('./operations');
const { isOpen } = require('./passes');

function linkOpenResults(proto) {
  let last = null;
  for (const i of proto.code) {
    if (i.op === 'VARARG') i.skip = proto.nparams;
    if (((i.op === 'CALL' || i.op === 'TAILCALL') && i.nargs < 0) || ((i.op === 'RETURN' || i.op === 'SETLIST') && i.n < 0)) i.open = last;
    if (isOpen(i)) last = i.a;
  }
}

function joinJumps(code, keep, rng) {
  const targets = new Set(code.map(i => i.to));
  for (let at = code.length - 2; at >= 0; at--) {
    const [test, jump] = [code[at], code[at + 1]];
    if (test.op !== 'TESTJ' || jump.op !== 'JMP' || targets.has(jump) || keep.has(test) || keep.has(jump) || rng.chance(0.3)) continue;
    Object.assign(test, { op: 'CHOOSE', other: jump.to });
    code.splice(at + 1, 1);
  }
}

const masks = kind => (kind === 'counter' ? [0, 0, 0, 0] : [0, 7, 14, 21]); // which bits of the generator go to which array

function* keystream(kind, { key, salt }) {
  let s = (salt ^ key) >>> 0;
  for (let j = 1; ; j++) {
    if (kind === 'counter') {
      yield masks(kind).map(() => (s ^ j) & 127);
      continue;
    }
    s = (s ^ (s << 13)) >>> 0;
    s = (s ^ (s >>> 17)) >>> 0;
    s = (s ^ (s << 5)) >>> 0;
    yield masks(kind).map(shift => (s >>> shift) & 127);
  }
}

function packOperand(value, number) {
  for (const [width, least, limit] of [[7, 0, 2 ** 14], [14, 2 ** 14, 2 ** 21], [21, 2 ** 21, 2 ** 32]]) {
    const packed = number * 2 ** width + value;
    if (value < 2 ** width && packed >= least && packed < limit) return packed;
  }
  throw new Error(`vmgen: cannot pack ${value} and opcode ${number}`);
}

function v15Operations(machine, f) {
  const { host, bits, cell, kinds, fields } = machine, packed = f.results === 'packed', direct = !machine.protectedLoop;
  const a = i => ({ int: i.a + 1 });
  const registers = (from, n) => Array.from({ length: n }, (_, j) => `$R[$a + ${from + j}]`).join(', ');
  const copy = (list, from, to, at, target) => (host.move
    ? `$move(${list}, ${from}, ${to}, ${at}, ${target})`
    : `for $i = ${from}, ${to} do ${target}[${at} + $i - (${from})] = ${list}[$i] end`);

  /*
   * The values of a call, a return or a constructor: registers $a + from up to a number of them, or up to the open results. Returns the
   * statements that have to run before, the text of the values, and the last register or the packed table if they have a name.
   */
  const values = (i, from, count) => {
    if (count >= 0) {
      if (count <= 3) return { before: '', args: {}, text: registers(from, count), last: `$a + ${from + count - 1}` };
      return { before: '', args: { n: { int: from + count - 1 } }, text: `$unpackRange($a + ${from}, $R, $a + {n})`, last: '$a + {n}' };
    }
    if (!packed) return { before: '', args: {}, text: `$unpackRange($a + ${from}, $R, $top)`, last: '$top' };
    const args = { n: { int: i.open + 1 } }, single = i.open - i.a - from;
    if (single === 0) return { before: 'local $v = $R[{n}]\n', args, text: '$unpackRange(1, $v, $v.n)', table: '$v' };
    if (single <= 2) return { before: 'local $v = $R[{n}]\n', args, text: `${registers(from, single)}, $unpackRange(1, $v, $v.n)`, spread: true };
    return {
      before: `local $p = {n}\nlocal $v = $R[$p]\n${copy('$v', 1, '$v.n', '$p', '$R')}\n`,
      args,
      text: `$unpackRange($a + ${from}, $R, $p + $v.n - 1)`,
      last: '$p + $v.n - 1',
    };
  };

  const call = i => {
    const { before, args, text } = values(i, 1, i.nargs), called = `$R[$a](${text})`, head = `local $a = {a}\n${before}`;
    if (i.nres < 0) return [{ body: `${head}$R[$a] = $packed(${called})`, args: { a: a(i), ...args } }];
    if (i.nres <= 2) return [{ body: `${head}${i.nres ? `${registers(0, i.nres)} = ` : ''}${called}`, args: { a: a(i), ...args } }];
    return [{ body: `${head}local $list = $packed(${called})\n${copy('$list', 1, '{m}', '$a', '$R')}`, args: { a: a(i), ...args, m: { int: i.nres } } }];
  };

  const leave = i => {
    const isCall = i.op === 'TAILCALL', close = closeCells(machine, 1), count = isCall ? i.nargs : i.n;
    if (!isCall && count === 0) return [{ body: `${close}\ndo return end`, args: {} }];
    const { before, args, text, last, table, spread } = values(i, isCall ? 1 : 0, count);
    const head = `local $a = {a}\n${before}`;
    let result;
    if (direct) result = isCall ? `$R[$a](${text})` : text;
    else if (table) result = `${isCall}, true, ${isCall ? '$a, ' : ''}${table}`;
    else if (spread) result = `${isCall}, true, ${isCall ? '$a, ' : ''}$packed(${text})`;
    else result = `${isCall}, false, $a, ${last}`;
    return [{ body: `${head}${close}\ndo return ${result} end`, args: { a: a(i), ...args } }];
  };

  const setList = i => {
    if (i.n >= 0) {
      return [{ body: `local $a = {a}\n${copy('$R', '$a + 1', '$a + {n}', '{base} + 1', '$R[$a]')}`, args: { a: a(i), n: { int: i.n }, base: { int: i.base } } }];
    }
    const single = i.open - i.a - 1;
    return [{
      body: `local $a = {a}
        local $v, $t = $R[$a + ${single + 1}], $R[$a]
        ${single ? `for $i = 1, ${single} do $t[{base} + $i] = $R[$a + $i] end` : ''}
        ${copy('$v', 1, '$v.n', `{base} + ${single + 1}`, '$t')}`,
      args: { a: a(i), base: { int: i.base } },
    }];
  };

  const varargs = i => {
    const rest = i.skip ? '$select({n}, ...)' : '...', args = { a: a(i), ...(i.skip && { n: { int: i.skip + 1 } }) };
    if (i.n < 0) return [{ body: `$R[{a}] = $packed(${rest})`, args }];
    if (i.n === 1) return [{ body: `$R[{a}] = (${rest})`, args }];
    return [{ body: `local $list = { ${rest} }\n${copy('$list', 1, '{m}', '{a}', '$R')}`, args: { ...args, m: { int: i.n } } }];
  };

  const closure = i => {
    const make = f.maker === 'proto'
      ? `local $f = $self[$p[${fields.member}]]($self, nil, $list, $p)`
      : `$p[$p[0]] = $list\nlocal $f = {f}($unpackRange(1, $p, $p[-2]))\n$p[$p[0]] = false`;
    return [{
      body: `local $p = {p}
        local $wanted = $p[${f.maker === 'proto' ? fields.captures : -1}]
        local $count = $wanted and #$wanted / 2 or 0
        local $list = $count > 0 and {}
        if $list then
          for $i = 1, $count, 1 do
            local $r, $kind = $wanted[$i * 2 - 1], $wanted[$i * 2]
            if $kind == ${kinds.register} then
              $open = $open or {}
              local $c = $open[$r]
              if not $c then
                $c = { [${cell.index}] = $r, [${cell.table}] = $R }
                $open[$r] = $c
              end
              $list[$i - 1] = $c
            elseif $kind == ${kinds.value} then
              $list[$i - 1] = $R[$r]
            elseif $kind == ${kinds.up} then
              $list[$i - 1] = $ups[$r]
            end
          end
        end
        ${make}
        $setfenv($f, $env)
        $R[{a}] = $f`,
      args: { a: a(i), p: { proto: i.proto }, ...(f.maker === 'curried' && { f: { factory: i.proto } }) },
    }];
  };

  /*
   * Decrypts the instructions behind it and becomes a no-op. The bits of a generator, started with the key register and a number of the
   * instruction, are combined with opcodes and operands.
   */
  const decrypt = i => {
    const { region } = i, counter = f.encrypted === 'counter', shifts = masks(f.encrypted);
    const advance = counter
      ? `local $s = ${bits.band(bits.bxor('$seed', '$j'), '127')}`
      : `$seed = ${bits.bxor('$seed', bits.lshift('$seed', 13))}
        $seed = ${bits.bxor('$seed', bits.rshift('$seed', 17))}
        $seed = ${bits.bxor('$seed', bits.lshift('$seed', 5))}`;
    const change = machine.arrays.map((array, n) => (
      `${array}[$at] = ${bits.bxor(`${array}[$at]`, counter ? '$s' : bits.band(shifts[n] ? bits.rshift('$seed', shifts[n]) : '$seed', '127'))}`));
    return [{
      body: `local $at, $seed = {from}, ${bits.bxor('{k}', '$key')}
        for $j = 1, {n}, 1 do
          $at = $at + 1
          ${advance}
          ${change.join('\n')}
        end
        ${machine.ops}[$pc] = ${machine.nop}`,
      args: { from: { target: region.first }, n: { int: () => region.size }, k: { int: region.salt } },
      fixed: true,
      alone: true,
    }];
  };

  const operations = {
    CLOSURE: closure,
    TAILCALL: leave,
    RETURN: leave,
    NOP: () => [{ body: '', args: {} }],
    CHOOSE: i => {
      const [yes, no] = i.want ? ['{to}', '{other}'] : ['{other}', '{to}'];
      return [{
        body: f.conditional ? `$pc = if $R[{b}] then ${yes} else ${no}` : `if $R[{b}] then $pc = ${yes} else $pc = ${no} end`,
        args: { b: { int: i.b + 1 }, to: { target: i.to }, other: { target: i.other } },
        jumps: true,
      }];
    },
    SWITCH: i => [{ body: '$mode, $pc = {m}, {to} + 1\nbreak', args: { m: { int: i.mode }, to: { target: i.to } }, jumps: true }],
    ADDRESS: i => [{ body: '$R[{a}] = {to}', args: { a: a(i), to: { target: i.to } } }],
    JMPR: i => [{ body: '$pc = $R[{a}]', args: { a: a(i) }, jumps: true }],
    BUILTIN: i => [{ body: '$R[{a}] = $self[{b}]', args: { a: a(i), b: { int: machine.keyOf(i.name) } } }],
    INTERPRETER: i => [{ body: '$R[{a}] = $self', args: { a: a(i) } }],
    MEMBER: i => [{ body: '$R[{a}] = $R[{a}][{b}]', args: { a: a(i), b: { int: machine.keyOf(i.name) } } }],
    SETKEY: i => [{ body: '$key = $R[{a}]', args: { a: a(i) } }],
    GETKEY: i => [{ body: '$R[{a}] = $key', args: { a: a(i) } }],
    DECRYPT: decrypt,
    // a string constant that is encrypted once more; only this function uses it
    UNSEAL: i => [{
      body: `$pos = $store[{n}] + 1
        local $size = $readInt()
        for $j = $pos, $pos + $size - 1, 1 do
          ${machine.storage.set('$j', bits.bxor(machine.storage.byte('$j'), '{k}'))}
        end
        ${machine.ops}[$pc] = ${machine.nop}`,
      args: { n: { int: () => i.table.index(i.constant) }, k: { int: i.key } },
      alone: true,
    }],
  };
  if (!packed) return operations;
  return {
    ...operations,
    CALL: call,
    SETLIST: setList,
    VARARG: varargs,
    PARAMETERS: i => [{ body: `local $list = { ... }\n${copy('$list', 1, '{n}', 1, '$R')}`, args: { n: { int: i.n } } }],
  };
}

module.exports = { v15Operations, linkOpenResults, joinJumps, keystream, packOperand };

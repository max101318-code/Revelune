'use strict';
/*
 * Style "classic": the virtual machines of Luraph v1 - v12. Lua 5.1 instructions one to one, only with other opcode numbers.
 *
 *   loadVM(payload, env, ...) decodes the payload, readProto() reads functions recursively,
 *   maker(proto, env, upvalues) returns the closure that interprets a function.
 */
const { ByteWriter, hexText } = require('./bytes');
const { quote, shuffle } = require('./text');
const { dispatch } = require('./dispatch');
const { constantKey } = require('./compiler');

const FEATURES = {
  dispatch: { values: ['chain', 'binary', 'handlers'], doc: 'if-elseif chain, binary search, or a table with one function per opcode' },
  fields: { values: ['names', 'numbers'], doc: 'instructions are {op, A, B, C, Bx, sBx} or use random numeric keys' },
  packed: { values: [false, true], doc: 'an instruction is one 32 bit word that is cut into bit fields' },
  xor: { values: [false, true], doc: 'instruction words and strings are XORed bit by bit with a key byte' },
  salt: { values: [false, true], doc: 'string constants carry junk that a proxy around the constants table strips' },
  doubles: { values: ['arithmetic', 'ldexp'], doc: 'how the eight bytes of a number are put together', hosts: { ldexp: h => h.ldexp } },
  payload: { values: ['escaped', 'hex'], doc: 'binary string literal, or hex digits with run lengths behind "LPH!"' },
  registers: { values: ['plain', 'tracked'], doc: 'tracked: a metatable notices the highest register that was written' },
  upvalues: { values: ['cells', 'proxy'], doc: 'closures get a list of {table, index} cells or a proxy table in front of it' },
  returns: { values: ['table', 'range'], doc: 'the dispatch loop hands back a result table or a register range' },
  loop: { values: ['function', 'inline'], doc: 'inline: the dispatch loop stands in the VM function itself and ends with break (v1 - v3)' },
  state: { values: ['call', 'maker'], doc: 'maker: registers, position and handlers are variables of the function that makes the closures (v1); only on request, because a function that calls itself breaks' },
  env: { values: ['direct', 'decoy'], doc: 'decoy: globals go through a proxy that also touches unrelated names', hosts: { decoy: h => h.fenv }, rare: 'decoy' },
  errors: { values: [false, true], doc: 'the loop runs in pcall and errors get the original line number' },
  duplicates: { values: [false, true], doc: 'several opcode numbers with the same meaning' },
  forwarding: { values: [false, true], doc: 'handlers that pass encrypted operands on to another handler' },
  junk: { values: [false, true], doc: 'unused values in the serialised data, counts with an offset' },
};

/** Combinations that do not exist: explicit choices win over random ones. */
function normalise(f, chosen) {
  if (f.forwarding && f.dispatch !== 'handlers') {
    if (chosen.forwarding && !chosen.dispatch) f.dispatch = 'handlers'; else f.forwarding = false;
  }
  // the results of a handler end the loop, there is no function that pcall could run
  if (f.state === 'maker' && !chosen.state) f.state = 'call';
  if (f.state === 'maker') f.loop = 'inline';
  if (f.loop === 'inline' && f.dispatch !== 'handlers') {
    if ((chosen.loop || chosen.state) && !chosen.dispatch) f.dispatch = 'handlers'; else f.loop = 'function';
  }
  if (f.loop === 'inline') f.errors = false;
  // unpack() looks past metatables, so tracked registers have to be copied out
  if (f.registers === 'tracked' && f.returns === 'range') {
    if (chosen.returns && !chosen.registers) f.registers = 'plain'; else f.returns = 'table';
  }
}

const compilerOptions = () => ({ rkLimit: 256, maxRegisters: 200, valueCompare: false, captureValues: false });

const ARITHMETIC = {
  '+': 'ADD', '-': 'SUB', '*': 'MUL', '/': 'DIV', '%': 'MOD', '^': 'POW', '//': 'IDIV', '&': 'BAND', '|': 'BOR', '~': 'BXOR', '<<': 'SHL', '>>': 'SHR',
};
const UNARY = { '-': 'UNM', not: 'NOT', '#': 'LEN', '~': 'BNOT' };
const COMPARE = { '==': 'EQ', '<': 'LT', '<=': 'LE' };

// ---- instructions ----------------------------------------------------------------------------------------------------------------------

/** Lua 5.1 encoding of a function: [{ op, A, B, C } | { op, A, Bx } | { op, A, to }], `to` = index of the target instruction. */
function encode(proto, host) {
  const constants = new Map(proto.constants.map((k, i) => [constantKey(k), i]));
  const index = k => {
    if (!constants.has(constantKey(k))) throw new Error('vmgen: constant without a place in the table');
    return constants.get(constantKey(k));
  };
  const rk = x => (x.k ? 256 + index(x.k) : x.r);
  const flag = v => (v ? 1 : 0);
  const out = [], start = new Map();
  let line = 0;
  const emit = (op, operands) => out.push({ op, line, A: 0, B: 0, C: 0, ...operands });

  proto.code.forEach((i, at) => {
    line = i.line;
    start.set(i, out.length);
    switch (i.op) {
      case 'MOVE': emit('MOVE', { A: i.a, B: i.b }); break;
      case 'LOADK': emit('LOADK', { A: i.a, Bx: index(i.k) }); break;
      case 'LOADBOOL':
        if (i.to && i.to !== proto.code[at + 2]) throw new Error('vmgen: LOADBOOL can only skip one instruction');
        emit('LOADBOOL', { A: i.a, B: flag(i.value), C: flag(i.to) });
        break;
      case 'LOADNIL': emit('LOADNIL', { A: i.a, B: i.b }); break;
      case 'GETUPVAL': case 'SETUPVAL': emit(i.op, { A: i.a, B: i.u }); break;
      case 'GETGLOBAL': case 'SETGLOBAL': emit(i.op, { A: i.a, Bx: index(i.k) }); break;
      case 'GETTABLE': case 'SELF': emit(i.op, { A: i.a, B: i.b, C: rk(i.c) }); break;
      case 'SETTABLE': emit('SETTABLE', { A: i.a, B: rk(i.b), C: rk(i.c) }); break;
      case 'NEWTABLE': emit('NEWTABLE', { A: i.a, B: Math.min(i.size, 200) }); break;
      case 'ARITH': emit(ARITHMETIC[i.sign], { A: i.a, B: rk(i.b), C: rk(i.c) }); break;
      case 'UNARY': emit(UNARY[i.sign], { A: i.a, B: i.b }); break;
      case 'CONCAT': emit('CONCAT', { A: i.a, B: i.b, C: i.c }); break;
      case 'JMP': emit('JMP', { to: i.to }); break;
      case 'CMPJ': emit(COMPARE[i.sign], { A: flag(i.want), B: rk(i.b), C: rk(i.c) }); emit('JMP', { to: i.to }); break;
      case 'TESTJ': emit('TEST', { A: i.b, C: flag(i.want) }); emit('JMP', { to: i.to }); break;
      case 'TESTSETJ': emit('TESTSET', { A: i.a, B: i.b, C: flag(i.want) }); emit('JMP', { to: i.to }); break;
      case 'CALL': emit('CALL', { A: i.a, B: i.nargs + 1, C: i.nres + 1 }); break;
      case 'TAILCALL': emit('TAILCALL', { A: i.a, B: i.nargs + 1 }); break;
      case 'RETURN': case 'VARARG': emit(i.op, { A: i.a, B: i.n + 1 }); break;
      case 'FORPREP': case 'FORLOOP': emit(i.op, { A: i.a, to: i.to }); break;
      case 'TFORPREP': emit(host.generalIteration ? 'TFORPREP' : 'JMP', { A: i.a, to: i.to }); break;
      case 'TFORLOOP': emit('TFORLOOP', { A: i.a, C: i.nvars }); emit('JMP', { to: i.to }); break;
      case 'FORPOP': break;
      case 'SETLIST': emit('SETLIST', { A: i.a, B: i.n < 0 ? 0 : i.n, C: i.base / 50 + 1 }); break;
      case 'CLOSE': emit('CLOSE', { A: i.a }); break;
      case 'CLOSURE':
        emit('CLOSURE', { A: i.a, Bx: proto.children.indexOf(i.proto) });
        for (const c of i.proto.captures) emit(c.kind === 'up' ? 'GETUPVAL' : 'MOVE', { B: c.index, pseudo: true });
        break;
      default: throw new Error(`vmgen: no classic instruction for ${i.op}`);
    }
  });
  for (const x of out) if (x.to) x.to = start.get(x.to);
  return out;
}

// ---- handlers --------------------------------------------------------------------------------------------------------------------------

const RK = x => `if ${x} > 255 then ${x} = $K[${x} - 256].{value} else ${x} = $R[${x}] end`;
const binary = sign => `${RK('$B')}\n${RK('$C')}\n$R[$A] = $B ${sign} $C`;
const compare = sign => `${RK('$B')}\n${RK('$C')}\nif ($B ${sign} $C) ~= ($A ~= 0) then $pc = $pc + 1 end`;

function handlerBodies(f, host) {
  const direct = f.registers === 'plain'; // unpack() can read the registers themselves
  const callArguments = `
    local $last
    if $B ~= 0 then $last = $A + $B - 1 else $last = $top end
    ${direct ? 'local $n, $res = $pack($R[$A]($unpack($R, $A + 1, $last)))' : `
    local $list, $m = {}, 0
    for $i = $A + 1, $last do
      $m = $m + 1
      $list[$m] = $R[$i]
    end
    local $n, $res = $pack($R[$A]($unpack($list, 1, $m)))`}`;
  const cell = f.upvalues === 'cells';
  const bodies = {
    MOVE: '$R[$A] = $R[$B]',
    LOADK: '$R[$A] = $K[$Bx].{value}',
    LOADBOOL: '$R[$A] = $B ~= 0\nif $C ~= 0 then $pc = $pc + 1 end',
    LOADNIL: 'for $i = $A, $B do $R[$i] = nil end',
    GETUPVAL: cell ? 'local $c = $ups[$B]\n$R[$A] = $c[1][$c[2]]' : '$R[$A] = $ups[$B]',
    SETUPVAL: cell ? 'local $c = $ups[$B]\n$c[1][$c[2]] = $R[$A]' : '$ups[$B] = $R[$A]',
    GETGLOBAL: '$R[$A] = $G[$K[$Bx].{value}]',
    SETGLOBAL: '$G[$K[$Bx].{value}] = $R[$A]',
    GETTABLE: `${RK('$C')}\n$R[$A] = $R[$B][$C]`,
    SETTABLE: `${RK('$B')}\n${RK('$C')}\n$R[$A][$B] = $C`,
    NEWTABLE: f.registers === 'plain' ? '$R[$A] = { $unpack($empty, 1, $B) }' : '$R[$A] = {}',
    SELF: `$B = $R[$B]\n${RK('$C')}\n$R[$A + 1] = $B\n$R[$A] = $B[$C]`,
    UNM: '$R[$A] = -$R[$B]',
    NOT: '$R[$A] = not $R[$B]',
    LEN: '$R[$A] = #$R[$B]',
    BNOT: '$R[$A] = ~$R[$B]',
    CONCAT: `
      local $s = $R[$C]
      for $i = $C - 1, $B, -1 do $s = $R[$i] .. $s end
      $R[$A] = $s`,
    JMP: '$pc = $pc + $sBx',
    TEST: 'if (not not $R[$A]) == ($C == 0) then $pc = $pc + 1 end',
    TESTSET: 'if (not not $R[$B]) == ($C == 0) then $pc = $pc + 1 else $R[$A] = $R[$B] end',
    CALL: `${callArguments}
      if $C ~= 1 then
        if $C ~= 0 then $n = $C - 1 end
        for $i = 1, $n do $R[$A + $i - 1] = $res[$i] end
        if $C == 0 then $top = $A + $n - 1 end
      end`,
    TAILCALL: `${callArguments}\n${f.returns === 'table' ? 'return true, $res, $n' : '$R = $res\nreturn true, 1, $n'}`,
    RETURN: `
      local $last = $A + $B - 2
      if $B == 0 then $last = $top end
      ${f.returns === 'range' ? 'return true, $A, $last' : `
      local $list, $m = {}, 0
      for $i = $A, $last do
        $m = $m + 1
        $list[$m] = $R[$i]
      end
      return true, $list, $m`}`,
    FORPREP: `
      $R[$A] = $assert($tonumber($R[$A]), "'for' initial value must be a number")
      $R[$A + 1] = $assert($tonumber($R[$A + 1]), "'for' limit must be a number")
      $R[$A + 2] = $assert($tonumber($R[$A + 2]), "'for' step must be a number")
      $R[$A] = $R[$A] - $R[$A + 2]
      $pc = $pc + $sBx`,
    FORLOOP: `
      local $step = $R[$A + 2]
      local $i = $R[$A] + $step
      $R[$A] = $i
      if $step > 0 then
        if $i <= $R[$A + 1] then
          $pc = $pc + $sBx
          $R[$A + 3] = $i
        end
      elseif $i >= $R[$A + 1] then
        $pc = $pc + $sBx
        $R[$A + 3] = $i
      end`,
    TFORPREP: `
      local $t = $R[$A]
      if $type($t) == "table" then
        local $meta = $getmetatable($t)
        if $meta and $meta.__iter then
          $R[$A], $R[$A + 1], $R[$A + 2] = $meta.__iter($t)
        elseif not ($meta and $meta.__call) then
          $R[$A], $R[$A + 1], $R[$A + 2] = $next, $t, nil
        end
      end
      $pc = $pc + $sBx`,
    TFORLOOP: `
      local $list = { $R[$A]($R[$A + 1], $R[$A + 2]) }
      for $i = 1, $C do $R[$A + 2 + $i] = $list[$i] end
      if $R[$A + 3] ~= nil then $R[$A + 2] = $R[$A + 3] else $pc = $pc + 1 end`,
    SETLIST: `
      local $base, $t = ($C - 1) * 50, $R[$A]
      if $B == 0 then $B = $top - $A end
      for $i = 1, $B do $t[$base + $i] = $R[$A + $i] end`,
    // every open cell that shows a register from A on moves to storage of its own, cells of the same variable to the same place
    CLOSE: `
      local $moved = {}
      for $i = 1, #$cells do
        for $j, $c in $next, $cells[$i], nil do
          if $c[1] == $R and $c[2] >= $A then
            local $r = $c[2]
            if not $moved[$r] then
              $closed[$nclosed] = $R[$r]
              $moved[$r] = $nclosed
              $nclosed = $nclosed + 1
            end
            ${cell ? '$c[1], $c[2] = $closed, $moved[$r]' : '$cells[$i][$j] = { $closed, $moved[$r] }'}
          end
        end
      end`,
    CLOSURE: `
      local $p = $protos[$Bx]
      local $up, $list = nil, {}
      ${cell ? '$up = $list' : `$up = $setmetatable({}, {
        __index = function($self, $i)
          local $c = $list[$i]
          return $c[1][$c[2]]
        end,
        __newindex = function($self, $i, $v)
          local $c = $list[$i]
          $c[1][$c[2]] = $v
        end
      })`}
      for $i = 1, $p.{nups} do
        local $pseudo = $code[$pc]
        if $pseudo.{op} == $opMOVE then
          $list[$i - 1] = { $R, $pseudo.{B} }
        elseif $pseudo.{op} == $opGETUPVAL then
          $list[$i - 1] = ${cell ? '$ups[$pseudo.{B}]' : '{ $ups, $pseudo.{B} }'}
        end
        $pc = $pc + 1
      end
      $cells[#$cells + 1] = $list
      $R[$A] = $maker($p, ${f.env === 'decoy' ? '$getfenv()' : '$G'}, $up)`,
    VARARG: `
      local $n = $B > 0 and $B - 1 or $nargs - $nparams
      if $n < 0 then $n = 0 end
      for $i = 1, $n do $R[$A + $i - 1] = $args[$nparams + $i] end
      $top = $A + $n - 1`,
  };
  for (const [sign, op] of Object.entries(ARITHMETIC)) bodies[op] = binary(sign);
  for (const [sign, op] of Object.entries(COMPARE)) bodies[op] = compare(sign);
  if (!host.compound) return bodies;
  for (const op of ['JMP', 'FORPREP', 'FORLOOP', 'TFORPREP']) bodies[op] = bodies[op].replace(/\$pc = \$pc \+/g, '$pc +=');
  return bodies;
}

// ---- serialisation ---------------------------------------------------------------------------------------------------------------------

const TYPES = ['nil', 'false', 'true', 'double', 'integer', 'digits', 'string'];
const FORMATS = { ABC: 0, ABx: 1, AsBx: 2 };
const SBX_BIAS = 131071;
const COUNT_BIAS = 133723;

const formatOf = i => (i.Bx !== undefined ? 'ABx' : i.to !== undefined ? 'AsBx' : 'ABC');

class Writer extends ByteWriter {
  constructor(f, keys, tags, rng) {
    super();
    Object.assign(this, { f, keys, tags, rng });
  }

  junk() { if (this.f.junk) this.u32(this.rng.int(2 ** 32)); }
  count(n) { this.u32(n + (this.f.junk ? COUNT_BIAS : 0)); }
  word(v) { for (let i = 0; i < 4; i++) this.u8(Math.floor(v / 2 ** (8 * i)) ^ (this.f.xor ? this.keys.code : 0)); }
  text(s) {
    if (this.f.salt) s = String.fromCharCode(...Array.from({ length: SALT }, () => this.rng.range(33, 126))) + s;
    this.u32(s.length);
    for (const c of s) this.u8(c.charCodeAt(0) ^ (this.f.xor ? this.keys.text : 0));
  }

  constant(k, integers) {
    const tag = t => this.u8(this.tags[t]);
    if (k.t === 'str') { tag('string'); this.text(k.v); return; }
    if (k.t !== 'num') { tag(k.t); return; }
    // the formula for doubles does not cover -0 and denormals; integers beyond 32 bits are spelled out as well
    const whole = integers && Number.isInteger(k.v) && !k.fl;
    if (whole && !k.i64 && k.v >= 0 && k.v < 2 ** 32) { tag('integer'); this.u32(k.v); return; }
    if (whole || Object.is(k.v, -0) || (k.v !== 0 && Math.abs(k.v) < 2 ** -1022)) { tag('digits'); this.text(k.i64 || (Object.is(k.v, -0) ? '-0.0' : String(k.v))); return; }
    tag('double');
    this.double(k.v);
  }

  instruction(i, number, at) {
    const sBx = i.to === undefined ? 0 : i.to - at - 1;
    const Bx = i.to === undefined ? i.Bx : sBx + SBX_BIAS;
    if (this.f.packed) {
      const low = formatOf(i) === 'ABC' ? i.B + i.C * 512 : Bx;
      this.word(low + i.A * 2 ** 18 + number * 2 ** 26);
      return;
    }
    this.u8(number);
    this.u8(FORMATS[formatOf(i)]);
    this.u8(i.A);
    if (formatOf(i) === 'ABC') this.word(i.B + i.C * 65536); else this.word(Bx);
  }
}
const SALT = 5;

function writeProto(w, proto, encoded, opcodes, host, rng) {
  const code = encoded.get(proto);
  w.junk();
  w.count(proto.constants.length);
  for (const k of proto.constants) w.constant(k, host.integers);
  w.u8(proto.nparams);
  w.u8(proto.captures.length);
  w.junk();
  w.u32(code.length);
  for (const i of code) w.u32(i.line);
  w.count(code.length);
  code.forEach((i, at) => w.instruction(i, i.pseudo ? opcodes[i.op][0] : rng.pick(opcodes[i.op]), at));
  w.junk();
  w.u32(proto.children.length);
  for (const child of proto.children) writeProto(w, child, encoded, opcodes, host, rng);
}

// ---- forwarding --------------------------------------------------------------------------------------------------------------------------

// Operands a handler ignores, and handlers whose operands all fit into a byte
const UNUSED_FIELD = { UNM: 'C', LEN: 'C', NOT: 'C', TEST: 'B', GETUPVAL: 'C', LOADNIL: 'C', RETURN: 'C', CLOSE: 'C' };
const BYTE_OPERANDS = { MOVE: 'AB', TESTSET: 'ABC', UNM: 'AB', LEN: 'AB', NOT: 'AB', RETURN: 'AB', CALL: 'ABC', TEST: 'AC', VARARG: 'AB', CONCAT: 'ABC' };

/**
 * Some instructions are encoded as another opcode with a magic number in the field that opcode does not use; its handler decrypts the
 * operands and calls the right handler.
 */
function forwardSome(encoded, bodies, used, rng) {
  const rules = [];
  for (const [host, field] of Object.entries(UNUSED_FIELD)) {
    if (!used.has(host) || rng.chance(0.3)) continue;
    const target = rng.pick(Object.keys(BYTE_OPERANDS).filter(op => op !== host && used.has(op) && !BYTE_OPERANDS[op].includes(field)).concat(null));
    if (!target) continue;
    const magic = rng.range(100, 250), key = rng.range(1, 255);
    rules.push({ host, field, target, magic, key });
    const operands = [...BYTE_OPERANDS[target]].map(x => `{${x}} = ($${x} - ${key}) % 256`).join(', ');
    const rest = 'ABC'.split('').filter(x => !BYTE_OPERANDS[target].includes(x)).map(x => `, {${x}} = 0`).join('');
    bodies[host] = `if $${field} == ${magic} then return $handlers[$number${target}]({ ${operands}${rest}, {Bx} = 0, {sBx} = 0 }) end\n${bodies[host]}`;
  }
  for (const code of encoded.values()) {
    for (const i of code) {
      const rule = rules.find(r => r.target === i.op);
      if (!rule || i.pseudo || !rng.chance(0.6)) continue;
      for (const x of BYTE_OPERANDS[i.op]) i[x] = (i[x] + rule.key) % 256;
      i.op = rule.host;
      i[rule.field] = rule.magic;
    }
  }
}

// ---- interpreter source ------------------------------------------------------------------------------------------------------------------

const GET_BITS = `
  local function $getBits($n, $from, $to)
    if $to then
      local $sum, $p = 0, 0
      for $i = $from, $to do
        $sum = $sum + 2 ^ $p * $getBits($n, $i)
        $p = $p + 1
      end
      return $sum
    end
    local $bit = 2 ^ ($from - 1)
    return $n % ($bit + $bit) >= $bit and 1 or 0
  end`;

const READ_DOUBLE = {
  arithmetic: `
  local function $readDouble()
    local $lo, $hi = $readU32(), $readU32()
    if $lo == 0 and $hi == 0 then return 0.0 end
    return (-2 * $getBits($hi, 32) + 1) * 2 ^ ($getBits($hi, 21, 31) - 1023) * (($getBits($hi, 1, 20) * 4294967296 + $lo) / 4503599627370496 + 1)
  end`,
  ldexp: `
  local function $readDouble()
    local $lo, $hi = $readU32(), $readU32()
    local $normal, $mantissa = 1, $getBits($hi, 1, 20) * 4294967296 + $lo
    local $exponent, $sign = $getBits($hi, 21, 31), (-1) ^ $getBits($hi, 32)
    if $exponent == 0 then
      if $mantissa == 0 then return $sign * 0 end
      $exponent, $normal = 1, 0
    elseif $exponent == 2047 then
      return $mantissa == 0 and $sign * (1 / 0) or 0 / 0
    end
    return $ldexp($sign, $exponent - 1023) * ($normal + $mantissa / 4503599627370496)
  end`,
};

// XOR without bit operations: both numbers are taken apart into bits
const XOR_BYTE = `
  local function $xorByte($value, $keyBits)
    local $sum, $p = 0, 1
    for $i = 1, 8 do
      local $bit = $getBits($value, $i)
      if $keyBits[$i] == 1 then $bit = $bit == 1 and 0 or 1 end
      $sum = $sum + $p * $bit
      $p = $p * 2
    end
    return $sum
  end
  local function $keyBitsOf($key)
    local $bits = {}
    for $i = 1, 8 do $bits[$i] = $getBits($key, $i) end
    return $bits
  end`;

const HEX_DECODER = `
  local $times
  $data = $gsub($sub($data, 5), "..", function($pair)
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

const DECOYS = ['math', 'string', 'pairs', 'print', 'error', 'next', 'whitelist', 'loadstring', 'luraph', 'compatibility'];
const DECOY_ENVIRONMENT = `(function()
        local $real = $getfenv().getfenv()
        return $setmetatable({}, {
          __index = function($self, $name)
            local $found
            for $k, $v in $pairs($real) do
              if $name == $k then $found = $v end
            end
            local $names = { ${DECOYS.map(n => `"${n}"`).join(', ')} }
            local $chosen = $random(1, #$names)
            for $i, $decoy in $pairs($names) do
              if $found == nil and $i == $chosen then $found = $real[$name] end
              local $unused = $real[$decoy]
            end
            return $found
          end,
          __newindex = function($self, $name, $v) $real[$name] = $v end
        })
      end)()`;

function build({ program, host, features: f, stream, names }) {
  const rng = stream('structure');
  const keys = { text: rng.range(1, 255), code: rng.range(1, 255) };
  const tags = {};
  shuffle(Array.from({ length: 200 }, (_, i) => i), rng).slice(0, TYPES.length).forEach((n, i) => { tags[TYPES[i]] = n; });

  const encoded = new Map(program.protos.map(p => [p, encode(p, host)]));
  const bodies = handlerBodies(f, host);
  const used = new Set([...encoded.values()].flat().map(i => i.op));
  if (f.forwarding) forwardSome(encoded, bodies, used, stream('forwarding'));

  // opcode numbers; some handlers are there although nothing uses them
  const handled = Object.keys(bodies).filter(op => used.has(op) || (op.length > 3 && !['BAND', 'BXOR', 'BNOT', 'IDIV', 'TFORPREP'].includes(op) && rng.chance(0.3)));
  const free = shuffle(Array.from({ length: Math.min(64, handled.length + 8) }, (_, i) => i), rng);
  const opcodes = {};
  for (const op of handled) opcodes[op] = [free.pop()];
  const more = stream('duplicates');
  if (f.duplicates) {
    const spare = Array.from({ length: 64 }, (_, i) => i).filter(n => !Object.values(opcodes).some(list => list.includes(n)));
    for (const op of shuffle(handled, more)) if (spare.length && more.chance(0.6)) opcodes[op].push(spare.splice(more.int(spare.length), 1)[0]);
  }
  const cases = shuffle(Object.entries(opcodes).flatMap(([op, list]) => list.map(number => ({ number, body: bodies[op] }))), rng);
  for (const op of handled) names.alias(`number${op}`, String(opcodes[op][0]));

  // fields of instructions and functions
  const fieldNames = ['op', 'A', 'B', 'C', 'Bx', 'sBx', 'value', 'nups', 'nparams', 'code', 'consts', 'protos', 'lines'];
  const fieldKey = {};
  for (const n of fieldNames) fieldKey[n] = f.fields === 'names' ? n : String(rng.range(1000, 130000));
  // `.{name}` accesses a field, `{name} =` sets it in a constructor
  const fields = text => text
    .replace(/\.\{(\w+)\}/g, (_, n) => (f.fields === 'names' ? `.${n}` : `[${fieldKey[n]}]`))
    .replace(/\{(\w+)\} =/g, (_, n) => (f.fields === 'names' ? `${n} =` : `[${fieldKey[n]}] =`));

  // payload
  const w = new Writer(f, keys, tags, stream('payload'));
  const signature = f.payload === 'escaped' ? '\x1bLPH' : '';
  w.raw(signature);
  if (f.xor) { w.u8(keys.text); w.u8(keys.code); }
  writeProto(w, program.main, encoded, opcodes, host, stream('opcodes'));
  const payload = f.payload === 'hex' ? `"LPH!${hexText(w.toString())}"` : quote(w.toString());

  // junk values and biased counts of the deserialiser
  const skip = f.junk ? '$readU32()' : '';
  const readCount = f.junk ? `$readU32() - ${COUNT_BIAS}` : '$readU32()';
  const word = f.xor ? '$readKeyedWord()' : '$readU32()';
  const readInstruction = f.packed ? `
        local $word = ${word}
        $code[$i] = {
          {op} = $getBits($word, 27, 32), {A} = $getBits($word, 19, 26), {B} = $getBits($word, 1, 9), {C} = $getBits($word, 10, 18),
          {Bx} = $getBits($word, 1, 18), {sBx} = $getBits($word, 1, 18) - ${SBX_BIAS}
        }` : `
        local $inst = { {op} = $readU8() }
        local $format = $readU8()
        $inst.{A} = $readU8()
        local $word = ${word}
        if $format == ${FORMATS.ABC} then
          $inst.{B} = $getBits($word, 1, 16)
          $inst.{C} = $getBits($word, 17, 32)
        elseif $format == ${FORMATS.ABx} then
          $inst.{Bx} = $word
        elseif $format == ${FORMATS.AsBx} then
          $inst.{sBx} = $word - ${SBX_BIAS}
        end
        $code[$i] = $inst`;
  const readConstant = {
    nil: 'nil',
    false: 'false',
    true: 'true',
    double: '$readDouble()',
    integer: '$readU32()',
    digits: `$tonumber(${f.salt ? `$sub($readString(), ${SALT + 1})` : '$readString()'})`,
    string: '$readString()',
  };
  const tagTests = shuffle(TYPES, rng).map(t => `if $tag == ${tags[t]} then $k.{value} = ${readConstant[t]} end`).join('\n        ');

  const operands = `local $A, $B, $C, $Bx, $sBx = $inst.{A}, $inst.{B}, $inst.{C}, $inst.{Bx}, $inst.{sBx}`;
  const handlerTable = f.dispatch === 'handlers';
  const inMaker = f.state === 'maker', own = inMaker ? '' : 'local ';
  const handlers = `local $handlers
      $handlers = {
        ${cases.map(c => `[${c.number}] = function($inst)\n${operands}\n${c.body}\nend`).join(',\n        ')}
      }`;
  const registers = f.registers === 'plain' ? `${own}$R = {}` : `
      local $raw, $store = {}, {}
      ${own}$R = $setmetatable($raw, {
        __index = $store,
        __newindex = function($self, $i, $v)
          if $v and $i > $top then $top = $i end
          $store[$i] = $v
        end
      })`;
  const environment = f.env === 'decoy' ? DECOY_ENVIRONMENT : host.fenv ? '$getfenv()' : '$env';
  const step = handlerTable
    ? `local $stop, $first, $second = $handlers[$inst.{op}]($inst)
          if $stop then return $stop, $first, $second end`
    : `local $op = $inst.{op}
          ${operands}
          ${dispatch(cases, { form: f.dispatch, rng: stream('dispatch') })}`;
  const deliver = f.returns === 'table' ? '$unpack($first, 1, $second)' : '$unpack($R, $first, $second)';
  const results = f.errors ? `
      local $ok, $stop, $first, $second = $pcall($run)
      if $ok then
        if $stop then return ${deliver} end
      else
        local $message = $stop
        if $type($message) ~= "string" or not $match($message, ":%d+: ") then $error($message, 0) end
        $error($gsub("Luraph Script:" .. ($proto.{lines}[$pc - 1] or "") .. ": " .. $message, "[^:]+:%d+: ", function($prefix)
          if not $match($prefix, "Luraph Script:%d") then return "" end
        end), 0)
      end` : `
      local $stop, $first, $second = $run()
      if $stop then return ${deliver} end`;

  const compatibility = host.fenv ? 'local $getfenv, $setfenv, $unpack = getfenv, setfenv, unpack'
    : 'local $getfenv, $unpack = getfenv or function() return _ENV end, unpack or table.unpack';

  return fields(`
local $assert, $select, $tonumber, $tostring, $pcall, $error = assert, select, tonumber, tostring, pcall, error
local $setmetatable, $getmetatable, $type, $next, $pairs = setmetatable, getmetatable, type, next, pairs
local $sub, $byte, $char, $rep, $gsub, $match = string.sub, string.byte, string.char, string.rep, string.gsub, string.match
${compatibility}
${f.doubles === 'ldexp' ? 'local $ldexp = math.ldexp' : ''}
${f.env === 'decoy' ? 'local $random = math.random' : ''}
local $empty = {}
local $pos = 1
local function $pack(...) return $select("#", ...), { ... } end
local function $loadVM($data, $env, ...)
  ${f.payload === 'hex' ? HEX_DECODER : ''}
  local function $readU8()
    local $a = $byte($data, $pos, $pos)
    $pos = $pos + 1
    return $a
  end
  local function $readU32()
    local $a, $b, $c, $d = $byte($data, $pos, $pos + 3)
    $pos = $pos + 4
    return $d * 16777216 + $c * 65536 + $b * 256 + $a
  end
  ${GET_BITS}
  ${READ_DOUBLE[f.doubles]}
  ${f.xor ? XOR_BYTE : ''}
  ${f.payload === 'escaped' ? '$assert($sub($data, 1, 4) == "\\027LPH", "This VM can only run Luraph scripts.")\n  $pos = 5' : ''}
  ${f.xor ? 'local $textKey, $codeKey = $keyBitsOf($readU8()), $keyBitsOf($readU8())' : ''}
  ${f.xor ? `local function $readKeyedWord()
    local $a, $b, $c, $d = $byte($data, $pos, $pos + 3)
    $pos = $pos + 4
    return $xorByte($d, $codeKey) * 16777216 + $xorByte($c, $codeKey) * 65536 + $xorByte($b, $codeKey) * 256 + $xorByte($a, $codeKey)
  end` : ''}
  local function $readString()
    local $n = $readU32()
    $pos = $pos + $n
    ${f.xor ? `local $s = ""
    for $i = $pos - $n, $pos - 1 do $s = $s .. $char($xorByte($byte($data, $i), $textKey)) end
    return $s` : 'return $sub($data, $pos - $n, $pos - 1)'}
  end
  local function $readProto()
    local $code, $consts, $lines, $protos = {}, {}, {}, {}
    ${skip}
    local $count = ${readCount}
    for $i = 1, $count do
      local $k, $tag = {}, $readU8()
        ${tagTests}
      $consts[$i - 1] = $k
    end
    local $np, $nu = $readU8(), $readU8()
    ${skip}
    for $i = 1, $readU32() do $lines[$i] = $readU32() end
    $count = ${readCount}
    for $i = 1, $count do ${readInstruction}
    end
    ${skip}
    for $i = 0, $readU32() - 1 do $protos[$i] = $readProto() end
    return { {code} = $code, {consts} = $consts, {lines} = $lines, {protos} = $protos, {nparams} = $np, {nups} = $nu }
  end
  local function $maker($proto, $env, $ups)
    local $code, $protos, $nparams = $proto.{code}, $proto.{protos}, $proto.{nparams}
    local $opMOVE, $opGETUPVAL = ${opcodes.MOVE ? opcodes.MOVE[0] : -1}, ${opcodes.GETUPVAL ? opcodes.GETUPVAL[0] : -1}
    local $K = ${f.salt ? `$setmetatable({}, {
      __index = function($self, $i)
        local $k = $proto.{consts}[$i]
        if $type($k.{value}) == "string" then return { {value} = $sub($k.{value}, ${SALT + 1}) } end
        return $k
      end
    })` : '$proto.{consts}'}
    ${inMaker ? `local $pc, $top, $R, $G, $nargs, $args, $cells, $closed, $nclosed
    ${handlerTable ? handlers : ''}` : ''}
    local function $vm(...)
      ${own}$pc, $top = 1, -1
      ${registers}
      ${own}$G = ${environment}
      ${own}$nargs, $args = $pack(...)
      for $i = 1, $nparams do $R[$i - 1] = $args[$i] end
      ${own}$cells, $closed, $nclosed = {}, {}, 1
      ${handlerTable && !inMaker ? handlers : ''}
      ${f.loop === 'inline' ? `local $stop, $first, $second
      while true do
        local $inst = $code[$pc]
        $pc = $pc + 1
        $stop, $first, $second = $handlers[$inst.{op}]($inst)
        if $stop then break end
      end
      return ${deliver}` : `local function $run()
        while true do
          local $inst = $code[$pc]
          $pc = $pc + 1
          ${step}
        end
      end
      ${results}`}
    end
    ${host.fenv ? '$setfenv($vm, $env)' : ''}
    return $vm
  end
  return $maker($readProto(), $env)(...)
end
return $loadVM(${names.hide(payload)}, $getfenv(), ...)
`);
}

module.exports = { FEATURES, normalise, compilerOptions, build };

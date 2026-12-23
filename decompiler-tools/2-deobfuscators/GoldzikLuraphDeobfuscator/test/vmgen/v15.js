'use strict';
/*
 * Style "v15": the virtual machines of Luraph v15.
 *
 * The script is one object. Its methods decode the bytecode, its numbered members are library functions, interpreters and the functions
 * that are not virtualised. An interpreter has several dispatch loops behind each other, each with its own opcodes and its own order of
 * the operand arrays; the bytecode is encrypted in parts, decodes itself while it runs and is flattened.
 */
const { shuffle, streams } = require('./text');
const { MUL32 } = require('./hosts');
const { CONSTANT_TYPES, numbered, drawXor, Writer, ConstantTable, readConstant, unpackPayload } = require('./payload');
const { dispatch } = require('./dispatch');
const { InstructionSet, translate, COLUMNS } = require('./assembler');
const { TEMPORARIES, closeCells } = require('./operations');
const { v15Operations, linkOpenResults, joinJumps, keystream, packOperand } = require('./v15ops');
const { constantKey } = require('./compiler');
const passes = require('./passes');
const { nativeBody } = require('./native');
const { antiTamper, bootstrap, wrapper } = require('./prologue');
const L = require('./loader');

const onLuau = host => host.dialect === 'luau';
const FEATURES = {
  maker: { values: ['proto', 'curried'], doc: 'closures are made by self[proto[n]](self, nil, upvalues, proto) (v15.0) or by a factory made for the function at load time (v15.2)' },
  makers: { values: [1, 2, 3], doc: 'interpreters in the script, every function belongs to one' },
  modes: { values: [1, 2, 3, 4], doc: 'dispatch loops in an interpreter; functions change from one to a later one' },
  native: { values: [false, true], onlyIfAsked: true, doc: 'some functions are not virtualised but flattened Lua functions; Luraph does that only with its own code' },
  flow: { values: [false, true], doc: 'the loader is one loop over a state number whose states are methods' },
  payload: { values: ['ascii85', 'hex', 'raw'], doc: 'transport encoding of the bytecode' },
  storage: { values: ['bytes', 'buffer'], hosts: { buffer: onLuau }, doc: 'the decoded bytecode is a table of bytes or a buffer' },
  xor: { values: [false, true], doc: 'strings are encrypted with a byte generator' },
  lazyConstants: { values: [false, true], doc: 'constants are decoded when an __index metamethod is asked for them' },
  sealed: { values: [false, true], doc: 'an instruction decrypts strings of its function in the file before their first use (with lazyConstants)' },
  encrypted: { values: [false, 'counter', 'xorshift'], doc: 'parts of the code are decrypted with a key register when they are entered; the decryptor becomes a no-op' },
  redo: { values: [false, 'constant', 'register'], doc: 'instructions decode themselves with constant keys (or the key register) and are executed again' },
  mba: { values: [false, true], doc: 'the arithmetic of these decoders is hidden in 32 bit products that cancel out' },
  flatten: { values: [false, 'search', 'address', 'nested'], doc: 'the bytecode is flattened with a state register: numbers, addresses or both' },
  opaque: { values: [false, 'arithmetic', 'probes'], doc: 'numbers are computed as k*x + k*~x, or also from results of string, utf8 and type functions' },
  predicates: { values: [false, true], doc: 'conditions with a constant outcome guard endless loops' },
  antiTamper: { values: [false, true], doc: 'the script starts with a check that library functions are C functions and hangs otherwise' },
  bootstrap: { values: [false, true], doc: 'a virtualised function runs before the script and starts it' },
  wrapped: { values: [false, true], hosts: { true: onLuau }, doc: 'the main function is protection code: it decrypts the bytecode of the script with a key from its checks and runs it' },
  inlineNumbers: { values: [true, false], doc: 'small numbers stand in the operand arrays themselves' },
  conditional: { values: [false, true], hosts: { true: onLuau }, doc: 'jumps are written pc = if c then a else b' },
  results: { values: ['top', 'packed'], doc: 'open results end at a stack top, or are a table { n = ... } in a register' },
  pcall: { values: [false, true], doc: 'dispatch loops inside pcall, errors get the line of the script (v15.0)' },
  dispatch: { values: ['mixed', 'binary'], doc: 'comparisons of the binary search in every notation, or uniform' },
  split: { values: [false, true], doc: 'operations are spread over several instructions that communicate through interpreter locals' },
  superinstructions: { values: [false, true], doc: 'one opcode does the work of two or three instructions' },
  duplicates: { values: [false, true], doc: 'several opcodes with the same meaning and other operand positions' },
  junkHandlers: { values: [false, true], doc: 'handlers whose steps are ordered by a state machine full of junk arithmetic' },
  loopStack: { values: [true, false], doc: 'loop state in interpreter locals, outer loops on a linked stack; or in registers as in Lua 5.1' },
  coroutineLoops: { values: [false, true], doc: 'generic for runs in a coroutine' },
  specialCalls: { values: [true, false], doc: 'opcodes for calls with a fixed small number of arguments and results (with results = top)' },
  copyCaptures: { values: [true, false], doc: 'variables that never change are copied into closures instead of being shared through a cell' },
  unpack: { values: ['native', 'recursive'], doc: 'the builtin or an own unpack helper that returns eight values per level' },
  decoys: { values: [false, true], doc: 'handlers for operations the script does not use' },
};

function normalise(f, given) {
  if (f.sealed && !f.lazyConstants) {
    if ('lazyConstants' in given) f.sealed = false; else f.lazyConstants = true;
  }
  if (f.mba && !f.redo) f.mba = false;
}

function compilerOptions(f) { return { captureValues: f.copyCaptures }; }

// Lua code that becomes a part of the script itself; a wrapped script has the check in its wrapper
function prologue(f, host, rng) { return f.antiTamper && !f.wrapped ? antiTamper(host, rng) : null; }

// ---- numbers of this script --------------------------------------------------------------------------------------------------------------------

const SECTIONS = ['header', 'captures', 'code', 'constants', 'lines'];
const CODE_FIELDS = ['c1', 'c2', 'c3', 'c4', 'k1', 'k2', 'k3'];

function drawFormat(rng, f) {
  const names = ['nregs', 'nparams', 'entry', 'mode', 'member', 'key', 'captures', 'lines', ...CODE_FIELDS];
  const fields = numbered(names, 20, rng);
  for (const name of names) fields[name]++;
  return {
    tags: numbered(CONSTANT_TYPES, 250, rng),
    kinds: numbered(['register', 'value', 'up'], 4, rng),
    entries: numbered(['constant', 'function', 'factory'], 3, rng),
    fields,
    // what a factory made for one function gets when a closure is created
    parameters: shuffle(['key', 'ups', 'salt'], rng),
    sections: shuffle(SECTIONS, rng),
    xor: f.xor && drawXor(rng),
  };
}

// ---- machines ------------------------------------------------------------------------------------------------------------------------------------

/** One dispatch loop: which array has the opcodes, which the operands. */
function createMachine({ host, f, rng, stream, loader, format, cell, number }) {
  const [ops, ...ints] = shuffle(['$c1', '$c2', '$c3', '$c4'], rng), consts = shuffle(['$k1', '$k2', '$k3'], rng), { bits } = loader;
  const machine = {
    host,
    stream,
    bits,
    bias: -1,
    advance: 'after',
    next: '$pc = $pc + 1',
    protectedLoop: f.pcall,
    cell,
    kinds: format.kinds,
    fields: format.fields,
    style: { ...f, mirror: rng.chance(0.5), negatives: rng.chance(0.3) },
    jump: to => `$pc = ${to}`,
    access: (kind, column, offset) => `${(kind === 'int' ? ints : consts)[column]}[$pc${offset ? ` + ${offset}` : ''}]`,
    number,
    ops,
    ints,
    arrays: [ops, ...ints],
    consts,
    nop: `$nop${number}`,
    storage: L.STORAGE[f.storage],
    keyOf: name => loader.keyOf(name),
  };
  machine.operations = v15Operations(machine, f);
  machine.rewriting = createRewriting(machine, f);
  return machine;
}

/** How an instruction hides its plain form: the operands are combined with keys, one of them also contains the opcode. */
function createRewriting({ bits, ops, ints }, f) {
  const xor = (value, key, other, rng) => {
    const plain = bits.bxor(value, key);
    if (!f.mba) return plain;
    const k = rng.range(1, 2 ** 32 - 1), minus = 2 ** 32 - k;
    return `(${plain} + ${bits.mul32(k, 4294967295)} + (${bits.mul32(minus, other)} + ${bits.mul32(minus, bits.bnot(other))})) % 4294967296`;
  };
  const keyOf = (variant, j, keyRegister) => (variant.usesKeyRegister ? (keyRegister >>> variant.shifts[j]) & 127 : variant.keys[j]);
  return {
    draw: rng => ({
      keys: Array.from({ length: COLUMNS }, () => rng.range(1, 127)),
      opcodeKey: rng.range(256, 511), // more than any opcode, so that the packed opcode is never 0
      packed: rng.int(COLUMNS),
      usesKeyRegister: f.redo === 'register' && rng.chance(0.6),
      shifts: shuffle([0, 7, 14, 21], rng),
      seed: rng.int(2 ** 31),
    }),
    columns: (variant, operands, keyRegister, rng) => operands.map((operand, j) => {
      const key = keyOf(variant, j, keyRegister);
      const isNumber = operand && ('int' in operand || operand.target), junk = rng.int(60);
      const pack = v => packOperand((v ^ key) >>> 0, variant.plain.number ^ variant.opcodeKey);
      if (isNumber) return { ...operand, stored: j === variant.packed ? pack : v => (v ^ key) >>> 0 };
      return j === variant.packed ? { ...operand, hidden: () => pack(junk) } : operand;
    }),
    body: variant => {
      const { packed, keys, shifts, opcodeKey } = variant, rng = streams(variant.seed)('decoder');
      const key = j => (variant.usesKeyRegister ? bits.band(shifts[j] ? bits.rshift('$key', shifts[j]) : '$key', '127') : keys[j]);
      const others = ['$w', '$value', '$pc', '$width'];
      const writes = ints.map((array, j) => `${array}[$pc] = ${xor(j === packed ? '$value' : `${array}[$pc]`, key(j), rng.pick(others), rng)}`);
      writes.push(`${ops}[$pc] = ${xor('$number', opcodeKey, rng.pick(others), rng)}`);
      return `local $w = ${ints[packed]}[$pc]
        local $width = $w < 16384 and 7 or ($w < 2097152 and 14 or 21)
        local $value, $number = ${bits.band('$w', `${bits.lshift(1, '$width')} - 1`)}, ${bits.rshift('$w', '$width')}
        ${shuffle(writes, rng).join('\n')}
        $pc = $pc - 1`;
    },
  };
}

// ---- bytecode -------------------------------------------------------------------------------------------------------------------------------------

/** Applies the passes to a function. Returns the pieces for the dispatch loops, the regions and the value of the key register. */
function transform(proto, { host, f, rng, maker, sealed }) {
  linkOpenResults(proto);
  const code = proto.code;
  if (proto.nparams) code.unshift({ op: 'PARAMETERS', n: proto.nparams, line: 0 });
  const reserve = () => [0, 0, 0, 0].map(() => proto.nregs++);
  const context = { rng, host, kind: f.opaque || 'arithmetic', scratch: reserve() };
  if (f.opaque) passes.hideConstants(code, context);
  if (f.predicates) passes.addPredicates(code, context);
  for (const s of sealed) passes.insertBefore(code, 0, () => [{ op: 'UNSEAL', ...s, line: 0 }]);

  const pieces = passes.cutIntoModes(code, maker.modes.map(m => m.number), rng);
  const entries = new Set(pieces.flatMap(p => p.code.filter(i => i.op === 'SWITCH').map(i => i.to))), regions = [];
  for (const piece of pieces) {
    for (const kind of { search: ['search'], address: ['address'], nested: ['search', 'address'] }[f.flatten] || []) {
      piece.code = passes.flatten(piece.code, kind, proto.nregs++, rng);
    }
    // a region may begin in the middle of a computation, so its key needs registers of its own
    if (f.encrypted) regions.push(...passes.chooseRegions(piece.code, entries, { ...context, kind: f.opaque, scratch: reserve() }));
    joinJumps(piece.code, new Set([...entries, ...regions.flatMap(r => [r.first, r.last])]), rng);
  }

  const keyOf = new Map(), firstKey = rng.int(2 ** 31);
  for (const piece of pieces) {
    for (const region of regions) {
      const from = piece.code.indexOf(region.first), to = piece.code.indexOf(region.last);
      for (let at = from; from >= 0 && at <= to; at++) keyOf.set(piece.code[at], region.key);
    }
  }
  // without regions nothing ever changes the key register
  const keyRegister = regions.length ? i => keyOf.get(i) : () => firstKey;
  return { pieces: pieces.map(p => ({ code: p.code, set: maker.modes.find(m => m.number === p.mode).set })), regions, firstKey, keyRegister };
}

/** String constants that exactly one function uses, with a key each: { proto -> [{ constant, key, table }] } */
function chooseSealed(protos, table, rng) {
  const users = new Map();
  for (const p of protos) {
    for (const i of p.code) {
      for (const k of [i.k, i.b && i.b.k, i.c && i.c.k]) {
        if (!k || k.t !== 'str' || k.v.length < 2) continue;
        const key = constantKey(k);
        if (!users.has(key)) users.set(key, { constant: k, protos: new Set() });
        users.get(key).protos.add(p);
      }
    }
  }
  const chosen = new Map(protos.map(p => [p, []]));
  for (const { constant, protos: [only, ...others] } of users.values()) {
    if (!others.length && chosen.get(only).length < 3 && rng.chance(0.5)) chosen.get(only).push({ constant, key: rng.range(1, 255), table });
  }
  return chosen;
}

// ---- writer ---------------------------------------------------------------------------------------------------------------------------------------

/**
 * One program as bytes: its constants, its functions and the number of the function to start with. A script can contain a second program
 * that is read later; constants and functions are numbered on, so both say with which numbers they begin.
 */
function serialise({ functions, constants, base, main, sealed }, { format, host, f, rng }) {
  const { kinds, entries } = format, numberOf = new Map(functions.map((x, i) => [x.proto, base + i + 1]));
  const sealedKeys = new Map([...sealed.values()].flat().map(s => [constantKey(s.constant), s.key]));
  const body = new Writer(format, host);
  for (const { proto, slots, pad, start, regions, firstKey, member } of functions) {
    const parts = {};
    for (const section of SECTIONS) parts[section] = new Writer(format, host);
    const position = new Map(slots.map((s, i) => [s, i + 1 + pad]));

    // rows of the four number arrays, and a list of what is in the constant arrays
    const rows = Array.from({ length: pad }, () => [0, 1, 2, 3].map(() => rng.int(90))), list = [];
    slots.forEach((slot, i) => {
      const { machine, count } = slot.set, row = Array(4).fill(0), place = array => Number(array[2]) - 1;
      row[place(machine.ops)] = slot.variant ? slot.variant.number : rng.int(count);
      machine.ints.forEach((array, j) => {
        const c = slot.columns[j], { stored = v => v } = c || {};
        let v = rng.int(60);
        if (c && 'int' in c) v = stored(typeof c.int === 'function' ? c.int() : c.int);
        else if (c && c.target) v = stored(position.get(c.target) + machine.bias);
        else if (c && c.hidden) v = c.hidden();
        row[place(array)] = v;
      });
      slot.columns.forEach((c, j) => {
        const at = [i + 1 + pad, place(machine.consts[j]) + 1];
        if (c && c.constant) list.push([...at, entries.constant, constants.index(c.constant)]);
        if (c && c.proto) list.push([...at, entries.function, numberOf.get(c.proto)]);
        if (c && c.factory) list.push([...at, entries.factory, numberOf.get(c.factory)]);
      });
      rows.push(row);
    });
    for (const region of regions) {
      const stream = keystream(f.encrypted, region), { machine } = region.set;
      for (let at = region.start; at < region.start + region.size; at++) {
        const bits = stream.next().value;
        machine.arrays.forEach((array, n) => {
          const column = Number(array[2]) - 1;
          rows[at + pad][column] = (rows[at + pad][column] ^ bits[n]) >>> 0;
        });
      }
    }

    for (const v of [proto.nregs + 1, proto.nparams, start ? position.get(start) : 1, start ? start.set.machine.number : 0, member, firstKey]) parts.header.varint(v);
    parts.captures.varint(proto.captures.length);
    for (const c of proto.captures) {
      parts.captures.varint(c.kind === 'up' ? c.index : c.index + 1);
      parts.captures.varint(kinds[{ reg: 'register', value: 'value', up: 'up' }[c.kind]]);
    }
    parts.code.varint(rows.length);
    for (const row of rows) for (const v of row) parts.code.varint(v);
    parts.constants.varint(list.length);
    for (const entry of shuffle(list, rng)) for (const v of entry) parts.constants.varint(v);
    parts.lines.varint(f.pcall ? rows.length : 0);
    if (f.pcall) rows.forEach((_, i) => parts.lines.varint(i < pad ? 0 : slots[i - pad].line));
    for (const section of format.sections) body.raw(parts[section].toString());
  }

  const w = new Writer(format, host);
  w.varint(constants.base);
  w.varint(constants.list.length);
  for (const k of constants.list) {
    const one = new Writer(format, host);
    one.constant(k);
    const key = sealedKeys.get(constantKey(k));
    if (key) {
      const size = new Writer(format, host);
      size.varint(k.v.length);
      for (let i = 1 + size.length; i < one.length; i++) one.bytes[i] ^= key;
    }
    if (f.lazyConstants) w.varint(one.length);
    w.raw(one.toString());
  }
  w.varint(base);
  w.varint(functions.length);
  w.raw(body.toString());
  w.varint(numberOf.get(main));
  return w.toString();
}

// ---- reader ---------------------------------------------------------------------------------------------------------------------------------------

function deserialiser(loader, { host, f, format, wrap }) {
  const { tags, fields, entries, parameters } = format, { rng } = loader;
  loader.define('decodeConstant', `function()
    local $tag, $v = $readByte()
    ${readConstant(tags, host, rng)}
    return $v
  end`);
  loader.define('constants', '{}');
  if (f.lazyConstants) {
    loader.define('store', '{}');
    loader.define('lazy', `{
      __index = function($list, $i)
        local $n = $list[-2][$i]
        if not $n then return nil end
        local $v = $list[-1][$n]
        if $v == nil then
          $pos = $store[$n]
          $v = $decodeConstant()
          $list[-1][$n] = $v
        end
        $list[$i] = $v
        return $v
      end
    }`);
  }
  loader.define('records', '{}'); // functions as they were read
  loader.define('functions', f.maker === 'curried' ? '{}' : '$records'); // what the closure instruction gets
  loader.define('factories', '{}');
  loader.define('pending', '{}');

  const sections = {
    header: ['nregs', 'nparams', 'entry', 'mode', 'member', 'key'].map(name => `$proto[${fields[name]}] = $readInt()`).join('\n'),
    captures: `local $n = $readInt() * 2
      if $n > 0 then
        local $list = {}
        $proto[${fields.captures}] = $list
        for $i = 1, $n do $list[$i] = $readInt() end
      end`,
    code: `local $c1, $c2, $c3, $c4 = {}, {}, {}, {}
      for $i = 1, $readInt() do
        $c1[$i], $c2[$i] = $readInt(), $readInt()
        $c3[$i], $c4[$i] = $readInt(), $readInt()
      end
      ${[1, 2, 3, 4].map(n => `$proto[${fields[`c${n}`]}] = $c${n}`).join('\n')}`,
    constants: `local $k = { {}, {}, {} }
      ${f.lazyConstants ? 'local $where = { {}, {}, {} }' : ''}
      for $i = 1, $readInt() do
        local $at, $column, $kind, $n = $readInt(), $readInt(), $readInt(), $readInt()
        if $kind == ${entries.constant} then
          ${f.lazyConstants ? '$where[$column][$at] = $n' : '$k[$column][$at] = $constants[$n]'}
        else
          $pending[#$pending + 1] = { $k[$column], $at, $n, $kind == ${entries.factory} }
        end
      end
      ${f.lazyConstants ? `for $i = 1, 3 do
        $k[$i][-2], $k[$i][-1] = $where[$i], $constants
        $setmetatable($k[$i], $lazy)
      end` : ''}
      ${[1, 2, 3].map(n => `$proto[${fields[`k${n}`]}] = $k[${n}]`).join('\n')}`,
    lines: `local $lines = {}\n$proto[${fields.lines}] = $lines\nfor $i = 1, $readInt() do $lines[$i] = $readInt() end`,
  };
  loader.define('readFunction', `function()\nlocal $proto = {}\n${format.sections.map(s => `do\n${sections[s]}\nend`).join('\n')}\nreturn $proto\nend`);
  // the arguments a factory gets: [0] says where the upvalues go, [-1] which ones the closure needs, [-2] how many arguments there are
  const curried = f.maker === 'curried';
  const values = parameters.map(p => ({ key: `$p[${fields.key}]`, ups: 'false', salt: `$p[${fields.entry}]` }[p])).join(', ');
  const handed = [...CODE_FIELDS, 'nregs', 'nparams', 'entry', 'mode', 'lines'].map(name => `$p[${fields[name]}]`).join(', ');
  const factory = `$self[$p[${fields.member}]]($self, ${handed})`;
  loader.define('readProgram', `function()
    local $at = $readInt()
    for $i = $at + 1, $at + $readInt() do
      ${f.lazyConstants ? 'local $n = $readInt()\n$store[$i] = $pos\n$pos = $pos + $n' : '$constants[$i] = $decodeConstant()'}
    end
    $at = $readInt()
    local $last = $at + $readInt()
    for $i = $at + 1, $last do
      local $p = $readFunction()
      $records[$i] = $p
      ${curried ? `$factories[$i] = ${factory}
      $functions[$i] = { [-2] = 3, [-1] = $p[${fields.captures}], [0] = ${parameters.indexOf('ups') + 1}, ${values} }` : ''}
    end
    for $i = 1, #$pending do
      local $p = $pending[$i]
      $p[1][$p[2]] = ($p[4] and $factories or $functions)[$p[3]]
    end
    $pending = {}
    return $records[$readInt()]
  end`);
  loader.define('run', curried ? `function($p) return ${factory}(${values}) end` : `function($p) return $self[$p[${fields.member}]]($self, nil, false, $p) end`);
  if (wrap) {
    const { convert } = L.STORAGE[f.storage];
    loader.define('unlock', `function($head, $rest, $n)
      local $list = { $head }
      for $i = #$head + 1, #$rest do
        $n = ${wrap.advance('$n')}
        $list[#$list + 1] = $char(($byte($rest, $i) - $n) % 256)
      end
      $pos = #$file + 1
      $file = $file .. $concat($list)
      $data = ${convert('$file')}
      return $readProgram()
    end`);
  }
}

// ---- interpreter ---------------------------------------------------------------------------------------------------------------------------------

/** Members of the object are read into locals in front of the interpreter; about half of them, the others are used through the object. */
function cacheMembers(loader, text, rng) {
  const isMember = name => name !== 'pos' && (loader.builtins.has(name) || loader.variables.includes(name));
  const seen = [...new Set([...text.matchAll(/\$([A-Za-z_]\w*)/g)].map(m => m[1]))].filter(isMember);
  const cached = new Set(shuffle(seen, rng).slice(0, Math.min(20, Math.ceil(seen.length * 0.7))));
  if (!cached.size) return { text, header: '' };
  return {
    text: text.replace(/\$([A-Za-z_]\w*)/g, (all, name) => (cached.has(name) ? `$own_${name}` : all)),
    header: `local ${[...cached].map(n => `$own_${n}`).join(', ')} = ${[...cached].map(n => `$${n}`).join(', ')}`,
  };
}

function wrapMaker(loader, { f, format, rng, body, fields }) {
  const cached = cacheMembers(loader, body, rng);
  if (f.maker === 'curried') {
    const names = { key: '$firstKey', ups: '$ups', salt: '$salt' };
    const own = [...CODE_FIELDS.map(n => `$${n}`), '$nregs', '$nparams', '$entry', '$entryMode', '$lines'];
    return `function($self, ${own.join(', ')})
      ${cached.header}
      return function(${format.parameters.map(p => names[p]).join(', ')})
        ${cached.text}
      end
    end`;
  }
  const own = shuffle(Object.entries(fields), rng);
  const read = `${own.map(x => x[0]).join(', ')} = ${own.map(x => `$proto[${x[1]}]`).join(', ')}`;
  if (!f.flow) return `function($self, $none, $ups, $proto)\nlocal ${read}\n${cached.header}\n${cached.text}\nend`;
  return `function($self, $none, $ups, $proto)
    ${cached.header}
    local ${own.map(x => x[0]).join(', ')}
    local $phase, $vm = 0
    while true do
      if $phase <= 0 then
        ${read}
        $phase, $vm = 1, ${cached.text.replace(/^return /, '')}
      else
        return $vm
      end
    end
  end`;
}

function interpreter(loader, { f, format, host, maker, rng, cell }) {
  const advance = host.compound && rng.chance(0.5) ? '$pc += 1' : '$pc = $pc + 1';
  const loops = maker.modes.map(({ number, set }) => {
    const loop = `while true do
        local $op = ${set.machine.ops}[$pc]
        ${dispatch(set.handlers(), { form: f.dispatch, rng })}
        ${advance}
      end`;
    return maker.modes.length > 1 ? `if $mode == ${number} then\n${loop}\nend` : loop;
  }).join('\n');
  const temporaries = `local ${Array.from({ length: TEMPORARIES }, (_, i) => `$t${i + 1}`).join(', ')}`;
  const args = f.results === 'packed' ? '' : 'local $nargs, $args = $select("#", ...), { ... }';
  const { fields } = format;
  const body = `return function(...)
    local $R = ${host.dialect === 'luau' ? '$create($nregs)' : '{}'}
    ${args}
    local $pc, $mode, $key, $top, $env = $entry, $entryMode, $firstKey, 0, $getfenv()
    local $open, $loops, $index, $limit, $step
    ${f.pcall ? `local $ok, $isCall, $isPacked, $first, $last = $pcall(function(...)
      ${temporaries}
      ${loops}
    end, ...)
    if $ok then
      if $isCall then
        if $isPacked then return $R[$first]($unpackRange(1, $last, $last.n)) end
        return $R[$first]($unpackRange($first + 1, $R, $last))
      elseif $first then
        if $isPacked then return $unpackRange(1, $first, $first.n) end
        return $unpackRange($first, $R, $last)
      end
    else
      ${closeCells({ host, cell }, 1)}
      if $type($isCall) == "string" and $match($isCall, ":(%d+)[:\\r\\n]") then
        $error("Luraph Script:" .. ($lines[$pc] or "(internal)") .. ": " .. $tostring($isCall), 0)
      end
      $error($isCall, 0)
    end` : `${temporaries}\n${loops}`}
  end`;
  const own = Object.fromEntries(CODE_FIELDS.map(n => [`$${n}`, fields[n]]));
  Object.assign(own, { $nregs: fields.nregs, $nparams: fields.nparams, $entry: fields.entry, $entryMode: fields.mode, $lines: fields.lines, $firstKey: fields.key });
  return wrapMaker(loader, { f, format, rng, body, fields: own });
}

const DECOY_SOURCE = `
local a, b, c = ...
local t = { a, b, x = c, [a] = b }
local function f(...) local u, v = ... c = a + b * 2 - c / 3 return u, v, c end
if a < b and a ~= c or not c then a, t.x = b % 5, #t end
while a <= 10 do a = a ^ 2 if a == 3 then break end end
return f(-a, a .. b, ...)`;

// ---- script ---------------------------------------------------------------------------------------------------------------------------------------

/**
 * Turns VM_name in the wrapper into the things that are not globals of the script. An instruction puts the table of the interpreter itself into
 * a register, the functions of the loader are read from there: no ordinary script has that instruction.
 */
function linkIntrinsics(protos, blob) {
  for (const { code } of protos) {
    for (let at = 0; at < code.length; at++) {
      const i = code[at], name = i.op === 'GETGLOBAL' && /^VM_(\w+)$/.exec(i.k.v);
      if (!name) continue;
      if (name[1] === 'blob') { Object.assign(i, { op: 'LOADK', k: blob }); continue; }
      Object.assign(i, { op: 'INTERPRETER' });
      code.splice(++at, 0, { op: 'MEMBER', a: i.a, name: name[1], line: i.line });
    }
  }
}

function build({ program, host, features: f, stream, names, compileText }) {
  const rng = stream('structure'), format = drawFormat(stream('format'), f), storage = L.STORAGE[f.storage];
  const loader = new L.Loader({ names, rng: stream('loader'), host, shape: 'object', states: f.flow });
  L.standardBuiltins(loader, host);
  if (host.utf8) loader.builtin('utf8char', 'utf8.char');
  if (host.bits !== 'native') loader.builtin('mul32', MUL32);
  for (const [name, expression] of Object.entries(storage.builtins || {})) loader.builtin(name, expression);

  // the functions of the script, and the ones that run before it: they are a program of their own if the script is encrypted
  const wrap = f.wrapped && wrapper(host, stream('wrapper'), f.antiTamper), boot = f.bootstrap && bootstrap(stream('bootstrap'));
  const blob = { t: 'str', v: '' };
  let mainProto = program.main;
  const early = [];
  if (wrap) {
    loader.declare('unlock', true);
    loader.declare('run', true);
    const { main, protos } = compileText(wrap.source);
    linkIntrinsics(protos, blob);
    early.push(...protos);
    mainProto = main;
  }
  const bootProgram = boot && compileText(boot.source);
  if (boot) early.push(...bootProgram.protos);
  const groups = wrap ? [program.protos, early] : [[...program.protos, ...early]];
  const [table, index, value] = shuffle([1, 2, 3, 4, 5, 6], rng), cell = { table, index, value };

  // interpreters and their dispatch loops
  const options = { ...f, selfModifying: f.redo && 0.3 };
  const modeNumbers = shuffle(Array.from({ length: 120 }, (_, i) => i + 1), rng);
  const makers = Array.from({ length: f.makers }, () => ({
    modes: Array.from({ length: f.modes }, () => {
      const number = modeNumbers.pop();
      const machine = createMachine({ host, f, rng, stream, loader, format, cell, number });
      const set = new InstructionSet(machine, { ...options, name: `instruction set ${number}` });
      const nop = set.entry([{ body: '', args: {} }]);
      return { number, set, nop: nop.variants[0] };
    }),
  }));

  const nativeRng = stream('native'), chosen = new Map();
  if (f.native) {
    for (const p of program.protos) {
      if (p === program.main || !nativeRng.chance(0.6)) continue;
      const text = nativeBody(p, { host, names, rng: nativeRng, cell });
      if (text) chosen.set(p, text);
    }
  }

  const passRng = stream('passes');
  const assemble = { split: f.split, superinstructions: f.superinstructions ? 12 : 0 };
  const assembleFunction = (proto, sealed) => {
    if (chosen.has(proto)) {
      const upvalues = proto.captures.map((_, i) => `$u${i}`).join(', ');
      const body = `${upvalues ? `local ${upvalues} = ${proto.captures.map((_, i) => `$ups[${i}]`).join(', ')}\n` : ''}return ${chosen.get(proto)}`;
      const member = loader.member(wrapMaker(loader, { f: { ...f, flow: false }, format, rng, body, fields: { $nregs: format.fields.nregs } }));
      return { proto, slots: [], pad: 0, start: null, regions: [], firstKey: 0, member };
    }
    const maker = passRng.pick(makers), result = transform(proto, { host, f, rng: passRng, maker, sealed: sealed.get(proto) || [] });
    const place = new Map(), slots = translate(result.pieces, { ...assemble, keyRegister: result.keyRegister, place });
    const all = result.pieces.flatMap(p => p.code);
    for (const region of result.regions) {
      const next = all[all.indexOf(region.last) + 1];
      region.start = slots.indexOf(place.get(region.first));
      region.size = (next ? slots.indexOf(place.get(next)) : slots.length) - region.start;
      region.set = slots[region.start].set;
    }
    return { proto, slots, pad: passRng.int(4), start: slots[0], regions: result.regions, firstKey: result.firstKey, maker };
  };
  const programs = [];
  for (const protos of groups) {
    const constants = new ConstantTable(), base = programs.length ? programs[0].functions.length : 0;
    const sealed = f.sealed ? chooseSealed(protos.filter(p => !chosen.has(p)), constants, stream(`sealed ${programs.length}`)) : new Map();
    programs.push({ constants, base, sealed, functions: protos.map(p => assembleFunction(p, sealed)) });
  }
  if (f.decoys) {
    for (const { modes } of makers) {
      const { set } = rng.pick(modes);
      for (const p of compileText(DECOY_SOURCE).protos) {
        linkOpenResults(p);
        translate([{ code: p.code, set }], assemble);
      }
    }
  }
  for (const maker of makers) {
    maker.modes = maker.modes.filter(({ set }) => set.entries.size > 1); // the others have only the no-op, no function runs in them
    for (const { number, set, nop } of maker.modes) {
      set.assignNumbers();
      names.alias(`nop${number}`, String(nop.number));
    }
    maker.member = maker.modes.length && loader.member(''); // the text follows when the loader's names exist
  }
  for (const x of programs.flatMap(p => p.functions)) if (x.maker) x.member = x.maker.member;
  const settings = { format, host, f, rng: stream('payload') };
  const outer = programs[programs.length - 1];
  if (wrap) {
    blob.v = wrap.encrypt(serialise({ ...programs[0], main: program.main }, settings));
    outer.constants.base = programs[0].constants.list.length;
  }
  const payload = serialise({ ...outer, main: boot ? bootProgram.main : mainProto }, settings);

  unpackPayload(loader, payload, f.payload, host);
  if (wrap) loader.define('file', '$data');
  L.helpers(loader, { host, unpack: f.unpack, rng });
  if (host.move) loader.builtin('packed', 'table.pack'); else loader.define('packed', 'function(...) return { n = $select("#", ...), ... } end');
  L.readers(loader, { host, kind: 'nested', xor: format.xor, storage: f.storage });
  deserialiser(loader, { host, f, format, wrap });
  for (const maker of makers.filter(m => m.member)) {
    loader.members.find(m => m[0] === `[${maker.member}]`)[1] = interpreter(loader, { f, format, host, maker, rng, cell });
  }

  loader.define('start', '$readProgram()');
  if (!boot) return loader.render('$run($start)');
  loader.define('begin', 'function($n) return $run($records[$n]) end');
  const number = outer.base + outer.functions.findIndex(x => x.proto === mainProto) + 1;
  return loader.render(`$run($start)($begin, ${names.hide(JSON.stringify(boot.text))}, ${boot.keyFor(number)}, $byte, $type)`);
}

module.exports = { FEATURES, normalise, compilerOptions, prologue, build };

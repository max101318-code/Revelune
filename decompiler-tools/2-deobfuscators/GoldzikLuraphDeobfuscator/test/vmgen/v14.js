'use strict';
/*
 * Style "v14": the virtual machines of Luraph v13 and v14.
 *
 * The maker reads the fields of a function into locals and returns a closure whose dispatch loop
 *     repeat local op = OPS[pc] <binary search> pc = pc + 1 until false
 * runs inside pcall. Handlers return flags; the values are delivered (or the called function is tail called) behind the pcall, and errors
 * get the line of the original script there.
 */
const { shuffle } = require('./text');
const { CONSTANT_TYPES, numbered, drawXor, Writer, ConstantTable, readConstant, unpackPayload } = require('./payload');
const { dispatch } = require('./dispatch');
const { InstructionSet, translate, COLUMNS } = require('./assembler');
const { TEMPORARIES, closeCells } = require('./operations');
const { bootstrap } = require('./prologue');
const L = require('./loader');

const FEATURES = {
  instructions: { values: ['arrays', 'tables'], doc: 'parallel arrays for opcodes and operands (v14.4+) or one table per instruction (v13 - v14.3)' },
  outerInstruction: { values: [false, true], doc: 'tables: the instruction is loaded into a local that exists before the dispatch loop (v14.0)' },
  reusedLocals: { values: [false, true], doc: 'locals get a second role (v14.0), here that of the arguments: the list of open registers, unless a handler reads them' },
  outer: { values: ['function', 'members'], doc: 'the loader is a function that gets the builtins as arguments, or methods of a table' },
  states: { values: [false, true], doc: 'loader statements run in small state machines with disguised state numbers' },
  payload: { values: ['ascii85', 'hex', 'raw'], doc: 'transport encoding of the bytecode' },
  reader: { values: ['plain', 'coroutine'], doc: 'the deserialiser reads numbers with a function or from a coroutine.wrap generator' },
  xor: { values: [false, true], doc: 'strings are encrypted with a byte generator' },
  operands: { values: ['tagged', 'fixups'], doc: 'operands carry their kind (v14.4+), or constants are patched in from a list afterwards' },
  constants: { values: ['shared', 'function'], doc: 'one constant table for the script or one per function' },
  pcall: { values: [true, false], doc: 'dispatch loop inside pcall with flag driven returns and rewritten errors, or directly in the closure' },
  dispatch: { values: ['mixed', 'binary'], doc: 'comparisons of the binary search in every notation, or uniform' },
  split: { values: [false, true], doc: 'operations are spread over several instructions that communicate through interpreter locals' },
  superinstructions: { values: [false, true], doc: 'one opcode does the work of two or three instructions' },
  duplicates: { values: [false, true], doc: 'several opcodes with the same meaning and other operand positions' },
  junkHandlers: { values: [false, true], doc: 'handlers whose steps are ordered by a state machine full of junk arithmetic' },
  selfModifying: { values: [false, true], doc: 'instructions that replace themselves by plain ones when they are executed' },
  predicates: { values: [false, true], doc: 'conditions that never hold compare the running closure and counters with a table of the loader and pretend to overwrite that' },
  loopStack: { values: [true, false], doc: 'loop state in interpreter locals, outer loops on a linked stack; or in registers as in Lua 5.1' },
  coroutineLoops: {
    values: [true, false],
    hosts: { false: host => !host.generalIteration },
    doc: 'generic for runs in a coroutine: wrap(function(...) yield() for a, b in ... do yield(true, a, b) end end)',
  },
  specialCalls: { values: [true, false], doc: 'opcodes for calls with a fixed small number of arguments and results' },
  flatCopies: { values: [false, true], doc: 'loops that copy value lists run their statements in a small state machine' },
  copyCaptures: { values: [true, false], doc: 'variables that never change are copied into closures instead of being shared through a cell' },
  parameters: { values: [true, false], doc: 'an instruction copies the parameters into registers; otherwise the prologue does' },
  unpack: { values: ['recursive', 'native'], doc: 'own unpack helper that returns eight values per level, or the builtin' },
  decoys: { values: [false, true], doc: 'handlers for operations the script does not use' },
  bootstrap: { values: [false, true], doc: 'a virtualised function runs before the script and picks the function that is the script (v14.4 - v14.8)' },
  stage: { values: [false, true], doc: 'the script is LZ packed and started with loadstring after some probes' },
};

function normalise() {}

function compilerOptions(f) { return { captureValues: f.copyCaptures }; }

// ---- payload ----------------------------------------------------------------------------------------------------------------------------------

const OPERAND_KINDS = ['raw', 'constant', 'ahead', 'back', 'function'];
const SECTIONS = ['header', 'captures', 'code', 'lines'];

/** Numbers that say how this script is serialised; the writer and the reader are built from them. */
function drawFormat(rng, f) {
  return {
    tags: numbered(CONSTANT_TYPES, 250, rng),
    kinds: numbered(OPERAND_KINDS, 8, rng),
    captures: numbered(['register', 'value', 'up'], 3, rng),
    sections: shuffle(SECTIONS, rng),
    xor: f.xor && drawXor(rng),
  };
}

function serialise(functions, main, { format, host, f, set, rng }) {
  const w = new Writer(format, host), { kinds, captures } = format;
  const shared = new ConstantTable();
  const numberOf = new Map([...functions.keys()].map((p, i) => [p, i + 1]));
  const body = new Writer(format, host);

  for (const [proto, slots] of functions) {
    const constants = f.constants === 'shared' ? shared : new ConstantTable();
    const position = new Map(slots.map((s, i) => [s, i + 1])), fixups = [];
    const operand = (column, at, j, part) => {
      const tagged = (kind, v) => part.varint(f.operands === 'tagged' ? v * 8 + kinds[kind] : v);
      if (!column) { tagged('raw', rng.chance(0.5) ? 0 : rng.int(60)); return; }
      const { stored = v => v } = column;
      if ('int' in column) { tagged('raw', stored(column.int)); return; }
      if (column.target) {
        const to = stored(position.get(column.target) + set.machine.bias), distance = to - at;
        if (f.operands === 'fixups') part.varint(to);
        else if (rng.chance(0.2)) tagged('raw', to);
        else tagged(distance < 0 ? 'back' : 'ahead', Math.abs(distance));
        return;
      }
      const v = column.proto ? numberOf.get(column.proto) : constants.index(column.constant);
      if (f.operands === 'fixups') {
        part.varint(rng.int(100));
        fixups.push([at, j + 1, column.proto ? 1 : 0, v]);
      } else tagged(column.proto ? 'function' : 'constant', v);
    };

    const parts = {};
    for (const section of SECTIONS) parts[section] = new Writer(format, host);
    parts.header.varint(proto.nregs + 1);
    parts.header.varint(proto.nparams);
    parts.captures.varint(proto.captures.length);
    for (const c of proto.captures) {
      parts.captures.varint(captures[{ reg: 'register', value: 'value', up: 'up' }[c.kind]]);
      parts.captures.varint(c.kind === 'up' ? c.index : c.index + 1);
    }
    parts.code.varint(slots.length);
    slots.forEach((s, i) => {
      parts.code.varint(s.variant ? s.variant.number : rng.int(set.count));
      s.columns.forEach((c, j) => operand(c, i + 1, j, parts.code));
    });
    parts.lines.varint(slots.length);
    slots.forEach(s => parts.lines.varint(s.line));

    // constants of a function come first, so that its code can refer to them
    if (f.constants === 'function') {
      body.varint(constants.list.length);
      for (const k of constants.list) body.constant(k);
    }
    for (const section of format.sections) {
      body.raw(parts[section].toString());
      if (section === 'code' && f.operands === 'fixups') {
        body.varint(fixups.length);
        for (const fixup of fixups) for (const v of fixup) body.varint(v);
      }
    }
  }
  if (f.constants === 'shared') {
    w.varint(shared.list.length);
    for (const k of shared.list) w.constant(k);
  }
  w.varint(functions.size);
  w.raw(body.toString());
  w.varint(numberOf.get(main));
  return w.toString();
}

// ---- deserialiser -------------------------------------------------------------------------------------------------------------------------------

function deserialiser(loader, { host, f, format, fields, slots }) {
  const { tags, kinds } = format, { rng } = loader, over = host.integers ? '//' : '/';
  const tables = f.instructions === 'tables';
  loader.define('readConstants', `function()
    local $list = {}
    for $i = 1, $readInt() do
      local $tag, $v = $readByte()
      ${readConstant(tags, host, rng)}
      $list[$i] = $v
    end
    return $list
  end`);
  if (f.constants === 'shared') loader.define('constants', '$readConstants()');

  // puts one operand where the handlers look for it: $ints[$i] or $consts[$i], for instruction tables $inst[key]
  const tests = shuffle([
    [kinds.raw, '$ints[$at] = $v'], [kinds.constant, '$consts[$where] = $known[$v]'], [kinds.ahead, '$ints[$at] = $i + $v'],
    [kinds.back, '$ints[$at] = $i - $v'], [kinds.function, '$pending[#$pending + 1] = { $consts, $where, $v }'],
  ], rng);
  loader.define('pending', '{}');
  loader.define('readOperand', `function($i, $ints, $at, $consts, $where, $known)
    local $x = $readInt()
    ${f.operands === 'fixups' ? '$ints[$at] = $x' : `local $kind = $x % 8
    local $v = ($x - $kind) ${over} 8
    ${tests.map(([kind, code], i) => `${i ? 'elseif' : 'if'} $kind == ${kind} then\n${code}`).join('\n')}
    end`}
  end`);

  const columns = [...Array(COLUMNS).keys()];
  const read = columns.map(j => (tables
    ? `$readOperand($i, $inst, ${slots.int[j]}, $inst, ${slots.constant[j]}, $known)`
    : `$readOperand($i, $ints${j + 1}, $i, $consts${j + 1}, $i, $known)`)).join('\n');
  const arrays = columns.flatMap(j => [`$ints${j + 1}`, `$consts${j + 1}`]);
  const places = tables
    ? `local $inst, $where = $code[$at], ({ ${slots.constant.join(', ')} })[$column]`
    : `local $inst, $where = ({ ${columns.map(j => `$consts${j + 1}`).join(', ')} })[$column], $at`;
  const sections = {
    header: `$proto[${fields.nregs}] = $readInt()\n$proto[${fields.nparams}] = $readInt()`,
    captures: `local $captures = {}
      $proto[${fields.captures}] = $captures
      for $i = 1, $readInt() do $captures[$i] = { $readInt(), [${fields.captureIndex}] = $readInt() } end`,
    code: `${tables ? `local $code = {}\n$proto[${fields.code}] = $code` : `
      local $ops, ${arrays.join(', ')} = {}, ${arrays.map(() => '{}').join(', ')}
      $proto[${fields.ops}] = $ops
      ${arrays.map((a, i) => `$proto[${fields.arrays[i]}] = ${a}`).join('\n')}`}
      for $i = 1, $readInt() do
        ${tables ? `local $inst = { [${slots.op}] = $readInt() }\n$code[$i] = $inst` : '$ops[$i] = $readInt()'}
        ${read}
      end
      ${f.operands === 'fixups' ? `for $i = 1, $readInt() do
        local $at, $column, $isFunction, $v = $readInt(), $readInt(), $readInt(), $readInt()
        ${places}
        if $isFunction == 1 then $pending[#$pending + 1] = { $inst, $where, $v } else $inst[$where] = $known[$v] end
      end` : ''}`,
    lines: `local $lines = {}\n$proto[${fields.lines}] = $lines\nfor $i = 1, $readInt() do $lines[$i] = $readInt() end`,
  };
  loader.define('readFunction', `function()
    local $proto = {}
    local $known = ${f.constants === 'shared' ? '$constants' : '$readConstants()'}
    ${format.sections.map(s => sections[s]).join('\n')}
    return $proto
  end`);
  loader.define('functions', '{}');
  loader.run('for $i = 1, $readInt() do $functions[$i] = $readFunction() end');
  loader.run('for $i = 1, #$pending do\nlocal $p = $pending[$i]\n$p[1][$p[2]] = $functions[$p[3]]\nend');
  loader.define('main', '$functions[$readInt()]');
}

// ---- interpreter ---------------------------------------------------------------------------------------------------------------------------------

function interpreter({ f, fields, slots, machine, set, rng }) {
  const tables = f.instructions === 'tables', onLuau = machine.host.dialect === 'luau';
  const columns = [...Array(COLUMNS).keys()];
  const arrays = columns.flatMap(j => [[`$ints${j + 1}`, fields.arrays[2 * j]], [`$consts${j + 1}`, fields.arrays[2 * j + 1]]]);
  const own = shuffle([
    ...(tables ? [['$code', fields.code]] : [['$ops', fields.ops], ...arrays]), ['$nparams', fields.nparams], ['$nregs', fields.nregs], ['$lines', fields.lines],
  ], rng);
  const outside = tables && f.outerInstruction;
  const temporaries = [...Array.from({ length: TEMPORARIES }, (_, i) => `$t${i + 1}`), ...(outside ? ['$inst'] : [])].join(', ');
  const never = f.predicates ? 'if $vm == $functions then $functions = $top end\n' : '';
  const search = never + dispatch(set.handlers(), { form: f.dispatch, rng });
  const reused = f.reusedLocals && !search.includes('$args');
  const loop = tables ? `
    repeat
      ${outside ? '' : 'local '}$inst = $code[$pc]
      local $op = $inst[${slots.op}]
      $pc = $pc + 1
      ${search}
    until false` : `
    repeat
      local $op = $ops[$pc]
      ${search}
      $pc = $pc + 1
    until false`;
  const failed = tables ? '$pc - 1' : '$pc';
  return `function($proto, $ups)
    local ${own.map(x => x[0]).join(', ')} = ${own.map(x => `$proto[${x[1]}]`).join(', ')}
    local $vm
    $vm = function(...)
      local $R = ${onLuau ? '$create($nregs)' : '{}'}
      local $nargs, $args = $pack(...)
      local $pc, $top, $env = 1, 0, $getfenv()
      local ${reused ? '' : '$open, '}$loops, $index, $limit, $step
      ${f.parameters ? '' : 'for $i = 1, $nparams do $R[$i] = $args[$i] end'}
      ${reused ? '$args = nil' : ''}
      ${f.pcall ? `local $ok, $call, $first, $last = $pcall(function()
        local ${temporaries}
        ${loop}
      end)
      if $ok then
        if $call then
          if $last == 1 then return $R[$first]() end
          if $last == 2 then return $R[$first]($R[$first + 1]) end
          return $R[$first]($unpackRange($first + 1, $R, $top))
        end
        if $first then return $unpackRange($first, $R, $last) end
      else
        ${closeCells(machine, 1)}
        if $type($call) == "string" and $match($call, ":(%d+)[:\\r\\n]") then
          $error("Luraph Script:" .. ($lines[${failed}] or "(internal)") .. ": " .. $tostring($call), 0)
        end
        $error($call, 0)
      end` : `local ${temporaries}\n${loop}`}
    end
    return $vm
  end`.replace(/\$open\b/g, reused ? '$args' : '$open');
}

// every kind of operation once: material for handlers nothing uses
const DECOY_SOURCE = `
local a, b, c = ...
local t = { a, b, x = c, [a] = b }
local function f(...) local u, v = ... c = a + b * 2 - c / 3 return u, v, c end
if a < b and a ~= c or not c then a, t.x = b % 5, #t end
while a <= 10 do a = a ^ 2 if a == 3 then break end end
return f(-a, a .. b, ...)`;

function build({ program, host, features: f, stream, names, compileText }) {
  const rng = stream('structure'), format = drawFormat(stream('format'), f);
  const tables = f.instructions === 'tables', columns = [...Array(COLUMNS).keys()];
  const loader = new L.Loader({ names, rng: stream('loader'), host, shape: f.outer, states: f.states });

  // keys of cells, functions and instruction tables
  const draw = (n, limit) => shuffle(Array.from({ length: limit }, (_, i) => i + 1), rng).slice(0, n);
  const [cellTable, cellIndex, cellValue] = shuffle([1, 2, 3], rng);
  const fieldNumbers = draw(12, 16);
  const [nregs, nparams, captures, lines, code, ops, ...arrays] = fieldNumbers;
  const fields = { nregs, nparams, captures, lines, code, ops, arrays, captureIndex: rng.range(2, 6) };
  const order = draw(7, 7), slots = { op: order[0], int: order.slice(1, 4), constant: order.slice(4) };

  const machine = {
    host,
    stream,
    bits: loader.bits,
    bias: tables ? 0 : -1, // what the loop adds to $pc behind a jump
    advance: tables ? 'before' : 'after',
    next: tables ? '$inst = $code[$pc]\n$pc = $pc + 1' : '$pc = $pc + 1',
    protectedLoop: f.pcall,
    stranger: f.predicates && '$functions',
    cell: { table: cellTable, index: cellIndex, value: cellValue },
    kinds: format.captures,
    fields,
    style: { ...f, mirror: rng.chance(0.5), negatives: rng.chance(0.3) },
    jump: to => `$pc = ${to}`,
    access: (kind, column, offset) => {
      if (tables) return `$inst[${slots[kind][column]}]`;
      return `$${kind === 'int' ? 'ints' : 'consts'}${column + 1}[$pc${offset ? ` + ${offset}` : ''}]`;
    },
  };
  if (tables) {
    // numbers are stored with a key added to them; the instruction puts its plain form in its place and goes back to it
    machine.rewriting = {
      draw: r => ({ keys: columns.map(() => r.range(1, 200)) }),
      columns: (variant, operands) => operands.map((o, j) => (o && ('int' in o || o.target) ? { ...o, stored: v => v + variant.keys[j] } : o)),
      body: (variant, disguised) => {
        const encrypted = new Set(Object.values(variant.places[0]).filter(p => p.kind === 'int').map(p => p.column));
        const operands = columns.flatMap(j => [
          `[${slots.int[j]}] = $inst[${slots.int[j]}]${encrypted.has(j) ? ` - ${variant.keys[j]}` : ''}`,
          `[${slots.constant[j]}] = $inst[${slots.constant[j]}]`,
        ]);
        return `$pc = $pc - 1\n$code[$pc] = { [${slots.op}] = ${disguised(variant.plain.number)}, ${shuffle(operands, rng).join(', ')} }`;
      },
    };
  }

  const set = new InstructionSet(machine, f);
  const options = { split: f.split, superinstructions: f.superinstructions ? 12 : 0 };
  const assemble = p => {
    if (f.parameters && p.nparams) p.code.unshift({ op: 'PARAMETERS', n: p.nparams, line: 0 });
    return translate([{ code: p.code, set }], options);
  };
  const boot = f.bootstrap && bootstrap(stream('bootstrap')), bootProgram = boot && compileText(boot.source);
  const functions = new Map([...program.protos, ...(boot ? bootProgram.protos : [])].map(p => [p, assemble(p)]));
  if (f.decoys) for (const p of compileText(DECOY_SOURCE).protos) assemble(p);
  set.assignNumbers();
  const payload = serialise(functions, boot ? bootProgram.main : program.main, { format, host, f, set, rng: stream('payload') });

  L.standardBuiltins(loader, host);
  unpackPayload(loader, payload, f.payload, host);
  L.helpers(loader, { host, unpack: f.unpack, rng });
  L.readers(loader, { host, kind: f.reader, xor: format.xor });
  deserialiser(loader, { host, f, format, fields, slots });
  loader.define('maker', interpreter({ f, fields, slots, machine, set, rng }));
  if (boot) {
    const number = [...functions.keys()].indexOf(program.main) + 1, text = names.hide(JSON.stringify(boot.text));
    loader.define('pick', 'function($n) return $functions[$n] end');
    loader.run(`$main = $maker($main, false)($pick, ${text}, ${boot.keyFor(number)}, $byte, $type)`);
  }
  return loader.render('$maker($main, false)');
}

module.exports = { FEATURES, normalise, compilerOptions, build };

'use strict';
/*
 * What Luraph v15 does to the bytecode of a function before it gets its opcodes.
 *
 *   hideConstants   numbers are computed by instructions: k*x + k*~x, results of string and type functions, the key register
 *   addPredicates   conditions that always have the same result in front of endless loops
 *   cutIntoModes    the function runs in several dispatch loops one after the other
 *   flatten         blocks are shuffled and jump to a common dispatcher that looks at a state register
 *   chooseRegions   parts that are stored encrypted
 *
 * Code is a list of instructions of compiler.js, jumps refer to instructions. The passes use some new ones:
 *   BIT a name b c      a = name(b, c), an operation on 32 bit numbers      BUILTIN a name   a = library function out of the loader
 *   ADDRESS a to        a = place of an instruction                         JMPR a           jump to the place in a
 *   SWITCH mode to      go on at `to` in another dispatch loop
 *   SETKEY a, GETKEY a  write, read the key register                        DECRYPT region   decrypt the instructions of a region
 */
const { shuffle } = require('./text');

const WORD = 4294967296;
const leavesBlock = i => ['JMP', 'JMPR', 'SWITCH', 'RETURN', 'TAILCALL'].includes(i.op);
const isOpen = i => (i.op === 'CALL' && i.nres < 0) || (i.op === 'VARARG' && i.n < 0);
const numeral = v => ({ k: { t: 'num', v } });

/**
 * Puts instructions in front of code[at]; jumps to it lead to the new ones. `make` gets the instruction they are put in front of (it moves
 * to a new object, which is returned) and must not refer to the first instruction it creates.
 */
function insertBefore(code, at, make) {
  const place = code[at], moved = { ...place };
  const [first, ...rest] = make(moved);
  for (const key of Object.keys(place)) delete place[key];
  Object.assign(place, first);
  code.splice(at + 1, 0, ...rest, moved);
  return moved;
}

// ---- opaque values ------------------------------------------------------------------------------------------------------------------------

/** Calls of library functions with known results: [name of the builtin, arguments, result] */
function drawProbe(rng, host) {
  const word = Array.from({ length: rng.range(3, 9) }, () => String.fromCharCode(rng.range(97, 122))).join('');
  const string = v => ({ t: 'str', v }), at = rng.range(1, word.length);
  const probes = [
    { call: 'byte', args: [string(word), { t: 'num', v: at }], result: word.charCodeAt(at - 1) },
    { args: [string(word)], result: word.length }, // no call, just the length
    ...[['nil', { t: 'nil' }], ['number', { t: 'num', v: at }], ['string', string(word)], ['boolean', { t: 'true' }]].map(([type, value]) => (
      { call: 'type', args: [value], result: type.length, length: true })),
    { call: 'select', args: [string('#'), { t: 'nil' }, { t: 'false' }], result: 2 },
    { call: 'tostring', args: [{ t: 'true' }], result: 4, length: true },
  ];
  if (host.utf8) probes.push({ call: 'utf8char', args: [{ t: 'num', v: 8364 }], result: 3, length: true });
  return rng.pick(probes);
}

/**
 * Instructions that leave the integer v in register a. context: { rng, host, kind, scratch: four free registers in a row, line }
 *   kind 'arithmetic'   k*x + k*~x = k*(2^32 - 1) = -k (mod 2^32) for any x
 *        'probes'       also results of library functions, as x or directly
 */
function opaqueNumber(a, v, { rng, host, kind, scratch, line }) {
  const [x, y, z] = scratch, code = [];
  const add = (op, fields) => code.push({ op, line, ...fields });
  const probe = kind === 'probes' && rng.chance(0.6) && drawProbe(rng, host);
  if (probe) {
    if (probe.call) add('BUILTIN', { a: x, name: probe.call });
    probe.args.forEach((k, i) => add('LOADK', { a: probe.call ? scratch[i + 1] : x, k }));
    if (probe.call) add('CALL', { a: x, nargs: probe.args.length, nres: 1 });
    if (!probe.call || probe.length) add('UNARY', { a: x, sign: '#', b: x });
    if (rng.chance(0.5)) {
      if (v >= 0 && v < 2 ** 31 && rng.chance(0.5)) add('BIT', { a, name: 'bxor', b: { r: x }, c: numeral((v ^ probe.result) >>> 0) });
      else add('ARITH', { a, sign: '+', b: { r: x }, c: numeral(v - probe.result) });
      return code;
    }
  } else {
    add('LOADK', { a: x, k: { t: 'num', v: rng.int(WORD) } });
  }
  const k = rng.range(3, WORD - 1), first = rng.chance(0.5);
  add('BIT', { a: y, name: 'bnot', b: { r: x } });
  add('BIT', { a: first ? x : z, name: 'mul32', b: { r: x }, c: numeral(k) });
  add('BIT', { a: y, name: 'mul32', b: { r: y }, c: numeral(k) });
  add('ARITH', { a: x, sign: '+', b: { r: first ? x : z }, c: { r: y } });
  if (v >= 0 && rng.chance(0.5)) {
    add('ARITH', { a: x, sign: '+', b: { r: x }, c: numeral((v + k) % WORD) });
    add('ARITH', { a, sign: '%', b: { r: x }, c: numeral(WORD) });
  } else {
    add('ARITH', { a: x, sign: '%', b: { r: x }, c: numeral(WORD) });
    add('ARITH', { a, sign: '+', b: { r: x }, c: numeral(v - (WORD - k)) });
  }
  return code;
}

const isInteger = (k, host) => k.t === 'num' && Number.isInteger(k.v) && Math.abs(k.v) < 2 ** 31 && !Object.is(k.v, -0) && !(host.integers && k.fl);

/** Replaces some of the numbers a function loads. */
function hideConstants(code, context, limit = 10) {
  for (let i = 0, done = 0; i < code.length && done < limit; i++) {
    const { op, a, k, line } = code[i];
    if (op !== 'LOADK' || !isInteger(k, context.host) || !context.rng.chance(0.4)) continue;
    // the last instruction of the computation takes the place of the original one
    const list = opaqueNumber(a, k.v, { ...context, line }), last = list.pop();
    delete insertBefore(code, i, () => list).k;
    i += list.length;
    Object.assign(code[i], last);
    done++;
  }
}

/** Puts `if <opaque number> == <its value>` in front of some blocks; the other way is an endless loop. */
function addPredicates(code, context, limit = 3) {
  const { rng, scratch: [x, y] } = context;
  const targets = new Set(code.map(i => i.to));
  const places = code.filter((i, at) => (targets.has(i) || at === 0) && !leavesBlock(i) && !(at > 0 && isOpen(code[at - 1])));
  for (const place of shuffle(places, rng).slice(0, limit)) {
    const value = rng.int(5000), { line } = place;
    insertBefore(code, code.indexOf(place), moved => {
      const crash = { op: 'ARITH', a: y, sign: '+', b: { r: x }, c: { r: x }, line };
      return [
        ...opaqueNumber(x, value, { ...context, line }),
        { op: 'CMPJ', sign: '==', want: true, b: { r: x }, c: numeral(value), to: moved, line },
        crash,
        { op: 'MOVE', a: x, b: y, line },
        { op: 'JMP', to: crash, line },
      ];
    });
  }
}

// ---- dispatch loops -------------------------------------------------------------------------------------------------------------------------

/**
 * Splits code into pieces for different dispatch loops. The loops stand one after the other in the interpreter, so a piece can only be left
 * for a later loop: there must be no jump back over a cut. modes: numbers of the loops in their order.
 * Returns [{ mode, code }].
 */
function cutIntoModes(code, modes, rng) {
  const position = new Map(code.map((i, at) => [i, at]));
  const legal = [];
  let lowest = Infinity;
  for (let at = code.length - 1; at > 0; at--) {
    if (code[at].to) lowest = Math.min(lowest, position.get(code[at].to));
    if (lowest >= at) legal.push(at);
  }
  const cuts = modes.length > 1 ? shuffle(legal, rng).slice(0, rng.range(1, modes.length - 1)).sort((x, y) => x - y) : [];
  const chosen = shuffle(modes.map((_, i) => i), rng).slice(0, cuts.length + 1).sort((x, y) => x - y);
  const starts = [0, ...cuts], pieces = starts.map((from, n) => ({ mode: modes[chosen[n]], code: code.slice(from, starts[n + 1]) }));
  const pieceOf = new Map(pieces.flatMap(p => p.code.map(i => [i, p])));
  pieces.forEach((piece, n) => {
    const stubs = [], next = pieces[n + 1];
    for (const instr of piece.code) {
      const there = instr.to && pieceOf.get(instr.to);
      if (!there || there === piece) continue;
      const change = { op: 'SWITCH', mode: there.mode, to: instr.to, line: instr.line };
      if (instr.op === 'JMP') { Object.assign(instr, change); continue; }
      stubs.push(change);
      instr.to = change;
    }
    const last = piece.code[piece.code.length - 1];
    if (next && !leavesBlock(last)) piece.code.push({ op: 'SWITCH', mode: next.mode, to: next.code[0], line: last.line });
    piece.code.push(...stubs);
  });
  return pieces;
}

// ---- control flow flattening ------------------------------------------------------------------------------------------------------------------

/**
 * Flattens code: groups of blocks in random order, every jump between them sets the state register and goes to the dispatcher.
 *   kind 'address'   the state is the place of the next block, the dispatcher is one indirect jump
 *        'search'    the state is a number, the dispatcher a binary search
 */
function flatten(code, kind, state, rng) {
  const leaders = new Set([code[0]]);
  code.forEach((i, at) => {
    if (i.to && i.op !== 'SWITCH') leaders.add(i.to);
    if ((i.to || leavesBlock(i)) && at + 1 < code.length) leaders.add(code[at + 1]);
  });
  const chunks = [];
  for (const i of code) {
    if (chunks.length === 0 || (leaders.has(i) && rng.chance(0.6))) chunks.push([]);
    chunks[chunks.length - 1].push(i);
  }
  if (chunks.length < 3) return code;

  const chunkOf = new Map(chunks.flatMap(c => c.map(i => [i, c]))), numbers = new Map(), free = new Set();
  const numberOf = instr => {
    while (!numbers.has(instr)) {
      const n = rng.int(4000);
      if (!free.has(n)) { free.add(n); numbers.set(instr, n); }
    }
    return numbers.get(instr);
  };
  const dispatcher = { line: 0 }; // filled in when all states are known
  const enter = (to, line) => [
    kind === 'address' ? { op: 'ADDRESS', a: state, to, line } : { op: 'LOADK', a: state, k: { t: 'num', v: numberOf(to) }, line },
    { op: 'JMP', to: dispatcher, line },
  ];

  const pieces = chunks.map((chunk, n) => {
    const out = [], stubs = [];
    for (const instr of chunk) {
      out.push(instr);
      if (!instr.to || instr.op === 'SWITCH' || chunkOf.get(instr.to) === chunk) continue;
      const [set, jump] = enter(instr.to, instr.line);
      if (instr.op === 'JMP') {
        delete instr.to;
        Object.assign(instr, set);
        out.push(jump);
      } else {
        instr.to = set;
        stubs.push(set, jump);
      }
    }
    if (!leavesBlock(out[out.length - 1])) out.push(...enter(chunks[n + 1][0], out[out.length - 1].line));
    return [...out, ...stubs];
  });

  const search = targets => {
    if (targets.length === 1) return [{ op: 'JMP', to: targets[0][0], line: 0 }];
    const half = Math.ceil(targets.length / 2), low = search(targets.slice(0, half)), high = search(targets.slice(half));
    const compare = { op: 'CMPJ', sign: '<', want: true, b: { r: state }, c: numeral(targets[half][1]), to: low[0], line: 0 };
    return [compare, ...high, ...low];
  };
  const central = [{ op: 'JMPR', a: state, line: 0 }];
  const first = pieces[0];
  insertBefore(first, 0, moved => {
    // everything that referred to the first instruction outside of this function now leads to the entry, which goes through the dispatcher
    if (numbers.has(code[0])) numbers.set(moved, numbers.get(code[0]));
    numbers.delete(code[0]);
    return enter(moved, moved.line);
  });
  const entry = first.splice(0, 2);
  if (kind === 'search') central.splice(0, 1, ...search([...numbers].sort((x, y) => x[1] - y[1])));
  // the dispatcher object is what the jumps know
  const head = central[0];
  Object.assign(dispatcher, head);
  central[0] = dispatcher;
  const rest = shuffle(pieces, rng);
  rest.splice(rng.int(rest.length + 1), 0, central);
  return [...entry, ...rest.flat()];
}

// ---- encrypted regions -------------------------------------------------------------------------------------------------------------------------

/**
 * Finds parts of the code that can only be entered at their first instruction, and puts the instructions in front of them that set the key
 * register and decrypt them. entries: instructions that are jumped to from other pieces.
 * Returns [{ first, last, key, salt }]; inside, some numbers are taken from the key register.
 */
function chooseRegions(code, entries, context, limit = 3) {
  const { rng, scratch, host } = context, regions = [], taken = new Set();
  for (let tries = 0; tries < limit * 3 && regions.length < limit; tries++) {
    const from = rng.int(code.length), longest = rng.range(4, 30);
    const enteredFromOutside = (at, to) => entries.has(code[at]) || code.some((i, source) => (
      i.to === code[at] && (source < from || source > to || i.op === 'ADDRESS')));
    let last = -1;
    for (let to = from; to < Math.min(code.length, from + longest) && !taken.has(code[to]); to++) {
      let single = true;
      for (let at = from + 1; at <= to && single; at++) single = !enteredFromOutside(at, to);
      if (single && to - from >= 2) last = to;
    }
    if (last < 0 || (from > 0 && isOpen(code[from - 1]))) continue;

    const inside = code.slice(from, last + 1), { line } = code[from], register = scratch[0];
    const region = { key: rng.int(2 ** 31), salt: rng.int(2 ** 31), last: inside[inside.length - 1] };
    const load = context.kind && rng.chance(0.5)
      ? opaqueNumber(register, region.key, { ...context, line })
      : [{ op: 'LOADK', a: register, k: { t: 'num', v: region.key }, line }];
    region.first = insertBefore(code, from, () => [...load, { op: 'SETKEY', a: register, line }, { op: 'DECRYPT', region, line }]);
    // jumps back to the start may skip the key, it is still there
    for (const i of inside.slice(1)) if (i.to === inside[0] && i.op !== 'ADDRESS' && rng.chance(0.5)) i.to = region.first;

    for (const i of [region.first, ...inside.slice(1)]) {
      if (i.op !== 'LOADK' || !isInteger(i.k, host) || i === region.last || !rng.chance(0.3)) continue;
      const at = code.indexOf(i), { a, k } = i;
      delete i.k;
      Object.assign(i, { op: 'GETKEY', a });
      code.splice(at + 1, 0, { op: 'ARITH', a, sign: '+', b: { r: a }, c: numeral(k.v - region.key), line: i.line });
    }
    const start = code.indexOf(region.first);
    for (const i of code.slice(start - load.length - 2, code.indexOf(region.last) + 1)) taken.add(i);
    regions.push(region);
  }
  return regions;
}

module.exports = { hideConstants, addPredicates, cutIntoModes, flatten, chooseRegions, insertBefore, isOpen };

'use strict';
/*
 * Instruction sets of the machines v13 - v15, made up for one script, and the translation of functions into them.
 *
 *   const set = new InstructionSet(machine, { duplicates, junkHandlers, selfModifying, ... });
 *   const slots = translate([{ code, set }], { split, superinstructions });
 *   set.handlers() -> [{ number, body }]     after all functions have been translated and set.assignNumbers()
 *   Slot { variant: { number } | null, columns, line, set }
 *     columns[0..2]   null | { int: number or function } | { constant } | { proto } | { target: Slot };
 *                     with `stored`: the function that turns the value into the number that is written to the file
 *
 * An instruction has an opcode number and three operand columns. Which operand is in which column differs from opcode to opcode, and an
 * operation can have several opcodes. machine.access(kind, column, offset) is the text that reads an operand of the instruction at
 * $pc + offset, kind being 'int' or 'constant'.
 *
 * Self-modifying opcodes stand for a plain one. By default they write its number over their own and do its work at once. With
 * machine.rewriting = { draw, columns, body } the operands are stored in another form as well, and the instruction is executed again after
 * it has been decoded.
 */
const { shuffle } = require('./text');
const { operationsOf } = require('./operations');

const COLUMNS = 3;
const kindOf = arg => ('int' in arg || 'target' in arg ? 'int' : 'constant');
const endsBlock = part => part.jumps || /\breturn\b|\$pc\b/.test(part.body);

// ---- junk arithmetic ------------------------------------------------------------------------------------------------------------------------

/**
 * Text and value of an expression over variables with known values, built from 32 bit operations: what Luraph uses to hide constants.
 * known: { variable: value }, all values below 2^32.
 */
function junk(rng, bits, known, depth = 3) {
  if (depth === 0 || rng.chance(0.2)) {
    const [text, value] = rng.pick(Object.entries(known));
    return { text, value };
  }
  const a = junk(rng, bits, known, depth - 1);
  if (rng.chance(0.2)) return { text: bits.bnot(a.text), value: ~a.value >>> 0 };
  const b = junk(rng, bits, known, depth - 1);
  switch (rng.int(5)) {
    case 0: return { text: bits.bxor(a.text, b.text), value: (a.value ^ b.value) >>> 0 };
    case 1: return { text: bits.band(a.text, b.text), value: (a.value & b.value) >>> 0 };
    case 2: return { text: bits.bor(a.text, b.text), value: (a.value | b.value) >>> 0 };
    case 3: return { text: `(${a.text} < ${b.text} and ${a.text} or ${b.text})`, value: Math.min(a.value, b.value) };
    default: {
      const n = rng.int(31);
      return { text: bits.rshift(a.text, n), value: a.value >>> n };
    }
  }
}

/** Expression with this value: a constant plus junk. */
function disguise(value, rng, bits, known) {
  const j = junk(rng, bits, known), rest = value - j.value;
  return rest < 0 ? `${j.text} - ${-rest}` : `${rest} + ${j.text}`;
}

/** Executes statements in order, but written down as a state machine whose next state is hidden in junk arithmetic. */
function stateLoop(statements, rng, bits, known, state = '$phase') {
  const numbers = shuffle(Array.from({ length: 120 }, (_, i) => i + 3), rng).slice(0, statements.length);
  const cases = statements.map((s, i) => {
    const last = i === statements.length - 1;
    const next = last ? 'break' : `${state} = ${disguise(numbers[i + 1], rng, bits, { ...known, [state]: numbers[i] })}`;
    return { number: numbers[i], text: `${s}\n${next}` };
  });
  const branches = shuffle(cases, rng).map((c, i, all) => {
    if (i === all.length - 1) return `else\n${c.text}`;
    return `${i ? 'elseif' : 'if'} ${state} == ${c.number} then\n${c.text}`;
  });
  if (branches.length === 1) return statements[0];
  return `local ${state} = ${numbers[0]}\nwhile true do\n${branches.join('\n')}\nend\nend`;
}

// ---- instruction set ------------------------------------------------------------------------------------------------------------------------

class InstructionSet {
  constructor(machine, options) {
    this.machine = machine;
    this.options = options;
    this.rng = machine.stream(options.name || 'instruction set');
    this.entries = new Map(); // operation -> { parts, variants }
    this.plans = new Map();
    this.merged = 0;
  }

  /** Remembers a random decision, so that equal operations are treated alike. */
  plan(key, decide) {
    if (!this.plans.has(key)) this.plans.set(key, decide(this.rng));
    return this.plans.get(key);
  }

  entry(parts) {
    const key = JSON.stringify(parts.map(p => [p.body, Object.entries(p.args).map(([slot, arg]) => [slot, kindOf(arg)])]));
    if (!this.entries.has(key)) this.entries.set(key, { parts, variants: this.variants(parts) });
    return this.entries.get(key);
  }
  variants(parts) {
    const { rng, options } = this, out = [];
    for (let n = options.duplicates && rng.chance(0.4) ? rng.range(2, 3) : 1; n > 0; n--) {
      const places = parts.map(p => {
        const free = shuffle([...Array(COLUMNS).keys()], rng);
        return Object.fromEntries(Object.entries(p.args).map(([slot, arg]) => [slot, { kind: kindOf(arg), column: free.pop() }]));
      });
      const plain = { places, number: null, junk: options.junkHandlers && parts.length === 1 && parts[0].steps && rng.chance(0.25) };
      out.push(plain);
      if (options.selfModifying && !parts.some(p => p.fixed) && rng.chance(options.selfModifying === true ? 0.2 : options.selfModifying)) {
        const { rewriting } = this.machine;
        out.push({ places, number: null, plain, ...(rewriting && rewriting.draw(rng)) });
      }
    }
    return out;
  }

  /** Fills the slots of one instruction (one per part). keyRegister: value of the key register when it is executed, if that is known. */
  encode(parts, slots, keyRegister) {
    const usable = this.entry(parts).variants.filter(v => !v.usesKeyRegister || keyRegister !== undefined);
    const variant = this.rng.pick(usable), { rewriting } = this.machine;
    parts.forEach((part, i) => {
      let columns = Array(COLUMNS).fill(null);
      for (const [slot, { column }] of Object.entries(variant.places[i])) columns[column] = part.args[slot];
      if (variant.plain && rewriting && i === 0) columns = rewriting.columns(variant, columns, keyRegister, this.rng);
      Object.assign(slots[i], { variant: i ? null : variant, columns, line: part.line });
    });
  }

  assignNumbers() {
    const all = [...this.entries.values()].flatMap(e => e.variants);
    const { first = 0 } = this.options;
    const numbers = shuffle(all.map((_, i) => i + first), this.rng);
    all.forEach((v, i) => { v.number = numbers[i]; });
    this.count = all.length;
  }

  handlers() {
    return [...this.entries.values()].flatMap(({ parts, variants }) => variants.map(v => ({ number: v.number, body: this.body(parts, v) })));
  }

  body(parts, variant) {
    const { machine, rng } = this, known = { $op: variant.number };
    if (variant.plain && machine.rewriting) return machine.rewriting.body(variant, x => this.disguised(x, known));
    const last = parts.length - 1;
    // the last part may jump, so $pc has to be right before it starts; otherwise the operands can be read ahead
    const ahead = last > 0 && machine.advance === 'after' && !endsBlock(parts[last]) && rng.chance(0.5);
    const pieces = parts.map((part, i) => {
      const read = text => text.replace(/\{(\w+)\}/g, (_, slot) => {
        const { kind, column } = variant.places[i][slot];
        return machine.access(kind, column, ahead ? i : 0);
      });
      const text = variant.junk ? stateLoop(part.steps.map(read), rng, machine.bits, known) : read(part.body);
      return i > 0 && !ahead ? `${machine.next}\n${text}` : text;
    });
    if (ahead) pieces.push(`$pc = $pc + ${last}`);
    if (variant.plain) pieces.unshift(`$ops[$pc] = ${this.disguised(variant.plain.number, known)}`);
    return pieces.join('\n');
  }
  disguised(value, known) { return this.options.junkHandlers ? disguise(value, this.rng, this.machine.bits, known) : String(value); }
}

// ---- translation ------------------------------------------------------------------------------------------------------------------------------

/** Machines with `inlineNumbers` keep small numbers in the operand arrays, not in those for constants. */
function inline(arg, { style, host }) {
  const k = style.inlineNumbers && arg.constant;
  const fits = k && k.t === 'num' && Number.isInteger(k.v) && k.v >= 0 && k.v < 2 ** 20 && !Object.is(k.v, -0) && !(host.integers && k.fl);
  return fits ? { int: k.v } : arg;
}

/** Spreads the steps of an operation over several instructions; operands are renamed in order, so that equal pieces are the same operation. */
function split({ args, steps, jumps }, cuts) {
  const groups = [];
  let from = 0;
  for (const to of [...cuts, steps.length]) {
    const own = {}, names = new Map();
    const body = steps.slice(from, to).join('\n').replace(/\{(\w+)\}/g, (_, slot) => {
      if (!names.has(slot)) {
        names.set(slot, 'xyz'[names.size]);
        own[names.get(slot)] = args[slot];
      }
      return `{${names.get(slot)}}`;
    });
    groups.push({ body, args: own, jumps: to === steps.length && jumps });
    from = to;
  }
  return groups;
}

function chooseCuts(steps, rng) {
  const places = shuffle(Array.from({ length: steps.length - 1 }, (_, i) => i + 1), rng);
  return places.slice(0, rng.range(1, Math.min(3, places.length))).sort((a, b) => a - b);
}

/**
 * Translates a function.
 *   pieces             [{ code, set }]    parts of the code in their order, each with the instruction set of the loop that runs it
 *   superinstructions  how many combinations an instruction set may define
 *   keyRegister(instr) value of the key register at an instruction, or undefined
 * Returns the slots of all pieces; `place` gets the slot of every instruction.
 */
function translate(pieces, { split: spread, superinstructions, keyRegister = () => undefined, place = new Map() }) {
  const parts = [], start = new Map();
  for (const { code, set } of pieces) {
    const { rng } = set;
    for (const instr of code) {
      start.set(instr, parts.length);
      for (const operation of operationsOf(instr, set.machine)) {
        const cuts = spread && operation.steps && set.plan(`split ${operation.body}`, r => (r.chance(0.6) ? [chooseCuts(operation.steps, r), null] : [null]));
        const chosen = cuts && rng.pick(cuts);
        for (const p of chosen ? split(operation, chosen) : [operation]) parts.push({ ...p, line: instr.line, set, instr });
      }
    }
  }

  // jump targets refer to the slot of the instruction they stand for
  const slots = parts.map(() => ({}));
  const leaders = new Set();
  for (const p of parts) {
    p.args = Object.fromEntries(Object.entries(p.args).map(([slot, arg]) => {
      if (!arg.target) return [slot, inline(arg, p.set.machine)];
      const target = slots[start.get(arg.target)];
      leaders.add(target);
      return [slot, { target }];
    }));
  }
  for (const [instr, i] of start) place.set(instr, slots[i]);

  for (let i = 0; i < parts.length;) {
    const { set, instr } = parts[i];
    // instructions that replace themselves by a no-op have to be alone
    const joins = n => i + n < parts.length && parts[i + n].set === set && !leaders.has(slots[i + n]) && !endsBlock(parts[i + n - 1])
      && !parts[i + n].alone && !parts[i + n - 1].alone;
    let n = 1;
    while (superinstructions && n < 3 && joins(n)) {
      const key = `merge ${parts.slice(i, i + n + 1).map(p => p.body).join('\n--\n')}`;
      if (!set.plan(key, r => set.merged < superinstructions && r.chance(0.35) && ++set.merged)) break;
      n++;
    }
    set.encode(parts.slice(i, i + n), slots.slice(i, i + n), keyRegister(instr));
    for (const slot of slots.slice(i, i + n)) slot.set = set;
    i += n;
  }
  return slots;
}

module.exports = { InstructionSet, translate, stateLoop, COLUMNS };

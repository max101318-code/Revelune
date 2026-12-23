'use strict';
/*
 * What the instructions of the newer machines (v13 - v15) do, as Lua text.
 *
 *   operationsOf(instr, machine) -> [Operation]       one bytecode instruction of compiler.js, expressed in machine instructions
 *   Operation { body, args, steps }
 *     body   Lua statements; {x} stands for operand x
 *     args   { x: { int } | { constant } | { target } | { proto } }
 *     steps  the same work as a list of tiny statements that pass values on in $t1, $t2, ..., if the operation can be taken apart
 *   machine.operations = { OP: instr => [Operation] } adds instructions or replaces those of this file
 *
 * Names the interpreter provides: $R registers (from 1), $pc, $top, $ups, $env, $args, $nargs, $nparams, $open (cells of registers that
 * closures refer to), $index, $limit, $step, $loops (loop state), $t1 .. $t9 (keep their values between instructions) and helpers.
 * A cell is { [cell.table], [cell.index] }, the keys are drawn per script; closing a cell makes it refer to itself.
 */
const TEMPORARIES = 9;

// ---- expression trees --------------------------------------------------------------------------------------------------------------------
const register = (slot, r) => ({ t: 'register', slot, arg: { int: r + 1 } });
const constant = (slot, k) => ({ t: 'operand', slot, arg: { constant: k } });
const cell = (slot, u) => ({ t: 'cell', slot, arg: { int: u } });
const copied = (slot, u) => ({ t: 'copied', slot, arg: { int: u } });
const global = (slot, k) => ({ t: 'index', o: { t: 'name', name: '$env' }, k: constant(slot, k) });
const index = (o, k) => ({ t: 'index', o, k });
const binary = (sign, l, r) => ({ t: 'binary', sign, l, r });
const unary = (sign, e) => ({ t: 'unary', sign, e });
const bit = (name, l, r) => ({ t: 'bit', name, l, r });
const rk = (slot, x) => (x.k ? constant(slot, x.k) : register(slot, x.r));

function text(e, machine) {
  switch (e.t) {
    case 'register': return `$R[{${e.slot}}]`;
    case 'operand': return `{${e.slot}}`;
    case 'name': return e.name;
    case 'copied': return `$ups[{${e.slot}}]`;
    case 'cell': return `$cell[${machine.cell.table}][$cell[${machine.cell.index}]]`; // needs `local $cell`, see cellOf
    case 'index': return `${text(e.o, machine)}[${text(e.k, machine)}]`;
    case 'binary': return `${text(e.l, machine)} ${e.sign} ${text(e.r, machine)}`;
    case 'unary': return `${prefix(e.sign)}${e.e.t === 'binary' ? `(${text(e.e, machine)})` : text(e.e, machine)}`;
    case 'bit': return machine.bits[e.name](...[e.l, e.r].filter(x => x).map(x => text(x, machine)));
    default: throw new Error(`vmgen: tree ${e.t}`);
  }
}
const prefix = sign => (sign === 'not' ? 'not ' : sign);

function parts(e) { return [e, ...[e.o, e.k, e.l, e.r, e.e].filter(x => x).flatMap(parts)]; }
function argsOf(...trees) {
  const args = {};
  for (const e of trees.flatMap(parts)) if (e.slot) args[e.slot] = e.arg;
  return args;
}
// statement that makes the cell of a tree available
function cellOf(...trees) {
  const c = trees.flatMap(parts).find(e => e.t === 'cell');
  return c ? `local $cell = $ups[{${c.slot}}]\n` : '';
}

/** Statements that leave the value of e in temporary number n; higher ones are working space. */
function evaluate(e, n, machine) {
  const t = `$t${n}`, next = `$t${n + 1}`;
  switch (e.t) {
    case 'register': return [`${t} = $R`, `${next} = {${e.slot}}`, `${t} = ${t}[${next}]`];
    case 'operand': return [`${t} = {${e.slot}}`];
    case 'name': return [`${t} = ${e.name}`];
    case 'copied': return [`${t} = $ups`, `${next} = {${e.slot}}`, `${t} = ${t}[${next}]`];
    case 'cell': return [`${t} = $ups`, `${next} = {${e.slot}}`, `${t} = ${t}[${next}]`, `${t} = ${t}[${machine.cell.table}][${t}[${machine.cell.index}]]`];
    case 'index': return [...evaluate(e.o, n, machine), ...evaluate(e.k, n + 1, machine), `${t} = ${t}[${next}]`];
    case 'binary': return [...evaluate(e.l, n, machine), ...evaluate(e.r, n + 1, machine), `${t} = ${t} ${e.sign} ${next}`];
    case 'unary': return [...evaluate(e.e, n, machine), `${t} = ${prefix(e.sign)}${t}`];
    case 'bit':
      if (!e.r) return [...evaluate(e.l, n, machine), `${t} = ${machine.bits[e.name](t)}`];
      return [...evaluate(e.l, n, machine), ...evaluate(e.r, n + 1, machine), `${t} = ${machine.bits[e.name](t, next)}`];
    default: throw new Error(`vmgen: tree ${e.t}`);
  }
}

/** place = value; place is a register, a table element or a cell. */
function assign(place, value, machine) {
  const body = `${cellOf(place, value)}${text(place, machine)} = ${text(value, machine)}`;
  let steps;
  if (place.t === 'register') {
    steps = ['$t1 = $R', `$t2 = {${place.slot}}`, ...evaluate(value, 3, machine), '$t1[$t2] = $t3'];
  } else if (place.t === 'index') {
    steps = [...evaluate(place.o, 1, machine), ...evaluate(place.k, 2, machine), ...evaluate(value, 3, machine), '$t1[$t2] = $t3'];
  } else {
    const { cell: c } = machine;
    steps = ['$t1 = $ups', `$t2 = {${place.slot}}`, '$t1 = $t1[$t2]', ...evaluate(value, 3, machine), `$t1[${c.table}][$t1[${c.index}]] = $t3`];
  }
  return { body, args: argsOf(place, value), steps };
}

/** Jump when the truth of the condition is `want`. */
function branch(condition, want, target, machine) {
  const jump = machine.jump('{to}'), c = text(condition, machine);
  const negated = condition.t === 'binary' ? `not (${c})` : `not ${c}`;
  const { style } = machine;
  let body;
  if (style.conditional && machine.host.dialect === 'luau') body = `$pc = if ${want ? c : negated} then {to} else $pc`;
  else if (style.negatives) body = `if ${want ? `not (${c})` : c} then else ${jump} end`;
  else body = `if ${want ? c : negated} then ${jump} end`;
  return {
    body,
    args: { ...argsOf(condition), to: { target } },
    steps: [...evaluate(condition, 1, machine), `if ${want ? '' : 'not '}$t1 then ${jump} end`],
    jumps: true,
  };
}

// ---- operations without a tree -------------------------------------------------------------------------------------------------------------

// loop over open cells
function cellsIn(machine, table) { return machine.host.generalIteration ? table : `$next, ${table}, nil`; }

function closeCells(machine, from) {
  const { table, index: at, value } = machine.cell;
  return `if $open then
    for $r, $c in ${cellsIn(machine, '$open')} do
      if $r >= ${from} then
        $c[${table}] = $c
        $c[${value}] = $R[$r]
        $c[${at}] = ${value}
        $open[$r] = nil
      end
    end
  end`;
}

function closure(i, machine) {
  const { table, index: at } = machine.cell, { kinds, fields } = machine;
  return {
    body: `local $p = {p}
    local $wanted = $p[${fields.captures}]
    local $list = #$wanted > 0 and {}
    local $f = $maker($p, $list)
    $setfenv($f, $env)
    $R[{a}] = $f
    if $list then
      for $i = 1, #$wanted do
        local $w = $wanted[$i]
        local $kind, $r = $w[1], $w[${fields.captureIndex}]
        if $kind == ${kinds.register} then
          if not $open then $open = {} end
          local $c = $open[$r]
          if not $c then
            $c = { [${at}] = $r, [${table}] = $R }
            $open[$r] = $c
          end
          $list[$i - 1] = $c
        elseif $kind ~= ${kinds.value} then
          $list[$i - 1] = $ups[$r]
        else
          $list[$i - 1] = $R[$r]
        end
      end
    end`,
    args: { a: { int: i.a + 1 }, p: { proto: i.proto } },
  };
}

/**
 * Body of a loop that copies values, with a counter of its own: one statement after the other, or picked by the counter of an inner loop.
 * machine.stranger: a table of the loader; conditions that ask whether the counter is that table stand around and between the statements.
 */
function copying(counter, store, machine) {
  const { stranger } = machine, count = `${counter} = ${counter} + 1`;
  const statements = stranger
    ? [`if ${stranger} ~= ${counter} then ${count} end`, `if ${counter} == ${stranger} then ${stranger} = ${counter} end`, store]
    : [count, store];
  if (!machine.style.flatCopies) return statements.join('\n');
  const first = 11, step = 6, tests = statements.map((s, i) => `${i ? 'elseif' : 'if'} $k == ${first + i * step} then\n${s}`);
  return `for $k = ${first}, ${first + (statements.length - 1) * step}, ${step} do\n${tests.join('\n')}\nend\nend`;
}

function call(i, machine) {
  const args = { a: { int: i.a + 1 } }, { nargs, nres } = i;
  if (machine.style.specialCalls && nres >= 0 && nres <= 1) {
    let list;
    if (nargs >= 0 && nargs <= 2) list = ['$R[$a + 1]', '$R[$a + 2]'].slice(0, nargs).join(', ');
    else {
      list = '$unpackRange($a + 1, $R, $top)';
      if (nargs > 0) args.n = { int: nargs + 1 };
    }
    const before = args.n ? '$top = $a + {n} - 1\n' : '';
    return nres
      ? { body: `local $a = {a}\n${before}$R[$a] = $R[$a](${list})\n$top = $a`, args }
      : { body: `local $a = {a}\n${before}$R[$a](${list})\n$top = $a - 1`, args };
  }
  return {
    body: `local $a, $b, $c = {a}, {n}, {m}
    if $b ~= 0 then $top = $a + $b - 1 end
    local $n, $list
    if $b ~= 1 then
      $n, $list = $pack($R[$a]($unpackRange($a + 1, $R, $top)))
    else
      $n, $list = $pack($R[$a]())
    end
    if $c == 1 then
      $top = $a - 1
    else
      if $c == 0 then
        $n = $n + $a - 1
        $top = $n
      else
        $n = $a + $c - 2
        $top = $n + 1
      end
      $b = 0
      for $i = $a, $n do
        ${copying('$b', '$R[$i] = $list[$b]', machine)}
      end
    end`,
    args: { ...args, n: { int: nargs + 1 }, m: { int: nres + 1 } },
  };
}

/*
 * How an instruction ends the function. With pcall the dispatch loop returns (is it a call?, first register, last register or number of
 * arguments + 1); without it the instruction returns the values itself.
 */
function leave(i, machine) {
  const args = { a: { int: i.a + 1 } }, close = closeCells(machine, 1);
  const direct = !machine.protectedLoop;
  if (i.op === 'TAILCALL') {
    const fixed = i.nargs > 1 ? '\n$top = $a + {n}' : '';
    if (fixed) args.n = { int: i.nargs };
    const count = i.nargs === 0 ? 1 : i.nargs === 1 ? 2 : 0;
    const values = ['', '$R[$a + 1]', '$unpackRange($a + 1, $R, $top)'][Math.min(i.nargs < 0 ? 2 : i.nargs, 2)];
    return { body: `${close}\nlocal $a = {a}${fixed}\ndo return ${direct ? `$R[$a](${values})` : `true, $a, ${count}`} end`, args };
  }
  if (i.n === 0) return { body: `${close}\ndo return end`, args: {} };
  if (i.n === 1) return { body: `${close}\n${direct ? 'do return $R[{a}] end' : 'local $a = {a}\ndo return false, $a, $a end'}`, args };
  if (i.n > 1) args.n = { int: i.n - 1 };
  const last = i.n < 0 ? '$top' : '$a + {n}';
  return { body: `${close}\nlocal $a = {a}\ndo return ${direct ? `$unpackRange($a, $R, ${last})` : `false, $a, ${last}`} end`, args };
}

function setList(i, machine) {
  const args = { a: { int: i.a + 1 }, base: { int: i.base } };
  if (i.n >= 0) args.n = { int: i.n };
  const n = i.n < 0 ? '$top - $a' : '{n}';
  return {
    body: machine.host.move
      ? `local $a = {a}\n$move($R, $a + 1, $a + (${n}), {base} + 1, $R[$a])`
      : `local $a, $base = {a}, {base}
        local $t, $r = $R[$a], $a
        for $i = 1, ${n} do
          ${copying('$r', '$t[$base + $i] = $R[$r]', machine)}
        end`,
    args,
  };
}

function varargs(i, machine) {
  if (i.n < 0) {
    return {
      body: `local $a, $n = {a}, $nargs - $nparams
      if $n < 0 then $n = 0 end
      local $j = $nparams
      for $i = $a, $a + $n - 1 do
        ${copying('$j', '$R[$i] = $args[$j]', machine)}
      end
      $top = $a + $n - 1`,
      args: { a: { int: i.a + 1 } },
    };
  }
  if (i.n === 1) return { body: '$R[{a}] = $args[$nparams + 1]', args: { a: { int: i.a + 1 } } };
  return { body: 'local $a = {a}\nfor $i = 1, {n} do $R[$a + $i - 1] = $args[$nparams + $i] end', args: { a: { int: i.a + 1 }, n: { int: i.n } } };
}

// ---- loops -------------------------------------------------------------------------------------------------------------------------------

// The state of the innermost loop lives in $index, $limit, $step; entering a loop saves the state of the one around it.
const PUSH = '$loops = { [3] = $loops, [4] = $step, [5] = $limit, [2] = $index }';
const POP = '$index, $limit, $step, $loops = $loops[2], $loops[5], $loops[4], $loops[3]';

function numericLoop(i, machine) {
  const args = { a: { int: i.a + 1 }, to: { target: i.to } }, jump = machine.jump('{to}');
  if (i.op === 'FORPREP') {
    if (machine.style.loopStack) {
      return { body: `${PUSH}\nlocal $a = {a}\n$step = $R[$a + 2] + 0\n$limit = $R[$a + 1] + 0\n$index = $R[$a] - $step\n${jump}`, args, jumps: true };
    }
    return { body: `local $a = {a}\n$R[$a + 1] = $R[$a + 1] + 0\n$R[$a + 2] = $R[$a + 2] + 0\n$R[$a] = $R[$a] - $R[$a + 2]\n${jump}`, args, jumps: true };
  }
  if (machine.style.loopStack) {
    return {
      body: `$index = $index + $step
      local $more
      if $step <= 0 then $more = $index >= $limit else $more = $index <= $limit end
      if $more then
        $R[{a} + 3] = $index
        ${jump}
      end`,
      args,
      jumps: true,
    };
  }
  return {
    body: `local $a = {a}
    local $s = $R[$a + 2]
    local $v = $R[$a] + $s
    $R[$a] = $v
    if $s > 0 and $v <= $R[$a + 1] or $s <= 0 and $v >= $R[$a + 1] then
      $R[$a + 3] = $v
      ${jump}
    end`,
    args,
    jumps: true,
  };
}

function genericLoop(i, machine) {
  const args = { a: { int: i.a + 1 }, to: { target: i.to } }, jump = machine.jump('{to}');
  const names = Array.from({ length: i.nvars }, (_, n) => `$x${n + 1}`), list = names.join(', ');
  if (machine.style.coroutineLoops) {
    const store = names.map((n, j) => `$R[$a + ${j + 3}] = ${n}`).join('\n');
    if (i.op === 'TFORPREP') {
      return {
        body: `${PUSH}
        local $a = {a}
        $index = $wrap(function(...)
          $yield()
          for ${list} in ... do $yield(true, ${list}) end
        end)
        $index($R[$a], $R[$a + 1], $R[$a + 2])
        ${jump}`,
        args,
        jumps: true,
      };
    }
    return { body: `local $a = {a}\nlocal $more, ${list} = $index()\nif $more then\n${store}\n${jump}\nend`, args, jumps: true };
  }
  const f = machine.style.loopStack ? ['$step', '$limit', '$index'] : ['$R[$a]', '$R[$a + 1]', '$R[$a + 2]'];
  const store = names.map((n, j) => `$R[$a + ${j + 3}] = ${n}`).join('\n');
  if (i.op === 'TFORPREP') {
    const general = machine.host.generalIteration ? `$f, $s, $c = $iterator($f, $s, $c)\n` : '';
    return {
      body: `${machine.style.loopStack ? PUSH + '\n' : ''}local $a = {a}
      local $f, $s, $c = $R[$a], $R[$a + 1], $R[$a + 2]
      ${general}${f.join(', ')} = $f, $s, $c
      ${jump}`,
      args,
      jumps: true,
    };
  }
  return {
    body: `local $a = {a}
    local ${list} = ${f[0]}(${f[1]}, ${f[2]})
    if $x1 ~= nil then
      ${f[2]} = $x1
      ${store}
      ${jump}
    end`,
    args,
    jumps: true,
  };
}

// ---- translation ---------------------------------------------------------------------------------------------------------------------------

// Turns a comparison around at random: a < b is b > a
const MIRROR = { '<': '>', '<=': '>=', '==': '==' };

function comparison(i, machine) {
  const l = rk('b', i.b), r = rk('c', i.c);
  return i.c.k && machine.style.mirror ? binary(MIRROR[i.sign], r, l) : binary(i.sign, l, r);
}

function operationsOf(i, machine) {
  if (machine.operations && machine.operations[i.op]) return machine.operations[i.op](i);
  const a = i.a === undefined ? null : register('a', i.a);
  switch (i.op) {
    case 'MOVE': return [assign(a, register('b', i.b), machine)];
    case 'LOADK': return [assign(a, constant('b', i.k), machine)];
    case 'LOADBOOL': {
      const load = assign(a, constant('b', { t: String(i.value) }), machine);
      return i.to ? [load, { body: machine.jump('{to}'), args: { to: { target: i.to } }, jumps: true }] : [load];
    }
    case 'LOADNIL':
      if (i.a === i.b) return [{ body: '$R[{a}] = nil', args: { a: { int: i.a + 1 } } }];
      return [{ body: 'for $i = {a}, {b} do $R[$i] = nil end', args: { a: { int: i.a + 1 }, b: { int: i.b + 1 } } }];
    case 'GETUPVAL': return [assign(a, (i.cell ? cell : copied)('b', i.u), machine)];
    case 'SETUPVAL': return [assign(cell('b', i.u), a, machine)];
    case 'GETGLOBAL': return [assign(a, global('b', i.k), machine)];
    case 'SETGLOBAL': return [assign(global('b', i.k), a, machine)];
    case 'GETTABLE': return [assign(a, index(register('b', i.b), rk('c', i.c)), machine)];
    case 'SETTABLE': return [assign(index(a, rk('b', i.b)), rk('c', i.c), machine)];
    case 'NEWTABLE': return [{ body: '$R[{a}] = {}', args: { a: { int: i.a + 1 } } }];
    case 'SELF':
      return [{
        body: `local $a, $o = {a}, $R[{b}]\n$R[$a + 1] = $o\n$R[$a] = $o[${text(rk('c', i.c), machine)}]`,
        args: { a: { int: i.a + 1 }, b: { int: i.b + 1 }, ...argsOf(rk('c', i.c)) },
      }];
    case 'ARITH': return [assign(a, binary(i.sign, rk('b', i.b), rk('c', i.c)), machine)];
    case 'UNARY': return [assign(a, unary(i.sign, register('b', i.b)), machine)];
    case 'COMPARE': {
      const c = comparison(i, machine);
      if (i.want) return [assign(a, c, machine)];
      return [assign(a, c.sign === '==' ? { ...c, sign: '~=' } : unary('not', c), machine)];
    }
    case 'BIT': return [assign(a, bit(i.name, rk('b', i.b), i.c && rk('c', i.c)), machine)];
    case 'CONCAT':
      if (i.c === i.b + 1) return [assign(a, binary('..', register('b', i.b), register('c', i.c)), machine)];
      return [{
        body: 'local $s = $R[{c}]\nfor $i = {c} - 1, {b}, -1 do $s = $R[$i] .. $s end\n$R[{a}] = $s',
        args: { a: { int: i.a + 1 }, b: { int: i.b + 1 }, c: { int: i.c + 1 } },
      }];
    case 'JMP': return [{ body: machine.jump('{to}'), args: { to: { target: i.to } }, jumps: true }];
    case 'CMPJ': return [branch(comparison(i, machine), i.want, i.to, machine)];
    case 'TESTJ': return [branch(register('b', i.b), i.want, i.to, machine)];
    case 'TESTSETJ': return [assign(a, register('b', i.b), machine), branch(register('b', i.a), i.want, i.to, machine)];
    case 'CALL': return [call(i, machine)];
    case 'TAILCALL': case 'RETURN': return [leave(i, machine)];
    case 'VARARG': return [varargs(i, machine)];
    case 'PARAMETERS': return [{ body: 'for $i = 1, {n} do $R[$i] = $args[$i] end', args: { n: { int: i.n } } }];
    case 'FORPREP': case 'FORLOOP': return [numericLoop(i, machine)];
    case 'TFORPREP': case 'TFORLOOP': return [genericLoop(i, machine)];
    case 'FORPOP': return machine.style.loopStack || (machine.style.coroutineLoops && i.loop === 'generic') ? [{ body: POP, args: {} }] : [];
    case 'SETLIST': return [setList(i, machine)];
    case 'CLOSE': return [{ body: closeCells(machine, '{a}'), args: { a: { int: i.a + 1 } } }];
    case 'CLOSURE': return [closure(i, machine)];
    default: throw new Error(`vmgen: no operation for ${i.op}`);
  }
}

module.exports = { operationsOf, closeCells, TEMPORARIES };

'use strict';
/*
 * Functions of a v15 script that are not virtualised: they are methods of the loader's object like the interpreters and are created the
 * same way, but contain the function itself, flattened into a loop over a state number:
 *
 *   local state = 0
 *   while true do
 *     if state <= 0 then  a = b[c]  state = if a then 2 else 1  elseif ... else return x end
 *   end
 *
 *   nativeBody(proto, { host, names, rng, cell }) -> Lua text of the function (with $ups and $env from outside), or null
 */
const { quote, number, shuffle } = require('./text');

const LONGEST = 60; // instructions
const COMPARED = { '==': ['==', '~='], '<': ['<', null], '<=': ['<=', null] };

function isSuitable(proto) {
  const { code } = proto;
  return !proto.vararg && !proto.children.length && proto.nregs <= 40 && code.length <= LONGEST && code.every(i => {
    switch (i.op) {
      case 'CALL': return i.nargs >= 0 && i.nres >= 0;
      case 'TAILCALL': return i.nargs >= 0;
      case 'RETURN': case 'SETLIST': return i.n >= 0;
      case 'VARARG': case 'CLOSURE': return false;
      default: return true;
    }
  });
}

function literal(k, names) {
  if (k.t === 'str') return names.hide(quote(k.v));
  if (k.t !== 'num') return k.t;
  const text = k.i64 ? String(k.i64) : number(k.v);
  return k.fl && /^-?\d+$/.test(text) ? `${text}.0` : text;
}

/** Text of the condition under which an instruction jumps. */
function condition(i, value, reg) {
  if (i.op !== 'CMPJ') return `${i.want ? '' : 'not '}${reg(i.op === 'TESTSETJ' ? i.a : i.b)}`;
  const [sign, opposite] = COMPARED[i.sign], l = value(i.b), r = value(i.c);
  if (i.want) return `${l} ${sign} ${r}`;
  return opposite ? `${l} ${opposite} ${r}` : `not (${l} ${sign} ${r})`;
}

function nativeBody(proto, { host, names, rng, cell }) {
  if (!isSuitable(proto)) return null;
  const { code } = proto, reg = r => `$r${r}`, value = x => (x.k ? literal(x.k, names) : reg(x.r));
  const range = (from, n) => Array.from({ length: n }, (_, j) => reg(from + j)).join(', ');
  const upvalue = i => (i.cell ? `$u${i.u}[${cell.table}][$u${i.u}[${cell.index}]]` : `$u${i.u}`);

  // blocks and their state numbers
  const leaders = new Set([code[0]]);
  code.forEach((i, at) => {
    if (i.to) leaders.add(i.to);
    if ((i.to || i.op === 'RETURN' || i.op === 'TAILCALL') && at + 1 < code.length) leaders.add(code[at + 1]);
  });
  const starts = [...leaders], numbers = shuffle(starts.map((_, n) => n), rng), state = new Map(starts.map((s, n) => [s, numbers[n]]));
  const go = to => `$state = ${state.get(to)}`;
  const choose = (test, yes, no) => (host.dialect === 'luau' && rng.chance(0.5)
    ? `$state = if ${test} then ${state.get(yes)} else ${state.get(no)}`
    : `if ${test} then ${go(yes)} else ${go(no)} end`);

  const statement = (i, next) => {
    const a = i.a === undefined ? '' : reg(i.a);
    switch (i.op) {
      case 'MOVE': return `${a} = ${reg(i.b)}`;
      case 'LOADK': return `${a} = ${literal(i.k, names)}`;
      case 'LOADBOOL': return `${a} = ${i.value}${i.to ? `\n${go(i.to)}` : ''}`;
      case 'LOADNIL': return `${range(i.a, i.b - i.a + 1)} = nil`;
      case 'GETUPVAL': return `${a} = ${upvalue(i)}`;
      case 'SETUPVAL': return `${upvalue({ u: i.u, cell: true })} = ${a}`;
      case 'GETGLOBAL': return `${a} = $env[${literal(i.k, names)}]`;
      case 'SETGLOBAL': return `$env[${literal(i.k, names)}] = ${a}`;
      case 'GETTABLE': return `${a} = ${reg(i.b)}[${value(i.c)}]`;
      case 'SETTABLE': return `${a}[${value(i.b)}] = ${value(i.c)}`;
      case 'NEWTABLE': return `${a} = {}`;
      case 'SELF': return `local $o = ${reg(i.b)}\n${reg(i.a + 1)}, ${a} = $o, $o[${value(i.c)}]`;
      case 'CONCAT': return `${a} = ${range(i.b, i.c - i.b + 1).replace(/, /g, ' .. ')}`;
      case 'ARITH': return `${a} = ${value(i.b)} ${i.sign} ${value(i.c)}`;
      case 'UNARY': return `${a} = ${i.sign} ${reg(i.b)}`;
      case 'COMPARE': return `${a} = ${condition({ ...i, op: 'CMPJ' }, value, reg)}`;
      case 'JMP': return go(i.to);
      case 'CMPJ': case 'TESTJ': return choose(condition(i, value, reg), i.to, next);
      case 'TESTSETJ': return `${a} = ${reg(i.b)}\n${choose(condition(i, value, reg), i.to, next)}`;
      case 'CALL': return `${i.nres ? `${range(i.a, i.nres)} = ` : ''}${a}(${range(i.a + 1, i.nargs)})`;
      case 'TAILCALL': return `do return ${a}(${range(i.a + 1, i.nargs)}) end`;
      case 'RETURN': return `do return ${range(i.a, i.n)} end`;
      case 'SETLIST': return Array.from({ length: i.n }, (_, j) => `${a}[${i.base + j + 1}] = ${reg(i.a + 1 + j)}`).join('\n');
      case 'FORPREP': return `${reg(i.a + 1)}, ${reg(i.a + 2)} = ${reg(i.a + 1)} + 0, ${reg(i.a + 2)} + 0\n${a} = ${a} - ${reg(i.a + 2)}\n${go(i.to)}`;
      case 'FORLOOP': {
        const [limit, step] = [reg(i.a + 1), reg(i.a + 2)];
        return `${a} = ${a} + ${step}
          if ${step} > 0 and ${a} <= ${limit} or ${step} <= 0 and ${a} >= ${limit} then
            ${reg(i.a + 3)} = ${a}
            ${go(i.to)}
          else ${go(next)} end`;
      }
      case 'TFORPREP': return `${host.generalIteration ? `${range(i.a, 3)} = $iterator(${range(i.a, 3)})\n` : ''}${go(i.to)}`;
      case 'TFORLOOP': return `${range(i.a + 3, i.nvars)} = ${a}(${range(i.a + 1, 2)})
        if ${reg(i.a + 3)} ~= nil then
          ${reg(i.a + 2)} = ${reg(i.a + 3)}
          ${go(i.to)}
        else ${go(next)} end`;
      case 'FORPOP': case 'CLOSE': return '';
      default: throw new Error(`vmgen: no native form of ${i.op}`);
    }
  };

  const blocks = [];
  code.forEach((i, at) => {
    if (leaders.has(i)) blocks.push({ number: state.get(i), lines: [] });
    const next = code[at + 1], { lines } = blocks[blocks.length - 1];
    lines.push(statement(i, next));
    if (next && leaders.has(next) && !i.to && i.op !== 'RETURN' && i.op !== 'TAILCALL') lines.push(go(next));
  });
  blocks.sort((x, y) => x.number - y.number);
  const search = list => {
    if (list.length === 1) return list[0].lines.join('\n');
    const half = Math.ceil(list.length / 2);
    return `if $state <= ${list[half - 1].number} then\n${search(list.slice(0, half))}\nelse\n${search(list.slice(half))}\nend`;
  };
  const parameters = range(0, proto.nparams), locals = Array.from({ length: proto.nregs - proto.nparams }, (_, j) => reg(proto.nparams + j)).join(', ');
  return `function(${parameters})
    local $env = $getfenv()
    ${locals ? `local ${locals}` : ''}
    local $state = ${state.get(code[0])}
    while true do
      ${search(blocks)}
    end
  end`;
}

module.exports = { nativeBody };

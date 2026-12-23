// Not strict on purpose, see where.js.
// Stand-ins for the Roblox engine. Protected scripts derive keys from values of engine types, so those are kept symbolically (Ctor) and
// evaluated by lib/vm/engine.js. Everything else of the engine is "opaque": it has a name, but calling it is an error.
const { LuaTable, LuaError, Ctor } = require('../value');

const TYPES = /^(Path2DControlPoint|Vector3|Vector2|Color3|UDim2?|Rect|vector|CFrame|BrickColor|TweenInfo)\.(new|create|fromOffset|fromScale|fromRGB)$/;
const LIBRARIES = ['Path2DControlPoint', 'Color3', 'UDim', 'UDim2', 'Vector2', 'Vector3', 'Rect', 'CFrame', 'vector', 'Instance', 'Random',
  'TweenInfo', 'BrickColor'];

// function that is known by name only; R.onOpaque(name) hears of it when somebody calls it all the same
function opaque(name, R) {
  const refuse = () => {
    if (R && R.onOpaque) R.onOpaque(name);
    throw new LuaError(`opaque builtin called: ${name}`);
  };
  const f = TYPES.test(name) ? (...args) => [new Ctor(name, args)] : refuse;
  f.lname = name;
  f.opaque = true;
  return f;
}

// Table whose members come into being when somebody asks for them. Programs do not get to see the metatable behind that.
function library(name, R) {
  const t = new LuaTable(), meta = new LuaTable();
  meta.hidden = true;
  t.set('new', opaque(`${name}.new`, R));
  t.set('create', opaque(`${name}.create`, R));
  t.fakeLib = name;
  meta.set('__index', (o, key) => {
    const v = opaque(`${name}.${key}`, R);
    o.set(key, v);
    return [v];
  });
  t.meta = meta;
  return t;
}

// Objects of the engine that are there before any script runs. Nothing but their type is known here: whoever does something with them needs
// a real engine and is told so like the caller of an opaque function.
const RESIDENTS = { game: 'Instance', Game: 'Instance', workspace: 'Instance', Workspace: 'Instance', script: 'Instance', Enum: 'Enums' };

class Resident {
  constructor(name, typeName, R) {
    this.typeName = typeName;
    this.refuse = opaque(name, R);
  }
  luaIndex() { return this.refuse(); }
  luaSet() { this.refuse(); }
  luaText() { return this.refuse(); }
}

/** Puts the residents into the global table; returns a function that takes them out again. */
function moveIn(env, R) {
  const added = Object.keys(RESIDENTS).filter(name => env.get(name) === undefined);
  for (const name of added) env.set(name, new Resident(name, RESIDENTS[name], R));
  return () => { for (const name of added) if (env.get(name) instanceof Resident) env.set(name, undefined); };
}

// task.*: a new thread runs until it waits for the first time and is never continued, there is no scheduler here
function taskLibrary(R, A, coroutine) {
  // the thread that argument n stands for: itself, or a new one for a function
  const thread = (f, n, name, count) => {
    if (typeof f === 'function') return coroutine.create(f)[0];
    if (f && f.isThread) return f;
    throw A.typeError(n, name, 'function or thread', f, count);
  };
  const waited = seconds => [Math.max(A.optNum(seconds, 0, 1, 'wait'), 1 / 60)];
  const wait = seconds => waited(seconds);
  wait.g = function* wait(seconds) { const r = waited(seconds); yield []; return r; };
  const spawn = (...a) => {
    const co = thread(a[0], 1, 'spawn', a.length), [ok, message] = coroutine.resume(co, ...a.slice(1));
    if (!ok) R.onThreadError(message);
    return [co];
  };
  return {
    spawn,
    defer: (...a) => [thread(a[0], 1, 'defer', a.length)],
    delay: (...a) => [thread(a[1], 2, 'delay', a.length)],
    cancel(...a) {
      if (!a[0] || !a[0].isThread) throw A.typeError(1, 'cancel', 'thread', a[0], a.length);
      if (a[0].status === 'suspended') coroutine.close(a[0]);
      return [];
    },
    wait,
    synchronize: () => [],
    desynchronize: () => [],
  };
}

module.exports = { opaque, library, moveIn, taskLibrary, LIBRARIES };

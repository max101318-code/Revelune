// Not strict on purpose, see where.js.
// Coroutines are JS generators: the body runs as the generator version of its function (compile.js), coroutine.yield is the only
// thing that really yields, and every call in between passes the suspension on.
const { NONE } = require('../support');
const { LuaError, Interrupt } = require('../value');

class Coroutine {
  constructor(f) {
    this.isThread = true;
    this.f = f; // body, until the first resume
    this.it = null; // running generator
    this.status = 'suspended';
    this.meta = null;
  }
}

const ACROSS = 'attempt to yield across metamethod/C-call boundary';

module.exports = (R, A) => {
  const { fail, start, style } = R, { luau, version } = style;
  let current = null; // running coroutine, null = main program

  const check = (co, name, count) => {
    if (co instanceof Coroutine) return co;
    throw A.typeError(1, name, 'coroutine', co, count);
  };

  // runs co until it yields or ends -> its values; an error ends it and is thrown on
  function luaResume(co, args) {
    const outer = current;
    if (outer) outer.status = 'normal';
    co.status = 'running';
    current = co;
    try {
      let r;
      if (co.it === null) {
        const body = start(co.f, args);
        co.f = null;
        if (Array.isArray(body)) { co.status = 'dead'; return body; } // a builtin
        co.it = body;
        r = body.next();
      } else r = co.it.next(args);
      co.status = r.done ? 'dead' : 'suspended';
      return r.value;
    } catch (e) {
      co.status = 'dead';
      throw e;
    } finally {
      current = outer;
      if (outer) outer.status = 'running';
    }
  }
  const resumable = co => (co.status === 'suspended' ? null : `cannot resume ${co.status === 'dead' ? 'dead' : 'non-suspended'} coroutine`);

  const lib = {
    create(f) { return [new Coroutine(A.func(f, 1, 'create', arguments.length))]; },
    resume(co, ...args) {
      check(co, 'resume', arguments.length);
      const problem = resumable(co);
      if (problem) return [false, problem];
      try {
        return [true, ...luaResume(co, args)];
      } catch (e) {
        if (e instanceof LuaError && !(e instanceof Interrupt)) return [false, e.value];
        if (e instanceof RangeError) return [false, 'stack overflow'];
        throw e;
      }
    },
    wrap(f) {
      const co = new Coroutine(A.func(f, 1, 'wrap', arguments.length));
      return [(...args) => {
        const problem = resumable(co);
        if (problem) throw fail(problem);
        return luaResume(co, args);
      }];
    },
    yield() { throw fail(current ? ACROSS : luau || version >= 5.3 ? 'attempt to yield from outside a coroutine' : ACROSS); },
    status(co) { return [check(co, 'status', arguments.length).status]; },
    running() {
      if (luau || version < 5.2) return current ? [current] : [undefined];
      return [current || main, !current];
    },
  };
  lib.yield.g = function* yieldValues(...args) { return yield args; };
  if (luau || version >= 5.3) lib.isyieldable = () => [current !== null];
  if (luau || version >= 5.4) {
    lib.close = co => {
      check(co, 'close', 1);
      if (co.status !== 'suspended' && co.status !== 'dead') throw fail(`cannot close ${co.status} coroutine`);
      if (co.it) co.it.return(NONE); // runs pending finally blocks
      co.status = 'dead';
      return [true];
    };
  }
  const main = new Coroutine(null);
  main.status = 'running';
  return lib;
};
module.exports.Coroutine = Coroutine;

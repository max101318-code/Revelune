// Not strict on purpose, see where.js.
// debug library: what runs where, no way to change it
const { LuaTable } = require('../value');
const { NONE } = require('../support');
const { levels, chunkId } = require('../where');

const NIL = [undefined];

module.exports = (R, A) => {
  const { style, tostr } = R, { luau } = style;

  // { f, line } of a function value or a stack level; self = the builtin that asks, it is level 0
  function subject(v, name, self) {
    if (typeof v === 'function') return { f: v, line: undefined };
    if (luau && typeof v !== 'number') throw A.argError(1, name, 'function or level expected');
    const level = A.int(v, 1, name);
    if (level < 0) throw A.argError(1, name, "level can't be negative");
    if (level === 0) return { f: self.builtin, line: -1 };
    const l = levels(level)[level - 1];
    return l === undefined ? null : l;
  }
  const nameOf = f => (f && (f.lname ? f.lname.replace(/^.*\./, '') : f.node && f.node.name)) || '';
  const origin = f => {
    if (!f || !f.node) return { what: 'C', source: '=[C]', short: '[C]', first: -1, last: -1 };
    const chunk = R.chunkOf(f.node), name = chunk.name;
    return { what: f.node.parent === null ? 'main' : 'Lua', source: name, short: chunkId(name), first: f.node.parent === null ? 0 : chunk.lineOf(f.node.p), last: chunk.lineOf(f.node.e) };
  };
  function traceback(...a) {
    if (typeof a[0] === 'object' && a[0].isThread) a.shift();
    const [msg] = a;
    if (msg !== undefined && typeof msg !== 'string' && typeof msg !== 'number') return [msg];
    const list = levels(200).slice(a[1] === undefined || a[1] === 1 ? 0 : Math.max(0, A.int(a[1], 2, 'traceback') - 1));
    const head = msg === undefined ? '' : tostr(msg) + '\n';
    if (luau) {
      const lines = list.filter(l => l.script).map(l => {
        const { name } = l.script.node;
        return `${chunkId(l.script.chunk.name)}:${l.line}${name ? ` function ${name}` : ''}\n`;
      });
      return [head + lines.join('')];
    }
    const lines = list.map(l => {
      if (l.script === null) return '\n\t[C]: in ?';
      const { chunk, node } = l.script, id = chunkId(chunk.name);
      return `\n\t${id}:${l.line}: in ${node.parent === null ? 'main chunk' : `function <${id}:${chunk.lineOf(node.p)}>`}`;
    });
    return [`${head}stack traceback:${lines.join('')}`];
  }
  const debug = { traceback };
  if (luau) {
    debug.info = (...a) => {
      if (typeof a[0] === 'object' && a[0].isThread) a.shift();
      const s = subject(a[0], 'info', debug.info), options = A.str(a[1], 2, 'info', a.length), out = [];
      if (/[^slnaf]/.test(options)) throw A.argError(2, 'info', 'invalid option');
      if (s === null) return NONE;
      const o = origin(s.f);
      for (const c of options) {
        if (c === 's') out.push(o.short);
        else if (c === 'l') out.push(s.line === undefined ? o.first : s.line);
        else if (c === 'n') out.push(nameOf(s.f));
        else if (c === 'a') out.push(s.f && s.f.node ? s.f.node.params.length : 0, s.f && s.f.node ? s.f.node.va : true);
        else out.push(s.f);
      }
      return out;
    };
    // Roblox: labels for the profiler and the memory statistics
    let category = 'Script';
    Object.assign(debug, {
      profilebegin(label) { A.str(label, 1, 'profilebegin', arguments.length); return NONE; },
      profileend: () => NONE,
      setmemorycategory(tag) {
        const before = category;
        category = A.str(tag, 1, 'setmemorycategory', arguments.length);
        return [before];
      },
      getmemorycategory: () => [category],
      resetmemorycategory() { category = 'Script'; return NONE; },
      dumpcodesize: () => NONE,
    });
  } else {
    const { version, jit } = R.style;
    // options of getinfo -> fields; LuaJIT took over two of the fields 5.2 added
    const all = version >= 5.4 ? 'flnSrut' : version >= 5.2 ? 'flnStu' : 'flnSu';
    const upvalues = f => (f && f.node ? f.node.free.size : f && /^i?pairs$/.test(f.lname) && version < 5.2 ? 1 : 0);
    const fieldsOf = {
      S: s => { const o = origin(s.f); return { source: o.source, short_src: o.short, what: o.what, linedefined: o.first, lastlinedefined: o.last }; },
      l: s => ({ currentline: s.line === undefined ? -1 : s.line }),
      n: () => ({ namewhat: '' }),
      u: s => ({ nups: upvalues(s.f), ...(version >= 5.2 || jit ? { nparams: s.f && s.f.node ? s.f.node.params.length : 0, isvararg: !(s.f && s.f.node) || !!s.f.node.va } : {}) }),
      f: s => ({ func: s.f }),
      L: () => ({}),
      ...(version >= 5.2 ? { t: () => ({ istailcall: false }) } : {}),
      ...(version >= 5.4 ? { r: () => ({ ftransfer: 0, ntransfer: 0 }) } : {}),
    };
    Object.assign(debug, {
      getinfo(...a) {
        if (typeof a[0] === 'object' && a[0].isThread) a.shift();
        const s = subject(a[0], 'getinfo', debug.getinfo), options = a[1] === undefined ? all : A.str(a[1], 2, 'getinfo', a.length);
        if (s === null) return NIL;
        const r = new LuaTable();
        for (const c of options) {
          if (!Object.hasOwn(fieldsOf, c)) throw A.argError(2, 'getinfo', 'invalid option');
          const fields = fieldsOf[c](s);
          for (const k in fields) if (fields[k] !== undefined) r.set(k, fields[k]);
        }
        return [r];
      },
      getlocal: () => NIL,
      getupvalue(f, i) {
        if (typeof f !== 'function' || !f.node) return NONE;
        const b = [...f.node.free][i - 1];
        return b === undefined ? NONE : [b.name, f.scope()[`${b.name}$${b.id}`]];
      },
      gethook: () => NONE,
      sethook: () => NONE,
      getmetatable: v => [R.metaOf(v) || undefined],
      setmetatable(v, m) { if (v instanceof LuaTable) v.meta = m === undefined ? null : m; else if (typeof v === 'string') R.stringMeta = m; else if (typeof v === 'object') v.meta = m; return [v]; },
      getregistry: () => [new LuaTable()],
    });
  }
  return debug;
};

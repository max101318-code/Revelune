// Not strict on purpose, see where.js.
// os and io without any access to the machine: files do not exist, commands do not run.
const { LuaTable } = require('../value');

const NIL = [undefined];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// strftime in the C locale
function dateText(f, d, utc, bad) {
  const get = k => (utc ? d[`getUTC${k}`]() : d[`get${k}`]());
  const two = n => String(n).padStart(2, '0');
  const yday = Math.floor((Date.UTC(get('FullYear'), get('Month'), get('Date')) - Date.UTC(get('FullYear'), 0, 1)) / 864e5);
  const hour12 = get('Hours') % 12 || 12, ampm = get('Hours') < 12 ? 'AM' : 'PM', time = () => `${two(get('Hours'))}:${two(get('Minutes'))}:${two(get('Seconds'))}`;
  const table = {
    a: () => DAYS[get('Day')].slice(0, 3), A: () => DAYS[get('Day')], b: () => MONTHS[get('Month')].slice(0, 3), B: () => MONTHS[get('Month')],
    c: () => `${DAYS[get('Day')].slice(0, 3)} ${MONTHS[get('Month')].slice(0, 3)} ${String(get('Date')).padStart(2)} ${time()} ${get('FullYear')}`,
    d: () => two(get('Date')), H: () => two(get('Hours')), I: () => two(hour12), j: () => String(yday + 1).padStart(3, '0'), m: () => two(get('Month') + 1),
    M: () => two(get('Minutes')), p: () => ampm, S: () => two(get('Seconds')), U: () => two(Math.floor((yday + 7 - get('Day')) / 7)), w: () => String(get('Day')),
    W: () => two(Math.floor((yday + 7 - ((get('Day') + 6) % 7)) / 7)), x: () => `${two(get('Month') + 1)}/${two(get('Date'))}/${two(get('FullYear') % 100)}`, X: time,
    y: () => two(get('FullYear') % 100), Y: () => String(get('FullYear')), Z: () => (utc ? 'GMT' : 'UTC'), '%': () => '%',
  };
  return f.replace(/%([^]?)/g, (_, c) => { if (!table[c]) throw bad(c); return table[c](); });
}

module.exports = (R, A, rt) => {
  const { fail, style, tostr } = R, { luau, version } = style;
  const seconds = () => Math.floor(rt.now() / 1000);

  const os = {
    clock: () => [rt.clock()],
    time(t) {
      if (t === undefined) return [seconds()];
      A.table(t, 1, 'time');
      const field = (name, d) => {
        const v = t.get(name);
        if (v === undefined) { if (d === undefined) throw fail(`field '${name}' missing in date table`); return d; }
        return Math.trunc(A.num(v, 1, 'time'));
      };
      const args = [field('year'), field('month') - 1, field('day'), field('hour', 12), field('min', 0), field('sec', 0)];
      return [Math.floor(Date.UTC(...args) / 1000)]; // the hosts we imitate run in UTC
    },
    date(f, t) {
      f = A.optStr(f, '%c', 1, 'date');
      const d = new Date((t === undefined ? seconds() : A.num(t, 2, 'date')) * 1000);
      if (f[0] === '!') f = f.slice(1);
      if (Number.isNaN(d.getTime())) return NIL;
      if (f.startsWith('*t')) {
        const r = new LuaTable(), yday = Math.floor((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5) + 1;
        const fields = {
          year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), min: d.getUTCMinutes(),
          sec: d.getUTCSeconds(), wday: d.getUTCDay() + 1, yday, isdst: false,
        };
        for (const k in fields) r.set(k, fields[k]);
        return [r];
      }
      return [dateText(f, d, true, c => A.argError(1, 'date', luau ? 'invalid conversion specifier' : `invalid conversion specifier '%${c}'`))];
    },
    difftime: (a, b) => [A.num(a, 1, 'difftime') - A.optNum(b, 0, 2, 'difftime')],
  };
  if (!luau) {
    Object.assign(os, {
      getenv: () => NIL,
      tmpname: () => { throw fail('unable to generate a unique filename'); },
      remove: name => [undefined, `${tostr(name)}: Operation not permitted`, 1],
      rename: name => [undefined, `${tostr(name)}: Operation not permitted`, 1],
      execute: cmd => (cmd === undefined ? [version < 5.2 ? 0 : false] : version < 5.2 ? [-1] : [undefined, 'exit', 1]),
      exit: () => { throw rt.stop('os.exit'); },
      setlocale: () => ['C'],
    });
  }

  const denied = name => [undefined, `${tostr(name)}: No such file or directory`, 2];
  const io = {
    write(...a) { rt.output(a.map(tostr).join('')); return [stdout]; },
    read: () => NIL,
    open: denied,
    lines: name => { throw fail(`${tostr(name)}: No such file or directory`); },
    popen: () => { throw fail("'popen' not supported"); },
    tmpfile: () => [undefined, 'Operation not permitted', 1],
    close: () => [true],
    input: () => [stdin],
    output: () => [stdout],
    type: v => [v === stdout || v === stdin ? 'file' : undefined],
  };
  const file = () => {
    const f = { meta: new LuaTable() }, methods = new LuaTable();
    methods.set('write', (self, ...a) => { rt.output(a.map(tostr).join('')); return [self]; });
    for (const name of ['close', 'flush', 'setvbuf', 'seek']) methods.set(name, () => [true]);
    methods.set('read', () => NIL);
    methods.set('lines', () => [() => NIL]);
    f.meta.set('__index', methods);
    f.meta.set('__name', 'FILE*');
    return f;
  };
  const stdout = file(), stdin = file();

  return { os, io };
};

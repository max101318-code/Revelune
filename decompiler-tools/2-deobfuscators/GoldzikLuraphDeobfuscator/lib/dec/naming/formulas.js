'use strict';
/*
 * Formulas that everybody writes with the same letters: a + (b - a) * t, sqrt((x2 - x1)^2 + (y2 - y1)^2), "%02x%02x%02x" of r, g, b.
 *
 *   findFormulas(n) -> { variables: Map(variable record -> [name, score, alternatives]), functions: Map(function record -> [name, score, alternatives]) }
 *
 * The rules look at the structure only, never at guessed names, so one look at the script is enough.
 */
const { walk } = require('../scope');
const { unparen } = require('./nodes');

const AXES = ['x', 'y', 'z'];
const isNumber = (e, value) => Boolean(e) && e.t === 'num' && (value === undefined || e.v === value);
const isBin = (e, op) => Boolean(e) && e.t === 'bin' && e.op === op;

class Finder {
  constructor(n) {
    this.n = n;
    this.variables = new Map();
    this.functions = new Map();
    walk(n.c.main.node.body, { expr: e => this.expression(e) });
    for (const f of n.c.funcs) this.function(f);
  }

  /** The variable an expression is, or null. */
  variable(e) {
    e = unparen(e);
    return e && e.t === 'local_' ? this.n.vars.get(e.b) || null : null;
  }

  /** The expression behind a local that is set only once. */
  behind(e) {
    const v = this.variable(e);
    return v && v.role === 'local' && v.defs.length === 1 && v.defs[0].e && !v.defs[0].i ? unparen(v.defs[0].e) : unparen(e);
  }

  call(e, path) {
    e = unparen(e);
    return Boolean(e) && e.t === 'call' && this.n.global(e.f) === path ? e.a : null;
  }

  give(v, name, score, alternatives) {
    if (!v) return;
    const old = this.variables.get(v);
    if (!old || old[1] < score) this.variables.set(v, [name, score, alternatives]);
  }

  // ---- anywhere in the script ----
  expression(e) {
    if (e.t === 'call') {
      const path = this.n.global(e.f);
      if (path === 'math.sqrt') this.distance(e.a[0]);
      else if (path === 'math.atan2') this.angle(e.a);
      else if (path === 'string.format') this.hex(e.a[0], e.a.slice(1));
      else if (/^(?:Citizen\.)?(?:Wait|SetTimeout)$/.test(path)) this.milliseconds(e.a[0]);
    } else if (e.t === 'method' && e.name === 'format') this.hex(e.o, e.a);
    else if (isBin(e, '^') && isNumber(e.r, 0.5)) this.distance(e.l);
    else if (isBin(e, '+') && this.n.isClock(e.l) === 'GetGameTimer') this.milliseconds(e.r);
    else if (isBin(e, 'and')) this.inside(e);
  }

  // Wait(seconds * 1000), GetGameTimer() + minutes * 60 * 1000
  milliseconds(e) {
    let factor = 1;
    for (e = unparen(e); isBin(e, '*'); e = unparen(isNumber(unparen(e.r)) ? e.l : e.r)) {
      const by = [e.r, e.l].map(unparen).find(x => isNumber(x));
      if (!by) return;
      factor *= by.v;
    }
    const unit = { 1000: 'seconds', 60000: 'minutes', 3600000: 'hours' }[factor];
    if (unit) this.give(this.variable(e), unit, 78, ['duration']);
  }

  // px >= x and px <= x + width and py >= y and py <= y + height
  inside(e) {
    const from = new Map(), to = new Map(); // what is compared -> the edge on its left, the edge on its right
    const look = x => {
      x = unparen(x);
      if (isBin(x, 'and')) return look(x.l) && look(x.r);
      if (x.t !== 'bin' || !/^[<>]=?$/.test(x.op)) return false;
      const [low, high] = (x.op[0] === '<' ? [x.l, x.r] : [x.r, x.l]).map(unparen);
      if (isBin(high, '+')) to.set(this.key(low), high);
      else from.set(this.key(high), low);
      return true;
    };
    if (!look(e) || from.size !== 2 || to.size !== 2) return null;
    const points = [...from.keys()].filter(k => k && to.has(k));
    if (points.length !== 2) return null;
    const edges = points.map(k => {
      const start = this.variable(from.get(k)), end = to.get(k);
      return start && [[end.l, end.r], [end.r, end.l]].filter(([a]) => this.variable(a) === start).map(([, size]) => [start, this.variable(size)])[0];
    });
    if (!edges.every(Boolean)) return null;
    edges.forEach(([start, size], i) => {
      this.give(start, AXES[i], 84);
      this.give(size, ['width', 'height'][i], 84);
    });
    return points;
  }

  /** One text for the same variable or the same field of it. */
  key(e) {
    e = unparen(e);
    if (e.t === 'local_') return '#' + [...this.n.vars.keys()].indexOf(e.b);
    const owner = e.t === 'index' && e.k.t === 'str' && this.key(e.o);
    return owner ? `${owner}.${e.k.v}` : null;
  }

  // [p, q] for the difference p - q, also when it was put into a local first
  difference(e) {
    const d = this.behind(e);
    return isBin(d, '-') && !isNumber(unparen(d.r)) ? [d.l, d.r] : null;
  }

  /** The squared terms of x^2 + y^2 (+ z^2), or null. */
  squares(e) {
    e = unparen(e);
    if (isBin(e, '+')) {
      const l = this.squares(e.l), r = this.squares(e.r);
      return l && r && l.concat(r);
    }
    if (isBin(e, '^') && isNumber(unparen(e.r), 2)) return [e.l];
    if (isBin(e, '*') && this.variable(e.l) && this.variable(e.l) === this.variable(e.r)) return [e.l];
    return null;
  }

  // sqrt((x2 - x1)^2 + (y2 - y1)^2 + (z2 - z1)^2)
  distance(e) {
    const terms = this.squares(e);
    if (!terms || terms.length < 2 || terms.length > 3) return false;
    const pairs = terms.map(t => this.difference(t));
    if (!pairs.every(Boolean)) return false;
    terms.forEach((t, k) => {
      this.give(this.variable(t), 'delta' + AXES[k].toUpperCase(), 80, ['d' + AXES[k]]);
      this.points(pairs[k], AXES[k]);
    });
    return true;
  }

  // max(abs(a.x - b.x), abs(a.y - b.y)), dx > dy and dx or dy, dx + dy: the distance on a map of squares
  steps(e) {
    e = unparen(e);
    const isWay = x => {
      const a = this.call(this.behind(x), 'math.abs');
      return Boolean(a) && isBin(unparen(a[0]), '-') && !isNumber(unparen(unparen(a[0]).r));
    };
    const isSum = x => isWay(x) || (isBin(unparen(x), '+') && isSum(unparen(x).l) && isSum(unparen(x).r));
    const largest = this.call(e, 'math.max'), either = isBin(e, 'or') && isBin(unparen(e.l), 'and') ? [unparen(e.l).r, e.r] : null;
    if (largest || either) return (largest || either).length > 1 && (largest || either).every(isWay);
    return isBin(e, '+') && isSum(e);
  }

  // The two coordinates of a difference: the one that was there first is x1
  points([p, q], axis) {
    const a = this.variable(p), b = this.variable(q);
    if (!a || !b || a === b || a.F !== b.F || a.role !== 'param' || b.role !== 'param') return;
    const [first, second] = a.order < b.order ? [a, b] : [b, a];
    this.give(first, axis + '1', 84);
    this.give(second, axis + '2', 84);
  }

  // atan2(y2 - y1, x2 - x1)
  angle([y, x]) {
    for (const [e, axis] of [[y, 'y'], [x, 'x']]) {
      const pair = e && this.difference(e);
      if (!pair) continue;
      this.give(this.variable(e), 'delta' + axis.toUpperCase(), 80, ['d' + axis]);
      this.points(pair, axis);
    }
  }

  // ("%02x%02x%02x%02x"):format(r, g, b, a)
  hex(pattern, values) {
    pattern = unparen(pattern);
    const m = pattern && pattern.t === 'str' && /^[^%]*((?:%02[xX]){3,4})(?!%02[xX])/.exec(pattern.v);
    if (!m) return null;
    const count = m[1].length / 4;
    ['r', 'g', 'b', 'a'].slice(0, count).forEach((name, i) => this.give(this.variable(values[i]), name, 84));
    return count;
  }

  // ---- whole functions ----
  function(f) {
    const last = f.rets.length && f.rets[f.rets.length - 1], value = last && last.length === 1 ? unparen(last[0]) : null;
    if (!value) return;
    this.lerp(f, value);
    this.clamp(f, value);
    this.wrap(f, value);
    this.direction(f, value);
    this.extrapolate(f, value);
    if (f.rets.every(r => r.length === 1)) this.answer(f, value);
  }

  // a + (b - a) * t
  lerp(f, e) {
    if (!isBin(e, '+')) return;
    for (const [x, y] of [[e.l, e.r], [e.r, e.l]]) {
      const a = this.variable(x), product = unparen(y);
      if (!a || !isBin(product, '*')) continue;
      for (const [d, t] of [[product.l, product.r], [product.r, product.l]]) {
        const inner = unparen(d);
        if (!isBin(inner, '-') || this.variable(inner.r) !== a || !this.variable(inner.l)) continue;
        this.give(a, 'a', 88, ['from']);
        this.give(this.variable(inner.l), 'b', 88, ['to']);
        this.give(this.variable(t), 't', 86, ['alpha']);
        if ([a, this.variable(inner.l)].every(v => v.role === 'param' && v.F === f)) this.functions.set(f, ['lerp', 86, ['interpolate']]);
        return;
      }
    }
  }

  // max(min, min(max, value))
  clamp(f, e) {
    for (const [outer, inner] of [['math.max', 'math.min'], ['math.min', 'math.max']]) {
      const a = this.call(e, outer);
      if (!a || a.length !== 2) continue;
      for (const [bound, rest] of [[a[0], a[1]], [a[1], a[0]]]) {
        const b = this.call(rest, inner);
        if (!b || b.length !== 2) continue;
        const all = [this.variable(bound), this.variable(b[0]), this.variable(b[1])];
        if (!all.every(v => v && v.role === 'param' && v.F === f) || new Set(all).size !== 3) return;
        const [one, two] = all[1].paramIndex < all[2].paramIndex ? [all[1], all[2]] : [all[2], all[1]];
        this.give(one, 'value', 88);
        this.give(all[0], outer === 'math.max' ? 'min' : 'max', 88, [outer === 'math.max' ? 'minimum' : 'maximum']);
        this.give(two, outer === 'math.max' ? 'max' : 'min', 88, [outer === 'math.max' ? 'maximum' : 'minimum']);
        this.functions.set(f, ['clamp', 86]);
        return;
      }
    }
  }

  // while x > 180 do x = x - 360 end while x < -180 do x = x + 360 end return x
  wrap(f, e) {
    const v = this.variable(e);
    if (!v || v.role !== 'param' || v.F !== f || !v.defs.length) return;
    const turns = v.defs.filter(d => d.e && (isBin(d.e, '-') || isBin(d.e, '+')) && isNumber(unparen(d.e.r), 360)).length;
    if (turns < 2) return;
    this.give(v, 'angle', 80, ['yaw']);
    this.functions.set(f, ['normalizeAngle', 84, ['normalizeYaw']]);
  }

  // vector3(-sin(z) * n, cos(z) * n, sin(x)) with x and z from the fields of the parameter
  direction(f, e) {
    if (f.params.length !== 1 || e.t !== 'call' || e.a.length !== 3) return;
    if (!/^(?:vector3|vec3|Vector3\.new)$/.test(this.n.global(e.f))) return;
    const used = new Set();
    walk(f.node.body, { expr: x => { if (x.t === 'call') used.add(this.n.global(x.f)); } });
    if (!used.has('math.sin') || !used.has('math.cos') || !f.params[0].uses.every(u => u.r === 'field' && /^[xz]$/i.test(u.x))) return;
    this.give(f.params[0], 'rotation', 86);
    this.functions.set(f, ['rotationToDirection', 86]);
  }

  // position + velocity * ticks * globals.tickinterval()
  extrapolate(f, e) {
    if (!isBin(e, '+')) return;
    for (const [from, way] of [[e.l, e.r], [e.r, e.l]]) {
      const factors = [];
      const look = x => {
        x = unparen(x);
        if (isBin(x, '*')) [x.l, x.r].forEach(look);
        else factors.push(x);
      };
      look(way);
      if (factors.length !== 3 || !factors.some(x => this.call(this.behind(x), 'globals.tickinterval'))) continue;
      const ticks = factors.map(x => this.variable(x)).find(v => v && v.role === 'param' && v.F === f);
      if (!ticks) continue;
      this.give(ticks, 'ticks', 82);
      this.give(this.variable(from), 'position', 76, ['origin']);
      this.functions.set(f, ['extrapolatePosition', 80, ['predictPosition']]);
    }
  }

  // The function gives back nothing but the formula.
  answer(f, e) {
    if (this.functions.has(f)) return;
    const point = isBin(e, 'and') && f.node.body.length <= 2 && this.inside(e);
    if (point) {
      const mouse = f.acts.some(a => a.k !== 'set' && /mouse|cursor/i.test(a.k === 'method' ? a.node.name : this.n.global(a.node.f)));
      this.functions.set(f, mouse ? ['isMouseOver', 80, ['isHovered']] : ['isInside', 76, ['isPointInside']]);
    }
    const format = e.t === 'method' && e.name === 'format' ? [e.o, e.a] : this.call(e, 'string.format') && e.a.length ? [e.a[0], e.a.slice(1)] : null;
    const digits = format && unparen(format[0]).t === 'str' && /^#?(?:%02[xX]){3,4}$/.test(unparen(format[0]).v) && this.hex(...format);
    if (digits) this.functions.set(f, [digits === 4 ? 'rgbaToHex' : 'rgbToHex', 86]);
    const root = this.call(e, 'math.sqrt') || (isBin(e, '^') && isNumber(unparen(e.r), 0.5) ? [e.l] : null);
    if ((root && this.distance(root[0])) || this.steps(e)) this.functions.set(f, ['getDistance', 80, ['calculateDistance']]);
    let angle = e;
    while (this.call(angle, 'math.deg') || isBin(angle, '-') || isBin(angle, '+')) angle = unparen(this.call(angle, 'math.deg') ? angle.a[0] : angle.l);
    if (this.call(angle, 'math.atan2')) this.functions.set(f, ['calculateAngle', 78, ['getAngle']]);
  }
}

const findFormulas = n => new Finder(n);

module.exports = { findFormulas };

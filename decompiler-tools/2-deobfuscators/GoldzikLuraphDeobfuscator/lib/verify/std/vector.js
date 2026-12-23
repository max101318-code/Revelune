'use strict';
// vector library of Luau.
const { LuaVector, vector } = require('../exec');
const A = require('./args');

const f = Math.fround;
const zero = vector(0, 0, 0);

function vec(args, n) {
  if (!(args[n - 1] instanceof LuaVector)) throw A.argError(n, 'vector', args);
  return args[n - 1];
}

const dot = (a, b) => f(f(f(a.x * b.x) + f(a.y * b.y)) + f(a.z * b.z));
const cross = (a, b) => vector(f(a.y * b.z) - f(a.z * b.y), f(a.z * b.x) - f(a.x * b.z), f(a.x * b.y) - f(a.y * b.x));
const map = (op, ...v) => vector(op(...v.map(x => x.x)), op(...v.map(x => x.y)), op(...v.map(x => x.z)));
const each = op => (...a) => [map(op, vec(a, 1))];
const fold = op => (...a) => [a.slice(1).reduce((r, _, i) => map(op, r, vec(a, i + 2)), vec(a, 1))];

const functions = {
  zero,
  one: vector(1, 1, 1),
  create: (...a) => [vector(A.number(a, 1), A.number(a, 2), A.optNumber(a, 3, 0))],
  magnitude: (...a) => [f(Math.sqrt(dot(vec(a, 1), a[0])))],
  normalize(...a) {
    const v = vec(a, 1);
    const s = f(1 / f(Math.sqrt(dot(v, v))));
    return [vector(v.x * s, v.y * s, v.z * s)];
  },
  cross: (...a) => [cross(vec(a, 1), vec(a, 2))],
  dot: (...a) => [dot(vec(a, 1), vec(a, 2))],
  angle(...a) {
    const [x, y] = [vec(a, 1), vec(a, 2)];
    const c = cross(x, y);
    const angle = Math.atan2(Math.sqrt(dot(c, c)), dot(x, y));
    return [f(a[2] !== undefined && dot(c, vec(a, 3)) < 0 ? -angle : angle)];
  },
  floor: each(Math.floor),
  ceil: each(Math.ceil),
  abs: each(Math.abs),
  sign: each(x => (x > 0 ? 1 : x < 0 ? -1 : 0)),
  max: fold(Math.max),
  min: fold(Math.min),
  clamp(...a) {
    const [v, lo, hi] = [vec(a, 1), vec(a, 2), vec(a, 3)];
    if (!(lo.x <= hi.x)) throw A.argValueError(3, 'max.x must be greater than or equal to min.x');
    if (!(lo.y <= hi.y)) throw A.argValueError(3, 'max.y must be greater than or equal to min.y');
    if (!(lo.z <= hi.z)) throw A.argValueError(3, 'max.z must be greater than or equal to min.z');
    return [map((x, l, h) => Math.min(Math.max(x, l), h), v, lo, hi)];
  },
  lerp(...a) {
    const t = f(A.number(a, 3));
    return [map((x, y) => (t === 1 ? y : x + f(f(y - x) * t)), vec(a, 1), vec(a, 2))];
  },
};

const install = G => G.set('vector', A.library(functions));

module.exports = { install };

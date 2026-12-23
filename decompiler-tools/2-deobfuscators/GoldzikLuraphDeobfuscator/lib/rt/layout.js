'use strict';
// Layout of Roblox GUI objects: AbsolutePosition, AbsoluteSize and AbsoluteRotation as the engine computes them.
//
// Protected scripts build small trees of GUI objects while they load and turn the numbers they read back into decryption keys, so these have
// to be exact. All arithmetic is float32. The rules, found with the values such scripts expect (252 of them, all reproduced):
//   - offsets of an object are multiplied by the UIScales of its ancestors, its size also by its own one, after a UISizeConstraint
//   - the content rectangle is what the UIPadding leaves over; when nothing is left, its edges change places instead of the size becoming 0
//   - an object is placed as if nothing was rotated, then its centre turns around the centre of its parent by the rotation of the parent
//   - a UIListLayout puts the objects one behind the other, whatever their Position and AnchorPoint say; the own Rotation of an object in a
//     list turns the object, but not what is in it
const f = Math.fround;
const AXES = [0, 1];
const NONE = [0, 0];

/**
 * @param box what the object around it left: result of an earlier call, or `screen(width, height)`
 * @param o { size, position: [[scale, offset], [scale, offset]], anchor: [x, y], rotation, scale (UIScale, 1 without one),
 *            limits: { min: [x, y], max: [x, y] } | null (UISizeConstraint), ratio: width / height | null (UIAspectRatioConstraint),
 *            padding: { left, right, top, bottom: [scale, offset] } | null }
 * @param at top left corner that a list gave the object, see `listed`
 * @returns { position: [x, y], size: [x, y], rotation, turn (angle by which the objects inside turn), scale, content: { position, size } }
 */
function place(box, o, at = null) {
  const size = sizeOf(box, o);
  const position = at || AXES.map(i => {
    const p = f(f(box.content.position[i] + f(o.position[i][0] * box.content.size[i])) + f(o.position[i][1] * box.scale));
    return f(p - f(o.anchor[i] * size[i]));
  });
  const r = {
    position: box.turn ? turned(box, position, size) : position, size, rotation: f(box.rotation + o.rotation), turn: at ? box.turn : f(box.turn + o.rotation),
    scale: f(box.scale * o.scale),
  };
  r.content = content(r, o.padding);
  return r;
}

function sizeOf(box, o) {
  const size = AXES.map(i => {
    let s = f(f(o.size[i][0] * box.content.size[i]) + f(o.size[i][1] * box.scale));
    if (o.limits) s = Math.min(Math.max(s, f(o.limits.min[i] * box.scale)), f(o.limits.max[i] * box.scale));
    return s;
  });
  if (o.ratio) {
    if (size[0] > size[1] * o.ratio) size[0] = f(size[1] * o.ratio);
    else size[1] = f(size[0] / o.ratio);
  }
  return size.map(s => f(s * o.scale));
}

/**
 * Where a UIListLayout puts its objects.
 * @param items what `place` takes as o, in the order of the list
 * @param list { axis: 0 (horizontal) or 1, padding: [scale, offset], align: [x, y] with 0, 0.5 or 1 }
 * @returns the top left corner of every item, for `place`
 */
function listed(box, items, { axis, padding, align }) {
  const room = box.content, sizes = items.map(o => sizeOf(box, o));
  const gap = f(f(padding[0] * room.size[axis]) + f(padding[1] * box.scale));
  const length = sizes.reduce((sum, s, i) => f(f(sum + s[axis]) + (i ? gap : 0)), 0);
  const start = (i, taken) => f(room.position[i] + f(align[i] * f(room.size[i] - taken)));
  let next = start(axis, length);
  return sizes.map(size => {
    const at = AXES.map(i => (i === axis ? next : start(i, size[i])));
    next = f(f(next + size[axis]) + gap);
    return at;
  });
}

const centre = (position, size) => AXES.map(i => f(position[i] + f(size[i] * 0.5)));

function turned(box, position, size) {
  const pivot = centre(box.position, box.size), angle = f(box.turn * Math.PI / 180), cos = f(Math.cos(angle)), sin = f(Math.sin(angle));
  const [x, y] = centre(position, size).map((c, i) => f(c - pivot[i]));
  const to = [f(f(x * cos) - f(y * sin)), f(f(x * sin) + f(y * cos))];
  return AXES.map(i => f(f(pivot[i] + to[i]) - f(size[i] * 0.5)));
}

function content({ position, size, scale }, padding) {
  if (!padding) return { position, size };
  const inset = ([s, offset], i) => f(f(s * size[i]) + f(offset * scale));
  const near = [padding.left, padding.top], far = [padding.right, padding.bottom];
  const from = AXES.map(i => f(position[i] + inset(near[i], i))), to = AXES.map(i => f(f(position[i] + size[i]) - inset(far[i], i)));
  return { position: AXES.map(i => Math.min(from[i], to[i])), size: AXES.map(i => Math.abs(f(to[i] - from[i]))) };
}

/** The box a ScreenGui offers. */
const screen = (width, height) => ({ position: NONE, size: [width, height], rotation: 0, turn: 0, scale: 1, content: { position: NONE, size: [width, height] } });

module.exports = { place, listed, screen };

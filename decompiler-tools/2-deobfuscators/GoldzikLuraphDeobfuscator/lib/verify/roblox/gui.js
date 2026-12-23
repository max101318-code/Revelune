'use strict';
// Absolute size, position and rotation of the GUI objects a script created (geometry: lib/rt/layout.js). Grids, tables, pages, lists that wrap
// or stretch their objects and automatic sizes are not modelled.
const T = require('./types');
const { place, listed, screen } = require('../../rt/layout');

const VIEWPORT = [1920, 1080];

const value = (i, k, type) => i.property(k, type);
const pair = u => [u.scale, u.offset];
const axes = v => [v.x, v.y];

/** Properties of the first child of a class that changes the layout, or null. */
function modifier(i, className) {
  const m = i.children.find(c => c.className === className);
  return m ? (k, type) => value(m, k, type) : null;
}

/** What lib/rt/layout.js wants to know about an object. */
function describe(i) {
  const size = value(i, 'Size', 'UDim2');
  const position = value(i, 'Position', 'UDim2');
  const scale = modifier(i, 'UIScale');
  const limit = modifier(i, 'UISizeConstraint');
  const padding = modifier(i, 'UIPadding');
  const ratio = modifier(i, 'UIAspectRatioConstraint');
  return {
    size: [pair(size.x), pair(size.y)],
    position: [pair(position.x), pair(position.y)],
    anchor: axes(value(i, 'AnchorPoint', 'Vector2')),
    rotation: value(i, 'Rotation', 'float'),
    scale: scale ? scale('Scale', 'float') : 1,
    ratio: ratio && ratio('AspectRatio', 'float'),
    limits: limit && { min: axes(limit('MinSize', 'Vector2')), max: axes(limit('MaxSize', 'Vector2')) },
    padding: padding && Object.fromEntries(['Left', 'Right', 'Top', 'Bottom'].map(s => [s.toLowerCase(), pair(padding(`Padding${s}`, 'UDim'))])),
  };
}

function box(i) {
  if (!i || !i.isA('GuiBase2d')) return screen(0, 0);
  if (i.open || !i.isA('GuiObject')) return screen(...VIEWPORT);
  const around = box(i.parent), list = i.parent && modifier(i.parent, 'UIListLayout');
  return place(around, describe(i), list && corner(around, i, list));
}

const ALIGN = { Left: 0, Top: 0, Center: 0.5, Right: 1, Bottom: 1 };

/** Where the list in the parent puts an object; null for one that is not visible, which the list leaves out. */
function corner(around, i, list) {
  const choice = (k, type = k) => list(k, type).name;
  const byName = choice('SortOrder') === 'Name', key = c => (byName ? c.name : value(c, 'LayoutOrder', 'int'));
  const items = i.parent.children.filter(c => c.isA('GuiObject') && value(c, 'Visible', 'bool'))
    .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  if (!items.includes(i)) return null;
  return listed(around, items.map(describe), {
    axis: choice('FillDirection') === 'Horizontal' ? 0 : 1, padding: pair(list('Padding', 'UDim')),
    align: [ALIGN[choice('HorizontalAlignment')], ALIGN[choice('VerticalAlignment')]],
  })[items.indexOf(i)];
}

const PROPERTIES = {
  AbsoluteSize: b => new T.Vector2(...b.size),
  AbsolutePosition: b => new T.Vector2(...b.position),
  AbsoluteRotation: b => b.rotation,
};

/** Value of one of the three properties, undefined for any other. */
const absolute = (i, k) => (Object.hasOwn(PROPERTIES, k) && i.isA('GuiBase2d') ? PROPERTIES[k](box(i)) : undefined);

module.exports = { absolute, box };

'use strict';
// AbsolutePosition and AbsoluteSize of nested GUI objects: node test/gui-layout.test.js
// The expected numbers come from the real engine, as math.floor(value * 100). Each case is a chain of objects, the last one is measured;
// padding is { left, right, top, bottom }, limits is { MinSize, MaxSize } of a UISizeConstraint.
const { place, screen } = require('../lib/rt/layout');
const { createHost } = require('../lib/verify/hosts');
const { Suite } = require('./harness');

const CASES = [
  { name: 'offsets only', chain: [{ size: [[0, 815], [0, 711]], position: [[0, -267], [0, 645]] }], position: [-26700, 64500], size: [81500, 71100] },
  {
    name: 'padding turns the content rectangle inside out',
    chain: [
      { size: [[0, 815], [0, 711]], position: [[0, -267], [0, 645]] },
      {
        size: [[0.75, 139], [0.75, 94]], position: [[-0.875, 24], [1.1875, 35]], rotation: 475, scale: 0.875,
        limits: [[10, 10], [1909, 3478]], padding: [[1, 2], [0.75, 11], [0.25, 2], [0, 19]],
      },
      {
        size: [[0.3125, 137], [0.59375, 24]], position: [[0.5, -62], [-0.5, 48]], anchor: [0.75, 0.5], rotation: -129, scale: 1.0625,
        padding: [[0, 17], [0.5, 12], [0.5, 5], [0.78125, 0]],
      },
      { size: [[1, 130], [0.875, 136]], position: [[-0.875, -15], [0.375, -50]], anchor: [0.9375, 1], rotation: -330, scale: 1.375 },
    ],
    position: [-94897, 161552], size: [33166, 27094],
  },
  {
    name: 'size constraint in effect',
    chain: [
      { size: [[0, 828], [0, 690]], position: [[0, 148], [0, -295]] },
      {
        size: [[0, 91], [0.53125, 100]], position: [[0.75, -123], [-1, 43]], anchor: [0, 0.5625], scale: 1.75, limits: [[8, 40], [520, 5001]],
        padding: [[0, 0], [0.25, 14], [0.8125, 16], [0, 15]],
      },
      {
        size: [[1, 13], [0.125, 17]], position: [[1.09375, -43], [-2, -22]], anchor: [0.125, 0.25], rotation: -517, scale: 2,
        limits: [[19, 45], [2215, 4378]],
      },
    ],
    position: [64516, -98544], size: [23537, 15750],
  },
  {
    name: 'rotations of five ancestors',
    chain: [
      { size: [[0, 543], [0, 1850]], position: [[0, -812], [0, 264]] },
      { size: [[0.5, 78], [1, 30]], position: [[-0.171875, 28], [-1.25, 40]], anchor: [0.4375, 0.5], rotation: -637 },
      {
        size: [[0.75, 51], [1, 42]], position: [[-1.75, -99], [2, 49]], anchor: [0.5, 0], rotation: -581, scale: 0.5,
        padding: [[0.5, 15], [1, 15], [0.765625, 19], [0.6875, 8]],
      },
      { size: [[0.359375, 43], [0.5, 22]], position: [[0, 124], [0, -135]], anchor: [0.5, 1], rotation: -274 },
      { size: [[0.25, 108], [0.875, 109]], position: [[0.25, 64], [-2, 114]] },
      {
        size: [[0, 47], [0.6875, 106]], position: [[1.5, -102], [-1.625, 66]], anchor: [0, 0.375], rotation: 25, scale: 1.0625,
        limits: [[6, 43], [216, 354]],
      },
    ],
    position: [-518792, -289999], size: [2496, 18806],
  },
];

/**
 * Objects in lists: { class, properties, modifiers, children, box }. A list in a list, both rotated: what is in the inner one turns by the
 * rotation around it, without the own one. `box`: position and size.
 */
const TREE = {
  class: 'Frame', properties: { Position: [[0, 210], [0, -871]], Size: [[0, 1204], [0, 596]] },
  children: [
    {
      class: 'TextButton', properties: { Position: [[-1.375, -26], [-1, -27]], Size: [[1, 83], [1, 105]], AnchorPoint: [0.5, 0.828125], Rotation: 394 },
      modifiers: {
        UISizeConstraint: { MinSize: [31, 1], MaxSize: [2577, 3309] }, UIScale: { Scale: 1.75 }, UIListLayout: { Padding: [1, 8] },
        UIPadding: { PaddingTop: [0, 3], PaddingBottom: [0.625, 13], PaddingLeft: [0, 17], PaddingRight: [0.640625, 14] },
      },
      box: [-259763, -250991, 225225, 122675],
      children: [
        {
          class: 'TextButton', properties: { Position: [[-1.125, 51], [0.8125, 109]], Size: [[0.75, 120], [1, 14]], AnchorPoint: [0.96875, 0.1875], LayoutOrder: 2, Rotation: -458 },
          modifiers: { UIListLayout: { SortOrder: 'Enum.SortOrder.LayoutOrder', Padding: [0.4375, 17] } },
          box: [-253469, -239051, 77636, 45653],
          children: [{
            class: 'TextLabel', properties: { Position: [[0.703125, -41], [-1.4375, -111]], Size: [[0.125, 118], [0.6875, 55]], AnchorPoint: [0.5, 0], Rotation: -41 },
            modifiers: { UIScale: { Scale: 1.453125 } }, box: [-254502, -249617, 44108, 59594],
          }],
        },
        {
          class: 'Frame', properties: { Position: [[1.75, -142], [-0.75, -113]], Size: [[0.875, 84], [0, 52]], AnchorPoint: [0.25, 0.5], LayoutOrder: 6, Rotation: -230 },
          modifiers: { UISizeConstraint: { MinSize: [1, 18], MaxSize: [4431, 455] } }, box: [-213487, -279571, 80775, 9100],
        },
        {
          class: 'TextLabel', properties: { Position: [[1.625, -121], [2, 108]], Size: [[0.125, 55], [0.828125, 148]], AnchorPoint: [1, 0.375], LayoutOrder: 2, Rotation: -607 },
          modifiers: { UISizeConstraint: { MinSize: [6, 22], MaxSize: [705, 1375] } }, box: [-303414, -181972, 19064, 61677],
        },
      ],
    },
  ],
};

const suite = new Suite('gui layout');
const hundredths = v => v.map(x => Math.floor(x * 100));
const expected = c => [...c.position, ...c.size].join(' ');

function computed({ chain }) {
  let box = screen(1920, 1080);
  for (const o of chain) {
    const [min, max] = o.limits || [];
    const [left, right, top, bottom] = o.padding || [];
    box = place(box, { anchor: [0, 0], rotation: 0, scale: 1, ...o, limits: min ? { min, max } : null, padding: left ? { left, right, top, bottom } : null });
  }
  return [...hundredths(box.position), ...hundredths(box.size)].join(' ');
}

/** The same through Instance.new in the mock host. */
function measured({ chain }) {
  const lines = ["local parent = Instance.new('ScreenGui')", 'local function add(class, properties)', '  local o = Instance.new(class)',
    '  for k, v in properties do o[k] = v end', '  o.Parent = parent', '  return o', 'end'];
  const udim2 = v => `UDim2.new(${v.flat().join(', ')})`;
  const list = props => `{ ${Object.entries(props).map(([k, v]) => `${k} = ${v}`).join(', ')} }`;
  for (const o of chain) {
    const props = { Size: udim2(o.size), Position: udim2(o.position), Rotation: o.rotation || 0, AnchorPoint: `Vector2.new(${o.anchor || '0, 0'})` };
    lines.push(`parent = add('Frame', ${list(props)})`);
    if (o.scale) lines.push(`add('UIScale', ${list({ Scale: o.scale })})`);
    if (o.limits) lines.push(`add('UISizeConstraint', ${list({ MinSize: `Vector2.new(${o.limits[0]})`, MaxSize: `Vector2.new(${o.limits[1]})` })})`);
    if (o.padding) {
      const sides = ['PaddingLeft', 'PaddingRight', 'PaddingTop', 'PaddingBottom'];
      lines.push(`add('UIPadding', ${list(Object.fromEntries(sides.map((s, i) => [s, `UDim.new(${o.padding[i]})`])))})`);
    }
  }
  lines.push('local p, s = parent.AbsolutePosition, parent.AbsoluteSize', 'print(p.X * 100 // 1, p.Y * 100 // 1, s.X * 100 // 1, s.Y * 100 // 1)');
  const host = createHost('roblox');
  host.run(host.compile(lines.join('\n')));
  const printed = host.events.find(e => e.kind === 'print' || e.kind === 'error');
  return printed ? printed.args.join(' ') : 'nothing printed';
}

/** Lua code that builds a tree and prints the box of every object that has one. */
function source(tree) {
  const lines = [], boxes = [];
  const lua = v => (typeof v !== 'object' ? v : Array.isArray(v[0]) ? `UDim2.new(${v.flat()})` : `Vector2.new(${v})`);
  const add = (name, parent, properties, udims) => {
    lines.push(`local ${name} = Instance.new("${name.replace(/_.*/, '')}")`);
    for (const [k, v] of Object.entries(properties)) lines.push(`${name}.${k} = ${udims && /^Padding/.test(k) ? `UDim.new(${v})` : lua(v)}`);
    lines.push(`${name}.Parent = ${parent}`);
  };
  let count = 0;
  (function visit(o, parent) {
    const name = `${o.class}_${++count}`;
    add(name, parent, o.properties);
    for (const [k, v] of Object.entries(o.modifiers || {})) add(`${k}_${count}`, name, v, true);
    if (o.box) boxes.push([name, o.box]);
    for (const c of o.children || []) visit(c, name);
  })(tree, 'Instance.new("ScreenGui")');
  for (const [name] of boxes) lines.push(`do local p, s = ${name}.AbsolutePosition, ${name}.AbsoluteSize print(p.X * 100 // 1, p.Y * 100 // 1, s.X * 100 // 1, s.Y * 100 // 1) end`);
  return { text: lines.join('\n'), boxes };
}

function printed(text) {
  const host = createHost('roblox');
  host.run(host.compile(text));
  return host.events.filter(e => e.kind === 'print' || e.kind === 'error').map(e => e.args.join(' '));
}

{
  const { text, boxes } = source(TREE), got = printed(text);
  boxes.forEach(([name, wanted], i) => suite.check(`list: ${name}`, got[i] === wanted.join(' '), `expected ${wanted.join(' ')}, got ${got[i]}`));
}
{
  // no measured values for these: the rules as the documentation of the engine gives them
  const frame = (order, size, more = {}) => ({ class: 'Frame', properties: { Size: size, LayoutOrder: order, ...more } });
  const list = { UIListLayout: { SortOrder: 'Enum.SortOrder.LayoutOrder', FillDirection: 'Enum.FillDirection.Horizontal', HorizontalAlignment: 'Enum.HorizontalAlignment.Right', VerticalAlignment: 'Enum.VerticalAlignment.Center', Padding: [0, 10] } };
  const row = { class: 'Frame', properties: { Size: [[0, 400], [0, 100]] }, modifiers: list, children: [
    { ...frame(2, [[0, 50], [0, 20]]), box: [35000, 4000, 5000, 2000] },
    frame(1, [[0, 70], [0, 20]], { Visible: false }),
    { ...frame(1, [[0, 30], [1, 0]]), box: [31000, 0, 3000, 10000] },
  ] };
  const { text, boxes } = source(row), got = printed(text);
  boxes.forEach(([, wanted], i) => suite.check(`a row on the right, object ${i + 1}`, got[i] === wanted.join(' '), `expected ${wanted.join(' ')}, got ${got[i]}`));
}
{
  // the engine places these on nothing: what matters is that reading them works
  const got = printed(`local f = Instance.new("Frame")
f.Size = UDim2.fromOffset(30, 20)
print(f.AbsoluteSize.X, f.AbsoluteSize.Y)
local child = Instance.new("Frame", f)
child.Size = UDim2.fromScale(1, 1)
print(type(child.AbsolutePosition.X))`);
  suite.check('an object without a parent', got[0] === '30 20' && got[1] === 'number', `got ${got.join(' | ')}`);
}
for (const c of CASES) {
  suite.check(c.name, computed(c) === expected(c), `expected ${expected(c)}, got ${computed(c)}`);
  suite.check(`${c.name} (mock host)`, measured(c) === expected(c), `expected ${expected(c)}, got ${measured(c)}`);
}
suite.finish();

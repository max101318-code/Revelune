'use strict';
// User interface code written by hand: names for new instances, and for the variables that move a window with the mouse.
const { clean, str, has } = require('./describe');
const { words, camel, glue } = require('./words');
const RBX = require('./roblox');
const { unparen, isTrue, isFalse } = require('./nodes');

// ---- instances ---------------------------------------------------------------------------------------------------------

const DULL_TITLE = /^(frame|label|button|text|textlabel|textbutton|uicorner|part|value|folder|model|gui|screengui|image|new|default|\W*)$/i;

// Words that already say what kind of thing it is: Name = "TopBar" needs no "Frame" behind it.
const THING = new RegExp('(?:bar|box|btn|button|label|frame|list|holder|container|panel|window|gui|background|header|footer|sidebar|overlay|indicator|' +
  'fill|knob|divider|line|icon|logo|image|menu|page|section|card|row|slot|content|title|text|corner|stroke|layout|padding|gradient|shadow|circle|dot|' +
  'highlight|billboard|viewport|template|folder|part|attachment|sound|emitter|beam|weld|tag|stats|leaderstats)s?$', 'i');
// On their own these are too vague: Name = "Title" on a label is titleLabel.
const NEEDS_NOUN = /^(?:title|text|content|line|dot|tag|page|row)$/i;
// What a frame is there for is left out of the names of the things in it: toggleFrame -> toggleLabel
const HOUSING = /(?:Frame|Holder|Container|Gui|Background|Panel|Window|Button|Label|Image)$/;

function looksRandom(s) {
  if (/^[0-9a-f-]{12,}$/i.test(s) && /[0-9]/.test(s)) return true;
  if (/^\d+$/.test(s)) return true;
  return s.length >= 10 && !/[aeiou]/i.test(s);
}

// "Main" + frame -> mainFrame, "TopBar" + frame -> topBar, "SearchBox" + textBox -> searchBox
function withNoun(name, noun) {
  if (THING.test(name) && !NEEDS_NOUN.test(name)) return name;
  return glue(name, noun);
}

// Name = tabName: what the text comes from says what the instance is for (tabButton)
function borrowed(n, value) {
  const d = value && n.describe(value);
  if (!d || !d.n || d.s < 45) return null;
  const name = d.n.replace(/(?:Name|Text|Title|Label|Message)$/, '');
  return name && !/^(?:name|text|title|label|value|display|full|user)$/i.test(name) ? name : /^(?:display|user)?name$/i.test(d.n) ? 'name' : null;
}

function byText(noun, value, c) {
  const title = clean(value), w = title ? words(title) : [];
  const name = w.length ? camel(title) : null; // null: a title such as "24/7"
  if (name && w.length <= 3 && title.length <= 24 && !DULL_TITLE.test(title)) c.add(glue(name, noun), 76);
}

// Every property set on the new instance: in the table handed to the function that makes it, or later by name.
function propertiesOf(v, made) {
  const list = made.properties ? made.properties.it.filter(x => x.k && x.k.t === 'str').map(x => [x.k.v, x.v]) : [];
  for (const u of v.uses) if (u.r === 'setfield') list.push([u.x.name, u.x.v]);
  return list;
}

/** Instance.new("Frame") with Name = "Main" is mainFrame; a UICorner is named after its parent. */
function instance(n, v, c, made) {
  const { cls } = made;
  const noun = has(RBX.CLASSES, cls) ? RBX.CLASSES[cls] : camel(cls);
  if (!noun) return;
  let parent = null;
  for (const [field, value] of propertiesOf(v, made)) {
    const text = str(value);
    if (field === 'Name' && text && !DULL_TITLE.test(text) && !looksRandom(text)) {
      const name = camel(text);
      if (name && cls === 'ScreenGui' && !/gui$/i.test(name)) c.add(withNoun(name, 'gui'), 58); // mostly the name of the whole script
      else if (name) c.add(withNoun(name, noun), 87);
    } else if (field === 'Name' && !text) {
      const name = borrowed(n, value);
      if (name) c.add(glue(name, noun), 66);
    } else if (/^(Text|PlaceholderText|ActionText|Title)$/.test(field)) {
      if (text) byText(noun, text, c);
      else {
        const name = borrowed(n, value);
        if (name) c.add(glue(name, noun), 64);
      }
    } else if (field === 'Parent' && value) parent = value;
  }
  if (!parent) parent = made.parent;
  const p = parent && n.describe(parent);
  if (p && p.n && p.s >= 40 && !/^(parent|LocalPlayer|playerGui|coreGui|workspace|CoreGui|screenGui|gui)$/.test(p.n)) {
    c.add(glue(p.n.replace(HOUSING, '') || p.n, noun), RBX.DECORATIONS.has(cls) ? 70 : 54);
  }
  c.add(noun, 62);
}

// Classes that helpers like create("Frame", {...}) get as text; other texts could be anything.
const GUI_CLASS = /^(?:UI[A-Z]\w+|(?:Text|Image)(?:Label|Button|Box)|(?:Scrolling|Viewport|Video)?Frame|CanvasGroup|(?:Screen|Billboard|Surface)Gui|Folder|Part|Model|Highlight)$/;

/** The instance an expression makes: { cls, parent, properties }, null for anything else. */
function created(n, e) {
  e = unparen(e);
  if (!e || (e.t !== 'call' && e.t !== 'method')) return null;
  if (e.t === 'call' && n.global(e.f) === 'Instance.new') return str(e.a[0]) ? { cls: str(e.a[0]), parent: e.a[1] || null, properties: null } : null;
  const curried = e.t === 'call' && unparen(e.f).t === 'call' && unparen(e.f); // New "Frame" { ... }
  const [cls, properties] = curried ? [curried.a[0], e.a[0]] : e.a;
  if (!cls || !properties || properties.t !== 'table' || !GUI_CLASS.test(str(cls) || '')) return null;
  return { cls: str(cls), parent: null, properties };
}

// ---- dragging ----------------------------------------------------------------------------------------------------------

const PRESSED = /^(?:InputBegan|MouseButton[12]Down|TouchStarted|Button1Down)$/;
const RELEASED = /^(?:InputEnded|MouseButton[12]Up|TouchEnded|Button1Up)$/;
const MOVED = /^(?:InputChanged|MouseMoved|TouchMoved|Move|RenderStepped|Heartbeat|Stepped|PreRender)$/;

const isInput = (n, e) => {
  const v = e && e.t === 'local_' && n.vars.get(e.b);
  return Boolean(v) && (v.name === 'input' || v.name === 'dragInput') && v.score >= 50;
};

const inside = (list, F) => {
  for (let f = F; f; f = f.parent) if (list.includes(f)) return true;
  return false;
};

/** The handlers of mouse and touch events of the script: { pressed, released, moved } -> functions */
function pointerHandlers(n) {
  if (n.pointer) return n.pointer;
  const found = { pressed: [], released: [], moved: [] };
  for (const f of n.c.funcs) {
    for (const signal of n.signalsOf(f)) {
      if (PRESSED.test(signal)) found.pressed.push(f);
      if (RELEASED.test(signal) || signal === 'Changed') found.released.push(f);
      if (MOVED.test(signal)) found.moved.push(f);
    }
  }
  return n.pointer = found;
}

/**
 * local dragging, dragInput, dragStart, startPosition: set when the button goes down on the title bar, used while the mouse moves.
 * Every variable is recognised by its own role in that dance, so parts of it (a slider, a drag without touch support) work as well.
 */
function dragging(n, v, c) {
  if (!v.captured && !v.udim2) return;
  const handlers = pointerHandlers(n);
  for (const d of v.defs) {
    const e = d.e && unparen(d.e);
    if (!e || d.first) continue;
    if (e.t === 'index' && e.k.v === 'Position') {
      if (isInput(n, e.o)) {
        if (v.uses.some(u => u.r === 'bin' && u.p.op === '-' && u.x === 'r')) c.add('dragStart', 90, ['mouseStart']);
      } else if (v.udim2) c.add('startPosition', 88, ['framePosition', 'originalPosition']);
    } else if (isInput(n, e)) {
      if (v.uses.some(u => u.r === 'bin' && /^[=~]=$/.test(u.p.op))) c.add('dragInput', 90);
    }
  }
  const on = v.defs.filter(d => isTrue(unparen(d.e)) && inside(handlers.pressed, d.F));
  const off = v.defs.filter(d => isFalse(unparen(d.e)) && !d.first && inside(handlers.released, d.F));
  if (!on.length || !off.length) return;
  const reads = v.uses.filter(u => u.r === 'cond' || u.r === 'bin');
  c.add(reads.some(u => inside(handlers.moved, u.F) || movesSomething(n, u.F)) ? 'dragging' : 'isHolding', 84, ['isDragging', 'isPressed']);
}

/**
 * function makeDraggable(handle, frame): listens for the mouse on one parameter and moves the other one (or itself).
 * -> { handle, frame } (records of the parameters), null for other functions
 */
function draggable(n, f) {
  if (f.drag !== undefined) return f.drag;
  f.drag = null;
  const pressed = p => p.uses.some(u => u.r === 'field' && PRESSED.test(u.x) && u.F === f);
  const moved = p => p.uses.some(u => u.r === 'setfield' && u.x.name === 'Position' && u.F !== f);
  const handle = f.params.find(pressed), frame = f.params.find(moved);
  if (!handle || !frame) return null;
  const starts = [...n.vars.values()].some(v => v.role === 'local' && /^(?:dragStart|dragging|startPosition)$/.test(v.name || '') && within(v.F, f));
  if (!starts) {
    f.drag = undefined; // the variables may get their names in the next round
    return null;
  }
  return f.drag = { handle, frame };
}

const within = (f, outer) => {
  for (; f; f = f.parent) if (f === outer) return true;
  return false;
};

const movesSomething = (n, f) => f.acts.some(a => a.k === 'set' && a.node.t === 'index' && /^(?:Position|Size|CFrame)$/.test(a.node.k.v));

module.exports = { instance, created, dragging, draggable };

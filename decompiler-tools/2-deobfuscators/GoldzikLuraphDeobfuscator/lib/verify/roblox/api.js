'use strict';
// Lookup in the Roblox API data (api.json): members of a class including inherited ones.
const { classes } = require('./api.json');

const infos = new Map();
const split = s => (s ? s.split(',') : []);

/** { name, super, members: Map<name, { kind: 'method'|'event'|'property', type, owner }>, ancestors: Set } or undefined. */
function classInfo(name) {
  if (infos.has(name)) return infos.get(name);
  if (!Object.hasOwn(classes, name)) return undefined;
  const [parent, methods, events, properties] = classes[name];
  const base = parent ? classInfo(parent) : undefined;
  const info = { name, super: parent, members: new Map(base ? base.members : []), ancestors: new Set(base ? base.ancestors : []) };
  info.ancestors.add(name);
  for (const m of split(methods)) info.members.set(m, { kind: 'method', owner: name });
  for (const m of split(events)) info.members.set(m, { kind: 'event', owner: name });
  for (const m of split(properties)) {
    const [k, type] = m.split(':');
    info.members.set(k, { kind: 'property', type, owner: name });
  }
  infos.set(name, info);
  return info;
}

let everything = null;
/** Member of any class: what a name most likely means on an instance whose class is not known. */
function anyMember(name) {
  if (!everything) {
    everything = new Map();
    const votes = new Map();
    for (const c of Object.keys(classes)) {
      const [, methods, events, properties] = classes[c];
      const vote = (k, kind, type) => {
        if (!votes.has(k)) votes.set(k, new Map());
        const key = `${kind}:${type || ''}`;
        votes.get(k).set(key, (votes.get(k).get(key) || 0) + 1);
      };
      split(methods).forEach(k => vote(k, 'method'));
      split(events).forEach(k => vote(k, 'event'));
      split(properties).forEach(p => vote(p.split(':')[0], 'property', p.split(':')[1]));
    }
    for (const [k, v] of votes) {
      const [kind, type] = [...v].sort((a, b) => b[1] - a[1])[0][0].split(':');
      everything.set(k, { kind, type });
    }
  }
  return everything.get(name);
}

const isA = (className, ancestor) => {
  const info = classInfo(className);
  return info !== undefined && (info.ancestors.has(ancestor) || (ancestor === 'Instance' && className !== ''));
};

module.exports = { classInfo, anyMember, isA };

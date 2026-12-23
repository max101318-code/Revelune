'use strict';
// Things that scripts for Roblox do again and again (noclip, anti AFK, server hop, saving a config), recognised by the calls and properties involved.
//
//   feature(n, f) -> { name, s, alt } or null           connected(n, f) -> name for the connection of the event handler f, or null
const { own } = require('./known');
const { str, REQUEST } = require('./describe');
const { unparen, isFalse, fieldOf } = require('./nodes');

const RAYS = /^(?:Raycast|FindPartOnRay|FindPartOnRayWithIgnoreList|FindPartOnRayWithWhitelist|GetPartsObscuringTarget)$/;

// What the function itself contains, looked up once: names of methods and global functions called, properties set, texts, keys of tables.
function facts(n, f) {
  if (f.facts) return f.facts;
  const r = { methods: new Map(), calls: new Map(), sets: [], texts: [], keys: new Set(), size: 0 };
  const { stats, exprs } = own(f);
  r.size = stats.length;
  const add = (map, name, e) => map.set(name, [...(map.get(name) || []), e]);
  for (const e of exprs) {
    if (e.t === 'method') add(r.methods, e.name, e);
    else if (e.t === 'call') add(r.calls, n.called(e.f), e);
    else if (e.t === 'str') r.texts.push(e.v);
    else if (e.t === 'table') for (const it of e.it) if (it.k && it.k.t === 'str') r.keys.add(it.k.v);
  }
  for (const s of stats) if (s.t === 'assign') s.l.forEach((l, i) => fieldOf(l) && r.sets.push([fieldOf(l), s.r[i]]));
  return f.facts = r;
}

const says = (x, re) => x.texts.some(t => re.test(t));
const as = (name, s, ...alt) => ({ name, s, alt });

// for _, part in character:GetDescendants() do part.CanCollide = false end
const noclip = (n, f, x) => x.size <= 14 && f.looped && x.sets.length === x.sets.filter(([k, e]) => k === 'CanCollide' && isFalse(unparen(e))).length
  && x.sets.length ? as('noclip', 76, 'disableCollisions') : null;

const jumps = (n, f, x) => (x.methods.get('ChangeState') || []).some(e => n.global(e.a[0]) === 'Enum.HumanoidStateType.Jumping') && x.size <= 6 ? as('jump', 66) : null;

// Is something in the way between two points?
function sees(n, f, x) {
  if (![...x.methods.keys()].some(m => RAYS.test(m)) || !f.rets.some(r => r.length)) return null;
  const tests = f.rets.filter(r => r.length).every(([e]) => /^(?:true|false|bin|un)$/.test(unparen(e).t) || (unparen(e).t === 'method' && unparen(e).name === 'IsDescendantOf'));
  return tests ? as('isVisible', 78, 'canSee', 'hasLineOfSight') : null;
}

function servers(n, f, x) {
  const teleports = [...(x.methods.get('TeleportToPlaceInstance') || []), ...(x.methods.get('Teleport') || []), ...(x.methods.get('TeleportAsync') || [])];
  const lists = says(x, /games\.roblox\.com\/v1\/games\/|\/servers\/Public/i);
  if (lists) return teleports.length ? as('serverHop', 80, 'hopServer') : as('getServers', 76, 'fetchServers');
  if (x.size > 5 || !teleports.some(e => n.global(e.a[0]) === 'game.PlaceId')) return null;
  return teleports.some(e => e.name !== 'TeleportToPlaceInstance' || n.global(e.a[1]) === 'game.JobId') ? as('rejoin', 74, 'rejoinServer') : null;
}

function files(n, f, x) {
  const encodes = x.methods.has('JSONEncode'), decodes = x.methods.has('JSONDecode');
  if (x.calls.has('writefile') && encodes && !decodes) return as('saveConfig', 72, 'saveSettings');
  return x.calls.has('readfile') && decodes && !encodes ? as('loadConfig', 72, 'loadSettings') : null;
}

function webhook(n, f, x) {
  const sent = [...x.calls.keys()].some(p => REQUEST.test(p)) || x.methods.has('PostAsync');
  if (!sent && !x.methods.has('RequestAsync')) return null;
  return x.keys.has('embeds') || says(x, /discord(?:app)?\.com\/api\/webhooks/) ? as('sendWebhook', 78, 'sendDiscordMessage') : null;
}

function tweens(n, f, x) {
  const [make] = (x.methods.get('Create') || []).filter(e => e.a.length === 3);
  if (!make || !x.methods.has('Play') || x.size > 14) return null;
  const goal = unparen(make.a[2]);
  if (f.params.some(p => goal.t === 'local_' && goal.b === p.b)) return as('tween', 74, 'playTween', 'animate');
  return goal.t === 'table' && f.params.length && goal.it.some(i => i.k && i.k.v === 'CFrame') ? as('tweenTo', 72, 'moveTo') : null;
}

function counts(n, f, x) {
  const down = f.node.body.concat(own(f).stats).find(s => s.t === 'fornum' && s.c && (s.c.v === -1 || (s.c.t === 'un' && s.c.op === '-' && s.c.e.v === 1)));
  const waits = [...(x.calls.get('task.wait') || []), ...(x.calls.get('wait') || [])];
  return down && waits.some(e => e.a[0] && e.a[0].v === 1) && x.size <= 10 ? as('countdown', 72) : null;
}

const sounds = (n, f, x) => x.methods.has('Play') && x.size <= 14
  && ((x.calls.get('Instance.new') || []).some(e => str(e.a[0]) === 'Sound') || x.sets.some(([k]) => k === 'SoundId')) ? as('playSound', 76) : null;

const flies = (n, f, x) => {
  const made = (x.calls.get('Instance.new') || []).map(e => str(e.a[0]));
  return made.some(c => /^(?:BodyVelocity|LinearVelocity)$/.test(c)) && made.some(c => /^(?:BodyGyro|AlignOrientation)$/.test(c)) ? as('startFlying', 74, 'fly', 'enableFly') : null;
};

const RULES = [noclip, jumps, sees, servers, webhook, files, tweens, counts, sounds, flies];

function feature(n, f) {
  if (!n.roblox || f === n.c.main) return null;
  if (f.feature !== undefined) return f.feature;
  f.feature = null;
  const x = facts(n, f);
  for (const rule of RULES) {
    const r = rule(n, f, x);
    if (r) return f.feature = r;
  }
  return null;
}

/** RunService.Stepped:Connect(<noclip>) is the noclipConnection, player.Idled:Connect(...) the antiAfkConnection */
function connected(n, f) {
  const [signal] = n.signalsOf(f), what = feature(n, f);
  if (signal === 'JumpRequest') return 'infiniteJump';
  if (signal === 'Idled') return 'antiAfk';
  return what && what.name === 'noclip' ? 'noclip' : null;
}

module.exports = { feature, connected };

'use strict';
/*
 * Which host was a program written for? The loader only finds a host that can start the script, and an older VM without syntax of its own
 * starts everywhere. The names the program itself reads tell the hosts apart: each of these exists in one of them only. When none of them
 * occurs, the library functions do: debug.getinfo does not exist on Roblox.
 */
const { functionsOf, blocksOf, walkBlock, walkExpr } = require('../ir/ir');
const { eachNode } = require('../rt/analysis');
const RT = require('../rt/runtime');
const { rootOf } = require('../dec/globals');

// in the order in which they are tried
const PROFILES = ['roblox', 'luajit', 'fivem', 'lua54', 'lua51'];

const NAMES = {
  roblox: `game workspace script plugin shared task typeof Enum Instance Vector2 Vector3 CFrame Color3 BrickColor UDim UDim2 Rect Ray Region3 NumberRange
    NumberSequence ColorSequence TweenInfo Random DateTime RaycastParams OverlapParams Font bit32 getgenv getrenv getgc gethui syn hookfunction
    hookmetamethod newcclosure getrawmetatable setreadonly identifyexecutor getexecutorname firesignal fireclickdetector firetouchinterest Drawing
    setclipboard writefile isfolder makefolder queue_on_teleport`,
  fivem: `Citizen CreateThread SetTimeout RegisterNetEvent RegisterServerEvent AddEventHandler TriggerEvent TriggerServerEvent TriggerClientEvent
    RegisterNUICallback SendNUIMessage SetNuiFocus RegisterCommand GetCurrentResourceName LoadResourceFile exports PlayerPedId GetPlayerPed
    GetEntityCoords GetHashKey GetPlayerServerId GetPlayerIdentifiers GetPlayerIdentifierByType PerformHttpRequest IsControlJustPressed vRP ESX QBCore`,
  // script hosts of Counter-Strike
  luajit: `ui client entity globals renderer plist cvar database panorama materialsystem vtable_bind vtable_thunk vtable_entry bit jit ffi
    events utils render common network files rage esp`,
};
const HOSTS = Object.entries(NAMES).map(([host, text]) => [host, new Set(text.split(/\s+/))]);
const ENOUGH = 2; // one name alone may as well be a variable the author forgot to declare

/** How many of these library functions ('debug.getinfo') each host does not have. Functions that no host has do not count. */
function lacking(hosts, functions) {
  const libraries = hosts.map(host => RT.mkGlobals(host));
  const has = (globals, name) => {
    const [library, member] = name.split('.');
    return globals[library] instanceof RT.LuaTable && globals[library].get(member) !== undefined;
  };
  const known = [...functions].filter(name => libraries.some(globals => has(globals, name)));
  return new Map(hosts.map((host, i) => [host, known.filter(name => !has(libraries[i], name)).length]));
}

/** What the global `name` and, if there is one, the field `key` of it say about the host. */
function note(names, name, key) {
  const [root, member = key] = name.split('.');
  names.add(rootOf(root));
  if (typeof member === 'string') names.add(`${root}.${member}`);
}

/** Names a program (IR) reads without ever assigning them, also with a field: `debug` and `debug.getinfo`. */
function namesOfProgram(program) {
  const read = new Set(), assigned = new Set();
  for (const f of functionsOf(program)) {
    for (const b of blocksOf(f)) {
      const holds = new Map(); // register -> global that this block loaded into it
      let previous = null;     // statements are visited before the expressions they evaluate
      const stmt = s => {
        if (previous && previous.t === 'set' && previous.d.t === 'reg') holds.set(previous.d.i, previous.e.t === 'global' ? previous.e.v : null);
        previous = s;
        if (s.t === 'set' && s.d.t === 'global') assigned.add(rootOf(s.d.v));
      };
      const expr = e => walkExpr(e, x => {
        if (x.t === 'global') note(read, x.v);
        if (x.t !== 'index' || x.k.t !== 'str') return;
        const library = x.o.t === 'reg' ? holds.get(x.o.i) : x.o.t === 'global' && x.o.v;
        if (library) note(read, library, x.k.v);
      });
      walkBlock(b, { expr, stmt });
    }
    if (f.tree) nativeNames(f.tree.body, read, assigned);
  }
  return difference(read, assigned);
}

function nativeNames(node, read, assigned) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const x of node) nativeNames(x, read, assigned); return; }
  if (node.t === 'global' && typeof node.v === 'string') note(read, node.v);
  if (node.t === 'index' && node.o.t === 'global' && node.k.t === 'str') note(read, node.o.v, node.k.v);
  if (node.t === 'assign' && node.l) for (const l of node.l) if (l.t === 'global') assigned.add(rootOf(l.v));
  for (const k of Object.keys(node)) nativeNames(node[k], read, assigned);
}

/** The same for the syntax tree of a source text. */
function namesOfSource(ast) {
  const read = new Set(), assigned = new Set();
  for (const f of ast.funcs) {
    eachNode(f, s => { if (s.t === 'assign') for (const l of s.l) if (l.t === 'global') assigned.add(l.v); }, e => {
      if (e.t === 'global') note(read, e.v);
      else if (e.t === 'index' && e.o.t === 'global' && e.k.t === 'str') note(read, e.o.v, e.k.v);
    });
  }
  return difference(read, assigned);
}
const difference = (a, b) => new Set([...a].filter(x => !b.has(rootOf(x))));

/** Does the program (IR) name this global, or could it look for it with a text, as in getfenv()[name]? */
function asksFor(program, name) {
  let found = false;
  const look = e => { if ((e.t === 'str' && e.v === name) || (e.t === 'global' && rootOf(e.v) === name)) found = true; };
  const tree = node => {
    if (!node || typeof node !== 'object' || found) return;
    look(node);
    Object.values(node).forEach(tree);
  };
  for (const f of functionsOf(program)) {
    for (const b of blocksOf(f)) walkBlock(b, { expr: e => walkExpr(e, look) });
    if (f.tree) tree(f.tree.body);
  }
  return found;
}

/**
 * @param {Set<string>} names what the program reads
 * @param {string} loaded the host that could start it, used unless the names clearly speak for another one
 */
function hostOf(names, loaded) {
  const score = ([, own]) => [...names].filter(n => own.has(n)).length;
  const scores = new Map(HOSTS.map(h => [h[0], score(h)]));
  if (scores.get(loaded)) return loaded;
  const [best, points] = [...scores].reduce((a, b) => (b[1] > a[1] ? b : a));
  if (points >= ENOUGH) return best;
  const missing = lacking(PROFILES, [...names].filter(n => n.includes('.'))), fewest = Math.min(...missing.values());
  return missing.get(loaded) === fewest ? loaded : PROFILES.find(host => missing.get(host) === fewest);
}

module.exports = { PROFILES, hostOf, namesOfProgram, namesOfSource, asksFor, lacking };

'use strict';
// Lua API of the game bots for Tibia (HUD, Game, Creature, Map, Player, Timer, HotkeyManager), as far as it helps to name variables.
const { words, camel, cap, glue } = require('./words');

const str = e => (e && e.t === 'str' ? e.v : null);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const XYZ = ['x', 'y', 'z'];

const RESULTS = {
  'Player.getName': 'playerName', 'Player.getId': 'playerId', 'Player.getTargetId': 'targetId', 'Player.getLevel': 'level', 'Player.getExperience': 'experience',
  'Player.getHealthPercent': 'healthPercent', 'Player.getManaPercent': 'manaPercent', 'Client.getGameWindowDimensions': 'windowDimensions',
  'Client.getServerLatency': 'latency', 'Client.getVersion': 'clientVersion', 'Engine.getBotVersion': 'botVersion', 'Engine.getScriptsDirectory': 'scriptsDirectory',
  'Game.getItemCount': 'itemCount', 'Map.getCameraPosition': 'cameraPosition', 'Map.getThings': 'things', 'Map.getTiles': 'tiles', 'Map.canWalk': 'canWalk',
  'Client.isConnected': 'isConnected', 'Game.getInventoryItems': 'inventoryItems',
};

const ARGS = {
  'Game.talk': ['text', 'talkType'], 'Game.talkPrivate': ['text', 'playerName'], 'Game.useItem': ['itemId'], 'Game.useItemFromGround': XYZ, 'Game.useItemOnGround': ['itemId', ...XYZ],
  'Game.useItemWithCreature': ['itemId', 'creatureId'], 'Game.getItemCount': ['itemId', 'tier'], 'Game.registerEvent': ['eventType', 'callback'],
  'Game.modalWindowAnswer': ['windowId', 'buttonId', 'choiceId'], 'Game.walk': ['direction'], 'Map.goTo': XYZ, 'Map.canWalk': XYZ, 'Map.getThings': XYZ, 'Map.lookAt': XYZ,
  'Map.moveCreatureToGround': ['fromX', 'fromY', 'fromZ', 'toX', 'toY', 'toZ'], 'Map.getPlayerOnScreen': ['playerName'], 'Creature.new': ['creatureId'], 'HUD.new': ['x', 'y', 'content'],
  'Timer.new': ['name', 'callback', 'interval'], 'Npc.buy': ['itemId', 'amount'], 'Npc.sell': ['itemId', 'amount'], 'Sound.play': ['soundPath', 'isLooping'],
  'Client.showMessage': ['message'], 'HotkeyManager.parseKeyCombination': ['keyCombination'], 'Engine.enableCaveBot': ['isEnabled'], 'Engine.enableHealing': ['isEnabled'],
  'Engine.enableTargeting': ['isEnabled'], 'Engine.loadScript': ['scriptName'], 'Spells.groupIsInCooldown': ['spellGroup'], 'Container.new': ['containerIndex'],
};
const METHOD_ARGS = { setPos: ['x', 'y'], setColor: ['r', 'g', 'b'], setText: ['text'], setFontSize: ['fontSize'], setItemId: ['itemId'], setCallback: ['callback'], setOpacity: ['opacity'] };

// Parameters of the functions given to Game.registerEvent(Game.Events.X, ...)
const EVENTS = {
  TALK: ['authorName', 'authorLevel', 'talkType', ...XYZ, 'text'], TEXT_MESSAGE: ['messageData'], HOTKEY_SHORTCUT_PRESS: ['key', 'modifier'], MODAL_WINDOW: ['windowData'],
  HUD_CLICK: ['hudId'], HUD_DRAG: ['hudId', 'x', 'y'], CUSTOM_MODAL_WINDOW_BUTTON_CLICK: ['buttonIndex', 'choiceIndex'], CHANGE_CONTAINER: ['containerId'],
};

const eventOf = (n, call) => (/^Game\.Events\.(\w+)$/.exec(call.a[0] ? n.global(call.a[0]) : '') || [])[1];

/** { n, s, k, alt } for the i-th result of a call, undefined when this host knows nothing about the function. */
function result(n, D, path, call, i, depth) {
  const a = call.a;
  if (path === 'HotkeyManager.parseKeyCombination') { // settings.START_STOP_KEY: startStopKey
    const field = a[0] && a[0].t === 'index' && str(a[0].k), name = field && camel(field.replace(/_?(?:hot)?key$/i, ''));
    const plain = ['success', 'modifier', 'key'][i], long = name && [`is${cap(name)}KeyValid`, `${name}Modifier`, `${name}Key`][i];
    return plain ? D(plain, 82, 'any', long ? [long] : null) : null;
  }
  if (path === 'HUD.new') {
    if (i) return null;
    const x = a[2], d = x && n.describe(x, 0, depth + 1);
    const icon = x && (x.t === 'num' || (d && d.n && /(?:^id|Id|[iI]con)$/.test(d.n))), text = x && (x.t === 'str' || (d && d.k === 'string'));
    return D(icon ? 'iconHud' : text ? 'textHud' : 'hud', 78, 'table', ['hud']);
  }
  if (path === 'Timer.new' || path === 'Timer') return i ? null : D(str(a[0]) && camel(str(a[0])) ? glue(camel(str(a[0])), 'Timer') : 'timer', 76, 'table', ['timer']);
  return undefined;
}

/** Parameter names of a function that is argument i of a call. */
function params(n, path, call) {
  const event = path === 'Game.registerEvent' && eventOf(n, call);
  return event && has(EVENTS, event) ? EVENTS[event] : null;
}

/** Name of a function by the call that gets it, with the score. */
function handler(n, path, call) {
  if (path === 'Game.registerEvent') return eventOf(n, call) ? ['on' + cap(camel(eventOf(n, call).toLowerCase())), 76] : null;
  if ((path === 'Timer.new' || path === 'Timer') && str(call.a[0]) && words(str(call.a[0])).length > 1) return [camel(str(call.a[0])), 76];
  return null;
}

module.exports = { RESULTS, ARGS, METHOD_ARGS, result, params, handler };

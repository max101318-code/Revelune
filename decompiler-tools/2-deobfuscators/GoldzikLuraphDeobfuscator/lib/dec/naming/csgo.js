'use strict';
/*
 * Lua API of the script hosts for Counter-Strike: Global Offensive (LuaJIT: ui, client, entity, renderer, globals, plist, cvar, ffi),
 * as far as it helps to name variables. The functions get the describer (n), the call and the number of the result they are asked for.
 */
const { words, camel, cap, plural, glue } = require('./words');

const str = e => (e && e.t === 'str' ? e.v : null);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const XYZ = ['x', 'y', 'z'], RGBA = ['r', 'g', 'b', 'a'];

const RESULTS = {
  'client.screen_size': ['screenWidth', 'screenHeight'], 'client.eye_position': ['eyeX', 'eyeY', 'eyeZ'], 'client.camera_angles': ['pitch', 'yaw'],
  'client.camera_position': ['cameraX', 'cameraY', 'cameraZ'], 'client.current_threat': 'threat', 'client.latency': 'latency', 'client.real_latency': 'latency',
  'client.system_time': ['hours', 'minutes', 'seconds', 'milliseconds'], 'client.unix_time': 'timestamp', 'client.timestamp': 'timestamp',
  'client.trace_line': ['fraction', 'hitEntity'], 'client.trace_bullet': ['hitEntity', 'damage'], 'client.scale_damage': 'damage', 'client.visible': 'isVisible',
  'client.key_state': 'isPressed', 'client.random_int': 'randomNumber', 'client.random_float': 'randomNumber', 'client.find_signature': 'signature',
  'client.get_cvar': '$1', 'client.get_model_name': 'modelName', 'client.get_cs_player': 'player',
  'entity.get_local_player': 'localPlayer', 'entity.get_game_rules': 'gameRules', 'entity.get_player_resource': 'playerResource', 'entity.get_classname': 'className',
  'entity.get_player_name': 'playerName', 'entity.get_player_weapon': 'weapon', 'entity.get_steam64': 'steamId', 'entity.is_alive': 'isAlive', 'entity.is_enemy': 'isEnemy',
  'entity.is_dormant': 'isDormant', 'entity.get_esp_data': 'espData', 'entity.get_bounding_box': ['x1', 'y1', 'x2', 'y2', 'alpha'],
  'globals.realtime': 'realtime', 'globals.curtime': 'curtime', 'globals.frametime': 'frametime', 'globals.absoluteframetime': 'frametime', 'globals.framecount': 'framecount',
  'globals.tickcount': 'tickcount', 'globals.tickinterval': 'tickinterval', 'globals.maxplayers': 'maxPlayers', 'globals.mapname': 'mapName',
  'globals.chokedcommands': 'chokedCommands', 'globals.lastoutgoingcommand': 'lastOutgoingCommand',
  'ui.mouse_position': ['mouseX', 'mouseY'], 'ui.menu_position': ['menuX', 'menuY'], 'ui.menu_size': ['menuWidth', 'menuHeight'], 'ui.is_menu_open': 'isMenuOpen',
  'ui.name': 'elementName', 'ui.type': 'elementType', 'renderer.measure_text': ['textWidth', 'textHeight'], 'renderer.world_to_screen': ['screenX', 'screenY'],
  'renderer.load_svg': 'icon', 'renderer.load_png': 'image', 'renderer.load_jpg': 'image', 'renderer.load_rgba': 'texture', 'renderer.load_texture': 'texture',
  'json.parse': 'data', 'json.stringify': 'json', 'base64.encode': 'encoded', 'base64.decode': 'decoded', 'clipboard.get': 'clipboardText',
  'panorama.open': 'panoramaApi', 'materialsystem.find_material': 'material', 'materialsystem.get_model_materials': 'materials', 'csgo_weapons': 'weaponInfo',
  'ffi.sizeof': 'size', 'ffi.string': 'text', 'ffi.metatype': 'metatype',
};

const ARGS = {
  'renderer.text': [...'xyrgba', 'flags', 'maxWidth', 'text'], 'renderer.rectangle': ['x', 'y', 'width', 'height', ...RGBA], 'renderer.line': ['x1', 'y1', 'x2', 'y2', ...RGBA],
  'renderer.gradient': ['x', 'y', 'width', 'height', ...RGBA, 'r2', 'g2', 'b2', 'a2', 'isHorizontal'], 'renderer.blur': ['x', 'y', 'width', 'height'],
  'renderer.circle': [...'xyrgba', 'radius', 'startDegrees', 'percentage'], 'renderer.circle_outline': [...'xyrgba', 'radius', 'startDegrees', 'percentage', 'thickness'],
  'renderer.triangle': ['x1', 'y1', 'x2', 'y2', 'x3', 'y3', ...RGBA], 'renderer.texture': ['texture', 'x', 'y', 'width', 'height', ...RGBA, 'mode'],
  'renderer.indicator': [...RGBA, 'text'], 'renderer.measure_text': ['flags', 'text'], 'renderer.world_to_screen': XYZ, 'renderer.load_svg': ['contents', 'width', 'height'],
  'client.color_log': ['r', 'g', 'b', 'text'], 'client.log': ['text'], 'client.error_log': ['text'], 'client.exec': ['command'], 'client.delay_call': ['delay', 'callback'],
  'client.set_event_callback': ['eventName', 'callback'], 'client.unset_event_callback': ['eventName', 'callback'], 'client.fire_event': ['eventName'],
  'client.trace_line': ['skipEntity', 'x1', 'y1', 'z1', 'x2', 'y2', 'z2'], 'client.trace_bullet': ['player', 'x1', 'y1', 'z1', 'x2', 'y2', 'z2'], 'client.visible': XYZ,
  'client.scale_damage': ['player', 'hitgroup', 'damage'], 'client.set_clan_tag': ['clanTag'], 'client.key_state': ['keyCode'], 'client.userid_to_entindex': ['userId'],
  'client.create_interface': ['moduleName', 'interfaceName'], 'client.find_signature': ['moduleName', 'pattern'], 'client.random_int': ['minimum', 'maximum'],
  'client.draw_hitboxes': ['player', 'duration', 'hitbox', ...RGBA], 'client.camera_angles': ['pitch', 'yaw'],
  'ui.set': ['element', 'value'], 'ui.get': ['element'], 'ui.set_visible': ['element', 'isVisible'], 'ui.set_callback': ['element', 'callback'], 'ui.update': ['element', 'items'],
  'ui.reference': ['tab', 'container', 'name'], 'database.read': ['key'], 'database.write': ['key', 'data'], 'plist.set': ['player', 'field', 'value'], 'plist.get': ['player', 'field'],
  'json.parse': ['json'], 'json.stringify': ['data'], 'base64.encode': ['text'], 'base64.decode': ['encoded'], 'clipboard.set': ['text'], 'http.get': ['url'], 'http.post': ['url'],
  'ffi.cast': ['ctype'], 'ffi.new': ['ctype'], 'ffi.typeof': ['ctype'], 'ffi.cdef': ['declaration'], 'ffi.copy': ['target', 'source', 'size'], vtable_bind: ['moduleName', 'interfaceName', 'index', 'signature'],
  vtable_thunk: ['index', 'signature'],
};
for (const kind of ['checkbox', 'slider', 'combobox', 'multiselect', 'hotkey', 'button', 'color_picker', 'textbox', 'listbox', 'label']) ARGS[`ui.new_${kind}`] = ['tab', 'container', 'name'];

// Parameters of the functions given to client.set_event_callback; everything else gets the fields of a game event.
const EVENTS = {
  setup_command: ['cmd'], run_command: ['cmd'], predict_command: ['cmd'], finish_command: ['cmd'], string_cmd: ['cmd'], override_view: ['view'], console_input: ['text'],
  indicator: ['indicator'], paint: ['ctx'], paint_ui: ['ctx'], pre_render: ['ctx'], shutdown: [], net_update_start: [], net_update_end: [],
};
const CALLBACKS = { 'client.register_esp_flag': ['player'], 'ui.set_callback': ['element'], 'http.get': ['success', 'response'], 'http.post': ['success', 'response'], 'http.request': ['success', 'response'] };

// ---- menu elements ------------------------------------------------------------------------------------------------------

// Noun that tells what a second element with the same title is: "Double tap" -> doubleTap, doubleTapKey
const NOUNS = { hotkey: 'Key', color_picker: 'Color', button: 'Button', label: 'Label', listbox: 'List', list: 'List', textbox: 'Textbox', input: 'Textbox' };
const ELEMENT_METHOD = /^(?:checkbox|slider|combobox|combo|multiselect|selectable|button|hotkey|color_picker|label|listbox|list|textbox|input|switch)$/;
// Elements whose second value is a number, not a key.
const WITH_OFFSET = /^(?:pitch|yaw|yaw jitter|body yaw|jitter|roll)$/i;

// Title without color codes: "\aFF0000FFMain" -> "Main"
const plainTitle = text => text.replace(/\x07[0-9A-Fa-f]{6,8}|\x07[A-Z][a-z]+\b/g, ' ').replace(/[^\x20-\x7e]+/g, ' ').trim();

// The constant text of a title: prefix .. "Yaw left" -> "Yaw left"
function titleOf(e) {
  while (e && (e.t === 'paren' || (e.t === 'bin' && e.op === '..'))) e = e.t === 'paren' ? e.e : str(e.r) && camel(plainTitle(str(e.r))) ? e.r : e.l;
  const text = str(e) && plainTitle(str(e));
  return text && camel(text.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')) ? text.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').trim() : null;
}

function elementName(kind, title) {
  const name = title && camel(title), noun = NOUNS[kind];
  if (!name) return noun ? noun[0].toLowerCase() + noun.slice(1) : camel(kind);
  return noun && !new RegExp(`(?:${noun}|bind)$`, 'i').test(name) ? glue(name, noun) : name;
}

// How many variables take the results of a call.
function resultCount(n, call) {
  const v = n.c.valueOf.get(call), d = v && v.defs.find(x => x.e === call);
  if (!d) return 1;
  const targets = d.s.t === 'local' ? d.s.vs : d.s.l;
  return targets ? targets.length - (d.s.r.length || 1) + 1 : 1;
}

// ui.get(x): the value has the name of the element
function elementValue(n, D, call, i, depth) {
  const d = n.describe(call.a[0], 0, depth + 1), count = resultCount(n, call);
  const known = d && d.n && d.s >= 40 && !/^(?:element|value|reference)$/.test(d.n);
  const name = known ? d.n.replace(/(?:Ref|Reference|Element|Picker|Slider|Checkbox|Combobox)$/, '') || d.n : null;
  if (count >= 3 || i > 1) {
    const prefix = known && name.replace(/Color$/, '');
    return RGBA[i] ? D(RGBA[i], 84, 'number', prefix && prefix.length <= 16 ? [prefix + RGBA[i].toUpperCase()] : null) : null;
  }
  if (count === 2 || i) return i ? D('keyMode', 60, 'any') : D(name || 'isActive', 60, 'boolean');
  return known ? D(name, 72, d.k, [name + 'Value']) : D(null, 0, 'any');
}

// ---- network properties -----------------------------------------------------------------------------------------------------

const PROPS = { m_ArmorValue: 'armor', m_iTeamNum: 'team', m_iClip1: 'clip', m_flSimulationTime: 'simulationTime', m_fFlags: 'flags', m_angEyeAngles: 'eyeAngles', m_vecViewOffset: 'viewOffset',
  'm_vecViewOffset[2]': 'viewOffsetZ', 'm_angEyeAngles[0]': 'pitch', 'm_angEyeAngles[1]': 'yaw' };

// m_flDuckAmount -> duckAmount, m_vecVelocity[0] -> velocityX
function propName(prop) {
  if (has(PROPS, prop)) return PROPS[prop];
  const m = /^m_(?:vec|ang|fl|isz|sz|bf|b|h|n|f|i|e|ul|us|uch|clr|p|a)?([A-Z]\w*)(?:\[(\d)\])?$/.exec(prop) || /^m_(\w+)(?:\[(\d)\])?$/.exec(prop);
  if (!m) return camel(prop);
  const name = camel(m[1]);
  return name && m[2] && m[2] < 3 ? name + 'XYZ'[m[2]] : name;
}
const WEAPON_PROP = /Attack|Clip|ItemDefinition|Accuracy|Recoil|Fuse|ThrowTime|Reload|Owner|Zoom|Burst/;

function prop(n, D, call, i) {
  const text = str(call.a[1]), name = text && propName(text);
  if (!name) return D(null, 0, 'any');
  if (resultCount(n, call) >= 2 || i) {
    if (/angles$/i.test(name)) return D(['pitch', 'yaw', 'roll'][i], 80, 'number', [name.replace(/Angles$/i, '') + ['Pitch', 'Yaw', 'Roll'][i]]);
    const axis = XYZ[i];
    if (!axis) return null;
    return /^origin$/i.test(name) ? D(axis, 78, 'number', [name + cap(axis)]) : D(name + cap(axis), 80, 'number');
  }
  return D(name, 82, /^is|^has|^can/.test(name) ? 'boolean' : 'number');
}

// ---- LuaJIT's foreign functions ------------------------------------------------------------------------------------------------

// Functions reached by their place in a table of an engine interface.
const VIRTUAL = {
  'VClientEntityList003:0': 'getNetworkableEntity', 'VClientEntityList003:3': 'getClientEntity', 'VClientEntityList003:4': 'getClientEntityFromHandle',
  'VEngineCvar007:25': 'consoleColorPrint', 'VEngineClient014:12': 'getLocalPlayer', 'VEngineClient014:9': 'getPlayerForUserId', 'VEngineClient014:90': 'isInGame', 'VEngineClient014:108': 'executeCommand',
  'VEngineClient014:114': 'executeClientCommand', 'VGUI_Input005:91': 'isKeyDown', 'VFileSystem017:11': 'addSearchPath', 'VFileSystem017:2': 'openFile', 'VFileSystem017:3': 'closeFile', 'VFileSystem017:0': 'readFile',
  'VFileSystem017:1': 'writeFile', 'VFileSystem017:7': 'getFileSize', 'VMaterialSystem080:84': 'findMaterial', 'VGUI_System010:7': 'getClipboardTextCount', 'VGUI_System010:9': 'setClipboardText', 'VGUI_System010:11': 'getClipboardText',
};

// "VClientEntityList003" -> clientEntityList
const interfaceName = text => camel(text.replace(/^V(?=[A-Z][a-z])/, '').replace(/_?\d+$/, '').replace(/^VGUI_/, 'vgui '));

// What a C type says about a value of it: "get_client_entity_t" -> getClientEntity, "char[?]" -> buffer
function typeName(type) {
  const text = type.replace(/\b(?:struct|union|enum|const|unsigned|signed)\b/g, ' ').trim();
  if (/^(?:char|u?int8_t|byte)\s*\[/.test(text)) return 'buffer';
  if (/^[A-Za-z_]\w*\s*\**$/.test(text) && !/^(?:void|char|short|int|long|float|double|bool|size_t|u?intptr_t|u?int\d+_t|DWORD|BYTE|BOOL|HANDLE|HWND)\b/.test(text)) {
    return camel(text.replace(/\W+/g, '').replace(/_(?:struct_t|struct|t|fn|ptr)$/, ''));
  }
  return null;
}

function foreign(n, D, path, call, depth) {
  const type = str(call.a[0]);
  if (path === 'ffi.typeof') return D(type && typeName(type) && typeName(type) !== 'buffer' ? glue(typeName(type), 'Type') : 'ctype', 62, 'any');
  const own = type && typeName(type);
  if (own) return D(own, own === 'buffer' ? 60 : 80, /^(?:get|set|is|find|create|call|send|print)[A-Z]/.test(own) ? 'function' : 'any', [own + 'Pointer']);
  const from = path === 'ffi.cast' && n.describe(call.a[1], 0, depth + 1);
  if (from && from.n && from.s >= 45) return D(from.n.replace(/(?:Raw|Ptr|Pointer|Address)$/, '') || from.n, Math.min(from.s - 2, 70), 'any', [from.n + 'Pointer']);
  return D(path === 'ffi.cast' ? 'pointer' : 'cdata', 40, 'any');
}

// ---- everything about one call ----------------------------------------------------------------------------------------------------

/** { n, s, k, alt } for the i-th result of a call, undefined when this host knows nothing about the function. */
function result(n, D, path, call, i, depth) {
  const a = call.a;
  if (path === 'ui.get') return elementValue(n, D, call, i, depth);
  if (path === 'entity.get_prop') return prop(n, D, call, i);
  if (path === 'ui.reference' || path === 'ui.find') {
    const title = titleOf(a[a.length - 1]), name = title && camel(title);
    if (!name) return D(i ? 'elementKey' : 'element', 50, 'any');
    if (i) return D(name + (i === 1 ? WITH_OFFSET.test(title) ? 'Offset' : 'Key' : i === 2 ? 'Value' : 'Extra'), 84, 'any', [name + 'Value']);
    return words(title).length > 1 ? D(name, 84, 'any', [name + 'Ref']) : D(name + 'Ref', 84, 'any');
  }
  const kind = /^(?:ui\.new_|pui\.)(\w+)$/.exec(path);
  if (kind && ELEMENT_METHOD.test(kind[1])) return i ? null : D(elementName(kind[1], titleOf(a[2])), titleOf(a[2]) ? 84 : 50, 'any', titleOf(a[2]) ? [glue(camel(titleOf(a[2])), cap(camel(kind[1])))] : null);
  if (path === 'pui.group' || path === 'ui.create') {
    const title = titleOf(a[a.length - 1]);
    return i ? null : D(title ? glue(camel(title), 'Group') : 'group', 72, 'any', ['group']);
  }
  if (path === 'entity.get_players') return D(a[0] && a[0].t === 'true' ? 'enemies' : 'players', 84, 'table');
  if (path === 'entity.get_all') return D(str(a[0]) ? plural(camel(str(a[0]).replace(/^C(?:CS)?(?=[A-Z])/, ''))) : 'entities', 78, 'table');
  if (path === 'entity.get_origin' || path === 'entity.hitbox_position') {
    const of = n.describe(a[0], 0, depth + 1), what = path === 'entity.get_origin' ? 'origin' : 'hitbox';
    return i < 3 ? D(XYZ[i], 78, 'number', [what + XYZ[i].toUpperCase(), of && of.n && of.s >= 45 && of.n.length <= 12 ? of.n + XYZ[i].toUpperCase() : null].filter(Boolean)) : null;
  }
  if (path === 'client.userid_to_entindex') {
    const field = a[0] && a[0].t === 'index' && str(a[0].k);
    if (!field) return D('player', 58, 'number', ['entindex']);
    const event = a[0].o.t === 'local_' && n.vars.get(a[0].o.b);
    const killed = field === 'userid' && event && event.uses.some(u => u.r === 'field' && u.x === 'attacker');
    return D(field === 'userid' ? killed ? 'victim' : 'player' : camel(field), 84, 'number', ['entindex']);
  }
  if (path === 'client.create_interface') return D(str(a[1]) ? interfaceName(str(a[1])) : 'interface', 74, 'any', str(a[1]) ? [interfaceName(str(a[1])) + 'Pointer'] : null);
  if (path === 'vtable_bind' && str(a[1])) {
    const known = a[2] && a[2].t === 'num' && VIRTUAL[`${str(a[1])}:${a[2].v}`];
    return D(known || interfaceName(str(a[1])) + 'Function', known ? 84 : 50, 'function');
  }
  if (path === 'database.read') return D(str(a[0]) ? camel(str(a[0]).split(/[/:.]/).pop()) || 'savedData' : 'savedData', 66, 'any', ['savedData']);
  if (path === 'plist.get') return D(str(a[1]) ? camel(str(a[1])) : null, 74, 'any');
  if (path === 'ffi.typeof' || path === 'ffi.cast' || path === 'ffi.new') return i ? null : foreign(n, D, path, call, depth);
  if (path === 'ffi.load') return D(str(a[0]) ? camel(str(a[0]).replace(/\.dll$/i, '')) : 'library', 76, 'table');
  if (path === 'vector') { // vector(entity.get_origin(player)), vector(x, y, z)
    const d = a.length === 1 && a[0].t === 'call' ? result(n, D, n.global(a[0].f), a[0], 0, depth) : null;
    const long = d && d.alt && d.alt[0] && /[XYZ]$/.test(d.alt[0]) ? d.alt[0].slice(0, -1) : d && /[a-z]X$/.test(d.n || '') ? d.n.slice(0, -1) : null;
    return D(long || 'position', long ? 76 : 46, 'vector', ['position']);
  }
  return undefined;
}

/** Elements made by methods: group:checkbox("Title") */
function method(n, D, call, i) {
  if (i || !ELEMENT_METHOD.test(call.name)) return undefined;
  const title = titleOf(call.a[0]), name = title && elementName(call.name, title);
  return name ? D(name, 82, 'any', [glue(camel(title), cap(camel(call.name)))]) : undefined;
}

/** Name for the i-th argument of a call, beyond the table above. */
function argument(path, call, i) {
  if (call.t === 'method') return call.name === 'depend' ? 'condition' : undefined; // element:depend({ menu.tab, "Main" })
  if (i === 0 && path.startsWith('entity.')) {
    if (!/^entity\.(?:get_prop|set_prop)$/.test(path)) return /classname|origin|dormant/.test(path) ? 'entity' : 'player';
    const name = str(call.a[1]) || '';
    return WEAPON_PROP.test(name) && !/m_flNextAttack$/.test(name) ? 'weapon' : name ? 'player' : 'entity';
  }
  if (/^entity\.(?:get|set)_prop$/.test(path)) return ['', 'propName', path.endsWith('set_prop') ? 'value' : 'index', 'index'][i];
  return has(ARGS, path) ? ARGS[path][i] : undefined;
}

/** Parameter names of a function that is argument i of a call. */
function params(n, path, call, i, f) {
  if (path === 'client.set_event_callback' || path === 'client.unset_event_callback') {
    const event = str(call.a[0]);
    return event && has(EVENTS, event) ? EVENTS[event] : f.params.length === 1 ? ['event'] : null;
  }
  if (path === 'client.delay_call') return call.a.slice(2).map(x => { const d = n.describe(x); return d && d.n && d.s >= 45 ? d.n : null; });
  return has(CALLBACKS, path) ? CALLBACKS[path] : null;
}

/** Name of a function by the call that gets it, with the score. */
function handler(n, path, call) {
  if (path === 'client.set_event_callback' || path === 'client.unset_event_callback') return str(call.a[0]) ? ['on' + cap(camel(str(call.a[0]))), 76] : null;
  if (path === 'ui.set_callback') {
    const d = n.describe(call.a[0]);
    return d && d.n && d.s >= 45 ? ['on' + cap(d.n.replace(/(?:Ref|Element)$/, '')) + 'Change', 54] : null;
  }
  if (path === 'ui.new_button') return titleOf(call.a[2]) ? [camel(titleOf(call.a[2])), 76] : null;
  return null;
}

// Aliases of the host's functions keep the library in front: local ui_get = ui.get
const ALIAS = /^(ui|client|entity|renderer|globals|plist|database|materialsystem|ffi|bit)\.(\w+)$/;
function alias(path) {
  if (/^cvar\.\w+$/.test(path)) return path.slice(5);
  const m = ALIAS.exec(path);
  return m ? camel(`${m[1]}_${m[2]}`) : null;
}

module.exports = { RESULTS, ARGS, result, method, argument, params, handler, alias };

'use strict';
// The Lua standard libraries and a few common modules (LuaSocket, LÖVE, OpenResty), as far as they help to name variables.

const RESULTS = {
  'io.open': ['file', 'err'], 'io.popen': 'process', 'io.read': 'input', 'io.output': 'output', 'io.input': 'input', 'io.tmpfile': 'file',
  'os.time': 'timestamp', 'os.date': 'date', 'os.getenv': '$1', 'os.tmpname': 'tmpName', 'os.rename': ['success', 'err'], 'os.remove': ['success', 'err'],
  'os.difftime': 'elapsed', 'string.find': ['startIndex', 'endIndex'], 'string.match': 'match', 'string.format': 'text', 'string.sub': 'text',
  'string.gsub': ['text', 'count'], 'string.lower': 'text', 'string.upper': 'text', 'string.rep': 'text', 'string.reverse': 'reversed', 'string.char': 'char',
  'string.byte': Array(8).fill('byte'), 'string.len': 'length', 'string.split': 'parts', 'string.pack': 'packed', 'string.unpack': 'value', 'string.gmatch': 'matches',
  'table.concat': 'text', 'table.pack': 'packed', 'table.find': 'index', 'table.remove': 'removed', 'table.clone': 'copy', 'table.create': 'list',
  'table.freeze': 'frozen', 'table.unpack': '', unpack: '', 'math.random': 'randomNumber', 'math.modf': ['whole', 'fraction'], 'math.frexp': ['mantissa', 'exponent'],
  'math.floor': '', 'math.ceil': '', 'math.abs': '', 'math.max': '', 'math.min': '', 'math.clamp': '', 'math.round': '', 'math.sqrt': 'root', 'math.sin': 'sine',
  'math.cos': 'cosine', 'math.atan2': 'angle', 'math.atan': 'angle', 'math.acos': 'angle', 'math.rad': 'radians', 'math.deg': 'degrees', 'math.noise': 'noise',
  'math.sign': 'sign', 'math.exp': 'exponential', 'math.log': 'logarithm', 'math.log10': 'magnitude', 'math.fmod': 'remainder',
  'coroutine.create': 'thread', 'coroutine.wrap': 'resume', 'coroutine.running': 'thread', 'coroutine.status': 'status', 'coroutine.resume': ['success', 'result'],
  'coroutine.yield': '', 'coroutine.isyieldable': 'canYield', 'debug.traceback': 'traceback', 'debug.getinfo': 'info', 'debug.info': 'info',
  'utf8.char': 'char', 'utf8.codepoint': 'codepoint', 'utf8.len': 'length', 'utf8.offset': 'offset', 'buffer.create': 'buf', 'buffer.fromstring': 'buf',
  'buffer.len': 'length', 'buffer.readu8': 'byte', 'buffer.tostring': 'bytes', 'bit32.band': 'bits', 'bit32.bor': 'bits', 'bit32.bxor': 'bits',
  'bit32.rshift': 'bits', 'bit32.lshift': 'bits', 'bit32.bnot': 'bits', 'bit.band': 'bits', 'bit.bor': 'bits', 'bit.bxor': 'bits',
  tostring: '', tonumber: '', type: 'valueType', typeof: 'valueType', select: '', next: 'firstKey', rawget: '', rawlen: 'length', rawequal: 'isSame',
  pcall: ['success', 'result'], xpcall: ['success', 'result'], loadstring: ['chunk', 'err'], load: ['chunk', 'err'], loadfile: ['chunk', 'err'],
  LPH_ENCFUNC: 'encryptedFunction', setmetatable: '', getmetatable: 'metatable', newproxy: 'proxy', getfenv: 'env', collectgarbage: 'memoryUsage', gcinfo: 'memoryUsage',
  // modules
  'socket.tcp': 'client', 'socket.udp': 'socket', 'socket.bind': 'server', 'socket.connect': 'client', 'socket.gettime': 'now', 'socket.select': ['readable', 'writable'],
  'http.request': ['body', 'statusCode', 'headers'], 'https.request': ['body', 'statusCode', 'headers'], 'lfs.attributes': 'attributes', 'lfs.currentdir': 'currentDir',
  'json.decode': 'data', 'json.encode': 'json', 'cjson.decode': 'data', 'cjson.encode': 'json', 'lpeg.match': 'match',
  'love.graphics.newImage': 'image', 'love.graphics.newFont': 'font', 'love.graphics.newQuad': 'quad', 'love.graphics.newCanvas': 'canvas',
  'love.graphics.getWidth': 'width', 'love.graphics.getHeight': 'height', 'love.graphics.getDimensions': ['width', 'height'], 'love.audio.newSource': 'sound',
  'love.timer.getTime': 'now', 'love.timer.getFPS': 'fps', 'love.timer.getDelta': 'dt', 'love.mouse.getPosition': ['mouseX', 'mouseY'], 'love.mouse.getX': 'mouseX',
  'love.mouse.getY': 'mouseY', 'love.keyboard.isDown': 'isDown', 'love.filesystem.read': 'contents', 'love.math.random': 'randomNumber', 'love.window.getMode': ['width', 'height'],
  'ngx.req.get_headers': 'headers', 'ngx.req.get_uri_args': 'uriArgs', 'ngx.req.get_post_args': 'postArgs', 'ngx.req.get_body_data': 'body', 'ngx.now': 'now',
  'redis.call': 'reply',
};

// Methods of strings, files, sockets and userdata from common modules.
const METHODS = {
  lines: 'lines', receive: ['line', 'err'], accept: ['client', 'err'], getsockname: ['ip', 'port'], getpeername: ['ip', 'port'], seek: 'position',
  lower: '', upper: '', sub: '', gsub: '', format: '', rep: '', reverse: 'reversed', byte: Array(8).fill('byte'), find: ['startIndex', 'endIndex'], match: 'match', split: 'parts',
  len: 'length', gmatch: 'matches', getWidth: 'width', getHeight: 'height', getDimensions: ['width', 'height'], getPosition: ['x', 'y'], fetch: 'row', execute: 'cursor',
  connect: ['connected', 'err'], prepare: 'statement', trim: '',
};

const ARGS = {
  assert: ['condition', 'message'], error: ['message', 'level'], print: ['message'], warn: ['message'], tostring: ['value'], tonumber: ['text', 'base'],
  type: ['value'], typeof: ['value'], pairs: ['entries'], ipairs: ['list'], next: ['entries', 'key'], unpack: ['list'], pcall: ['callback'], xpcall: ['callback', 'handler'],
  setmetatable: ['object', 'metatable'], getmetatable: ['object'], rawget: ['object', 'key'], rawset: ['object', 'key', 'value'], select: ['index'],
  require: ['moduleName'], loadstring: ['code'], load: ['code'], dofile: ['path'], loadfile: ['path'], setfenv: ['callback', 'env'], getfenv: ['callback'],
  'string.sub': ['text', 'startIndex', 'endIndex'], 'string.find': ['text', 'pattern', 'startIndex'], 'string.match': ['text', 'pattern'], 'string.gmatch': ['text', 'pattern'],
  'string.gsub': ['text', 'pattern', 'replacement', 'limit'], 'string.format': ['format'], 'string.rep': ['text', 'count', 'separator'], 'string.lower': ['text'],
  'string.upper': ['text'], 'string.len': ['text'], 'string.reverse': ['text'], 'string.byte': ['text', 'index'], 'string.char': ['byte'], 'string.split': ['text', 'separator'],
  'table.insert': ['list'], 'table.remove': ['list', 'index'], 'table.concat': ['parts', 'separator', 'startIndex', 'endIndex'], 'table.sort': ['list', 'compare'],
  'table.unpack': ['list', 'startIndex', 'endIndex'], 'table.find': ['list', 'value'], 'table.clear': ['list'], 'table.clone': ['original'], 'table.create': ['size', 'value'],
  'table.move': ['list', 'startIndex', 'endIndex', 'targetIndex', 'target'], 'table.freeze': ['list'], 'table.foreach': ['entries', 'callback'],
  'math.random': ['minimum', 'maximum'], 'math.floor': ['number'], 'math.ceil': ['number'], 'math.abs': ['number'], 'math.sqrt': ['number'], 'math.sin': ['angle'],
  'math.cos': ['angle'], 'math.tan': ['angle'], 'math.rad': ['degrees'], 'math.deg': ['radians'], 'math.max': [], 'math.min': [], 'math.clamp': ['value', 'minimum', 'maximum'],
  'math.round': ['number'], 'math.noise': ['x', 'y', 'z'], 'math.pow': ['base', 'exponent'], 'math.atan2': ['y', 'x'], 'math.randomseed': ['seed'], 'math.log': ['number', 'base'],
  'os.date': ['format', 'timestamp'], 'os.time': ['date'], 'os.getenv': ['variableName'], 'os.remove': ['path'], 'os.rename': ['oldPath', 'newPath'], 'os.execute': ['command'],
  'http.request': ['url', 'body'], 'https.request': ['url', 'body'], 'os.difftime': ['endTime', 'startTime'], 'os.exit': ['exitCode'], 'io.open': ['path', 'mode'], 'io.lines': ['path'], 'io.write': ['text'], 'io.popen': ['command'],
  'coroutine.create': ['callback'], 'coroutine.wrap': ['callback'], 'coroutine.resume': ['thread'], 'coroutine.status': ['thread'], 'coroutine.close': ['thread'],
  'utf8.char': ['codepoint'], 'utf8.codepoint': ['text', 'startIndex', 'endIndex'], 'utf8.len': ['text'], 'json.decode': ['json'], 'json.encode': ['data'],
  'bit32.band': [], 'bit32.bor': [], 'bit32.bxor': [], 'bit32.lshift': ['number', 'shift'], 'bit32.rshift': ['number', 'shift'], 'bit32.lrotate': ['number', 'shift'],
  'bit32.rrotate': ['number', 'shift'], 'bit32.bnot': ['number'], 'bit32.extract': ['number', 'field', 'width'], 'buffer.create': ['size'], 'buffer.fromstring': ['bytes'],
  'buffer.readu8': ['buf', 'offset'], 'buffer.writeu8': ['buf', 'offset', 'value'], 'buffer.readu32': ['buf', 'offset'], 'buffer.writeu32': ['buf', 'offset', 'value'],
};
const METHOD_ARGS = {
  sub: ['startIndex', 'endIndex'], find: ['pattern', 'startIndex'], match: ['pattern'], gmatch: ['pattern'], gsub: ['pattern', 'replacement', 'limit'], rep: ['count'],
  split: ['separator'], byte: ['index'], write: ['text'], exists: ['path'], isFile: ['path'], isDirectory: ['path'], send: ['data'], receive: ['pattern'], settimeout: ['timeout'], seek: ['whence', 'offset'],
};

// Parameters of functions passed to library functions, stored as metamethods or as callbacks of a framework.
const CALLBACKS = {
  'table.sort': ['a', 'b'], 'table.foreach': ['key', 'value'], 'table.foreachi': ['index', 'value'], 'string.gsub': ['match'], xpcall: ['err'], gsub: ['match'],
};
const METAMETHODS = {
  __index: ['self', 'key'], __newindex: ['self', 'key', 'value'], __call: ['self'], __tostring: ['self'], __len: ['self'], __unm: ['self'], __gc: ['self'],
  __close: ['self', 'err'], __eq: ['a', 'b'], __lt: ['a', 'b'], __le: ['a', 'b'], __add: ['a', 'b'], __sub: ['a', 'b'], __mul: ['a', 'b'], __div: ['a', 'b'],
  __mod: ['a', 'b'], __pow: ['a', 'b'], __concat: ['a', 'b'], __idiv: ['a', 'b'], __pairs: ['self'], __ipairs: ['self'], __iter: ['self'], __namecall: ['self'],
};
const LOVE = {
  load: ['args'], update: ['dt'], draw: [], keypressed: ['key', 'scancode', 'isRepeat'], keyreleased: ['key', 'scancode'], textinput: ['text'],
  mousepressed: ['x', 'y', 'button', 'isTouch'], mousereleased: ['x', 'y', 'button', 'isTouch'], mousemoved: ['x', 'y', 'dx', 'dy'], wheelmoved: ['x', 'y'],
  resize: ['width', 'height'], focus: ['hasFocus'], quit: [], gamepadpressed: ['joystick', 'button'], gamepadreleased: ['joystick', 'button'],
  touchpressed: ['id', 'x', 'y'], touchreleased: ['id', 'x', 'y'], filedropped: ['file'], errorhandler: ['message'], errhand: ['message'],
};

// string.gmatch / string.gsub patterns -> what they pick out.
const PATTERNS = [
  [/^\^?\(?%d[+*]?\)?\$?$|^\(?%-\?%d\+\)?$/, 'digits'], [/^\(?%[wa][+*]?\)?$/, 'word'], [/^\(?%S\+\)?$/, 'word'], [/^\(?\.\)?$/, 'char'],
  [/^\(?\[\^[^\]]*[\r\n][^\]]*\]\+\)?$|^\(\.-\)\r?\n$/, 'line'], [/^\(?\[\^%?[^\]]\]\+\)?$/, 'part'], [/^\(?%x[%x+]*\)?$/, 'hex'],
];

/** The name a pattern gives its i-th capture: 'key=(.-)&' -> "key", '"session_token":"([^"]+)"' -> "session_token"; null when it gives none. */
function captured(pattern, i) {
  const parts = (pattern || '').replace(/%[()]/g, ' ').split('(');
  if (i + 1 >= parts.length) return null;
  const before = parts[i].slice(parts[i].lastIndexOf(')') + 1).replace(/%s[*+-]?/g, '').replace(/%[A-Za-z][*+-]?/g, '\0').replace(/%/g, '');
  const m = /(?:^|[^\w\]])([A-Za-z][\w-]{1,24})["']?[=:]["']?$/.exec(before);
  return m && !/^https?$/i.test(m[1]) ? m[1] : null;
}

module.exports = { captured, RESULTS, METHODS, ARGS, METHOD_ARGS, CALLBACKS, METAMETHODS, LOVE, PATTERNS };

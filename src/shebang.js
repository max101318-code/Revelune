'use strict';

const { eolAt, eolAtBytes } = require('./eol');

// A leading `#!` line is not a comment inside the file: Lua, Luau and `bin/luau-ast` all skip
// line 1 of a script that starts with those two bytes. So a header written ABOVE such a file
// pushes the shebang onto line 2, where it is a `#` operator followed by an illegal `!` - the
// parse gate then refuses the whole cleanup and the user is handed back the original bytes with
// nothing recovered. Header lines therefore go under the shebang, never over it.
//
// Only a file whose FIRST TWO BYTES are `#!` is affected; `#!/usr/bin/env lua` anywhere else is
// ordinary text and is left exactly where it was.
//
// The line ends at whatever break the file actually uses, `\r` included (src/eol.js) - a
// CR-terminated script put its `#!` under the header otherwise, which is the failure this
// module exists to prevent. A file with no break at all needs no case of its own: `e` is -1, so
// the slices below put the whole body back in `rest` with nothing lifted in front of it. #189's
// audit neutered the early return that used to spell that out and no test moved - `slice(0, 0)`
// plus `slice(0)` is the same split - so it is gone rather than kept looking like a guard.
function split(body) {
  if (!body.startsWith('#!')) return { line: '', rest: body };
  const e = eolAt(body, 0);
  return { line: body.slice(0, e + 1), rest: body.slice(e + 1) };
}

function place(headerText, body) {
  const s = split(body);
  return s.line + headerText + s.rest;
}

// The pipeline writes its header as UTF-8 bytes and keeps the script's own bytes as they were,
// so the same rule is needed one level down: the shebang line is lifted out of the body buffer
// and put in front of the header, everything else staying byte-for-byte untouched. A buffer
// with no line break needs no case of its own - slicing at -1+1 puts it back in one piece.
function order(headerBuf, bodyBuf) {
  if (!(bodyBuf[0] === 0x23 && bodyBuf[1] === 0x21)) return Buffer.concat([headerBuf, bodyBuf]);
  const nl = eolAtBytes(bodyBuf, 0);
  return Buffer.concat([bodyBuf.subarray(0, nl + 1), headerBuf, bodyBuf.subarray(nl + 1)]);
}

module.exports = { place, split, order };

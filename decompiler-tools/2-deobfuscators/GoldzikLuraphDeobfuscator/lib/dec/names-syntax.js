'use strict';
// Words that can stand behind `.` and `:` in every dialect.

const RESERVED = new Set(['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'goto', 'if', 'in', 'local', 'nil', 'not',
  'or', 'repeat', 'return', 'then', 'true', 'until', 'while']);

const NAME = { test: s => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s) && !RESERVED.has(s) };

module.exports = { NAME, RESERVED };

'use strict';
/*
 * SQL statements name the values that go into them: "INSERT INTO logs (action, name) VALUES (?, ?)", "WHERE citizenid = ?".
 *
 *   columns(text) -> the column for every "?" of the statement, null where it is not clear; null for any other text
 *   selected(text) -> { column, table } of "SELECT money FROM users WHERE ...", column is null when there are several
 */
const STATEMENT = /^\s*(?:insert|replace|select|update|delete)\s/i;
const INSERT = /\binto\s+[^\s(]+\s*\(([^()]*)\)\s*values?\s*(?=\()/i;
const BEFORE = /([A-Za-z_]\w*)[`"\]]?\s*(?:=|<>|!=|<=?|>=?|\blike|\bin\s*\()\s*$/i; // `citizenid` = ?

const bare = name => name.trim().split('.').pop().replace(/^[`"[]|[`"\]]$/g, '');

function columns(text) {
  if (!STATEMENT.test(text) || !text.includes('?')) return null;
  const insert = INSERT.exec(text), into = insert ? insert[1].split(',').map(bare) : [];
  const start = insert ? insert.index + insert[0].length : -1;
  const names = [];
  let depth = 0, item = 0, inValues = false, quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' && !insert) quote = ch;
    else if (ch === '(') {
      if (!depth++ && i >= start && start >= 0) {
        inValues = true;
        item = 0;
      }
    } else if (ch === ')') {
      if (!--depth) inValues = false;
    } else if (ch === ',' && depth === 1) item++;
    else if (ch === '?') {
      const before = inValues ? null : BEFORE.exec(text.slice(0, i));
      const name = inValues ? depth === 1 && into[item] : before ? before[1] : /\b(limit|offset)\s*$/i.test(text.slice(0, i)) && RegExp.$1.toLowerCase();
      names.push(name || null);
    }
  }
  return names.length ? names : null;
}

function selected(text) {
  const m = /^\s*select\s+(?:distinct\s+)?(.+?)\s+from\s+([^\s;,]+)/is.exec(text);
  if (!m) return null;
  const what = bare(m[1]);
  return { column: /^[A-Za-z_]\w*$/.test(what) ? what : null, table: bare(m[2]) };
}

module.exports = { columns, selected, STATEMENT };

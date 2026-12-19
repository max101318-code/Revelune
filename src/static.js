'use strict';
// Static (no-execution) recovery passes shared by plan 1 (known family) and plan 2 (unknown).
const zero = require('./zero_obf');
const luaxen = require('./luaxen');
const { format } = require('./luafmt');
const equiv = require('./equivcheck');
const { t } = require('./i18n');

// Brands this folder serves with a static pass and with nothing else. A brand may only appear here
// if src/signatures.json already names it for the dispatcher (`name: true`): this list identifies
// nothing, it says which of the table's own answers has a pass. LuaXen is on it because that shell
// is arithmetic over numbers already in the file and no engine here lifts it.
const BY_BRAND = { luaxen: 'luaxen' };

// The pass id registered for a brand the signature table named, or null.
function passForBrand(brand) {
  return Object.prototype.hasOwnProperty.call(BY_BRAND, brand || '') ? BY_BRAND[brand] : null;
}

// Layout is the one step here that promises not to change the program, so the promise is
// checked instead of trusted: a formatted text that moved a token is dropped, and the
// unformatted (correct) one is returned. deob.js says this out loud for the final pass.
const layout = (text) => {
  let out;
  try { out = format(text); } catch { return text; }
  return out && equiv.conserved(text, out).ok ? out : text;
};

// Returns null when no pass applies, otherwise { name, text, stats, notes }
function run(source, fp) {
  if (!fp || !fp.staticDecoder) return null;
  if (fp.staticDecoder === 'zero_obf') {
    const r = zero.decode(source);
    if (!r.ok) return { name: 'zero_obf', failed: true, reason: r.reason };
    return { name: 'zero_obf', text: layout(r.text), stats: r.stats };
  }
  if (fp.staticDecoder === 'luaxen') {
    const r = luaxen.decode(source);
    if (!r.ok) return { name: 'luaxen', failed: true, reason: r.reason };
    return { name: 'luaxen', text: layout(r.text), stats: r.stats, line: t('luaxenPass', r.stats), note: t('hdrNoteLuaxen', r.stats) };
  }
  return null;
}
module.exports = { run, passForBrand };

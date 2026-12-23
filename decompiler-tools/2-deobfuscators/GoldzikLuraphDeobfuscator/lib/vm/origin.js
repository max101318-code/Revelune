'use strict';
/*
 * Whose work is a script? The comment in its first line proves nothing: some people cut it off, others put it in front of scripts of another
 * protector. What tells is the encrypted program. From v1 to v15.2 it is a text that begins with "LPH" and a sign for its encoding, up to v9 with
 * "\27LPH". v7 to v9 pack the whole script once more, there the text shows up in what they pass to loadstring.
 *
 *   isMarked(ast)              does this chunk carry a program of Luraph?
 *   protectorOf(source)        name of another protector, null if there is no sign of a known one
 *   notLuraph(source, version) the sentence for the user; version: what the header says, or null
 */
const { eachNode } = require('../rt/analysis');

const PROGRAM = /^(?:\x1bLPH|LPH[^\w\s])/; // LPH_JIT and the like are macros

function isMarked(ast) {
  return ast.funcs.some(f => {
    let found = false;
    eachNode(f, () => {}, e => { if (e.t === 'str' && PROGRAM.test(e.v)) found = true; });
    return found;
  });
}

// What they write into every script. Some mention each other in jokes, so those that do come first.
const PROTECTORS = [
  ['MoonSec V2', /MoonSec ?V2|\b_msec\b/],
  ['MoonSec V3', /\bMoonSec V3\b/],
  ['PSU', /\bPSU Obfuscator\b/],
  ['Synapse Xen', /\bSynapse ?Xen(?:_|\b)/],
  ['MoonVeil', /\bMoonVeil\b/],
  ['LuaObfuscator.com', /\bLuaObfuscator\.com\b/i],
  ['WeAreDevs', /\bwearedevs\.net\/obfuscator\b/],
  ['77fuscator', /\b77fuscator \d/],
  ['Hercules', /\bObfuscated by Hercules\b/],
  ['Boronide', /\bherrtt'?s obf/],
  ['wYnFuscate', /\bProtected by wYnFuscate\b/],
  ['IronBrew 3', /\bironbrew3\b/i],
  ['IronBrew 1', /\bironbrew1\b/i],
  // these have no name in them: the text with the program, or how the script begins
  ['LPS', /["'[]LPS[^\w\s]/],
  ['IronBrew 2', /["']LOL!(?:[\dA-F]{2}|\d[G-Z]){8}/],
  ['IronBrew 2', /\blocal \w+=string\.byte;local \w+=string\.char;local \w+=string\.sub;local \w+=table\.concat;local \w+=table\.insert;local \w+=math\.ldexp;/],
  ['Prometheus', /\breturn ?\(function\(\.\.\.\)local \w+=\{(?:"";|"",)?"(?:\\\d{3}){2}/],
];
const SAYS_SO = /\b(?:[Pp]rotected|[Oo]bfuscated|[Ee]ncrypted|[Ss]ecured) (?:with|by|using|via) (?:the )?["'<]?([A-Za-z][\w.-]*(?: (?:[A-Z]|[vV]?\d)[\w.-]*){0,3})/g;

function protectorOf(source) {
  const known = PROTECTORS.find(([, pattern]) => pattern.test(source));
  if (known) return known[0];
  const other = [...source.slice(0, 3000).matchAll(SAYS_SO)].find(([, name]) => !/luraph/i.test(name));
  return other ? other[1].replace(/\.+$/, '') : null;
}

function notLuraph(source, version) {
  const name = protectorOf(source);
  if (name) return `this script is protected with ${name}, not with Luraph`;
  const header = version === null ? '' : ', although its header says so (or its encrypted program is missing or damaged)';
  return `this script is not protected with Luraph${header}`;
}

module.exports = { isMarked, protectorOf, notLuraph };

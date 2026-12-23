'use strict';
// Which files are read and where the results go: planFiles(inputs, out) -> [{ input, output }]
const fs = require('fs');
const path = require('path');
const { UsageError } = require('./arguments');

const SCRIPT = /\.(?:lua|luau|txt)$/i;
const RESULT = /\.deob\.lua$/i; // our own output of an earlier run

const isDirectory = file => fs.existsSync(file) && fs.statSync(file).isDirectory();
const isFile = file => fs.existsSync(file) && fs.statSync(file).isFile();
// One name per file, also where a.lua and A.LUA are the same one
const identity = file => (process.platform === 'linux' ? path.resolve(file) : path.resolve(file).toLowerCase());

/** cmd.exe and PowerShell hand "*.lua" over as it is. */
function expand(input) {
  const name = path.basename(input), directory = path.dirname(input);
  if (!/[*?]/.test(name) || fs.existsSync(input)) return [input];
  const pattern = new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
  const found = isDirectory(directory) ? fs.readdirSync(directory).filter(f => pattern.test(f) && !RESULT.test(f)).sort() : [];
  if (!found.length) throw new UsageError(`no file matches ${input}`);
  return found.map(f => (directory === '.' && !input.startsWith('.') ? f : path.join(directory, f)));
}

/** Scripts below a directory, as paths relative to it. */
function scriptsIn(directory, below = '') {
  return fs.readdirSync(path.join(directory, below), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap(entry => {
    const name = path.join(below, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name.startsWith('.') ? [] : scriptsIn(directory, name);
    return SCRIPT.test(name) && !RESULT.test(name) ? [name] : [];
  });
}

/** Directories are searched, and their tree is kept below `out`. No two results share a file, and no script is overwritten. */
function planFiles(inputs, out) {
  const files = []; // { input, relative: path below the output directory }
  for (const input of inputs.flatMap(expand)) {
    if (!fs.existsSync(input)) throw new UsageError(`no such file or directory: ${input}`);
    if (isDirectory(input)) files.push(...scriptsIn(input).map(f => ({ input: path.join(input, f), relative: f })));
    else files.push({ input, relative: path.basename(input) });
  }
  const known = new Set();
  const scripts = files.filter(({ input }) => !known.has(identity(input)) && known.add(identity(input)));
  const single = scripts.length === 1 && !inputs.some(isDirectory);
  const intoFile = out !== null && single && !isDirectory(out) && !/[\\/]$/.test(out);
  if (out !== null && !intoFile && isFile(out)) throw new UsageError(`${out} is a file, but the results of ${single ? 'a directory' : 'several scripts'} need a directory`);

  const taken = new Set();
  return scripts.map(({ input, relative }) => {
    const base = out === null ? input.replace(SCRIPT, '') : path.join(out, relative.replace(SCRIPT, ''));
    const ending = out === null ? '.deob.lua' : '.lua';
    let output = intoFile ? out : base + ending;
    for (let i = 2; taken.has(identity(output)); i++) output = `${base}-${i}${ending}`; // a.lua and a.txt
    if (known.has(identity(output))) throw new UsageError(`the result would overwrite the script ${path.normalize(output)}`);
    taken.add(identity(output));
    return { input, output };
  });
}

module.exports = { planFiles };

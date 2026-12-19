'use strict';
// Plugin registry for external deobfuscators (engines.json). The built-in Luraph
// engine is untouched; this only runs for scripts it does not handle, or when
// --engine <name> is given. Output goes through the same status classifier.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const SIG = require('./signatures.json');
const PF = require('./platform');
const bytecode = require('./bytecode');

function load(file) {
  const p = file || process.env.DEOB_ENGINES || path.join(__dirname, '..', 'engines.json');
  if (!fs.existsSync(p)) return [];
  return JSON.parse(fs.readFileSync(p, 'utf8')).engines || [];
}

// engines.json is the user's verified registry and code never rewrites it. Its Luau detect
// pattern (`\0luau`) is anchored on a literal the format never writes - Luau bytecode starts
// with the bare BCVersion byte - so every current dump looked like source to unluau_cli and
// luau_decompiler_rs. The correction lives here, where it can be tested, and uses the same
// byte rule the dispatcher and src/bytecode.js read out of signatures.json.
const NUL_LUAU = /^(?:\\u0000|\\x00|\x00)luau$/;
const LUAU_HEAD_RE = bytecode.luauDetectRe();

function detectPattern(reg) {
  return NUL_LUAU.test(String(reg)) ? LUAU_HEAD_RE : new RegExp(reg);
}

// Every enabled engine whose detect regex matches. Hybrid scripts (two or more
// obfuscators layered in one file) match several; pick() keeps first-match for
// back-compat while callers that care about layering use detectAll().
// An engine whose own files are not on this machine (`needs`, below) is not a match
// either: naming a tool that cannot start would send the run to it and take the file
// away from the one engine that could still say something about it.
function detectAll(engines, source, opts = {}) {
  const text = opts.full ? source : source.slice(0, SIG.scan.token_bytes);
  return engines.filter((e) => e.enabled && available(e) &&
    (e.detect || []).some((r) => detectPattern(r).test(text)));
}

function pick(engines, source, forced) {
  if (forced) {
    const e = engines.find((x) => x.name === forced);
    if (!e) throw new Error(`unknown engine: ${forced}`);
    return e;
  }
  return detectAll(engines, source)[0] || null;
}

function expand(s, vars) {
  return s
    .replace(/\{(inputbase|input|output|dir|key)\}/g, (_, k) => vars[k] || '')
    .replace(/\$([A-Z_][A-Z0-9_]*)/g, (_, n) => process.env[n] || '');
}

// engines.json paths are written against the bundle, and a double-clicked START.bat does
// not export anything, so the two root variables default to this folder. Without them an
// entry that ships inside decompiler-tools/ could only be started by someone who happened
// to set TOOLS_DIR.
process.env.DEOB_ROOT = process.env.DEOB_ROOT || path.resolve(__dirname, '..');
process.env.DEOB_TOOLS = process.env.DEOB_TOOLS || path.join(process.env.DEOB_ROOT, 'decompiler-tools');
// external/ is the one folder in the bundle that is not ours: it holds a tool we are not
// allowed to ship, which the user downloaded and put here themselves. It defaults to this
// folder so a double-clicked START.bat finds it without any setup, and DEOB_EXTERNAL still
// overrides it for a tool set kept elsewhere.
process.env.DEOB_EXTERNAL = process.env.DEOB_EXTERNAL || path.join(process.env.DEOB_ROOT, 'external');

// `needs` names the files that prove an engine is really installed here. It exists for the
// engines this project may not ship: PSU-Deobfuscator devirtualizes 4.0.A files completely
// (measured 2026-10-11: a 93,867 B shell to 54,620 B of standard Lua 5.1 bytecode, which our
// own unluac-rs then reads) and publishes no licence of any kind, so it can only ever be the
// user's own copy in external/. Without this gate that absence arrives as somebody's bug:
// node answers `Cannot find module 'Q:\...\cli.js'`, the log says the engine exited 1, and
// the one sentence that would help - put the tool here - never gets printed.
function missingNeeds(engine) {
  return (engine.needs || []).map((p) => expand(p, {})).filter((p) => {
    if (!p) return true;
    try { return !fs.statSync(p).isFile(); } catch { return true; }
  });
}

function available(engine) { return !engine.needs || !missingNeeds(engine).length; }

function needsRefusal(engine, miss) {
  return [`engine ${engine.name}: the program it runs is not installed here, so nothing was lifted from this file`,
          engine.needsNote || '', `缺少 / missing: ${miss.join(' | ')}`].filter(Boolean).join('\n');
}

// Which row owns a brand the banner reader named. Separate from detectAll on purpose: every
// engine here is `enabled: false` by design (the dispatcher starts them, --engine names them
// one at a time), so "is there an engine for this brand at all" is a question about the
// table and the disk, not about this file's bytes.
function engineForBrand(name) {
  const s = String(name || '');
  if (!s) return null;
  return load().find((e) => (e.brands || []).some((b) => new RegExp(b, 'i').test(s))) || null;
}

// Engines are handed a private copy of the input, written next to where their output goes.
// Several of the bundled tools write beside the path they are given: Prometheus's pol.py
// drops `<input>_deobf.lua` there, and when the name it receives has no `.lua` ending it
// rewrites the input itself. `{input}` used to be the user's own file, so an engine could
// damage the very script they came to repair, and a chained intermediate has no `.lua`
// ending at all (`…out.lua.bc.bin`, `…out.lua.hy0`). Staging fixes both: the original is
// never handed over, and the copy the tool sees always ends in `.lua`.
// The staged name is squeezed into plain ASCII without spaces, because the console-REPL
// engine below could not read back anything else, and it derives from the user's own file
// name, which is often Chinese.
function stageName(inputPath) {
  const stem = path.basename(inputPath).replace(/\.[^.]+$/, '')
    .replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, '_').trim();
  return (stem || 'input') + '.engine.lua';
}

// A scratch name is only ours if nothing was sitting on it. `stageInput` used to write
// `<stem>.engine.lua` and delete it again at the end, so a file the user had written under
// that name was replaced by our copy and then removed - and `runChain`'s intermediate and a
// `produces` path had the same shape. This is #243's rule (never overwrite what we did not
// write) applied to the names this module invents for itself, which is where the last three
// of them still lived.
const MAX_NAME_TRIES = 100;

// Nothing free means null, not the name we were asked about. Handing back `full` was how the
// guard itself destroyed the file it existed to protect: with the staged name and all 100
// numbered variants already owned by the user, stageInput() copied over their file and the
// finally unlinked it (measured 2026-10-11: `x.engine.lua` FILE GONE, run() still reported
// ok). A caller that cannot get a private name must refuse, which is what null means here.
function freePath(full) {
  if (!fs.existsSync(full)) return full;
  const dir = path.dirname(full);
  const base = path.basename(full);
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  for (let i = 1; i <= MAX_NAME_TRIES; i += 1) {
    const p = path.join(dir, `${stem}.${i}${ext}`);
    if (!fs.existsSync(p)) return p;
  }
  return null;
}

function stageInput(inputPath, outputPath) {
  const dir = path.dirname(path.resolve(outputPath));
  fs.mkdirSync(dir, { recursive: true });
  const want = path.join(dir, stageName(inputPath));
  const dst = freePath(want);
  if (!dst) {
    throw new Error(`no free name in ${dir}: ${want} and its ${MAX_NAME_TRIES} numbered variants are all taken`);
  }
  fs.copyFileSync(inputPath, dst);
  return dst;
}

// Returns { ok, path, log, bytecode }. Never throws for engine failures.
// Where a `produces` engine is going to write, given the input path it will be handed. The
// staged name decides most of it, which is why staging below avoids a taken slot instead of
// discovering it after the tool already overwrote something.
function producedPath(engine, inputPath, outputPath, opts) {
  if (!engine.produces) return null;
  const vars = { input: inputPath, output: outputPath, dir: path.dirname(outputPath),
                 key: (opts && opts.key) || (engine.key_env && process.env[engine.key_env]) || '' };
  return expand(engine.produces, Object.assign({}, vars,
    { inputbase: inputPath.replace(/\.[^./\\]+$/, '') }));
}

// Does this engine's `produces` name move when the staged input name does? Only then can
// staging somewhere else free the slot; a path spelled against `{dir}`, `{output}` or a
// literal always lands in the same place, so dodging would only pile up copies of the user's
// script. Probed with two fake input names - expand() is pure string work, nothing is read.
function producesFollowsInput(engine, outputPath, opts) {
  if (!engine.produces) return false;
  return producedPath(engine, 'A_probe_input.lua', outputPath, opts) !==
         producedPath(engine, 'B_probe_input.lua', outputPath, opts);
}

function run(engine, inputPath, outputPath, opts = {}) {
  // Not installed beats not started: the engine's own files are checked before its command
  // is resolved and before a copy of the user's script is staged, so a tool that was never
  // placed here leaves nothing behind and says what to do about it.
  const miss = missingNeeds(engine);
  if (miss.length) return { ok: false, log: needsRefusal(engine, miss) };
  // A command that cannot start on this platform is refused before anything is written:
  // staging puts a copy beside the output, and a rejected engine must leave no trace and
  // must not bury its actual reason (the platform note) under a file error.
  const pre = PF.resolveCommand(engine.cmd.map((a) => expand(a, {})));
  if (!pre.cmd) return { ok: false, log: `engine ${engine.name}: ${pre.note}` };
  const stagedList = [];
  try {
    const dodge = producesFollowsInput(engine, outputPath, opts);
    for (;;) {
      const s = stageInput(inputPath, outputPath);
      stagedList.push(s);
      if (!dodge || stagedList.length > MAX_NAME_TRIES) break;
      const slot = producedPath(engine, s, outputPath, opts);
      if (!slot || !fs.existsSync(slot)) break;
    }
  } catch (e) {
    for (const s of stagedList) { try { fs.unlinkSync(s); } catch {} }
    return { ok: false, log: `engine ${engine.name}: cannot stage a copy of ${inputPath} (${e.message})` };
  }
  try {
    return runStaged(engine, stagedList[stagedList.length - 1], outputPath, opts);
  } finally {
    for (const s of stagedList) { try { fs.unlinkSync(s); } catch {} }
  }
}

function runStaged(engine, inputPath, outputPath, opts) {
  const vars = { input: inputPath, output: outputPath, dir: path.dirname(outputPath),
                 key: opts.key || (engine.key_env && process.env[engine.key_env]) || '' };
  let cmd = engine.cmd.map((a) => expand(a, vars));
  if (cmd.some((a) => a === '' )) return { ok: false, log: `engine ${engine.name}: a path variable is not set (check engines.json / env)` };
  // engines.json holds the Windows apphost for a couple of engines; off Windows that argv
  // cannot start, so the same tool is looked up with this platform's spelling first.
  const host = PF.resolveCommand(cmd);
  if (!host.cmd) return { ok: false, log: `engine ${engine.name}: ${host.note}` };
  cmd = host.cmd;
  fs.mkdirSync(vars.dir, { recursive: true });
  const cwd = engine.cwd ? expand(engine.cwd, vars) : undefined;
  // A `stdin` engine is a console REPL: it reads its command line from the keyboard instead
  // of argv (Ironbrew's beta CLI ignores argv entirely), splits that line on single spaces,
  // and decodes it as console text. So no path handed to it may contain a space or a
  // non-ASCII character - refuse and say why, rather than let it report "Invalid command".
  const stdin = engine.stdin ? expand(engine.stdin, vars) : undefined;
  if (stdin !== undefined && (/[^\x20-\x7e]/.test(vars.output) || /\s/.test(vars.output))) {
    return { ok: false, log: `engine ${engine.name}: it reads one console line split on spaces, so ` +
      `its output path may not contain a space or a non-ASCII character (${vars.output})` };
  }
  // A `produces` path derived from the staged name cannot be anyone else's (staging above
  // moved out of the way), but one spelled against `{dir}` or `{output}` can, so the same
  // question is still asked here: was this file already there before the tool ran? After the
  // run there is no way to tell, and the cleanup would then delete a stranger's file.
  const made = producedPath(engine, inputPath, outputPath, opts);
  const madeWasThere = Boolean(made) && fs.existsSync(made);
  // 'buffer', not 'utf8': a `stdout` engine's bytes are the deliverable, and decoding them
  // here would replace every non-UTF-8 sequence with U+FFFD before anyone could see it. The
  // log below still reads as text because a Buffer in a template literal decodes itself.
  // `input` has to be a Buffer of our own: Node encodes a string `input` with the same
  // `encoding` option, and 'buffer' is not a legal encoding there - a `stdin` engine would
  // throw ERR_UNKNOWN_ENCODING before it ran. utf8 as before, so the bytes typed at the
  // engine are the ones this string always produced.
  const r = spawnSync(cmd[0], cmd.slice(1), { encoding: 'buffer', cwd,
    input: stdin === undefined ? undefined : Buffer.from(stdin, 'utf8'),
    timeout: (engine.timeout || 120) * 1000, maxBuffer: 64 << 20 });
  // some tools (unluac, cLuaDecompiler) print the result to stdout instead of a file
  if (engine.stdout && !r.error && r.status === 0 && (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0)) {
    fs.writeFileSync(outputPath, r.stdout || Buffer.alloc(0));
  }
  // some tools choose their own output path: 'produces' says where, we copy it to {output}
  let producedNote = '';
  if (made && !r.error && r.status === 0 && fs.existsSync(made)) {
    fs.copyFileSync(made, outputPath);
    if (made !== outputPath && !madeWasThere) { try { fs.unlinkSync(made); } catch {} }
    if (madeWasThere && made !== outputPath) {
      producedNote = `\nengine ${engine.name}: ${made} was already on disk before this engine ` +
        `ran; its bytes were copied out as the result and the file itself was left alone`;
    }
  }
  const log = `${r.stdout || ''}${r.stderr || ''}`.trim() + producedNote;
  if (r.error) return { ok: false, log: `engine ${engine.name}: ${r.error.message}` };
  if (r.status !== 0) {
    // Ironbrew's CLI writes its output file and only then calls Console.ReadKey(), which
    // throws the moment stdin is not a real console: the result is complete, the exit code
    // is not. Only an engine that declares this may be taken as a success on a bad exit,
    // and the reason stays in the log instead of being swallowed.
    if (engine.outputBeforeCrash && fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) {
      return { ok: true, path: outputPath, bytecode: !!engine.bytecode,
        log: `engine ${engine.name} exited ${r.status} after writing ${outputPath} (it stops on a console key press it cannot read when input is piped); the file it wrote is complete\n${log}` };
    }
    // Some tools grade their own output and say "written, but not everything was
    // classified" with a specific exit code (XHider: 3). That is a usable partial
    // lift, and throwing it away is the bug auto-decompile.py's Tool.partial_exit
    // already exists to prevent - the two sides mean the same thing. The file still
    // has to be there with bytes in it, or a non-zero exit is just a failure.
    if (engine.partialExit !== undefined && r.status === engine.partialExit &&
        fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) {
      return { ok: true, path: outputPath, bytecode: !!engine.bytecode, partial: true,
        log: `engine ${engine.name} exited ${r.status}: it wrote ${outputPath} but reports the lift as partial\n${log}` };
    }
    return { ok: false, log: `engine ${engine.name} exited ${r.status}\n${log}` };
  }
  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) return { ok: false, log: `engine ${engine.name} produced no output\n${log}` };
  return { ok: true, path: outputPath, log, bytecode: !!engine.bytecode };
}

// Runs an engine; if it has "then" (bytecode -> decompiler), feeds its output to that engine.
// Returns { ok, path, log, bytecode, chain: [names] }.
function runChain(all, engine, inputPath, outputPath, opts = {}, depth = 0) {
  if (!engine.then) {
    const r = run(engine, inputPath, outputPath, opts);
    return Object.assign(r, { chain: [engine.name] });
  }
  if (depth > 3) return { ok: false, log: 'engine chain too deep', chain: [engine.name] };
  const next = all.find((e) => e.name === engine.then);
  if (!next) return { ok: false, log: `engine ${engine.name}: "then" engine ${engine.then} not found`, chain: [engine.name] };
  const mid = freePath(outputPath + '.' + engine.name + '.bin');
  if (!mid) {
    return { ok: false, chain: [engine.name],
             log: `engine ${engine.name}: no free name beside ${outputPath} for the intermediate this chain needs ` +
                  `(its ${MAX_NAME_TRIES + 1} spellings are all files that were already there), so nothing was run` };
  }
  const a = run(engine, inputPath, mid, opts);
  if (!a.ok) return Object.assign(a, { chain: [engine.name] });
  const b = runChain(all, next, mid, outputPath, opts, depth + 1);
  b.log = [a.log, b.log].filter(Boolean).join('\n');
  b.chain = [engine.name].concat(b.chain || []);
  if (b.ok) { try { fs.unlinkSync(mid); } catch {} } else if (engine.bytecode) {
    // The outer layer really did come off, and the decompiler for the next step is the part
    // that failed (not built, no runtime, refuses this bytecode). Deleting the stripped
    // bytecode would throw away the only progress the run made, so it stays where it is and
    // the caller decides where to deliver it.
    b.keptBytecode = mid;
    b.stage1 = engine.name;
    b.log = `${b.log}\nengine ${engine.name}: its own step succeeded; ${next.name} did not, so the stripped output is kept at ${mid}`.trim();
  } else {
    try { fs.unlinkSync(mid); } catch {}
  }
  return b;
}

module.exports = { load, pick, detectAll, detectPattern, run, runChain, expand, stageName, freePath,
                   producedPath, missingNeeds, available, engineForBrand };

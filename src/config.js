'use strict';
// Optional config file support (config.json next to deob.js, or DEOB_CONFIG, or --config).
// Precedence for every setting: explicit CLI flag > already-set environment variable >
// config file > built-in defaults. Nothing here executes anything; tool paths are only
// handed to the engines/harness layers.

const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  externalTools: { luauExe: '', luauAstExe: '', pythonBin: '', enginesFile: '' },
  limits: { timeout: 90, budget: 30, jobs: 1, maxRuns: 12, devirtRounds: 200, devirtTimeout: 600, staticBudget: 120 },
  passes: { astclean: true, staticPass: true },
};

function isPlainObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base, over) {
  const out = Object.assign({}, base);
  for (const [k, v] of Object.entries(over || {})) {
    if (k.startsWith('_')) continue; // _comment etc.
    out[k] = isPlainObject(v) && isPlainObject(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

function load(explicitPath) {
  if (explicitPath && !fs.existsSync(explicitPath)) {
    return { cfg: DEFAULTS, path: null, fileLimits: new Set(), error: `config file not found: ${explicitPath}` };
  }
  const candidates = [
    explicitPath,
    process.env.DEOB_CONFIG,
    path.join(__dirname, '..', 'config.json'),
  ];
  for (const p of candidates) {
    if (!p) continue;
    if (fs.existsSync(p)) {
      try {
        const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
        // only limits the user actually wrote down count as their intent; a value
        // that came from DEFAULTS must stay auto-tunable
        const fileLimits = new Set(Object.keys((raw && raw.limits) || {}).filter((k) => !k.startsWith('_')));
        return { cfg: deepMerge(DEFAULTS, raw), path: p, fileLimits };
      } catch (e) {
        return { cfg: DEFAULTS, path: null, fileLimits: new Set(), error: `could not parse ${p}: ${e.message}` };
      }
    }
  }
  return { cfg: DEFAULTS, path: null, fileLimits: new Set() };
}

// Fills args from cfg.limits ONLY where the CLI did not set the flag explicitly
// (args._explicit), and turns passes.* switches into the existing args flags.
function applyToArgs(args, cfg, fileLimits) {
  const explicit = args._explicit || new Set();
  for (const [k, v] of Object.entries(cfg.limits || {})) {
    if (!explicit.has(k) && Number.isInteger(v)) {
      args[k] = v;
      if (fileLimits && fileLimits.has(k)) explicit.add(k);
    }
  }
  if (cfg.passes && cfg.passes.astclean === false) args.noAstclean = true;
  if (cfg.passes && cfg.passes.staticPass === false) args.noStatic = true;
  const et = cfg.externalTools || {};
  // environment always wins over the config file
  if (et.luauExe && !process.env.DEOB_LUAU_EXE) process.env.DEOB_LUAU_EXE = et.luauExe;
  if (et.luauAstExe && !process.env.DEOB_LUAU_AST_EXE) process.env.DEOB_LUAU_AST_EXE = et.luauAstExe;
  if (et.pythonBin && !process.env.PYTHON_BIN) process.env.PYTHON_BIN = et.pythonBin;
  if (et.enginesFile && !process.env.DEOB_ENGINES) process.env.DEOB_ENGINES = et.enginesFile;
}

module.exports = { DEFAULTS, load, applyToArgs, deepMerge };

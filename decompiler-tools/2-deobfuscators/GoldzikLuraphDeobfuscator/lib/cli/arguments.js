'use strict';
// Command line -> { inputs, out, jobs, timeout, report, verify, quiet, help, version, options }
const { defaultJobs } = require('./schedule');
const { noonOf } = require('../rt/clock');

const DIALECTS = ['auto', 'luau', 'lua51', 'lua52', 'lua53', 'lua54', 'luajit', 'cfx'];

/** Wrong usage; the message is one sentence for the user. */
class UsageError extends Error {}

const usage = () => `Turns scripts protected with Luraph back into Lua source that people can read and edit.

Usage: node deob.js <file|directory>... [options]

  -o, --out <path>       where the result goes: a file for one script, otherwise a directory
                         (default: <name>.deob.lua beside the script)
  -j, --jobs <n>         scripts processed at the same time (default here: ${defaultJobs()}); it is fewer
                         while they need more memory than there is
  -t, --timeout <s>      time limit per script in seconds (default: 300)
      --dialect <name>   syntax of the output: ${DIALECTS.slice(0, 4).join(', ')},
                         ${DIALECTS.slice(4).join(', ')} (default: auto, the one of the script's host)
      --keep-protection  leave Luraph's anti-tamper code in the output
      --no-rename        keep v1, v2, ... instead of names guessed from the way values are used
      --verify           run the script and the result in a mock host and compare what they do;
                         takes up to two minutes per script
      --date <day>       the date the mock host gives a script whose key depends on it, such as the day
                         it was protected (YYYY-MM-DD; default: 2025-01-01)
      --report <file>    write details about every script as JSON (see docs/command-line.md)
  -q, --quiet            only print what went wrong
  -v, --version          version of this tool
  -h, --help             this text

Directories are searched for .lua, .luau and .txt files; the results keep their place in the tree.
Exit code: 0 everything was recovered completely, 1 something failed, has gaps or behaves
differently (--verify), 2 wrong usage.`;

function dateOf(word, text) {
  const seconds = noonOf(text);
  if (seconds === undefined) throw new UsageError(`${word} needs a day like 2025-01-31, not ${text}`);
  return seconds;
}

function parseArguments(argv) {
  const args = { inputs: [], out: null, jobs: defaultJobs(), timeout: 300, report: null, verify: false, quiet: false, help: false, version: false, options: {} };
  const words = [...argv];
  while (words.length) {
    let word = words.shift(), attached = null;
    if (word === '--') {
      args.inputs.push(...words);
      break;
    }
    const m = /^(--[a-z-]+)=(.*)$/s.exec(word);
    if (m) [, word, attached] = m;
    const value = () => {
      if (attached !== null) return attached;
      if (!words.length) throw new UsageError(`${word} needs a value`);
      return words.shift();
    };
    const number = () => {
      const text = value(), n = Number(text);
      if (!(n > 0)) throw new UsageError(`${word} needs a number greater than 0, not ${text}`);
      return n;
    };
    switch (word) {
      case '-o': case '--out': args.out = value(); break;
      case '-j': case '--jobs': args.jobs = Math.ceil(number()); break;
      case '-t': case '--timeout': args.timeout = number(); break;
      case '--dialect': {
        const name = value();
        if (!DIALECTS.includes(name)) throw new UsageError(`unknown dialect ${name} (known are ${DIALECTS.join(', ')})`);
        args.options.dialect = name;
        break;
      }
      case '--keep-protection': args.options.keepProtection = true; break;
      case '--no-rename': args.options.rename = false; break;
      case '--verify': args.verify = true; break;
      case '--date': args.options.date = dateOf(word, value()); break;
      case '--report': args.report = value(); break;
      case '-q': case '--quiet': args.quiet = true; break;
      case '-v': case '--version': args.version = true; break;
      case '-h': case '--help': args.help = true; break;
      default:
        if (word.startsWith('-') && word !== '-') throw new UsageError(`unknown option ${word}`);
        args.inputs.push(word);
    }
  }
  if (!args.help && !args.version && !args.inputs.length) throw new UsageError('no input given');
  return args;
}

module.exports = { parseArguments, usage, UsageError };

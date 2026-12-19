'use strict';

// src/mvcontainer.js executes code from the input file - the one place in this project that does -
// so every fixture here is written by this suite. No sample under sample/ and no user's protected
// script is read, and nothing from a real carrier is reproduced: the addresses below are shaped
// like the ones a carrier hides (a webhook whose secret sits in the path, a key in a query) but they
// are strings this file invented, so the test can pin the masking rule without shipping a credential.
//
// The load-bearing rule is how the two decoder roles are chosen. A carrier names its methods with
// random letters per script, so the rule is behavioural: exactly one method shortens the blob, and
// exactly one method lengthens that result. Each case pins one branch of that count with a fixture
// whose count is known - 1/1 recovers, 2 firsts refuse, 0 seconds refuse - and the method the
// carrier starts itself with is booby-trapped to look exactly like a stage-1 decoder. If the probe
// ever called it, stage 1 would find two candidates and refuse, so a green recovery on that fixture
// is the measurement of the exclusion rather than a restatement of it.

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const mvc = require('../src/mvcontainer');
const rf = require('../src/remotefold');
const { findLuau } = require('../src/harness');

let n = 0;
const bad = [];
// fail-soft, like the other suites: the neuter audit identifies a guard by the one `ok <name>` line
// that disappears, so a red case must not stop the rest of the file. It still exits non-zero.
const t = (name, fn) => {
  try { fn(); n++; console.log('ok', name); }
  catch (e) { bad.push(name); console.log('FAIL', name); console.log((e && e.stack) || e); }
};

const BANNER = '-- This script was generated using MoonVeil 2.0.23 [https://moonveil.cc]\n';
const ENTRY = 'BOOT';
const ID = 'function (s) return s end';
// a second shortener, present in every fixture and excluded by name by the probe
const DECOY = 'function (s) return string.sub(s, 1, 7) end';
const WEBHOOK = 'https://discord.com/api/webhooks/1414000000000000000/notarealtoken-notarealtok-2233';
const QUERY = 'https://loader.example.invalid/get?token=notarealkey&v=2';

// Lua source for a byte array. '"' and '\\' are escaped and every other non-printable byte becomes a
// zero-padded \ddd: a bare `\1` followed by a digit byte would parse as `\12`, which is a different
// byte, so the padding is what makes the fixture's payload predictable.
function luaStr(bytes) {
  let s = '"';
  for (const b of bytes) {
    if (b === 0x22) s += '\\"';
    else if (b === 0x5c) s += '\\\\';
    else if (b >= 0x20 && b <= 0x7e) s += String.fromCharCode(b);
    else s += '\\' + String(b).padStart(3, '0');
  }
  return s + '"';
}

// <0x01> <len:1> <raw bytes>, the framing the payload uses for its text constants
const rec = (s) => [1, s.length, ...Array.from(Buffer.from(s, 'utf8'))];

// printable, >= 64 distinct characters, and never a 0x01: a discarded tail must not read as string
// records, or a refusal case would be measuring the wrong thing.
function filler(len) {
  const alphabet = [];
  for (let c = 0x21; c <= 0x7e; c++) if (c !== 0x22 && c !== 0x5c) alphabet.push(c);
  return Array.from({ length: len }, (_v, i) => alphabet[i % alphabet.length]);
}

/**
 * A carrier-shaped file whose payload is known in advance. The table always carries ten methods,
 * because findCarrier requires a method table's shape (>= 512 characters, >= 8 `function` tokens)
 * before it will call anything a carrier; `first`, `second` and `extra` are the role bodies, and
 * `rawLines` are complete table entries (used by the shared-slot-table case, whose method needs the
 * carrier's `self`, which the body template does not give it).
 */
function carrier(opts) {
  const o = opts || {};
  const head = o.head || Buffer.from([
    ...rec(WEBHOOK), ...rec(QUERY), ...rec('hud_toggle'), ...rec('a'),
    ...rec('run\nonce'),                           // a payload string whose body holds a newline
    0x02, 0x7f, 0x02, 0x7f,                         // junk that is not a record
  ]);
  const blob = o.blob || Buffer.concat([head, Buffer.from(filler(o.fillLen || 520), 'latin1')]);
  const first = o.first || `function (s) return string.sub(s, 1, ${head.length}) end`;
  const second = o.second || 'function (s) return s .. s end';
  const ops = [['a', first], ['b', second], ['k', ID], ['l', ID], ['m', ID],
    ['n', ID], ['p', ID], ['q', ID], ['r', ID], [ENTRY, o.decoy || DECOY]];
  if (o.extra) ops.push(['z', o.extra]);
  const lines = ops.map(([name, body]) => `  ${name} = function (self) return ${body} end,`);
  const table = (o.rawLines || []).concat(lines).join('\n');
  return { head, blob, text: `${BANNER}return ({\n${table}\n}):${ENTRY}(${luaStr(blob)})\n` };
}

const luau = (() => { try { return findLuau(); } catch { return null; } })();
const run = (c) => mvc.recover(c.text, { timeoutMs: 30000 });
const md5 = (buf) => crypto.createHash('md5').update(buf).digest('hex');

t('the fixture is a carrier the scanner can read', () => {
  const found = mvc.findCarrier(carrier().text);
  assert.ok(found, 'findCarrier returned null for the fixture');
  assert.strictEqual(found.entry, ENTRY);
  assert.ok(found.proto.length >= 512, `proto is only ${found.proto.length} characters`);
  assert.ok((found.proto.match(/function/g) || []).length >= 8, 'proto has too few method definitions');
});

t('an ordinary script is not a carrier, so nothing about it is claimed', () => {
  // the last spelling is a method table that has everything a carrier has except the call that
  // starts it: without the `:<bootstrap>(` match there is no entry name to exclude, so the file is
  // not something this pass is allowed to call anything in.
  const noCall = BANNER + 'return {\n' +
    '  x = function (self) return function (s) return s end end,\n'.repeat(10) + '}\n';
  for (const text of ['print("hello")\n', 'local a = {}\nreturn a\n',
                      BANNER + 'local t = { a = 1, b = 2 }\nreturn t\n',
                      'local function f() return 1 end\n',        // `return` glued to an identifier
                      'return ({a = 1}):go("x")\n',               // a table too small to be methods
                      noCall]) {
    assert.strictEqual(mvc.findCarrier(text), null, JSON.stringify(text.slice(0, 40)));
  }
});

t('a `return` that is part of a longer name is not the carrier statement', () => {
  // the whole method table of a real carrier sits behind this word, so `myreturn({` and
  // `returnvalue({` have to be refused by the character on each side of it, not by a looser match:
  // each spelling below is rejected by exactly one of the two checks.
  for (const spelling of ['myreturn({', 'returnvalue({']) {
    const text = carrier().text.replace('return ({', spelling);
    assert.strictEqual(mvc.findCarrier(text), null, spelling);
  }
});

t('a quote inside a comment cannot pair with a real string', () => {
  // a carrier's banner line is a comment, and an apostrophe in it used to open a literal 100 KB
  // later; one scanner reads comments and literals together, so it cannot.
  const withApostrophe = carrier().text.replace(BANNER,
    "-- it's MoonVeil 2.0.23, isn't it? [https://moonveil.cc]\n");
  const found = mvc.findCarrier(withApostrophe);
  assert.ok(found && found.entry === ENTRY, 'a comment apostrophe broke the carrier read');
});

t('a file that does not name MoonVeil is never opened, so nothing is executed', () => {
  // the banner in the first 4 KB is the whole licence for running the carrier's own decoders. The
  // same bytes recover one case later once they are branded, which is what makes this a gate and not
  // an accident: the only difference between null here and a payload there is that one sentence.
  const c = carrier();
  const unbranded = c.text.replace(BANNER, '-- generated by someone else entirely\n');
  assert.strictEqual(mvc.recover(unbranded), null);
  assert.strictEqual(mvc.recover(''), null);
});

t('a file with no carrier shape is refused with the reason that is true', () => {
  const r = mvc.recover(BANNER + 'print("nothing here")\n');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'shape');
});

if (!luau) {
  console.log("[mvcontainer] no Luau runtime (bin/luau.exe) - the cases that call a carrier's decoders are skipped");
} else {
  t('the gate is that one sentence: the same bytes recover once they are branded', () => {
    // the pair to the no-banner case above. `branded` is what src/detect.js says about a file from
    // its own signature table, which is the only other way this analysis is licensed to run.
    const c = carrier();
    const unbranded = c.text.replace(BANNER, '-- generated by someone else entirely\n');
    assert.strictEqual(mvc.recover(unbranded), null);
    assert.strictEqual(mvc.recover(unbranded, { branded: true, timeoutMs: 30000 }).ok, true);
  });

  t('the two decoder roles are derived by behaviour and the payload comes back byte for byte', () => {
    const c = carrier();
    const r = run(c);
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(r.k1, 'a', 'stage 1 picked the wrong method');
    assert.strictEqual(r.k2, 'b', 'stage 2 picked the wrong method');
    assert.strictEqual(r.entry, ENTRY);
    assert.strictEqual(r.size, c.head.length * 2);
    assert.strictEqual(r.md5, md5(Buffer.concat([c.head, c.head])));
  });

  t('the method that starts the VM is excluded by name, so the loader never runs', () => {
    // BOOT's body shortens the blob exactly like the base decoder does. Had the probe called it,
    // stage 1 would have found two candidates and refused, so this `ok` is the exclusion's evidence.
    const r = run(carrier());
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.ok(/k ~= ENTRY/.test(mvc.PROBE), 'the probe no longer excludes the bootstrap method by name');
    assert.ok(!/\bgame\b|HttpService|GetAsync|require\s*\(/.test(mvc.PROBE),
      'the probe reaches for an environment it should not need');
  });

  t('every decoder call gets a fresh copy of the carrier\'s shared slot table', () => {
    // the measurement that made `fresh()` exist: on the real 2.0.23 carrier the methods share a slot
    // table, so a call through one copy changes what another one returns. Here method `A` (sorted
    // before `a`, so it always runs first) flags the table it was called on, and `a` reads
    // differently once flagged: it lengthens instead of shortening. On a shared table the flag
    // survives to `a`, stage 1 finds no candidate, and the carrier is refused; per-call copies are
    // what make the same file readable. The flag lives in `self.H` rather than on the table itself
    // because that is the slot the real carrier's methods share, and `fresh()` gives every call its
    // own: a method that writes through it errors on a copy that has none, so this fixture is also
    // the only thing that proves that line is not decoration.
    const c = carrier({
      first: 'function (s) if self.H.seen then return s .. "x" end return string.sub(s, 1, 90) end',
      rawLines: ['  A = function (self) self.H.seen = 1 return function (s) return s end end,'],
    });
    const r = run(c);
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(r.k1, 'a', 'the flagged method was chosen as stage 1');
    const part = c.head.subarray(0, 90);
    assert.strictEqual(r.md5, md5(Buffer.concat([part, part])));
  });

  t('a quote inside a comment cannot pair with the container literal', () => {
    // the scanner that finds the method table is the same one that finds the blob, and a carrier's
    // banner is a comment. These three spellings each put an odd number of double quotes in a
    // comment: a scanner that read quotes without reading comments would close that quote on the
    // blob's own opening quote, which hides the `return` (so the carrier is not found at all) and
    // hands the probe a span that is not a string. A comment that never closes is the mirror case:
    // everything after it is comment, so nothing after it is a carrier either.
    const c = carrier();
    for (const comment of ['-- the author said "\n', '--[==[ the author said "\n]==]\n']) {
      const text = comment + c.text;
      const found = mvc.findCarrier(text);
      assert.ok(found && found.entry === ENTRY, 'the carrier behind ' + JSON.stringify(comment) +
        ' was not read');
      const r = mvc.recover(text, { timeoutMs: 30000 });
      assert.strictEqual(r.ok, true, JSON.stringify(r));
    }
  });

  t('a long string inside a comment is not the container', () => {
    // the container is the file's longest literal, so a long bracketed note in a comment is the one
    // shape that outranks the real blob: read as code the probe is handed the note, decodes it with
    // the carrier's own two methods, and every byte reported below would be about a sentence. The
    // md5 is what makes that visible - the roles still come out unique, so `ok` alone would not.
    const c = carrier();
    const note = '-- the vendor wrote: [[' + filler(900).map((b) => String.fromCharCode(b)).join('') + ']]';
    const r = mvc.recover(note + '\n' + c.text, { timeoutMs: 30000 });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(r.md5, md5(Buffer.concat([c.head, c.head])), 'the payload came from the note, not the blob');
  });

  t('a payload over the size cap is refused with the size reason, not a role guess', () => {
    // the two roles in the fixture are unique; only the recovered bytes are too large to read back
    // over stdout. Reporting that as an ambiguous-role refusal would tell the user something about
    // the file that the probe never complained about.
    const c = carrier();
    const r = mvc.recover(c.text, { timeoutMs: 30000, maxPayloadBytes: 100 });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'size', JSON.stringify(r));
    assert.strictEqual(String(r.bytes), String(c.head.length * 2), JSON.stringify(r));
  });

  t('a payload string whose body holds a newline still prints as one comment line', () => {
    const r = run(carrier());
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const hit = r.listed.filter((x) => x.shown.indexOf('run') === 0);
    assert.strictEqual(hit.length, 1, JSON.stringify(r.listed.map((x) => x.shown)));
    assert.strictEqual(hit[0].shown, 'run\\nonce', JSON.stringify(hit[0].shown));
  });

  t('two decoder candidates are a refusal, not a coin flip', () => {
    const r = run(carrier({ extra: 'function (s) return string.sub(s, 1, 9) end' }));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'roles');
    assert.strictEqual(String(r.firsts), '2', `firsts ${r.firsts}`);
  });

  t('a runaway stage 1 is refused before stage 2 runs', () => {
    // stage 2 is (#shorteners x #methods) calls, so an unbounded stage 1 is the abuse case the cap
    // exists for. Ten shorteners is more than the cap, and the measured difference is the second
    // number: with the cap the probe refuses after stage 1 and prints 0 for stage 2, without it the
    // same file goes on to make ten expander candidates and prints 10. Both answers refuse, so only
    // the count says which refusal the file got.
    const lines = [];
    for (let i = 0; i < 9; i++) {
      lines.push(`  f${i} = function (self) return function (s) return string.sub(s, 1, ${40 + i}) end end,`);
    }
    const r = run(carrier({ rawLines: lines }));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'roles');
    assert.strictEqual(String(r.firsts), '10', `firsts ${r.firsts}`);
    assert.strictEqual(String(r.seconds), '0', `seconds ${r.seconds}: stage 2 ran`);
  });

  t('no expander for that string is a refusal too', () => {
    // `a` still shortens, but nothing lengthens the result: 1 first, 0 seconds.
    const r = run(carrier({ second: ID }));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'roles');
    assert.strictEqual(String(r.firsts), '1');
    assert.strictEqual(String(r.seconds), '0', `seconds ${r.seconds}`);
  });

  t('a carrier with no long literal is refused before anything is called', () => {
    const r = run(carrier({ blob: Buffer.from(filler(40), 'latin1') }));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'blob');
  });

  t('a long literal that is prose is refused, not decoded', () => {
    // the alphabet test is 64 distinct printable characters; a sentence is long but not spread out.
    const prose = Buffer.from('the quick brown fox jumps over the lazy dog. '.repeat(15), 'latin1');
    const r = run(carrier({ blob: prose }));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'blob');
  });

  t('the listed strings carry no credential: a webhook token in the path is masked', () => {
    const r = run(carrier());
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.ok(r.masked >= 2, `masked ${r.masked}`);
    const joined = r.listed.map((x) => x.shown).join(' ');
    assert.ok(!joined.includes('notarealtoken'), 'a path token was listed in the clear');
    assert.ok(!joined.includes('notarealkey'), 'a query token was listed in the clear');
    assert.ok(joined.includes('discord.com') && joined.includes('/api/webhooks/'),
      `the destination itself was lost: ${joined}`);
    assert.ok(r.listed.every((x) => !/[\r\n]/.test(x.shown)), 'a listed string can break a comment line');
    assert.ok(r.urls >= 2, `urls ${r.urls}`);
  });

  t('a record shorter than four bytes is counted but not listed', () => {
    const r = run(carrier());
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.ok(r.kept > r.listTotal, `kept ${r.kept} vs listed ${r.listTotal}`);
    assert.ok(!r.listed.some((x) => x.len < 4), 'a one-byte record was listed');
  });

  t('the list is capped at 400 lines but the counts still describe the payload', () => {
    const strings = [];
    for (let i = 0; i < 430; i++) strings.push(`str_${i}_distinct_value`);
    const head = Buffer.from([].concat(...strings.map((s) => rec(s))), 'latin1');
    const r = run(carrier({ head }));
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(r.listTotal, strings.length, `listTotal ${r.listTotal}`);
    assert.strictEqual(r.listed.length, 400, `listed ${r.listed.length}`);
    assert.strictEqual(r.kept, strings.length * 2, `kept ${r.kept}: both copies are counted`);
    assert.strictEqual(r.distinct, strings.length, `distinct ${r.distinct}`);
  });

  // `--static-only` is measured through the real entry point, because the guard that keeps this run
  // from calling anything lives in deob.js, not in this module.
  const staticRun = (text) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deob_mv_s_'));
    const out = path.join(dir, 'out.lua');
    try {
      fs.writeFileSync(path.join(dir, 'in.lua'), text);
      const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'deob.js'),
        path.join(dir, 'in.lua'), '--output', out, '--static-only', '--no-devirt'],
      { encoding: 'latin1', timeout: 240000, windowsHide: true });
      return { status: r.status, err: String(r.stderr || ''),
        out: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '' };
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the temp dir is ours */ }
    }
  };
  // every sentence this analysis writes begins the same way, in either language
  const MV_LINE = '[*] MoonVeil ';

  t('--static-only keeps the carrier closed (deob.js never builds a probe)', () => {
    // this run is the user's instruction that nothing executes, so it must not print a container
    // claim - and it must still say what it left alone, which is the only half of the answer a run
    // that calls nothing is allowed to give.
    const r = staticRun(carrier().text);
    assert.strictEqual(r.status, 0, `deob.js exited ${r.status}\n${r.err.slice(0, 500)}`);
    assert.ok(r.out.length > 0, 'nothing was delivered');
    for (const needle of ['MoonVeil container', 'MoonVeil payload text', 'MoonVeil payload strings',
      'MoonVeil masking', 'MoonVeil 載荷容器']) {
      assert.ok(!r.out.includes(needle), `a static-only run printed "${needle}"`);
    }
    assert.ok(r.err.includes(MV_LINE), 'a static-only run on a carrier said nothing about it: ' +
      r.err.slice(-400));
  });

  t('the static-only carrier line is only about a file that names the brand and the shape', () => {
    // two refusals the printed sentence has to keep honouring: a file that does not name its
    // protector is not licensed to be called one, and a branded file with no carrier shape in it
    // would be named on the strength of its banner alone.
    assert.ok(staticRun(carrier().text).err.includes(MV_LINE), 'the fixture carrier got no sentence');
    const unbranded = carrier().text.replace(BANNER, '-- generated by someone else entirely\n');
    assert.ok(!staticRun(unbranded).err.includes(MV_LINE), 'a file that does not name MoonVeil was named for one');
    assert.ok(!staticRun(BANNER + 'print("nothing here")\n').err.includes(MV_LINE),
      'a branded file with no carrier shape was called a carrier');
  });
}

// ---- the two halves that never need Luau --------------------------------------------------------
// The literal scanner is the part that decides which span of the file is handed to Lua as the
// container, so it is pinned here directly: what a scan reports is the exact source text it read,
// including the quotes. A span read wrongly is not a wrong report, it is a wrong payload.
const lits = (text) => {
  const out = [];
  mvc.scanLiterals(text, (t2, lit) => { out.push(t2.slice(lit.start, lit.end)); return false; });
  return out;
};

t('an unterminated quote does not open a literal across lines', () => {
  // a short string cannot hold a raw newline, so a stray quote on one line is not allowed to close
  // on a quote two lines later: the only literal this file reports is the well-formed one.
  assert.deepStrictEqual(lits('local a = "abc\ndef"\nprint("ok")\n'), ['"ok"']);
});

t('a quote escaped inside a literal does not end the literal', () => {
  // `\"` is content, not a terminator. A carrier's encoded body is base-85 and full of both quotes
  // and backslashes, so reading an escape as a closing quote would cut the container in half.
  assert.deepStrictEqual(lits('local a = "x\\"y\\"z" .. "b"\n'), ['"x\\"y\\"z"', '"b"']);
});

t('a long-bracket literal is read whole, and a bracket that opens nothing is not one', () => {
  // `[[` and `[==[` are literals too, `t[1]` is not, and a bracket that never closes has to be
  // refused rather than read as spanning to somewhere past the end of the buffer.
  assert.deepStrictEqual(lits('local a = [[x]] local b = [==[y]==] local c = t[1] local d = [==[no end\n'),
    ['[[x]]', '[==[y]==]']);
});

t('a comment bracket that never closes hides everything after it', () => {
  // the same rule as the unterminated string, on the comment side: a `--[==[` with no `]==]` runs to
  // the end of the file, so the carrier-shaped text below it is comment and is not read as one.
  assert.strictEqual(mvc.findCarrier('--[==[ never closes\n' + carrier().text), null);
});

// The three cases below each put a whole carrier-shaped text where a scanner could find it but a
// reader of comments would not, and each is refused by exactly ONE of the three comment readers:
// the carrier scan (which is what decides the entry name), the brace walk inside the method table
// (which starts at the table's own `{` and so never sees the `--` behind it), and the long-comment
// half of the shared comment reader. A quote in a comment cannot stand in for any of them, because
// a short literal is refused across a newline - which is why the decoys here are shaped carriers.
const oneLineCarrier = (entry) => carrier().text.slice(BANNER.length)
  .replace(/\n/g, ' ').replace(`):${ENTRY}(`, `):${entry}(`);

t('a carrier written on a comment line is not the carrier', () => {
  // a file that keeps an older loader as a comment is a real shape, and naming the commented copy's
  // bootstrap method would be calling a method of a statement the interpreter never runs.
  const found = mvc.findCarrier(BANNER + '-- ' + oneLineCarrier('FAKE') + '\n' + carrier().text.slice(BANNER.length));
  assert.ok(found, 'no carrier was read');
  assert.strictEqual(found.entry, ENTRY, 'the commented-out copy was taken for the carrier');
});

t('a carrier-shaped decoy inside a long comment is not the carrier', () => {
  // the line-comment fallback cannot cover this one: with only the `--[==[ ... ]==]` half refused,
  // the reader stops at the first newline and everything under it is read as code.
  const found = mvc.findCarrier(BANNER + '--[==[\n' + oneLineCarrier('FAKE') + '\n]==]\n' +
    carrier().text.slice(BANNER.length));
  assert.ok(found, 'no carrier was read');
  assert.strictEqual(found.entry, ENTRY, 'the decoy inside the long comment was taken for the carrier');
});

t('a brace inside a comment cannot close the method table', () => {
  // matchBrace walks the table from its own `{`, so a `}` left in a comment inside it would end the
  // table early: the proto comes out too short for the method-table shape and a file that IS a
  // carrier is refused. This is the third comment reader, and the one the two above cannot cover -
  // they never walk inside the table.
  const text = carrier().text.replace('\n  a = function', '\n  -- a stray } from an older layout\n  a = function');
  const found = mvc.findCarrier(text);
  assert.ok(found, 'the carrier with a commented brace inside its table was refused');
  assert.strictEqual(found.entry, ENTRY);
  assert.ok(found.proto.includes('r = function'), 'the method table was cut short by the comment');
});

t('a record needs a printable, valid-UTF-8 body that fits in the buffer', () => {
  const parts = [
    rec('plain'),
    rec('dups'), rec('dups'),                   // both counted, listed once
    [1, 2, 0x41, 0x42],                         // 2 bytes: a candidate, below the 4-byte floor
    [1, 0],                                     // an empty body: not a record at all
    [1, 4, 0x41, 0x00, 0x42, 0x43],             // a control byte inside: refused
    [1, 3, 0xff, 0xfe, 0xfd],                   // not valid UTF-8: refused
    [1, 40, ...filler(20)],                     // longer than what follows: refused
  ];
  const r = mvc.readRecords(Buffer.from([].concat(...parts), 'latin1'));
  assert.deepStrictEqual(r.shown.map((x) => x.text), ['plain', 'dups'], r.shown.map((x) => x.text).join('|'));
  assert.strictEqual(r.kept, 4, `kept ${r.kept}`);
  assert.strictEqual(r.distinct, 3, `distinct ${r.distinct}`);
});

t('a candidate whose body holds another tag byte is refused and the inner record is listed', () => {
  // the nested 0x01 is a control byte, so a misread long length cannot survive the scan: what is
  // listed is the tighter record. This is why the header calls the list a set of candidates rather
  // than a proven instruction boundary.
  const inner = rec('text');
  const r = mvc.readRecords(Buffer.from([1, inner.length + 4, 0x7a, 0x7a, ...inner, 0x7a, 0x7a], 'latin1'));
  assert.deepStrictEqual(r.shown.map((x) => x.text), ['text'], r.shown.map((x) => x.text).join('|'));
});

// Every reason this module can answer with has to have a cause line on the other side of the wiring,
// or the delivered header says nothing about why the carrier was left alone - which is how `size`
// (the payload cap) sat unreachable behind a row table that named eight other reasons.
t('every refusal reason mvcontainer returns has a cause line in deob.js', () => {
  const mod = fs.readFileSync(path.join(__dirname, '..', 'src', 'mvcontainer.js'), 'latin1');
  const wired = fs.readFileSync(path.join(__dirname, '..', 'deob.js'), 'latin1');
  const literals = new Set();
  for (const m of mod.matchAll(/refused\('([\w-]+)'/g)) literals.add(m[1]);
  for (const m of mod.matchAll(/fail: '([\w-]+)'/g)) literals.add(m[1]);
  assert.ok(literals.size >= 7, `only ${literals.size} refusal reasons found in src/mvcontainer.js`);
  // REASONS is the module's own list of what it can answer with, and it is the only thing that names
  // the two reasons chosen by a conditional, which no literal search of this file can see. A refusal
  // path that answers with a reason not on the list is a hole in the list.
  const unlisted = [...literals].filter((k) => !mvc.REASONS.includes(k));
  assert.deepStrictEqual(unlisted, [], `reasons returned but not listed in REASONS: ${unlisted.join(', ')}`);
  const map = (wired.match(/const MV_WHY = \{([\s\S]*?)\n\};/) || [])[1];
  assert.ok(map, 'deob.js no longer has the MV_WHY reason table');
  // a key with a hyphen has to be quoted in JS and a plain one does not, so both spellings count as
  // a row; matching only the bare form once reported `no-luau` as a reason no user can read.
  const hasRow = (k) => map.includes("'" + k + "':") || map.includes('"' + k + '":') ||
    new RegExp('(^|[,\\s])' + k + '\\s*:').test(map);
  const missing = mvc.REASONS.filter((k) => !hasRow(k));
  assert.deepStrictEqual(missing, [], `refusal reasons no user can read: ${missing.join(', ')}`);
});

t('path secrets are masked and nothing else about an address is lost', () => {
  const cases = [
    ['https://discord.com/api/webhooks/123456789012345678/supersecrettokenhere',
      (o) => o.includes('discord.com') && o.includes('/api/webhooks/') && !o.includes('supersecrettokenhere')],
    ['https://h.example/api/token/abcdef0123456789', (o) => !o.includes('abcdef0123456789')],
    ['https://h.example/api/plain/path/notasecret', (o) => o.includes('notasecret')],
    ['https://user:password@a.example/x', (o) => !o.includes('password')],
    ['https://a.example/x?token=abcdef&v=2', (o) => o.includes('v=2') && !o.includes('abcdef')],
    ['not a url at all', (o) => o === 'not a url at all'],
  ];
  for (const [url, check] of cases) {
    const out = rf.redactUrl(url);
    assert.ok(check(out), `${url} -> ${out}`);
  }
});

t('a masked address still prints on one comment line', () => {
  const shown = rf.show(rf.redactUrl(WEBHOOK), 200);
  assert.ok(!/[\r\n]/.test(shown), JSON.stringify(shown));
  assert.ok(shown.includes(rf.urlMask()), shown);
});

console.log(n + ' tests passed');
if (bad.length) { console.log(`${bad.length} FAILED: ${bad.join(', ')}`); process.exitCode = 1; }

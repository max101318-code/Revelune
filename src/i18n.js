'use strict';
// Minimal message catalog. Only user-facing CLI text is translated; generated
// Luau code, its error("devirt: ...") markers and status keywords stay in English
// so other tools (and grep) keep working.
let lang = process.env.DEOB_LANG || 'zh';

// A protected script is a stranger's file, and several diagnostics quote characters that
// came out of it: the token the layout check disagreed on, the line the sandbox stopped at,
// the condition it had to guess. Printed as they are, those bytes can clear the console,
// retitle its window or fake a line this pipeline never wrote, and a control byte in the
// report header can start a line the *reader* later believes is ours. So one rule, here,
// for every place file text is shown: escape is spelled out, every other C0 control, DEL
// and the C1 block (U+0080-U+009F, which a UTF-8 file can really carry) become dots, and a
// run of ASCII whitespace (a newline trying to open a second header line included)
// collapses to one space. Names, Chinese text and emoji pass through.
// The classes are spelled out instead of using \s and trim(): the Python copies of this
// rule (auto-decompile.py, auto-obfuscate.py) have to agree character for character, and
// Python's whitespace notion includes U+0085 and U+00A0 while JavaScript's does not.
// tests/hygiene.test.js runs one corpus through both languages and compares.
const UNSAFE_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
const WS_RE = /[\t\n\v\f\r ]+/g;
function visible(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/\x1b/g, '<ESC>')
    .replace(UNSAFE_RE, '.')
    .replace(WS_RE, ' ')
    .replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g, '');
}

// visible() flattens to one line, which is right for a quote inside a sentence and wrong for
// a whole progress block. This is the same neutralisation without the reflow: tabs and line
// breaks survive so the console keeps its layout, everything that could act on the terminal
// does not.
// The pipeline holds script text as a latin1 VIEW of its bytes - one code unit per byte - and
// src/harness.js hands the sandbox's own output over in that same view. A view must never be
// written as UTF-8 (that is the double-encoding half of #75/#185), but it has to become text
// again wherever this program *says* something rather than hands it over: a console line, a
// delivered header comment, the JSON the devirtualizer reads. One conversion, view -> bytes ->
// the decoder every reader of a message already assumes. Non-UTF-8 bytes come back as U+FFFD
// here, and that is deliberate: a quote is not the user's file, and the file keeps its bytes.
function viewToText(view) {
  return Buffer.from(String(view === undefined || view === null ? '' : view), 'latin1')
    .toString('utf8');
}

const CONSOLE_UNSAFE_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
function consoleSafe(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/\x1b/g, '<ESC>')
    .replace(CONSOLE_UNSAFE_RE, '.');
}

// The per-site calls to visible()/consoleSafe() are the belt; this is the braces. Every
// message this program prints goes through one of two writes, and a future `[!]` line that
// quotes an engine's stderr, a parser's SyntaxError or the text Luau complained about would
// otherwise re-open the hole the first time someone added one without thinking. Measured
// 2026-10-07: the parse gate's own error message (`Expected identifier ... got '<ESC>'`)
// reached both the console and the delivered file's header that way.
//
// Only the two console streams are touched. Files are written with fs, so a script whose own
// bytes contain control characters is still delivered byte-for-byte - the tool neutralises
// what it *says*, never what it hands over. Buffers pass through unchanged, because a Buffer
// written to stdout is deliberate data, not a message.
let guarded = false;
function installConsoleGuard() {
  if (guarded) return;
  guarded = true;
  for (const stream of [process.stdout, process.stderr]) {
    if (!stream) continue;
    const raw = stream.write.bind(stream);
    stream.write = function write(chunk, ...rest) {
      return raw(typeof chunk === 'string' ? consoleSafe(chunk) : chunk, ...rest);
    };
  }
}

const M = {
  en: {
    usage: 'Usage: node deob.js <input.lua | input.luac | folder> [more...] [-o <output.lua>] [--static-only] [--no-devirt] [--no-astclean] [--no-beautify] [--no-static] [--config <file>] [--debug] [--detect] [--strict] [--lang en|zh]',
    invalidNumber: (f, min, max) => `[!] ${f} must be an integer from ${min} to ${max}`,
    notFound: (p) => `[!] path not found, skipping: ${p}`,
    badExt: (p, e) => `[!] unsupported extension for ${p} (expected ${e})`,
    noInputs: '[!] no valid .lua / .luau input files found',
    outputIgnored: '[!] --output is ignored for multiple inputs (each file goes into its own output/ folder)',
    parallel: (n, j) => `[*] processing ${n} file(s) with ${j} parallel jobs`,
    processing: (f) => `[*] processing ${f}`,
    failedOn: (f, m) => `[!] failed on ${f}: ${m}`,
    detected: (l, c) => `[*] obfuscator: ${l} (detected, ${c})`,
    noProtection: '[*] no protection detected: no Luraph signature, no engine token and no known feature, so the script is kept as it is and nothing is run',
    // The signature table can name the protector while this folder still has no engine for
    // it; that is a different sentence, and saying the first one over it is what bug 196 was.
    brandNoEngine: (b) => `[*] the shared signature table names this file as '${b}', but this folder has no engine for that shell: it is not run and nothing is lifted, so the script is kept as it is`,
    alreadyClean: '[*] pass-through route: nothing is run and no engine is called; what the layout pass did is announced on its own line',
    alreadyCleanBrand: (b) => `[*] pass-through route: the signature table names this file as '${b}' and no engine here lifts that shell, so nothing is run and no engine is called; what the layout pass did is announced on its own line`,
    alreadyCleanLifted: (e) => `[*] pass-through route: the file this step was handed is the result an earlier step (${e}) delivered, not the file you dropped in, so nothing is run and no engine is called; what the layout pass did is announced on its own line`,
    alreadyCleanFolded: '[*] not a pass-through after all: this file\'s own text holds a string pool the folder can read, so the text below is rewritten in place (still nothing run, still no engine called)',
    hdrFoldedRoute: 'no protector was detected in this file (no Luraph signature, no engine token, no known protection feature), so no engine ran and the script was never executed; what this step did is the static pass named above - text-on-text rewriting of values already computed inside the file, nothing fetched',
    hdrAlreadyCleanLifted: (e, laid) => `this step did not receive your original file: what it was handed is the result an earlier step of the same run (${e}) delivered, which is why nothing is detected any more - the lifting was done by that step, not by this one. Nothing was executed and no engine was called here; the text below is ${laid ? 'that intermediate with its layout tidied, its token stream compared one by one against the file this step received' : 'that intermediate byte for byte - this step changed nothing in it, the layout included'}`,
    hdrAlreadyCleanLiftedCleaned: (e, n, laid) => `this step did not receive your original file: what it was handed is the result an earlier step of the same run (${e}) delivered. Nothing was executed and no engine was called here; it removed ${n} local self-assignment(s) that assign a local parameter or upvalue to itself, then ${laid ? 'tidied the layout' : 'kept the layout'}. Globals, fields and multi-assignments were not removed`,
    hdrAlreadyClean: 'no protection was detected in this file (no Luraph signature, no engine token, no known protection feature), so there was nothing to lift and the script was never executed; the text below is the input itself with its layout tidied, and its token stream was compared one by one against the input',
    hdrAlreadyCleanAsIs: 'no protection was detected in this file (no Luraph signature, no engine token, no known protection feature), so there was nothing to lift and the script was never executed; the text below is your input byte for byte - this step changed nothing in it, the layout included',
    hdrAlreadyCleanRemote: 'no protection was detected in this file (no Luraph signature, no engine token, no known protection feature), so there was nothing to lift and the script was never executed - but the status is not "fully resolved": this file contains one provable chain in which text fetched from a URL is handed to loadstring/load, so the code that chain runs is not inside it (the addresses are listed below). That sentence is about the chain, not a claim that the file carries no code of its own - how much of the program is already here is not something a single file can show. What follows is the input itself, at most with its layout tidied',
    hdrLiftUnproven: (e) => `lift source: the step before this one (${e}) is a static devirtualizer that cannot show its own output is the whole program - a statement it dropped and a statement it restored look the same to it. This step found no shell left in these bytes, and that is not the same claim as your whole program being here: what that step never wrote down cannot come back, so the status line above is capped at "partially resolved". To let another engine try the rest, drop the ORIGINAL obfuscated file in again`,
    hdrEnginesMissing: (e) => `missing readers: this file's own plan names ${e}, and this machine never registered it (its host runtime was not found). Those steps did not run at all, so the status above is capped at "partially resolved". Install the runtime those engines need (or run on a machine that has it) and drop the ORIGINAL obfuscated file in again - not the file we handed back`,
    hdrEnginesUnnamed: () => `a reader this machine could not name (the key arrived in a shape we will not print)`,
    hdrBrandKept: (b, laid) => `this file IS named by the '${b}' row of this folder's signature table (src/signatures.json), so it is not an unprotected script - it is a shell this folder has no engine for; nothing was executed and nothing was lifted, and the text below is ${laid ? 'the input with its layout tidied, its token stream compared one by one against the input' : 'your input byte for byte - this step changed nothing in it, the layout included'}`,
    headerSplit: '[*] header comment ran into the code: split it',
    bomStripped: '[*] the file begins with a UTF-8 byte-order mark: the tools are run on a copy without it',
    utf16Transcoded: (w) => `[*] the file is UTF-16 (${w}, what Notepad saves as "Unicode"): it was converted to UTF-8 before anything read it`,
    prevReportReplaced: (n) => `[*] this file already carried this tool's own report block (${n} lines) at the top: it has been replaced by the report below, so re-dropping the same file never stacks a second one`,
    keptForeignTarget: (was, now) => `[!] ${was} already exists and its first line is not this tool's report, so that file was left exactly as it is and this run delivers to ${now}`,
    keptSampleTarget: (was, now) => `[!] ${was} already exists and it sits in this tool's own sample/output answer folder, so that file is a reference answer kept for comparison: it was left exactly as it is and this run delivers to ${now}`,
    hdrEmptyFile: 'the input file has no Lua code in it (it is empty, or only a byte-order mark), so there was nothing to restore and nothing was executed',
    result: (f, s) => `[+] result: ${f} (${s})`,
    noResult: (f) => `[!] no result for ${f}`,
    done: (s, f, n) => `[*] done: ${s} succeeded, ${f} failed out of ${n}`,
    statusLine: (a, b, c, d) => `[*] status: ${a} fully, ${b} partially, ${c} trace-only, ${d} unresolved`,
    fatal: (m) => `[!] Fatal error: ${m}`,
    hdrStub: 'unresolved runtime stubs', hdrSucc: 'unresolved successors', hdrOther: 'other devirt guards',
    hdrExcluded: 'protos this run left out of the conservation count',
    hdrExcludedWhy: 'this is not an error code and nothing has to be installed: the number above counts protos of the Luraph loader VM that this run skipped as "not part of the script" without ever reading them, so this file cannot be signed fully restored. To try again, drag the ORIGINAL file - never this delivered one',
    hdrVmSignal: (list) => `unresolved VM structure in the delivered text: ${list}`,
    hdrVmWhy: 'the lines above are an opcode dispatch loop / program counter that survived into this file - a hand-written VM nobody lifted, not restored source. Nothing here was executed to find them; the status is capped at "partially resolved" because this file is still a program that runs an interpreter. Drag the ORIGINAL obfuscated file to try another reader',
    hdrTrace: 'NOTE: devirtualization did not finish - this file is only the behaviour trace, not a restored script',
    hdrNoDevirt: 'NOTE: this file was never devirtualized - no lifter ran on it, so what follows is only the behaviour trace (what the script did while it ran), not a restored script',
    hdrNoFeature: 'NOTE: no known protection feature was found in the code itself, so nothing was stripped from it; the source you want is in the ORIGINAL file - a behaviour trace is by construction a smaller document than the script it ran',
    hdrRunStatus: 'the sandbox run stopped at the line above: the code after it never executed, so this file covers only what the run reached. A count of 0 below means no unresolved marker survived into the text, NOT that the script is fully restored',
    hdrAssumed: 'comparisons the sandbox could not decide and assumed an outcome for (this file can only contain the branch that was taken)',
    hdrCoverage: 'bytecode constants the instruction stream references and this file contains (strings/numbers)',
    hdrCoverageFail: 'bytecode constants the instruction stream references but this file does NOT contain (strings/numbers) - statements were lost, so this is not a full restore',
    hdrCoverageUnknown: 'NOTE: the constant-coverage check could not verify this file (input bytecode format not modelled, or the decompiled bytecode was a chain intermediate this run no longer holds) - an unverified file is not signed fully restored',
    runStopped: (s) => `[!] the run stopped early: ${s}; the restore can only cover what it reached`,
    hdrMarkers: 'Luraph v15 macro/attribute names in this file',
    hdrMarkersNote: 'the list above is the template this Luraph build ships; the author\'s own choices reach the VM as `LPH_ATTRIBUTES(...)` varargs and are not recoverable from a restored file, so this is not the enabled-protection set',
    hdrMacroBlock: 'marker prelude dropped (identity macros only, nothing referenced them)',
    devirtBudget: (s) => `[*] large input: every devirtualization round now gets up to ${s}s before it is cut off`,
    plan1: (l) => `[*] PLAN 1 - known obfuscator: ${l}; using the enhanced engine`,
    plan2: '[*] PLAN 2 - unknown obfuscator: fingerprinting its features automatically',
    plan2Brand: (l) => `[*] PLAN 2 - brand recognised (${l}), but this tool has no engine or static decoder for it: falling back to behaviour tracing`,
    hybrid: (n) => `[*] HYBRID - ${n} obfuscator signatures matched; engines will be cascaded`,
    hybridNext: (name) => `[*] hybrid cascade: outer layer stripped, handing output to engine ${name}`,
    nestedLayer: (label) => `[*] second layer found inside the engine output: ${label}; running the built-in devirtualizer on it`,
    engineStage1: (name, file) => `[+] ${name} stripped its layer but the next engine could not read the result: the stripped bytecode was kept as ${file}`,
    nestedFail: (m) => `[!] the second layer could not be devirtualized (${m}); keeping the stripped outer layer`,
    hdrNested: (n) => `layers peeled in this run: ${n}`,
    planFeat: (id, note) => `[*]   feature: ${id} - ${note}`,
    planNoFeat: '[*]   no known protection features found',
    staticTry: (n) => `[*] static recovery pass: ${n}`,
    staticOk: (st) => `[+] strings decrypted ${st.strings}, call sites replaced ${st.replaced}, constants folded ${st.folded}, expression-VM calls inlined ${st.vmInlined}, junk conditions removed ${st.junkRemoved}`,
    luaxenPass: (st) => `[+] LuaXen shell lifted: ${st.numbers} numeric proxy(ies) and ${st.strings} string proxy(ies) rewritten in place as the literal they compute, ${st.consts} plain constant expression(s) folded, ${st.loops} flat state loop(s) unwrapped into straight-line code${st.refused ? `, ${st.refused} left untouched` : ''} - arithmetic and control flow already written in this file, nothing was executed`,
    staticFail: (r) => `[!] static pass did not apply: ${r}`,
    staticTrace: '[*] falling back to running the script in the sandbox (behaviour trace)',
    staticNoTrace: (b) => `[!] the static pass registered for '${b}' refused, and this folder has nothing else for that shell: the script is NOT run, what is delivered is the input as it was`,
    staticOnly: '[*] static-only mode: no matching decoder; formatting without executing the input',
    hdrStaticOnly: 'NOTE: static-only mode did not execute the input; no matching decoder was available.',
    traceFailed: (m) => `[!] behaviour trace gave up: ${m}; falling back to a static cleanup that never runs the input`,
    hdrTraceFailed: 'NOTE: the behaviour trace produced nothing, so NOTHING was devirtualized. The body below is the original script with constant folding and layout only; its obfuscation is still in place.',
    verifyRevert: (m) => `[!] the cleaned text no longer parses as Luau (${m}); handing over the version from before that cleanup`,
    verifyBothBad: (m) => `[!] Luau cannot parse even the text from before this step's cleanup (${m}); no version of it parses, so there was nothing to revert to`,
    hdrVerifyReverted: (m) => `NOTE: Luau could not parse the cleaned version (${m}), so the text below is the output from BEFORE that cleanup pass. No code was executed to produce it.`,
    hdrVerifyUnparseable: (m) => `NOTE: Luau cannot parse even the uncleaned text of this step (${m}); nothing here could be reverted to a version that parses. This describes the text this step produced - it is not a claim that the file you fed in was already broken.`,
    verifySkipped: '[!] no Luau verifier (bin/luau-ast) was found, so the parse gate did not run this time; the readablest candidate is still used, but nothing checked it against the parser',
    hdrVerifySkipped: 'NOTE: this file was written without bin/luau-ast available, so the gate that proves the text still parses as Luau did not run. The cleanup and layout below were checked by token-by-token comparison only. Put bin/luau-ast back (re-extract that one file from the zip) to re-enable the gate.',
    aliasTable: (m) => `[*] library aliases recovered: ${m}`,
    hdrAliases: (m) => `library aliases in this file: ${m} (each group is that declaration itself; the name is that library where the declaration is in scope, and an inner block may declare the same name for something else)`,
    ladderTable: (m, n, total) => `[*] MoonVeil binding sites read: ${n} of ${total} wrap a standard library function (${m})`,
    hdrLadders: (m, n, total) => `MoonVeil binding sites: ${n} of the ${total} in this file provably wrap a named library function (${m}). Each claim is about that one expression at that one site, not about the letter - the same name is rebound to something else a few lines later. The other ${total - n} sites could not be read and are not claimed.`,
    mvTable: (k1, k2, size, md5, kept) => `[*] MoonVeil container: ${k1} then ${k2} gave ${size} byte(s) (md5 ${md5}); ${kept} readable string record(s) in them`,
    mvRefusedTable: (why) => `[*] MoonVeil container: not recovered (${why})`,
    mvStaticClosed: '[*] MoonVeil container: the file opens as a carrier; --static-only means its decoders were not called, so nothing was read out of it',
    hdrMvContainer: (k1, k2, entry, size, md5) => `MoonVeil container: the script this run was handed is a MoonVeil carrier, and the payload it hides was recovered offline by calling the carrier's own two decoder methods (${k1}, then ${k2}) - ${size} bytes, md5 ${md5}. The method the carrier uses to start itself (${entry}) was never called, so the VM did not run and the probe had no Roblox environment in it. THIS IS NOT DECOMPILED SOURCE: those bytes are the VM's own stream and its instructions are NOT restored. They are not in the file below either; this section is what the carrier keeps hidden from you.`,
    hdrMvStrings: (kept, distinct, listTotal, more) => `MoonVeil payload text: ${kept} position(s) in those bytes read as a string record (0x01, then a length byte, then that many UTF-8 bytes), ${distinct} different content(s), ${listTotal} listed below by offset into the payload${more}.`,
    hdrMvFraming: 'NOTE: the list is a set of candidates picked by that length prefix, not a proven instruction boundary. A packed walk of the same bytes desyncs partway through, so a record here can be two bytes that only look like a length, and a real string can still be missing from the list.',
    hdrMvMasked: (n) => `MoonVeil masking: ${n} listed string(s) is an address whose credential was masked - a query parameter named like a key or token, and every path segment after one named like a webhook or token (Discord's address puts the secret in the path, where a query rule cannot reach it). A delivered header is a file that gets screenshotted, so what is kept is the destination and the shape, not the secret.`,
    hdrMvRefused: (why) => `MoonVeil container: not recovered (${why}). The carrier was left exactly as this run received it, and nothing else about this run changed.`,
    mvWhyShape: 'the file does not open as a carrier: no `return { <method table> }:<start>(...)` shape could be read',
    mvWhyBlob: 'no long literal with an encoded alphabet was found in it (the container needs one of 512+ characters)',
    mvWhyRoles: 'the two decoder roles were not unique - one stage had no candidate or more than one, and guessing which decoder to run would be inventing a payload',
    mvWhyTimeout: 'the probe ran out of its time budget (20s) and was stopped',
    mvWhyCrash: 'the probe itself did not finish cleanly',
    mvWhyLength: 'the bytes the probe returned did not match the length it reported',
    mvWhyHex: 'the bytes the probe returned could not be read back',
    mvWhyNoLuau: 'this machine has no Luau runtime (bin/luau.exe), so the container was never attempted',
    mvWhySize: 'the recovered payload was larger than 4 MB, and reading that back over stdout is not a recovery',
    hdrMvListHeader: 'MoonVeil payload strings, by position: offset  bytes  text (offsets are inside the recovered payload, not inside this file)',
    remoteTable: (lvl, nUrls, decoded, pools, strings) => `[*] code from outside this file (${lvl}): ${nUrls} address(es)${decoded ? `, ${decoded} of them only after folding the in-file byte pool` : pools ? ', but folding exposed no additional address' : ''}; pools folded ${pools}, strings recovered ${strings}`,
    roleTable: (nExec, nUrls, nMut) => `[*] of those, ${nExec}/${nUrls} address(es) are provably handed to a string-executing call${nMut ? `, ${nMut} of them rewritten by this file before the call (what is listed is a prefix)` : ''}`,
    roleDetail: (nSent, nPref) => `[*] ${nSent ? `${nSent} address(es) stand in the Url field of a request table this file builds` : ''}${nSent && nPref ? ', ' : ''}${nPref ? `${nPref} address(es) are followed by .. in the file (only the start of the string is listed)` : ''}`,
    hdrRemoteProven: (via, urls, nUrls, foldNote) => `code from OUTSIDE this file: this script fetches text over the network at run time and hands it to loadstring/load, and the edge between the fetch and that call is provable inside this file (${via}). ${nUrls} address(es) are visible here: ${urls}. ${foldNote} This is NOT a claim that the file is a protector shell: a plain script that loads its modules from a URL is the same shape. But part of the program that actually runs is not inside this file, so "fully resolved" cannot apply to it, and this tool will not fetch anything on its own - if you want the rest, paste one of the addresses above back in as an input.`,
    hdrFoldNew: (decoded, pools, strings) => `${decoded} of them appear only after this file's own byte pool is folded (pools ${pools}, strings ${strings}) - arithmetic on literals already in the file; nothing was executed and nothing was fetched.`,
    hdrFoldDup: (pools, strings) => `folding this file's ${pools} pool(s) (${strings} string(s)) exposed NO additional address: every address the fold produced was already written in plaintext in the file, so "only visible after folding" would be false here - the strings themselves are still recovered content, and the fold is arithmetic on literals already in the file; nothing was executed and nothing was fetched.`,
    hdrFoldNoAddr: (pools, strings) => `this file's ${pools} pool(s) folded to ${strings} string(s) and none of them is an address, so every address above comes from the file's own plaintext - the strings are still recovered content; arithmetic on literals already in the file, nothing was executed and nothing was fetched.`,
    hdrFoldNone: 'this file folded out no byte pool (there was none in this shape, or one this folder could not read), so every address listed above is plaintext already in the file.',
    stringFoldTable: (n, kept, decoders, carriers) => `[*] in-place string fold: ${decoders} decoder(s) read out of this file's own tables, ${n} call(s) rewritten as the string they compute${kept ? `, ${kept} left as the call it was` : ''}${carriers ? ` (inside ${carriers} long-string carrier(s))` : ''}; nothing was executed and nothing was fetched`,
    stringFoldKept: '[*] the string fold produced a file Luau would not read, so the delivered text keeps its decoder calls',
    hdrStringFold: (n, kept) => `string fold: ${n} decode call(s) in this file were replaced, in place, by the literal the file's own decoder tables compute for them${kept ? `; ${kept} call(s) could not be proved and are untouched` : ''}. The replacement is text-on-text arithmetic on numbers already in this file - nothing was executed and nothing was fetched, and the decoder itself is still in the file, so the script still runs the same program.`,
    hdrRemoteNamed: (urls, nUrls, apis, execCalls) => `this file holds ${nUrls} address(es), an HTTP-fetch API (${apis}) and ${execCalls} loadstring/load call(s), but no provable edge between the fetched text and a string-executing call is visible here, so it is NOT claimed that the fetched text is what runs. Addresses visible here: ${urls}. Nothing was executed and nothing was fetched.`,
    hdrRemoteStrings: (list, more) => `strings recovered from this file's own byte pool by folding it (no execution, no fetch): ${list}${more}`,
    hdrRemoteRoles: (execList, nExec, otherList, nOther) => `address by address, from the values inside this file: handed to a string-executing call = ${execList} (${nExec}). Not shown reaching such a call inside this file = ${otherList} (${nOther}) - that second group is not a claim those addresses go unused, only that this file never shows their response arriving at a loadstring/load call.`,
    hdrRemoteRolesAll: (execList, nExec) => `address by address, from the values inside this file: every address listed above is handed back to a string-executing call (${execList}, ${nExec}).`,
    // what a masked credential is replaced with on the print path (src/remotefold.js reads it,
    // src/mvcontainer.js goes through that one helper): a mask is a printed word, so it lives
    // here and not in a module constant - a constant is how an English run printed a Chinese token.
    urlMask: '<masked>',
    hdrRoleNone: 'this file provably feeds fetched text into a string-executing call, but none of the addresses above can be tied to that call by following the values inside this file, so no address is given a role here.',
    hdrRoleMutated: (list, n) => `${n} of the executed address(es) are rewritten by the file itself before the call (${list}) - concatenation or a substitution that this pass can see but cannot evaluate. So what is proven is the prefix; the URL actually requested can be longer, with parameters the file assembles at run time.`,
    hdrRoleSent: (list, n) => `${n} address(es) are written in this file inside the Url field of a table that is handed to a requester (${list}) - this file puts those addresses on the OUTGOING side of the wire, as a request it makes, not as text arriving to be run. This line does not say the same address is never also fetched and executed (both can hold at once, and each line counts only its own list), and it cannot tell what the request is for: a status beacon, a key server and a game API are the same shape in the text.`,
    hdrRolePrefixed: (list, n) => `${n} address(es) are written in this file as a literal followed straight by the concatenation operator (${list}) - the rest of the string is assembled at run time, so what is listed here is the beginning of what the file builds, NOT an address you can paste back as the whole request. This line does not claim that string is used as a request either.`,
    hdrRemoteBehaviour: (nExec) => `about behaviour: this file runs text it receives back, so the program that executes is decided by that response, not by the words in this file - that is what a loader does, and it is claimed here only for the ${nExec} address(es) above. It is NOT claimed that this file has no code of its own (that cannot be proven from a single file, and a script that only loads a library from a URL is the same shape), nothing was fetched, and no executor was imitated.`,
    staticStopped: (s) => `[*] cleanup stopped after ${s}s (budget reached); what it had already recovered is kept`,
    staticBloat: (n) => `[!] ${n} cleanup edits would have made the file bigger; growth is never a recovery, so they were dropped`,
    hdrStaticStopped: (s) => `NOTE: the cleanup was cut off after ${s}s of budget on this file; the numbers above are only what it finished before stopping.`,
    hdrStaticBloat: (n) => `NOTE: ${n} cleanup edits were dropped because they made the file larger; junk injection looks like growth, and growth is not a recovery.`,
    compileLimit: '[!] the sandbox could not even compile this script (Luau allows 200 live locals per function); a static pass is the only way to read it',
    hdrObf: 'obfuscator', hdrStaticPass: 'static pass', hdrStats: 'recovered', hdrNote: 'NOTE: the obfuscator runtime (string decoder, tamper checks) is still at the top of this file; the program logic below it is readable. Output was not executed or verified.',
    hdrNoteLuaxen: (st) => `NOTE: this pass rewrote only what it could compute from the values already written in the file; nothing was executed.${st.loops ? ` ${st.loops} flat state loop(s) were provably linear and became straight-line code, and every chain it could not prove was left exactly as it was. This shell is lifted; the generator can still carry layers this folder has no rule for.` : ' The flat control flow itself is still in every function (local state = N, while <constant> do, if state == N then), so this is one shell lifted, not the obfuscation.'} Output was not executed or verified.`,
    bytecodeDetected: (l) => `[*] compiled input: ${l}`,
    bytecodeNoEngine: '[!] input is bytecode but no decompiler engine is enabled; see README_ENGINES.md (unluac_java / luau_decompiler_rs / clua_decompiler). The original bytes were kept below the header.',
    hdrBytecode: 'NOTE: the input is compiled bytecode and no decompiler engine was available, so it could not be decompiled; the original bytes follow this header.',
    astcleanDone: (f, s, d, u) => `[+] AST cleanup: ${f} constants folded, ${s} expressions simplified, ${d} dead branches removed, ${u} blocks unwrapped`,
    beautified: (n, k) => `[+] layout: rewrote ${n} line(s); all ${k} tokens verified identical before and after (src/equivcheck.js)`,
    beautifyRefused: (why, d) => `[!] the re-indent changed the ${why} token stream (${d}); handing over the file as the cleanup left it, unformatted`,
    layoutNotDelivered: '[!] layout NOT delivered: the re-indented version did not pass the Luau parse gate, so these bytes keep the layout of the input',
    configLoaded: (p) => `[*] config loaded: ${p}`,
    FULLY_RESOLVED: 'fully resolved', PARTIALLY_RESOLVED: 'partially resolved', TRACE_ONLY: 'trace only', UNRESOLVED: 'unresolved',
  },
  zh: {
    usage: '用法: node deob.js <輸入.lua | 輸入.luac | 資料夾> [更多檔案...] [-o <輸出.lua>] [--static-only] [--no-devirt] [--no-astclean] [--no-beautify] [--no-static] [--config <檔案>] [--debug] [--detect] [--strict] [--lang en|zh]',
    invalidNumber: (f, min, max) => `[!] ${f} 必須是 ${min} 到 ${max} 之間的整數`,
    notFound: (p) => `[!] 找不到路徑，已略過: ${p}`,
    badExt: (p, e) => `[!] 不支援的副檔名 ${p}（需要 ${e}）`,
    noInputs: '[!] 找不到有效的 .lua / .luau 輸入檔',
    outputIgnored: '[!] 多個輸入時會忽略 --output（每個檔案各自輸出到 output/ 資料夾）',
    parallel: (n, j) => `[*] 以 ${j} 個平行工作處理 ${n} 個檔案`,
    processing: (f) => `[*] 處理中: ${f}`,
    failedOn: (f, m) => `[!] 處理失敗 ${f}: ${m}`,
    detected: (l, c) => `[*] 混淆器: ${l}（已偵測，信心 ${c}）`,
    noProtection: '[*] 沒有偵測到保護：既無 Luraph 特徵、也無引擎簽名與已知保護特徵，所以腳本原樣保留，不會執行它',
    brandNoEngine: (b) => `[*] 共用簽名表把這檔列為「${b}」：它不是沒保護的腳本，只是本資料夾沒有能剝這層殼的引擎，所以不會執行它，也沒有還原任何東西，內容原樣保留`,
    alreadyClean: '[*] 直接交付：走「沒有保護」這條路（不執行、也不呼叫任何引擎），排版有沒有動過會另外說明',
    alreadyCleanBrand: (b) => `[*] 直接交付：簽名表把這檔列為「${b}」，而本資料夾沒有能剝這層殼的引擎，所以不執行、也不呼叫任何引擎，排版有沒有動過會另外說明`,
    alreadyCleanLifted: (e) => `[*] 直接交付：這一步拿到的檔案是同輪前面那一步（${e}）交出的結果，不是你原本丟進來的檔案，所以不執行、也不呼叫任何引擎，排版有沒有動過會另外說明`,
    alreadyCleanFolded: '[*] 這一步不是原樣交付：這個檔案自己的文字裡有一張讀得懂的字串編碼表，所以下面這份是就地改寫過的（一樣沒有執行、沒有呼叫引擎）',
    hdrFoldedRoute: '本檔沒有偵測到保護器特徵（既無 Luraph 特徵、也無引擎簽名與已知保護特徵），所以沒有呼叫任何引擎、腳本也從未被執行；這一步做的只有上面標明的靜態規則——拿檔案裡已有的內容改寫文字，沒有抓取任何東西',
    hdrAlreadyCleanLifted: (e, laid) => `這一步收到的不是你原本的檔案：是同一輪裡前面那一步（${e}）交出的還原結果，所以「偵測不到保護」是那一部做的，不是這一步做的。這一步沒有執行任何東西、也沒有呼叫任何引擎；下面這份${laid ? '是那一份中間檔整理排版後的樣子，token 序列已逐個比對回這一步收到的檔案' : '就是那一份中間檔，逐字未改，連排版在內這一步都沒有動過任何一個位元組'}`,
    hdrAlreadyCleanLiftedCleaned: (e, n, laid) => `這一步收到的不是你原本的檔案：是同一輪裡前面那一步（${e}）交出的還原結果。這一步沒有執行任何東西、也沒有呼叫任何引擎；它移除了 ${n} 處可證明為區域參數或 upvalue 的自我指定，然後${laid ? '整理了排版' : '保留原排版'}。全域、欄位與多重指定都沒有移除`,
    hdrAlreadyClean: '本檔沒有偵測到任何保護（既無 Luraph 特徵、也無引擎簽名與已知保護特徵），所以沒有東西需要剝除，腳本也從未被執行；下面這份就是原始輸入本身，只整理了排版，token 序列已逐個比對回輸入',
    hdrAlreadyCleanAsIs: '本檔沒有偵測到任何保護（既無 Luraph 特徵、也無引擎簽名與已知保護特徵），所以沒有東西需要剝除，腳本也從未被執行；下面這份就是你輸入的檔案，逐字未改，連排版在內這一步都沒有動過任何一個位元組',
    hdrAlreadyCleanRemote: '本檔沒有偵測到任何保護（既無 Luraph 特徵、也無引擎簽名與已知保護特徵），所以沒有東西需要剝除，腳本也從未被執行—但狀態不是「完全還原」: 這個檔案裡有一條可證明的鏈，把從網址抓回來的文字交給 loadstring/load 執行，所以那條鏈執行的程式碼不在這個檔裡（位址列在下方）。這句話只講那條鏈: 這個檔案本身還帶了多少會跑的程式碼，單一檔案證明不了，這裡也不假設。下面這份就是原始輸入本身，最多只整理了排版',
    hdrLiftUnproven: (e) => `提升來源: 這一步之前那一步（${e}）是靜態去虛擬化，它自己證明不了交回來的就是完整的程式——它漏掉的語句與它還原的語句，在它眼裡長得一模一樣。這一步在下面這份文字裡找不到還存在的殼，這不等於你的程式全部回來了：那一步沒有寫進檔案的內容，這一步補不回來，所以上面的狀態封頂在「部分還原」。要讓其他引擎試著處理剩下的部分，請把原本那支混淆檔再丟進來一次`,
    hdrEnginesMissing: (e) => `缺少讀者: 這一檔自己的棒次表點名了 ${e}，但這台電腦沒有註冊它（找不到它要的執行環境，例如 unluac 要有 Java）。那幾步根本沒有跑，所以狀態封頂在「部分還原」。請先裝好那幾台要的執行環境（或換一台裝好的電腦），再把原本那支混淆檔拖進來一次——不要拿我們交還的這份去跑`,
    hdrEnginesUnnamed: () => `一台列不出名字的讀者（傳來的名字不合這一步願意列印的形狀）`,
    hdrBrandKept: (b, laid) => `本檔被本資料夾的簽名表（src/signatures.json）列為「${b}」保護檔：它不是沒有保護的腳本，而是這裡沒有對應引擎的那種殼。這一步沒有執行它，也沒有還原任何東西；下面這份${laid ? '就是原始輸入本身，只整理了排版，token 序列已逐個比對回輸入' : '就是你輸入的檔案，逐字未改，連排版在內這一步都沒有動過任何一個位元組'}`,
    headerSplit: '[*] 檔頭註解與程式碼黏在一起，已拆開',
    bomStripped: '[*] 檔案開頭有 UTF-8 位元組序記號（BOM）：工具改用去掉它的副本執行',
    utf16Transcoded: (w) => `[*] 檔案是 UTF-16（${w}，也就是記事本的「Unicode」存檔）：讀取之前已轉成 UTF-8`,
    prevReportReplaced: (n) => `[*] 這一檔開頭本來就帶著本工具上一輪寫的報告區塊（${n} 行）：已改成下面這一份，所以同一檔重複丟不會越疊越多`,
    keptForeignTarget: (was, now) => `[!] ${was} 已經存在，而它的第一行不是本工具的報告：那不是從這裡寫出來的檔，所以原檔保留不動，這一次交付到 ${now}`,
    keptSampleTarget: (was, now) => `[!] ${was} 已經存在，而它在這個工具自帶的 sample/output 答案資料夾裡：那一份是留下來比對的參考答案，所以原檔保留不動，這一次交付到 ${now}`,
    hdrEmptyFile: '這個檔案裡沒有任何 Lua 程式碼（它是空檔，或只有一個位元組序記號），所以沒有東西需要還原，也沒有執行任何程式',
    result: (f, s) => `[+] 結果: ${f}（${s}）`,
    noResult: (f) => `[!] ${f} 沒有產生結果`,
    done: (s, f, n) => `[*] 完成: ${n} 個檔案中 ${s} 成功、${f} 失敗`,
    statusLine: (a, b, c, d) => `[*] 狀態: 完全還原 ${a}、部分還原 ${b}、僅行為追蹤 ${c}、未還原 ${d}`,
    fatal: (m) => `[!] 嚴重錯誤: ${m}`,
    hdrStub: '未還原的 runtime stub', hdrSucc: '未還原的 successor', hdrOther: '其他 devirt 保護標記',
    hdrExcluded: '這一輪從守恆計數裡排除掉的原型體',
    hdrExcludedWhy: '這一行不是錯誤代碼，也不需要另外裝任何東西：上面那個數字是 Luraph 載入器自己的原型體，這一輪以「不是腳本的一部分」為由跳過、沒有任何解碼流程讀過它們，所以這一份不能簽完全還原。要再試一次請再拖一次您的原始檔，不要拖這份交付檔',
    hdrVmSignal: (list) => `交付檔內仍有未還原的 VM 結構: ${list}`,
    hdrVmWhy: '上面這幾行是還留在檔案裡的 opcode 派發迴圈／程式計數器——是一台沒有人解開的自寫 VM，不是還原好的原始碼。找到它們的過程沒有執行任何東西；狀態封頂在「部分還原」，因為這份檔案仍然是一套會跑直譯器的程式。請再拖一次原始的混淆檔，試試別的讀取器',
    hdrTrace: '注意: 去虛擬化未完成 - 這支檔案只是行為追蹤（VM 實際做過的事），不是還原好的腳本',
    hdrNoDevirt: '注意: 本檔沒有經過去虛擬化 - 沒有任何解碼流程在它身上執行過，下面只是行為追蹤（腳本跑過時做過的事），不是還原好的腳本',
    hdrNoFeature: '注意: 程式碼裡找不到任何已知的保護特徵，所以這一層沒有東西被剝除；你要的原始碼在原檔裡，行為追蹤一定比原檔短',
    hdrRunStatus: '沙盒執行在上面那行標明的位置停住：後面的程式碼從未跑到，所以本檔只涵蓋執行到的部分。下面的計數為 0 只代表文字裡沒有殘留的未還原標記，不代表腳本已經完整還原',
    hdrAssumed: '沙盒無法判定、只能假設結果的比較（本檔只可能包含有跑到的那一支）',
    hdrCoverage: '位元組碼指令流有引用、而且在本檔裡找得到的常數（字串／數字）',
    hdrCoverageFail: '位元組碼指令流有引用、但本檔裡找不到的常數（字串／數字）——有陳述句被丟掉了，所以這不是完全還原',
    hdrCoverageUnknown: '注意: 常數覆蓋檢查無法驗證這支檔案（輸入的位元組碼格式不在建模範圍內，或反編譯的是鏈中中繼檔、本輪已不留存）——未經證實的檔案不簽完全還原',
    runStopped: (s) => `[!] 執行提前停止: ${s}；這次還原只能涵蓋跑到的部分`,
    hdrMarkers: '本檔出現的 Luraph v15 巨集/屬性名稱',
    hdrMarkersNote: '上面這份只是這版 Luraph 附的模板名單；作者實際開了哪些保護是 `LPH_ATTRIBUTES(...)` 用變參送進 VM 的，還原之後讀不回來，所以這不等於「已啟用的保護清單」',
    hdrMacroBlock: '已移除屬性標記預設區（內容只有恆等巨集，且檔案內沒有人引用它們）',
    devirtBudget: (s) => `[*] 檔案較大: 每輪去虛擬化的上限提高到 ${s} 秒`,
    plan1: (l) => `[*] 方案 1 - 已知混淆器: ${l}；使用增強版引擎`,
    plan2: '[*] 方案 2 - 未知混淆器：自動辨識它的保護特徵',
    plan2Brand: (l) => `[*] 方案 2 - 品牌已辨識（${l}），但本工具沒有它的專屬引擎或靜態解碼器：改用行為追蹤`,
    hybrid: (n) => `[*] 混合混淆 - 偵測到 ${n} 種混淆器特徵；將依序串接引擎處理`,
    hybridNext: (name) => `[*] 混合串接：外層已剝除，把輸出交給引擎 ${name} 繼續`,
    nestedLayer: (label) => `[*] 引擎輸出裡還有第二層: ${label}；改用內建去虛擬化處理它`,
    engineStage1: (name, file) => `[+] ${name} 已經剝掉它那一份，可是下一個引擎讀不了它的結果：剝好的位元組碼保留在 ${file}`,
    nestedFail: (m) => `[!] 第二層無法去虛擬化（${m}）；保留已剝掉的外層`,
    hdrNested: (n) => `這次剝掉的層數: ${n}`,
    planFeat: (id, note) => `[*]   特徵: ${id} - ${note}`,
    planNoFeat: '[*]   沒有找到已知的保護特徵',
    staticTry: (n) => `[*] 靜態還原: ${n}`,
    staticOk: (st) => `[+] 解密字串 ${st.strings} 個、替換呼叫 ${st.replaced} 處、折疊常數 ${st.folded} 處、還原表達式 VM ${st.vmInlined} 處、移除垃圾條件 ${st.junkRemoved} 處`,
    luaxenPass: (st) => `[+] LuaXen 外殼剝除: ${st.numbers} 個數字代理、${st.strings} 個字串代理已就地改寫成它們算出的字面值，${st.consts} 處寫在明面上的常數算式已摺疊，${st.loops} 個壓平的狀態迴圈已拆成循序程式碼${st.refused ? `，${st.refused} 處保持原樣` : ''}；只對檔案裡已有的數字做算術、走查檔案裡已有的控制流，沒有執行任何東西`,
    staticFail: (r) => `[!] 靜態還原不適用: ${r}`,
    staticTrace: '[*] 改在沙盒中執行腳本（行為追蹤）',
    staticNoTrace: (b) => `[!] 簽名表把這一殼列為「${b}」，本資料夾為它註冊的靜態檢查讀不了，而且這裡沒有任何引擎能剝它：腳本不會執行，交出去的就是原來的輸入`,
    staticOnly: '[*] 純靜態模式：沒有相符的解碼器，仍做可證明的靜態清理與格式化，不執行輸入',
    hdrStaticOnly: '注意: 純靜態模式未執行輸入，但沒有可用的相符解碼器。',
    traceFailed: (m) => `[!] 行為追蹤沒有結果: ${m}；改用不會執行輸入的靜態清理`,
    hdrTraceFailed: '注意: 行為追蹤沒有產出，所以這支檔案「完全沒有」被去虛擬化。下面只是原始腳本本身的常數摺疊與排版；它的混淆仍原封不動留在裡面。',
    verifyRevert: (m) => `[!] 清理後的版本無法被 Luau 解析（${m}）；改為交付「清理之前」的那一份`,
    verifyBothBad: (m) => `[!] Luau 連這一步「清理之前」的文字都解析不了（${m}）；每一個版本都過不了解析，所以沒有比較好的內容可以退回`,
    hdrVerifyReverted: (m) => `注意: Luau 解析不了清理後的版本（${m}），所以下面這份是「清理之前」的內容；產生它的過程沒有執行任何程式。`,
    hdrVerifyUnparseable: (m) => `注意: Luau 連這一步「不做清理」的文字都解析不了（${m}）；沒有任何一份退回後能通過解析。這句講的是這一步產出的文字，並不是說你丟進來的原始檔案本來就壞掉。`,
    verifySkipped: '[!] 這一次找不到 Luau 驗證工具（bin/luau-ast），所以解析閘門沒有執行；仍然交付最好讀的那一版，只是沒有解析器檢查過它',
    hdrVerifySkipped: '注意: 這份檔案寫出來時沒有 bin/luau-ast 可用，所以確認「文字仍然能被 Luau 解析」的閘門並沒有執行；下面的清理與排版只做過 token 逐個比對。把 bin/luau-ast 放回原位（從壓縮檔重新解出這一個檔案）就能恢復這道閘門。',
    aliasTable: (m) => `[*] 已還原函式庫別名: ${m}`,
    hdrAliases: (m) => `這支檔案的函式庫別名: ${m}（每組就是它那行宣告本身；在該宣告的作用域內這個名字才是這個函式庫，內層區塊可能另有用同名字的不同變數）`,
    ladderTable: (m, n, total) => `[*] 已讀出 MoonVeil 的綁定點: ${total} 個當中有 ${n} 個包住了標準函式庫函式 (${m})`,
    hdrLadders: (m, n, total) => `MoonVeil 綁定點: 這支檔案 ${total} 個綁定點中，有 ${n} 個可證明包住的是一個有名字的標準函式庫函式 (${m})。每條宣稱只講那一個位置的這一個運算式，不代表那個字母—同一個名字在幾行之後已被改綁成別的東西。其餘 ${total - n} 個讀不出來，也就不宣稱。`,
    mvTable: (k1, k2, size, md5, kept) => `[*] MoonVeil 載荷容器: 以 ${k1} 再 ${k2} 還出 ${size} 位元組 (md5 ${md5})，其中讀出 ${kept} 條文字記錄`,
    mvRefusedTable: (why) => `[*] MoonVeil 載荷容器: 未還原 (${why})`,
    mvStaticClosed: '[*] MoonVeil 載荷容器: 這個檔案開頭符合外殼形狀；依 --static-only 指示，這輪沒有呼叫它的解碼器，因此沒有讀出任何內容',
    hdrMvContainer: (k1, k2, entry, size, md5) => `MoonVeil 載荷容器: 這輪接下的檔案是一個 MoonVeil 外殼，它藏起來的載荷已經還原，方法是叫外殼自己的兩個解碼方法 (${k1}、然後 ${k2})，全程離線，得到 ${size} 位元組，md5 ${md5}。外殼用來啟動自己的那個方法 (${entry}) 沒有被呼叫，所以虛擬機沒有跑起來，那次探測裡也沒有 Roblox 環境。這不是反編譯出來的原始碼: 那些位元組是虛擬機自己的指令流，裡面的指令並未還原; 下面交出的檔案裡也沒有這些位元組，這一段講的是外殼瞞著你的部分。`,
    hdrMvStrings: (kept, distinct, listTotal, more) => `MoonVeil 載荷文字: 那些位元組裡有 ${kept} 個位置讀得出字串記錄 (0x01、接著一個長度位元組、接著那麼多個 UTF-8 位元組)，共 ${distinct} 種不同內容，下面依載荷內的偏移列出 ${listTotal} 條${more}。`,
    hdrMvFraming: '注意: 這份清單是用那個長度前綴挑出來的候選，不是已證明的指令邊界。把同樣的位元組依序緊湊走查會在途中失準，所以清單裡可能是兩個看起來像長度的位元組，而真正的字串仍可能有漏。',
    hdrMvMasked: (n) => `MoonVeil 遮罩: 清單中有 ${n} 條是位址，裡面的憑證已遮掉: 名字像 key、token 的查詢參數，以及名字像 webhook、token 的那一段路徑之後的每一段 (Discord 的位址把秘密放在路徑裡，查詢字串的規則碰不到)。交付的檔頭是會被截圖分享的檔案，所以留下的是目的地跟形狀，不是秘密。`,
    hdrMvRefused: (why) => `MoonVeil 載荷容器: 未還原 (${why})。外殼保持這輪接下的原樣，這輪的其他部分也沒有因此改變。`,
    mvWhyShape: '檔案開頭不像外殼: 讀不出 `return { <方法表> }:<啟動>(...)` 這個形狀',
    mvWhyBlob: '檔內找不到帶編碼字母表的大字串 (容器需要一個 512 字元以上的)',
    mvWhyRoles: '兩個解碼角色的候選不唯一: 某一階段沒有任何候選或超過一個，亂猜要跑哪個解碼器等於自己捏一個載荷',
    mvWhyTimeout: '探測超過 20 秒的預算，已被停止',
    mvWhyCrash: '探測本身沒有正常結束',
    mvWhyLength: '探測回來的位元組跟它報的長度不一樣',
    mvWhyHex: '探測回來的位元組讀不回去',
    mvWhyNoLuau: '這台機器沒有 Luau 執行檔 (bin/luau.exe)，所以容器根本沒被試過',
    mvWhySize: '還原出的載荷大於 4 MB，用標準輸出讀回那種大小不算還原',
    hdrMvListHeader: 'MoonVeil 文字清單: 偏移 長度 內容 (偏移是載荷內的位置，不是這份檔案裡的位置)',
    remoteTable: (lvl, nUrls, decoded, pools, strings) => `[*] 檔外的碼（${lvl}）: 這個檔看得到 ${nUrls} 個位址${decoded ? `，其中 ${decoded} 個要先把檔內的編碼表折疊出來才看得到` : pools ? '，但折疊沒有多帶出任何位址' : ''}；折出 ${pools} 個 pool、${strings} 條字串`,
    roleTable: (nExec, nUrls, nMut) => `[*] 其中 ${nExec}/${nUrls} 個位址可證明是被抓來交給執行呼叫的${nMut ? `，有 ${nMut} 個在呼叫前被本檔改寫過（這裡列出的只是前綴）` : ''}`,
    roleDetail: (nSent, nPref) => `[*] ${nSent ? `${nSent} 個位址寫在本檔交給請求函式的 table 的 Url 欄位裡` : ''}${nSent && nPref ? '，' : ''}${nPref ? `${nPref} 個位址在檔內後面直接接著 ..（列出的只是字串的開頭）` : ''}`,
    hdrRemoteProven: (via, urls, nUrls, foldNote) => `檔外的碼: 這個檔案在執行時會從網路抓文字、交給 loadstring/load 執行，而且「抓回的結果進了執行呼叫」這條鏈在本檔內可證明（${via}）。本檔看得到 ${nUrls} 個位址: ${urls}。${foldNote}這並不代表它是保護殼: 從網址載入模組的正常腳本也是同一個形狀。但真正執行的程式碼有一部分不在這個檔裡，所以「完全還原」不適用於本檔，而本工具也不會自己去抓任何網址；要看剩下的部分，請把上面某個位址當成輸入再丟進來一次。`,
    hdrFoldNew: (decoded, pools, strings) => `其中 ${decoded} 個要把檔案自己的編碼表折疊出來才看得到（pool ${pools} 個、字串 ${strings} 條）—那只是對檔內已有的字面常數做算術，沒有執行任何東西，也沒有抓取任何東西。`,
    hdrFoldDup: (pools, strings) => `把這 ${pools} 個 pool（${strings} 條字串）折疊之後並沒有多帶出任何位址: 折出來的位址本來就明文寫在檔案裡，所以「折疊才看得到」這句話在本檔並不成立；字串本身仍是從檔內還原出來的內容—那只是對檔內已有的字面常數做算術，沒有執行任何東西，也沒有抓取任何東西。`,
    hdrFoldNoAddr: (pools, strings) => `這 ${pools} 個 pool 折出 ${strings} 條字串，但裡面沒有任何位址，所以上面的位址全部來自檔案明文；字串本身仍是從檔內還原出來的內容—那只是對檔內已有的字面常數做算術，沒有執行任何東西，也沒有抓取任何東西。`,
    hdrFoldNone: '這個檔案沒有折疊出任何編碼表（沒有這種形狀，或有但本折疊器讀不出來），所以上面列出的位址全部是檔案本來就有的明文。',
    stringFoldTable: (n, kept, decoders, carriers) => `[*] 就地字串折疊: 讀通 ${decoders} 個只用本檔表格的解碼器，把 ${n} 個解碼呼叫改寫成它們算出的字串${kept ? `，${kept} 個讀不出來、保持原樣` : ''}${carriers ? `（在 ${carriers} 個長字串外殼內就地改寫）` : ''}；沒有執行任何東西，也沒有抓取任何東西`,
    stringFoldKept: '[*] 折疊後的文字 Luau 不認得，所以交付的版本仍保留那些解碼呼叫',
    hdrStringFold: (n, kept) => `字串折疊: 這個檔案有 ${n} 處解碼呼叫被就地改寫成「本檔自己的編碼表算出的那個字串」${kept ? `；另有 ${kept} 處無法證明，完全沒有動過` : ''}。改寫只是拿檔案裡已有的數字做算術，沒有執行、也沒有抓取；解碼器本身仍在檔內，所以這個腳本跑的還是同一支程式。`,
    hdrRemoteNamed: (urls, nUrls, apis, execCalls) => `這個檔案有 ${nUrls} 個位址、HTTP 抓取 API（${apis}）與 ${execCalls} 次 loadstring/load 呼叫，但本檔內看不到「抓回的文字進了執行呼叫」這條可證明的鏈，所以我們不宣稱被抓的就是被執行的那一份。本檔看得到 ${nUrls} 個位址: ${urls}。沒有執行任何東西，也沒有抓取任何東西。`,
    hdrRemoteStrings: (list, more) => `由本檔自己的編碼表折疊還原出的字串（沒有執行、沒有抓取）: ${list}${more}`,
    hdrRemoteRoles: (execList, nExec, otherList, nOther) => `逐位址的角色（依據本檔內的值怎麼流動）: 被抓回後交給執行呼叫 = ${execList}（${nExec} 個）。本檔內看不到它抓回的東西進了執行呼叫 = ${otherList}（${nOther} 個）—這第二組並不是說那些位址沒被使用，只是這個檔案裡看不到它的回應抵達 loadstring/load。`,
    hdrRemoteRolesAll: (execList, nExec) => `逐位址的角色（依據本檔內的值怎麼流動）: 上面列出的每一個位址被抓回後都交給了執行呼叫 = ${execList}（${nExec} 個）。`,
    urlMask: '<已遮罩>',
    hdrRoleNone: '本檔可證明抓回的文字會進執行呼叫，但把本檔內的值追蹤完之後，上面沒有任何一個位址能對應到那次呼叫，所以這裡不給任何位址標角色。',
    hdrRoleMutated: (list, n) => `其中 ${n} 個會被執行前的本檔自己改寫（${list}）—那個拼接或替換這輪看得到、但算不出來。所以可證明的是前綴: 實際送出去的網址可能更長，帶的是執行期才決定的參數。`,
    hdrRoleSent: (list, n) => `${n} 個位址寫在本檔組給請求函式的 table 的 Url 欄位裡（${list}）—本檔把它們放在送出去的那一側，當成自己發出的請求，而不是抓回來要執行的文字。這一行並不代表同一個位址不會也被抓回來執行（兩件事可以同時成立，而每一行只數自己那一份清單），也看不出那個請求要做什麼: 進度回傳、驗證伺服器與遊戲 API 在文字上是同一個形狀。`,
    hdrRolePrefixed: (list, n) => `${n} 個位址在本檔裡寫成字面值後面直接接著拼接運算子（${list}）—字串的後半是執行期才算出來的，所以這裡列出的是那個字串的開頭，不是一個可以貼回去當成完整請求的位址。這一行也不宣稱那個字串會被當成網址使用。`,
    hdrRemoteBehaviour: (nExec) => `關於行為: 這個檔案會把它收回來的文字當成程式碼執行，所以真正跑的是那個回應決定的，不是這個檔案裡的字決定的—這就是 loader 的做法，而這裡只對上面那 ${nExec} 個位址這麼宣告。這裡「不」宣稱這個檔案除了抓取以外沒有自己的碼（單一檔案證明不了這件事，而且只從網址載入函式庫的正常腳本也是同一個形狀）；沒有抓取任何東西，也沒有模擬執行器。`,
    staticStopped: (s) => `[*] 清理已在 ${s} 秒上限處停止；之前還原出來的部分仍保留`,
    staticBloat: (n) => `[!] 有 ${n} 批清理動作把檔案變大了；變大從來不是還原，所以那些動作已放棄`,
    hdrStaticStopped: (s) => `注意: 這支檔案的清理在 ${s} 秒上限被中止；上面的統計只是停止前已經完成的部分。`,
    hdrStaticBloat: (n) => `注意: 有 ${n} 批清理動作會讓檔案變大（垃圾代碼故意引誘工具這麼做），那些動作已放棄，只保留讓檔案變小的部分。`,
    compileLimit: '[!] 沙盒連這個腳本都編譯不了（Luau 每個函式最多 200 個活躍區域變數）；只能靠靜態還原來閱讀它',
    hdrObf: '混淆器', hdrStaticPass: '靜態還原', hdrStats: '還原統計', hdrNote: '注意: 檔案開頭仍保留混淆器自己的執行環境（字串解碼器、防竄改檢查）；其後的程式邏輯已可閱讀。輸出尚未執行或驗證。',
    hdrNoteLuaxen: (st) => `注意: 這一輪只改寫它從檔案內已有的數值就算得出來的東西，沒有執行任何東西。` + (st.loops ? ` ${st.loops} 個壓平的狀態迴圈已被證明是線性的，因此拆成循序程式碼；無法證明的鏈一律保持原樣。這一殼已剝掉，但混淆器仍可能帶有本資料夾沒有規則的其它層。` : ' 壓平的控制流本身還在每個函式裡（local state = N、while 常數 do、if state == N then），所以這是一部殼被剝掉，不是混淆已解除。') + ' 輸出尚未執行或驗證。',
    bytecodeDetected: (l) => `[*] 位元組碼輸入: ${l}`,
    bytecodeNoEngine: '[!] 輸入是位元組碼，但沒有啟用任何反編譯引擎；請參考 README_ENGINES.md（unluac_java / luau_decompiler_rs / clua_decompiler）。原始位元組已保留在檔頭註解之後。',
    hdrBytecode: '注意: 輸入是已編譯的位元組碼，且沒有可用的反編譯引擎，無法反編譯；此檔頭之後為原始位元組。',
    astcleanDone: (f, s, d, u) => `[+] AST 清理: 折疊常數 ${f} 處、簡化表達式 ${s} 處、移除死分支 ${d} 處、展開無用區塊 ${u} 處`,
    beautified: (n, k) => `[+] 排版: 已重排 ${n} 行；前後 ${k} 個 token 已逐個比對過，完全相同（src/equivcheck.js）`,
    beautifyRefused: (why, d) => `[!] 重新縮排動到了${why === 'code' ? '程式碼' : '註解'}的 token 序列（${d}）；改為交付清理後、尚未排版的那一份`,
    layoutNotDelivered: '[!] 排版「沒有」交付：排版後的版本過不了 Luau 解析閘門，所以這份輸出的排版與輸入相同',
    configLoaded: (p) => `[*] 已載入設定檔: ${p}`,
    FULLY_RESOLVED: '完全還原', PARTIALLY_RESOLVED: '部分還原', TRACE_ONLY: '僅行為追蹤', UNRESOLVED: '未還原',
  },
};

function setLang(l) { if (M[l]) lang = l; }
function t(key, ...a) {
  const v = (M[lang] && M[lang][key]) ?? M.en[key];
  return typeof v === 'function' ? v(...a) : v;
}
// exported so a test can hold the two catalogues to the same key list: t() silently
// falls back to English, which is how a Chinese build ends up with one stray line.
module.exports = { t, setLang, visible, consoleSafe, viewToText, installConsoleGuard, messageKeys: (l) => Object.keys(M[l] || {}), rawMessages: (l) => M[l] || M.en };

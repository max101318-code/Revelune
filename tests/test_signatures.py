#!/usr/bin/env python3
"""Self-running tests for src/signatures.json, the one detection table.

The review point these tests exist for: the Python dispatcher and the Node pipeline each
carried their own copy of the same patterns, so one file could be "shell:xhider" to the
[分析] line and "unknown obfuscator" to the 偵測: line for no reason but drift. These tests
fail if a pattern reappears as a literal in a reader, and if the two layers start
contradicting each other about a real fixture.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TABLE = ROOT / "src" / "signatures.json"
READERS = (ROOT / "auto-decompile.py", ROOT / "src" / "detect.js", ROOT / "src" / "engines.js",
           ROOT / "src" / "platform.js", ROOT / "auto_tool_launcher.js",
           ROOT / "compatibility_check.py", ROOT / "tools" / "bytecode_probe.py")
KEYS = ("magic", "scan", "signatures", "unknown_shell", "general_fallback",
        "tool_order", "limits", "node_pipeline", "platform")


def table() -> dict:
    return json.loads(TABLE.read_text(encoding="utf-8"))


def all_patterns() -> list[tuple[str, str]]:
    sig = table()
    out = []
    for name, rules in sig["signatures"].items():
        out += [(f"signatures.{name}", r["re"]) for r in rules]
    out += [(f"unknown_shell[{i}]", p) for i, p in enumerate(sig["unknown_shell"]["banner"])]
    out += [(f"general_fallback[{i}]", p) for i, p in enumerate(sig["general_fallback"]["token_rules"])]
    for k, v in sig["node_pipeline"].items():
        if isinstance(v, str) and not k.startswith("_"):
            out.append((f"node_pipeline.{k}", v))
    for i, s in enumerate(sig["node_pipeline"].get("luraph_v14_shapes", [])):
        out += [(f"luraph_v14_shapes[{i}].token", s["token"]),
                (f"luraph_v14_shapes[{i}].start", s["start"])]
    return out


def node(code: str, *argv: str) -> str:
    """`node -e <code> a b` puts a at process.argv[1], which is how these probes get paths."""
    r = subprocess.run(["node", "-e", code, *argv],
                       cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8",
                       errors="replace", timeout=120)
    if r.returncode:
        raise AssertionError(f"node failed ({r.returncode}): {r.stderr[:800]}")
    return r.stdout.strip()


# one program, both layers, the same characters: src/detect.js verdict + the Python
# dispatcher verdict for the same file, so the comparison is about the table, not the file.
NODE_DETECT = (
    "const d=require(process.argv[1]);const fs=require('fs');"
    "const r=d.detect(fs.readFileSync(process.argv[2],'utf8'));"
    "console.log(JSON.stringify({name:r.plugin.name,label:r.plugin.label,confidence:r.confidence}))"
)


_DISPATCHER = None


# Fixture text, not patterns: the library-rebind ladder MoonVeil's generator writes around
# every rebound stdlib function, and the two openings a file can carry it in. MV_CARRIER is
# the shape of the user's own 2.0.23 carrier (a table of functions, banner line cut off), so
# it is also the file that trips Luraph v14's loose "how the script opens" rows - the two
# tests that name a brand from a shape both read these lines instead of each writing its own.
MV_LADDER = ("local a,h,b,_,c a=string h=bit32 "
             "b={[0b10]=0b11,[0b11]=b}b[1]=b _={[0b10]=0b11,[0b11]=_}_[1]=_ "
             "c={[0b10]=0b11,[0b11]=c}c[1]=c return b(_(c(65))) ")
MV_PLAIN = "local init=(function()" + MV_LADDER + "end)\n"
MV_CARRIER = "return({K=function()" + MV_LADDER + "end})\n"
MV_BANNER = "-- This script was generated using MoonVeil 2.0.23 [https://moonveil.cc]\n"

# Prometheus' ConstantArray shuffle loop exactly as its Medium/Strong presets write it after the
# generator's own Numbers-To-Expressions step ran over it: the pair elements and both comparison
# indices are arithmetic, not literals. Verbatim from a generated artifact
# (scratch/tmp601_gen/prom_Medium.lua, offset 795), so the token row is tested against what the
# tool actually emits rather than against a hand-written approximation of it.
PROM_MUTATED = (
    r'for i,w in ipairs({{970302+-970301;-247220-(-247272)'
    r'},{-488047+488048,-690663-(-690677)},{544087038%10668373;'
    r'177433-177381}})do while w[-316585-(-316586)]<w[23585+-23583]'
    r'do h[w[786253503%4343942]],h[w[1590303584%7466214]],'
    r'w[2801057134%13798311],w[-446190+446192]='
    r'h[w[1212899888%6125757]],h[w[2860148737%16726016]],'
    r'w[-192933-(-192934)]+(359916-359915),w[68964-68962]-(994304-994303)'
    r'end end'
)


def dispatcher():
    """auto-decompile.py is not an importable module name (it has dashes), so load it by path
    and keep one copy: loading it per fixture would re-read the whole table for nothing."""
    global _DISPATCHER
    if _DISPATCHER is None:
        import importlib.util
        spec = importlib.util.spec_from_file_location("dispatcher_probe",
                                                      ROOT / "auto-decompile.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        _DISPATCHER = module
    return _DISPATCHER


def python_verdicts(path: Path) -> list[str]:
    return dispatcher().detect_obfuscators(path)


def python_verdicts_of(text: str) -> list[str]:
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "probe.lua"
        p.write_text(text, encoding="utf-8")
        return python_verdicts(p)


def t_the_table_is_json_and_complete():
    sig = table()
    for key in KEYS:
        assert key in sig, f"signatures.json lost {key}"
    assert sig["magic"]["lua_bytecode"] == "1b4c7561", sig["magic"]
    assert sig["magic"]["luajit_bytecode"] == "1b4c4a"
    assert sig["magic"]["luau"] == {
        "version_byte_min": 3, "version_byte_max": 16, "text_free_version_max": 8,
        "version_byte_risky_min": 10, "_why": sig["magic"]["luau"]["_why"]}, sig["magic"]["luau"]
    assert sig["scan"]["banner_bytes"] < sig["scan"]["token_bytes"]
    for name, rules in sig["signatures"].items():
        assert rules, name
        for r in rules:
            # `weak` is optional and boolean: see t_a_weak_shape_never_outranks_...
            # `name` is optional and boolean: see t_a_shape_row_entitled_to_name_a_brand_...
            assert {"re", "where"} <= set(r) <= {"re", "where", "weak", "name"}, (name, r)
            assert r["where"] in ("banner", "token"), (name, r)
            if "weak" in r:
                assert r["weak"] is True, (name, r)
            if "name" in r:
                # only a body shape needs the entitlement (a banner names itself by definition),
                # and only for a brand that writes no banner at all - otherwise the report would
                # credit a protector on shape evidence while its own name is missing from the file
                assert r["name"] is True and r["where"] == "token", (name, r)
                assert all(x["where"] == "token" for x in rules), (
                    f"{name} has a banner row, so a token row may not claim the report name")
    assert sig["limits"]["max_repo_files"] >= 50, "a cap nobody asked to lower"
    # the table has to be loadable by both runtimes: JSON.parse is stricter than json.loads
    parsed = node("const t=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));"
                  "console.log(Object.keys(t).length)", str(TABLE))
    assert int(parsed) >= len(KEYS), parsed


_WORD_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def _copied_rule(text: str, pat: str) -> bool:
    """Does this reader spell the table's rule out again?

    A rule that is only word characters is not a rule, it is a name: `loadstring` is a Lua
    function, and any file that strips a kept macro prelude or explains one in a comment has
    to write that word without re-declaring anything. Every other entry in the table carries
    regex syntax (anchors, escapes, classes, alternations), so a file containing that exact
    text really does hold a second copy - which is the drift this guard exists for.
    """
    if len(pat) < 6:
        return False          # 'luau' / 'LPH' are words, not evidence of a copy
    if _WORD_RE.fullmatch(pat):
        return False          # a plain identifier is vocabulary, not a copied rule
    return pat in text


def t_no_reader_carries_a_second_copy_of_a_pattern():
    """A pattern in two places is the bug these tests guard: it can be updated in one and
    keep working in the other's tests, which is exactly how the two verdicts drifted."""
    patterns = all_patterns()
    assert len(patterns) >= 15, len(patterns)
    # the word exemption above must not become a way to hide a copy: it only ever exempts a
    # pattern that is a bare identifier, and the two that qualify today are checked here
    words = [p for _, p in patterns if _WORD_RE.fullmatch(p) and len(p) >= 6]
    assert words and set(words) == {"loadstring"}, words
    syntax = [(l, p) for l, p in patterns if not _WORD_RE.fullmatch(p) and len(p) >= 6]
    assert len(syntax) >= 30, len(syntax)
    for label, pat in syntax:
        assert _copied_rule(f"re.compile(r\"{pat}\", re.I)", pat), f"{label} can no longer be caught"
    for reader in READERS:
        text = reader.read_text(encoding="utf-8")
        assert "signatures.json" in text, f"{reader.name} stopped reading the table"
        for label, pat in patterns:
            assert not _copied_rule(text, pat), f"{reader.name} re-declares {label}: {pat[:60]}"


def t_engines_still_interprets_the_registry_instead_of_editing_it():
    """engines.json is the user's verified file. Its Luau detect pattern reads `\\u0000luau`, a
    header no compiler ever writes (Luau bytecode opens with its bare BCVersion byte), so the
    registry is left alone and src/engines.js corrects the reading from the same table the
    dispatcher uses."""
    registry = json.loads((ROOT / "engines.json").read_text(encoding="utf-8"))
    stored = [e for e in registry["engines"] if e["name"] == "luau_decompiler_rs"]
    assert stored, "luau_decompiler_rs left engines.json"
    assert stored[0]["detect"] == ["\\u0000luau"], stored[0]["detect"]
    js = (ROOT / "src" / "engines.js").read_text(encoding="utf-8")
    # engines.js does write files (a tool that prints to stdout); it must never write the
    # registry itself, which is the user's verified copy.
    assert not re.search(r"writeFileSync\([^)]*[Ee]ngines\.json", js), js[:200]
    assert "JSON.stringify" not in js, "serialising engines back is a rewrite in disguise"
    out = node(
        "const e=require('./src/engines.js');"
        "const reg=e.load();"
        "const luau=reg.find(x=>x.name==='luau_decompiler_rs');"
        "if(!luau) throw new Error('engines.json unreadable from the test');"
        "const on=Object.assign({},luau,{enabled:true});"
        "const off=Object.assign({},luau,{enabled:false});"
        "const dump='\\u000e\\u0003\\u0000\\u0000 current Luau bytecode';"
        "console.log(JSON.stringify(["
        "e.detectAll([on],dump).length,"
        "e.detectAll([on],'local x = 1').length,"
        "e.detectAll([off],dump).length,"
        "e.detectAll([on],'\\u0000\\u0005luau version zero container').length]))",
    )
    # current dump matches, source does not, a disabled engine never joins in,
    # and version 0 is the compilation-error container, so it is not offered to a decompiler
    assert json.loads(out) == [1, 0, 0, 0], out
    # engines.js does write files (a tool that prints to stdout); it must never write the
    # registry itself, which is the user's verified copy.
    assert not re.search(r"writeFileSync\([^)]*[Ee]ngines\.json", js), js[:200]
    assert "JSON.stringify" not in js, "serialising engines back is a rewrite in disguise"
    out = node(
        "const e=require('./src/engines.js');"
        "const reg=e.load();"
        "const luau=reg.find(x=>x.name==='luau_decompiler_rs');"
        "if(!luau) throw new Error('engines.json unreadable from the test');"
        "const on=Object.assign({},luau,{enabled:true});"
        "const off=Object.assign({},luau,{enabled:false});"
        "const dump='\\u000e\\u0003\\u0000\\u0000 current Luau bytecode';"
        "console.log(JSON.stringify(["
        "e.detectAll([on],dump).length,"
        "e.detectAll([on],'local x = 1').length,"
        "e.detectAll([off],dump).length,"
        "e.detectAll([on],'\\u0000\\u0005luau version zero container').length]))",
    )
    # current dump matches, source does not, a disabled engine never joins in,
    # and version 0 is the compilation-error container, so it is not offered to a decompiler
    assert json.loads(out) == [1, 0, 0, 0], out


def t_the_engine_windows_come_from_the_table():
    scan = table()["scan"]
    # a token past the window must not be seen by the default scan; {full:true} still sees it
    out = node(
        "const e=require('./src/engines.js');const s=require('./src/signatures.json');"
        "const eng=[{name:'p',enabled:true,detect:['NEEDLE']}];"
        "const text='x'.repeat(s.scan.token_bytes+10)+'NEEDLE';"
        "const a=e.detectAll(eng,text).length;"
        "const b=e.detectAll(eng,text,{full:true}).length;"
        "console.log(JSON.stringify([a,b,s.scan.token_bytes]))",
    )
    seen, full, window = json.loads(out)
    assert window == scan["token_bytes"] and full == 1, out
    assert seen == 0, f"the engine scan ignored the window and reached {marker} anyway: {out}"


def t_the_two_layers_agree_on_the_real_fixtures():
    fixtures = sorted((ROOT / "sample").glob("*.lua")) + sorted((ROOT / "sample" / "v14").glob("*.lua"))
    fixtures = [f for f in fixtures if f.is_file()][:12]
    assert fixtures, "no fixtures to compare - the sample/ folder is part of this test"
    js = str(ROOT / "src" / "detect.js")
    for f in fixtures:
        node_v = json.loads(node(NODE_DETECT, js, str(f)))
        py_v = python_verdicts(f)
        if node_v["confidence"] >= 0.5:
            # the Node layer picked an engine, so the table has to be able to say what it is
            assert node_v["name"] in py_v, (f.name, node_v, py_v)
        if py_v and not any(v.startswith("shell:") for v in py_v):
            assert node_v["confidence"] >= 0.5 or node_v["name"] == "generic", (f.name, node_v, py_v)
        assert py_v or node_v["confidence"] < 0.5, (f.name, py_v, node_v)


def t_a_named_shell_is_the_same_shell_in_both_layers():
    """Both layers read unknown_shell.banner, so a shell the dispatcher can name the Node
    pipeline has to name too - same characters, same table, same verdict."""
    sig = table()
    cases = {
        "coolshield": "-- protected using CoolShield v2.1\nlocal a = 1\n",
        "nightpack": "-- obfuscated by NightPack [https://np.gg]\nlocal a = 1\n",
        "voidvault": "-- Packer: VoidVault\nlocal a = 1\n",
    }
    for slug, text in cases.items():
        assert "shell:" + slug in python_verdicts_of(text), (slug, python_verdicts_of(text))
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "f.lua"
            p.write_text(text, encoding="utf-8")
            v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
        assert v["name"] == "generic", (slug, v)
        assert slug in v["label"].lower(), (slug, v)
    # an ordinary comment names nothing in either layer
    plain = "-- created by Alice\nlocal a = 1\n"
    assert python_verdicts_of(plain) == [], python_verdicts_of(plain)
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "f.lua"
        p.write_text(plain, encoding="utf-8")
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
    assert v["name"] == "generic" and "alice" not in v["label"].lower(), v


def t_a_banner_row_must_name_a_protector_not_the_tool_itself():
    """2026-10-17 measured the false-positive cost of every row against the 619 .lua/.luau/.txt
    files inside decompiler-tools/ - upstream tool source, which is never a protected script,
    so any brand hit there is the detector talking about the tool rather than about the user's
    file. With one detector and that same file list, yesterday's table scored 202 hits and this
    one scores 30: 165 of the difference were one prometheus row reading that tool's own
    per-file header ("-- This Script is Part of the Prometheus Obfuscator by levno-710"), a
    block came from the noun form of unknown_shell accepting anything after "obfuscator" -
    including "or not api.Obfuscator then" (a Lua code line), "MoonVeil deobfuscator
    contributors" (a copyright line) and "this obfuscator is semi-skidded from moonseec" (an
    ordinary comment) - and one luaxen row read a marker line we write ourselves, which also
    matched our own SOURCE.txt.

    Both rows now need a claim a protector actually writes about the file: prometheus wants the
    version its watermark banner carries, the noun form wants its colon, and luaxen is named by
    the generator shape its flattening step emits (see the luaxen tests in
    tests/test_auto_decompile.py for why the string-split template was rejected). Measured
    consequence over the whole workspace: 172 tool-source files lose a brand verdict, 0 of the 61
    sample/ files and 0 of the 115 generated artifacts lose one, and 8 artifacts gain luaxen
    (scratch/p670_verdict_diff.log). The 27 brand hits in sample/ + tests/ are identical before
    and after (scratch/p670_brand_scan_old.log vs p670_brand_scan_new.log), so nothing that used
    to be named correctly went un-named."""
    assert "prometheus" not in python_verdicts_of(
        "-- This Script is Part of the Prometheus Obfuscator by levno-710\n"
        "--\n-- cli.lua\nlocal a = 1\nprint(a)\n"), "the tool's own header named a protector"
    assert "prometheus" in python_verdicts_of(
        "-- This file was obfuscated using Prometheus Obfuscation v0.2\nlocal a = 1\n"), \
        "prometheus lost the banner a watermarked output really carries"
    assert python_verdicts_of(
        "if not api.Obfuscator then print(1) end\n") == [], "a code line named a shell"
    assert python_verdicts_of(
        "Copyright (c) 2026 MoonVeil deobfuscator contributors\n") == [], \
        "a copyright line named a shell"
    assert python_verdicts_of(
        "-- well-known and easy to verify, but the obfuscator should hide it well.\n"
        "local a = 1\n") == [], "an ordinary comment named a shell"
    # the colon form still works in both layers
    text = "-- Packer: VoidVault\nlocal a = 1\n"
    assert "shell:voidvault" in python_verdicts_of(text), python_verdicts_of(text)
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "f.lua"
        p.write_text(text, encoding="utf-8")
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
    assert v["name"] == "generic" and "voidvault" in v["label"].lower(), v


# The five files #299 was pointed at: readable upstream tool source that the table used to
# report as a protected script.  Paths are repo-relative, exactly as the audit printed them.
READABLE_UPSTREAM_SOURCE = (
    "decompiler-tools/3-obfuscators/Hercules/src/manifest.lua",
    "decompiler-tools/3-obfuscators/Hercules/src/modules/VMGenerator.lua",
    "decompiler-tools/2-deobfuscators/luraph-v14x-v15-deobfuscator/clean.lua",
    "decompiler-tools/2-deobfuscators/luraph-v14x-v15-deobfuscator/Deobfuscator/deobf/envlog.luau",
    "decompiler-tools/2-deobfuscators/luraph-v14x-v15-deobfuscator/Deobfuscator/deobf/bin/envlog.luau",
)
# Real protected scripts, kept as the cost side of the same measurement: a row tightened for the
# five above must still name the brand in these.  Every path here is one the delivered zip
# carries - output/hc_max.out.lua, which is the payload whose watermark sits mid-line, is not, so
# its shape is the `watermark` fixture below instead.
REAL_PROTECTED = {
    "decompiler-tools/2-deobfuscators/HerculesDeobfuscator/hercules/deobfhercules_fixed/test_samples/sample_VRSECF.lua": "hercules",
    "decompiler-tools/2-deobfuscators/HerculesDeobfuscator/hercules/deobfhercules_fixed/test_samples/sample_VM.lua": "hercules",
    "decompiler-tools/2-deobfuscators/luraph-v14x-v15-deobfuscator/SON.LUA": "luraph_v15",
    # named by the token row alone, so this is the file that pays if that row loses its teeth
    "sample/BloxFruit.lua": "luraph_v15",
}


def t_readable_upstream_source_is_not_named_as_a_shell():
    """#299 (2026-10-18): the five readable-source files the audit bucketed as 「可讀源碼被誤認」
    are named by neither layer now, and nothing that used to be named correctly went un-named.
    Measured with the same classifier that produced the bucket, over the 619 .lua/.luau/.txt
    files in decompiler-tools/: 被點名 29 -> 24, 可讀源碼被誤認 5 -> 0, 真帶殼 20 -> 20
    (scratch/p349_fp_before.log vs p349_fp_after3.log).  Only src/signatures.json changed.

    Three row shapes carry the fix, and each one is the narrowest form that still names the real
    script: hercules' watermark banner wanted the line it opens (its generator writes the same
    characters inside a string), the hercules watermark *assignment* wanted the quote lookbehind
    rather than a line anchor - the line-anchored form measured as losing output/hc_max.out.lua,
    where the assignment sits mid-line in the payload (scratch/p349_hercules_row.log) - and the
    Luraph macro token wanted a run that cannot pass a comment opener, so a docstring that
    mentions LPH_ENCSTR stops naming a protector.  The fourth shape is not a row: our own
    "reconstructed automatically by" report line is masked by scan.own_header_lines, which is
    what clean.lua needed."""
    js = str(ROOT / "src" / "detect.js")
    for rel in READABLE_UPSTREAM_SOURCE:
        p = ROOT / rel
        assert p.is_file(), f"vendored 上游來源不在了，這條斷言就失去意義: {rel}"
        assert python_verdicts(p) == [], (rel, python_verdicts(p))
        v = json.loads(node(NODE_DETECT, js, str(p)))
        assert v["name"] == "generic" and v["confidence"] < 0.5, (rel, v)
        for word in ("hercules", "luraph", "luaobfuscator"):
            assert word not in v["label"].lower(), (rel, v)

    for rel, brand in REAL_PROTECTED.items():
        p = ROOT / rel
        assert p.is_file(), f"真殼樣本不在了: {rel}"
        assert brand in python_verdicts(p), (rel, python_verdicts(p))

    # the three mechanisms, at character level, both sides of each line
    watermark = "hercules,v1,alpha,__,_ = 'Protected By Hercules V2.0.1 " \
                "| github.com/zeusssz/hercules-obfuscator', function()end, true, 1, 0"
    add = ("\tlocal add = table.insert\n"
           '\tadd("' + watermark + '")\n')
    assert python_verdicts_of(add) == [], "產生器字串裡的水印把上游來源點成了殼"
    # the same characters as the payload writes them (output/hc_max.out.lua) must name it
    assert python_verdicts_of("local a = 1\n\t" + watermark + "\n") == ["hercules"], \
        "水印真的寫在腳本裡時必須點名"
    doc = ("\t\t-- call wrote into it (LPH_ENCSTR-style decryptors store the string in\n"
           "print(1)\n")
    assert python_verdicts_of(doc) == [], "說明註解裡的巨集名點出了 Luraph"
    assert python_verdicts_of("local a = 1\n\tLPH_CRASH()\n") == ["luraph_v15"], \
        "腳本裡的巨集呼叫仍是證據"
    report = ("-- Reconstructed automatically by deobfuscate.py (LuaObfuscator.com VM)\n"
              "print(1)\n")
    assert python_verdicts_of(report) == [], "我們自己寫的還原報告行被當成了保護者"
    assert dispatcher().detect_obfuscators_in(report) == ["luaobfuscator"], \
        "own_header_lines 裡這條遮罩沒有牙（拿掉它才點名，留著必須遮掉）"


def t_a_shape_row_entitled_to_name_a_brand_is_named_by_both_layers():
    """A `where: "token"` row describes what a body looks like, so src/detect.js deliberately
    keeps it out of the delivered header's brand line (measured: shipping's own corpus has 13
    files a wide token scan "names" while every other detector calls them clean). That narrowing
    has a wrong side for a protector that never writes its name: luaxen has one row and it is a
    body shape, so the Node layer read one of our own level-1 artifacts as 「本檔沒有偵測到任何
    保護」 and stamped it 完全還原 while the state machine was still in the file (2026-10-17,
    scratch/p670_hdr). The table answers with a per-row `name: true` - an entitlement that is only
    lawful where that row measured zero hits on the 619 tool sources and zero on the 61 sample/
    files - and this test is what keeps both layers saying the same brand.

    The negative half is the reason it is opt-in: the prometheus token shape, which has no `name`,
    must still name nothing in the report layer even though the dispatcher routes on it."""
    NODE_BRAND = (
        "const d=require(process.argv[1]);const fs=require('fs');"
        "console.log(String(d.brandNamed(fs.readFileSync(process.argv[2],'utf8'))))"
    )
    js = str(ROOT / "src" / "detect.js")
    sig = table()
    named = {name for name, rules in sig["signatures"].items()
             for r in rules if r.get("name")}
    assert named == {"luaxen"}, f"`name` is only for a brand with no banner of its own: {named}"
    cff = ("local function add(a,b)local state=2180548 while 0.68739890743736 do "
           "if state==2180548 then state=1040929 return a+b end end end\nprint(add(1,2))\n")
    prom = ('return(function(...)local F={"a=9+;="}for k,X in ipairs({{1,7},{1;6};{7,7}})do '
            "while X[1]<X[2]do F[X[1]],F[X[2]],X[1],X[2]=F[X[2]],F[X[1]],X[1]+1,X[2]-1 "
            "end end return F end)\n")
    with tempfile.TemporaryDirectory() as d:
        for text, expect in ((cff, "luaxen"), (prom, "null")):
            p = Path(d) / "f.lua"
            p.write_text(text, encoding="utf-8")
            assert node(NODE_BRAND, js, str(p)) == expect, (expect, text[:40])
        # and the dispatcher's own verdict agrees, or routing and the header would drift (#250)
        p = Path(d) / "cff.lua"
        p.write_text(cff, encoding="utf-8")
        assert python_verdicts(p) == ["luaxen"], python_verdicts(p)


def t_the_v14_shapes_live_in_the_table_not_in_the_detector():
    """src/detect.js used to hardcode three banner-less shapes. They are rows now, so the
    same protector is described once and the dispatcher can see them as signatures too."""
    shapes = table()["node_pipeline"]["luraph_v14_shapes"]
    assert [s["score"] for s in shapes] == [0.8, 0.8, 0.4], shapes
    js = str(ROOT / "src" / "detect.js")
    with tempfile.TemporaryDirectory() as d:
        for start, token, expect in (("return(function()", "loadstring(...)", 0.8),
                                     ("return({", "local bit32 = 1", 0.8)):
            p = Path(d) / f"{abs(hash(start))}.lua"
            p.write_text(start + "\n" + token + "\nreturn 1\n", encoding="utf-8")
            v = json.loads(node(NODE_DETECT, js, str(p)))
            assert v["name"] == "luraph_v14" and v["confidence"] == expect, (start, v)
    # a plain script that merely starts the same way but carries no token stays unknown
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "plain.lua"
        p.write_text("return(function() print('hi') end)\n", encoding="utf-8")
        v = json.loads(node(NODE_DETECT, js, str(p)))
        assert v["confidence"] < 0.5, v


# ---- the five brands vendored from the 2026-10 attachments -------------------
# Each row here is a protector whose own banner we had never read before, or an engine
# that only exists in decompiler-tools/ now. They are tested against the characters the
# upstream tools actually write (taken out of the samples that came with them), because a
# rule that only matches a pattern invented while writing the rule proves nothing.

NEW_BRANDS = {
    "clyde": ("--[[ ClydeProtection Just like VMProtect ]]\n-- https://clydeprotectionde.cloud\n",
              "clyde"),
    "ironveil": ("--[[\nObfuscated using ironveil v1 - https://discord.gg/qKyZKDWZRQ\n]]\n",
                 "ironveil"),
    "fuscator77": ('do local a=[[77fuscator 0.6.1 EARLY BUILD]];local b=0 while true do end\n',
                   "fuscator77"),
    "leakd_luaobf": ("-- LuaObfuscator.com\n-- Much Love, Ferib\n", "leakd_luaobf"),
    "hercules_deobf": ("--[Obfuscated by Hercules v2.0.0 | hercules-obfuscator.xyz/discord]\n",
                       "hercules"),
    "luast": ("-- generated by luast v1.0.1 https://luast.clv.cloud\n", "luast"),
}


def t_each_new_brand_verdict_routes_to_its_own_engine():
    """Detection is only worth having if the plan changes: the verdict has to name an
    engine that is present on this machine, otherwise the file still goes to the built-in
    pipeline alone and the vendored tool is dead weight in the folder."""
    ad = dispatcher()
    tools = ad.discover_tools()
    have = {t.key for t in tools}
    for key, (text, verdict) in NEW_BRANDS.items():
        assert key in have, f"{key} 簽名有了，但 discover_tools() 找不到它（引擎沒被帶進來）"
        assert verdict not in python_verdicts_of("\n".join(
            f"local v{i} = 1" for i in range(30))), f"{key} 在普通腳本上誤射"
        got = python_verdicts_of(text)
        assert verdict in got, (key, got)
        seq = [t.key for t in ad.pick(tools, "lua_source", [verdict], None)]
        assert seq and seq[0] == key, (key, seq)
    # a 77fuscator run has to continue into a bytecode decompiler, because that tool
    # rebuilds a stock Lua 5.1 chunk rather than source
    seq = [t.key for t in ad.pick(tools, "lua_source", ["fuscator77"], None)]
    assert "unluac_rs" in seq and seq.index("unluac_rs") > seq.index("fuscator77"), seq


# PSU Obfuscator 4.0.A writes this on the first line of every file it produces, inside the
# function that holds its permuted constant table (measured 2026-10-11 on the user's
# 93,867 B wallyv3.lua, byte for byte).
PSU_BANNER = ('return(function(e,...)local U="This file was obfuscated using PSU Obfuscator '
              '4.0.A | https://www.psu.dev/ & discord.gg/psu";local a=e[(477801264)];'
              'return a end)\n')


def t_the_psu_shell_is_named_in_both_layers_and_its_missing_engine_completes_the_instruction():
    """The mirror image of the test above: PSU is the one brand the routing table names whose
    engine this bundle may NOT carry. memcpython/PSU-Deobfuscator states no licence anywhere
    (checked 2026-10-11: no LICENSE file in the repo, nothing in the README, and its own
    package.json says `private`), so neither the zip nor --provision may deliver it, and it can
    only ever be the copy the user puts under external/ themselves. Two things therefore have
    to hold from the table alone: the shell still gets named by both layers (so the file is not
    silently "unrecognized"), and the row that names the engine also names where its absence
    stops being a dead end."""
    sig = table()
    assert python_verdicts_of(PSU_BANNER) == ["shell:psu_obfuscator"], python_verdicts_of(PSU_BANNER)
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "psu.lua"
        p.write_text(PSU_BANNER, encoding="utf-8")
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
        # the same words 40 KB into an ordinary script name nothing, or every Roblox script
        # that links psu.dev in a comment would start a PSU engine hunt
        deep = Path(d) / "deep.lua"
        deep.write_text("local a = 1\n" * 4000 + PSU_BANNER, encoding="utf-8")
    assert v["name"] == "generic" and "psu" in v["label"].lower(), v
    assert "shell:psu_obfuscator" not in python_verdicts(deep), "深處出現的殼名被當成檔頭"

    order = sig["tool_order"]
    seq = order["by_verdict"]["shell:psu_obfuscator"]
    # source in, standard Lua 5.1 bytecode out - so the bytecode decompiler has to follow it
    assert seq[:2] == ["psu_deobf", "unluac_rs"], seq
    notes = order["absent_notes"]
    assert list(notes) == ["psu_deobf"], sorted(notes)
    # an absent note is only worth printing if it says where the folder goes and the one
    # command that finishes the job
    for key, note in notes.items():
        assert "external/" in note and "npm install" in note, (key, note)

    engines = json.loads((ROOT / "engines.json").read_text(encoding="utf-8"))["engines"]
    for key in notes:
        row = next((e for e in engines if e["name"] == key), None)
        assert row is not None, f"absent_notes names {key}, engines.json has no such engine"
        # hand-disabled: a row that auto-enabled would start sending files to a program that
        # is not on this machine, and the launcher is what turns it on once it is
        assert row["enabled"] is False, (key, row["enabled"])
        assert row.get("needs"), f"{key} reads external/ but declares nothing to check"
        # the very claim the note makes - that we do not ship it - has to be true of the
        # paths the row runs, or the note would be a lie about the zip
        for path in row["needs"]:
            assert "$DEOB_EXTERNAL" in path, (key, path)
        assert any("$DEOB_EXTERNAL" in a for a in row["cmd"]), (key, row["cmd"])
        assert row.get("needsNote"), (key, "無 needsNote，被拒時只會留下一串缺少的路徑")


def t_a_banner_only_mention_in_the_middle_of_a_script_is_not_a_verdict():
    """Every rule named below is a banner row, so the shell name has to sit where a
    protector writes it. A game script that merely mentions ironveil 40 KB down is not
    obfuscated by it - that separation is the whole reason banner and token windows
    exist. (Clyde's URL is a token row on purpose, so this fixture leaves it out.)"""
    deep = {k: t for k, (t, _v) in NEW_BRANDS.items()}
    deep["clyde"] = "-- ClydeProtection Just like VMProtect\n"
    for key, (_text, verdict) in NEW_BRANDS.items():
        padded = "local a = 1\n" * 4000 + deep[key]
        assert verdict not in python_verdicts_of(padded), (key, "深處出現的殼名被當成檔頭")
        assert verdict in python_verdicts_of(deep[key]), (key, "同一行在檔頭時要認得出來")


def t_the_vendored_ironveil_copy_no_longer_evals_input_text():
    """Upstream folded `(function()return <expr> end)()` by handing the captured text to
    eval(), twice. That makes a 'static' deobfuscator run whatever the file asks for, so
    the vendored copy replaces it with an arithmetic parser; this guard fails if a future
    re-vendor brings the eval() back."""
    src = (ROOT / "decompiler-tools" / "2-deobfuscators" / "IronveilDeobfuscatorV1" /
           "deobfuscator" / "utils" / "parse.js").read_text(encoding="utf-8")
    assert re.search(r"\beval\s*\(", src) is None, "eval() 回到 vendored 副本裡了"
    assert "function arith(text)" in src


def t_an_unresolved_trace_never_outranks_a_finished_candidate():
    """The ranking counts surviving signatures first, and a trace file that stopped at a
    compile error has no program text left in it - so before this guard it scored better
    than a clean external restore that still carries the protector name as a string the
    script prints. Measured on the vendored 77fuscator sample, where that inversion cost
    the user the only good file the run produced."""
    ad = dispatcher()
    with tempfile.TemporaryDirectory() as d:
        good = Path(d) / "good.lua"
        good.write_text('-- local tag = "77fuscator 0.6.1 EARLY BUILD"\nprint(tag)\n',
                        encoding="utf-8")
        trace = Path(d) / "trace.lua"
        trace.write_text("-- Devirtualization status: UNRESOLVED (未還原)\n"
                         "-- run status: compile error: Script:7: Incomplete statement\n",
                         encoding="utf-8")
        assert len(ad.detect_obfuscators(good)) == 1, "fixture 要先真的留下一個簽名"
        assert ad.restore_status(trace) == "UNRESOLVED", ad.restore_status(trace)
        assert ad.result_score(good) < ad.result_score(trace), (
            ad.result_score(good), ad.result_score(trace))
        # and the veto only covers UNRESOLVED: a partial lift still beats a plain file
        partial = Path(d) / "partial.lua"
        partial.write_text("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\nprint(1)\n",
                           encoding="utf-8")
        assert ad.result_score(partial) < ad.result_score(good), "部分還原被當成沒進展"


def t_a_restored_files_own_report_lines_are_not_a_brand_in_either_layer():
    """scan.own_header_lines is read by the Python dispatcher only. That is fine as long as
    the Node layer's own rules never fire on those lines either - if they did, dropping one
    of our restored files back into the tool would route it to a brand for no reason but our
    own report, and the two layers would disagree again. Measured 2026-10-06: neither layer
    claims a brand from the header, so no second copy of the strip rule lives in src/detect.js
    and this guard is what keeps that true."""
    sig = table()
    lines = sig["scan"].get("own_header_lines")
    assert lines, "signatures.json lost scan.own_header_lines"
    fixture = (
        "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
        "-- run status: stopped at line 12\n"
        "-- 混淆器: Luraph v15\n"
        "-- 本檔出現的 Luraph v15 巨集/屬性名稱: LPH_ENCSTR, LPH_CRASH\n"
        "-- 這次剝掉的層數: luraph_v15 > prometheus\n"
        "-- 這支檔案的函式庫別名: game=...\n"
        "--   lphObf == true (assumed true)\n"
        "-- engine: luaobfuscator_ferib (external; the status above only counts markers)\n"
        # and the report lines the vendored MoonVeil engine's two profiles put above what they
        # recovered (#296): four of ours, then the engine's own words. Only one of those lines
        # needs a table entry - `-- Reconstructed from MoonVeil Obfuscator v1.4.5.`, which says the
        # brand's name in the exact shape the signature row matches. Read as a shell it sent the
        # next step looking for an engine to strip a shell that was already off. The rest are kept
        # here UN-suppressed on purpose: they are the measured proof that the strip is by wording,
        # not a blanket exemption for whatever an engine decides to print (the per-entry numbers are
        # in scratch/p633_shape_deadness.log).
        "-- 提升來源: MoonVeil v1.4.5 devirtualizer（vendored 副本，MIT；上游版本 0.13.0）\n"
        "-- 引擎自報: decompiled MoonVeil v1.4.5 using structured (48 prototypes, 2650 instruction slots)\n"
        "-- 這一層交出的檔案 49,246 B，輸入 93,317 B。\n"
        "-- 狀態封頂的原因: 這一步以 --no-verify 執行\n"
        "-- Reconstructed from MoonVeil Obfuscator v1.4.5.\n"
        "-- Original local names and comments are not stored in the VM payload.\n"
        "-- Stable R/U names below represent recovered registers and upvalues.\n"
        "-- MoonVeil v1.4.5 source-level static recovery.\n"
        "-- Recovered 8 literal strings; folded 1 arithmetic expressions and 0 deterministic dispatcher states.\n"
        "-- Removed 0 private state helpers and 1 unused private initializer(s).\n"
        "-- Runtime-dependent flattened control flow is retained; this file does not execute the input.\n"
        "print(1)\n"
    )
    assert python_verdicts_of(fixture) == [], "我們自己寫的報告行被當成了殼名"
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "header.lua"
        p.write_text(fixture, encoding="utf-8")
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
    assert v["name"] == "generic", v
    assert "Luraph" not in v["label"], v
    # and the marker line [11] adds on purpose is deliberately NOT in that table: it is the
    # one line the dispatcher has to keep reading as a routing verdict
    assert not any("protection" in rx.lower() for rx in lines), lines
    assert python_verdicts_of("-- Protection: LuaObfuscator\nprint(1)\n") == ["luaobfuscator"]
    # ... and the ignore table carries no entry that cannot fire. Rule G: a table row is a claim
    # about the user's files, so #296 pins both sides of what it measured on 2026-10-15 - the one
    # MoonVeil report line that needs suppressing is in the list, and the nine that were added
    # before they were measured are not. Re-adding one of those is exactly the accident this stops.
    assert "^-- reconstructed from" in lines, lines
    for dead in ("^-- 引擎自報:", "^-- 狀態封頂的原因:", "^-- 這一層交出的檔案",
                 "^-- original local names and comments", "^-- stable r/u names",
                 "^-- moonveil v1\\.4\\.5 source-level static recovery",
                 "^-- recovered \\d+ literal strings",
                 "^-- removed \\d+ private state helpers",
                 "^-- runtime-dependent flattened control flow"):
        assert dead not in lines, f"{dead} was measured never to fire on any artifact of either profile"


def t_moonveil_is_a_declared_brand_and_not_a_shell_guess():
    """MoonVeil is a brand the pipeline can read off the file but has no engine for, and it
    used to reach the log only through unknown_shell as `shell:moonveil` - which is the
    wording for "we heard the name", while the 偵測 line two below said the version. The row
    is measured against the characters the user's own 2.0.23 carrier writes (copied here as
    our own one-line fixture, not as the script), so the name is declared, not guessed."""
    sig = table()
    assert "moonveil" in sig["signatures"], "signatures.json lost the moonveil row"
    banner = "-- This script was generated using MoonVeil 2.0.23 [https://moonveil.cc]\n"
    assert python_verdicts_of(banner + "local a = 1\n") == ["moonveil"]
    # a banner row is only credible where the protector writes it
    assert "moonveil" not in python_verdicts_of("local a = 1\n" * 4000 + banner)
    assert python_verdicts_of("local moonveil = 1\nreturn moonveil\n") == []
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "mv.lua"
        p.write_text(banner + "return 1\n", encoding="utf-8")
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
    # the Node layer has no engine for it either, so it stays generic - but it names the
    # same protector, so the two lines in one log can no longer disagree about who made it
    assert v["name"] == "generic" and "moonveil" in v["label"].lower(), v
    assert "2.0.23" in v["label"], v


def t_a_banner_less_moonveil_file_is_named_by_its_ladder_shape():
    """MoonVeil writes its `generated using MoonVeil ...` line as a banner, and a copy that
    lost it - re-saved by an editor, produced with the banner step off, or the payload left
    after one peeled layer - used to reach the log as 未辨識 even though the file is full of
    this protector's own work. The token row is the library-rebind ladder the generator
    writes around every rebound stdlib function: `b={[0b10]=0b11,[0b11]=b}b[1]=b`, a two-key
    table that reads back through the name it was stored under. It is written with a
    backreference, so all three names have to be the same one - that is what keeps the shape
    the generator's and not "any table with two numeric keys". Measured 2026-10-08 against
    10110 .lua/.luau files in this workspace: 11 match and every one of them carries the
    MoonVeil banner (they are the user's 2.0.23 carrier and copies of it, all under
    scratch/); of the 2954 files inside the shipped tree 0 match; the carrier itself has 45
    such sites.

    Naming is all this row claims. The ladder tables escape into VM calls, so they are not a
    foldable alias, and a ladder spelled in decimal (`{[2]=3,[3]=b}b[1]=b`) is not named
    either - such a file stays on behaviour tracing instead of being guessed at."""
    sig = table()
    rows = {(r["re"], r["where"]) for r in sig["signatures"]["moonveil"]}
    assert any(w == "token" for _re, w in rows), f"moonveil lost its token row: {rows}"

    ladder = MV_PLAIN
    assert python_verdicts_of(ladder) == ["moonveil"], python_verdicts_of(ladder)

    # three ways to be nearly the shape and not it
    assert python_verdicts_of("local t={[0b10]=0b11,[0b11]=b} print(t)\n") == []
    assert "moonveil" not in python_verdicts_of("local a,b={},{} b={[0b10]=0b11,[0b11]=a}b[1]=b\n"), \
        "the backreference stopped binding: any two names now make a MoonVeil"
    assert python_verdicts_of(ladder.replace("0b10", "2").replace("0b11", "3")) == []

    # a token row keeps the wide window, so it is still read 100 KB in ...
    assert python_verdicts_of(("local a = 1\n" * 9000) + ladder) == ["moonveil"]
    # ... and not past it
    pad = "local a = 1\n" * (int(sig["scan"]["token_bytes"]) // len("local a = 1\n") + 50)
    assert "moonveil" not in python_verdicts_of(pad + ladder)

    # naming a protector and being able to strip it stayed two different claims until 2026-10-15
    # (#296): the row now exists, it names the vendored v1.4.5 engine, and the pipeline that
    # used to be the only thing this brand ever reached is kept behind that engine - the engine
    # refuses any other version without writing a file, so that step is what still serves 2.0.23.
    # Since 2026-10-20 a static container reporter sits in front of both; it lifts nothing, so the
    # order that matters here is the engine still before the pipeline.
    assert sig["tool_order"]["by_verdict"].get("moonveil") == \
        ["luauvmp_analyse", "moonveil_deobf", "main_launcher"], sig["tool_order"]["by_verdict"].get("moonveil")
    mv_row = sig["tool_order"]["by_verdict"]["moonveil"]
    assert mv_row.index("moonveil_deobf") < mv_row.index("main_launcher")

    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "mv.lua"
        p.write_text(ladder, encoding="utf-8")
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
        feats = json.loads(node(
            "const f=require('./src/fingerprint.js');"
            "console.log(JSON.stringify(f.features(require('fs')"
            ".readFileSync(process.argv[1],'utf8')).map(x=>x.id)))", str(p)))
    # the Node pipeline has no engine for it either, so 偵測 stays on behaviour tracing while
    # [分析] names the brand from the shape. The plan-2 feature list sees the same ladder
    # (src/fingerprint.js -> rebound_stdlib_ladder), so the two lines describe one shape.
    assert v["name"] == "generic" and v["confidence"] < 0.5, v
    assert "rebound_stdlib_ladder" in feats, feats


def t_a_banner_less_prometheus_file_is_named_by_its_generator_shape():
    """Prometheus only writes a banner when its Watermark step is on, and the outputs that
    came with the promdeobf attachment have none at all, so they used to reach the log as
    "nothing detected" and run on the generic pipeline while the vendored Prometheus V2
    deobfuscator sat next to them unused. The token row is that tool's ConstantArray shuffle
    loop - shape, not name - measured 2026-10-06 on 87 banner-less upstream outputs (55
    carry it) against 2731 files of this tree and the 98 fixtures of the ten other
    attachments (0 carry it).

    Re-measured 2026-10-13 because the row could not read a Medium or Strong file: those presets
    run the generator's own "Numbers To Expressions" step over this very loop, so the pair
    elements and both comparison indices come out as arithmetic (`{{970302+-970301;…}})do while
    w[-316585-(-316586)]<w[23585+-23583]do`) and the old `\\{\\{1[,;]\\d{1,3}\\}` / `[\\w+]`
    spelling only ever matched the presets that skip that step. The generalised row is
    PROM_MUTATED below, taken verbatim out of a Medium artifact this project generated
    (scratch/tmp601_gen/prom_Medium.lua). Sweep of the shipped string, in both engines, over
    6,877 .lua/.luau files (this tree 2,960, the installed copy 2,389, the session folder with
    the user extracts 818, the workspace 710): 59 hits, and every one of them is a Prometheus
    artifact of our own earlier measurement runs - output/meas/prometheus_*, scratch/p93/measure/
    prometheus-*/<ts>/sample/* (that `sample` is a per-run copy folder inside that measurement,
    not the project's sample/), scratch/promprobe, scratch/prom_weak, scratch/mefold_*,
    scratch/po_prometheus_* and this round's scratch/tmp601_gen. 0 hits in decompiler-tools/,
    0 in the project's sample/ (the 12 shipped files keep their own verdicts), 0 in the
    installed copy, 0 in the user extracts: scratch/p601_prom_token_measure.log."""
    sig = table()
    rows = {(r["re"], r["where"]) for r in sig["signatures"]["prometheus"]}
    assert any(w == "token" for _re, w in rows), f"prometheus lost its token row: {rows}"

    prelude = ('return(function(...)local F={"a=9+;=";"aG;>dIo";"aq#5?Uo"}'
               'for k,X in ipairs({{1,7},{1;6};{7,7}})do while X[1]<X[2]do '
               'F[X[1]],F[X[2]],X[1],X[2]=F[X[2]],F[X[1]],X[1]+1,X[2]-1 end end '
               'local function k(k)return F[k-6094]end return k end)\n')
    assert python_verdicts_of(prelude) == ["prometheus"], python_verdicts_of(prelude)

    # the same loop as the Medium/Strong presets really write it (2026-10-13, verbatim from a
    # generated artifact), with no banner anywhere in the file
    assert python_verdicts_of("return(function(...)local h={\"a\"}" + PROM_MUTATED +
                              " return h end)\n") == ["prometheus"]

    # the loop has to be the real one: an ordinary table of pairs, and the same table
    # without the two-index comparison, are both just Lua
    assert python_verdicts_of("for _,r in ipairs({{1,7},{1,6}}) do print(r[1]) end\n") == []
    assert "prometheus" not in python_verdicts_of(
        prelude.replace("do while X[1]<X[2]do", "do"))
    # and the arithmetic version is not "any loop that compares something": drop the
    # index-vs-index comparison, or compare a length instead of two slots, and it is ordinary
    # Lua again
    assert "prometheus" not in python_verdicts_of(
        PROM_MUTATED.replace("do while w[-316585-(-316586)]<w[23585+-23583]do", "do"))
    assert "prometheus" not in python_verdicts_of(
        PROM_MUTATED.replace("<w[23585+-23583]", "<#h"))
    # a token row keeps the wide window, so it is still read 100 KB in ...
    assert python_verdicts_of(("local a = 1\n" * 9000) + prelude) == ["prometheus"]
    # ... and not past it
    pad = "local a = 1\n" * (int(sig["scan"]["token_bytes"]) // len("local a = 1\n") + 50)
    assert "prometheus" not in python_verdicts_of(pad + prelude)

    # naming it only helps if the queue actually changes: the verdict has to put the engines
    # that can read this family in front of the generic pipeline. yanto_v3 leads since
    # 2026-12-10: measured on the frozen 22,686 B dispatcher, the default chain now
    # delivers 35,495 B of structured text instead of the 2,016 B leakd_prom pass-through.
    # It stays behind a named-opaque-dispatcher guard and is capped at PARTIAL. leakd_prom
    # follows because it is the only other engine measured returning plain readable source
    # (20,971 B -> 261 B), and its restore.js writes nothing when upstream warns that the
    # lift did not finish, so later steps still read the original in that case.
    order = sig["tool_order"]["by_verdict"]["prometheus"]
    assert order == ["yanto_v3", "leakd_prom", "prometheus_v2", "main_launcher", "prometheus"], order
    tools = dispatcher().discover_tools()
    if any(t.key == "yanto_v3" for t in tools):
        assert dispatcher().pick(tools, "lua_source", ["prometheus"])[0].key == "yanto_v3"

    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "prom.lua"
        p.write_text(prelude, encoding="utf-8")
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
    # the Node pipeline stays on its own evidence here: this file has no banner and
    # engines.json has no enabled Prometheus engine, so 偵測 says "behaviour trace only"
    # while [分析] names the protector from the shape. Different layers, different proof -
    # the plan-2 feature list is what carries the shape over to the report
    # (src/fingerprint.js -> shuffled_lookup_tables), and zero.test.js guards that.
    assert v["name"] == "generic" and v["confidence"] < 0.5, v


def t_a_banner_less_luast_file_is_named_by_its_flattened_dispatcher():
    """Luast writes its `-- generated by luast v1.0.1 https://luast.clv.cloud` line as a
    banner, but the payloads it hides behind a loader never carry one, and neither does a
    copy that lost the first line. The token row is the shape that generator leaves at every
    dispatch site: `while true do x = 7 - x;` - a counter that flips between two values by
    subtracting itself from a constant, spelled with a backreference so both names have to be
    the same variable.

    Measured 2026-10-12 (scratch/p546_luast_token_measure.py and a re-run the same evening):
    over the 11,046 .lua/.luau files loose in this workspace 30 match, and every one of them
    is the bundled Luast sample, a copy or restore output of it, or one of the five functions
    `scratch/p419/analysis/Tapping Simulator/functions/` cut out of that same sample; over
    the 2,954 files inside the shipped tree exactly 1 matches - that sample, banner included.
    So the shape belongs to this generator and is not "any loop that assigns to itself".

    The row also has to keep the engine to itself: measured the same day and re-measured after
    the stale-slot guard shipped, planning `luast -> main_launcher` made the run deliver the
    launcher's 541-byte PARTIALLY_RESOLVED trace shell instead of restore.py's 15,991-byte file
    (scratch/p547_chain.log), because the scoring counts
    surviving signatures first and the shell has none. A second opinion that throws away the
    first one is not a second opinion."""
    sig = table()
    rows = {(r["re"], r["where"]) for r in sig["signatures"]["luast"]}
    assert any(w == "token" for _re, w in rows), f"luast lost its token row: {rows}"

    ladder = "local x = 0\nwhile true do x = 7 - x; if x == 1 then print(1) end end\n"
    assert python_verdicts_of(ladder) == ["luast"], python_verdicts_of(ladder)

    # three ways to be nearly the shape and not it
    assert "luast" not in python_verdicts_of(
        "while true do y = 7 - x; end\n"), "the backreference stopped binding"
    assert python_verdicts_of("while true do x = 7 - x end\n") == []
    assert python_verdicts_of("local i = 0\nwhile true do i = i + 1 end\n") == []

    # a token row keeps the wide window, so it is still read 100 KB in ...
    assert python_verdicts_of(("local a = 1\n" * 9000) + ladder) == ["luast"]
    # ... and not past it
    pad = "local a = 1\n" * (int(sig["scan"]["token_bytes"]) // len("local a = 1\n") + 50)
    assert "luast" not in python_verdicts_of(pad + ladder)

    order = sig["tool_order"]["by_verdict"]["luast"]
    assert order == ["luast"], f"{order}: a chained step can hand the file to a worse result"
    tools = dispatcher().discover_tools()
    if any(t.key == "luast" for t in tools):
        assert [t.key for t in dispatcher().pick(tools, "lua_source", ["luast"], None)] == \
            ["luast"], "the dispatcher no longer reads this row"

    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "luast.lua"
        p.write_text(ladder, encoding="utf-8")
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
    # a shape says who it looks like, not who packed it, so the Node layer keeps its own
    # evidence and does not announce a brand from here (src/detect.js -> brandNamed only
    # accepts banner rows)
    assert v["name"] == "generic" and v["confidence"] < 0.5, v


def t_a_weak_shape_never_outranks_a_brand_that_named_itself():
    """2026-10-08 (bug 167): the banner-less v14 rows are "how the file opens" plus "some
    library word appears near it". MoonVeil's carrier opens the same way and rebinds bit32
    too, so the very same file - its banner line cut - was named Luraph v14.x by both layers:
    ['luraph_v14', 'moonveil'] from the dispatcher and confidence 0.8 from src/detect.js,
    which is an engine pick, not a note. Measured with scratch/p201_v14_fp.js over the 2928
    .lua/.luau files shipped in this tree: those three rows match 0 of them as they stand, so
    ranking them under a brand that wrote its own evidence costs no detection of ours.

    `weak` is the table's word for that, and both layers read it - the dispatcher still lists
    the shape, just after the self-named brand, so a file wrapped in two protectors keeps
    both engine chains; src/detect.js drops the claim outright, because its verdict decides
    which engine runs. Neither layer deletes the rule: a file that opens like v14 and names
    nothing else is still called v14 (the last block below)."""
    sig = table()
    rows = sig["signatures"]["luraph_v14"]
    assert [r.get("weak") for r in rows] == [None, True, True, True], \
        f"the v14 rows changed rank without saying so: {rows}"
    shapes = sig["node_pipeline"]["luraph_v14_shapes"]
    assert all(s.get("weak") for s in shapes), \
        "the Node-side copies of those shapes are unmarked again"

    # the carrier-shaped fixture trips the v14 opening AND carries MoonVeil's own ladder
    both = python_verdicts_of(MV_CARRIER)
    assert "luraph_v14" in both, f"the loose shape stopped being reported at all: {both}"
    assert both[0] == "moonveil", f"a guess outranked the brand that named itself: {both}"

    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "mv_nobanner.lua"
        p.write_text(MV_CARRIER, encoding="utf-8")
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
    # and here that matters twice over: the label printed as 偵測, and the engine chain the
    # run executes, both said "Luraph v14.x" for a MoonVeil file
    assert v["name"] != "luraph_v14" and v["confidence"] < 0.5, v

    # which window a row is read in is part of the claim, not an implementation detail: a
    # banner row only counts near the top, a token row reaches deep into a megabyte file.
    # Dropping the ladder below the head slice while it stays inside the wide window has to
    # keep the demotion - if both kinds were read in the head slice the ladder would go
    # unseen and this file would be named Luraph again.
    head_pad = "local pad = 1\n" * (sig["scan"]["banner_bytes"] // 16 + 200)
    deep = "return({K=function()\n" + head_pad + MV_LADDER + "end})\n"
    assert len(head_pad) > sig["scan"]["banner_bytes"], "the pad never left the head slice"
    assert deep.index("[0b10]") < sig["scan"]["token_bytes"], "the pad overshot the wide window"
    assert python_verdicts_of(deep)[0] == "moonveil", python_verdicts_of(deep)
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "deep.lua"
        p.write_text(deep, encoding="utf-8")
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
    assert v["name"] != "luraph_v14", f"a token row stopped reaching past the head: {v}"

    # ... and the wide window stays wide-but-finite: the same ladder written past it names
    # nothing, so the shape that opened the file keeps its own (demoted) verdict.
    far = "return({[1]=bit32.bxor})\n" + ("local a = 1\n" * (sig["scan"]["token_bytes"] // 12 + 50)) + MV_LADDER
    assert far.index("[0b10]") > sig["scan"]["token_bytes"], "the ladder sat inside the window"
    assert python_verdicts_of(far) == ["luraph_v14"], python_verdicts_of(far)
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "far.lua"
        p.write_text(far, encoding="utf-8")
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
    assert v["name"] == "luraph_v14" and v["confidence"] == 0.8, v

    # without another protector's evidence the shape still names v14 in both layers - the
    # rule is demoted, not deleted
    loose = "return({[1]=bit32.bxor,[2]=1})\n"
    assert python_verdicts_of(loose) == ["luraph_v14"], python_verdicts_of(loose)
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "v14.lua"
        p.write_text(loose, encoding="utf-8")
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
    assert v["name"] == "luraph_v14" and v["confidence"] == 0.8, v

    # and "another protector" means exactly that: a Luraph row is the same protector's work,
    # so it must not hush the v14 shape into "unknown" on a file that carries Luraph's own
    # macro name next to that opening.
    lph = "return({[1]=bit32.bxor}) local LPH_ENCSTR=function(s) return s end\n"
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "lph.lua"
        p.write_text(lph, encoding="utf-8")
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
    assert v["name"] == "luraph_v14", v


def t_our_static_pass_report_line_is_never_a_leftover_shell():
    """2026-10-07: the fifth engine ([11] zero_offline, level 2) round-tripped to a file
    whose header says `-- 靜態還原: zero_obf` - the name of the decoder *we* ran. The
    residual-shell scan read that word and reported the shell as still present, which is
    the #93 bug class again one line further down the header: `-- engine:` and
    `-- 混淆器:` were already excluded, `-- 靜態還原:` / `-- static pass:` were not.

    Only our own report shapes are excluded, and only in the top comment block: the
    protector's banner in that same block, and the same words after real code, still count.
    """
    sig = table()
    for shape in ("^-- static pass:", "^-- 靜態還原:", "^-- recovered:", "^-- 還原統計:",
                  "^-- lift source:", "^-- 提升來源:"):
        assert shape in sig["scan"]["own_header_lines"], f"own-header list lost {shape}"

    ours = ("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
            "-- 混淆器: ZERO Obfuscator v2.21\n"
            "-- 靜態還原: zero_obf\n"
            '-- 還原統計: {"strings":11,"decoderCallsLeft":0}\n'
            'print("PROBE-START")\n')
    assert python_verdicts_of(ours) == [], python_verdicts_of(ours)
    en = ("-- Devirtualization status: PARTIALLY_RESOLVED\n"
          "-- obfuscator: prometheus\n"
          "-- static pass: prometheus_v2\n"
          "-- recovered: {\"folded\":16}\n"
          "print(1)\n")
    assert python_verdicts_of(en) == [], python_verdicts_of(en)

    # #285 added the cap sentence, and it is the one header line that talks about other
    # protectors by name in ordinary prose ("a static devirtualizer", "the ORIGINAL obfuscated
    # file"). It is excluded by its own shape, in both languages, exactly like the rest.
    cap_en = ("-- Devirtualization status: PARTIALLY_RESOLVED\n"
              '-- lift source: the step before this one (leakd_prom) is a static devirtualizer '
              'that cannot show its own output is the whole program - to let another engine try '
              'the rest, drop the ORIGINAL obfuscated file in again\n'
              "print(1)\n")
    assert python_verdicts_of(cap_en) == [], python_verdicts_of(cap_en)
    cap_zh = ("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
              "-- 提升來源: 這一步之前那一步（leakd_prom）是靜態去虛擬化，"
              "請把原本那支混淆檔再丟進來一次\n"
              "print(1)\n")
    assert python_verdicts_of(cap_zh) == [], python_verdicts_of(cap_zh)
    with tempfile.TemporaryDirectory() as d:
        for name, text in (("cap_en.lua", cap_en), ("cap_zh.lua", cap_zh)):
            p = Path(d) / name
            p.write_text(text, encoding="utf-8")
            v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
            assert v["name"] == "generic" and "leakd" not in v["label"], (name, v)

    # the exclusion stops at the first line of real code
    late = 'print(1)\n-- 靜態還原: ZERO Obfuscator v2.21\n'
    assert "zero_obf" in python_verdicts_of(late), python_verdicts_of(late)
    # and it never swallows a protector's own banner sitting in the same block
    both = ("-- Devirtualization status: PARTIALLY_RESOLVED\n"
            "-- 靜態還原: zero_obf\n"
            "-- This file was protected using ZERO Obfuscator v2.21\n"
            "print(1)\n")
    assert python_verdicts_of(both) == ["zero_obf"], python_verdicts_of(both)


def t_a_banner_less_zero_file_is_named_by_its_timing_probe():
    """ZERO writes a `protected using ZERO Obfuscator` banner by default, but the banner is
    an option (`header`), and a file without it used to reach the log as 未辨識. The token
    row is the engine's own load-time timing probe - shape, not name - measured 2026-10-07
    on all 17 artifacts this folder generated at every level (light/weak/ours/prom/prom-vm,
    with and without the Prometheus fusion layer): 17 of 17 carry it. Against 13,162
    .lua/.luau/.txt files of this tree and of the attachment scratch copies: 0 carry it."""
    sig = table()
    rows = {(r["re"], r["where"]) for r in sig["signatures"]["zero_obf"]}
    assert any(w == "token" for _re, w in rows), f"zero_obf lost its token row: {rows}"

    probe = ('local _canary=false pcall(function() local _t0=(type(os)=="table" and '
             'type(os.clock)=="function") and os.clock() or 0 local _s=0 '
             'for _i=1,29911 do _s=_s+_i%7 end end)\nprint("PROBE-START")\n')
    assert python_verdicts_of(probe) == ["zero_obf"], python_verdicts_of(probe)

    # the probe has to be the whole shape: a plain pcall, a timing loop that is not the
    # generator's, and the same text with the environment check removed are all just Lua
    assert python_verdicts_of('pcall(function() print(1) end)\n') == []
    assert python_verdicts_of(
        probe.replace('type(os.clock)=="function"', 'type(os)=="table"')) == []
    # the loop count is not part of the anchor (it is randomised per build), so a shorter
    # one has to keep matching - the shape is, never the number
    assert python_verdicts_of(probe.replace("29911", "10")) == ["zero_obf"]
    assert "zero_obf" not in python_verdicts_of(
        probe.replace('local _t0=(type(os)=="table"', 'local _t0=(os=="table"'))

    # a token row keeps the wide window, so it is still read 100 KB in ...
    assert python_verdicts_of(("local a = 1\n" * 9000) + probe) == ["zero_obf"]
    # ... and not past it
    pad = "local a = 1\n" * (int(sig["scan"]["token_bytes"]) // len("local a = 1\n") + 50)
    assert "zero_obf" not in python_verdicts_of(pad + probe)

    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "zero.lua"
        p.write_text(probe, encoding="utf-8")
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
    # the Node engine registry is untouched by this: it has no enabled ZERO engine, so it
    # keeps calling the file generic while [分析] names the protector from the shape
    assert v["name"] == "generic" and v["confidence"] < 0.5, v


def t_a_banner_less_classic_ironbrew_file_is_named_by_its_loader_prelude():
    """IronBrew 1.x / the "classic" family writes no banner at all: the five shells shipped
    inside decompiler-tools/2-deobfuscators/IronbrewDeobfuscator/src/Samples open with the
    library-rebind prelude and nothing else, so they used to reach the log as 未辨識, ran on the
    generic pipeline, and were delivered as 「完全還原」 with the loader still in them
    (measured 2026-10-19: a 14,114 B shell came back as 11,727 B of the same shell). The row
    below is that prelude - seven aliases, in the generator's order, with nothing but a
    semicolon between them - and it is the shape the vendored devirtualizer can actually read.

    The separator discipline is what keeps this off LuaObfuscator. Ferib's prelude binds the
    same library functions but puts `tonumber` first and slips `string.gsub`/`string.rep`
    between `string.sub` and `table.concat`; that is 40 bytes of other aliases inside the chain,
    and a row that allowed a loose gap (the first draft used `[\\s\\S]{0,60}`) named
    decompiler-tools/2-deobfuscators/luraph-v14x-v15-deobfuscator/idk.txt - a LuaObfuscator
    Alpha 0.10.9 file - as IronBrew. Sweep in both engines over 33,356 .lua/.luau/.txt files of
    this tree, the installed copy and the workspace: 139 files hit, 34 distinct contents, and the
    Node `RegExp` set is the same 139 files the Python `re` set found
    (scratch/p679_ib_classic_fp4.log). Sorting those 34 contents by the evidence inside each
    file gives 0 that are not an IronBrew shell (scratch/p679_ib_classic_fp5.log), and every hit
    is one of those five sample files (or a copy of one)."""
    sig = table()
    rows = sig["signatures"]["ironbrew2"]
    prelude_rows = [r for r in rows if r["where"] == "token"]
    assert len(prelude_rows) == 1, f"classic prelude row missing or doubled: {rows}"
    # IronBrew 2.7.0 does write a banner, so this row may not claim the report name
    # (tests above: a brand with a banner row keeps the two layers on different evidence)
    assert not any(r.get("name") for r in rows), rows

    minified = ("local d=string.byte;local f=string.char;local c=string.sub;"
                "local b=table.concat;local s=table.insert;local C=math.ldexp;"
                "local S=getfenv or function()return _ENV end;local l=setmetatable;\n")
    wide = ("local Byte = string.byte\nlocal Char = string.char\nlocal Sub = string.sub\n"
            "local Concat = table.concat\nlocal Insert = table.insert\nlocal LDExp = math.ldexp\n"
            "local GetFEnv = getfenv or function()\n    return _ENV\nend\n"
            "local Setmetatable = setmetatable\n")
    ferib = ("local v0=tonumber;local v1=string.byte;local v2=string.char;local v3=string.sub;"
             "local v4=string.gsub;local v5=string.rep;local v6=table.concat;local v7=table.insert;"
             "local v8=math.ldexp;local v9=getfenv or function() return _ENV;end ;\n")
    assert python_verdicts_of(minified) == ["ironbrew2"], python_verdicts_of(minified)
    assert python_verdicts_of(wide) == ["ironbrew2"], python_verdicts_of(wide)
    # the protector that started this test: same library words, a different generator
    assert "ironbrew2" not in python_verdicts_of(ferib), python_verdicts_of(ferib)

    # every alias in the row is load-bearing: drop one, or let another binding fall inside the
    # chain, and it stops being this generator's prelude
    for token in ("local f=string.char;", "local c=string.sub;", "local b=table.concat;",
                  "local s=table.insert;", "local C=math.ldexp;",
                  "local S=getfenv or function()return _ENV end;"):
        assert "ironbrew2" not in python_verdicts_of(minified.replace(token, "")), token
    assert "ironbrew2" not in python_verdicts_of(
        minified.replace("local f=string.char;", "local z=string.gsub;local f=string.char;"))
    # ... and an ordinary rebind block is just Lua
    assert python_verdicts_of("local b = string.byte\nlocal c = string.char\nprint(b, c)\n") == []

    # a token row keeps the wide window, so the prelude is still read 100 KB in ...
    assert python_verdicts_of(("local a = 1\n" * 9000) + minified) == ["ironbrew2"]
    # ... and not past it
    pad = "local a = 1\n" * (int(sig["scan"]["token_bytes"]) // len("local a = 1\n") + 50)
    assert "ironbrew2" not in python_verdicts_of(pad + minified)

    NODE_BRAND = ("const d=require(process.argv[1]);const fs=require('fs');"
                  "console.log(String(d.brandNamed(fs.readFileSync(process.argv[2],'utf8'))))")
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "ib.lua"
        p.write_text(minified, encoding="utf-8")
        # different layers, different proof: the dispatcher routes on the body shape, while the
        # report layer keeps to a name the file itself writes - which is why the header of this
        # delivery cannot say 完全還原 either (auto-decompile.py registers the devirtualizer with
        # unproven_lift, so the step that finds no shell still caps its verdict at 部分還原)
        assert node(NODE_BRAND, str(ROOT / "src" / "detect.js"), str(p)) == "null", p
        assert python_verdicts(p) == ["ironbrew2"], python_verdicts(p)
        v = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(p)))
    assert v["name"] == "generic" and v["confidence"] < 0.5, v

    # naming it only helps if the queue changes: the static devirtualizer first (2026-11-17:
    # ironbrew2_deob turns the shell into standard Lua 5.1 bytecode without spawning anything
    # beyond the bundled unluac), then the .NET engine that reads those bytes, then the generic
    # pipeline - see tests/test_auto_decompile.py for the stdin/crash-code handover.
    order = sig["tool_order"]["by_verdict"]["ironbrew2"]
    assert order == ["ironbrew2_deob", "ironbrew", "unluac_rs", "main_launcher"], order
    tools = dispatcher().discover_tools()
    if any(t.key == "ironbrew2_deob" for t in tools):
        assert dispatcher().pick(tools, "lua_source", ["ironbrew2"])[0].key == "ironbrew2_deob"
    elif any(t.key == "ironbrew" for t in tools):
        assert dispatcher().pick(tools, "lua_source", ["ironbrew2"])[0].key == "ironbrew"


def t_the_online_fixture_keeps_the_shape_it_was_measured_as():
    """The one sample that arrived as a link, not as an attachment (2026-10-10, YLI/ZERO).

    It is **one-sided**: a live protected download has no clean twin, so this is a
    characterisation card, not an expected-output fixture. What the test pins is the identity
    of the bytes and the two counts that explain where our pipeline stops - the indexed string
    pool `________uguc(N)` (which `src/zero_obf.js` folds) and the whole-array XOR prelude
    `_SD({…})` / `_BX(b,(54+i*7)%256)` (which it does not). If those numbers move, the file is
    a different file and the card has to be re-measured before anything cites it.

    It also pins the two things that must never be true of a fetched sample: it carries no
    credential of its own (the ?key= belonged to the link, not the script), and the layers do
    not contradict each other about it.
    """
    import hashlib
    f = ROOT / "sample" / "YLI-ZERO-9f3k5mkkaz.lua"
    assert f.is_file(), "the online sample left the corpus - re-measure, do not delete the card"
    blob = f.read_bytes()
    assert len(blob) == 323_086, len(blob)
    assert hashlib.sha256(blob).hexdigest() == (
        "8674acb023d42dc0335352c3e3558451a467ddff34b84e711a951f8891b861ab"), "fixture replaced"
    text = blob.decode("utf-8", "replace")
    assert "?key=" not in text and "71875285" not in text, "a credential arrived with the script"

    measured = {"________uguc(": 39, "_SD(": 110, "_BX(": 4, "loadstring": 3,
                "debug.info": 6, 'error("[protected]': 5}
    for needle, count in measured.items():
        assert text.count(needle) == count, f"{needle}: measured {text.count(needle)}, card says {count}"

    assert "zero_obf" in python_verdicts(f), python_verdicts(f)


def t_the_five_readers_of_a_luau_header_agree():
    """A Luau chunk is named by five readers: the dispatcher's detect_kind, compatibility_check's
    classify, tools/bytecode_probe.py, src/bytecode.js, and the engines.json interpreter's
    detector. Measured 2026-10-18: four agreed and the file on disk that still asked for a
    `\\0luau` literal printed "not bytecode" for the same bytes the pipeline had just planned a
    decompiler for. Heads are passed as hex so no shell quoting or text encoding can change a
    byte between the layers being compared."""
    import importlib.util

    heads = {
        "03090000": True,   # official luau-compile 0.590: v3, second byte is the proto count
        "06030000": True,   # 0.656, and the .luac fixtures vendored inside the decompiler
        "0c030000": True,   # the v12 fixtures the BCVersion >= 10 cap is about
        "0e030000": True,   # what official 0.743 writes today
        "08000000": True,   # inside the text-free band: judged on the first byte alone
        "006c756175": False,  # the shape the dead rule demanded: version 0 is an error container
        "09006c00": False,    # UTF-16 source opening on a tab - 0x00 in the second byte
        "11030000": False,    # above the newest loader (upstream BCVersion is 14)
        "6c6f6361": False,    # "loca": an ordinary source file
        "1b4c756151": False,  # Lua 5.1 bytecode, which is not Luau
        "1b4c4a01": False,    # LuaJIT bytecode
    }

    def load(name, path):
        spec = importlib.util.spec_from_file_location(name, str(path))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod

    dispatcher = load("parity_dispatcher", ROOT / "auto-decompile.py")
    compat = load("parity_compat", ROOT / "compatibility_check.py")
    probe = load("parity_probe", ROOT / "tools" / "bytecode_probe.py")

    js = (
        "const b=require('./src/bytecode.js');const e=require('./src/engines.js');"
        "const re=e.detectPattern('\\\\u0000luau');const out={};"
        "for(const h of process.argv.slice(1)){"
        "const buf=Buffer.from(h,'hex');const c=b.classifyBuffer(buf);"
        "out[h]={js:b.isLuauHead(buf),registry:re.test(buf.toString('latin1'))};}"
        "console.log(JSON.stringify(out))"
    )
    js_out = json.loads(node(js, *heads))

    with tempfile.TemporaryDirectory() as d:
        for hexed, want in heads.items():
            path = Path(d) / f"{hexed}.bin"
            path.write_bytes(bytes.fromhex(hexed))
            data = path.read_bytes()
            answers = {
                "detect_kind": dispatcher.detect_kind(path) == "luau_bytecode",
                "compatibility_check": bool(compat.classify(data)
                                            and compat.classify(data).startswith("Luau")),
                "bytecode_probe": "Luau bytecode" in probe.inspect(path),
                "bytecode.js": js_out[hexed]["js"],
                "engines.json": js_out[hexed]["registry"],
            }
            disagree = [k for k, v in answers.items() if v != want]
            assert not disagree, f"{hexed} ({'Luau' if want else 'not Luau'}): {disagree} said " \
                                 f"{answers}, and detect_kind called it {dispatcher.detect_kind(path)}"


LP_SIGN_PROBE = 'local ServerName = "MeiTuan Happy Dog"\nlocal function greet(name)\n    print("hello " .. name .. " on " .. ServerName)\nend\ngreet("Rex")\n'

def t_a_luau_protect_build_is_named_by_the_table_on_both_sides():
    """2026-10-21: the companion protector vendored inside the luau-decompiler folder has been on
    disk since 2026-10-05 and was named by nothing, so its files read as ordinary Luau source and
    reached no engine. This builds one here, offline, and requires the shared table to name it on
    BOTH sides (Python dispatcher and src/detect.js) - and to keep naming it after our own step has
    annotated the file, because the appended block leaves the generator's banner byte for byte and
    #198 says a self-named shell must never read as an unprotected file. Ordinary source is
    required to stay silent, which is what makes the row a claim about the banner rather than a
    shape match that mostly fires on normal code."""
    exe = None
    for name in ("luau-protect.exe", "luau-protect"):
        cand = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luau-decompiler" / "bin" / name
        if cand.is_file():
            exe = cand
            break
    if exe is None:
        print("  SKIP t_a_luau_protect_build_is_named_by_the_table_on_both_sides "
              "(no vendored luau-protect on this machine)")
        return
    with tempfile.TemporaryDirectory() as d:
        work = Path(d)
        src = work / "probe.lua"
        src.write_text(LP_SIGN_PROBE, encoding="utf-8")
        carrier = work / "carrier.luau"
        r = subprocess.run([str(exe), str(src), "-o", str(carrier), "--max", "--seed", "424242"],
                           capture_output=True, text=True, errors="replace", timeout=120)
        assert r.returncode == 0 and carrier.is_file(), (r.returncode, r.stdout, r.stderr)
        assert python_verdicts(carrier) == ["luau_protect"], python_verdicts(carrier)
        assert python_verdicts(src) == [], python_verdicts(src)
        # Both rules carry the brand on their own: the banner line the generator writes, and the
        # carrier shape it emits. The 拆衛審計 [8] found that a real carrier matches both, so
        # editing the banner regex alone changed nothing - these two lines are what make each
        # regex individually load-bearing (and neither shape is one this table invented).
        assert python_verdicts_of('-- Generated by luau-protect v0.2.0' + chr(10)
                                 + 'local x = 1' + chr(10)) == ["luau_protect"]
        assert python_verdicts_of('local _P = {{c="abc",np=1,nl=1,nu=0,va=false,k=0}}'
                                  + chr(10)) == ["luau_protect"]
        # The Node layer keeps the same division the moonveil test records: detect() reports
        # `generic` for a brand with no JavaScript plugin, and puts the self-named banner in the
        # label. `name == luau_protect` is the Python table's job (it is what routes), so the
        # layers can only differ by job, never by drift. engines.json was not touched for this.
        js = json.loads(node(NODE_DETECT, str(ROOT / "src" / "detect.js"), str(carrier)))
        assert js["name"] == "generic" and js["confidence"] < 0.5, js
        assert "luau-protect v0.2.0" in js["label"], js
        # our annotation must not cost the file its own name
        unpacked = work / "unpacked.lua"
        adapter = ROOT / "tools" / "luauprotect_unpack.py"
        if adapter.is_file():
            r2 = subprocess.run([sys.executable, str(adapter), str(carrier), str(unpacked)],
                                capture_output=True, text=True, errors="replace", timeout=300)
            assert r2.returncode == 0, (r2.returncode, r2.stderr[-400:])
            assert python_verdicts(unpacked) == ["luau_protect"], python_verdicts(unpacked)
            body = carrier.read_bytes()
            assert unpacked.read_bytes()[:len(body)] == body, "the banner was not kept verbatim"


def main():
    tests = [v for k, v in sorted(globals().items()) if k.startswith("t_")]
    for fn in tests:
        fn()
        print(f"  PASS {fn.__name__}")
    print(f"{len(tests)} tests passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())

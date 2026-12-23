#!/usr/bin/env python3
"""Self-running tests for auto-decompile.py (no pytest needed)."""
from __future__ import annotations

import importlib.util
import contextlib
import http.client
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import traceback
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("auto_decompile", ROOT / "auto-decompile.py")


def load():
    m = importlib.util.module_from_spec(SPEC)
    SPEC.loader.exec_module(m)
    return m


def bundled_apphost(m, base: Path, key: str = "unluau") -> Path:
    """Lay a bundled compiled tool down the way *this* system publishes and runs it: the
    folder, the executable suffix and the exec bit all come from the same platform table the
    dispatcher reads. A hard-coded win-x64/Unluau.CLI.exe fixture cannot run on Linux or
    macOS, so the tests that used one asserted a discovery result the dispatcher is not
    allowed to give there."""
    dirs, stem = m.apphost_dirs(key, base)
    rids, exe = m.platform_candidates()
    p = dirs[0] / rids[0] / (stem + exe)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text("MZ", encoding="utf-8")
    os.chmod(p, 0o755)
    return p


def t_detect_kind():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        cases = [(b"\x1bLua54abc", "lua_bytecode"), (b"\x1bLJ\x01abc", "luajit_bytecode"),
                 (b"\x1bLJ\x02abc", "luajit_bytecode"), (b"\x1bLJ", "lua_source"),
                 (b"\x1bLJ3abc", "lua_source"), (b"\x0e\x03\x00\x00abc", "luau_bytecode"),
                 (b"local x = 1", "lua_source")]
        for i, (blob, want) in enumerate(cases):
            p = Path(d) / f"c{i}"
            p.write_bytes(blob)
            got = m.detect_kind(p)
            assert got == want, f"{blob!r}: {got} != {want}"


def t_luau_bytecode_is_a_bare_version_byte():
    """Luau writes no magic string at all: BCVersion is the first byte of the file, and the
    byte after it is the types-encoding version (v4+) or the proto count (v3). Measured
    2026-10-18 with the official luau-compile 0.743: 30 of 30 chunks start `0e 03`, and the
    .luac fixtures inside the vendored decompiler start `06 03` and `0c 03`. The rule this
    test replaces demanded a literal "luau" after the version byte - a shape no compiler ever
    wrote - so every real dump was called source and neither Luau decompiler was offered."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        for v in (3, 4, 6, 8, 9, 12, 14):
            p = Path(d) / f"v{v}"
            p.write_bytes(bytes([v]) + b"\x03\x00\x00\x01\x02")
            assert m.detect_kind(p) == "luau_bytecode", v
        # 3..8 cannot open a text file (tab, 0x09, is the lowest character a saved script
        # starts with), so they are accepted on the first byte. Above that the second byte
        # has to carry a count, not a letter: these are text and must stay text.
        for text in (b"\nluau = 1\n", b"\tluau1", b"local luau = 1", b"\x09\x00l\x00o\x00",
                     b"\x0e\x00\x00\x00", b"\x11\x03\x00\x00"):
            p = Path(d) / "t"
            p.write_bytes(text)
            assert m.detect_kind(p) == "lua_source", text
        # version 0 is the compilation-error container, not code, and 1-2 never shipped;
        # naming them bytecode would send them to a decompiler that can only fail.
        for v in (0, 1, 2):
            p = Path(d) / f"low{v}"
            p.write_bytes(bytes([v]) + b"\x03\x00\x00\x01\x02")
            assert m.detect_kind(p) == "lua_source", v


def t_real_luraph_header_is_detected():
    """The v15 files the user actually brings open with the Luraph banner, and a rebuild
    of it carries no LPH_ marker at all - the token-only rule missed 9 of 11 samples."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        def probe(text):
            p = Path(d) / f"{abs(hash(text))}.lua"
            p.write_text(text, encoding="utf-8")
            return m.detect_obfuscators(p)
        assert "luraph_v15" in probe(
            "-- This file was protected using Luraph Obfuscator v15.0 [https://lura.ph/]\n"
            "return setmetatable({Er=function(P) end})\n"), "banner"
        # same VM, banner stripped: the injected library table is the shape
        assert "luraph_v15" in probe(
            "return setmetatable({[33]=coroutine.wrap,[113]=buffer.len,[104]=bit32.countlz,"
            "He=function(h) end})\n"), "vm shape"
        assert "zero_obf" in probe("-- Protected using ZERO Obfuscator v2\nlocal a = 1\n"), "zero"
        assert "zero_obf" in probe("-- Zero_Obf by someone\nlocal a = 1\n"), "zero underscore"
        assert "shell:xhider" in probe(
            "--// This file was created by XHider https://discord.com/invite/E2N7w35zkt\nreturn 1\n")
        assert "shell:moonveil" not in probe(
            "-- This script was generated using MoonVeil 2.0.23 [https://moonveil.cc]\nreturn({})\n")
        # it is a declared brand now (src/signatures.json), not a name we only guessed from
        # the unknown-shell wording
        assert "moonveil" in probe(
            "-- This script was generated using MoonVeil 2.0.23 [https://moonveil.cc]\nreturn({})\n")


def t_a_bare_tool_name_is_not_a_signature():
    """`Prometheus` and `IronBrew` are things a normal script mentions - a monitoring
    client, an item name - so the plain word anywhere in 200 KB used to call ordinary
    code obfuscated. A name only counts in the header, and only in a protector phrase."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        filler = "local pad = 1\n" * 900          # past the 4 KB banner window
        for name, body in (
                ("prometheus", 'local prom = require("prometheus_client")\n-- prometheus docs\n'),
                ("ironbrew", "local IronBrew = {id = 3}\nfor k in pairs(IronBrew) do end\n")):
            p = Path(d) / name
            p.write_text(filler + body + f"-- {name}\n", encoding="utf-8")
            assert m.detect_obfuscators(p) == [], (name, m.detect_obfuscators(p))
            # the same words in the header of a script that really is protected stay a hit
            p.write_text(f"-- IronBrew:tm: (https://ironbrew.pw)\nlocal a = 1\n"
                         if name == "ironbrew" else
                         "-- Protection: Prometheus (https://prometheus.land)\nlocal a = 1\n",
                         encoding="utf-8")
            assert m.detect_obfuscators(p), name
        # a real Luraph token is still believed deep in the file: it is injected there
        p = Path(d) / "deep"
        p.write_text("local a = 1\n" * 5000 + "local e = LPH_ENCSTR\n", encoding="utf-8")
        assert "luraph_v15" in m.detect_obfuscators(p)
        # ... but a quoted banner is not a signature. Our own restored output, a tutorial
        # or a scanner report can carry the whole protection line 300 KB in, and that is
        # evidence about a string, not about the file that holds it.
        p.write_text("local a = 1\n" * 5000
                     + "-- the sample banner was: Protection: Prometheus (https://prometheus.land)\n",
                     encoding="utf-8")
        assert m.detect_obfuscators(p) == [], m.detect_obfuscators(p)


def t_detection_matches_the_files_we_ship():
    """The rules have to earn it on the fixtures, not only on snippets written to pass."""
    m = load()
    files = sorted((m.BASE / "sample").glob("*.lua"))
    assert len(files) >= 8, files
    hits = [(f.name, m.detect_obfuscators(f)) for f in files]
    named = [name for name, obfs in hits if obfs]
    assert len(named) >= len(files) - 1, hits
    luraph = [name for name, obfs in hits if "luraph_v15" in obfs or "luraph_v14" in obfs]
    assert len(luraph) >= 9, f"only {len(luraph)}/{len(files)}: {hits}"


def t_a_utf16_script_is_recognised_by_the_dispatcher_too():
    """Notepad's "Unicode" save is UTF-16. Read as UTF-8, every letter arrives with a NUL
    beside it, so a script whose Luraph v15 header is perfectly readable came out as
    未辨識 and the 取證 line printed `..-.-. .p.r.o.t.e.c.t.e.d...`. Same text, same rules,
    one byte order apart - the byte order is the only thing a reader may not assume."""
    m = load()
    body = ("-- protected using Luraph Obfuscator v15.0\n"
            "local e = LPH_ENCSTR\nprint(1)\n")
    with tempfile.TemporaryDirectory() as d:
        for enc, bom in (("utf-16-le", b"\xff\xfe"), ("utf-16-be", b"\xfe\xff")):
            p = Path(d) / f"u16_{enc}.lua"
            p.write_bytes(bom + body.encode(enc))
            got = m.detect_obfuscators(p)
            assert "luraph_v15" in got, (enc, got, repr(m.read_head(p)[:40]))
            assert "\x00" not in m.read_head(p), enc
            # and the 取證 line for a file nothing recognises reads the same way
            plain = Path(d) / f"plain_{enc}.lua"
            plain.write_bytes(bom + "local s = 1\nprint(s)\n".encode(enc))
            assert m.file_evidence(plain) == "local s = 1 print(s)", (enc, m.file_evidence(plain))
        # a UTF-8 byte-order mark must not become a character in the scanned window either
        p = Path(d) / "bom.lua"
        p.write_bytes(b"\xef\xbb\xbf" + body.encode("utf-8"))
        assert m.read_head(p).startswith("-- protected"), repr(m.read_head(p)[:30])
        # a file that merely starts with those two bytes keeps the bytes it really has
        p = Path(d) / "odd.lua"
        p.write_bytes(b"\xff\xfe" + b"\x00" * 5)
        assert m.read_head(p) is not None


def t_detect_obfuscators():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        def probe(text, want):
            p = Path(d) / f"{abs(hash(text))}.lua"
            p.write_text(text, encoding="utf-8")
            got = m.detect_obfuscators(p)
            assert (want in got) if want else not got, f"{got} vs {want}"
        probe("local LPH_ENCSTR = 1\nreturn LPH_ENCFUNC", "luraph_v15")
        probe("-- Luraph Obfuscator v14.9\nwhile true do local op=1 end", "luraph_v14")
        probe("MoonSec V3\nlocal IronBrew = 1", "moonsec")  # hybrid
        probe("print('\\x41\\x42') local f = loadstring('')", "general")
        probe("local function a() end", None)


def t_hybrid_returns_both():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "hy.lua"
        p.write_text("-- Luraph Obfuscator v14\nlocal LPH_ENCSTR=1\n-- MoonSec\n", encoding="utf-8")
        got = m.detect_obfuscators(p)
        assert {"luraph_v15", "luraph_v14", "moonsec"} <= set(got), got


def _tool(m, key):
    argv = ["/bin/" + key, "{input}", "-o", "{output}"]
    return m.Tool(key, key, argv, timeout=5)


def t_pick_order():
    m = load()
    tools = [_tool(m, k) for k in ("main_launcher", "unluau", "moonsec", "unluac", "ferib_deobf")]
    keys = [t.key for t in m.pick(tools, "luau_bytecode", [])]
    assert keys[0] == "unluau" and "main_launcher" in keys, keys

    keys = [t.key for t in m.pick(tools, "lua_source", ["moonsec"])]
    assert keys[:2] == ["moonsec", "unluac"], keys

    keys = [t.key for t in m.pick(tools, "lua_source", ["luraph_v15", "moonsec"])]
    assert "moonsec" in keys and "main_launcher" in keys and len(keys) >= 3, keys

    dupes = [t.key for t in m.pick(tools, "luau_bytecode", ["moonsec"])]
    assert len(dupes) == len(set(dupes)), dupes


def t_a_brand_engine_is_only_planned_for_the_brands_that_can_read_it():
    """#240: `deobfuscate.py` is the LuaObfuscator.com (Ferib) VM deobfuscator that the
    luraph-v14x-v15-deobfuscator repo ships beside its own Luraph front end. Scheduled on a
    Luraph verdict it can only raise `could not find the VM loader` - measured 0.29s on every
    one of the 11 Luraph v15 files in sample/ and on that repo's own bundled Luraph sample -
    so step [2/2] of every Luraph run died with a traceback and the run reported 1/2 成功.
    The table has to keep it off the Luraph rows and on the LuaObfuscator rows."""
    m = load()
    tools = [_tool(m, k) for k in ("main_launcher", "ferib_deobf", "moonsec", "unluac")]

    for verdict in ("luraph_v15", "luraph_v14", "luraph_v11"):
        keys = [t.key for t in m.pick(tools, "lua_source", [verdict])]
        assert "ferib_deobf" not in keys, f"{verdict} would hand a Luraph file to the Ferib VM reader: {keys}"
        assert keys[:1] == ["main_launcher"], (verdict, keys)

    for verdict in ("luaobfuscator", "leakd_luaobf"):
        keys = [t.key for t in m.pick(tools, "lua_source", [verdict])]
        assert "ferib_deobf" in keys, f"{verdict} is exactly what that tool reads: {keys}"
        assert keys.index("main_launcher") < keys.index("ferib_deobf"), (verdict, keys)

    # the same fact straight off the shipped table, so a test that only exercises pick()
    # cannot pass while signatures.json still carries the old row
    order = m.SIG["tool_order"]["by_verdict"]
    for verdict in ("luraph_v15", "luraph_v14", "luraph_v11"):
        assert "ferib_deobf" not in order[verdict] and "luraph_fork" not in order[verdict], order[verdict]
    for verdict in ("luaobfuscator", "leakd_luaobf"):
        assert "ferib_deobf" in order[verdict], order[verdict]


def t_the_vendored_fork_repo_is_registered_under_the_product_it_can_read():
    """The table can only route to a key the discovery actually publishes. This is the other
    half of #240: the same `deobfuscate.py` used to be registered as `luraph_fork` /
    "Luraph v14.x/v15 fork", so a person reading `--list` was told a Luraph engine existed and
    the Luraph rows had a name to point at. Re-point the table and this case is the one that
    notices - pick() alone cannot see it, because it builds synthetic tools."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        root = (Path(d) / "decompiler-tools" / "2-deobfuscators"
                / "luraph-v14x-v15-deobfuscator")
        (root / "Deobfuscator" / "deobf").mkdir(parents=True)
        (root / "deobfuscate.py").write_text("# ferib front end\n", encoding="utf-8")
        # that repo's real Luraph program, beside the one we register
        (root / "Deobfuscator" / "deobf" / "deob.py").write_text("# luraph front end\n",
                                                                encoding="utf-8")
        m.BASE = Path(d)
        real_which = shutil.which
        m.shutil.which = lambda name: "/fake/python" if name in ("python", "python3") else None
        try:
            got = {t.key: t for t in m.discover_tools()}
        finally:
            m.shutil.which = real_which

        assert "luraph_fork" not in got, sorted(got)
        tool = got.get("ferib_deobf")
        assert tool is not None, sorted(got)
        assert "LuaObfuscator" in tool.label and "Ferib" in tool.label, tool.label
        # the old promise, in the exact words it used
        assert "Luraph v14.x/v15 fork" not in tool.label, tool.label
        assert str(root / "deobfuscate.py") in [str(a) for a in tool.argv], tool.argv


def _psu_ext(root: Path, *, cli: bool = True, dep: bool = True) -> Path:
    """Lay down an `external/PSU-Deobfuscator` the way the instruction in signatures.json
    tells a person to: the folder they downloaded themselves, optionally only as far as they
    got. `cli` is the program's own entry, `dep` the `npm install` that entry cannot import
    without. Nothing else is created, so what discovery returns can only be this gate's work."""
    psu = root / "PSU-Deobfuscator"
    if cli:
        (psu / "src").mkdir(parents=True, exist_ok=True)
        (psu / "src" / "cli.js").write_text("// upstream entry point\n", encoding="utf-8")
    if dep:
        d = psu / "node_modules" / "luaparse"
        d.mkdir(parents=True, exist_ok=True)
        (d / "package.json").write_text('{"name": "luaparse"}', encoding="utf-8")
    return psu


def _discover_real(m, base: Path, external: Path):
    """discover_tools() for a machine whose only contents are this external/ folder and a
    node on PATH. BASE is an empty temp dir first, so a tool installed for real on whoever
    runs this suite cannot make a case pass by accident."""
    m.BASE = base
    old_ext, old_which = m.os.environ.get("DEOB_EXTERNAL"), shutil.which
    m.os.environ["DEOB_EXTERNAL"] = str(external)
    m.shutil.which = lambda name: "/fake/node" if name == "node" else None
    try:
        return {t.key: t for t in m.discover_tools()}, list(m.SKIPPED_TOOLS)
    finally:
        m.shutil.which = old_which
        m.SKIPPED_TOOLS.clear()
        if old_ext is None:
            m.os.environ.pop("DEOB_EXTERNAL", None)
        else:
            m.os.environ["DEOB_EXTERNAL"] = old_ext


def t_the_psu_engine_appears_only_with_its_own_entry_and_dependency():
    """#256: PSU Obfuscator 4.0.A is the one brand the routing table names whose engine this
    bundle does not carry - memcpython/PSU-Deobfuscator states no licence anywhere (measured
    2026-10-11: no LICENSE file in the repo, nothing in the README, and its own package.json
    says `private`), so it is neither vendored into the zip nor fetched by --provision and can
    only ever be the user's own copy under external/. Two states had to become visible: the
    engine is usable when its entry and its dependency are both on disk, and a folder dropped
    in without `npm install` is not that engine. Measured: `node src/cli.js` then dies at
    `require("luaparse")`, which without this gate arrives as 「engine psu_deobf exited 1」 -
    the tool's absence reported as the tool's bug."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        base, ext = Path(d) / "bundle", Path(d) / "external"
        base.mkdir(), ext.mkdir()

        # never put here: no engine, and no line about it on an unrelated run
        tools, skipped = _discover_real(m, base, ext)
        assert "psu_deobf" not in tools, sorted(tools)
        assert not skipped, f"an engine that was never placed must not nag: {skipped}"

        # here but not installed: still not an engine, and now the reason is actionable
        _psu_ext(ext, dep=False)
        tools, skipped = _discover_real(m, base, ext)
        assert "psu_deobf" not in tools, sorted(tools)
        assert len(skipped) == 1, skipped
        assert "npm install" in skipped[0] and "luaparse" in skipped[0], skipped[0]

        # complete: the contract the chain depends on, in the exact argv the upstream
        # documents for a pure-static run
        psu = _psu_ext(ext)
        tools, skipped = _discover_real(m, base, ext)
        assert not skipped, skipped
        tool = tools.get("psu_deobf")
        assert tool is not None, sorted(tools)
        assert tool.argv == ["/fake/node", str(psu / "src" / "cli.js"), "{input}",
                             "--check", "--bytecode", "{output}"], tool.argv
        # --check is what keeps the shell from being executed: without it the upstream runs
        # the file in a real Lua, which is outside the Job Object sandbox the dispatcher puts
        # every script-executing engine under
        assert "--check" in tool.argv and "--bytecode" in tool.argv, tool.argv
        assert tool.needs == "source" and tool.produces == "bytecode", (tool.needs, tool.produces)
        assert Path(tool.cwd) == psu, tool.cwd


def t_an_absent_engine_is_announced_only_for_the_shell_that_asks_for_it():
    """`absent_engines()` is the per-file half of #256: a missing optional engine is worth
    interrupting a run for exactly on the run that needed it, and what to do about it comes
    from the same table that routes the engine, so the two cannot drift."""
    m = load()
    table = m.SIG["tool_order"]["by_verdict"]
    notes = m.SIG["tool_order"]["absent_notes"]
    assert set(notes) == {"psu_deobf"}, sorted(notes)
    # the note has to be an instruction, not an apology: where the folder goes and the one
    # command that finishes the job
    assert "external/PSU-Deobfuscator" in notes["psu_deobf"], notes["psu_deobf"]
    assert "npm install" in notes["psu_deobf"], notes["psu_deobf"]

    have = [_tool(m, k) for k in ("main_launcher", "unluac_rs", "unluac")]
    got = m.absent_engines(["shell:psu_obfuscator"], have)
    assert [k for k, _ in got] == ["psu_deobf"], got
    assert got[0][1] == notes["psu_deobf"], got

    # a verdict that calls for no absent engine stays quiet, and so does an absent engine the
    # table carries no instruction for (announcing a name with nothing to do about it is noise)
    assert m.absent_engines(["luraph_v15"], have) == []
    assert m.absent_engines([], have) == []
    assert m.absent_engines(["prometheus"], have) == []
    # once the engine is really here the sentence stops, without any code change
    assert m.absent_engines(["shell:psu_obfuscator"], have + [_tool(m, "psu_deobf")]) == []
    # a hybrid file naming the shell twice still says it once
    assert len(m.absent_engines(["shell:psu_obfuscator", "moonsec", "shell:psu_obfuscator"],
                                have)) == 1

    # only the row for that shell may name the engine the note explains, and it must sequence
    # it where it is usable: source in, bytecode out, so the bytecode decompiler follows it
    rows = sorted(v for v, seq in table.items() if "psu_deobf" in seq)
    assert rows == ["shell:psu_obfuscator"], rows
    assert table["shell:psu_obfuscator"][:2] == ["psu_deobf", "unluac_rs"], table["shell:psu_obfuscator"]
    keys = [t.key for t in m.pick(have + [_tool(m, "psu_deobf")], "lua_source",
                                  ["shell:psu_obfuscator"])]
    assert keys == ["psu_deobf", "unluac_rs", "main_launcher"], keys


def t_the_missing_engine_sentence_reaches_the_console_for_a_psu_file_only():
    """The announcement is only worth anything if the person running the drag-and-drop sees
    it. This drives the real entry point with the real discovery - empty bundle, one external/
    folder, a fake node - over a file whose own banner names PSU and one that does not, so a
    regression in detection, routing or discovery shows up as a missing line rather than as a
    green unit test."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        base, ext, in_ = Path(d) / "bundle", Path(d) / "external", Path(d) / "in"
        for p in (base, ext, in_):
            p.mkdir()
        psu = in_ / "wally.lua"
        psu.write_text('local U="This file was obfuscated using PSU Obfuscator 4.0.A '
                       '| discord.gg/psu"\nprint(U)\n', encoding="utf-8")
        other = in_ / "plain.lua"
        other.write_text("local LPH_ENCSTR = 1\nprint(1)\n", encoding="utf-8")
        assert m.detect_obfuscators(psu) == ["shell:psu_obfuscator"], m.detect_obfuscators(psu)
        assert m.detect_obfuscators(other) == ["luraph_v15"], m.detect_obfuscators(other)

        old_which, old_desktop = shutil.which, m.os.environ.get("DEOB_DESKTOP")
        m.os.environ["DEOB_DESKTOP"] = "0"
        m.shutil.which = lambda name: "/fake/node" if name == "node" else None
        try:
            argv = [str(psu), "--dry-run", "--out", str(Path(d) / "out_a")]
            other_argv = [str(other), "--dry-run", "--out", str(Path(d) / "out_b")]
            old_ext = m.os.environ.get("DEOB_EXTERNAL")
            m.os.environ["DEOB_EXTERNAL"] = str(ext)
            m.BASE = base
            rc, text = _run_main(m, argv)
            assert "[分析] 混淆器   : shell:psu_obfuscator" in text, text
            assert "[引擎] " in text and "psu_deobf" in text, text
            assert "external/PSU-Deobfuscator" in text, text
            assert "npm install" in text, text
            # nothing about the engine the Luraph file does not call for
            rc2, text2 = _run_main(m, other_argv)
            assert "[引擎]" not in text2, text2

            # with the user's copy in place the line stops, and the plan names the engine
            _psu_ext(ext)
            rc3, text3 = _run_main(m, argv)
            assert "[引擎]" not in text3, text3
            assert "[計畫] 依序嘗試 : psu_deobf" in text3, text3
            assert rc3 == 0, text3

            # --list is the one place the name is useful before a file needs it
            rc4, listing = _run_main(m, ["--list"])
            assert rc4 == 0, listing
            assert "[缺] psu_deobf" not in listing, listing
            assert re.search(r"\[OK\] psu_deobf\s+本機已就位", listing), listing
        finally:
            m.shutil.which = old_which
            m.SKIPPED_TOOLS.clear()
            if old_ext is None:
                m.os.environ.pop("DEOB_EXTERNAL", None)
            else:
                m.os.environ["DEOB_EXTERNAL"] = old_ext
            if old_desktop is None:
                m.os.environ.pop("DEOB_DESKTOP", None)
            else:
                m.os.environ["DEOB_DESKTOP"] = old_desktop


def t_an_engine_traceback_is_reported_by_the_line_that_says_why():
    """#240, the other half: the console line for a tool that died. The failure print used to
    take the first 200 characters of the whole capture, which for a Python traceback is the
    words `Traceback (most recent call last)` plus the frame that called main(), and the actual
    reason sits on the last line. Measured on the Ferib step against a Luraph file, the user
    saw `…line 128, in <` and nothing else."""
    m = load()
    tb = ('Traceback (most recent call last):\n'
          '  File "C:\\tools\\luraph-v14x-v15-deobfuscator\\deobfuscate.py", line 128, in <module>\n'
          '    main()\n'
          '  File "C:\\tools\\luraph-v14x-v15-deobfuscator\\lifter.py", line 51, in find_loader\n'
          "    raise LiftError('could not find the VM loader')\n"
          'lifter.LiftError: could not find the VM loader (not a LuaObfuscator VM script?)\n')
    reason = m.engine_failure_reason(tb)
    assert reason.startswith("lifter.LiftError: could not find the VM loader"), reason
    assert "（在 lifter.py:51）" in reason, reason
    # the frame's absolute path (the user's machine) must not ride along
    assert "C:\\tools" not in reason and "deobfuscate.py" not in reason, reason

    # a tool that prints one plain error line already prints the right thing first
    plain = "FileNotFoundError: [Errno 2] no such file: 'D:\\x\\in.lua'\n"
    assert m.engine_failure_reason(plain) == plain.strip(), m.engine_failure_reason(plain)

    # a truncated traceback must not be guessed at - the last line is another frame, so the
    # whole capture keeps the old head instead of a fabricated reason
    cut = ('Traceback (most recent call last):\n'
           '  File "a.py", line 3, in <module>\n')
    assert m.engine_failure_reason(cut).startswith("Traceback (most recent call last)"), m.engine_failure_reason(cut)

    # and no control byte from a hostile tool reaches the console through this path
    hostile = tb.replace("lifter.LiftError", "\x1b]0;pwned\x07lifter.LiftError")
    flat = m.engine_failure_reason(hostile)
    assert not re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", flat), repr(flat)
    assert "<ESC>" in flat, flat


def t_a_tool_that_dies_with_a_traceback_names_its_reason_on_the_console():
    """#240 at the call site. The previous case calls the helper; a helper that exists and is
    never called is the state the shipped build was in, so this one runs a real child process
    that dies the way the Ferib step dies (a reason line beyond the first 200 characters of the
    capture) and reads what the console actually received."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        prog = Path(d) / "fake_engine.py"
        prog.write_text(
            "class LiftError(Exception):\n"
            "    pass\n"
            "def find_loader():\n"
            "    raise LiftError('could not find the VM loader "
            "(not a LuaObfuscator VM script?)')\n"
            "def load_vm():\n"
            "    find_loader()\n"
            "def run_lifter():\n"
            "    load_vm()\n"
            "def main():\n"
            "    run_lifter()\n"
            "main()\n", encoding="utf-8")
        src = Path(d) / "in.lua"
        src.write_text("-- luau source\n", encoding="utf-8")
        out = Path(d) / "out.lua"
        tool = m.Tool("ferib_deobf", "fake engine",
                      [sys.executable, str(prog), "{input}", "-o", "{output}"], timeout=60)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            ok = m.run(tool, src, out, False, 2, 2)
        text = buf.getvalue()

        assert ok is False, text
        lines = [ln for ln in text.splitlines() if "[!] exit=" in ln]
        assert len(lines) == 1, text
        mark = lines[0]
        assert "[!] exit=1" in mark, mark
        assert "could not find the VM loader (not a LuaObfuscator VM script?)" in mark, mark
        assert "（在 fake_engine.py:" in mark, mark
        # what the old print quoted instead: the head of the capture, which is the word
        # Traceback plus the frames, and never reaches the exception at the end
        assert "Traceback (most recent call last)" not in mark, mark
        # and the machine's folder layout does not ride along in the quoted reason
        # (the $ line above it is the command we ran, which has to name the file)
        assert str(d) not in mark, mark


def t_expand_and_missing_tools():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        i, o = Path(d) / "i.lua", Path(d) / "o.lua"
        t = m.Tool("x", "x", ["prog", "{input}", "-o", "{output}"])
        assert t.expand(i, o) == ["prog", str(i), "-o", str(o)]
        m.BASE = Path(d)
        real_which = shutil.which
        saved_env = {k: m.os.environ.pop(k, None) for k in ("UNLUAC_JAR", "LUAU_DEC_EXE", "LJD_DIR")}
        m.shutil.which = lambda name: None
        try:
            assert m.discover_tools() == []
            (Path(d) / "auto_tool_launcher.js").write_text("//x", encoding="utf-8")
            bundled_apphost(m, Path(d))
            m.shutil.which = lambda name: "/fake/node" if name == "node" else None
            keys = [x.key for x in m.discover_tools()]
            assert keys == ["main_launcher", "unluau"], keys
        finally:
            m.shutil.which = real_which
            for k, v in saved_env.items():
                if v is not None:
                    m.os.environ[k] = v


def t_main_dry_run():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        (Path(d) / "auto_tool_launcher.js").write_text("//x", encoding="utf-8")
        src = Path(d) / "in.lua"
        src.write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        out = Path(d) / "out"
        real_which = shutil.which
        m.shutil.which = lambda name: "/fake/node" if name == "node" else None
        try:
            import sys
            argv = ["auto-decompile.py", str(src), "--dry-run", "--out", str(out)]
            old, sys.argv = sys.argv, argv
            try:
                rc = m.main()
            finally:
                sys.argv = old
            assert rc == 0, rc
        finally:
            m.shutil.which = real_which


def t_chain_bytecode_into_pipeline():
    """A bytecode front end must feed the pipeline its own output, not the raw bytes."""
    import io
    import contextlib
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        (Path(d) / "auto_tool_launcher.js").write_text("//x", encoding="utf-8")
        exe = bundled_apphost(m, Path(d))
        src = Path(d) / "in.luau"
        # a real BCVersion 6 dump: the first byte is the version and there is no "luau"
        # literal in the format, so the old \x00luau fixture named nothing the detector can
        # accept (version 0 is the compilation-error container, not bytecode).
        src.write_bytes(b"\x06\x03\x00\x00junk")
        out = Path(d) / "out"
        real_which = shutil.which
        m.shutil.which = lambda name: "/fake/node" if name == "node" else None
        try:
            import sys
            old, sys.argv = sys.argv, ["auto-decompile.py", str(src), "--dry-run", "--out", str(out)]
            buf = io.StringIO()
            try:
                with contextlib.redirect_stdout(buf):
                    rc = m.main()
            finally:
                sys.argv = old
        finally:
            m.shutil.which = real_which
        text = buf.getvalue()
        assert rc == 0, rc
        assert "unluau" in text and "main_launcher" in text, text
        assert "跳過" not in text, text
        pipeline_line = [ln for ln in text.splitlines() if "auto_tool_launcher.js" in ln][-1]
        assert "in_unluau.lua" in pipeline_line, pipeline_line


def t_provisioned_folder_is_discovered():
    """--provision writes decompiler-tools/_downloaded; discovery must see it."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        got = Path(d) / "decompiler-tools" / "_downloaded"
        (got / "unluac").mkdir(parents=True)
        (got / "unluac" / "unluac.jar").write_bytes(b"PK\x03\x04fake")
        (got / "ljd" / "ljd").mkdir(parents=True)
        (got / "ljd" / "ljd" / "tools.py").write_text("#x", encoding="utf-8")
        (Path(d) / "src").mkdir()
        (Path(d) / "src" / "ljd_cli.py").write_text("#x", encoding="utf-8")
        real_which = shutil.which
        saved = {k: m.os.environ.pop(k, None) for k in ("UNLUAC_JAR", "LJD_DIR")}
        m.shutil.which = lambda name: {"java": "/fake/java", "python": "/fake/python"}.get(name)
        try:
            keys = [x.key for x in m.discover_tools()]
            assert "unluac" in keys and "ljd" in keys, keys
            ljd = [x for x in m.discover_tools() if x.key == "ljd"][0]
            assert "ljd_cli.py" in ljd.argv[1], ljd.argv
        finally:
            m.shutil.which = real_which
            for k, v in saved.items():
                if v is not None:
                    m.os.environ[k] = v


def t_no_provision_env_is_forwarded():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        old, __import__("sys").argv = __import__("sys").argv, ["auto-decompile.py", "--list", "--no-provision"]
        try:
            assert m.main() == 0
            assert m.os.environ.get("DEOB_PROVISION") == "0"
        finally:
            __import__("sys").argv = old
            m.os.environ.pop("DEOB_PROVISION", None)


def _run_main(m, argv):
    import io
    import contextlib
    import sys
    old, sys.argv = sys.argv, ["auto-decompile.py", *argv]
    buf = io.StringIO()
    try:
        with contextlib.redirect_stdout(buf):
            rc = m.main()
    finally:
        sys.argv = old
    return rc, buf.getvalue()


def _exit_cmd(code):
    """A real child process that only exits with `code` and writes no file. Used where a test
    needs the dispatcher's own success rule (not a patched `run`): the shipped step must decide
    for itself that an exit code with no output behind it is not a restore."""
    return [sys.executable, "-c", f"import sys; sys.exit({code})"]


def _fake_success_run(m, tool_key="faker"):
    """Patch the dispatcher so one tool 'succeeds' and really writes its output."""
    def fake(tool, src, out, dry, **kw):
        out.write_text("-- restored\n", encoding="utf-8")
        return True
    m.run = fake
    tool = m.Tool(tool_key, "fake tool", ["x", "{input}", "{output}"], produces="source")
    m.discover_tools = lambda: [tool]
    m.pick = lambda tools, kind, obfs, order=None: tools


def t_desktop_copy_on_success():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        src = Path(d) / "MyScript.lua"
        src.write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        desk = Path(d) / "desktop"
        _fake_success_run(m)
        try:
            rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"), "--desktop-dir", str(desk)])
            first = desk / "MyScript_反混淆.lua"
            assert rc == 0, text
            assert first.is_file(), text
            assert "-- restored" in first.read_text(encoding="utf-8"), first
            assert f"[桌面] {first}" in text, text

            # the untouched obfuscated input lands next to it, byte for byte
            kept = desk / "MyScript_原始混淆.lua"
            assert kept.is_file(), text
            assert kept.read_bytes() == src.read_bytes(), kept.read_bytes()
            assert f"[桌面] {kept}" in text, text

            rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"), "--desktop-dir", str(desk)])
            assert (desk / "MyScript (2)_反混淆.lua").is_file(), text
            assert (desk / "MyScript (2)_原始混淆.lua").is_file(), text
            assert rc == 0, text
        finally:
            m.os.environ.pop("DEOB_DESKTOP", None)


def t_desktop_original_opt_out():
    """--no-original still delivers the lift, just without the留底 copy."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        src = Path(d) / "P.lua"
        src.write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        desk = Path(d) / "desktop"
        _fake_success_run(m)
        rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"),
                                 "--desktop-dir", str(desk), "--no-original"])
        assert rc == 0, text
        assert (desk / "P_反混淆.lua").is_file(), text
        assert not (desk / "P_原始混淆.lua").exists(), text
        assert "原始混淆" not in text, text


def t_desktop_pair_shares_one_index():
    """A leftover 原始混淆 from an earlier run must not number the pair apart."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        desk = Path(d) / "desktop"
        desk.mkdir()
        (desk / "X_反混淆.lua").write_text("old\n", encoding="utf-8")
        (desk / "X (2)_原始混淆.lua").write_text("old\n", encoding="utf-8")
        lifted, original = m.desktop_pair(desk, "X")
        assert lifted.name == "X (3)_反混淆.lua", lifted
        assert original.name == "X (3)_原始混淆.lua", original


def t_desktop_copy_opt_out():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        src = Path(d) / "S.lua"
        src.write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        desk = Path(d) / "desktop"
        _fake_success_run(m)
        def empty():
            return not desk.exists() or not any(desk.iterdir())
        try:
            rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"),
                                     "--desktop-dir", str(desk), "--no-desktop"])
            assert rc == 0 and empty(), (rc, text, list(desk.iterdir()) if desk.exists() else [])
            m.os.environ["DEOB_DESKTOP"] = "0"
            rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"), "--desktop-dir", str(desk)])
            assert rc == 0 and empty(), (rc, text)
        finally:
            m.os.environ.pop("DEOB_DESKTOP", None)


def t_desktop_skips_unresolved_trace():
    """A behaviour trace with nothing resolved must not be pushed onto the Desktop."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        src = Path(d) / "Big.lua"
        src.write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        desk = Path(d) / "desktop"

        def fake(tool, s, out, dry, **kw):
            out.write_text("-- Devirtualization status: UNRESOLVED (未還原)\nlocal _ = 1\n",
                           encoding="utf-8")
            return True
        tool = m.Tool("faker", "fake tool", ["x"], mode="file", produces="source")
        m.run = fake
        m.discover_tools = lambda: [tool]
        m.pick = lambda tools, kind, obfs, order=None: tools
        rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"), "--desktop-dir", str(desk)])
        assert rc == 0, text
        assert "不放到桌面" in text, text
        assert not desk.exists() or not any(desk.iterdir()), text

        def fake_partial(tool, s, out, dry, **kw):
            out.write_text("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
                           "-- run status: aborted: kick triggered\nlocal _ = 1\n",
                           encoding="utf-8")
            return True
        m.run = fake_partial
        rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"), "--desktop-dir", str(desk)])
        got = desk / "Big_反混淆.lua"
        assert rc == 0 and got.is_file(), text
        assert "部分還原" in text, text
        # the delivery line is the last chance to say how much of the script is missing
        assert "aborted: kick triggered" in text, \
            f"the Desktop note promised a header explanation it did not summarise:\n{text}"


def t_restore_status_reads_header():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "a.lua"
        p.write_text("-- something else\n-- Devirtualization status: FULLY_RESOLVED (完全還原)\nx()\n",
                     encoding="utf-8")
        assert m.restore_status(p) == "FULLY_RESOLVED"
        p.write_text("no header here\n", encoding="utf-8")
        assert m.restore_status(p) == ""
        assert m.restore_status(Path(d) / "missing.lua") == ""


def t_a_bom_or_utf16_header_is_read_back_as_the_status_it_says():
    """The header a step wrote is read back to decide two things the user sees: whether the
    next chained engine is skipped at all (delivered_clean -> restore_status) and the
    '執行停在:' reason printed beside the Desktop copy (restore_reason). Both used
    Path.read_text(encoding='utf-8'), which does not strip a UTF-8 BOM and cannot read a
    Notepad 'Unicode' (UTF-16) save - so a UTF-8 BOM made the leading '﻿' sit in front of
    '-- Devirtualization', the re.M '^' anchor matched nothing, and a file read_head's
    shared decode_bytes decoded fine came back as 'unrestored': a wasted second engine
    over a whole file, and a lost stop reason. Same dispatcher, two answers for one file."""
    m = load()
    header = ("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
              "-- run status: aborted: kick triggered\n"
              "local x = 1\n")
    encodings = {
        "utf-8 bom": b"\xef\xbb\xbf" + header.encode("utf-8"),
        "utf-16 le bom": b"\xff\xfe" + header.encode("utf-16-le"),
        "utf-16 be bom": b"\xfe\xff" + header.encode("utf-16-be"),
    }
    with tempfile.TemporaryDirectory() as d:
        for name, data in encodings.items():
            p = Path(d) / f"{name}.lua"
            p.write_bytes(data)
            assert m.restore_status(p) == "PARTIALLY_RESOLVED", \
                f"{name}: a header read_head decodes came back unrestored to the skip logic"
            assert m.restore_reason(p) == "aborted: kick triggered", \
                f"{name}: the stop reason written in the header never reached the console"



def t_desktop_override_folder_is_created():
    """--desktop-dir makes the target folder instead of silently skipping."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        target = Path(d) / "new" / "desk"
        assert m.desktop_dir(str(target)) == target.resolve()
        assert target.is_dir()


def t_partial_exit_code_still_delivers():
    """deob.js --strict exits 3 on a partial lift; that file must still reach the Desktop."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        src = Path(d) / "Big.lua"
        src.write_bytes(b"-- " + b"x" * (1024 * 10))
        desk = Path(d) / "desktop"
        hint = Path(d) / "deob_output" / "Big.out.lua"

        class FakeProc:
            returncode = 3
            stdout = ""
            stderr = "partial"

        def fake_run(*_a, **_k):
            hint.parent.mkdir(parents=True, exist_ok=True)
            hint.write_text('-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\nlocal a = 1\n',
                            encoding="utf-8")
            return FakeProc()

        tool = m.Tool("main_launcher", "main", ["node", "{input}"], mode="own", partial_exit=3)
        m.discover_tools = lambda: [tool]
        m.pick = lambda tools, kind, obfs, order=None: tools
        # Restore the dispatcher seam so later cases run real capped children.
        real_run = m.capped_external_run
        m.capped_external_run = fake_run
        try:
            rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"),
                                     "--desktop-dir", str(desk)])
        finally:
            m.capped_external_run = real_run
        assert "[~] 主管線回報「部分還原」" in text, text
        assert "[總結] 1/1 成功" in text, text
        # 拖放的使用者把「這一步跑完了」讀成「你的程式完整回來了」（本輪三審的普通使用者第 6 條），
        # 所以同一行要自己把交付檔頭的說法講完，而且完全還原時這一行逐字不變（上面那條斷言就是對照）
        assert "[總結] 1/1 成功；交付那份的檔頭自己寫著：部分還原" in text, text
        assert rc == 0, text
        assert (desk / "Big_反混淆.lua").is_file(), text
        assert "(部分還原, 開頭有說明)" in text, text


def t_a_run_that_finished_is_not_reported_as_having_stopped():
    """`run status: finished` is the sandbox saying the trace ran to the end, not a place
    it got stuck at. src/status.js already filters that word out before it writes the
    header; the dispatcher reads the same field from stderr and printed 「執行停在: finished」,
    which reads as if the run died somewhere named 'finished'."""
    m = load()
    assert m.why_stopped("[*] run status: finished\n") == ""
    assert m.why_stopped("") == ""
    # a real stop reason still comes through, unchanged
    assert m.why_stopped("-- run status: stopped in an endless loop (truncated)\n") \
        == "stopped in an endless loop (truncated)"
    assert m.why_stopped("-- run status: compile error: Script:1: Incomplete statement\n") \
        == "compile error: Script:1: Incomplete statement"


def t_partial_exit_quotes_the_files_own_verdict_when_nothing_lifted():
    """deob.js exits 3 for *any* file it hands over that is not fully resolved, and a
    UNRESOLVED trace is one of them. The step line hard-coded 「部分還原」, so an empty or
    non-Lua input printed a partial-restore claim two lines above the pipeline's own
    「有檔案仍未還原」 and its own header saying UNRESOLVED (measured 2026-10-07 on a 0-byte
    file and a .txt). The delivery and the exit code stay exactly as they were - only the
    word has to match the evidence."""
    import contextlib
    import io
    m = load()
    script = (
        "import sys, os\n"
        "p = sys.argv[1]\nos.makedirs(os.path.dirname(p), exist_ok=True)\n"
        "open(p, 'w', encoding='utf-8').write("
        "'-- Devirtualization status: UNRESOLVED (未還原)\\n'\n"
        "'-- run status: finished\\nlocal _ = 1\\n')\n"
        "sys.stderr.write('[*] run status: finished\\n')\nsys.exit(3)\n"
    )
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "empty.lua"
        src.write_bytes(b"")
        hint = Path(d) / "deob_output" / "empty.out.lua"
        tool = m.Tool("main_launcher", "main", [sys.executable, "-c", script, str(hint)],
                      cwd=d, mode="own", timeout=120, partial_exit=3)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            ok = m.run(tool, src, Path(d) / "empty_main.lua", False)
        text = buf.getvalue()
        step = next((l for l in text.splitlines() if l.strip().startswith("[~]")), "")
        assert ok is True, text          # the file is still handed over, as before
        assert "UNRESOLVED" in step, text
        assert "部分還原" not in step, text
        assert "停在: finished" not in text, text
        # ... and a genuinely partial lift still gets the old wording
        script2 = script.replace("UNRESOLVED (未還原)", "PARTIALLY_RESOLVED (部分還原)")
        tool2 = m.Tool("main_launcher", "main", [sys.executable, "-c", script2, str(hint)],
                       cwd=d, mode="own", timeout=120, partial_exit=3)
        buf2 = io.StringIO()
        with contextlib.redirect_stdout(buf2):
            assert m.run(tool2, src, Path(d) / "empty_main.lua", False) is True
        step2 = next((l for l in buf2.getvalue().splitlines() if l.strip().startswith("[~]")), "")
        assert "部分還原" in step2, buf2.getvalue()
        assert "停在" not in step2, step2


IB_CRASH = 3762504530          # 0xE0434352: Ironbrew's CLI dies on Console.ReadKey *after* writing
IB_BYTECODE = b"\x1bLuaQ\x19\x93\x01\x00\x00\x00"


def _ib_cli_stub(write_output: bool) -> str:
    """The shape of Ironbrew's beta console CLI: it ignores argv, reads one command line from
    stdin, writes the devirtualized file, then exits with the .NET crash code. Reproduced with a
    real child process (sys.exit(3762504530) gives exactly 0xE0434352 here) so the test drives
    the same stdin/exit-code combination the dispatcher meets upstream."""
    return (
        "import os, sys\n"
        "tok = sys.stdin.readline().split()\n"
        "out = tok[tok.index('-o') + 1]\n"
        "os.makedirs(os.path.dirname(out), exist_ok=True)\n"
        + (f"open(out, 'wb').write({IB_BYTECODE!r})\n" if write_output else "")
        + "sys.stderr.write('Unhandled exception. System.ArgumentOutOfRangeException\\n')\n"
        f"sys.exit({IB_CRASH})\n"
    )


def _ib_tool(m, d: str, write_output: bool) -> "object":
    return m.Tool("ironbrew", "IronBrew 靜態去虛擬化",
                  [sys.executable, "-c", _ib_cli_stub(write_output)], cwd=d,
                  needs="source", produces="bytecode", timeout=120,
                  partial_exit=IB_CRASH,
                  stdin_line="deobf -t ib2 -f {input} -o {output}")


def t_stdin_console_line_carries_absolute_paths():
    """A stdin tool's {input}/{output} pair is filled in with absolute paths and closed with a
    newline - the console reads one line, so a missing newline hangs the child until the step
    timeout. Tools that take argv keep returning None."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        tool = m.Tool("ironbrew", "IronBrew", ["x"],
                      stdin_line="deobf -t ib2 -f {input} -o {output}")
        line = tool.expand_stdin(Path("relative.lua"), Path(d) / "sub" / "out.lua")
        assert line is not None and line.endswith("\n"), repr(line)
        tok = line.split()
        assert tok[:4] == ["deobf", "-t", "ib2", "-f"], tok
        for flag in ("-f", "-o"):
            value = tok[tok.index(flag) + 1]
            assert Path(value).is_absolute(), f"{flag}={value}"
        plain = m.Tool("unluac_rs", "unluac", ["x", "{input}", "{output}"])
        assert plain.expand_stdin(Path(d) / "a", Path(d) / "b") is None


def t_bytecode_producer_that_crashes_after_writing_is_handed_to_the_next_tool():
    """Ironbrew writes the Lua 5.1 bytecode and *then* dies on Console.ReadKey with exit
    3762504530. The old partial_exit branch read that as a stopped run and threw the result
    away; for a bytecode producer it is the delivery, and the bytes must reach the file
    untouched (a text-mode rewrite here would silently corrupt the header)."""
    import contextlib
    import io
    m = load()
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "shell.lua"
        src.write_bytes(b"local d=string.byte\n")
        out = Path(d) / "chain" / "shell_ironbrew.lua"
        tool = _ib_tool(m, d, True)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            ok = m.run(tool, src, out, False)
        text = buf.getvalue()
        assert ok is True, text
        assert out.read_bytes() == IB_BYTECODE, \
            f"bytecode was rewritten on the way out: {out.read_bytes()!r}"
        step = next((l for l in text.splitlines() if l.strip().startswith("[~]")), "")
        assert "Lua 位元組碼" in step and str(len(IB_BYTECODE)) in step, text
        assert "它不吃 argv" in text, text        # the console line it read is shown


def t_bytecode_producer_that_writes_nothing_delivers_nothing():
    """The same crash code is also what Ironbrew returns when its devirtualizer gives up
    before writing (measured 2026-10-19 on the Version 2.7.0 shell: ArgumentOutOfRangeException
    from the opcode shuffle, no file). A crash is only a delivery when a file is on disk -
    otherwise the next tool has to read the untouched original, not an empty path."""
    import contextlib
    import io
    m = load()
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "shell.lua"
        src.write_bytes(b"local d=string.byte\n")
        out = Path(d) / "chain" / "shell_ironbrew.lua"
        tool = _ib_tool(m, d, False)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            ok = m.run(tool, src, out, False)
        text = buf.getvalue()
        assert ok is False, text
        assert not out.exists(), text
        assert "[X]" in text and "不交結果" in text, text


def t_registered_ironbrew_keeps_its_stdin_bytecode_contract():
    """The contract the real CLI forced on us, kept as data so a later edit cannot quietly put
    argv back (the CLI ignores argv, so the step would read stdin forever) or drop
    produces='bytecode' (which is what makes the crash-after-write a handover): see
    src/signatures.json for the route that puts it in front of unluac-rs."""
    m = load()
    sig = json.loads((m.BASE / "src" / "signatures.json").read_text(encoding="utf-8"))
    row = sig["tool_order"]["by_verdict"]["ironbrew2"]
    # 2026-11-17: the memcpython engine took the front seat (it devirtualizes the frozen
    # shell the one above cannot even open), and this test's real contract - ironbrew keeps
    # its seat IMMEDIATELY BEFORE unluac-rs, which is what reads its bytecode out - holds on
    # a shift. Pin both halves so a later edit can reorder without re-passing this sentence.
    assert row[:4] == ["ironbrew2_deob", "ironbrew", "unluac_rs", "main_launcher"], row
    assert row.index("ironbrew") + 1 == row.index("unluac_rs"), row
    table = {t.key: t for t in m.discover_tools()}
    if "ironbrew" not in table:
        return     # the bundled apphost is not on this machine; the data above is the guard
    ib = table["ironbrew"]
    assert ib.stdin_line == "deobf -t ib2 -f {input} -o {output}", ib.stdin_line
    assert (ib.needs, ib.produces) == ("source", "bytecode"), (ib.needs, ib.produces)
    assert ib.partial_exit == IB_CRASH and ib.unproven_lift, (ib.partial_exit, ib.unproven_lift)


def t_ironbrew2_deob_lifts_a_fresh_shell_and_refuses_a_plain_file():
    """2026-11-17 進場的 memcpython IronBrew2 靜態去虛擬化（MIT，釘 d14f8520，與 Goofyscator
    同一 commit；建置接線寫在該夾 SOURCE.txt）。這一支釘四件事：註冊形狀（source 進、source 出、
    unproven_lift 封頂）、當場把 [11] 現在產的 IB2 殼提回源碼（呼叫參數、表常數、字串常量與
    print 都要在——unluac 會把局部名讀成 L0_1 那一類，所以斷言打在自己的資料上，交付封頂
    部分還原而不是吹噓完全）、外層「只認形狀不認結束碼」（非 IB2 輸入：非零結束且
    {output} 根本不存在）、以及上一台讀不了的殼這一台排在它前面當第一棒。上游產生器每輪擲骰，
    所以這裡斷言的是**結構標記**不是 md5。"""
    m = load()
    table = {t.key: t for t in m.discover_tools()}
    if "ironbrew2_deob" not in table:
        return  # 隨附二進位不在這台機器上；棒次列那一半由上一支測試守住
    ib2 = table["ironbrew2_deob"]
    assert (ib2.needs, ib2.produces, ib2.mode) == ("source", "source", "file"), \
        (ib2.needs, ib2.produces, ib2.mode)
    assert ib2.unproven_lift, "它證明不了交回的是整個程式，這一格不能摘"

    # 負向先跑（便宜）：外層對非 IB2 檔要非零結束、不寫 {output}。
    with tempfile.TemporaryDirectory() as d:
        plain = Path(d) / "plain.lua"
        plain.write_text("print('not ironbrew at all')\n", encoding="utf-8")
        dst = Path(d) / "out.lua"
        w = ROOT / "tools" / "ironbrew2_run.py"
        r = subprocess.run([sys.executable, str(w), str(plain), str(dst)],
                           capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=120)
        assert r.returncode != 0, (r.returncode, r.stdout[:300])
        assert not dst.exists(), "拒絕時不能留下任何檔案"

    obf = load_obf()
    ib = obf.BY_KEY["ironbrew2"]
    import shutil as _sh
    if not obf.exists(ib["cli"]) or _sh.which("dotnet") is None:
        print("  SKIP t_ironbrew2_deob_lifts_a_fresh_shell (no bundled IronBrew2 or no dotnet)")
        return
    src_lines = ['local function add(a, b)', '  return a + b', 'end',
                 'local t = {7, 8, 9}', 'print(add(4, 5), t[2], "liftme")']
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "small.lua"
        src.write_text("\n".join(src_lines) + "\n", encoding="utf-8")
        r = subprocess.run([sys.executable, str(ROOT / "auto-obfuscate.py"), str(src),
                            "--engine", "ironbrew2", "--no-roundtrip", "--no-desktop",
                            "--out", str(Path(d) / "o")],
                           capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=240)
        assert r.returncode == 0, (r.returncode, r.stdout[-700:])
        cands = [q for q in (Path(d) / "o").rglob("*.lua") if q.name != "small.lua"]
        shell = max(cands, key=lambda q: q.stat().st_size)
        out = Path(d) / "chain"
        rr = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(shell),
                             "--order", "ironbrew2_deob,main_launcher", "--no-desktop",
                             "--no-provision", "--out", str(out)],
                            capture_output=True, text=True, encoding="utf-8",
                            errors="replace", timeout=600)
        assert rr.returncode == 0, (rr.returncode, rr.stdout[-900:], rr.stderr[-300:])
        assert "[執行] [1/2] IronBrew2 靜態去虛擬化第二引擎" in rr.stdout, rr.stdout[-900:]
        step = sorted(out.rglob("*_ironbrew2_deob.lua"))
        assert len(step) == 1, step
        text = step[0].read_text(encoding="utf-8", errors="replace")
        # unluac 的輸出本來就把局部名改成 L0_1 這類（那是它的讀法，不是沒還原）：
        # 斷言打在自己的資料與結構上——呼叫參數 4,5、三個表常數、字串常量與 print。
        assert "liftme" in text and "print" in text, text[:400]
        import re as _re2
        assert _re2.search(r"\(\s*4\s*,\s*5\s*\)", text), "add(4, 5) did not survive: " + text[:400]
        for c in ("7", "8", "9"):
            assert _re2.search(r"\b" + c + r"\b", text), f"const {c} missing: " + text[:400]
        deliv = sorted(out.rglob("*.out.lua"))
        assert deliv, list(out.rglob("*"))
        head = deliv[0].read_text(encoding="utf-8", errors="replace")[:600]
        assert "PARTIALLY_RESOLVED" in head, head[:300]


def t_ironbrew2_deob_never_wins_a_classic_sample_away_from_its_incumbent():
    """2026-11-17 下午由「發布位元組的重量閘」親手抓出來的缺陷：上游 unluac 讀不了的檔案會改交
    `IronBrew2 recovered source fallback`（它自己的檔頭寫著 Prefer unluac output when
    available）。那一格 1,043 B 的 VM IR 轉儲一旦交回，IronBrew 那一棒拿到的就不是原檔的殼、
    unluac_rs 整棒被跳過，凍存語料 ib_classic_cflow 的交付由 4,977 B PARTIAL 塌成
    1,043 B UNRESOLVED（強度綜合指數 29,123.4 → 26,581.2）。外層現在的規則是「會要求被取代的
    文字，不準取代別人」：fallback 非零結束、不寫 {output}，棒次照往下走。"""
    m = load()
    table = {t.key: t for t in m.discover_tools()}
    if "ironbrew2_deob" not in table:
        return  # 隨附二進位不在這台機器上；上面那支測試同樣會跳過
    import shutil as _sh
    if _sh.which("java") is None and not os.environ.get("JAVA_EXE"):
        print("  SKIP t_ironbrew2_deob_never_wins_a_classic_sample (no java)")
        return
    cf = (ROOT / "decompiler-tools" / "2-deobfuscators" / "IronbrewDeobfuscator"
          / "src" / "Samples" / "NonMinified" / "cflow.lua")
    assert cf.is_file(), "凍存語料點名的那支上游樣本必須在樹裡"
    with tempfile.TemporaryDirectory() as d:
        dst = Path(d) / "out.lua"
        w = ROOT / "tools" / "ironbrew2_run.py"
        r = subprocess.run([sys.executable, str(w), str(cf), str(dst)],
                           capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=400)
        assert r.returncode != 0, (r.returncode, (r.stdout or "")[-300:])
        assert not dst.exists(), "fallback 那一格不能留下 {output}"
        assert "fallback" in (r.stderr or ""), (r.stderr or "")[:300]

        out = Path(d) / "chain"
        rr = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(cf),
                             "--no-desktop", "--no-provision", "--out", str(out)],
                            capture_output=True, text=True, encoding="utf-8",
                            errors="replace", timeout=900)
        assert rr.returncode == 0, (rr.returncode, rr.stdout[-900:], rr.stderr[-300:])
        assert "unluac_rs 需要 bytecode" not in rr.stdout, \
            "unluac_rs 那一棒不能被這一格餓掉：" + rr.stdout[-900:]
        got = sorted(out.rglob("*.out.lua"))
        deliv = max(got, key=lambda p: p.stat().st_size) if got else None
        assert deliv is not None and deliv.stat().st_size >= 4900, \
            (deliv.stat().st_size if deliv else 0)
        text = deliv.read_text(encoding="utf-8", errors="replace")
        assert "PARTIALLY_RESOLVED" in text[:800], text[:400]
        assert not list(out.rglob("*_ironbrew2_deob.out.lua")), "被拒的一步不得產交付"


def t_static_only_reshapes_the_plan_without_mutating_the_registered_tools():
    """--static-only 的兩半都要成立：主管線留席但帶上它自己的純靜態旗標（deob.js 那條路徑
    有 tests/deobx.test.js 釘著），會 eval/loadstring/啟動 Luau 處理輸入的 prometheus、
    prometheus_v2、moonveil_deobf 不派工；純靜態的 prometheus_fixed 仍可用。
    註冊卡上的 Tool 是共享物件：改 argv 必須改在淺拷貝上，否則下一支檔案會帶著上一支的旗標。"""
    m = load()
    node = m.Tool("main_launcher", "主管線", ["node", "auto_tool_launcher.js", "{input}"],
                  mode="own", partial_exit=3)
    prom = m.Tool("prometheus", "pol.py", ["python", "pol.py", "{input}"],
                  mode="own", writes_along_input=True)
    prom2 = m.Tool("prometheus_v2", "V2", ["lua", "cli.lua", "{input}", "--out", "{output}"])
    moon = m.Tool("moonveil_deobf", "MoonVeil", ["python", "lift.py", "{input}", "{output}"])
    fixed = m.Tool("prometheus_fixed", "Fixed", ["node", "pdeobf.js", "{input}", "-o", "{output}"])
    reader = m.Tool("unluac_rs", "reader", ["unluac-cli", "{input}", "{output}"])
    before = list(node.argv)
    args = types.SimpleNamespace(static_only=True, allow_execute=False)
    with contextlib.redirect_stdout(io.StringIO()) as buf:
        out = m.static_plan([node, prom, prom2, moon, fixed, reader], args)
    shown = buf.getvalue()
    assert [t.key for t in out] == ["main_launcher", "prometheus_fixed", "unluac_rs"], shown
    assert out[0].argv == before + ["--static-only"], out[0].argv
    assert node.argv == before, "註冊卡的 argv 被就地改掉了"
    assert out[1] is fixed and out[2] is reader, "靜態讀者不該被拷貝或改動"
    assert "prometheus" in shown and "moonveil_deobf" in shown and "不派工" in shown, shown
    # 負控制：同一批工具、開關關掉 → 逐物件原樣回傳，一個字都不加
    off = types.SimpleNamespace(static_only=False, allow_execute=False)
    same = m.static_plan([node, prom, prom2, moon, fixed, reader], off)
    assert [t.key for t in same] == ["main_launcher", "prometheus", "prometheus_v2",
                                     "moonveil_deobf", "prometheus_fixed", "unluac_rs"]
    assert same[0] is node and same[0].argv == before


def t_peel_lua_is_opt_in_and_never_selected_by_static_only():
    """Peel-Lua 會在 Lua WASM 沙盒裡執行輸入；它只能被明確點名，並永遠被靜態模式丟掉。
    這道測試也釘住『上游零改動』與外層的拒絕合約，避免日後有人為了讓它進預設棒次
    去拆 --permission 或把 verified 當成等價性證明。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "peel_lua" in tools, "今天進場的工具必須真的註冊，而不是只寫在 README"
    peel = tools["peel_lua"]
    assert peel.unproven_lift is True, "它的 verified 不是等價性證明，狀態必須封頂"
    assert "peel_lua" not in {k for group in (m.SIG["tool_order"]["by_kind"],
                                             m.SIG["tool_order"]["by_verdict"])
                              for seq in group.values() for k in seq}, "它是 opt-in，不得進預設路由"
    assert "peel_lua" not in m.SIG["tool_order"]["default"]
    assert "peel_lua" in m.INPUT_EXECUTING_EXTERNAL_KEYS
    args = types.SimpleNamespace(static_only=True, allow_execute=False)
    with contextlib.redirect_stdout(io.StringIO()) as buf:
        out = m.static_plan([m.Tool("peel_lua", "Peel", ["python", "peel_lift.py", "{input}",
                                                      "{output}"]), peel], args)
    assert [t.key for t in out] == [], buf.getvalue()
    assert "peel_lua" in buf.getvalue(), "橋接的丟棄要出聲，不能靜默消失"

    root = m.BASE
    wrapper = (root / "tools" / "peel_lift.py").read_text(encoding="utf-8")
    assert 'env.pop("NODE_OPTIONS", None)' in wrapper, "宿主 shim 會讓 --permission 子行程 rc=1"
    assert "引擎交回與輸入相同" in wrapper, "拒絕空轉合約不見了"
    cli = root / "decompiler-tools" / "2-deobfuscators" / "PeelLua" / "bin" / "peel-lua.js"
    assert cli.is_file() and len(cli.read_bytes()) == 526, "上游 CLI 被改過"

    off = types.SimpleNamespace(static_only=False, allow_execute=False)
    same = m.static_plan([peel], off)
    assert same and same[0] is peel, "非靜態模式下點名它仍要能跑"


def t_moonveil_axom_is_opt_in_capped_and_lifts_its_sample():
    """Axom（axom0022/moonveil-deobfuscator-byaxom，MIT，釘 518e8546）是本樹第一台能靜態
    還原 MoonVeil v1.2.2 的引擎：它隨附的 117,525 B 真樣本交回 9,265 B 可讀源碼，通過
    bin/luau-ast.exe rc=0。它的 equivalence_proven 永遠 false，所以封頂且維持 opt-in
    （不進預設棒次），免得在它讀不動的 v1.4.5/2.0.26 上白佔一步。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "moonveil_axom" in tools, "今天進場的工具必須真的註冊，不是只寫在 README"
    ax = tools["moonveil_axom"]
    assert ax.unproven_lift is True, "它的 equivalence_proven 永遠 false，狀態必須封頂"
    assert ax.produces == "source", ax.produces
    routed = {k for group in (m.SIG["tool_order"]["by_kind"],
                              m.SIG["tool_order"]["by_verdict"])
              for seq in group.values() for k in seq}
    assert "moonveil_axom" not in routed, "它是 opt-in，不得進預設路由"
    assert "moonveil_axom" not in m.SIG["tool_order"]["default"]
    assert "moonveil_axom" not in m.INPUT_EXECUTING_EXTERNAL_KEYS, "它是純靜態，不執行輸入"

    root = m.BASE
    wrapper = (root / "decompiler-tools" / "2-deobfuscators" / "AxomMoonveilDeobfuscator"
               / "axom_lift.py")
    assert wrapper.is_file(), wrapper
    text = wrapper.read_text(encoding="utf-8")
    # 外層只使用標準函式庫；引擎的三個第三方依賴全部走 vendored _deps
    assert "import luaparser" not in text and "import tree_sitter" not in text, \
        "外層不得直接 import 第三方套件"
    assert "_deps" in text and "PYTHONPATH" in text, "vendored 依賴沒接上"
    sample = wrapper.parent / "samples" / "moonveil-v1.2.2-sample.lua"
    luau = root / "bin" / ("luau-ast" + m.platform_candidates()[1])
    if not (sample.is_file() and luau.is_file()):
        return    # 樣本或解析器不在這台機器上，資料層的斷言仍是守門
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, "axom_out.lua")
        r = subprocess.run([sys.executable, str(wrapper), str(sample), out],
                           capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=600)
        assert r.returncode == 0, (r.returncode, r.stdout[-400:], r.stderr[-400:])
        data = open(out, "rb").read()
        assert data.startswith(b"-- Devirtualization status: PARTIALLY_RESOLVED"), data[:80]
        assert len(data) > 4000, len(data)     # 9,265 B 引擎輸出，不是空轉
        p = subprocess.run([str(luau), out], capture_output=True, timeout=120)
        assert p.returncode == 0, (p.returncode, p.stdout[-400:])


def t_multi_layered_is_opt_in_capped_and_recovers_real_strings():
    """multi_layered 會在離線 Luau 沙盒裡重放載入器（執行輸入）；它只能被明確點名，
    永遠被靜態模式丟掉，且外層的拒絕合約不讓『rc=0 但沒還原』冒充 lift。上游零改動。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "multi_layered" in tools, "今天進場的工具必須真的註冊，而不是只寫在 README"
    ml = tools["multi_layered"]
    assert ml.unproven_lift is True, "上游沒有等價性證明，狀態必須封頂"
    routed = {k for group in (m.SIG["tool_order"]["by_kind"],
                              m.SIG["tool_order"]["by_verdict"])
              for seq in group.values() for k in seq}
    assert "multi_layered" not in routed, "它是 opt-in，不得進預設路由"
    assert "multi_layered" not in m.SIG["tool_order"]["default"]
    assert "multi_layered" in m.INPUT_EXECUTING_EXTERNAL_KEYS

    args = types.SimpleNamespace(static_only=True, allow_execute=False)
    with contextlib.redirect_stdout(io.StringIO()) as buf:
        out = m.static_plan([m.Tool("multi_layered", "ML", ["python", "x.py", "{input}",
                                                           "{output}"]), ml], args)
    assert [t.key for t in out] == [], buf.getvalue()
    assert "multi_layered" in buf.getvalue(), "橋接的丟棄要出聲，不能靜默消失"
    off = types.SimpleNamespace(static_only=False, allow_execute=False)
    same = m.static_plan([ml], off)
    assert same and same[0] is ml, "非靜態模式下點名它仍要能跑"

    root = m.BASE
    wrapper = (root / "tools" / "multi_layered_lift.py").read_text(encoding="utf-8")
    assert "recovered nothing useful" in wrapper, "空轉拒絕合約不見了"
    assert "LUAU" in wrapper, "wrapper 必須自己指向樹內的 Luau"
    assert "def scrub" in wrapper, "絕對路徑洗掉合約不見了"
    import hashlib as _hl
    src = (root / "decompiler-tools" / "2-deobfuscators" / "MultiDeobfuscator"
           / "deob_live.py").read_bytes()
    assert _hl.sha256(src).hexdigest() == (
        "82efe2043e607da8eb6346d89434ffcd28dd630febd4fcdb28beb3d34c2f562b"
    ), "上游 deob_live.py 被改過（釘 SHA，零改動）"
    assert (root / "decompiler-tools" / "2-deobfuscators" / "MultiDeobfuscator"
            / "SOURCE.txt").is_file(), "SOURCE.txt 必須先於接線存在"


def t_zionqyl_luau_dec_is_opt_in_capped_and_really_decompiles():
    """zionqyl/luau-decompiler 是第二台獨立 Luau 讀者，預編譯 MIT 二進位逐位元組 vendored；
    它純靜態、不執行輸入，但沒有等價性證明，所以狀態封頂。它只能被明確點名，不進任何預設棒次；
    而且它交回的源碼必須真的過本樹的 Luau 解析閘（不是「rc=0 但交出亂碼」）。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "zionqyl_luau_dec" in tools, "今天進場的工具必須真的註冊，而不是只寫在 README"
    z = tools["zionqyl_luau_dec"]
    assert z.unproven_lift is True, "complete=true 不是等價性證明，狀態必須封頂"
    routed = {k for group in (m.SIG["tool_order"]["by_kind"],
                              m.SIG["tool_order"]["by_verdict"])
              for seq in group.values() for k in seq}
    assert "zionqyl_luau_dec" not in routed, "它是 opt-in，不得進預設路由"
    assert "zionqyl_luau_dec" not in m.SIG["tool_order"]["default"]
    assert "zionqyl_luau_dec" not in m.INPUT_EXECUTING_EXTERNAL_KEYS, "它是純靜態，不執行輸入"

    # 純靜態：--static-only 下點名它仍要保留（不是被丟掉）
    args = types.SimpleNamespace(static_only=True, allow_execute=False)
    out = m.static_plan([z], args)
    assert [t.key for t in out] == ["zionqyl_luau_dec"], "純靜態引擎在靜態模式下不該被丟掉"

    root = m.BASE
    tdir = root / "decompiler-tools" / "1-bytecode-decompilers" / "zionqyl-luau-decompiler"
    assert (tdir / "SOURCE.txt").is_file(), "SOURCE.txt 必須先於接線存在"
    assert (tdir / "LICENSE").is_file(), "MIT LICENSE 必須隨包"
    exe = tdir / "bin" / ("luau-decompile" + m.platform_candidates()[1])
    assert exe.is_file(), "預編譯二進位必須真的在樹裡（否則 needs 閘會讓它不可用）"
    # 答案卡：upstream 自帶的 verified.bc 必須解出與 verified.luau 相同的函式體
    card_bc = tdir / "checks" / "verified.bc"
    card_luau = tdir / "checks" / "verified.luau"
    assert card_bc.is_file() and card_luau.is_file(), "上游自證答案卡必須隨包"
    import subprocess as _sp
    import tempfile as _tf
    with _tf.TemporaryDirectory() as td:
        outp = os.path.join(td, "v.lua")
        r = _sp.run([str(exe), "decompile", str(card_bc), "-o", outp, "--force"],
                    capture_output=True, timeout=120)
        assert r.returncode == 0, f"官方答案卡解不動: rc={r.returncode} {r.stderr[:200]!r}"
        got = open(outp, encoding="utf-8").read()
    # 去掉塊註解（--[=[ ... ]=]）、單行註解與空行後，函式體必須逐字等於答案卡
    import re as _re

    def _body(txt):
        txt = _re.sub(r"--\[=*\[.*?\]=*\]", "", txt, flags=_re.S)
        return [ln.rstrip() for ln in txt.splitlines()
                if ln.strip() and not ln.lstrip().startswith("--")]
    assert _body(got) == _body(card_luau.read_text(encoding="utf-8")), (
        "官方答案卡還原的函式體與預期不一致")


def t_fission_dec_is_opt_in_static_capped_and_really_decompiles():
    """fission_dec 是第三台獨立 Luau 讀者（SecondNewtonLaw/Fission，預編譯 MIT 二進位）；
    它純靜態、不執行輸入、無等價性證明所以封頂；只能被明確點名，不進任何預設棒次；
    它的外層從 JSONL 取 output、加 PARTIAL 狀態頭，且交回的碼要真的過本樹解析閘、
    關鍵陳述（add(40)／value + 2）要逐字在。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "fission_dec" in tools, "今天進場的工具必須真的註冊"
    f = tools["fission_dec"]
    assert f.unproven_lift is True, "Fission 沒有等價性證明，狀態必須封頂"
    assert f.needs == "bytecode" and f.produces == "source"
    routed = {k for group in (m.SIG["tool_order"]["by_kind"],
                              m.SIG["tool_order"]["by_verdict"])
              for seq in group.values() for k in seq}
    assert "fission_dec" not in routed, "它是 opt-in，不得進預設路由"
    assert "fission_dec" not in m.SIG["tool_order"]["default"]
    assert "fission_dec" not in m.INPUT_EXECUTING_EXTERNAL_KEYS, "它是純靜態，不執行輸入"
    args = types.SimpleNamespace(static_only=True, allow_execute=False)
    assert [t.key for t in m.static_plan([f], args)] == ["fission_dec"], \
        "純靜態引擎在 --static-only 下不該被丟掉"

    root = m.BASE
    tdir = root / "decompiler-tools" / "1-bytecode-decompilers" / "FissionDecompiler"
    assert (tdir / "SOURCE.txt").is_file(), "SOURCE.txt 必須先於接線存在"
    assert (tdir / "LICENSE").is_file(), "MIT LICENSE 必須隨包"
    exe = tdir / "bin" / ("fission-batch" + m.platform_candidates()[1])
    wrap = root / "tools" / "fission_decompile.py"
    assert exe.is_file() and wrap.is_file()
    card = tdir / "checks" / "verified.bc"
    assert card.is_file()

    import subprocess as _sp
    import tempfile as _tf
    with _tf.TemporaryDirectory() as td:
        outp = os.path.join(td, "v.lua")
        # 走我們的外層，不是上游裸呼叫 —— 證明 wrapper 真的能從 JSONL 取出 output
        r = _sp.run([sys.executable, str(wrap), str(card), outp],
                    capture_output=True, timeout=120)
        assert r.returncode == 0, f"外層解不動答案卡: rc={r.returncode} {r.stderr[:200]!r}"
        got = open(outp, encoding="utf-8").read()
        assert "PARTIALLY_RESOLVED" in got, "外層必須加封頂狀態頭"
        assert "add(40)" in got and "value + 2" in got, "答案卡關鍵陳述必須逐字還原"
        # 解析閘：本樹的 luau-ast 要accept這份還原碼
        ast = root / "bin" / "luau-ast.exe"
        if ast.is_file():
            g = _sp.run([str(ast), outp], capture_output=True, timeout=60)
            assert g.returncode == 0, f"還原碼過不了 luau-ast: {g.stderr[:200]!r}"
        # 負向對照：純文字餵進去要被拒、不交檔
        plain = os.path.join(td, "plain.lua")
        open(plain, "w", encoding="utf-8").write('print("not bytecode")')
        bad_out = os.path.join(td, "bad.lua")
        rb = _sp.run([sys.executable, str(wrap), plain, bad_out],
                     capture_output=True, timeout=60)
        assert rb.returncode != 0, "純文字輸入必須被拒"
        assert not os.path.exists(bad_out), "被拒的輸入不得交檔"


def t_bacon_deobf_is_opt_in_static_capped_and_really_deobfuscates():
    """bacon_deobf 是 Bacon Guard / FORGE 離線還原器（Apache-2.0 預編譯二進位）；
    它檔案模式靜態還原、無等價性證明所以封頂；只能被明確點名，不進任何預設棒次；
    它的外層加 PARTIAL 狀態頭、拒同路徑／空輸出，且刨頭後的答案卡要逐位元組相同。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "bacon_deobf" in tools, "今天進場的工具必須真的註冊"
    b = tools["bacon_deobf"]
    assert b.unproven_lift is True, "bacon 只有答案卡、沒有等價性證明，狀態必須封頂"
    assert b.produces == "source"
    routed = {k for group in (m.SIG["tool_order"]["by_kind"],
                              m.SIG["tool_order"]["by_verdict"])
              for seq in group.values() for k in seq}
    assert "bacon_deobf" not in routed, "它是 opt-in，不得進預設路由"
    assert "bacon_deobf" not in m.SIG["tool_order"]["default"]
    assert "bacon_deobf" not in m.INPUT_EXECUTING_EXTERNAL_KEYS, "檔案模式不執行輸入"
    args = types.SimpleNamespace(static_only=True, allow_execute=False)
    assert [t.key for t in m.static_plan([b], args)] == ["bacon_deobf"], \
        "純靜態引擎在 --static-only 下不該被丟掉"

    root = m.BASE
    tdir = root / "decompiler-tools" / "2-deobfuscators" / "BaconGuardDeobfuscator"
    assert (tdir / "SOURCE.txt").is_file(), "SOURCE.txt 必須先於接線存在"
    assert (tdir / "LICENSE").is_file(), "Apache-2.0 LICENSE 必須隨包"
    exe = tdir / "bin" / "bgdeobf.exe"
    wrap = root / "tools" / "bacon_deobf.py"
    assert exe.is_file() and wrap.is_file()
    card = tdir / "checks" / "stage3.payload.lua"
    ans = tdir / "checks" / "stage3.recovered.lua"
    assert card.is_file() and ans.is_file()

    import subprocess as _sp
    import tempfile as _tf
    with _tf.TemporaryDirectory() as td:
        outp = os.path.join(td, "v.lua")
        r = _sp.run([sys.executable, str(wrap), str(card), outp],
                    capture_output=True, timeout=300)
        assert r.returncode == 0, f"外層解不動答案卡: rc={r.returncode} {r.stderr[:200]!r}"
        got = open(outp, encoding="utf-8").read()
        assert "PARTIALLY_RESOLVED" in got, "外層必須加封頂狀態頭"
        body = "\n".join(got.split("\n")[3:]).replace("\r\n", "\n")
        expected = ans.read_text(encoding="utf-8").replace("\r\n", "\n")
        assert body == expected, "刨掉 3 行狀態頭後必須與上游答案逐位元組相同"
        # 負向對照：純文字餵進去要被拒、不交檔
        plain = os.path.join(td, "plain.lua")
        open(plain, "w", encoding="utf-8").write('print("not bacon")')
        bad_out = os.path.join(td, "bad.lua")
        rb = _sp.run([sys.executable, str(wrap), plain, bad_out],
                     capture_output=True, timeout=60)
        assert rb.returncode != 0, "純文字輸入必須被拒"
        assert not os.path.exists(bad_out), "被拒的輸入不得交檔"


def t_luraph_buffer_is_opt_in_static_capped_and_really_recovers():
    """luraph_buffer 是本樹第一台靜態讀 Luraph buffer-v1 VM 的工具 (MIT, 150772ed)；
    它靜態提升、無等價性證明所以封頂；只能被明確點名，不進任何預設棒次；它的外層
    加 PARTIAL 狀態頭、拒同路徑／空輸出，且答案卡要解出常數並交出過解析閘門的原始碼。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "luraph_buffer" in tools, "今天進場的工具必須真的註冊"
    b = tools["luraph_buffer"]
    assert b.unproven_lift is True, "alpha 版只有答案卡、沒有等價性證明，狀態必須封頂"
    assert b.produces == "source"
    routed = {k for group in (m.SIG["tool_order"]["by_kind"],
                              m.SIG["tool_order"]["by_verdict"])
              for seq in group.values() for k in seq}
    assert "luraph_buffer" not in routed, "它是 opt-in，不得進預設路由"
    assert "luraph_buffer" not in m.SIG["tool_order"]["default"]
    assert "luraph_buffer" not in m.INPUT_EXECUTING_EXTERNAL_KEYS, "它不在 Lua 執行環境跑輸入"
    args = types.SimpleNamespace(static_only=True, allow_execute=False)
    assert [t.key for t in m.static_plan([b], args)] == ["luraph_buffer"], \
        "它不執行輸入，--static-only 下不該被丟掉"

    root = m.BASE
    tdir = root / "decompiler-tools" / "2-deobfuscators" / "LuraphBufferDeobfuscator"
    assert (tdir / "SOURCE.txt").is_file(), "SOURCE.txt 必須先於接線存在"
    assert (tdir / "_upstream" / "LICENSE").is_file(), "MIT LICENSE 必須隨包"
    assert (tdir / "_upstream" / "luraph_deobfuscator" / "vendor" / "unluac.jar").is_file()
    assert (tdir / "_deps" / "luaparser").is_dir(), "依賴必須 vendored，不能靠 pip"
    wrap = root / "tools" / "luraph_buffer.py"
    assert wrap.is_file()
    card = tdir / "checks" / "greeting.payload.bin"
    expected = tdir / "checks" / "greeting.expected.source.luau"
    assert card.is_file() and expected.is_file()

    import subprocess as _sp
    import tempfile as _tf
    with _tf.TemporaryDirectory() as td:
        outp = os.path.join(td, "v.luau")
        r = _sp.run([sys.executable, str(wrap), str(card), outp],
                    capture_output=True, timeout=300)
        assert r.returncode == 0, f"外層解不動答案卡: rc={r.returncode} {r.stderr[:300]!r}"
        got = open(outp, encoding="utf-8").read()
        assert "PARTIALLY_RESOLVED" in got, "外層必須加封頂狀態頭"
        body = "\n".join(got.split("\n")[3:])
        assert "hello oxygen" in body, "提升出的字串常數必須出現在交付裡"
        assert "warn" in body, "答案卡的 warn 呼叫必須被提升出來"
        # 刨頭後的交付要過本樹的解析閘門（只解析、不執行）
        luac = root / "decompiler-tools" / "3-obfuscators" / "Prometheus" / "bin" / "luac.exe"
        if luac.is_file():
            chk = _sp.run([str(luac), "-p", outp], capture_output=True, timeout=60)
            assert chk.returncode == 0, f"刨頭後的交付要過 luac -p: {chk.stderr[:300]!r}"
        # 負向對照：純文字餵進去要被拒、不交檔
        plain = os.path.join(td, "plain.lua")
        open(plain, "w", encoding="utf-8").write('print("not a luraph buffer")')
        bad_out = os.path.join(td, "bad.lua")
        rb = _sp.run([sys.executable, str(wrap), plain, bad_out],
                     capture_output=True, timeout=90)
        assert rb.returncode != 0, "純文字輸入必須被拒"
        assert not os.path.exists(bad_out), "被拒的輸入不得交檔"


def t_rusty_lua_dec_is_opt_in_static_capped_and_really_reads_lua54():
    """rusty_lua_dec 是本樹第一台靜態讀官方 Lua 5.4 位元組碼結構的工具 (MIT, cf47558d)；
    它靜態解析、無等價性證明所以封頂；只能被明確點名，不進任何預設棒次；它的外層
    加 PARTIAL 狀態頭、拒純文字／同路徑，且上游的答案卡要讀出 proto/指令/字串。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "rusty_lua_dec" in tools, "今天進場的工具必須真的註冊"
    b = tools["rusty_lua_dec"]
    assert b.unproven_lift is True, "結構報表不是可執行原始碼，狀態必須封頂"
    assert b.produces == "source"
    # G6（出貨探針抓出的真缺陷）：這台工具讀的是 Lua 5.4 位元組碼（kind=lua_bytecode），
    # 派工時 artifacts['bytecode'] 才有檔案、artifacts['source'] 是空的。needs 若用預設
    # 'source'，--order rusty_lua_dec 點名也會在派工時被跳過（[跳過] 需要 source）。
    # 拆掉 needs='bytecode' 改成 source 時這條必須變紅。
    assert b.needs == "bytecode", "讀位元組碼的工具 needs 必須是 bytecode，出貨管線才會派工給它"
    # 既是 bytecode reader 就要受 p688 的外層餘額尺約束（>=258*2）；外層 600s，
    # 而外層 wrapper 自己對單檔仍有 120s 硬上限（單檔實測最慢 10.6s），不影響處理時間。
    assert b.timeout >= 516, "bytecode reader 外層上限要至少是併發實測最慢的兩倍"
    routed = {k for group in (m.SIG["tool_order"]["by_kind"],
                              m.SIG["tool_order"]["by_verdict"])
              for seq in group.values() for k in seq}
    assert "rusty_lua_dec" not in routed, "它是 opt-in，不得進預設路由"
    assert "rusty_lua_dec" not in m.SIG["tool_order"]["default"]
    assert "rusty_lua_dec" not in m.INPUT_EXECUTING_EXTERNAL_KEYS, "它不執行輸入"
    args = types.SimpleNamespace(static_only=True, allow_execute=False)
    assert [t.key for t in m.static_plan([b], args)] == ["rusty_lua_dec"], \
        "純靜態引擎在 --static-only 下不該被丟掉"

    root = m.BASE
    tdir = root / "decompiler-tools" / "1-bytecode-decompilers" / "RustyLuaDec"
    assert (tdir / "SOURCE.txt").is_file(), "SOURCE.txt 必須先於接線存在"
    assert (tdir / "_upstream" / "LICENSE").is_file(), "MIT LICENSE 必須隨包"
    assert (tdir / "_upstream" / "Cargo.toml").is_file(), "上游原始碼必須逐位元組隨包"
    exe = tdir / "bin" / "rusty_lua_dec_cli.exe"
    wrap = root / "tools" / "rusty_lua_dec_report.py"
    assert exe.is_file() and wrap.is_file(), "release 二進位與外層都必須隨包"
    # G3 magic 守衛要被這支測試計分：外層源碼必須真的有 Lua 5.4 magic 檢查，
    # 不是靠下游二進位碰巧拒收（拆掉這行時這條斷言要變紅）。
    wrap_src = wrap.read_text(encoding="utf-8")
    assert "LUA54_MAGIC = b" in wrap_src and "data.startswith(LUA54_MAGIC)" in wrap_src, \
        "外層必須自己檢查 Lua 5.4 magic（G3）"
    # G5 隱私守衛（三方互審抓出）：Rust {:?} 會把反斜線倍增，守衛必須同時擋
    # C:\Users 與 C:\\Users 兩種形態，不能用單純字串比對。
    assert 're.search(r"[A-Za-z]:[\\\\/]{1,2}Users", body)' in wrap_src, \
        "外層必須用這條正則同時擋單／雙反斜線的個人路徑（G5）"
    card = tdir / "_upstream" / "tests" / "all_opcodes.luac"
    assert card.is_file() and card.read_bytes().startswith(b"\x1bLuaT"), \
        "上游答案卡必須是真的 Lua 5.4 位元組碼"

    import subprocess as _sp
    import tempfile as _tf
    with _tf.TemporaryDirectory() as td:
        outp = os.path.join(td, "v.lua")
        r = _sp.run([sys.executable, str(wrap), str(card), outp],
                    capture_output=True, timeout=90)
        assert r.returncode == 0, f"外層讀不動答案卡: rc={r.returncode} {r.stderr[:300]!r}"
        got = open(outp, encoding="utf-8").read()
        # 外層專屬的狀態頭（Rust wrapper 自己只會寫英文 '-- PARTIALLY_RESOLVED'，
        # 不會寫下面這兩行），所以拆掉外層的 header 拼接時這兩條必須變紅。
        assert got.startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), \
            "外層必須在檔首加封頂狀態頭（G4：拆掉 header 拼接要變紅）"
        assert "-- 提升來源: rusty_lua_dec" in got, \
            "外層必須標明提升來源（G4）"
        assert "PARTIALLY_RESOLVED" in got, "外層必須加封頂狀態頭"
        assert "-- SUMMARY protos=" in got, "報表必須有 proto 摘要"
        assert "instructions=" in got and "string_constants=" in got, "報表必須列指令與字串"
        assert "C:\\Users" not in got and "C:/Users" not in got, "交付不得含個人絕對路徑"
        # 負向對照：純文字餵進去要被拒、不交檔
        plain = os.path.join(td, "plain.lua")
        open(plain, "w", encoding="utf-8").write('print("not lua54 bytecode")')
        bad_out = os.path.join(td, "bad.lua")
        rb = _sp.run([sys.executable, str(wrap), plain, bad_out],
                     capture_output=True, timeout=90)
        assert rb.returncode != 0, "純文字輸入必須被拒"
        assert not os.path.exists(bad_out), "被拒的輸入不得交檔"
        # 同路徑拒絕：絕不覆蓋使用者原件
        same = _sp.run([sys.executable, str(wrap), str(card), str(card)],
                       capture_output=True, timeout=90)
        assert same.returncode != 0, "同路徑必須被拒"


def t_nexus_deobf_is_opt_in_static_capped_and_recovers_its_answer_card():
    """nexus_deobf 是本樹第一台 NexusServices/obfuscating.lol stack-VM 靜態還原器
    (biggesttard/nexus-deobfuscator, MIT, f6729bfc)。它靜態解析、無等價證明所以封頂；
    只能被明確點名，不進任何預設棒次；外層查產生器橫幅、加 PARTIAL 狀態頭、拒純
    文字／同路徑／個人路徑，且上游三支真答案卡都要逐位元組還原。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "nexus_deobf" in tools, "今天進場的工具必須真的註冊（G1）"
    b = tools["nexus_deobf"]
    assert b.unproven_lift is True, "靜態提升無等價證明，狀態必須封頂（G2）"
    assert b.needs == "source" and b.produces == "source"
    routed = {k for group in (m.SIG["tool_order"]["by_kind"],
                              m.SIG["tool_order"]["by_verdict"])
              for seq in group.values() for k in seq}
    assert "nexus_deobf" not in routed, "它是 opt-in，不得進預設路由（G2）"
    assert "nexus_deobf" not in m.SIG["tool_order"]["default"]
    assert "nexus_deobf" not in m.INPUT_EXECUTING_EXTERNAL_KEYS, "它不執行輸入"
    args = types.SimpleNamespace(static_only=True, allow_execute=False)
    assert [t.key for t in m.static_plan([b], args)] == ["nexus_deobf"], \
        "純靜態引擎在 --static-only 下不該被丟掉"

    root = m.BASE
    tdir = root / "decompiler-tools" / "2-deobfuscators" / "NexusDeobfuscator"
    assert (tdir / "SOURCE.txt").is_file(), "SOURCE.txt 必須先於接線存在"
    assert (tdir / "_upstream" / "LICENSE").is_file(), "MIT LICENSE 必須隨包"
    assert (tdir / "_upstream" / "nexus_deobfuscator" / "cli.py").is_file(), \
        "上游原始碼必須逐位元組隨包"
    wrap = root / "tools" / "nexus_deobf.py"
    assert wrap.is_file(), "外層必須隨包"
    # G3 橫幅守衛要被計分：外層源碼必須真的檢查產生器橫幅，不能靠下游碰巧拒收。
    wrap_src = wrap.read_text(encoding="utf-8")
    assert "BANNER_RE" in wrap_src and "data[:4096]" in wrap_src, \
        "外層必須自己檢查前 4096 bytes 的 NexusServices 橫幅（G3）"
    assert 're.search(r"[A-Za-z]:[\\\\/]{1,2}Users", body, re.I)' in wrap_src, \
        "外層必須擋個人絕對路徑（含大小寫變體）"
    # 三方互審抓出：上游 structuring 失敗會靜默降級成 goto 只印 stderr，所以必須
    # 帶 --strict 讓降級直接變 rc!=0、不交檔；且 os.replace 不能靜默覆蓋已存在的輸出。
    assert '"--strict"' in wrap_src, "必須帶上游 --strict，避免交付 goto 降級品（G6）"
    assert "out.exists()" in wrap_src, "必須拒絕覆蓋已存在的輸出檔（G7）"

    card = tdir / "_upstream" / "samples" / "sample.lua"
    answer = tdir / "_upstream" / "outputs" / "sample.luau"
    assert card.is_file() and answer.is_file(), "上游答案卡與期望輸出都要隨包"

    import subprocess as _sp
    import tempfile as _tf
    with _tf.TemporaryDirectory() as td:
        outp = os.path.join(td, "v.luau")
        r = _sp.run([sys.executable, str(wrap), str(card), outp],
                    capture_output=True, timeout=120)
        assert r.returncode == 0, f"外層讀不動答案卡: rc={r.returncode} {r.stderr[:300]!r}"
        got = open(outp, encoding="utf-8").read()
        # 外層專屬狀態頭：拆掉 header 拼接時這兩條要變紅（G4）。
        assert got.startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), \
            "外層必須在檔首加封頂狀態頭（G4）"
        assert "-- 提升來源: nexus_deobf" in got, "外層必須標明提升來源（G4）"
        # 逐位元組還原：去掉我們的三行檔頭＋空行，CRLF 正規化成 LF 後要比對答案卡。
        body = "\n".join(got.splitlines()[4:]).replace("\r\n", "\n")
        exp = answer.read_text(encoding="utf-8").replace("\r\n", "\n")
        assert body.strip() == exp.strip(), "還原結果必須逐位元組等於上游答案卡"

        # 負向對照一：純文字（沒有橫幅）要被拒、不交檔。
        plain = os.path.join(td, "plain.lua")
        open(plain, "w", encoding="utf-8").write('print("not a protected script")')
        bad_out = os.path.join(td, "bad.luau")
        rb = _sp.run([sys.executable, str(wrap), plain, bad_out],
                     capture_output=True, timeout=60)
        assert rb.returncode != 0, "純文字必須被拒"
        assert not os.path.exists(bad_out), "被拒的輸入不得交檔"
        # 負向對照二：同路徑拒絕，絕不覆蓋使用者原件。
        same = _sp.run([sys.executable, str(wrap), str(card), str(card)],
                       capture_output=True, timeout=60)
        assert same.returncode != 0, "同路徑必須被拒"
        # 負向對照三：輸出檔已存在時拒絕靜默覆蓋（三方互審抓出的真缺陷）。
        overwrite = _sp.run([sys.executable, str(wrap), str(card), outp],
                            capture_output=True, timeout=120)
        assert overwrite.returncode != 0, "已存在的輸出檔必須被拒，不得靜默覆蓋"


def t_luaobf_deobf_is_opt_in_static_capped_and_recovers_its_answer_card():
    """luaobf_deobf 是本樹第一台 biggesttard 六階段靜態 LuaObfuscator 還原器
    (biggesttard/luaobfuscator-deobfuscator, MIT, 201403aa…)。它靜態解析、無等價證明所以封頂；
    只能被明確點名，不進任何預設棒次；外層查產生器特徵、加 PARTIAL 狀態頭、拒純文字／
    同路徑／已存在輸出／個人路徑，且上游 Chaotic-Evil 真答案卡要逐位元組還原。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "luaobf_deobf" in tools, "今天進場的工具必須真的註冊（G1）"
    b = tools["luaobf_deobf"]
    assert b.unproven_lift is True, "靜態提升無等價證明，狀態必須封頂（G2）"
    assert b.needs == "source" and b.produces == "source"
    # 三方互審抓出：舊測試只查 by_kind/by_verdict/default，漏了 after_bytecode。
    # 把 tool_order 所有桶（含 list 型 default/after_bytecode 與 dict 型 by_*）都查一遍。
    routed = set()
    for v in m.SIG["tool_order"].values():
        if isinstance(v, dict):
            for seq in v.values():
                routed.update(seq)
        elif isinstance(v, list):
            routed.update(v)
    assert "luaobf_deobf" not in routed, "它是 opt-in，不得進任何預設路由桶（G2，含 after_bytecode）"
    assert "luaobf_deobf" not in m.SIG["tool_order"]["default"]
    assert "luaobf_deobf" not in m.SIG["tool_order"]["after_bytecode"]
    assert "luaobf_deobf" not in m.INPUT_EXECUTING_EXTERNAL_KEYS, "它不執行輸入"
    args = types.SimpleNamespace(static_only=True, allow_execute=False)
    assert [t.key for t in m.static_plan([b], args)] == ["luaobf_deobf"], \
        "純靜態引擎在 --static-only 下不該被丟掉"

    root = m.BASE
    tdir = root / "decompiler-tools" / "2-deobfuscators" / "LuaObfuscatorDeobf"
    assert (tdir / "SOURCE.txt").is_file(), "SOURCE.txt 必須先於接線存在"
    assert (tdir / "_upstream" / "LICENSE").is_file(), "MIT LICENSE 必須隨包"
    assert (tdir / "_upstream" / "deobf" / "cli.py").is_file(), \
        "上游原始碼必須逐位元組隨包"
    wrap = root / "tools" / "luaobf_deobf.py"
    assert wrap.is_file(), "外層必須隨包"
    # G3 產生器特徵守衛要被計分：外層源碼必須真的檢查前 4096 bytes，不能靠下游碰巧拒收。
    wrap_src = wrap.read_text(encoding="utf-8")
    assert "BANNER_RE" in wrap_src and "data[:4096]" in wrap_src, \
        "外層必須自己檢查前 4096 bytes 的 LuaObfuscator 產生器特徵（G3）"
    # 這一行是 G3 的計分錨點：把守衛接線 neuter 成 if False: 時這支測試必須變紅，
    # 不能只靠下游碰巧拒收（p676 教訓：沒被計分的維度等於沒有防堵）。
    assert "if not has_generator_shape(data):" in wrap_src, \
        "產生器特徵守衛必須真的接在主流程上（G3 計分錨點）"
    assert "bit32\\.bxor" in wrap_src and "unpack\\s+or\\s+table\\.unpack" in wrap_src, \
        "外層必須認得 Chaotic-Evil 答案卡的 bootstrap 形狀（G3）"
    assert 're.search(r"[A-Za-z]:[\\\\/]{1,2}Users", body, re.I)' in wrap_src, \
        "外層必須擋個人絕對路徑（含大小寫變體）"
    assert "out.exists()" in wrap_src, "必須拒絕覆蓋已存在的輸出檔（G6）"

    card = tdir / "_upstream" / "tests" / "fixtures" / "sample_evil.lua"
    answer = json.loads((tdir / "_upstream" / "tests" / "fixtures" /
                         "sample_evil.golden.json").read_text(encoding="utf-8"))["lua"]
    assert card.is_file(), "上游答案卡與期望輸出都要隨包"

    import subprocess as _sp
    import tempfile as _tf
    with _tf.TemporaryDirectory() as td:
        outp = os.path.join(td, "v.lua")
        r = _sp.run([sys.executable, str(wrap), str(card), outp],
                    capture_output=True, timeout=120)
        assert r.returncode == 0, f"外層讀不動答案卡: rc={r.returncode} {r.stderr[:300]!r}"
        assert "[執行]" in r.stdout.decode("utf-8", "replace"), "必須印出 [執行] 行"
        got = open(outp, encoding="utf-8").read()
        # 外層專屬狀態頭：拆掉 header 拼接時這兩條要變紅（G4）。
        assert got.startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), \
            "外層必須在檔首加封頂狀態頭（G4）"
        assert "-- 提升來源: luaobf_deobf" in got, "外層必須標明提升來源（G4）"
        # 逐位元組還原：去掉我們的三行檔頭＋空行，CRLF 正規化成 LF 後要比對答案卡。
        body = "\n".join(got.splitlines()[4:]).replace("\r\n", "\n")
        assert body.strip() == answer.strip(), "還原結果必須逐位元組等於上游答案卡"

        # 負向對照一：純文字（沒有產生器特徵）要被拒、不交檔。
        plain = os.path.join(td, "plain.lua")
        open(plain, "w", encoding="utf-8").write('local x = 1\nreturn x\n')
        bad_out = os.path.join(td, "bad.lua")
        rb = _sp.run([sys.executable, str(wrap), plain, bad_out],
                     capture_output=True, timeout=60)
        assert rb.returncode != 0, "純文字必須被拒"
        assert not os.path.exists(bad_out), "被拒的輸入不得交檔"
        # 負向對照一之二（三方互審抓出的假陽性）：一般 Lua 在註解裡提到 lura.ph，
        # 外層橫幅會命中，但上游偵測必須擋下，不能把普通 Lua 當還原檔交出去。
        fp = os.path.join(td, "fp.lua")
        open(fp, "w", encoding="utf-8").write(
            '-- lura.ph reference in a comment\nlocal x = 1\nreturn x\n')
        fp_out = os.path.join(td, "fp_out.lua")
        rfp = _sp.run([sys.executable, str(wrap), fp, fp_out],
                      capture_output=True, timeout=60)
        assert rfp.returncode != 0, "含 lura.ph 註解的普通 Lua 必須被上游偵測擋下"
        assert not os.path.exists(fp_out), "假陽性輸入不得交檔"
        # 負向對照二：同路徑拒絕，絕不覆蓋使用者原件。
        same = _sp.run([sys.executable, str(wrap), str(card), str(card)],
                       capture_output=True, timeout=60)
        assert same.returncode != 0, "同路徑必須被拒"
        # 負向對照三：輸出檔已存在時拒絕靜默覆蓋。
        overwrite = _sp.run([sys.executable, str(wrap), str(card), outp],
                            capture_output=True, timeout=120)
        assert overwrite.returncode != 0, "已存在的輸出檔必須被拒，不得靜默覆蓋"


def t_unprom_deobf_is_opt_in_static_capped_and_recovers_its_answer_card():
    """unprom_deobf 是本樹第二台 Prometheus 家族靜態讀者 (Raikou-glitch/luau-deobf,
    MIT, 709c0cce…)。它是純 Python 標準函式庫、不執行輸入、不上網；上游沒有等價
    證明器所以封頂；只能被明確點名，不進任何預設棒次；外層查產生器特徵、加 PARTIAL
    狀態頭、拒純文字／同路徑／已存在輸出／個人路徑，且上游真答案卡要逐位元組還原。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "unprom_deobf" in tools, "今天進場的工具必須真的註冊（G1）"
    b = tools["unprom_deobf"]
    assert b.unproven_lift is True, "靜態提升無等價證明，狀態必須封頂（G2）"
    assert b.needs == "source" and b.produces == "source"
    routed = set()
    for v in m.SIG["tool_order"].values():
        if isinstance(v, dict):
            for seq in v.values():
                routed.update(seq)
        elif isinstance(v, list):
            routed.update(v)
    assert "unprom_deobf" not in routed, "它是 opt-in，不得進任何預設路由桶（G2）"
    assert "unprom_deobf" not in m.INPUT_EXECUTING_EXTERNAL_KEYS, "它不執行輸入"
    args = types.SimpleNamespace(static_only=True, allow_execute=False)
    assert [t.key for t in m.static_plan([b], args)] == ["unprom_deobf"], \
        "純靜態引擎在 --static-only 下不該被丟掉"

    root = m.BASE
    tdir = root / "decompiler-tools" / "2-deobfuscators" / "PrometheusUnpromDeobf"
    assert (tdir / "SOURCE.txt").is_file(), "SOURCE.txt 必須先於接線存在"
    assert (tdir / "_upstream" / "LICENSE").is_file(), "MIT LICENSE 必須隨包"
    assert (tdir / "_upstream" / "unprom" / "pipeline.py").is_file(), \
        "上游原始碼必須逐位元組隨包"
    wrap = root / "tools" / "unprom_deobf.py"
    assert wrap.is_file(), "外層必須隨包"
    ws = wrap.read_text(encoding="utf-8")
    assert "WRAP_RE" in ws and "data[:4096]" in ws, \
        "外層必須自己檢查前 4096 bytes 的 Prometheus 產生器特徵（G3）"
    assert "if not has_generator_shape(data):" in ws, \
        "產生器特徵守衛必須真的接在主流程上（G3 計分錨點）"
    assert "if contains_personal_path(body):" in ws, \
        "外層必須把個人路徑檢查接在主流程上（G5 接線錨點）"
    assert "out.exists()" in ws, "必須拒絕覆蓋已存在的輸出檔（G6）"

    # G5 行為型錨點（p723 三方互審）：不是只檢查原始碼裡有那串字，而是真的餵三種路徑，
    # 確認函式回True；把函式第一個 return True 換成 return False 時這一段必須變紅。
    import importlib.util as _ilu
    _spec = _ilu.spec_from_file_location("_unprom_wrap_probe", wrap)
    _uw = _ilu.module_from_spec(_spec)
    _spec.loader.exec_module(_uw)
    assert _uw.contains_personal_path('local x = "C:\\\\Users\\\\bob\\\\x"') is True, \
        "Windows 磁碟機路徑必須被擋（行為）"
    assert _uw.contains_personal_path('local x = "\\\\host\\share\\Users\\bob"') is True, \
        "UNC 路徑必須被擋（行為）"
    assert _uw.contains_personal_path('local x = "/home/bob/x"') is True, \
        "POSIX home 路徑必須被擋（行為）"
    assert _uw.contains_personal_path("local x = 1\nreturn x\n") is False, \
        "一般 Lua 不得被誤擋（行為）"

    card = tdir / "_upstream" / "samples" / "hello.obfuscated.lua"
    answer = (tdir / "_upstream" / "samples" / "hello.deobfuscated.lua").read_bytes()
    vm_card = tdir / "_upstream" / "samples" / "vm_hello.obfuscated.lua"
    vm_answer = (tdir / "_upstream" / "samples" / "vm_hello.lifted.lua").read_bytes()
    assert card.is_file() and vm_card.is_file(), "上游答案卡與期望輸出都要隨包"

    import subprocess as _sp
    import tempfile as _tf
    with _tf.TemporaryDirectory() as td:
        outp = os.path.join(td, "v.lua")
        r = _sp.run([sys.executable, str(wrap), str(card), outp],
                    capture_output=True, timeout=120)
        assert r.returncode == 0, f"外層讀不動答案卡: rc={r.returncode} {r.stderr[:300]!r}"
        assert "[執行]" in r.stdout.decode("utf-8", "replace"), "必須印出 [執行] 行"
        got = open(outp, encoding="utf-8").read()
        assert got.startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), \
            "外層必須在檔首加封頂狀態頭（G4）"
        assert "-- 提升來源: unprom_deobf" in got, "外層必須標明提升來源（G4）"
        body = "\n".join(got.splitlines()[4:]).replace("\r\n", "\n")
        assert body.strip() == answer.decode("utf-8").strip(), \
            "還原結果必須逐位元組等於上游答案卡"

        vm_out = os.path.join(td, "vm.lua")
        rvm = _sp.run([sys.executable, str(wrap), str(vm_card), vm_out],
                      capture_output=True, timeout=120)
        assert rvm.returncode == 0, "Vmify 答案卡也要能讀"
        vm_body = "\n".join(open(vm_out, encoding="utf-8").read().splitlines()[4:])
        assert vm_body.strip() == vm_answer.decode("utf-8").strip(), \
            "Vmify 提升結果必須逐位元組等於上游答案卡"

        plain = os.path.join(td, "plain.lua")
        open(plain, "w", encoding="utf-8").write('local x = 1\nreturn x\n')
        bad_out = os.path.join(td, "bad.lua")
        rb = _sp.run([sys.executable, str(wrap), plain, bad_out],
                     capture_output=True, timeout=60)
        assert rb.returncode != 0, "純文字必須被拒"
        assert not os.path.exists(bad_out), "被拒的輸入不得交檔"
        same = _sp.run([sys.executable, str(wrap), str(card), str(card)],
                       capture_output=True, timeout=60)
        assert same.returncode != 0, "同路徑必須被拒"
        overwrite = _sp.run([sys.executable, str(wrap), str(card), outp],
                            capture_output=True, timeout=120)
        assert overwrite.returncode != 0, "已存在的輸出檔必須被拒，不得靜默覆蓋"


def t_static_only_env_is_overridden_only_by_allow_execute():
    """DEOB_STATIC_ONLY=1 是公開發行視窗的環境預設；--allow-execute 是那一輪的明確同意。
    --static-only 本身是使用者在這條命令列上打的字，不被任何東西覆寫。"""
    m = load()
    old = os.environ.get("DEOB_STATIC_ONLY")
    try:
        os.environ["DEOB_STATIC_ONLY"] = "1"
        assert m.static_only_on(types.SimpleNamespace(static_only=False, allow_execute=False))
        assert not m.static_only_on(types.SimpleNamespace(static_only=False, allow_execute=True))
        assert m.static_only_on(types.SimpleNamespace(static_only=True, allow_execute=True))
        os.environ["DEOB_STATIC_ONLY"] = "0"
        assert not m.static_only_on(types.SimpleNamespace(static_only=False, allow_execute=False))
        assert m.static_only_on(types.SimpleNamespace(static_only=True, allow_execute=False))
    finally:
        if old is None:
            os.environ.pop("DEOB_STATIC_ONLY", None)
        else:
            os.environ["DEOB_STATIC_ONLY"] = old


def t_static_only_help_names_every_executing_external_engine():
    r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), "--help"],
                       capture_output=True, text=True, encoding="utf-8", errors="replace",
                       timeout=60)
    assert r.returncode == 0, (r.returncode, r.stdout[-500:], r.stderr[-300:])
    for key in ("prometheus", "prometheus_v2", "moonveil_deobf", "prometheus_fixed"):
        assert key in r.stdout, (key, r.stdout[-1200:])


def t_static_only_run_never_executes_the_input():
    """端到端＋負控制：探針印的是 `EXECWITNESS_ .. tostring(6*7)`——原始碼文字裡只有算式，
    `EXECWITNESS_42` 這個字串**只有真的執行過**才會出現（沙盒追蹤會把它印出來）。
    探針帶品牌橫幅：沒有橫幅的裸腳本兩條路徑都原樣放行、根本不進沙盒，負控制會沒有牙齒。
    靜態那一跑交付的是格式化原文，所以那個字串不準出現在控制台或交付裡；
    同一支探針不帶 --static-only 的那一跑必須看到它，否則這支測試證明不了任何事。"""
    m = load()
    if shutil.which("node") is None:
        print("  SKIP t_static_only_run_never_executes_the_input (no node)")
        return
    probe_src = ('-- Obfuscated by TestBrand v1.0\n'
                 'local x = 6 * 7\nprint("EXECWITNESS_" .. tostring(x))\n')
    with tempfile.TemporaryDirectory() as d:
        probe = Path(d) / "probe.lua"
        probe.write_text(probe_src, encoding="utf-8")
        outs = Path(d) / "static_out"
        r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(probe),
                            "--static-only", "--no-desktop", "--no-provision", "--out", str(outs)],
                           capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=300)
        assert r.returncode == 0, (r.returncode, r.stdout[-800:], r.stderr[-300:])
        assert "[分析] 執行模型 : 靜態" in r.stdout, r.stdout[-800:]
        assert "不執行輸入" in r.stdout, r.stdout[-800:]
        deliv = list(outs.rglob("*.out.lua"))
        assert deliv, r.stdout[-800:]
        body = deliv[0].read_text(encoding="utf-8", errors="replace")
        assert "EXECWITNESS_42" not in r.stdout + body, "靜態模式執行了輸入"
        assert "print(" in body, "靜態交付至少要把原文格式化交回"
        # 負控制：同一支探針、預設（動態）路由 → 沙盒真的跑它，見證字串必須出現
        outd = Path(d) / "dyn_out"
        r2 = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(probe),
                             "--no-desktop", "--no-provision", "--out", str(outd)],
                            capture_output=True, text=True, encoding="utf-8",
                            errors="replace", timeout=300)
        dyn_text = r2.stdout + "".join(
            p.read_text(encoding="utf-8", errors="replace") for p in outd.rglob("*.lua"))
        assert "EXECWITNESS_42" in dyn_text, \
            "負控制失敗：動態路由也沒執行探針，這支測試的見證字串沒有牙齒"


def t_public_mode_bat_flips_the_three_defaults_and_private_bat_stays_untouched():
    """公開發行版是一個**入口**，不是另一套產品：PUBLIC_MODE.bat 把三個預設翻掉
    （靜態/不碰桌面/不下載），私用的 auto-decompile.bat 一個位元組都不受影響。
    它自己分離旗標與檔案（私用 bat 把每個參數都當一支檔，旗標會被當成檔名——
    p692h 實測 --out 被當成第二支輸入，rc=2），收集到的旗標交給每一支檔的派工。"""
    pub = (ROOT / "PUBLIC_MODE.bat").read_bytes().decode("utf-8").replace("\r\n", "\n")
    for line in ('set "DEOB_PUBLIC_MODE=1"', 'set "DEOB_STATIC_ONLY=1"',
                 'set "DEOB_DESKTOP=0"', 'set "DEOB_PROVISION=0"'):
        assert line in pub, line
    assert 'public_mode.py' in pub and '%*' in pub and 'FLAGS=' not in pub, \
        "公開入口必須把原始 argv 直接交給 Python，不能再用 cmd 重組旗標"
    assert 'set "FILE=%FILE:"=%"' in pub, "貼上 Copy-as-path 引號的路徑必須先去掉外層引號"
    private_prompt = (ROOT / "auto-decompile.bat").read_bytes().decode("utf-8")
    assert 'set "FILE=%FILE:"=%"' in private_prompt, "私用貼路徑入口也要去掉 Copy-as-path 引號"
    # cmd.exe 的重新導向是 >nul，不是 Unix 的 >/dev/null（p692h 實測寫錯過一次：
    # 那行會把 chcp 的輸出導去一個叫 /dev/null 的相對路徑，而不是吃掉它）
    assert "chcp 65001 <nul >nul" in pub and "/dev/null" not in pub, "BAT 裡混進了 Unix 語法"
    assert "\r\n" in (ROOT / "PUBLIC_MODE.bat").read_bytes().decode("utf-8"), "BAT 必須是 CRLF"
    priv = (ROOT / "auto-decompile.bat").read_bytes().decode("utf-8")
    assert "DEOB_STATIC_ONLY" not in priv and "DEOB_PUBLIC_MODE" not in priv, \
        "私用入口的預設被動到了"
    py = (ROOT / "public_mode.py").read_text(encoding="utf-8")
    assert "不代表完整還原" in py and "DEOB_NO_OPEN_OUTPUT" in py and "DEOB_NO_PAUSE" in py, \
        "公開入口必須說明結果狀態、輸出位置，並提供非互動測試開關"
    for name in ("START.bat", "auto-decompile.bat", "one_click_luraph.bat", "luraph_deob.bat"):
        text = (ROOT / name).read_bytes().decode("utf-8")
        assert "PUBLIC_MODE.bat" in text, name + " 缺少安全模式指引"
        assert "執行" in text or "execute" in text, name + " 缺少預設會執行輸入的醒目警告"


def t_public_mode_bat_end_to_end_static_and_consent():
    """真的用 cmd 跑 PUBLIC_MODE.bat（文字斷言證明不了 cmd.exe 買單）：
    品牌探針在預設翻轉下不執行（見證字串不出現、交付 UNRESOLVED），
    同一支探針加 --allow-execute 就要執行（見證字串出現）——旗標轉發有牙齒。"""
    if shutil.which("node") is None or os.name != "nt":
        print("  SKIP t_public_mode_bat_end_to_end_static_and_consent (needs Windows + node)")
        return
    probe_src = ('-- Obfuscated by TestBrand v1.0\n'
                 'local x = 6 * 7\nprint("EXECWITNESS_" .. tostring(x))\n')
    bat = str(ROOT / "PUBLIC_MODE.bat")
    env = dict(os.environ, DEOB_NO_PAUSE="1", DEOB_NO_OPEN_OUTPUT="1")
    with tempfile.TemporaryDirectory() as d:
        probe = Path(d) / "probe.lua"
        probe.write_text(probe_src, encoding="utf-8")
        outs = Path(d) / "static_out"
        r = subprocess.run(["cmd", "/c", bat, str(probe), "--out", str(outs)],
                           capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=240, cwd=str(ROOT), env=env)
        assert "[公開發行模式]" in r.stdout, (r.returncode, r.stdout[-600:])
        assert "不代表完整還原" in r.stdout and "不複製到桌面" in r.stdout, r.stdout[-600:]
        deliv = list(outs.rglob("*.out.lua")) if outs.exists() else []
        assert deliv, (r.returncode, r.stdout[-600:], r.stderr[-200:])
        body = deliv[0].read_text(encoding="utf-8", errors="replace")
        assert "EXECWITNESS_42" not in r.stdout + body, "公開模式預設執行了輸入"
        outd = Path(d) / "dyn_out"
        r2 = subprocess.run(["cmd", "/c", bat, str(probe), "--allow-execute",
                             "--out", str(outd)],
                            capture_output=True, text=True, encoding="utf-8",
                            errors="replace", timeout=240, cwd=str(ROOT), env=env)
        dyn_text = r2.stdout + "".join(
            p.read_text(encoding="utf-8", errors="replace")
            for p in outd.rglob("*.lua")) if outd.exists() else r2.stdout
        assert "EXECWITNESS_42" in dyn_text, \
            "--allow-execute 沒有穿過 PUBLIC_MODE.bat 的旗標轉發"


def t_public_mode_python_splits_argv_without_a_shell():
    """旗標與檔案的分隔在 Python list 上完成；& 永遠不會變成 cmd 指令。"""
    import importlib.util
    spec = importlib.util.spec_from_file_location("p701_public_mode", ROOT / "public_mode.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    flags, files = mod.split_args(["a.lua", "b.lua", "--out", "x&calc", "--provision", "one", "two", "--once"])
    assert files == ["a.lua", "b.lua"]
    assert flags == ["--out", "x&calc", "--provision", "one", "two", "--once"]
    assert mod.output_dir(flags) == mod.BASE / "x&calc"
    assert mod.output_dir(["--out=x&calc"]) == mod.BASE / "x&calc"
    opened = []
    mod.open_output = opened.append
    original_run = mod.subprocess.run
    old_no_pause = os.environ.get("DEOB_NO_PAUSE")
    os.environ["DEOB_NO_PAUSE"] = "1"
    mod.subprocess.run = lambda *args, **kwargs: types.SimpleNamespace(returncode=0)
    try:
        assert mod.main(["a.lua", "--out", "custom&calc"]) == 0
        opened.clear()
        mod.subprocess.run = lambda *args, **kwargs: types.SimpleNamespace(returncode=-9)
        assert mod.main(["a.lua", "--out", "custom&calc"]) == -9
    finally:
        mod.subprocess.run = original_run
        if old_no_pause is None:
            os.environ.pop("DEOB_NO_PAUSE", None)
        else:
            os.environ["DEOB_NO_PAUSE"] = old_no_pause
    assert opened == [mod.BASE / "custom&calc"], opened


def t_public_mode_bat_does_not_reparse_metacharacters_and_reports_failure():
    if shutil.which("node") is None or os.name != "nt":
        print("  SKIP t_public_mode_bat_does_not_reparse_metacharacters_and_reports_failure")
        return
    bat = str(ROOT / "PUBLIC_MODE.bat")
    env = dict(os.environ, DEOB_NO_PAUSE="1", DEOB_NO_OPEN_OUTPUT="1")
    with tempfile.TemporaryDirectory() as d:
        probe = Path(d) / "probe.lua"
        probe.write_text('-- Obfuscated by TestBrand v1.0\nprint("SAFE")\n', encoding="utf-8")
        marker = Path(d) / "injected.txt"
        fake = Path(d) / "calc.bat"
        fake.write_text(f'@echo off\r\necho ran>"{marker}"\r\n', encoding="utf-8")
        env["PATH"] = d + os.pathsep + env.get("PATH", "")
        outs = Path(d) / "out & calc"
        r = subprocess.run(["cmd", "/d", "/c", bat, str(probe), "--out", str(outs)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=240, cwd=str(ROOT), env=env)
        assert not marker.exists(), "PUBLIC_MODE 把輸出目錄裡的 & 重新解析成 calc 指令"
        assert list(outs.rglob("*.out.lua")), (r.returncode, r.stdout[-800:], r.stderr[-300:])
        assert str(outs) in r.stdout, "PUBLIC_MODE 沒有告訴使用者真正的 --out 資料夾"

        failed_out = Path(d) / "failed_out"
        r2 = subprocess.run(["cmd", "/d", "/c", bat, str(Path(d) / "missing.lua"),
                             "--out", str(failed_out)], capture_output=True, text=True,
                            encoding="utf-8", errors="replace", timeout=240, cwd=str(ROOT), env=env)
        assert r2.returncode != 0, r2.stdout[-800:]
        assert "[X] 處理結束" in r2.stdout and "[OK] 處理結束" not in r2.stdout, r2.stdout[-800:]


def t_start_bat_quotes_menu_paths_and_keeps_real_failure_codes():
    start = (ROOT / "START.bat").read_text(encoding="utf-8")
    assert 'WATCHARGS=' not in start, "監控路徑不能再經未引號的 cmd 緩衝區"
    assert '--watch "!INBOX!"' in start and 'set "INBOX=!INBOX:"=!"' in start
    assert 'echo 開始監控 "!INBOX!" ...' in start, "監控路徑回顯也不得被 cmd 重新解析"
    assert '--engine "!ENG!" --level "!LVL!"' in start
    assert 'set "IN=!IN:"=!"' in start and 'set "ENG=!ENG:"=!"' in start
    preflight = start.split(":preflight\n", 1)[1].split(":plain\n", 1)[0]
    assert "|| echo" not in preflight and preflight.count("if errorlevel 1") >= 2
    runtimes = start.split(":runtimes\n", 1)[1].split(":shortcut\n", 1)[0]
    fetched = runtimes.rindex("call :getruntimes")
    assert "call :checkruntimes" in runtimes[fetched:]
    assert "if defined NEED" in runtimes and "set \"RC=2\"" in runtimes
    assert "goto menu" in runtimes.split("echo [OK] node / python / java 現在都可用。", 1)[1]
    watch = start.split(":watch\n", 1)[1].split(":obfuscate\n", 1)[0]
    assert watch.count('set "RC=%ERRORLEVEL%"') == 1, watch


def t_p703_user_delivery_contracts_match_the_entry_points():
    """Pin the third-round user findings so documentation cannot outrun the wrappers again."""
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    one = (ROOT / "ONE_CLICK_README.md").read_text(encoding="utf-8")
    auto = (ROOT / "Documentation" / "自動化腳本說明.md").read_text(encoding="utf-8")
    licenses = (ROOT / "THIRD_PARTY_LICENSES.md").read_text(encoding="utf-8")
    assert "auto-decompile.bat` 只收檔案或資料夾路徑" in readme
    assert "opsleuth,unluac_rs,main_launcher --static-only --no-provision" in one
    assert "tovek_dec,luau_dec,main_launcher --static-only --no-provision" in licenses
    assert "八組引擎" in auto and "obscura|clyde|luaxen" in auto
    assert "unluac-rs 能把 IronBrew2 的輸出端到端還原成原始碼" in auto
    assert not re.search(r"[A-Za-z]:\\Users\\", licenses)


def t_start_runtimes_success_returns_to_the_same_window_menu():
    if os.name != "nt":
        print("  SKIP t_start_runtimes_success_returns_to_the_same_window_menu")
        return
    runtime_dirs = []
    for name in ("node", "python", "java"):
        found = shutil.which(name)
        if not found:
            print("  SKIP t_start_runtimes_success_returns_to_the_same_window_menu (missing runtime)")
            return
        runtime_dirs.append(str(Path(found).parent))
    with tempfile.TemporaryDirectory() as d:
        app = Path(d) / "app"
        app.mkdir()
        (app / "MeituanHappyDog").mkdir()
        (app / "MeituanHappyDog" / "language.txt").write_text("en\r\n", encoding="utf-8", newline="")
        env = dict(os.environ, LOCALAPPDATA=str(app), DEOB_LANG="en", DEOB_KEEP_OPEN="1")
        env["PATH"] = os.pathsep.join(runtime_dirs + [env.get("PATH", "")])
        inf = Path(d) / "in.txt"
        inf.write_bytes(b"8\r\nQ\r\n")
        assert not any(ch.isspace() for ch in str(inf)), inf
        r = subprocess.run(["cmd", "/d", "/c", "START.bat < " + str(inf)], cwd=ROOT, env=env,
                           capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=60)
        assert r.returncode == 0, (r.stdout[-1200:], r.stderr[-400:])
        assert ("node / python / java" in r.stdout
                and ("現在都可用" in r.stdout or "本機都有" in r.stdout)), r.stdout[-800:]
        assert r.stdout.count("Revelune") >= 2, r.stdout[-1200:]


def t_start_watch_wrapper_preserves_success_and_failure_codes():
    if os.name != "nt":
        print("  SKIP t_start_watch_wrapper_preserves_success_and_failure_codes")
        return
    start = (ROOT / "START.bat").read_text(encoding="utf-8")
    watch = start.split(":watch\n", 1)[1].split(":obfuscate\n", 1)[0]
    done = start.split(":done\n", 1)[1].split(":donewait\n", 1)[0]
    donewait = start.split(":donewait\n", 1)[1].split(":langinit\n", 1)[0].replace("pause >nul", "rem pause disabled in test")
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        bat = ("@echo off\nsetlocal EnableExtensions DisableDelayedExpansion\n"
               'set "ROOT=%~dp0"\nset "PYCMD=python"\nset "DEOB_LANG=zh"\n'
               'set "DEOB_KEEP_OPEN=1"\nset "INBOX=."\nset "RC=2"\n'
               ":watch\n" + watch + "\n:done\n" + done + "\n:donewait\n" + donewait
               + "\n:showtext\nexit /b 0\n")
        bat = bat.replace("\r\n", "\n").replace("\n", "\r\n")
        (root / "guard.bat").write_text(bat, encoding="utf-8", newline="")
        inf = root / "in.txt"
        inf.write_bytes(b".\r\ny\r\n")
        for code in (0, 7):
            (root / "auto-decompile.py").write_text(f"raise SystemExit({code})\n", encoding="utf-8")
            r = subprocess.run(["cmd", "/d", "/c", "guard.bat < " + str(inf)], cwd=root,
                               capture_output=True, text=True,
                               encoding="utf-8", errors="replace", timeout=30)
            assert r.returncode == code, (code, r.stdout[-1000:], r.stderr[-300:])
            assert f"代碼 {code}" in r.stdout, r.stdout[-1000:]


def t_start_menu_dispatch_treats_pasted_quotes_as_data():
    if os.name != "nt":
        print("  SKIP t_start_menu_dispatch_treats_pasted_quotes_as_data")
        return
    start = (ROOT / "START.bat").read_text(encoding="utf-8")
    dispatch = start.split(":dispatch\n", 1)[1].split(":oneclick\n", 1)[0]
    assert "setlocal EnableDelayedExpansion" in dispatch and '"!CHOICE!"' in dispatch
    assert 'if /i "%CHOICE%"' not in dispatch
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        (root / "payload.txt").write_text('1"=="1" (echo INJECTED>injected.txt) & rem "\n', encoding="utf-8")
        block = dispatch.replace("goto menu", "goto done").replace("timeout /t 3 >nul", "rem timeout disabled in test")
        bat = ("@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n"
               'set "DEOB_LANG=en"\r\nset "CHOICE="\r\n'
               'set /p "CHOICE="<"%~dp0payload.txt"\r\n:dispatch\r\n' + block.replace("\n", "\r\n")
               + "\r\n:done\r\nexit /b 0\r\n")
        (root / "guard.bat").write_text(bat, encoding="utf-8", newline="")
        r = subprocess.run(["cmd", "/d", "/c", str(root / "guard.bat")], cwd=root,
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
        assert r.returncode == 0, (r.stdout, r.stderr)
        assert not (root / "injected.txt").exists(), r.stdout


def t_start_dropped_percent_path_is_not_expanded_by_call():
    if os.name != "nt":
        print("  SKIP t_start_dropped_percent_path_is_not_expanded_by_call")
        return
    start = (ROOT / "START.bat").read_text(encoding="utf-8")
    assert 'set "DEOB_INPUT=%~f1"' in start
    assert 'set "DEOB_INPUT=%~f1"\ncall "%ROOT%auto-decompile.bat"\n' in start
    assert '"%%DEOB_INPUT%%"' not in start
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        missing = root / "%CMDCMDLINE% & ver & exit & .lua"
        env = dict(os.environ, DEOB_STATIC_ONLY="1", DEOB_DESKTOP="0", DEOB_PROVISION="0",
                   DEOB_NO_PAUSE="1", DEOB_NO_OPEN_OUTPUT="1", DEOB_CALLER="1",
                   DEOB_INPUT=str(missing))
        r = subprocess.run(["cmd", "/d", "/c", str(ROOT / "auto-decompile.bat")],
                           cwd=root, env=env, input="", capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=60)
        assert "Microsoft Windows [Version" not in r.stdout, r.stdout[-1200:]
        assert str(missing) in r.stdout, (r.returncode, r.stdout[-1200:], r.stderr[-400:])


def t_start_link_watch_and_obfuscate_do_not_reparse_user_values():
    if os.name != "nt":
        print("  SKIP t_start_link_watch_and_obfuscate_do_not_reparse_user_values")
        return
    start = (ROOT / "START.bat").read_text(encoding="utf-8")
    assert "call %PYCMD%" not in start
    assert '%PYCMD% "%ROOT%auto-decompile.py" "!URL!"' in start
    assert '%PYCMD% "%ROOT%auto-decompile.py" --watch "!INBOX!"' in start
    assert '%PYCMD% "%ROOT%auto-obfuscate.py" "!IN!"' in start
    line = next(ln for ln in start.splitlines()
                if '%PYCMD% "%ROOT%auto-decompile.py" "!URL!"' in ln)
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        (root / "auto-decompile.py").write_text("raise SystemExit(0)\n", encoding="utf-8")
        (root / "payload.txt").write_text("http://127.0.0.1:9/%P703_INNER%\n", encoding="utf-8")
        bat = ("@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n"
               'set "ROOT=%~dp0"\r\nset "PYCMD=python"\r\nset "URL="\r\n'
               'set /p "URL="<"%~dp0payload.txt"\r\nsetlocal EnableDelayedExpansion\r\n'
               'set "URL=!URL:"=!"\r\n' + line + "\r\nexit /b 0\r\n")
        (root / "guard.bat").write_text(bat, encoding="utf-8", newline="")
        env = dict(os.environ, P703_INNER='" & echo INJECTED>marker.txt & rem "')
        r = subprocess.run(["cmd", "/d", "/c", str(root / "guard.bat")], cwd=root, env=env,
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
        assert r.returncode == 0, (r.stdout, r.stderr)
        assert not (root / "marker.txt").exists(), r.stdout


def t_pasted_copy_as_path_quotes_do_not_become_cmd_metacharacters():
    if os.name != "nt":
        print("  SKIP t_pasted_copy_as_path_quotes_do_not_become_cmd_metacharacters")
        return
    marker = None
    with tempfile.TemporaryDirectory() as d:
        marker = Path(d) / "injected.txt"
        fake = Path(d) / "calc.bat"
        fake.write_text(f'@echo off\r\necho ran>"{marker}"\r\n', encoding="utf-8")
        missing = Path(d) / "missing & calc.lua"
        pasted = '"' + str(missing) + '"'
        env = dict(os.environ, DEOB_NO_PAUSE="1", DEOB_NO_OPEN_OUTPUT="1", DEOB_CALLER="1")
        env["PATH"] = d + os.pathsep + env.get("PATH", "")
        for name in ("PUBLIC_MODE.bat", "auto-decompile.bat"):
            r = subprocess.run(["cmd", "/d", "/c", str(ROOT / name)], input=pasted + "\n",
                               capture_output=True, text=True, encoding="utf-8", errors="replace",
                               timeout=240, cwd=str(ROOT), env=env)
            assert not marker.exists(), (name, r.stdout[-800:], r.stderr[-300:])
            assert str(missing) in r.stdout, (name, r.stdout[-800:])


def t_auto_decompile_argument_echo_does_not_reparse_metacharacters():
    if os.name != "nt":
        print("  SKIP t_auto_decompile_argument_echo_does_not_reparse_metacharacters")
        return
    with tempfile.TemporaryDirectory() as d:
        marker = Path(d) / "injected.txt"
        fake = Path(d) / "calc.bat"
        fake.write_text(f'@echo off\r\necho ran>"{marker}"\r\n', encoding="utf-8")
        missing = Path(d) / "missing & calc & ver.lua"
        env = dict(os.environ, DEOB_NO_PAUSE="1", DEOB_NO_OPEN_OUTPUT="1", DEOB_CALLER="1")
        env["PATH"] = d + os.pathsep + env.get("PATH", "")
        r = subprocess.run(["cmd", "/d", "/c", str(ROOT / "auto-decompile.bat"), str(missing)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=240, cwd=str(ROOT), env=env)
        assert not marker.exists(), (r.stdout[-800:], r.stderr[-300:])
        assert str(missing) in r.stdout, (r.stdout[-800:], r.stderr[-300:])


def t_desktop_flag_is_the_explicit_opt_in_over_the_env_opt_out():
    """DEOB_DESKTOP=0（公開發行視窗）時桌面預設不碰；--desktop 是那一輪的明確同意。
    用 ironveil 那支隨附樣本：靜態模式下 ironveil 引擎交 PARTIAL 源碼（不是 UNRESOLVED，
    所以會走桌面複製那一條）。--desktop 與 --no-desktop 同時給要被拒絕。"""
    m = load()
    if shutil.which("node") is None:
        print("  SKIP t_desktop_flag_is_the_explicit_opt_in (no node)")
        return
    art = (ROOT / "decompiler-tools" / "2-deobfuscators" / "IronveilDeobfuscatorV1"
           / "Samples" / "obf.lua")
    if not art.is_file():
        print("  SKIP t_desktop_flag_is_the_explicit_opt_in (no vendored sample)")
        return
    env = dict(os.environ, DEOB_DESKTOP="0", DEOB_PROVISION="0")
    with tempfile.TemporaryDirectory() as d:
        desk = Path(d) / "desk"
        desk.mkdir()
        base = [sys.executable, str(ROOT / "auto-decompile.py"), str(art),
                "--static-only", "--no-provision", "--desktop-dir", str(desk),
                "--out", str(Path(d) / "out")]
        r = subprocess.run(base, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=600, env=env)
        assert r.returncode == 0, (r.returncode, r.stdout[-800:])
        assert not list(desk.glob("*")), "DEOB_DESKTOP=0 時不帶 --desktop 不準碰桌面"
        r2 = subprocess.run(base + ["--desktop"], capture_output=True, text=True,
                            encoding="utf-8", errors="replace", timeout=600, env=env)
        assert r2.returncode == 0, (r2.returncode, r2.stdout[-800:])
        assert list(desk.glob("*_反混淆.lua")), \
            "--desktop 是明確同意，要真的複製：" + r2.stdout[-800:]
        r3 = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(art),
                             "--desktop", "--no-desktop"],
                            capture_output=True, text=True, encoding="utf-8",
                            errors="replace", timeout=120)
        assert r3.returncode == 2 and "不猜" in r3.stdout, (r3.returncode, r3.stdout[:300])


OUTER = "-- This file was protected by LuaObfuscator (luaobfuscator.com)\nlocal a = 1\n"
INNER_LURAPH = ("-- This file was protected using Luraph Obfuscator v15.0 [https://lura.ph/]\n"
                "return setmetatable({[3]=bit32.bxor})\n")
CLEAN = "-- Devirtualization status: FULLY_RESOLVED (完全還原)\nlocal a = 1\n"
# what a fully lifted Luraph file really looks like once it is delivered: the macro prelude
# stays (the script still has to run) and it is exactly what the token rule reads
PRELUDE_KEEP = (
    "-- Devirtualization status: FULLY_RESOLVED (完全還原)\n"
    "-- 本檔出現的 Luraph v15 巨集/屬性名稱: LPH_ENCSTR, LPH_ENCFUNC\n"
    "loadstring([[\n  function LPH_ENCSTR(s, ...) return s end;\n"
    "  function LPH_ENCFUNC(f, ...) return f end;\n  NONE, OPAL = 0, 1;\n]])()\n"
    "print(NONE)\n")
PRELUDE_PLUS_REAL = PRELUDE_KEEP + "return setmetatable({[3]=bit32.bxor})\n"


def _writer(m, outputs):
    """A subprocess.run that behaves like a real tool: the file named by argv's last
    argument is the result. `outputs` maps a tool binary name to the text it writes."""
    class _R:
        returncode, stdout, stderr = 0, "", ""

    def fake_run(argv, **_kw):
        target, body = Path(argv[-1]), outputs.get(argv[0], CLEAN)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(body, encoding="utf-8")
        return _R()

    return fake_run


def t_a_layer_left_behind_gets_another_pass():
    """An outer wrapper tool removes only the wrapper: what it writes is still a Luraph
    VM. The chain used to stop at the first success and deliver that, so the real
    devirtualization never ran on it."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "dual.lua"
        src.write_text(OUTER, encoding="utf-8")
        desk = Path(d) / "desk"
        outer = m.Tool("luaobf", "外殼", ["shellbin", "{input}", "{output}"],
                       mode="file", needs="source", produces="source")
        inner = m.Tool("main_launcher", "主管線", ["nodebin", "{input}", "{output}"],
                       mode="file", needs="source", produces="source")

        def fake_pick(_tools, _kind, obfs, order=None):
            assert order is None, order
            return [inner] if any(o.startswith("luraph") for o in obfs) else [outer]

        m.discover_tools = lambda: [outer, inner]
        m.pick = fake_pick
        real = m.capped_external_run
        m.capped_external_run = _writer(m, {"shellbin": INNER_LURAPH, "nodebin": CLEAN})
        try:
            rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"),
                                     "--desktop-dir", str(desk)])
        finally:
            m.capped_external_run = real
        assert "[多層]" in text and "luraph_v15" in text, text
        assert "[總結] 2/2 成功" in text, text
        assert rc == 0, text
        got = (desk / "dual_反混淆.lua").read_text(encoding="utf-8")
        assert "FULLY_RESOLVED" in got, got        # the VM layer really was lifted
        assert "Luraph Obfuscator v15" not in got, got


def t_a_kept_macro_prelude_does_not_queue_a_second_engine():
    """2026-10-07, measured on the user's own sample: the pipeline lifted everything, but the
    delivered file still defines `LPH_ENCSTR` inside the loadstring prelude it keeps, the
    signature table read that as a leftover shell, and a second engine was sent at clean Lua.
    It died, and the window closed with 「[總結] 1/2 成功」 over a file that was whole.
    A real second layer under the same prelude must still be chased."""
    def run_case(body):
        m = load()
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "one.lua"
            src.write_text(OUTER, encoding="utf-8")
            outer = m.Tool("luaobf", "外殼", ["shellbin", "{input}", "{output}"],
                           mode="file", needs="source", produces="source")
            inner = m.Tool("main_launcher", "主管線", ["nodebin", "{input}", "{output}"],
                           mode="file", needs="source", produces="source")
            m.discover_tools = lambda: [outer, inner]
            m.pick = lambda _t, _k, obfs, order=None: (
                [inner] if any(o.startswith("luraph") for o in obfs) else [outer])
            calls = []
            real = m.capped_external_run
            inner_run = _writer(m, {"shellbin": body, "nodebin": CLEAN})

            def recording(argv, **kw):
                calls.append(argv[0])
                return inner_run(argv, **kw)

            m.capped_external_run = recording
            try:
                rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"),
                                         "--no-desktop", "--no-provision"])
            finally:
                m.capped_external_run = real
            return rc, text, calls

    rc, text, calls = run_case(PRELUDE_KEEP)
    assert "巨集前導" in text, text[-900:]
    assert "不再派下一層" in text, text[-900:]
    assert calls == ["shellbin"], f"a second engine ran on a clean file: {calls}"
    assert "[總結] 1/1 成功" in text, text[-900:]
    assert rc == 0, text[-900:]

    rc2, text2, calls2 = run_case(PRELUDE_PLUS_REAL)
    assert calls2 == ["shellbin", "nodebin"], f"a real inner layer was excused: {calls2} {text2[-700:]}"
    assert "[多層]" in text2, text2[-900:]


def t_a_planned_engine_with_nothing_left_to_peel_does_not_run():
    """The cascade guard above only covers a layer the run itself discovered. The live run of
    2026-10-07 was the other case: the plan named two engines from the start, because the
    original file carried the outer shell's signature *and* Luraph's. The first engine finished
    the job, the second one still ran on clean Lua and died, and the window closed with
    「[總結] 1/2 成功」 over a file that had come out whole. A planned step whose input is
    already delivered-clean is now skipped, and the denominator stops counting it."""
    def run_case(body, source=None):
        m = load()
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "plan.lua"
            src.write_text(source or OUTER, encoding="utf-8")
            outer = m.Tool("luaobf", "外殼", ["shellbin", "{input}", "{output}"],
                           mode="file", needs="source", produces="source")
            inner = m.Tool("main_launcher", "主管線", ["nodebin", "{input}", "{output}"],
                           mode="file", needs="source", produces="source")
            m.discover_tools = lambda: [outer, inner]
            m.pick = lambda tools, _k, obfs, order=None: list(tools)
            calls = []
            real = m.capped_external_run
            writer = _writer(m, {"shellbin": body, "nodebin": CLEAN})

            def recording(argv, **kw):
                calls.append(argv[0])
                return writer(argv, **kw)

            m.capped_external_run = recording
            try:
                rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"),
                                         "--no-desktop", "--no-provision"])
            finally:
                m.capped_external_run = real
            return rc, text, calls

    rc, text, calls = run_case(PRELUDE_KEEP)
    assert calls == ["shellbin"], f"a planned step ran on a finished file: {calls}\n{text[-900:]}"
    assert "已宣告完全還原" in text, text[-900:]
    assert "[總結] 1/1 成功" in text, text[-900:]
    assert "另有 1 步不必執行" in text, text[-900:]
    assert rc == 0, text[-900:]

    # a genuine inner layer hidden under the same prelude still gets the second engine
    rc2, text2, calls2 = run_case(PRELUDE_PLUS_REAL)
    assert calls2 == ["shellbin", "nodebin"], f"{calls2}\n{text2[-900:]}"
    assert "[跳過]" not in text2, text2[-900:]
    assert "[總結] 2/2 成功" in text2, text2[-900:]

    # the skip needs the finished verdict, not just a quiet signature scan: a PARTIAL file with
    # no shell evidence left is exactly what the next engine is there for
    rc3, text3, calls3 = run_case("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
                                  "local a = 1\n")
    assert calls3 == ["shellbin", "nodebin"], f"{calls3}\n{text3[-900:]}"

    # the leftover has to be *that* prelude: a file that still carries Luraph's own banner under
    # a FULLY_RESOLVED line is a shell report, not a kept helper, and the engine still runs
    rc4, text4, calls4 = run_case("-- Devirtualization status: FULLY_RESOLVED (完全還原)\n"
                                  + INNER_LURAPH)
    assert calls4 == ["shellbin", "nodebin"], f"{calls4}\n{text4[-900:]}"

    # the user's own file is never excused: re-dropping a finished script still gets its tools,
    # because only a step this run produced can be judged finished here
    rc5, text5, calls5 = run_case(PRELUDE_KEEP, source=PRELUDE_KEEP)
    assert "shellbin" in calls5, \
        f"a re-dropped finished file was excused from its own first tool: {calls5}\n{text5[-900:]}"


def t_the_cleaner_result_wins_not_the_first():
    """Two tools both claim success; the delivered file is the one with less
    obfuscation left in it, which is measurable, rather than whichever ran first."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "two.lua"
        src.write_text(OUTER, encoding="utf-8")
        desk = Path(d) / "desk"
        sloppy = m.Tool("sloppy", "寬的", ["sloppybin", "{input}", "{output}"],
                        mode="file", needs="source", produces="source")
        tidy = m.Tool("main_launcher", "主管線", ["tidybin", "{input}", "{output}"],
                      mode="file", needs="source", produces="source")
        m.discover_tools = lambda: [sloppy, tidy]
        m.pick = lambda _t, _k, _o, order=None: [sloppy, tidy]
        real = m.capped_external_run
        m.capped_external_run = _writer(m, {"sloppybin": INNER_LURAPH, "tidybin": CLEAN})
        try:
            rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"),
                                     "--desktop-dir", str(desk)])
        finally:
            m.capped_external_run = real
        assert rc == 0, text
        got = (desk / "two_反混淆.lua").read_text(encoding="utf-8")
        assert "FULLY_RESOLVED" in got, got
        assert "Luraph Obfuscator v15" not in got, got


def t_a_tool_is_never_queued_twice():
    """The extra pass is bounded: a shell that keeps producing the same signature must
    not send the chain into a loop."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "loop.lua"
        src.write_text(OUTER, encoding="utf-8")
        outer = m.Tool("luaobf", "外殼", ["shellbin", "{input}", "{output}"],
                       mode="file", needs="source", produces="source")
        m.discover_tools = lambda: [outer]
        m.pick = lambda _t, _k, _o, order=None: [outer]
        real = m.capped_external_run
        m.capped_external_run = _writer(m, {"shellbin": INNER_LURAPH})
        try:
            rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"),
                                     "--desktop-dir", str(Path(d) / "desk"),
                                     "--no-desktop"])
        finally:
            m.capped_external_run = real
        assert text.count("[執行] [") == 1, text
        assert "[多層]" not in text, text      # nothing new to queue -> no empty promise
        assert rc == 0, text


def t_run_timeout_scales_with_size():
    """The outer bound follows deob.js' size-scaled devirt budget, capped at 2h."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        def mk(name, kb):
            p = Path(d) / name
            p.write_bytes(b"x" * (1024 * kb))
            return p

        main_t = m.Tool("main_launcher", "main", ["node"], timeout=3600)
        other = m.Tool("unluau", "exe", ["run"], timeout=300)
        assert m.scaled_timeout(other, mk("a.lua", 700)) == 300
        assert m.scaled_timeout(main_t, mk("s.lua", 10)) == 3600
        assert m.scaled_timeout(main_t, mk("m.lua", 700)) == 4200
        assert m.scaled_timeout(main_t, mk("l.lua", 5000)) == 7200
        assert m.scaled_timeout(main_t, Path(d) / "gone.lua") == 3600


def t_prometheus_v2_budget_is_the_measured_one():
    """2026-10-07: this engine turns a 22 KB real Prometheus file around in 1 second, and
    spins (memory past 2.9 GB) on a 3 KB one it cannot resolve. Its budget is therefore a
    bound on a hang, not on real work - so it has to stay in the minutes band it was
    measured into, not back at the 900 s that made a drag-and-drop run wait a quarter hour."""
    m = load()
    src = (ROOT / "auto-decompile.py").read_text(encoding="utf-8")
    reg = re.search(r'Tool\("prometheus_v2".*?timeout=(\d+)\)\)', src, re.S)
    assert reg, "the prometheus_v2 registration no longer reads as expected"
    budget = int(reg.group(1))
    assert budget == 240, f"prometheus_v2 timeout drifted to {budget} s (measured band: 240)"
    # the number only matters because run() actually honours it for a small file
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "small.lua"
        p.write_bytes(b"x" * 3072)
        assert m.scaled_timeout(m.Tool("prometheus_v2", "v2", ["lua"], timeout=budget), p) == budget


class _FakeResponse:
    """Just enough of an http.client.HTTPResponse for download_url()."""

    def __init__(self, body, content_type="text/plain", url=None):
        self.body, self.content_type, self.url = body, content_type, url
        self.headers = {"Content-Type": content_type}

    def read(self, _limit=-1):
        return self.body

    def geturl(self):
        return self.url

    def __enter__(self):
        return self

    def __exit__(self, *_a):
        return False


def _opener(response):
    def go(_request):
        return response
    return go


def t_is_url_and_filename():
    m = load()
    assert m.is_url("https://raw.githubusercontent.com/a/b/main/x.lua")
    assert m.is_url("  http://site/x  ")
    assert not m.is_url("C:\\dir\\x.lua")
    assert not m.is_url("x.lua")

    assert m.filename_from_url("https://s/x/y.lua?a=1") == "y.lua"
    # the stem is what the Desktop names are built from, so keep it recognisable
    assert m.filename_from_url("https://s/a/Steal%20An%20Egg") == "Steal An Egg.lua"
    assert m.filename_from_url("https://s/a/bc.luac") == "bc.luac"
    assert m.filename_from_url("https://s/") == "downloaded_script.lua"
    assert ":" not in m.filename_from_url("https://s/we:ird.lua")


def t_fetch_identifies_itself_and_never_borrow_a_browser():
    """What the shipped link fetch actually puts on the wire, pinned.

    Measured 2026-10-10 on the user's own CDN link: the browser-flavoured string this
    constant used to start with got HTTP 403 with body `-- access denied`, while one that
    says who we are got 200 and the whole script. GitHub raw answers 200 to both, so the
    disguise bought nothing but a lockout - and rotating several identities until one
    passes is the evasion this project refuses. One fixed honest UA, one GET.
    """
    m = load()
    for token in ("Mozilla", "Gecko", "AppleWebKit", "Opera", "Windows NT", "Chrome"):
        assert token not in m.USER_AGENT, f"a browser disguise is back: {m.USER_AGENT}"
    assert "LuaRestore" in m.USER_AGENT, m.USER_AGENT

    with tempfile.TemporaryDirectory() as d:
        seen = []

        def grab(request):
            seen.append(request.get_header("User-agent"))
            return _FakeResponse(b"return 1\n", "text/plain", request.full_url)

        got, why = m.download_url("https://s/a.lua", Path(d), opener=grab)
        assert got is not None, why
        # exactly one attempt: a second request with a different identity would be rotation
        assert len(seen) == 1, seen
        assert seen[0] == m.USER_AGENT, seen

    # and the user is told which identity was refused, so they can repeat it to the site owner
    import io
    import contextlib
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        m.report_blocked("https://s/a.lua", "伺服器拒絕回應: HTTP 403 Forbidden")
    assert m.USER_AGENT in buf.getvalue(), buf.getvalue()


def t_a_pasted_link_prints_without_its_key_but_fetches_with_it():
    """The console is allowed to be a log file, so a credential must not ride along on it.

    A protected-script link can carry the buyer's own key in its query string (the YLI/ZERO
    endpoint is ?key=…), and the dispatcher quotes the link back on the 「[啟動]」 and 「[連結]」
    lines. Redirecting that output into a run log wrote the key to disk - measured 2026-10-10,
    four of my own run logs came out holding the user's credential. So redact_url() runs on the
    *print* path only. Two sides both have to hold: nothing that looks like a secret reaches the
    console, **and** the request that goes on the wire still carries the full link, because a
    masked URL is a different request and would turn a working download into a silent 404.
    """
    m = load()
    import urllib.error
    secret = "deadbeef0123456789"
    link = f"https://cdn.example/api/v1/script/abc123?key={secret}&v=2#top"

    shown = m.redact_url(link)
    assert secret not in shown, shown
    assert "key=<已遮罩>" in shown, shown
    # the parts that identify *which* script are what the user needs to read back, so they stay
    assert "abc123" in shown and "v=2" in shown and shown.endswith("#top"), shown
    assert m.redact_url(link).count("abc123") == 1, "masking ate the link instead of the value"
    assert m.redact_url(link) == shown, "redacting twice changes the answer"
    # a link with nothing secret in it is not rewritten at all
    plain = "https://raw.githubusercontent.com/a/b/main/x.lua"
    assert m.redact_url(plain) == plain, m.redact_url(plain)
    # credentials in the host part go the same way, user and host kept
    host_auth = m.redact_url("https://bob:s3cr3tword@git.example/x.lua")
    assert "s3cr3tword" not in host_auth and "git.example" in host_auth, host_auth
    assert host_auth == "https://bob:<已遮罩>@git.example/x.lua", host_auth

    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        sent = []

        def refuse(request):
            sent.append(request.full_url)
            raise urllib.error.URLError("no route")

        old, m._urlopen = m._urlopen, refuse
        try:
            rc, out = _run_main(m, [link, "--out", str(Path(d) / "out"),
                                    "--no-provision", "--no-desktop"])
            assert rc == 2, out[-600:]
            assert secret not in out, f"the key reached the console: {out[-800:]}"
            assert "<已遮罩>" in out, out[-800:]
            assert "abc123" in out, f"the user could not tell which link failed: {out[-600:]}"
            # and the fetch itself was not sabotaged by the display rule
            assert len(sent) == 1, sent
            assert f"key={secret}" in sent[0], sent

            # no key, no theatre: an ordinary link prints with no mask notice at all
            sent.clear()
            rc, out = _run_main(m, [plain, "--out", str(Path(d) / "out"),
                                    "--no-provision", "--no-desktop"])
            assert rc == 2 and "<已遮罩>" not in out, out[-800:]
            assert plain in out, out[-600:]
            assert sent == [plain], sent
        finally:
            m._urlopen = old


def t_blocked_response_only_fires_on_pages():
    m = load()
    assert m.blocked_response("text/html; charset=utf-8", b"whatever") == "網頁"
    assert m.blocked_response("", b"<!DOCTYPE html>\n<html><body>403</body></html>") == "網頁"
    assert m.blocked_response("", b"<HTML>\n<script>x</script>") == "網頁"
    # a real script that happens to contain those words must still be accepted
    lua = b'-- Access denied by the server\nlocal msg = "forbidden"\nprint("<html>")\n'
    assert m.blocked_response("text/plain", lua) == ""
    assert m.blocked_response("application/octet-stream", b"\x1bLua54") == ""


def t_download_url_saves_and_rejects():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        folder = Path(d) / "input_downloads"
        body = b"-- LPH_ENCSTR test\nlocal a = 1\n"
        got, why = m.download_url("https://raw.example.com/u/proj/script.lua",
                                 folder, opener=_opener(_FakeResponse(body, "text/plain",
                                                                      "https://raw.example.com/u/proj/script.lua")))
        assert got is not None, why
        assert got.name == "script.lua" and got.read_bytes() == body, got

        # a second fetch of the same link must not overwrite the first
        again, _ = m.download_url("https://raw.example.com/u/proj/script.lua",
                                  folder, opener=_opener(_FakeResponse(body, "text/plain",
                                                                       "https://raw.example.com/u/proj/script.lua")))
        assert again.name == "script (2).lua", again

        blocked, why = m.download_url("https://panel/x", folder, opener=_opener(
            _FakeResponse(b"<!doctype html><html><body>" + b"p" * 200 + b"</body></html>",
                          "text/html", "https://panel/x")))
        assert blocked is None and "網頁" in why, (blocked, why)
        assert not (folder / "x.lua").exists(), list(folder.iterdir())

        empty, why = m.download_url("https://s/a.lua", folder, opener=_opener(_FakeResponse(b"", "text/plain", "https://s/a.lua")))
        assert empty is None and "空" in why, (empty, why)

        def boom(_request):
            raise m.urllib.error.HTTPError("https://s/a.lua", 403, "Forbidden", None, None)
        denied, why = m.download_url("https://s/a.lua", folder, opener=boom)
        assert denied is None and "403" in why, (denied, why)


def t_main_fetches_a_link_then_delivers_both():
    """A pasted link goes through the same two-file Desktop contract as a local file."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        desk = Path(d) / "desktop"
        fetched = Path(d) / "input_downloads" / "MyEgg.lua"

        def fake_download(url, folder, opener=None):
            fetched.parent.mkdir(parents=True, exist_ok=True)
            fetched.write_bytes(b"-- LPH_ENCSTR from the web\nx = 1\n")
            return fetched, ""
        m.download_url = fake_download
        _fake_success_run(m)
        rc, text = _run_main(m, ["https://panel.example.com/MyEgg", "--out", str(Path(d) / "out"),
                                 "--desktop-dir", str(desk)])
        assert rc == 0, text
        assert "[連結] 已下載" in text, text
        assert (desk / "MyEgg_反混淆.lua").is_file(), text
        kept = desk / "MyEgg_原始混淆.lua"
        assert kept.is_file() and kept.read_bytes() == fetched.read_bytes(), text


def t_main_reports_a_blocked_link_without_running():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)

        def fake_download(url, folder, opener=None):
            return None, "伺服器回傳的是網頁而不是腳本"
        m.download_url = fake_download
        ran = []
        m.run = lambda *a, **k: ran.append(a) or False
        rc, text = _run_main(m, ["https://panel.example.com/locked",
                                 "--out", str(Path(d) / "out"), "--desktop-dir", str(Path(d) / "desk")])
        assert rc == 2, (rc, text)
        assert not ran, ran
        assert "抓不下來" in text and "另存成 .lua" in text, text


def t_collect_folder_takes_scripts_and_skips_our_own():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        root = Path(d) / "drop"
        for rel in ["a.lua", "b.luau", "notes.txt", "sub/c.lua", "sub/deep/d.luac",
                    "output/already.lua", "node_modules/pkg/e.lua", ".git/f.lua",
                    "decompiler-tools/tool/g.lua", "input_downloads/h.lua"]:
            p = root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("local x = 1\n", encoding="utf-8")
        (root / "My_反混淆.lua").write_text("restored\n", encoding="utf-8")
        (root / "My_原始混淆.lua").write_text("obf\n", encoding="utf-8")
        (root / "picture.png").write_text("x", encoding="utf-8")

        files, note = m.collect_folder(root)
        got = sorted(str(f.relative_to(root)).replace("\\", "/") for f in files)
        assert got == ["a.lua", "b.luau", "notes.txt", "sub/c.lua", "sub/deep/d.luac"], got
        assert note == "", note


def t_collect_folder_refuses_the_program_folder_and_caps_the_batch():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        prog = Path(d) / "install"
        prog.mkdir()
        (prog / "engines.json").write_text("{}", encoding="utf-8")
        (prog / "auto-decompile.py").write_text("#", encoding="utf-8")
        (prog / "sample").mkdir()
        (prog / "sample" / "RideAPet.lua").write_text("x", encoding="utf-8")
        files, note = m.collect_folder(prog)
        assert files == [] and "安裝目錄" in note, (files, note)

        many = Path(d) / "many"
        many.mkdir()
        for i in range(6):
            (many / f"s{i}.lua").write_text("x", encoding="utf-8")
        real = m.MAX_BATCH
        try:
            m.MAX_BATCH = 4
            files, note = m.collect_folder(many)
            assert len(files) == 4 and "4 個" in note, (files, note)
        finally:
            m.MAX_BATCH = real


def t_folder_drop_restores_every_file_and_delivers_pairs():
    """Dropping one folder still gives the per-file two-file Desktop contract."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        drop = Path(d) / "drop"
        (drop / "sub").mkdir(parents=True)
        (drop / "One.lua").write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        (drop / "sub" / "Two.lua").write_text("local LPH_ENCSTR = 2\n", encoding="utf-8")
        desk = Path(d) / "desktop"
        _fake_success_run(m)
        rc, text = _run_main(m, [str(drop), "--out", str(Path(d) / "out"),
                                 "--desktop-dir", str(desk)])
        assert rc == 0, text
        assert "[批次] 可還原檔 : 2 個" in text, text
        for name in ("One", "Two"):
            lifted = desk / f"{name}_反混淆.lua"
            kept = desk / f"{name}_原始混淆.lua"
            assert lifted.is_file() and kept.is_file(), (lifted, kept)
        assert "[批次] 完成 2/2 個" in text, text


def t_a_folder_batch_keeps_one_result_per_input():
    """`game.lua` and `game.txt` in one folder are two scripts, but both asked for the same
    result name (`game_<tool>.lua`), so the second input wrote over the first: a `--out` run
    with `--no-desktop` delivered ONE file for TWO inputs, and the `[輸出]` folder then held a
    file that no longer contained the bytes the run had reported for the other input."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        drop = Path(d) / "drop"
        drop.mkdir()
        (drop / "game.lua").write_text("-- A_IN\n", encoding="utf-8")
        (drop / "game.txt").write_text("-- B_IN\n", encoding="utf-8")
        out = Path(d) / "out"
        tool = m.Tool("shellbin", "外殼", ["shellbin", "{input}", "{output}"],
                      mode="file", needs="source", produces="source")
        m.discover_tools = lambda: [tool]
        m.pick = lambda tools, _k, _o, order=None: list(tools)

        def fake(_tool, src, res, _dry, **_kw):
            res.write_text(f"-- FROM {src.name}\n", encoding="utf-8")
            return True
        m.run = fake
        rc, text = _run_main(m, [str(drop), "--out", str(out), "--no-desktop", "--no-provision"])
        assert rc == 0, text
        bodies = sorted(p.read_text(encoding="utf-8").strip()
                        for p in out.iterdir() if p.is_file())
        assert bodies == ["-- FROM game.lua", "-- FROM game.txt"], (bodies, text[-900:])
        # the fix must not turn every run into a new name: dropping the same folder twice
        # overwrites the two results it just wrote instead of growing `(2)` copies forever
        rc2, text2 = _run_main(m, [str(drop), "--out", str(out), "--no-desktop", "--no-provision"])
        assert rc2 == 0, text2
        again = sorted(p.name for p in out.iterdir() if p.is_file())
        assert again == ["game.txt_shellbin.lua", "game_shellbin.lua"], (again, text2[-500:])


def t_a_folder_batch_names_each_result_after_the_input_it_came_from():
    """`main_deobx` writes `<folder>/deob_output/<stem>.out.lua`, so a batch of `game.lua` and
    `game.txt` leaves BOTH results under the same name and the copy into `--out` landed as
    `game.out (2).lua`: the bytes were right, but nothing in that folder says which of the two
    scripts any file is, which is the question a drag-and-drop user has when both are open."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        drop = Path(d) / "drop"
        drop.mkdir()
        (drop / "game.lua").write_text("-- A_IN\n", encoding="utf-8")
        (drop / "game.txt").write_text("-- B_IN\n", encoding="utf-8")
        out = Path(d) / "out"
        tool = m.Tool("main_deobx", "內建", ["node", "deobx.js", "{input}"],
                      mode="own", needs="source", produces="source")
        m.discover_tools = lambda: [tool]
        m.pick = lambda tools, _k, _o, order=None: list(tools)

        def fake(_tool, src, _res, _dry, **_kw):
            hint = _tool.output_hint(src)
            hint.parent.mkdir(parents=True, exist_ok=True)
            hint.write_text(f"-- FROM {src.name}\n", encoding="utf-8")
            return True
        m.run = fake
        rc, text = _run_main(m, [str(drop), "--out", str(out), "--no-desktop", "--no-provision"])
        assert rc == 0, text
        got = {p.name: p.read_text(encoding="utf-8").strip()
               for p in out.iterdir() if p.is_file()}
        assert sorted(got) == ["game.out.lua", "game.txt.out.lua"], (got, text[-900:])
        assert got["game.out.lua"] == "-- FROM game.lua", got
        assert got["game.txt.out.lua"] == "-- FROM game.txt", got
        # and a second drop of the same folder must not grow a third name: each result finds
        # the file it already wrote and reuses it
        rc2, text2 = _run_main(m, [str(drop), "--out", str(out), "--no-desktop", "--no-provision"])
        assert rc2 == 0, text2
        again = sorted(p.name for p in out.iterdir() if p.is_file())
        assert again == ["game.out.lua", "game.txt.out.lua"], (again, text2[-900:])
        # a result the tool named for some other reason must keep that name: gluing the input's
        # own file name in front of it would invent `index.txtobf_ironveil.lua`
        spelled = m.place_names(Path("obf_ironveil.lua"), Path("index.txt"))
        assert spelled[0] == "obf_ironveil.lua", spelled
        assert not any("index" in n for n in spelled), spelled
        # and the `(2)`..`(20)` tail is a real bound, not an endless renamer
        assert len(m.place_names(Path("x.out.lua"), None)) == 20, spelled


def t_a_lone_non_lua_input_keeps_the_plain_result_name():
    """A folder drop may carry `notes.txt`, and alone in the folder it must land as
    `notes_<tool>.lua` - the name the `[OK]` line prints and the one that reads like the file
    the user dropped. Only an actual collision may add the extension, and that difference lives
    in the one clause of `_out_free` that looks at the disk."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        drop = Path(d) / "drop"
        drop.mkdir()
        (drop / "notes.txt").write_text("-- A_IN\n", encoding="utf-8")
        out = Path(d) / "out"
        tool = m.Tool("shellbin", "外殼", ["shellbin", "{input}", "{output}"],
                      mode="file", needs="source", produces="source")
        m.discover_tools = lambda: [tool]
        m.pick = lambda tools, _k, _o, order=None: list(tools)

        def fake(_tool, src, res, _dry, **_kw):
            res.write_text("-- FROM lone\n", encoding="utf-8")
            return True
        m.run = fake
        rc, text = _run_main(m, [str(drop), "--out", str(out), "--no-desktop", "--no-provision"])
        assert rc == 0, text
        names = sorted(p.name for p in out.iterdir() if p.is_file())
        assert names == ["notes_shellbin.lua"], (names, text[-600:])


def t_a_dry_run_plan_gives_each_input_its_own_result_path():
    """`--dry-run` writes nothing, so when the second file is planned the folder is still empty
    and the disk cannot tell the two apart: both lines of the plan then name the SAME result file
    (`game_shellbin.lua`) for two different scripts. The claim map is what separates them before
    anything exists, and those `$ ...` paths are what a user reads as the plan."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        drop = Path(d) / "drop"
        drop.mkdir()
        (drop / "game.lua").write_text("-- A_IN\n", encoding="utf-8")
        (drop / "game.txt").write_text("-- B_IN\n", encoding="utf-8")
        out = Path(d) / "out"
        tool = m.Tool("shellbin", "外殼", ["shellbin", "{input}", "{output}"],
                      mode="file", needs="source", produces="source")
        m.discover_tools = lambda: [tool]
        m.pick = lambda tools, _k, _o, order=None: list(tools)
        rc, text = _run_main(m, [str(drop), "--out", str(out), "--dry-run",
                                 "--no-desktop", "--no-provision"])
        assert rc == 0, text
        plan = [ln.split()[-1] for ln in text.splitlines()
                if ln.strip().startswith("$ shellbin")]
        assert len(plan) == 2, (plan, text[-800:])
        assert Path(plan[0]).name == "game_shellbin.lua", plan
        assert Path(plan[1]).name == "game.txt_shellbin.lua", plan


def t_a_stale_pipeline_sidecar_is_not_read_as_this_runs_result():
    """The pipeline names its result after the input's stem, so a sidecar left by an earlier drop
    of a *different* script (`y.lua` yesterday, `y.txt` today, same folder) sits at exactly the
    path this step's hint points at. When this step exits 0 without writing it, the dispatcher used
    to read that stale file as the result: `[OK]` for it, `best` set to it, and the Desktop then
    gets another script's source under this one's name."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        drop = Path(d) / "drop"
        side = drop / "deob_output"
        side.mkdir(parents=True)
        (drop / "y.txt").write_text("-- B_IN\n", encoding="utf-8")
        (side / "y.out.lua").write_text("-- OLD_RESULT_FOR_Y_LUA\n", encoding="utf-8")
        out = Path(d) / "out"
        stale = side / "y.out.lua"
        before = stale.stat().st_mtime_ns
        tool = m.Tool("main_deobx", "內建", _exit_cmd(0),
                      mode="own", needs="source", produces="source")
        m.discover_tools = lambda: [tool]
        m.pick = lambda tools, _k, _o, order=None: list(tools)
        rc, text = _run_main(m, [str(drop / "y.txt"), "--out", str(out),
                                 "--no-desktop", "--no-provision"])
        bodies = [p.read_text(encoding="utf-8", errors="replace")
                  for p in out.iterdir() if p.is_file()] if out.is_dir() else []
        assert not any("OLD_RESULT_FOR_Y_LUA" in b for b in bodies), (bodies, text[-900:])
        assert "[!]" in text, text[-900:]
        assert "內容是另一個檔案交出的" in text, text[-900:]
        assert rc in (1, 3), (rc, text[-400:])
        # the user's own bytes still arrive, and the sidecar is left alone (not deleted, not edited)
        assert any("-- B_IN" in b for b in bodies), (bodies, text[-900:])
        assert stale.is_file() and stale.stat().st_mtime_ns == before, text[-400:]


def t_a_step_that_writes_nothing_at_its_own_path_is_not_a_success():
    """A child that exits 0 without producing anything is a failure, in every mode. `mode="file"`
    and `mode="stdout"` already say so (`out.exists()`, 「沒有產生輸出」), but a mode="own" step with
    nothing at its declared output position used to return True: the run printed 「1/1 成功」 and
    「[OK] (輸出位置由工具自訂)」 while the only file in `--out` was the user's untouched original."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "solo.lua"
        src.write_text("-- A_IN\n", encoding="utf-8")
        out = Path(d) / "out"
        tool = m.Tool("main_deobx", "內建", _exit_cmd(0),
                      mode="own", needs="source", produces="source")
        m.discover_tools = lambda: [tool]
        m.pick = lambda tools, _k, _o, order=None: list(tools)
        rc, text = _run_main(m, [str(src), "--out", str(out), "--no-desktop", "--no-provision"])
        got = [p.read_text(encoding="utf-8", errors="replace")
               for p in out.iterdir() if p.is_file()] if out.is_dir() else []
        assert got == ["-- A_IN\n"], (got, text[-600:])
        assert "[總結] 0/1 成功" in text, text[-900:]
        assert "輸出位置由工具自訂" not in text, text[-900:]
        assert "[!]" in text and "solo.out.lua" in text, text[-900:]
        assert "那個位置上沒有任何檔案" in text, text[-900:]
        assert rc in (1, 3), (rc, text[-400:])


def t_the_partial_line_only_quotes_a_file_this_step_wrote():
    """exit 3 means 「部分還原」, and the wording reads the status header out of the pipeline's own
    output file. When that file is a sidecar from an earlier drop of a different script, the line
    was announcing another script's status - and the step's result was then refused anyway."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        drop = Path(d) / "drop"
        side = drop / "deob_output"
        side.mkdir(parents=True)
        (drop / "c.txt").write_text("-- C_IN\n", encoding="utf-8")
        (side / "c.out.lua").write_text("-- Devirtualization status: PARTIAL\n-- OLD_FOR_C\n",
                                        encoding="utf-8")
        tool = m.Tool("main_deobx", "內建", _exit_cmd(3), mode="own", needs="source",
                      produces="source", partial_exit=3)
        m.discover_tools = lambda: [tool]
        m.pick = lambda tools, _k, _o, order=None: list(tools)
        rc, text = _run_main(m, [str(drop / "c.txt"), "--out", str(Path(d) / "out"),
                                 "--no-desktop", "--no-provision"])
        assert "部分還原" not in text, text[-900:]
        assert "UNRESOLVED" not in text, text[-900:]
        assert "結束碼 3" in text, text[-900:]
        assert "內容是另一個檔案交出的" in text, text[-900:]
        assert "[總結] 0/1 成功" in text, text[-900:]
        assert rc in (1, 3), (rc, text[-400:])


def t_folder_drop_reports_a_failing_file_and_keeps_going():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        drop = Path(d) / "drop"
        drop.mkdir()
        (drop / "ok.lua").write_text("local x = 1\n", encoding="utf-8")
        (drop / "bad.lua").write_text("local x = 1\n", encoding="utf-8")
        _fake_success_run(m)
        real = m.run

        def flaky(tool, src, out, dry, **kw):
            if src.name == "bad.lua":
                return False
            return real(tool, src, out, dry)
        m.run = flaky
        rc, text = _run_main(m, [str(drop), "--out", str(Path(d) / "out"),
                                 "--desktop-dir", str(Path(d) / "desk")])
        assert rc == 1, text
        assert "bad.lua" in text and "完成 1/2" in text, text
        assert (Path(d) / "desk" / "ok_反混淆.lua").is_file(), text


def t_github_repo_url_only_treats_root_and_tree_as_folders():
    m = load()
    assert m.github_repo_url("https://github.com/acme/scripts") == ("acme", "scripts", "", "")
    assert m.github_repo_url("http://www.github.com/acme/scripts.git/") == ("acme", "scripts", "", "")
    assert m.github_repo_url("https://github.com/acme/scripts/tree/main") == ("acme", "scripts", "main", "")
    assert m.github_repo_url("https://github.com/acme/scripts/tree/main/Scripts/v2"
                             ) == ("acme", "scripts", "main", "Scripts/v2")
    assert m.github_repo_url("https://github.com/acme/scripts/tree/main/My%20Dir"
                             ) == ("acme", "scripts", "main", "My Dir")
    # one-file links must stay single downloads
    assert m.github_repo_url("https://github.com/acme/scripts/blob/main/x.lua") is None
    assert m.github_repo_url("https://raw.githubusercontent.com/acme/scripts/main/x.lua") is None
    assert m.github_repo_url("https://panel.example.com/locked") is None


def _tree_payload():
    return {
        "truncated": False,
        "tree": [
            {"path": "README.md", "type": "blob"},
            {"path": "Scripts/One.lua", "type": "blob"},
            {"path": "Scripts/Two.luau", "type": "blob"},
            {"path": "Scripts/nested/deep.lua", "type": "blob"},
            {"path": "Scripts/notes.txt", "type": "blob"},
            {"path": "Scripts/My_反混淆.lua", "type": "blob"},
            {"path": "node_modules/pkg/evil.lua", "type": "blob"},
            {"path": ".hidden/x.lua", "type": "blob"},
            {"path": "Scripts/sub", "type": "tree"},
        ],
    }


def t_list_repo_scripts_uses_the_tree_api_and_caps():
    m = load()
    import json as _json

    seen = []

    def opener(request):
        url = request.full_url
        seen.append(url)
        if "git/trees" in url:
            body = _json.dumps(_tree_payload()).encode()
        else:                                  # the repo doc, for the default branch
            body = _json.dumps({"default_branch": "trunk"}).encode()
        return _FakeResponse(body, "application/json", url)

    urls, note = m.list_repo_scripts("acme", "scripts", "", "", opener=opener)
    # a repo's .txt/.md is a licence or a README, not a script, so it is left out
    assert [u.rsplit("/", 1)[-1] for u in urls] == ["deep.lua", "One.lua", "Two.luau"], urls
    assert note == "", note
    assert urls[0].startswith("https://raw.githubusercontent.com/acme/scripts/trunk/Scripts/"), urls[0]
    assert any("git/trees/trunk?recursive=1" in u for u in seen), seen

    # a folder link only takes that folder, and a truncated tree says so
    urls, note = m.list_repo_scripts("acme", "scripts", "main", "Scripts/nested", opener=opener)
    assert [u.rsplit("/", 1)[-1] for u in urls] == ["deep.lua"], urls
    data = _tree_payload()
    data["truncated"] = True
    data["tree"] = [{"path": "a.lua", "type": "blob"}] * 1

    def opener2(request):
        return _FakeResponse(_json.dumps(data).encode(), "application/json", request.full_url)
    urls, note = m.list_repo_scripts("acme", "scripts", "main", "", opener=opener2)
    assert "截斷" in note, note

    real = m.MAX_REPO_FILES
    try:
        m.MAX_REPO_FILES = 2
        urls, note = m.list_repo_scripts("acme", "scripts", "main", "", opener=opener)
        assert len(urls) == 2 and "2 個" in note, (urls, note)
    finally:
        m.MAX_REPO_FILES = real


def t_list_repo_scripts_reports_a_private_repo_without_retrying():
    m = load()

    def boom(request):
        raise m.urllib.error.HTTPError(request.full_url, 404, "Not Found", None, None)
    urls, why = m.list_repo_scripts("nobody", "hidden", "main", "", opener=boom)
    assert urls == [] and "404" in why, (urls, why)


def t_main_repo_link_fetches_the_listing_then_restores_each_script():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        desk = Path(d) / "desk"
        m.list_repo_scripts = lambda o, r, ref, prefix="", opener=None: (
            [f"https://raw.githubusercontent.com/{o}/{r}/{ref or 'main'}/Scripts/{n}.lua"
             for n in ("One", "Two")], "")
        fetched = []

        def fake_download(url, folder, opener=None):
            dest = folder / f"{url.rsplit('/', 1)[-1]}"
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(b"-- LPH_ENCSTR web\nx = 1\n")
            fetched.append(dest)
            return dest, ""
        m.download_url = fake_download
        _fake_success_run(m)
        rc, text = _run_main(m, ["https://github.com/acme/scripts/tree/main/Scripts",
                                 "--out", str(Path(d) / "out"), "--desktop-dir", str(desk)])
        assert rc == 0, text
        assert "[倉庫] acme/scripts @ main / Scripts" in text, text
        assert "清單裡有 2 個腳本檔" in text, text
        for name in ("One", "Two"):
            assert (desk / f"{name}_反混淆.lua").is_file(), text
            assert (desk / f"{name}_原始混淆.lua").is_file(), text


def t_main_repo_link_reports_a_blocked_listing_without_running():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        m.list_repo_scripts = lambda *a, **k: ([], "伺服器拒絕回應: HTTP 403 Forbidden")
        ran = []
        m.run = lambda *a, **k: ran.append(a) or False
        rc, text = _run_main(m, ["https://github.com/acme/private/tree/main",
                                 "--out", str(Path(d) / "out"), "--desktop-dir", str(Path(d) / "desk")])
        assert rc == 2, (rc, text)
        assert not ran, ran
        assert "403" in text and "偽裝成執行器" in text, text


def t_settle_ok_waits_for_a_still_writing_file():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "half.lua"
        p.write_bytes(b"local x")
        grew = {"n": 0}

        def grow(_pause):
            grew["n"] += 1
            p.write_bytes(b"local x = 1 -- now finished")
        assert m.settle_ok(p, 0.01, sleeper=grow) is False
        assert grew["n"] == 1
        assert m.settle_ok(p, 0.01, sleeper=lambda _s: None) is True
        assert m.settle_ok(Path(d) / "missing.lua", 0.01) is False
        (Path(d) / "empty.lua").write_bytes(b"")
        assert m.settle_ok(Path(d) / "empty.lua", 0.01) is False


def t_watch_once_only_hands_over_new_finished_files():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        inbox = m.inbox_dir(str(Path(d) / "inbox"))
        a = inbox / "a.lua"
        a.write_text("local x = 1\n", encoding="utf-8")
        (inbox / "skip.luau.bak").write_text("x", encoding="utf-8")
        (inbox / "already_反混淆.lua").write_text("x", encoding="utf-8")

        done = {}
        first = m.watch_once(inbox, done, 0.0)
        assert [f.name for f in first] == ["a.lua"], first
        # handled: same size means nothing to do, re-saving with new content queues it again
        done[a] = a.stat().st_size
        assert m.watch_once(inbox, done, 0.0) == [], done
        a.write_text("local x = 2 -- edited\n", encoding="utf-8")
        assert [f.name for f in m.watch_once(inbox, done, 0.0)] == ["a.lua"], done


def t_watch_inbox_restores_and_archives_the_original():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        inbox = Path(d) / "inbox"
        inbox.mkdir()
        desk = Path(d) / "desk"
        (inbox / "Dropped.lua").write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        _fake_success_run(m)
        rc, text = _run_main(m, ["--watch", str(inbox), "--once", "--out", str(Path(d) / "out"),
                                 "--desktop-dir", str(desk)])
        assert rc == 0, text
        assert (desk / "Dropped_反混淆.lua").is_file(), text
        assert (desk / "Dropped_原始混淆.lua").is_file(), text
        archived = inbox / "processed" / "Dropped.lua"
        assert archived.is_file(), list(inbox.rglob("*"))
        assert not (inbox / "Dropped.lua").exists(), "the dropped copy must not stay in the inbox"
        # the run works from a staged copy, so tool scratch files stay out of the inbox
        assert (inbox / "_working" / "Dropped.lua").is_file(), list(inbox.rglob("*"))
        kept = desk / "Dropped_原始混淆.lua"
        assert kept.read_bytes() == archived.read_bytes(), "the kept original must be byte-identical"
        assert "[收件] 原件搬到" in text, text
        # a second sweep finds nothing: the inbox is drained and processed/ is not rescanned
        rc2, text2 = _run_main(m, ["--watch", str(inbox), "--once", "--out", str(Path(d) / "out"),
                                   "--desktop-dir", str(desk)])
        assert rc2 == 0 and "本次處理 0 個" in text2, text2


def t_diagnose_explains_what_the_site_sent():
    m = load()
    login = m.diagnose("text/html; charset=utf-8",
                       b"<!doctype html><html><title>Sign in to continue</title>")
    assert "登入頁" in login and "sign in" in login, login
    assert "Content-Type: text/html" in login, login
    assert "大小:" in login, login

    bot = m.diagnose("text/html", b"<html><head>Just a moment...</head>")
    assert "驗證頁" in bot and "just a moment" in bot, bot

    denied = m.diagnose("text/plain", b"<html><body>Access Denied</body></html>")
    assert "封鎖頁" in denied, denied

    plain = m.diagnose("text/html", b"<html><body>" + b"q" * 300 + b"</body></html>")
    assert "一般網頁" in plain and "判斷線索" not in plain, plain
    # the head line has to stay short and single-line
    assert len([ln for ln in plain.splitlines() if ln.startswith("開头") or ln.startswith("開頭")]) == 1, plain
    assert "q" in plain.splitlines()[-1], plain


def t_a_rate_limited_github_reply_is_named_and_a_token_is_offered():
    """60 unauthenticated API calls an hour is a quota, not a site refusing us; saying so
    is what tells the user to wait or to list the folder locally instead."""
    import contextlib
    import io
    import urllib.error
    m = load()
    import json as _json

    def http_error(body):
        return urllib.error.HTTPError("https://api.github.com/repos/a/b", 403, "Forbidden",
                                      {}, io.BytesIO(body))

    why = m.download_failure(http_error(b'{"message":"API rate limit exceeded for 1.2.3.4"}'))
    assert "HTTP 403" in why and "GITHUB_TOKEN" in why and "60" in why, why
    assert "GITHUB_TOKEN" not in m.download_failure(http_error(b'{"message":"Must have admin access"}'))

    seen = {}

    def opener(request):
        seen["auth"] = request.headers.get("Authorization")
        url = request.full_url
        body = _json.dumps(_tree_payload() if "git/trees" in url
                           else {"default_branch": "trunk"}).encode()
        return _FakeResponse(body, "application/json", url)

    saved = os.environ.pop("GITHUB_TOKEN", None)
    try:
        urls, note = m.list_repo_scripts("acme", "scripts", "", "", opener=opener)
        assert urls and seen["auth"] is None, (urls, seen)
        os.environ["GITHUB_TOKEN"] = "ghp_example"
        urls, note = m.list_repo_scripts("acme", "scripts", "", "", opener=opener)
        assert seen["auth"] == "Bearer ghp_example", seen
    finally:
        os.environ.pop("GITHUB_TOKEN", None)
        if saved is not None:
            os.environ["GITHUB_TOKEN"] = saved


def t_report_blocked_tells_a_wrong_url_apart_from_a_gated_site():
    """A 404 is a bad paste, not a site guarding an executor-only link."""
    import io
    import contextlib
    m = load()
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        m.report_blocked("https://s/x.lua", "伺服器拒絕回應: HTTP 404 Not Found")
    text = buf.getvalue()
    assert "那個位置沒有這個檔案" in text, text
    assert "偽裝成執行器" not in text, text

    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        m.report_blocked("https://s/x.lua", "伺服器回傳的是網頁而不是腳本 (看內容像登入頁)")
    text = buf.getvalue()
    assert "偽裝成執行器" in text and "另存成 .lua" in text, text
    assert "tree/分支/資料夾" in text, text


def bat_display(m) -> str:
    """Everything the menu shows the user: START.bat's own lines plus the Chinese
    paragraphs it prints from Documentation\\texts (cmd parses only ASCII lines, so the
    prose deliberately lives outside the BAT)."""
    bat = (m.BASE / "START.bat").read_text(encoding="utf-8")
    texts = "".join(p.read_text(encoding="utf-8")
                    for p in sorted((m.BASE / "Documentation" / "texts").glob("*.txt")))
    return bat + "\n" + texts


def t_start_bat_wires_the_folder_and_watch_entries():
    """The BAT layer is where the user meets these features, so pin its wiring.
    The menu is Chinese on purpose (the end user reads Chinese), so the labels
    are checked as printed, plus the number that dispatches them."""
    m = load()
    bat = bat_display(m)
    assert "echo  [10] 監控收件資料夾" in bat, bat[:400]
    assert 'if /i "!CHOICE!"=="10" set "TARGET=watch"' in bat, bat
    assert "\n:watch\n" in bat, bat
    assert "--watch" in bat and "PYTHONUNBUFFERED=1" in bat, bat
    # [11] is the obfuscator entry: it has to print, dispatch, and own its section
    assert "echo  [11] 混淆腳本" in bat, bat
    assert 'if /i "!CHOICE!"=="11" set "TARGET=obfuscate"' in bat, bat
    assert "\n:obfuscate\n" in bat, bat
    assert '"%ROOT%auto-obfuscate.py" --list' in bat, bat
    assert '"%ROOT%auto-obfuscate.py" "!IN!" --engine "!ENG!" --level "!LVL!"' in bat, bat
    # the entry finds the interpreter through a subroutine, so a machine with only `py`
    # (no `python`) still gets the same answer as one with both
    assert "\n:findpy\n" in bat and "call :findpy" in bat, bat
    assert 'where python' in bat and 'where py >nul' in bat, bat
    # every menu row the user is shown must also be dispatched
    for n in range(1, 12):
        assert f"echo   [{n}]" in bat or f"echo  [{n}]" in bat, f"menu row [{n}] vanished"
        assert f'if /i "!CHOICE!"=="{n}" set "TARGET=' in bat, f"[{n}] is printed but not dispatched"
    # the old "no folders" promise must not come back
    assert "Folders are not accepted" not in bat, bat
    assert "整個資料夾" in bat, bat                     # drag-a-folder still advertised
    assert "/tree/分支/資料夾" in bat, bat                # [7] still advertises repo listings
    # the menu the user reads is Chinese by default. The English rows must never reappear in the
    # lines cmd parses (that was the whole fragility), so this half is checked against START.bat
    # alone - since #223 an English menu is a legitimate file in Documentation\texts, and it is
    # printed through :showtext behind the language test, which the next block pins.
    bat_only = (m.BASE / "START.bat").read_text(encoding="utf-8")
    for gone in ("One click restore", "Tools check", "Watch an inbox folder",
                 "Desktop shortcut", "Fetch missing runtimes", "Choose:",
                 "Press any key", "Paste the link"):
        assert gone not in bat_only, f"English menu text is back in the parsed lines: {gone}"
    # the English paragraph exists, and reaching it is gated on the stored/inherited choice, so a
    # Chinese user cannot fall into it and an English one cannot fall into the Chinese echo block
    en_menu = (m.BASE / "Documentation" / "texts" / "menu-en.txt").read_text(encoding="utf-8")
    assert "Watch an inbox folder" in en_menu, en_menu[:200]
    # the gate has to be the one the MENU sits behind. `if "%DEOB_LANG%"=="en" (` appears twice in
    # the file (menu and the wrong-input notice), so a substring test would still pass with the
    # menu gate sabotaged - the audit proved that, and this is the version that did not
    gate = bat_only.replace("\r\n", "\n")
    assert ('echo     Use only trusted files. For an untrusted file, run PUBLIC_MODE.bat instead.'
            in gate and 'call :showtext execute-warning' in gate
            and ':menu\ncls\nif "%DEOB_LANG%"=="en" (' in gate), gate[:500]
    assert "call :showtext menu-en" in bat_only, "the English menu must be printed, not echoed"
    for label in ("[1] 一鍵還原", "[2] 工具檢查", "[7] 從連結還原", "[9] 桌面捷徑",
                  "請輸入選單編號", "處理結束"):
        assert label in bat, f"missing Chinese label: {label}"

    drag = (m.BASE / "auto-decompile.bat").read_text(encoding="utf-8")
    assert "請給檔案或資料夾路徑" in drag, drag[:400]


def t_start_bat_closes_the_window_only_on_success():
    """The user asked for the cmd window to close by itself when the run worked, and to
    stay open when it did not. That is a contract on both files, so pin each half:
    a real exit code has to reach :done, success has to exit without a keypress, and a
    failure has to keep the pause. DEOB_KEEP_OPEN=1 is the escape hatch."""
    m = load()
    bat = (m.BASE / "START.bat").read_text(encoding="utf-8")
    drag = (m.BASE / "auto-decompile.bat").read_text(encoding="utf-8")

    # every branch that does work must record its own code, or :done would guess
    for label in (":oneclickend", ":tools", ":preflight", ":plainend", ":fetch",
                  ":linkrun", ":runtimes", ":shortcut", ":watch", ":obfuscate", ":done"):
        assert label in bat, f"section {label} is gone"
    assert bat.count('set "RC=') >= 12, bat.count('set "RC=')
    assert 'set "RC=%ERRORLEVEL%"' in bat and 'set "RC=%AD_RC%"' in bat

    # success: no keypress waits for anyone, and the window goes away
    assert 'if not "%RC%"=="0" goto donewait' in bat, "success would not close the window"
    assert "exit /b 0" in bat.split(":donewait")[0].split(":done")[1], bat
    assert 'echo [OK] 處理結束' in bat, bat
    # failure: the window must still be readable
    donewait = bat.split(":donewait")[1]
    assert "pause >nul" in donewait and "exit /b %RC%" in donewait, donewait[:300]
    # ... and the opt-out keeps the old behaviour for people who want it
    assert 'if "%DEOB_KEEP_OPEN%"=="1" goto donewait' in bat, bat
    # timeout.exe reads the console input buffer, so it can neither be used from a pipe
    # nor trusted not to hang; a ping counts seconds without touching stdin
    assert "timeout /t 5" not in bat and "timeout /t 5" not in drag, "timeout is back"
    assert "ping -n 4 127.0.0.1 >nul" in bat and "ping -n 4 127.0.0.1 >nul" in drag

    # the drag-and-drop entry has to hand its real code up, not a fixed 0
    assert "set \"AD_RC=0\"" in drag, drag
    assert 'if errorlevel 1 set "AD_RC=%ERRORLEVEL%"' in drag, drag
    assert 'if defined DEOB_CALLER exit /b %AD_RC%' in drag, "START would see a fake 0"
    assert 'if "%AD_RC%"=="0" if not "%DEOB_KEEP_OPEN%"=="1"' in drag, drag
    assert "exit /b %AD_RC%" in drag.split("pause >nul")[1], drag[-300:]
    # %ERRORLEVEL% inside a ( ... ) block is parsed before the call runs, so the RC
    # capture for the no-argument case must not live in a block
    assert 'if defined ONEGOT goto oneclickrc' in bat, bat


def t_menu_prose_lives_outside_the_parsed_batch_file():
    """cmd parses every Chinese line it echoes, which is the fragility the review named.
    The static paragraphs are printed from Documentation\\texts instead, so the BAT is
    ASCII-only where it can be - but a wrong :showtext name would print nothing at all,
    so the files themselves are part of the contract."""
    m = load()
    bat = (m.BASE / "START.bat").read_text(encoding="utf-8")
    used = re.findall(r'call :showtext ([a-z-]+)', bat)
    assert used, "the BAT no longer routes its prose through :showtext"
    for name in used:
        p = m.BASE / "Documentation" / "texts" / f"{name}.txt"
        assert p.exists(), f"START.bat prints {name} but the file is missing"
        raw = p.read_bytes()
        assert not raw.startswith(b"\xef\xbb\xbf"), f"{p.name} has a BOM (type prints it)"
        assert b"\r\n" in raw, f"{p.name} must be CRLF for cmd"
        text = raw.decode("utf-8")
        assert ">" not in text, f"{p.name} carries a redirect-looking character"
    d = (m.BASE / "Documentation" / "texts" / "drop-tip.txt").read_text(encoding="utf-8")
    assert "整個資料夾" in d and "檔名_反混淆.lua" in d, d
    # the BAT's own parser lines stay ASCII-dense: only menu rows and variable-bearing
    # prompts are allowed to be Chinese there
    raw = (m.BASE / "START.bat").read_bytes()
    non_ascii = sum(1 for b in raw if b > 127)
    # 2600 held until [12] added one Chinese menu row plus its prompt (both are the two kinds this
    # guard allows to be Chinese); that measured 2631, so the cap is 2800 now. Anything that puts a
    # real paragraph back into the parsed lines blows this up the same way it always did.
    assert non_ascii < 2800, f"START.bat grew Chinese back into the parser: {non_ascii}"
    # simplified forms the review caught must stay out of every displayed line
    for gone in ("告诉", "字节", "等于", "这一", "文件"):
        assert gone not in d + bat, gone


def load_obf():
    """auto-obfuscate.py is the other half of the [11] entry, and the BAT only calls it, so
    its own contract has to be tested against the real file, not a stub."""
    spec = importlib.util.spec_from_file_location("auto_obfuscate", ROOT / "auto-obfuscate.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def t_obfuscate_list_announces_the_wired_engines_with_measured_claims():
    """`--list` is what START.bat prints, so a user reads these restore claims before
    choosing. Every engine that ships must be named, and every per-level claim has to
    carry the measured verdict word - a blank or guessed line is what the review called
    an unverifiable promise."""
    obf = load_obf()
    r = subprocess.run([sys.executable, str(ROOT / "auto-obfuscate.py"), "--list"],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    assert r.returncode == 0, r.stderr[-400:]
    out = r.stdout
    for e in obf.ENGINES:
        assert f"[{e['key']}]" in out, f"{e['key']} is not offered by --list"
        for lvl, claim in e["restores"].items():
            assert f"--level {lvl}" in out, f"{e['key']} level {lvl} is unlisted"
            assert claim.split(" ")[0] in ("FULL", "PARTIAL", "UNRESOLVED"), claim
            assert "(" in claim, f"{e['key']} {lvl}: a verdict with no evidence behind it"
    # the Hercules claims are the ones that used to be guesses; they now quote a run.
    # 2026-10-16: levels 1 and 2 lost their FULL - the file the chain hands back is the
    # pipeline's own behaviour trace and its header says PARTIALLY_RESOLVED, which the
    # grading now reads, so a stale FULL here would be a promise the run no longer keeps.
    herc = obf.BY_KEY["hercules"]["restores"]
    for lvl in (1, 2, 3, 4):
        assert herc[lvl].startswith("PARTIAL"), herc[lvl]
    for lvl in (1, 2):
        assert "2026-10-16" in herc[lvl] or "同日" in herc[lvl], herc[lvl]
    assert "PARTIALLY_RESOLVED" in herc[1], herc[1]
    # ... and the same run measured the other engines, so their lines are pinned too: an
    # engine's claim drifting back to a guess (or to a stale FULL) is what the review
    # called an unverifiable promise printed before the user picks a level
    bill = obf.BY_KEY["bill"]["restores"]
    for lvl in (1, 2, 3, 4):
        assert bill[lvl].startswith("PARTIAL"), bill
    # bill level 1 is the clearest case of the downgrade: the [同價] stdout is unchanged,
    # only the verdict moved, because the delivered header got read. Both dates stay.
    assert "2026-10-16" in bill[1] and "2026-10-06" in bill[1], bill[1]
    assert "PARTIALLY_RESOLVED" in bill[1], bill[1]
    prom = obf.BY_KEY["prometheus"]["restores"]
    assert prom[1].startswith("FULL") and prom[2].startswith("FULL"), prom
    assert prom[3].startswith("PARTIAL") and prom[4].startswith("PARTIAL"), prom
    for lvl in (1, 2):
        assert "2026-10-06" in prom[lvl] or "同日" in prom[lvl], prom[lvl]
    # 3 and 4 were re-measured on 2026-10-07, and level 4's line has to name the step list
    # it now runs - that run is what turned 「連混淆檔本身都跑不起來」 into 「[同價] 逐字相同」
    for lvl in (3, 4):
        assert "2026-10-07" in prom[lvl], prom[lvl]
    assert "config/prometheus-strong-stable.lua" in prom[4] and "--preset Strong" in prom[4], prom[4]
    ib2 = obf.BY_KEY["ironbrew2"]["restores"]
    for lvl in (1, 2, 3, 4):
        assert ib2[lvl].startswith("PARTIAL 以上"), ib2[lvl]
    # the two-sided wording is the point: level 1 has to quote BOTH the small sample that
    # came back FULL and the bigger one the behaviour trace gave up on, so the line reads
    # as a measurement instead of the stale "UNRESOLVED" it used to carry
    assert "FULL" in ib2[1] and "invalid 'for' limit" in ib2[1], ib2[1]
    assert "2026-10-06" in ib2[1], ib2[1]
    # IronBrew2 re-encodes UTF-8 as Latin-1, so the [同價] gate refuses to deliver at all on
    # a script with a non-ASCII line; --list has to say so where the user reads it
    assert "同價" in obf.BY_KEY["ironbrew2"]["note"], obf.BY_KEY["ironbrew2"]["note"]
    # ... and why the user's ib2bot attachment is not in this folder, next to the engine
    # that would have needed it
    assert "LuaAnalysis.Ironbrew2.exe" in obf.BY_KEY["ironbrew2"]["note"], obf.BY_KEY["ironbrew2"]["note"]
    assert "授權" in obf.BY_KEY["ironbrew2"]["note"], obf.BY_KEY["ironbrew2"]["note"]
    # Obscura is the sixth carrier and the only one with no engine that strips it, so its
    # four lines all have to say PARTIAL out loud (2026-10-09 run) instead of the 「拆不动」
    # prose that used to lead them - `--list` prints these words as the verdict.
    obs = obf.BY_KEY["obscura"]["restores"]
    for lvl in (1, 2, 3, 4):
        assert obs[lvl].startswith("PARTIAL"), obs[lvl]
        assert "2026-10-09" in obs[lvl] or "同日" in obs[lvl], obs[lvl]
    # the only number the run can repeat is the [同價] stdout size; levels 1-3 print it,
    # level 4's artifact refuses to run outside Roblox and its line has to say so
    for lvl in (1, 2, 3):
        assert "25 bytes stdout 逐字相同" in obs[lvl], obs[lvl]
    assert "跑不起來" in obs[4] and "Roblox" in obs[4], obs[4]
    # ... and no claim quotes an artifact byte count, because Obscura renames and re-keys
    # every run (same sample, two rounds: 2,081 vs 2,047 at level 1) - the note has to say
    # that out loud so a reader knows why the sizes are missing.
    import re as _re
    for lvl in (1, 2, 3, 4):
        assert not _re.search(r"產物 [\d,]+ bytes", obs[lvl]), obs[lvl]
    assert "2,081" in obf.BY_KEY["obscura"]["note"] and "2,047" in obf.BY_KEY["obscura"]["note"], \
        "the note no longer explains why Obscura's claims carry no artifact size"
    # Clyde is the seventh carrier (2026-10-16). Its four lines are the first case where a
    # level's verdict is a ratio instead of a word, so the test pins the ratio, the refusal
    # it stands for, and the fact that levels 1-2's FULL means "nothing to lift" rather
    # than "the shell came off" - the reader picking a level has to be able to tell.
    clyde = obf.BY_KEY["clyde"]["restores"]
    for lvl in (1, 2, 3, 4):
        assert clyde[lvl].startswith("FULL"), clyde[lvl]
        assert "2026-10-16" in clyde[lvl] or "同日" in clyde[lvl], clyde[lvl]
    assert clyde[4].startswith("FULL 29/31"), clyde[4]
    assert "Static string-decode got 0 strings" in clyde[4], clyde[4]
    for lvl in (1, 2):
        assert "沒東西要還" in clyde[lvl], clyde[lvl]
        assert "未辨識" in clyde[lvl], clyde[lvl]
    assert "6/6" in clyde[3] and "ClydeDeobfuscator" in clyde[3], clyde[3]
    # the note carries the two things a user can otherwise mistake for a bug: why 1-2 are
    # graded through "unrecognised", and why `--vm --max` is absent from the menu
    assert "第七台" in obf.BY_KEY["clyde"]["note"], obf.BY_KEY["clyde"]["note"]
    assert "--vm --max" in obf.BY_KEY["clyde"]["note"], obf.BY_KEY["clyde"]["note"]
    assert "readonly table" in obf.BY_KEY["clyde"]["note"], obf.BY_KEY["clyde"]["note"]
    assert "每輪都不同" in obf.BY_KEY["clyde"]["note"], obf.BY_KEY["clyde"]["note"]


def t_ironbrew2_small_sample_round_trip_stays_capped():
    """The small ASCII sample still round-trips byte for byte, but its static IronBrew2 lift
    is marked unproven. The final artifact therefore reports PARTIALLY_RESOLVED instead of
    turning matching stdout into a claim that no source statement was lost."""
    obf = load_obf()
    ib2 = obf.BY_KEY["ironbrew2"]
    import shutil as _sh
    if not obf.exists(ib2["cli"]) or _sh.which("dotnet") is None:
        print("  SKIP t_ironbrew2_small_sample_round_trip_stays_capped (no bundled IronBrew2 or no dotnet)")
        return
    src_lines = ['local function add(a, b)', '  return a + b', 'end',
                 'local t = {1, 2, 3}', 'print(add(2, 3), t[1], "hello")']
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "small.lua"
        src.write_text("\n".join(src_lines) + "\n", encoding="utf-8")
        r = subprocess.run([sys.executable, str(ROOT / "auto-obfuscate.py"), str(src),
                            "--engine", "ironbrew2", "--no-desktop", "--out", str(Path(d) / "o")],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert r.returncode == 3, (r.returncode, r.stdout[-900:])
        assert "[同價] " in r.stdout and "逐字相同" in r.stdout, r.stdout[-900:]
        assert "[實測] PARTIAL" in r.stdout, r.stdout[-900:]
        assert "[實測] FULL" not in r.stdout, r.stdout[-900:]


def t_prometheus_level4_command_uses_our_step_list():
    """2026-10-07: upstream's Strong sets NumbersToExpressions NumberRepresentationMutation=true,
    and with Vmify having renamed the registers the artifact it writes dies while loading
    ("attempt to perform arithmetic on local 't' (a boolean value)") - so [11]'s own level 4
    used to ship a file that could not run. Level 4 now feeds Prometheus a step list that is
    upstream's Strong with that one setting removed, and `--preset Strong` still means the
    upstream preset. This test is the difference between the two: point it back at
    `--preset Strong`, or set the mutation flag in the config, and it goes red."""
    obf = load_obf()
    prom = obf.BY_KEY["prometheus"]
    src = (ROOT / "auto-obfuscate.py").read_text(encoding="utf-8")
    assert "PROMETHEUS_L4_CONFIG" in src, "level 4 no longer routes through the stable config"

    cmd, _cwd = obf.build_command(prom, Path("a.lua"), Path("o.lua"), 4, None)
    assert "--config" in cmd, cmd
    assert cmd[cmd.index("--config") + 1] == str(obf.PROMETHEUS_L4_CONFIG), cmd
    # an explicit --preset is the user's own choice, upstream spelling included
    cmd_named, _ = obf.build_command(prom, Path("a.lua"), Path("o.lua"), 4, "Strong")
    assert "--preset" in cmd_named and cmd_named[cmd_named.index("--preset") + 1] == "Strong", cmd_named

    cfg = obf.PROMETHEUS_L4_CONFIG
    assert cfg.is_file(), f"{cfg} is missing from the package"
    ours = cfg.read_text(encoding="utf-8")
    assert "NumberRepresentationMutation" not in ours.split("return {", 1)[-1], \
        "the setting that kills the artifact is back in the step list"

    upstream = (ROOT / "decompiler-tools" / "3-obfuscators" / "Prometheus" / "src" / "presets.lua")
    if not upstream.is_file():
        print("  (note) bundled Prometheus presets.lua absent, only checked our own config")
        return
    block = upstream.read_text(encoding="utf-8").split('["Strong"]', 1)[1].split("\n\t}", 1)[0]
    steps = lambda text: re.findall(r'Name\s*=\s*"([A-Za-z]+)"', text)
    assert steps(ours) == steps(block), (steps(ours), steps(block))
    assert "NumberRepresentationMutation = true" in block, \
        "bundled Prometheus no longer sets the flag we work around - re-measure level 4"


def t_prometheus_level4_artifact_runs():
    """The above is source text; this is the shipped behaviour. Before the step list was
    fixed, this exact command printed 「[同價] 檔在同一個執行器下跑不起來」 and exit 3."""
    obf = load_obf()
    prom = obf.BY_KEY["prometheus"]
    if not obf.exists(prom["cli"]) or not obf.exists(prom["interpreter"]):
        print("  SKIP t_prometheus_level4_artifact_runs (no bundled Prometheus or lua 5.1)")
        return
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "hello.lua"
        src.write_text('print("a", 1)\nprint("b", 2 + 1)\n', encoding="utf-8")
        r = subprocess.run([sys.executable, str(ROOT / "auto-obfuscate.py"), str(src),
                            "--engine", "prometheus", "--level", "4", "--no-roundtrip",
                            "--no-desktop", "--out", str(Path(d) / "o")],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=600)
        assert "跑不起來" not in r.stdout, r.stdout[-900:]
        assert "[同價] " in r.stdout and "逐字相同" in r.stdout, r.stdout[-900:]
        assert r.returncode == 0, (r.returncode, r.stdout[-900:])


def t_roundtrip_refuses_full_when_the_candidate_calls_itself_partial():
    """2026-10-16, found while wiring the seventh engine: a register-VM Clyde artifact came
    back through the chain as a 382-byte constant-folded behaviour trace. It prints exactly
    what the original printed, so the stdout-equality rule graded it FULL - while the first
    line of the file itself read `-- Devirtualization status: PARTIALLY_RESOLVED`. The
    [實測] line and the header must not disagree about the same bytes (same family as #295),
    so the gate reads the pipeline's own status token through auto-decompile.py's
    restore_status() and refuses FULL for anything that is not a clean resolve."""
    obf = load_obf()
    runner = next((p for p in (obf.LUAU, obf.LUA51, obf.LUA54) if obf.exists(p)), None)
    if runner is None:
        print("  SKIP t_roundtrip_refuses_full_when_the_candidate_calls_itself_partial (no interpreter)")
        return
    body = 'print("x", 1)\n'
    with tempfile.TemporaryDirectory() as d:
        art = Path(d) / "obfuscated.lua"
        art.write_text(body, encoding="utf-8")
        base_out, err = obf.run_lua(runner, art, 60)
        assert base_out is not None, err
        for status, word in (("PARTIALLY_RESOLVED", "部分還原"), ("UNRESOLVED", "沒有還原")):
            cand = Path(d) / ("cand_%s.lua" % status.lower())
            cand.write_text("-- Devirtualization status: %s (%s)\n%s" % (status, word, body),
                            encoding="utf-8")
            verdict, note = obf.grade_candidate(cand, art, runner, base_out, [runner])
            assert verdict == "PARTIAL", (status, verdict, note)
            assert "檔頭自己寫著狀態是「%s (%s)」" % (word, status) in note, note
            assert "不是還原好的腳本" in note, note
        # the control: a header that says the run resolved stays on the stdout rule
        cand = Path(d) / "cand_full.lua"
        cand.write_text("-- Devirtualization status: FULLY_RESOLVED (完全還原)\n" + body,
                        encoding="utf-8")
        verdict, note = obf.grade_candidate(cand, art, runner, base_out, [runner])
        assert verdict == "FULL", (verdict, note)
        assert "實測相同輸出" in note, note


def t_clyde_levels_use_the_upstream_entries_and_flags():
    """The seventh engine (added 2026-10-16, MIT, vendored byte-for-byte at 61f86b6c) is a
    TypeScript project built here with tsc 5.9.3; its two VMs are two *entries*, not two
    flags of one entry, so the routing has to stay on dist/cli/reg-vm-obfuscate.js for level
    4 - and `--max` must never come back, because that artifact does not run
    (`attempt to modify a readonly table`) and the equivalence gate would refuse it."""
    obf = load_obf()
    clyde = obf.BY_KEY["clyde"]
    for lvl, preset in ((1, "plain"), (2, "strings"), (3, "stack-vm"), (4, "reg-vm")):
        assert clyde["levels"][lvl] == preset, (lvl, clyde["levels"])
    cmd1, cwd1 = obf.build_command(clyde, Path("a.lua"), Path("o.lua"), 1, None)
    assert cmd1[:2] == ["node", str(obf.CLYDE_CLI)], cmd1
    assert cmd1[cmd1.index("--no-rename") + 1:cmd1.index("--no-rename") + 2] == ["--no-encode"], cmd1
    assert "--vm" not in cmd1 and "--max" not in cmd1, cmd1
    assert str(cwd1) == str(obf.CLYDE_CLI.parent.parent.parent), cwd1
    cmd2, _ = obf.build_command(clyde, Path("a.lua"), Path("o.lua"), 2, None)
    assert "--encode-strings" in cmd2 and "--vm" not in cmd2, cmd2
    cmd3, _ = obf.build_command(clyde, Path("a.lua"), Path("o.lua"), 3, None)
    assert cmd3.count("--vm") == 1 and "--max" not in cmd3, cmd3
    cmd4, cwd4 = obf.build_command(clyde, Path("a.lua"), Path("o.lua"), 4, None)
    assert cmd4[:2] == ["node", str(obf.CLYDE_REGVM_CLI)], cmd4
    assert cmd4[2] == str(Path("a.lua")) and cmd4[-2:] == ["-o", str(Path("o.lua"))], cmd4
    assert "--vm" not in cmd4 and "--max" not in cmd4, cmd4
    assert str(cwd4) == str(obf.CLYDE_REGVM_CLI.parent.parent.parent), cwd4
    assert obf.CLYDE_CLI.is_file() and obf.CLYDE_REGVM_CLI.is_file(), \
        "the locally built dist/ is missing from the package"
    # the menu must not offer the level that cannot run
    assert "max" not in " ".join(clyde["presets"]), clyde["presets"]
    assert "--vm --max" in clyde["note"] and "readonly table" in clyde["note"], clyde["note"]
    # node is a dependency of this engine, so the availability check has to know it
    src = (ROOT / "auto-obfuscate.py").read_text(encoding="utf-8")
    assert '"bill", "zero_offline", "clyde"' in src, \
        "clyde is not in the node availability check"


LUAXEN_UPSTREAM = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "LuaXen" / "src"
LUAXEN_DRIVER = ROOT / "decompiler-tools" / "3-obfuscators" / "LuaXen" / "luaxen_cli.lua"


def t_the_luaxen_engine_is_a_working_ast_obfuscator_with_stated_limits():
    """The eighth engine (added 2026-10-17, MIT, bytexenon/LuaXen @ a6e66ac7). Its pure-Lua src
    is already vendored byte-for-byte at 1-bytecode-decompilers/LuaXen, so this folder adds ONLY
    a CLI driver - it must not duplicate the 174 upstream files. The driver has to point at the
    vendored ASTObfuscator, and the label/menu must state the honest limits: it obfuscates, the
    register-VM generator IronBrikked crashes upstream (measured 2026-10-17: IronBrikked.lua:201
    attempt to index field '?') and is NOT offered, and the four levels are one identical
    ASTObfuscator run (no strength knob), so they cannot promise a full recovery."""
    obf = load_obf()
    assert sum(1 for e in obf.ENGINES if e["key"] == "luaxen") == 1, "luaxen must appear once"
    e = obf.BY_KEY["luaxen"]
    assert e["interpreter"] == obf.LUA51, e["interpreter"]
    assert e["marker"] == "LuaXen", e["marker"]
    assert set(e["levels"].values()) == {"ast"}, e["levels"]
    cmd, cwd = obf.build_command(e, Path("a.lua"), Path("o.lua"), 1, None)
    assert cmd[0] == str(obf.LUA51) and cmd[1] == str(obf.LUAXEN_CLI), cmd
    assert cmd[2] == str(Path("a.lua")) and cmd[-2:] == ["-o", str(Path("o.lua"))], cmd
    # the thin driver exists and imports the vendored upstream by relative path; nothing else of
    # LuaXen was copied into 3-obfuscators (that would be the 174-file duplicate the hunt rejects)
    assert LUAXEN_DRIVER.is_file(), "our CLI driver is missing"
    assert LUAXEN_UPSTREAM.is_dir(), "the vendored upstream src the driver needs is missing"
    driver = LUAXEN_DRIVER.read_text(encoding="utf-8")
    assert "1-bytecode-decompilers/LuaXen/src" in driver.replace("\\", "/"), \
        "the driver must load the vendored src, not a private copy"
    assert "ASTObfuscator" in driver, driver
    # the menu states the measured verdict, not a recovery it cannot guarantee
    for lvl in (1, 2, 3, 4):
        assert e["restores"][lvl].startswith("PARTIAL"), e["restores"][lvl]
    assert "IronBrikked" in e["note"] and "attempt to index" in e["note"], e["note"]
    assert "ast" in e["presets"] and len(e["presets"]) == 1, e["presets"]


def t_a_luaxen_artifact_is_detected_and_routed_to_cleaning_only():
    """LuaXen is named by the shape its control-flow flattening writes around every function
    body - the state-machine loop - and by nothing else. The row is taken verbatim out of an
    artifact this folder generated (scratch/p670_shape_lab), and it is written with \\s+ because
    a delivered file is re-indented by the pipeline: with the whitespace-exact spelling the same
    artifact read as clean after one peel, so a script that still held the whole state machine
    was reported 「FULL: 實測相同輸出」. That was the untrue-claim defect measured 2026-10-17 in
    scratch/p670_rt_levels.log, and this test is what keeps it from coming back: the one-line
    shape AND the re-indented shape must both name the brand.
    The string-split template is the negative case. It was a candidate row and is rejected on
    evidence: that text is the generator's own source (it lives in
    decompiler-tools/1-bytecode-decompilers/LuaXen/src/Obfuscator/AST/ConstantsObfuscator/
    ConstantsObfuscator.lua), so a row for it put a brand on upstream tool source - 1 of the 619
    files that must never be named - while the state-machine row already reads all 12 files that
    need reading. The marker comment our own [11] driver prepends is likewise not evidence: a
    sentence we write about a tool cannot prove the tool was there (it matched our own
    SOURCE.txt). The launcher list is unchanged - general main_launcher cleaning and nothing
    else - and that is a fact about the plan, not about the pipeline: the same day added a
    static fold for this brand inside that one step (src/luaxen.js, registered in
    src/static.js's BY_BRAND and pinned by tests/luaxen.test.js), which rewrites the proxy
    constants in place but leaves the state machine, so the row still has to name the shape and
    the verdict still has to be PARTIAL."""
    m = load()
    cff = "local function add(a,b)local state=2180548 while 0.68739890743736 do " \
          "if state==2180548 then state=1040929 return a+b end end end\n"
    cff_reindented = """local function add(a, b)
    local state = 2180548
    while 0.68739890743736 do
        if state == 2180548 then
            state = 1040929
            return a + b
        end
    end
end
"""
    splitter = ('print((setmetatable({},{__add=function(_,a)local str=""local i=1 while a[i]do '
                'local x,y,z=a[i][1],a[i][2],a[i][3]str=str..str.char(x*x-y*y+z)i=i+1 end '
                'return str end})+{{52130,40414,-1084245389},{19873,27139,341589455}}))\n')
    with tempfile.TemporaryDirectory() as d:
        for name, text in (("cff.lua", cff + "print(add(1,2))\n"),
                           ("cff_reindented.lua", cff_reindented + "print(add(1,2))\n")):
            p = Path(d) / name
            p.write_text(text, encoding="utf-8")
            assert "luaxen" in m.detect_obfuscators(p), (name, m.detect_obfuscators(p))
        # the generator's own template text names nothing, because it is not a protected script
        q = Path(d) / "split.lua"
        q.write_text("local a=1\n" + splitter, encoding="utf-8")
        assert "luaxen" not in m.detect_obfuscators(q), m.detect_obfuscators(q)
        # a name, without the shape, names nothing
        q = Path(d) / "plain.lua"
        q.write_text("local LuaXen = 1 -- an ordinary variable that happens to be named LuaXen\n"
                     "print(LuaXen)\n", encoding="utf-8")
        assert "luaxen" not in m.detect_obfuscators(q), m.detect_obfuscators(q)
        # and neither does our own marker line on its own
        r = Path(d) / "flag_only.lua"
        r.write_text("-- Protection: LuaXen\nlocal s=0\nfor i=1,3 do s=s+i end\nprint(s)\n",
                     encoding="utf-8")
        assert "luaxen" not in m.detect_obfuscators(r), m.detect_obfuscators(r)
        # the arithmetic has to be the generator's own: the same loop with one comparison
        # taken out is ordinary Lua
        s = Path(d) / "near.lua"
        s.write_text(cff.replace("if state==2180548 then", "if state then"), encoding="utf-8")
        assert "luaxen" not in m.detect_obfuscators(s), m.detect_obfuscators(s)
        # and "\s+" must not turn into "any loop": a state counter that is not compared to a
        # literal, or a fraction that is not the guard, is ordinary Lua again
        for neg, why in (("local state = 1 while true do if state == 2 then state = 3 end end\n",
                          "non-fraction guard"),
                         ("local state = 1 while 0.5 do print(1) end\n", "no state compare")):
            n = Path(d) / f"neg_{why.replace(' ', '_')}.lua"
            n.write_text(neg, encoding="utf-8")
            assert "luaxen" not in m.detect_obfuscators(n), (why, m.detect_obfuscators(n))
    table = json.loads((ROOT / "src" / "signatures.json").read_text(encoding="utf-8"))
    assert table["tool_order"]["by_verdict"]["luaxen"] == ["main_launcher"], \
        table["tool_order"]["by_verdict"].get("luaxen")
    rows = table["signatures"]["luaxen"]
    assert all(r["where"] == "token" for r in rows), \
        f"luaxen rows must be generator shapes, not a banner: {rows}"
    assert len(rows) == 1, f"the string-split template may not be a row: {rows}"


def t_the_luaxen_driver_obfuscates_and_the_artifact_runs_identically():
    """Prove it works, not that it returned 0: run the real bundled driver on a small program,
    then execute original and artifact with the same interpreter and require byte-identical
    stdout. An obfuscator whose output does not run (or prints something else) is not shipped.
    Skips only when the bundled interpreter is absent on this box."""
    obf = load_obf()
    if not obf.LUA51.is_file() or not LUAXEN_DRIVER.is_file():
        print("  SKIP t_the_luaxen_driver_obfuscates_and_the_artifact_runs_identically")
        return
    with tempfile.TemporaryDirectory() as d:
        orig = Path(d) / "orig.lua"
        orig.write_text('local t={3,4,5} local s=0 for i=1,#t do s=s+t[i] end print("sum="..s)\n',
                        encoding="utf-8")
        out = Path(d) / "obf.lua"
        r = subprocess.run([str(obf.LUA51), str(LUAXEN_DRIVER), str(orig), "-o", str(out)],
                           capture_output=True, text=True, errors="replace", timeout=120)
        assert r.returncode == 0, r.stderr
        assert out.is_file() and out.stat().st_size > orig.stat().st_size, \
            "the artifact is missing or not actually enlarged"
        a = subprocess.run([str(obf.LUA51), str(orig)], capture_output=True, text=True,
                           errors="replace", timeout=60)
        b = subprocess.run([str(obf.LUA51), str(out)], capture_output=True, text=True,
                           errors="replace", timeout=60)
        assert a.returncode == 0 and b.returncode == 0, (a.stderr, b.stderr)
        assert a.stdout == b.stdout == "sum=12\n", (repr(a.stdout), repr(b.stdout))


# the deepest upstream module (rglob over the vendored src: 85 characters, no .lua is longer),
# spelled the two ways the driver can name it: collapsed, and with the `..` left in the literal
# handed to require
_LX_TAIL = ("/Interpreter/LuaInterpreter/InstructionGenerator/NodeCompilers/"
            "OperatorConvertions.lua")
_LX_COLLAPSED = "/decompiler-tools/1-bytecode-decompilers/LuaXen/src" + _LX_TAIL
_LX_RAW = "/decompiler-tools/3-obfuscators/LuaXen/../../1-bytecode-decompilers/LuaXen/src" + _LX_TAIL


def t_the_luaxen_driver_loads_upstream_from_a_deep_extract_path():
    """An unzipped copy lands wherever the user puts it, and `require` is handed the literal
    string, not the folder the module really sits in. Leaving `..` in the package path makes that
    string 27 characters longer than it needs to be - measured on the deepest upstream module at
    303 un-collapsed against 276 collapsed - which is what turned the engine into
    `載入 LuaXen api 失敗` in the extracted zip of 2026-10-17 while the same bytes passed from the
    development tree. This builds a tree at the depths both measurements agree on: the collapsed
    spelling is armed at 255 characters (loaded fine), the raw one lands at 282 (failed), and the
    absolute ceiling between them is bounded, not pinned (see
    decompiler-tools/3-obfuscators/LuaXen/SOURCE.txt). The real bundled driver has to obfuscate
    there and hand back an artifact that prints the same stdout as the original."""
    obf = load_obf()
    if not obf.LUA51.is_file() or not LUAXEN_DRIVER.is_file():
        print("  SKIP t_the_luaxen_driver_loads_upstream_from_a_deep_extract_path")
        return
    with tempfile.TemporaryDirectory() as d:
        root = Path(d) / "Deobfuscator-Luraph-V15-master"
        pad = 255 - len(_LX_COLLAPSED) - len(str(root).replace("\\", "/")) - 1
        if pad < 1:
            print("  SKIP t_the_luaxen_driver_loads_upstream_from_a_deep_extract_path "
                  f"(temp root is already {len(str(root))} characters, the trap cannot be armed)")
            return
        tree = root / ("p" * pad)
        for folder in ("3-obfuscators/LuaXen", "1-bytecode-decompilers/LuaXen"):
            shutil.copytree(ROOT / "decompiler-tools" / Path(folder),
                            tree / "decompiler-tools" / Path(folder))
        base = str(tree).replace("\\", "/")
        assert len(base) + len(_LX_RAW) > 276 and len(base) + len(_LX_COLLAPSED) <= 255, \
            (len(base) + len(_LX_RAW), len(base) + len(_LX_COLLAPSED))
        src = Path(d) / "orig.lua"
        src.write_text('local t={3,4,5} local s=0 for i=1,#t do s=s+t[i] end print("sum="..s)\n',
                       encoding="utf-8")
        out = Path(d) / "obf.lua"
        cli = tree / "decompiler-tools" / "3-obfuscators" / "LuaXen" / "luaxen_cli.lua"
        r = subprocess.run([str(obf.LUA51), str(cli), str(src), "-o", str(out)],
                           capture_output=True, text=True, errors="replace",
                           cwd=str(cli.parent), timeout=180)
        assert r.returncode == 0, (len(base) + len(_LX_RAW), r.stderr[-500:])
        assert out.is_file() and out.stat().st_size > src.stat().st_size, r.stdout
        b = subprocess.run([str(obf.LUA51), str(out)], capture_output=True, text=True,
                           errors="replace", timeout=60)
        assert b.returncode == 0 and b.stdout == "sum=12\n", (b.returncode, b.stderr, b.stdout)


LEAKD_DIR = ROOT / "decompiler-tools" / "2-deobfuscators" / "LeakDPrometheusDeobf"
# the program this round measures the engine with: a function that concatenates a literal, a
# counted loop, an ipairs walk, a __index proxy and a pcall - all of which the vendored lift has
# to put back, and none of which it can leave behind as VM opcodes
_LEAKD_SRC = ['local function greet(name)', '  local msg = "hello " .. name', '  print(msg)',
              '  return msg', 'end', 'local total = 0', 'for i = 1, 10 do',
              '  total = total + i * 2', 'end', 'print(greet("world"), total)',
              'local t = {a = 1, b = 2}', 'print(t.a + t.b)']


def _prom_artifact(d, preset, source=None):
    """A real Prometheus file, made by this project's own obfuscator front end. `--preset` is
    upstream's spelling, so `Medium` is its Medium preset and `Strong` its Strong one (which is
    why the Strong case can come back with the runner's own 「跑不起來」 verdict: the front end
    still writes the artifact, this helper only asks for that file)."""
    src = Path(d) / "hello.lua"
    src.write_text("\n".join(_LEAKD_SRC if source is None else source) + "\n", encoding="utf-8")
    out = Path(d) / "o"
    r = subprocess.run([sys.executable, str(ROOT / "auto-obfuscate.py"), str(src),
                        "--engine", "prometheus", "--preset", preset, "--no-roundtrip",
                        "--no-desktop", "--out", str(out)],
                       capture_output=True, text=True, encoding="utf-8", errors="replace",
                       timeout=600)
    art = next(out.rglob("obfuscated.lua"), None)
    assert art is not None, (preset, r.returncode, r.stdout[-500:], r.stderr[-300:])
    return art


def _leakd_ready():
    """None when this machine can build a real Prometheus artifact and run the vendored engine
    on it, else the reason the case has to be skipped."""
    if shutil.which("node") is None:
        return "no node on this machine"
    if not (LEAKD_DIR / "restore.js").is_file():
        return "the vendored LeakD engine is not in the tree"
    obf = load_obf()
    prom = obf.BY_KEY["prometheus"]
    if not obf.exists(prom["cli"]) or not obf.exists(prom["interpreter"]):
        return "no bundled Prometheus to generate a real artifact with"
    return None


def t_the_leakd_prometheus_engine_is_registered_behind_our_delivery_gate():
    """#284. Upstream's own entry (`bin/pdeobf.js`) exits 0 after writing a one-byte file for a
    Strong artifact - measured 2026-10-13 on a 33,478 B Prometheus/Strong input, and again on the
    48,736 B second sample: `rc=0`, 1 byte, a newline. In this dispatcher every planned step reads
    the file the step before it produced, so a step that "succeeds" with an empty file also takes
    the original script away from prometheus_v2 and from the main pipeline. The package therefore
    points at our restore.js, which delivers only when upstream's own warning list is empty and the
    result re-parses with a statement in it. What `--list` prints is the only place a drag-and-drop
    user can read this engine's limits, so both measured numbers are pinned here too."""
    if shutil.which("node") is None or not (LEAKD_DIR / "restore.js").is_file():
        print("  SKIP t_the_leakd_prometheus_engine_is_registered_behind_our_delivery_gate")
        return
    m = load()
    hits = [t for t in m.discover_tools() if t.key == "leakd_prom"]
    assert len(hits) == 1, f"leakd_prom must be registered exactly once, got {len(hits)}"
    t = hits[0]
    assert t.argv[1] == str(LEAKD_DIR / "restore.js"), \
        f"the engine does not run our gated entry: {t.argv}"
    assert "{input}" in t.argv and "{output}" in t.argv, t.argv
    assert "pdeobf" not in " ".join(t.argv), \
        "upstream's entry reports success on an empty file - the dispatcher may not name it"
    assert Path(t.cwd).resolve() == LEAKD_DIR.resolve(), t.cwd
    assert t.produces == "source", t.produces
    assert t.partial_exit is None, \
        "a refused lift must not be treated as a partial success: it delivered no file"
    label = t.label
    assert "20,971" in label and "261 B" in label, \
        f"the label has to carry the measured case: {label}"
    assert "只在上游自己回報" in label, \
        f"the label has to name the gate: {label}"
    assert "拒絕" in label and "原封不動交給後面的引擎" in label, \
        f"the label has to say what a Strong file gets: {label}"


def t_a_generated_prometheus_file_runs_through_the_dispatcher_and_returns_source():
    """The end-to-end half of #284, on the real generator rather than a fixture: a Medium artifact
    goes in, the plan line names the vendored engine, and what comes out is the program again -
    the concatenated literal, the loop counter and the arithmetic are Lua text the user can read,
    not a trace. Take the registration out of discover_tools() or gate restore.js differently and
    this goes red at the [執行] line, not at the size check."""
    why = _leakd_ready()
    if why:
        print(f"  SKIP t_a_generated_prometheus_file_runs_through_the_dispatcher_and_returns_source ({why})")
        return
    with tempfile.TemporaryDirectory() as d:
        art = _prom_artifact(d, "Medium")
        before = art.read_bytes()
        out = Path(d) / "deob"
        r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(art),
                            "--order", "leakd_prom", "--no-desktop", "--out", str(out)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=600)
        assert r.returncode == 0, (r.returncode, r.stdout[-800:], r.stderr[-400:])
        assert "[執行] [1/1] Prometheus 靜態去虛擬化" in r.stdout, r.stdout[-800:]
        assert "[OK] " in r.stdout and "[總結] 1/1 成功" in r.stdout, r.stdout[-800:]
        delivered = list(out.glob("*.lua"))
        assert len(delivered) == 1, delivered
        text = delivered[0].read_text(encoding="utf-8", errors="replace")
        assert '"hello "' in text and '"world"' in text, text[:400]
        assert "loadstring" not in text and "Tamper" not in text, text[:400]
        # 2026-10-13: 20,971 B in, 261 B out - the lift really did remove the VM, and the
        # header this project writes is what the few extra bytes went to
        assert delivered[0].stat().st_size * 20 < art.stat().st_size, \
            (art.stat().st_size, delivered[0].stat().st_size)
        assert art.read_bytes() == before, "the dispatcher must not rewrite the user's input"

        # and the routing must come from the file's own shape, not from the banner this project's
        # front end prints over the artifact: strip every leading comment line and the plan still
        # leads with this engine (2026-10-13 - the row used to demand literal pair indices, which
        # is exactly what Medium/Strong rewrite into arithmetic)
        body = art.read_text(encoding="utf-8", errors="replace")
        lines = body.split("\n")
        while lines and lines[0].lstrip().startswith("--"):
            lines.pop(0)
        bare = Path(d) / "bare.lua"
        bare.write_text("\n".join(lines), encoding="utf-8")
        assert "-- Protection" not in bare.read_text(encoding="utf-8")[:200], "stripping failed"
        r2 = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(bare),
                             "--dry-run", "--no-desktop", "--out", str(Path(d) / "dryrun")],
                            capture_output=True, text=True, encoding="utf-8", errors="replace",
                            timeout=300)
        assert "[分析] 混淆器   : prometheus" in r2.stdout, r2.stdout[-800:]
        assert "[計畫] 依序嘗試 : leakd_prom -> prometheus_v2 -> main_launcher -> prometheus", \
            r2.stdout[-800:]


def t_the_leakd_gate_refuses_a_strong_artifact_that_upstream_calls_success():
    """#284, the guard proof for the engine. On a Strong artifact upstream returns 0 and writes a
    one-byte file, while our entry returns non-zero and writes nothing at all - which is the only
    reason the row in src/signatures.json can put this engine in front of prometheus_v2 and the
    main pipeline (each of those then still reads the untouched original). Both halves are measured
    in the same case, so the difference cannot come from a different file or a different day."""
    why = _leakd_ready()
    if why:
        print(f"  SKIP t_the_leakd_gate_refuses_a_strong_artifact_that_upstream_calls_success ({why})")
        return
    node = shutil.which("node")
    with tempfile.TemporaryDirectory() as d:
        art = _prom_artifact(d, "Strong")
        mine, theirs = Path(d) / "ours.lua", Path(d) / "upstream.lua"
        r = subprocess.run([node, str(LEAKD_DIR / "restore.js"), str(art), str(mine)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           cwd=str(LEAKD_DIR), timeout=300)
        assert r.returncode == 1, (r.returncode, r.stdout[-400:], r.stderr[-400:])
        assert not mine.exists(), \
            f"the gate delivered a refusal instead of nothing: {mine.stat().st_size} bytes"
        assert "unresolved lift, nothing delivered" in r.stderr, r.stderr[-400:]
        assert "warnings" in r.stderr and "lift:" in r.stderr, r.stderr[-400:]

        u = subprocess.run([node, str(LEAKD_DIR / "bin" / "pdeobf.js"), str(art),
                            "-o", str(theirs), "-q"],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           cwd=str(LEAKD_DIR), timeout=300)
        assert u.returncode == 0, (u.returncode, u.stderr[-400:])
        assert theirs.is_file(), "upstream changed shape: it no longer writes on a hollow success"
        assert theirs.stat().st_size < 64, \
            f"upstream's file is no longer the one-byte hollow result ({theirs.stat().st_size} B) - " \
            "re-measure before this row keeps this engine first"


def t_the_leakd_engine_does_not_answer_for_files_that_are_not_prometheus():
    """Rule F's other side, in the shipped tree: this engine's own detector must refuse every
    sample the package carries rather than producing something from a Luraph or Zero file. 12
    files, all 12 refused with exit 3 and nothing written (scratch/p601_corpus_scan.log)."""
    if shutil.which("node") is None or not (LEAKD_DIR / "restore.js").is_file():
        print("  SKIP t_the_leakd_engine_does_not_answer_for_files_that_are_not_prometheus")
        return
    node = shutil.which("node")
    with tempfile.TemporaryDirectory() as d:
        for sample in sorted((ROOT / "sample").glob("*.lua")):
            out = Path(d) / (sample.stem + ".out.lua")
            r = subprocess.run([node, str(LEAKD_DIR / "restore.js"), str(sample), str(out)],
                               capture_output=True, text=True, encoding="utf-8", errors="replace",
                               cwd=str(LEAKD_DIR), timeout=300)
            assert r.returncode == 3, (sample.name, r.returncode, r.stderr[-300:])
            assert not out.exists(), f"{sample.name} got a file out of a non-Prometheus refusal"
            assert "not prometheus" in r.stderr, (sample.name, r.stderr[-300:])


def t_obfuscate_preset_is_checked_before_the_tool_runs():
    """A mistyped --preset used to be handed straight to the tool, where it either failed
    in that tool's own words or (for hercules, where it becomes an unknown flag) was
    silently ignored and the run continued at a different strength than asked."""
    obf = load_obf()
    script = str(ROOT / "auto-obfuscate.py")
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "in.lua"
        src.write_text("print(1)\n", encoding="utf-8")
        for preset in ("blanced", "strong", "max"):
            r = subprocess.run([sys.executable, script, str(src), "--engine", "hercules",
                                "--preset", preset, "--no-desktop", "--out", d],
                               capture_output=True, text=True, encoding="utf-8", errors="replace")
            assert r.returncode == 2, (preset, r.returncode, r.stdout[-300:])
            assert "沒有叫" in r.stdout and "light" in r.stdout, r.stdout[-300:]
        # a real name still has to be accepted by the same parser
        r = subprocess.run([sys.executable, script, str(src), "--engine", "hercules",
                            "--preset", "light", "--no-desktop", "--out", d],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert r.returncode in (0, 3), (r.returncode, r.stdout[-400:], r.stderr[-300:])
        assert "沒有叫" not in r.stdout, r.stdout[-300:]
    # bill has no preset names at all, and that check keeps its own wording
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "in.lua"
        src.write_text("print(1)\n", encoding="utf-8")
        r = subprocess.run([sys.executable, script, str(src), "--engine", "bill",
                            "--preset", "minify", "--out", d],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert r.returncode == 2, (r.returncode, r.stdout[-300:])
        assert "bill 沒有 preset" in r.stdout, r.stdout[-300:]


def t_hercules_heavy_keeps_escape_sequences_intact():
    """Upstream Hercules built its character table from escape text ("\\009") and then
    quoted that text, so the backslash escaped a second time: a tab became the four
    characters \009 and every escaped string printed its own escape.  The symptom only
    appeared at heavy/maximum, which is why the two-line fix is pinned by running the
    real obfuscator and comparing what the delivered file prints.  Take the fix out and
    this test goes red on the [同價] verdict, exactly as the shipped gate does."""
    obf = load_obf()
    herc = obf.BY_KEY["hercules"]
    if not obf.exists(herc["cli"]) or not obf.exists(herc["interpreter"]):
        print("  SKIP t_hercules_heavy_keeps_escape_sequences_intact (no bundled Hercules/Lua 5.4)")
        return
    B, TAB = chr(92), chr(9)
    src_lines = [
        'print("A", "x' + B + 'ty")',
        'print("B", "p' + B + B + 'q")',
        'print("C", "' + B + '65' + B + '66")',
        'print("D", "日本語")',
        'print("E", "x' + B + '0y")',
        'print("F", "row' + TAB + '2' + TAB + ' tabbed")',
    ]
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "esc.lua"
        src.write_text("\n".join(src_lines) + "\n", encoding="utf-8")
        r = subprocess.run([sys.executable, str(ROOT / "auto-obfuscate.py"), str(src),
                            "--engine", "hercules", "--level", "3",
                            "--no-desktop", "--out", str(Path(d) / "o")],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        # 3 = the obfuscated file is sound but our own deobfuscator only lifts it partly;
        # 1 is what the pre-fix build produced, because the gate refused to deliver it
        assert r.returncode in (0, 3), (r.returncode, r.stdout[-500:])
        assert "不合格" not in r.stdout, r.stdout[-500:]
        assert "[同價] " in r.stdout and "逐字相同" in r.stdout, r.stdout[-600:]
        delivered = list((Path(d) / "o").rglob("obfuscated.lua"))
        assert delivered, r.stdout[-400:]
        text = delivered[0].read_text(encoding="utf-8", errors="replace")
        # the file may hold escapes, but never the *text* of one that stands for a
        # character the original printed as a byte
        assert B + B + "t" not in text.replace(B + "t", ""), "double-escaped tab is back"


def t_hercules_balanced_leaves_multi_character_escapes_alone():
    """#98: string_encoder.lua shifts every alphanumeric byte by a random Caesar offset and
    copies a backslash plus ONE character after it. That is exactly right for \\t or \\\\ and
    wrong for \\65, \\x41 or \\u{...}: the remaining characters of the escape were shifted like
    ordinary text, so the byte Lua's lexer produced was not the one the author wrote, and the
    generated decode() shifted it a second time on the way out. balanced (level 2) is the
    lowest preset that runs this module, so the shipped gate read a different stdout and
    refused to deliver the file at all (exit 1). Take the hasMultiCharEscape bypass out and
    this test goes red on that same verdict.  The last two asserts keep the fix honest: the
    escape literals are what stay verbatim, ordinary strings still get encoded."""
    obf = load_obf()
    herc = obf.BY_KEY["hercules"]
    if not obf.exists(herc["cli"]) or not obf.exists(herc["interpreter"]):
        print("  SKIP t_hercules_balanced_leaves_multi_character_escapes_alone (no bundled Hercules/Lua 5.4)")
        return
    B = chr(92)
    src_lines = [
        'print("[dec] " .. "' + B + '65' + B + '66")',
        'print("[hex] " .. "' + B + 'x41' + B + 'x42")',
        'print("[three] " .. "' + B + '126' + B + '127' + B + '128")',
        'print("[wide] " .. "' + B + 'u{1F600}")',
        'print("[zw] " .. "a' + B + 'z   b")',
        'print("[tab] " .. "x' + B + 'ty")',
        'print("[cjk] " .. "日本語")',
        'print("[plain] " .. "digits123andABC")',
    ]
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "esc.lua"
        src.write_text("\n".join(src_lines) + "\n", encoding="utf-8")
        r = subprocess.run([sys.executable, str(ROOT / "auto-obfuscate.py"), str(src),
                            "--engine", "hercules", "--level", "2",
                            "--no-desktop", "--out", str(Path(d) / "o")],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert r.returncode in (0, 3), (r.returncode, r.stdout[-700:])
        assert "不合格" not in r.stdout, r.stdout[-700:]
        assert "[同價] " in r.stdout and "逐字相同" in r.stdout, r.stdout[-700:]
        delivered = list((Path(d) / "o").rglob("obfuscated.lua"))
        assert delivered, r.stdout[-400:]
        text = delivered[0].read_text(encoding="utf-8", errors="replace")
        assert B + "u{1F600}" in text, "a multi-char escape was rewritten, not skipped"
        assert "digits123andABC" not in text, "ordinary strings stopped being encoded"
        assert "string.char" in text, "the Caesar decoder is missing"


def t_hercules_heavy_reaches_the_chars_table_with_every_escape():
    """#98 part 2: StringToExpressions walks a literal one character at a time and only knew
    the single-character escapes, so \\65 landed in the chars table as '6' and '5', \\x41 lost
    its hex digits, \\u{1F600} printed the text of its own escape, and \\z left the whitespace
    it is supposed to throw away in front of the following character. heavy (level 3) is the
    lowest preset that runs this module; before the fix the run stopped at exit 1 because the
    obfuscated file printed a different string.  Remove the \\x/\\u/\\z decoder branches (and
    only those) and this test goes red while the level-2 test above stays green - module order
    is string_encoding (30) before string_to_expressions (40), so this is the level where both
    fixes are exercised together."""
    obf = load_obf()
    herc = obf.BY_KEY["hercules"]
    if not obf.exists(herc["cli"]) or not obf.exists(herc["interpreter"]):
        print("  SKIP t_hercules_heavy_reaches_the_chars_table_with_every_escape (no bundled Hercules/Lua 5.4)")
        return
    B, TAB = chr(92), chr(9)
    src_lines = [
        'print("[dec] " .. "' + B + '65' + B + '66")',
        'print("[hex] " .. "' + B + 'x41' + B + 'x42")',
        'print("[one] " .. "' + B + '65")',
        'print("[three] " .. "' + B + '126' + B + '127' + B + '128")',
        'print("[wide] " .. "' + B + 'u{1F600}")',
        'print("[zw] " .. "a' + B + 'z     b")',
        'print("[tab] " .. "x' + B + 'ty")',
        'print("[raw] " .. "p' + TAB + 'q")',
        'print("[cjk] " .. "日本語")',
        'print("[plain] " .. "digits123andABC")',
    ]
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "esc.lua"
        src.write_text("\n".join(src_lines) + "\n", encoding="utf-8")
        r = subprocess.run([sys.executable, str(ROOT / "auto-obfuscate.py"), str(src),
                            "--engine", "hercules", "--level", "3",
                            "--no-desktop", "--out", str(Path(d) / "o")],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert r.returncode in (0, 3), (r.returncode, r.stdout[-700:])
        assert "不合格" not in r.stdout, r.stdout[-700:]
        assert "[同價] " in r.stdout and "逐字相同" in r.stdout, r.stdout[-700:]
        delivered = list((Path(d) / "o").rglob("obfuscated.lua"))
        text = delivered[0].read_text(encoding="utf-8", errors="replace")
        # this module writes one table entry per byte it needs; the four UTF-8 bytes of
        # U+1F600 (240 159 152 128) can only be there if \u{...} was decoded first, and the
        # variable holding the table is renamed by a later pass, so the keys are what to read
        for byte in (240, 159, 152, 128):
            assert "[%d]=" % byte in text, "the chars table has no byte %d - \\u{} was not decoded" % byte
        assert B + "u{1F600}" not in text, "an escape printed its own source text"
        assert "digits123andABC" not in text, "ordinary strings stopped being encoded"


def t_a_round_trip_is_not_graded_by_our_own_header():
    """#93: the restore side writes what it did at the top of every file it delivers
    (`-- engine: luaobfuscator_ferib`, `-- 混淆器: Luraph v15`, the assumed-condition detail
    lines). Re-scanning that file for a leftover shell therefore found *our own words* and
    graded a clean peel PARTIAL - the [11] round trip could never answer 實測 FULL, and a
    layered run could peel again for nothing. Only the contiguous comment block at the top
    is ignored, and only these shapes: a protector's banner inside the same block, and the
    same words after real code, still count."""
    m = load()
    ours = ("-- Devirtualization status: FULLY_RESOLVED (全部還原)\n"
            "-- engine: luaobfuscator_ferib (external; the status above only counts known "
            "unresolved markers, and Luau parsing is all this tool can confirm)\n"
            'print("hello", 3)\n')
    zh = ("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
          "-- 這次剝掉的層數: luraph_v15 > prometheus\n"
          "-- 本檔出現的 Luraph v15 巨集/屬性名稱: LPH_ENCSTR, LPH_CRASH\n"
          'print(1)\n')
    mixed = ("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
             "-- 混淆器: Luraph v15\n"
             "--   lphObf == true (assumed true)\n"
             "-- Luraph Obfuscator v15 (https://lura.ph)\n"
             'print(1)\n')
    late = 'print("hello", 3)\n-- engine: luaobfuscator_ferib (external)\n'
    marker = ("-- Protection: LuaObfuscator\n"
              "-- 本檔由美團快樂狗 [11] 混淆器產生: LuaObfuscator (LUA-Obfuscator) 2026-10-06\n"
              'print(1)\n')
    # 外部 VM 引擎交回來的報告行（碟上真實文字，scratch/p349_harvest_lines.log）：
    # 它寫著 LuaObfuscator.com，所以未遮蔽時會被讀成「還帶著 luaobfuscator」。
    vmreport = ("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
                "-- Reconstructed automatically by deobfuscate.py (LuaObfuscator.com VM)\n"
                'print(1)\n')
    # #299 收緊之後的真實形態：LPH_ 出現在註解裡的談論，行本身就點不到名，
    # 所以 own_header_lines 裡那兩條壓這一行的 shape 被量成死、移除了。
    macro = ("-- 本檔出現的 Luraph v15 巨集/屬性名稱: LPH_ENCSTR, LPH_CRASH\n"
             'print(1)\n')
    with tempfile.TemporaryDirectory() as d:
        def probe(text, name):
            p = Path(d) / (name + ".lua")
            p.write_text(text, encoding="utf-8")
            return m.detect_obfuscators(p)

        for name, text in (("ours", ours), ("vmreport", vmreport)):
            assert probe(text, name) == [], text
            # without the strip these are exactly the false positives that were reported
            assert m.detect_obfuscators_in(text), text
        assert probe(zh, "zh") == [], zh
        assert probe(macro, "macro") == [] and m.detect_obfuscators_in(macro) == [], macro
        assert probe(mixed, "mixed") == ["luraph_v15"], mixed
        assert probe(late, "late") == ["luaobfuscator"], late
        # the [11] marker is ours too, but it is what routes a bundle file to an engine
        assert probe(marker, "marker") == ["luaobfuscator"], marker


def t_bill_round_trip_reports_the_measured_verdict():
    """The user's ask is 「確保我的反編譯也可以解我的混淆」, so this is the whole path with
    the artifact that used to fail: LUA-Obfuscator level 2 on a script that prints, fed back
    through auto-decompile.py.  Before #93 the grader read the `-- engine: luaobfuscator_ferib`
    line our own pipeline added and printed 「[實測] PARTIAL: 還原後仍帶有 luaobfuscator」 with
    exit 3; the delivered file was already equivalent.  Remove the header strip and this test
    goes red on that very line.

    2026-10-16: the verdict word for this path is now PARTIAL, and it is a different sentence
    that has to stay false. The candidate the pipeline delivers for a minify-only artifact is a
    behaviour-trace fold whose own header reads `-- Devirtualization status: PARTIALLY_RESOLVED`
    while the console used to say FULL because its stdout matched. The gate that reads that
    header (auto-obfuscate.py `self_status()`) is what changed the word; #93's bug - a leftover
    shell name - is still the thing this test nails shut."""
    obf = load_obf()
    bill = obf.BY_KEY["bill"]
    if not obf.exists(bill["cli"]) or shutil.which("node") is None:
        print("  SKIP t_bill_round_trip_reports_the_measured_verdict (no bundled LUA-Obfuscator or node)")
        return
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "hello.lua"
        src.write_text('print("a", 1)\nprint("b", 2 + 1)\n', encoding="utf-8")
        r = subprocess.run([sys.executable, str(ROOT / "auto-obfuscate.py"), str(src),
                            "--engine", "bill", "--level", "2",
                            "--no-desktop", "--out", str(Path(d) / "o")],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert r.returncode in (0, 3), (r.returncode, r.stdout[-600:])
        assert "[同價] " in r.stdout and "逐字相同" in r.stdout, r.stdout[-600:]
        assert "還原後仍帶有" not in r.stdout, r.stdout[-600:]
        # 2026-11-18 (p693 三態換血): the traced candidate's own header now reads TRACE_ONLY,
        # and the gate quotes that word - the refusal category stays PARTIAL (not FULL).
        assert "[實測] PARTIAL: 這份候選的檔頭自己寫著狀態是「僅行為追蹤 (TRACE_ONLY)」" \
            in r.stdout, r.stdout[-600:]
        # the artifact itself still round-trips: same bytes out of the delivered file
        assert "8 bytes stdout 逐字相同" in r.stdout, r.stdout[-600:]


def t_the_fifth_engine_ships_the_bundle_bytes_and_presets_it_claims():
    """`zero_offline` is the user's own built bundle, so the two ways this wiring can rot are
    (a) the shipped bytes drift away from the attachment copy and (b) driver.js gains or loses
    a preset while the engine table still names the old ones. Both are checked against the
    files that actually ship, and the README has to quote the same md5 the test computes."""
    import hashlib
    obf = load_obf()
    eng = obf.BY_KEY["zero_offline"]
    folder = obf.ZERO_OFFLINE_CLI.parent
    for name in ("driver.js", "obfuscator.bundle.js", "obfuscator.html", "README.md"):
        assert (folder / name).is_file(), f"{name} is not vendored next to the driver"
    digest = hashlib.md5((folder / "obfuscator.bundle.js").read_bytes()).hexdigest()
    assert digest == "a045eea7390f56d5c22f7c672b7ae78e", \
        f"the shipped bundle is not the byte-identical copy of the attachment ({digest})"
    assert digest in (folder / "README.md").read_text(encoding="utf-8"), \
        "the provenance README does not quote the md5 it is guarding"

    driver = obf.ZERO_OFFLINE_CLI.read_text(encoding="utf-8")
    listed = re.findall(r"\b(?:const LEVELS = \{)(.*?)(?:\};)", driver, re.S)
    assert len(listed) == 1, "driver.js no longer has one LEVELS table to compare against"
    levels = dict(re.findall(r"(\d):\s*'([a-z-]+)'", listed[0]))
    assert {int(k): v for k, v in levels.items()} == eng["levels"], \
        f"driver.js levels {levels} != engine table {eng['levels']}"
    presets = set(re.findall(r"^\s*'?([a-z][a-z-]*)'?:\s*\{\s*fused:", driver, re.M))
    assert presets == set(eng["presets"]), f"driver.js presets {sorted(presets)} != {sorted(eng['presets'])}"

    # the table says which runner grades the artifact, so an engine whose own Lua 5.1 lock
    # kills the program cannot be compared under 5.1 and silently reported as broken output
    assert eng["artifact_runner"] == obf.LUAU and obf.exists(obf.LUAU), eng["artifact_runner"]
    assert eng["interpreter"] is None, "this engine ships no interpreter of its own"
    assert eng["marker"] is None, \
        "ZERO writes its own banner line, so a second marker would be a second signature to keep in sync"
    assert "__die()" in eng["note"] and "luau.exe" in eng["note"], eng["note"]
    # and the claims are measurements, not placeholders. Level 1 was FULL on 2026-10-07 and
    # is PARTIAL since 2026-10-16: the chain hands back its own behaviour trace, whose header
    # says PARTIALLY_RESOLVED, and `[實測]` now reads that line (same [同價] stdout either way)
    zero = eng["restores"]
    assert zero[1].startswith("PARTIAL") and "2026-10-07" in zero[1] and "2026-10-16" in zero[1], zero[1]
    for lvl in (2, 3, 4):
        assert zero[lvl].startswith("PARTIAL"), zero[lvl]
    assert "zero_obf" in zero[2], zero[2]
    for lvl in (3, 4):
        assert 'Instance.new("Part")' in zero[lvl] or "index nil with 'new'" in zero[lvl], zero[lvl]


def t_a_luau_only_engine_is_compared_under_luau_first():
    """`runners_for` decides what `[同價]` runs, so the ordering itself is the contract: an
    engine that declares a runner gets it first, an engine carrying its own interpreter uses
    that before the shared 5.4/5.1 pair, and a node-only engine is tried under 5.1 before 5.4.
    Drop the `artifact_runner` branch and the first assert goes red."""
    obf = load_obf()
    zero = obf.runners_for(obf.BY_KEY["zero_offline"])
    assert zero[0] == obf.LUAU, zero
    assert obf.LUA51 in zero and obf.LUA54 in zero and zero.index(obf.LUA51) < zero.index(obf.LUA54), zero
    prom = obf.runners_for(obf.BY_KEY["prometheus"])
    assert prom[0] == obf.BY_KEY["prometheus"]["interpreter"] == obf.LUA51, prom
    assert prom[1] == obf.LUA54, prom
    assert len(set(prom)) == len(obf.runners_for(obf.BY_KEY["hercules"])) == len(prom), \
        "a runner can appear twice, which would run the same interpreter for nothing"
    # a machine without the declared runner has to say so instead of grading Luau output
    # under 5.1 and reporting 「產物不合格」 for a file that is fine
    fake = dict(obf.BY_KEY["zero_offline"], artifact_runner=obf.BASE / "bin" / "no-such-luau.exe")
    obf.ENGINES[:] = [fake if e["key"] == "zero_offline" else e for e in obf.ENGINES]
    ready = {e["key"]: e for e in obf.available_engines()}
    assert ready["zero_offline"].get("missing") == str(fake["artifact_runner"]), ready["zero_offline"]


def t_zero_offline_level_1_round_trip_reports_the_measured_verdict():
    """The measured L1 claim in `--list` is only allowed to be printed while this run keeps
    coming back with the same bytes out of the restored file: obfuscate with the vendored
    bundle, point auto-decompile.py at the artifact, and compare stdout.

    2026-10-16: this path used to be allowed to call itself FULL on a candidate whose own
    header said UNRESOLVED. It now reports the pipeline's status word, so the verdict this
    test pins is PARTIAL with the header reason - and the two things that would be real
    regressions stay pinned: the artifact's banner must still be there for the detector, and
    the shell must not be reported as leftover (`仍帶有 zero_obf` is what level 2 measures)."""
    obf = load_obf()
    if not obf.exists(obf.ZERO_OFFLINE_CLI) or shutil.which("node") is None or not obf.exists(obf.LUAU):
        print("  SKIP t_zero_offline_level_1_round_trip_reports_the_measured_verdict (no vendored bundle, node or luau)")
        return
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "probe.lua"
        src.write_text('local n = {"a", "b"}\nprint("PROBE", #n, n[1] .. n[2])\n', encoding="utf-8")
        r = subprocess.run([sys.executable, str(ROOT / "auto-obfuscate.py"), str(src),
                            "--engine", "zero_offline", "--level", "1",
                            "--no-desktop", "--out", str(Path(d) / "o")],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=900)
        assert r.returncode in (0, 3), (r.returncode, r.stdout[-700:])
        assert "[同價] " in r.stdout and "逐字相同" in r.stdout, r.stdout[-700:]
        assert "仍帶有 zero_obf" not in r.stdout, r.stdout[-700:]
        assert "[實測] PARTIAL: 這份候選的檔頭自己寫著狀態是" in r.stdout, r.stdout[-700:]
        delivered = sorted((Path(d) / "o").glob("*/probe/obfuscated.lua"))
        assert len(delivered) == 1, r.stdout[-700:]
        assert "ZERO Obfuscator" in delivered[0].read_text(encoding="utf-8", errors="ignore"), \
            "the artifact does not carry the banner our detector reads"


def t_run_never_leaves_a_child_waiting_on_an_invisible_keypress():
    """A console stdin makes the launcher add `deobx.js --pause`; captured stdout hid
    that prompt, so a drag-and-drop run waited forever on a key nobody could see."""
    m = load()
    calls = []

    class _R:
        # subprocess.run is called in bytes mode now (no text=/encoding=), so the child's
        # pipe arrives as raw bytes and is delivered as those exact bytes - #187.
        returncode, stdout, stderr = 0, b"[AUTO] step done\n", b""

    def fake_run(argv, **kw):
        calls.append({"argv": argv, **kw})
        return _R()

    real_capped, real_subprocess = m.capped_external_run, m.subprocess
    sentinel = object()

    class _FakeSubprocess:
        run = staticmethod(fake_run)
        PIPE = sentinel
        TimeoutExpired = real_subprocess.TimeoutExpired

    m.subprocess = _FakeSubprocess()
    m.capped_external_run = fake_run
    try:
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "a.lua"
            src.write_text("x", encoding="utf-8")
            own = m.Tool("main_launcher", "主管線", ["node", "l", "{input}"], mode="own")
            assert m.run(own, src, Path(d) / "a.out.lua", False) is True
            pipe = m.Tool("unluau", "exe", ["run", "{input}", "{output}"], mode="stdout")
            assert m.run(pipe, src, Path(d) / "b.out.lua", False) is True
            assert (Path(d) / "b.out.lua").read_bytes() == b"[AUTO] step done\n"
    finally:
        m.subprocess = real_subprocess
        m.capped_external_run = real_capped

    own_call, pipe_call = calls
    # live: stdout must reach the console, so capture_output may not be set at all
    # (and neither may stdout=PIPE); stderr stays captured to quote on a failure.
    assert "capture_output" not in own_call and own_call.get("stdout") is None, own_call
    assert own_call["stderr"] is sentinel, own_call            # errors still reported on failure
    assert own_call["env"]["DEOB_NOPAUSE"] == "1", own_call["env"]
    # quiet: stdout IS the payload, so both pipes come from capture_output alone.
    # Passing an extra stderr= here alongside capture_output=True is a ValueError
    # before the child starts, which is how every file/stdout tool used to die.
    assert pipe_call["capture_output"] is True, pipe_call
    assert "stderr" not in pipe_call and "stdout" not in pipe_call, pipe_call
    assert pipe_call["env"]["DEOB_NOPAUSE"] == "1", pipe_call["env"]

    js = (m.BASE / "auto_tool_launcher.js").read_text(encoding="utf-8")
    assert "process.env.DEOB_NOPAUSE" in js, "launcher ignores the no-pause flag"


def t_run_really_starts_a_child_in_every_mode():
    """The contract above was written against a stubbed subprocess.run, and the stub
    accepted any keyword combination: the real call raised ValueError for file and
    stdout tools before a single byte was produced. This test runs a real child."""
    m = load()
    script = (
        "import sys\n"
        "mode, out = sys.argv[1], sys.argv[2]\n"
        "print('-- restored\\nlocal a = 1')\n"
        "sys.stderr.write('child noise\\n')\n"
        "if mode == 'file':\n"
        "    open(out, 'w', encoding='utf-8').write('-- restored by the tool\\n')\n"
        "if mode == 'fail':\n"
        "    sys.exit(7)\n"
    )
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "a.lua"
        src.write_text("x", encoding="utf-8")
        for mode in ("stdout", "file", "own", "fail"):
            out = Path(d) / f"{mode}.out.lua"
            tool = m.Tool(f"t_{mode}", mode,
                          [sys.executable, "-c", script, mode, str(out)],
                          cwd=d, mode="own" if mode in ("own", "fail") else mode,
                          timeout=120)
            want_ok = mode != "fail"
            assert m.run(tool, src, out, False) is want_ok, mode
            if mode == "stdout":
                assert "-- restored" in out.read_text(encoding="utf-8"), mode
            if mode == "file":
                assert "by the tool" in out.read_text(encoding="utf-8"), mode


def t_a_stdout_tool_delivers_its_bytes_without_rewriting_them():
    """#187: a stdout tool's pipe IS the delivered file. Capturing it with
    text=True/encoding="utf-8"/errors="replace" turned every byte that is not valid UTF-8
    (a raw 0xE9 inside a string constant is routine in an obfuscated script) into U+FFFD,
    and the read+write newline translation rewrote the engine's own line endings - while the
    capture still exited 0, so a corrupt file was delivered and every guard read success.
    A real decompiler writing its decompiled source is the same shape, so this drives a real
    child writing bytes to its own stdout buffer and demands the delivered file be byte-equal."""
    m = load()
    payload = b'local s = "\xe9\x80\xff\xa0"\nreturn s\n'
    script = ("import sys\n"
              "sys.stdout.buffer.write(%r)\n"
              "sys.stdout.buffer.flush()\n" % payload)
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "a.lua"
        src.write_text("x", encoding="utf-8")
        out = Path(d) / "a.out.lua"
        tool = m.Tool("t_stdout_bytes", "raw writer",
                      [sys.executable, "-c", script], cwd=d, mode="stdout", timeout=120)
        assert m.run(tool, src, out, False) is True
        delivered = out.read_bytes()
        assert delivered == payload, (delivered, payload)
        assert b"\xef\xbf\xbd" not in delivered, "U+FFFD replacement reached the delivered file"


def t_run_rejects_a_zero_byte_file_from_a_tool():
    """Unluau exits 0 and writes an empty file when the input is not Luau bytecode. An
    empty result must not be allowed to win the comparison and get delivered."""
    m = load()
    script = ("import sys\n"
              "open(sys.argv[1], 'w', encoding='utf-8').close()\n")
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "a.luac"
        src.write_bytes(b"\x1bLua5.1")
        out = Path(d) / "empty.out.lua"
        tool = m.Tool("t_empty", "writes nothing", [sys.executable, "-c", script, str(out)],
                      cwd=d, mode="file", timeout=120)
        assert m.run(tool, src, out, False) is False, "a 0-byte output was counted as a result"
        assert out.exists(), "run() should leave the empty file for inspection, not delete it"


def t_the_stop_reason_reaches_the_console():
    """A live tool's stderr is captured rather than printed, so the sandbox's own
    'run status: stopped in an endless loop' - the one fact that says how much of the
    script is missing - never reached the window. The user saw '部分還原' and nothing else."""
    import contextlib
    import io
    m = load()
    script = (
        "import sys\n"
        "sys.stderr.write('[*] run status: stopped in an endless loop (truncated)\\n')\n"
        "open(sys.argv[1], 'w', encoding='utf-8').write("
        "'-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\\n'\n"
        "'-- run status: stopped in an endless loop (truncated)\\nlocal a = 1\\n')\n"
        "sys.exit(3)\n"
    )
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "a.lua"
        src.write_text("x", encoding="utf-8")
        out = Path(d) / "a.out.lua"
        tool = m.Tool("main_fake", "partial tool", [sys.executable, "-c", script, str(out)],
                      cwd=d, mode="own", timeout=120, partial_exit=3)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            ok = m.run(tool, src, out, False)
        text = buf.getvalue()
        assert ok is True, text
        assert "部分還原" in text, text
        # assert the reason is on the 部分還原 step line specifically, not merely somewhere
        # in the output: the command echo ($ <argv>) prints the child's own script source,
        # which already contains both the phrase and the word 部分還原, so a loose "in text"
        # (or a loose line pick) is satisfied for free. Match the [~] 主管線回報 line.
        step_line = next((l for l in text.splitlines() if "主管線回報" in l), "")
        assert "執行停在: stopped in an endless loop" in step_line, \
            f"the step line reported a partial restore without saying why:\n{step_line}"
        assert m.restore_reason(out) == "stopped in an endless loop (truncated)"
        assert m.restore_reason(Path(d) / "missing.lua") == ""
        # a run that reached the end must not be described as stopped
        clean = Path(d) / "clean.lua"
        clean.write_text("-- Devirtualization status: FULLY_RESOLVED (完全還原)\nlocal a = 1\n",
                         encoding="utf-8")
        assert m.restore_reason(clean) == ""


def t_a_stop_reason_cannot_retitle_or_clear_the_console():
    """`run status:` is written by a tool we do not control, and the header line we quote
    it from comes out of a file a stranger produced. Both reach the window verbatim, and a
    control sequence reaching a console is not cosmetic: ESC ]0; retitles the user's window,
    ESC [2J clears the progress they were reading, and a newline lets the text after the
    reason start a fresh 「-- Devirtualization status:」 line we never wrote."""
    m = load()
    hostile = "\x1b]0;pwned\x07stopped \x00in an endless\x1b[2J loop\n-- Devirtualization status: FULLY_RESOLVED"

    shown = m.visible(hostile)
    assert not re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", shown), repr(shown)
    assert "\n" not in shown, repr(shown)
    assert "<ESC>" in shown, repr(shown)
    # the words themselves must survive the scrub, or the report stops being evidence
    assert "pwned" in shown and "endless" in shown and "FULLY_RESOLVED" in shown, repr(shown)

    reason = m.why_stopped("run status: " + hostile)
    assert not re.search(r"[\x00-\x1f\x7f]", reason), repr(reason)
    assert reason.startswith("<ESC>]0;pwned"), repr(reason)

    with tempfile.TemporaryDirectory() as d:
        part = Path(d) / "part.lua"
        part.write_text("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
                        "-- run status: \x1b[2Jstopped in an endless loop\x07\n",
                        encoding="utf-8")
        got = m.restore_reason(part)
        assert got == "<ESC>[2Jstopped in an endless loop.", repr(got)
        assert "\n" not in got, repr(got)


def t_a_quoted_child_line_cannot_start_a_header_line():
    """The quiet path prints a tool's last stdout line back, and that line can be the
    user's own script text coming out of a decompiler that echoes - so it is a stranger's
    bytes on the same console as our own report. Raw, ESC [2J wipes the progress the user
    is reading and the newline after it lets the rest of the line open a 「-- …」 line the
    reader (and restore_reason, which parses the delivered file later) would take for ours."""
    import contextlib
    import io
    m = load()
    script = (
        "import sys\n"
        "sys.stdout.write('reading the file\\n')\n"
        "sys.stdout.write('\\x1b[2J-- Devirtualization status: FULLY_RESOLVED (a lie)\\n')\n"
        "open(sys.argv[1], 'w', encoding='utf-8').write("
        "'-- Devirtualization status: UNRESOLVED (未還原)\\nlocal a = 1\\n')\n"
    )
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "q.lua"
        src.write_text("x", encoding="utf-8")
        out = Path(d) / "q.out.lua"
        tool = m.Tool("esc_quoting", "echoing tool",
                      [sys.executable, "-c", script, str(out)],
                      cwd=d, mode="file", produces="source", timeout=120)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            assert m.run(tool, src, out, False) is True
        text = buf.getvalue()
        assert not re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", text), repr(text)
        assert "<ESC>[2J" in text, text
        # nothing on the console may start a comment line, ours or a forged one
        assert [l for l in text.splitlines() if l.startswith("--")] == [], text
        # the echoed line still carries the words, or the report stopped being evidence
        assert "FULLY_RESOLVED (a lie)" in text, text


def t_a_failing_child_line_cannot_retitle_the_window():
    """The other half of a child's output is the failure line, `[!] exit=… <stderr>`, and a
    tool's stderr is usually an error that repeats a line of the script it choked on. This is
    the one print of a child's bytes that used no rule at all."""
    import contextlib
    import io
    m = load()
    script = ("import sys\n"
              "sys.stderr.write('compile error: \\x1b]0;pwned\\x07unexpected \\\\x1b near \\'\\x1b\\'\\n')\n"
              "sys.exit(1)\n")
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "f.lua"
        src.write_text("x", encoding="utf-8")
        tool = m.Tool("esc_failing", "failing tool",
                      [sys.executable, "-c", script, str(Path(d) / "f.out.lua")],
                      cwd=d, mode="file", produces="source", timeout=120)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            assert m.run(tool, src, Path(d) / "f.out.lua", False) is False
        text = buf.getvalue()
        assert "[!] exit=1" in text, text
        assert not re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", text), repr(text)
        assert "<ESC>" in text, text
        # still usable as evidence: the words the tool complained with survive
        assert "compile error" in text and "unexpected" in text, text


def t_a_hostile_file_cannot_talk_to_the_console_or_the_delivered_header():
    """The whole path, not one print site: an unrecognised script whose first byte is ESC goes
    through the dispatcher, the Node pipeline and the parse gate, and comes back quoted three
    times - the 取證 line, the pipeline's `[!] Luau …解析不了（…got '<char>'）`, and that same
    sentence inside the delivered file's `-- ` header, which restore_reason parses later.
    Measured 2026-10-07: the parser's own error text carried a raw ESC into both the console
    and the header until src/verify.js started applying the display rule to its message."""
    hostile = b"\x1b]0;retitle me\x07\x00nothing of ours here\nprint(1)\n"
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "hostile.lua"
        src.write_bytes(hostile)
        out = Path(d) / "out"
        r = subprocess.run(
            [sys.executable, str(ROOT / "auto-decompile.py"), str(src),
             "--out", str(out), "--no-desktop", "--no-provision", "--no-original"],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            cwd=str(ROOT), env={**os.environ, "DEOB_DESKTOP": "0", "PYTHONUNBUFFERED": "1"},
            timeout=600)
        text = (r.stdout or "") + (r.stderr or "")
        bad = re.findall(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", text)
        assert not bad, f"{len(bad)} raw control byte(s) reached the console: {[hex(ord(b)) for b in bad[:5]]}"
        assert "<ESC>" in text, text[-1500:]
        assert "print(1)" in text, "quoting stopped being readable"
        assert r.returncode in (0, 3), text[-1500:]
        delivered = [p for p in Path(d).rglob("hostile*.lua") if p != src]
        assert delivered, text[-2000:]
        for p in delivered:
            head_lines = [l for l in p.read_text(encoding="utf-8", errors="replace").splitlines()
                          if l.startswith("--")]
            for line in head_lines:
                assert not re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", line), \
                    f"{p.name} header line carries a control byte: {line!r}"
            assert any(l.startswith("-- Devirtualization status") for l in head_lines), \
                f"{p.name} arrived without its status header"


def t_the_obfuscator_failure_line_cannot_retitle_the_window():
    """`[混淆] 失敗 (離開碼 …): <tail>` quotes an engine's stderr, which is a Lua error
    quoting a line of the script being packed - someone else's bytes again, on the same
    console as every other line of this run."""
    obf = load_obf()
    shown = obf.tail("first progress\n\x1b]0;pwned\x07boom\x00\x1b[2J")
    assert shown == "first progress / <ESC>]0;pwned.boom.<ESC>[2J", repr(shown)
    assert not re.search(r"[\x00-\x1f\x7f]", shown), repr(shown)
    assert obf.tail("a\nb\n") == "a / b", repr(obf.tail("a\nb\n"))


def t_run_flushes_its_own_header_before_the_child_talks():
    """A live tool shares the console, so our own lines have to leave the buffer first
    or the window shows the child output while its header is still missing."""
    m = load()
    real_subprocess = m.subprocess
    real_capped = m.capped_external_run

    class _Res:
        returncode = 0
        stdout = ""
        stderr = ""

    def fake_run(argv, **kw):
        os.write(1, b"CHILD PROGRESS\n")
        return _Res()

    class _FakeSubprocess:
        run = staticmethod(fake_run)
        PIPE = real_subprocess.PIPE
        TimeoutExpired = real_subprocess.TimeoutExpired

    m.subprocess = _FakeSubprocess()
    m.capped_external_run = fake_run
    read_fd, write_fd = os.pipe()
    saved = os.dup(1)
    sys.stdout.flush()   # else another test's buffered text lands in our pipe first
    os.dup2(write_fd, 1)
    try:
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "a.lua"
            src.write_text("x", encoding="utf-8")
            own = m.Tool("main_launcher", "主管線", ["node", "l", "{input}"], mode="own")
            assert m.run(own, src, Path(d) / "a.out.lua", False) is True
    finally:
        os.dup2(saved, 1)
        os.close(saved)
        os.close(write_fd)
        m.subprocess = real_subprocess
        m.capped_external_run = real_capped
    chunks = []
    while True:
        c = os.read(read_fd, 65536)
        if not c:
            break
        chunks.append(c)
    os.close(read_fd)
    data = b"".join(chunks).decode("utf-8", "replace")
    head = data.find("[執行] 主管線")
    assert head >= 0, repr(data)
    mine = data[head:]
    order = [mine.find("       $ "), mine.find("CHILD PROGRESS"), mine.find("這一步花了")]
    assert min(order) >= 0, repr(mine)
    assert order == sorted(order), repr(mine)


def t_clean_input_strips_the_quotes_windows_pastes():
    """Explorer's "Copy as path" wraps the value in quotes; Path() then never finds it."""
    m = load()
    assert m.clean_input('"C:\\Users\\u\\Downloads\\message (6).lua"') == "C:\\Users\\u\\Downloads\\message (6).lua"
    assert m.clean_input("  C:\\a\\b.lua  ") == "C:\\a\\b.lua"
    assert m.clean_input("C:\\a\\b.lua") == "C:\\a\\b.lua"
    assert m.clean_input('""') == ""
    assert m.clean_input("") == ""


def t_main_restores_a_quoted_pasted_path():
    """The [1] prompt hands the dispatcher a quoted path; it must still resolve."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        src = Path(d) / "message (6).lua"
        src.write_bytes(b"-- LPH_ENCSTR x = 1\n")
        _fake_success_run(m)
        rc, text = _run_main(m, [f'"{src}"', "--out", str(Path(d) / "out"),
                                 "--desktop-dir", str(Path(d) / "desk")])
        assert rc == 0, text
        assert "檔案不存在" not in text, text
        assert (Path(d) / "desk" / "message (6)_反混淆.lua").is_file(), text


def t_start_bat_stays_parseable_by_cmd():
    """cmd tracks quote parity across a line and chokes on a bare-LF batch file, so
    both invariants are part of the contract, not cosmetics."""
    m = load()
    for name in ("START.bat", "auto-decompile.bat"):
        raw = (m.BASE / name).read_bytes()
        assert b"\r\n" in raw, f"{name} must stay CRLF or cmd misreads it"
        assert raw.count(b"\n") == raw.count(b"\r\n"), f"{name} gained a bare-LF line"
        for i, line in enumerate(raw.decode("utf-8").split("\r\n"), 1):
            # `set "V=%V:"=%"` is cmd's valid quote-removal substitution; its
            # substitution quote is syntax, not an unmatched string delimiter.
            parity_line = line.replace(':"=%', '').replace(':"=!', '')
            assert parity_line.count('"') % 2 == 0, (name, i, line)
            # a bare > in an echo is a redirect, and Chinese text makes it easy to miss
            if line.strip().startswith("echo"):
                assert ">" not in line.replace(">nul", "").replace("2>nul", ""), (name, i, line)


def t_naming_a_shell_has_to_be_proved_by_the_file():
    """#63: a protector that writes about itself should be named whatever we call it, so
    the log can say which engine is missing. But the name is a claim about the user's file,
    so the verb form only counts with a version, a [bracket] or a URL right behind it:
    '-- created by Alice' and 'protected by mutexes' are ordinary comments."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        def probe(text):
            p = Path(d) / f"{abs(hash(text))}.lua"
            p.write_text(text, encoding="utf-8")
            return m.detect_obfuscators(p)

        assert probe("-- protected using CoolShield v2.1\nlocal a = 1\n") == ["shell:coolshield"]
        assert probe("-- obfuscated by NightPack [https://np.gg]\nlocal a = 1\n") == ["shell:nightpack"]
        assert probe("-- Packer: VoidVault\nlocal a = 1\n") == ["shell:voidvault"]
        assert probe("-- this build was made by ScriptForge 3 [https://sf.example]\nreturn 1\n") \
            == ["shell:scriptforge"]
        for prose in (
                "-- created by Alice\nlocal a = 1\n",
                "-- written by foo, all rights reserved\nlocal a = 1\n",
                "for _, h in ipairs(handles) do end -- every handle is protected by mutexes\n",
                "-- generated by emmylua and nothing else\nlocal a = 1\n"):
            assert probe(prose) == [], prose


def t_an_unrecognised_file_shows_its_own_bytes_instead_of_a_guess():
    """未辨識 is a fact about our rule table, not about the file. The run has to hand back
    the evidence (the opening characters, where a protector writes its own name) so the
    next report can be a rule, and must not invent a shell name."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        src = Path(d) / "mystery.lua"
        src.write_text("-- VeiledBuild 2026-04-01 packing this up\nlocal a = 1\n", encoding="utf-8")
        desk = Path(d) / "desk"
        _fake_success_run(m)
        rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"),
                                 "--desktop-dir", str(desk)])
        assert rc == 0, text
        assert "[取證] 開頭     : -- VeiledBuild 2026-04-01" in text, text
        assert "貼回來就能加一條規則" in text and "我不會猜一個上去" in text, text
        assert "shell:" not in text, text
        # the console escape must be spelled out, not flattened: `\x1bLua` is the real
        # 位元組碼 header and a dot would hide the one fact worth pasting back. The other
        # control bytes have no meaning to a human, so they become dots.
        blob = Path(d) / "bin.lua"
        blob.write_bytes(b"\x1bLua54\x00\x01\x02tail")
        assert m.file_evidence(blob) == "<ESC>Lua54...tail", m.file_evidence(blob)


def t_native_bytecode_decompilers_come_from_the_bundle_and_go_first():
    """Ironbrew hands on Lua 5.1 bytecode, and Java unluac stops at 'Register r1 is out
    of range' on exactly those bytes while the bundled unluac-rs turns them into source.
    That only reaches the user if the native engine is discovered from the bundle (no
    PATH, no Java, no env var) and queued before unluac. A tool that is genuinely not on
    disk must drop out of the plan instead of becoming a step that always fails."""
    m = load()
    bc = m.BASE / "decompiler-tools" / "1-bytecode-decompilers"
    sfx = m.platform_candidates()[1]
    tools = m.discover_tools()
    keys = [t.key for t in tools]
    subs = {"unluac_rs": bc / "unluac-rs" / "bin" / ("unluac-cli" + sfx),
            "clua_decompiler": bc / "LuaDecompiler" / "bin" / ("cLuaDecompiler" + sfx),
            "luau_dec": bc / "luau-decompiler" / "bin" / ("luau-decompiler" + sfx)}
    for name, sub in subs.items():
        present = sub.is_file()
        assert (name in keys) == present, (name, present, keys)
        if not present:
            continue
        tool = next(t for t in tools if t.key == name)
        assert Path(tool.argv[0]).is_file(), tool.argv
    if "unluac_rs" in keys:
        order = [t.key for t in m.pick(tools, "lua_bytecode", [])]
        assert order[0] == "unluac_rs", order
        assert "clua_decompiler" in order, order
        # Java unluac is only in the plan when its jar is on disk (the shipped tree excludes
        # _downloaded/), so the relative order is asserted when it is there and the fact that
        # the natives come first is asserted either way.
        if "unluac" in order:
            assert order.index("clua_decompiler") < order.index("unluac"), order
        else:
            assert order.index("clua_decompiler") < order.index("main_launcher"), order


def t_pick_follows_the_table_and_the_caller_can_overrule_it():
    """#65: the sequence is data (src/signatures.json -> tool_order). Editing the table has
    to change the plan, otherwise the table is decoration and pick() still hides branches."""
    m = load()
    keys_in = ("unluau", "luau_dec", "moonsec", "unluac", "main_launcher", "ferib_deobf")
    tools = [_tool(m, k) for k in keys_in]

    fwd = [t.key for t in m.pick(tools, "luau_bytecode", ["moonsec", "luraph_v15"])]
    rev = [t.key for t in m.pick(tools, "luau_bytecode", ["luraph_v15", "moonsec"])]
    assert fwd[:1] == ["unluau"], fwd
    assert fwd != rev, (fwd, rev)
    assert fwd.index("moonsec") < fwd.index("main_launcher"), fwd
    assert rev.index("main_launcher") < rev.index("moonsec"), rev
    assert len(set(fwd)) == len(fwd), fwd

    # nothing detected and no kind entry -> the default row, bytecode still gets a source pass
    plain = [t.key for t in m.pick(tools, "lua_source", [])]
    assert plain == ["main_launcher"], plain

    # data-driven: change the table, the plan changes with it
    saved = m.SIG["tool_order"]["by_kind"]["luau_bytecode"]
    try:
        m.SIG["tool_order"]["by_kind"]["luau_bytecode"] = ["luau_dec", "unluau"]
        assert m.pick(tools, "luau_bytecode", [])[0].key == "luau_dec"
    finally:
        m.SIG["tool_order"]["by_kind"]["luau_bytecode"] = saved

    # an explicit order replaces the whole table
    assert [t.key for t in m.pick(tools, "luau_bytecode", ["luraph_v15"],
                                  ["ferib_deobf", "unluau"])] == ["ferib_deobf", "unluau"]
    import io
    import contextlib
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        got = [t.key for t in m.pick([tools[0]], "lua_source", [], ["ghost_tool", "unluau"])]
    assert got == ["unluau"], got
    assert "[順序] 點名的工具本機沒有，跳過: ghost_tool" in buf.getvalue(), buf.getvalue()


def t_the_order_flag_is_checked_before_the_run_starts():
    """A key nobody knows is a typo, and the only way a typo shows up later is a tool
    silently missing from the plan - so it is refused here, out loud."""
    m = load()
    known = set(m.KNOWN_TOOL_KEYS)
    assert {"main_launcher", "unluau", "moonsec"} <= known, sorted(known)[:8]
    extra = known | {"unluac"}
    assert m.parse_order("unluac,main_launcher", extra) == ["unluac", "main_launcher"]
    assert m.parse_order("unluac； main_launcher、unluau", extra) == \
        ["unluac", "main_launcher", "unluau"]
    for bad, why in (("", "empty"), ("   ", "blank"), ("unluac,unluac", "dupe"),
                     ("nosuchtool", "typo"), ("unluac,nosuch", "second typo")):
        try:
            m.parse_order(bad, extra)
        except SystemExit as e:
            assert "--order" in str(e), (why, e)
        else:
            raise AssertionError(f"{why} was accepted: {bad!r}")

    # DEOB_ORDER works without the flag, and the flag wins
    old = m.os.environ.get("DEOB_ORDER")
    try:
        m.os.environ["DEOB_ORDER"] = "unluac,main_launcher"
        ns = types.SimpleNamespace(order=None)
        assert m.order_override(ns, [_tool(m, "unluac")]) == ["unluac", "main_launcher"]
        ns.order = "main_launcher"
        assert m.order_override(ns, []) == ["main_launcher"]
        # a tool that exists only on this machine is still a legal name
        ns.order = None
        assert m.order_override(ns, [m.Tool("weird", "weird", ["x"], produces="source")]) \
            == ["unluac", "main_launcher"]
    finally:
        if old is None:
            m.os.environ.pop("DEOB_ORDER", None)
        else:
            m.os.environ["DEOB_ORDER"] = old


def t_the_caps_live_in_the_table_and_the_trim_is_announced():
    """#69: raising a cap is an edit to signatures.json, not to code - and trimming a
    listing still has to say so, or a partial fetch reads as a complete one."""
    m = load()
    assert m.MAX_REPO_FILES == int(m.SIG["limits"]["max_repo_files"]), m.MAX_REPO_FILES
    assert m.MAX_BATCH == int(m.SIG["limits"]["max_batch"]), m.MAX_BATCH
    assert m.MAX_REPO_FILES > 50, "the cap is still the one that cut repos short"
    src = (m.BASE / "auto-decompile.py").read_text(encoding="utf-8")
    assert "一次最多抓 {MAX_REPO_FILES}" in src and "請改用資料夾連結分批" in src, src
    assert "MAX_REPO_FILES = int(SIG" in src and "MAX_BATCH = int(SIG" in src, src


def t_watch_keep_inbox_leaves_the_original_and_remembers_it():
    """#66: processed/ is how the loop avoids re-running a file, but it is still the user's
    file being moved. --keep-inbox leaves it in place and identifies it by [size, mtime]."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        inbox = Path(d) / "inbox"
        inbox.mkdir()
        desk = Path(d) / "desk"
        dropped = inbox / "Dropped.lua"
        dropped.write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        before = dropped.read_bytes()
        _fake_success_run(m)
        rc, text = _run_main(m, ["--watch", str(inbox), "--once", "--keep-inbox",
                                 "--out", str(Path(d) / "out"), "--desktop-dir", str(desk)])
        assert rc == 0, text
        assert (desk / "Dropped_反混淆.lua").is_file(), text
        assert dropped.is_file(), "keep mode must not move the user's file"
        assert dropped.read_bytes() == before, "keep mode must not rewrite it either"
        assert not (inbox / "processed").exists(), list(inbox.rglob("*"))
        assert "原件留在原位" in text, text
        ledger = inbox / m.LEDGER_NAME
        assert ledger.is_file(), list(inbox.iterdir())
        rec = __import__("json").loads(ledger.read_text(encoding="utf-8"))
        assert list(rec) == ["Dropped.lua"] and len(rec["Dropped.lua"]) == 2, rec

        # a restart reloads the ledger, so the same file is not run a second time
        rc2, text2 = _run_main(m, ["--watch", str(inbox), "--once", "--keep-inbox",
                                   "--out", str(Path(d) / "out"), "--desktop-dir", str(desk)])
        assert rc2 == 0 and "本次處理 0 個" in text2, text2
        # editing it (new size) queues it again; a torn ledger costs a repeat, never a file
        dropped.write_text("local LPH_ENCSTR = 1 -- edited\n", encoding="utf-8")
        rc3, text3 = _run_main(m, ["--watch", str(inbox), "--once", "--keep-inbox",
                                   "--out", str(Path(d) / "out"), "--desktop-dir", str(desk)])
        assert "本次處理 1 個" in text3, text3
        ledger.write_text("{ not json", encoding="utf-8")
        assert m.ledger_load(inbox) == {}, m.ledger_load(inbox)
        rc4, text4 = _run_main(m, ["--watch", str(inbox), "--once", "--keep-inbox",
                                   "--out", str(Path(d) / "out"), "--desktop-dir", str(desk)])
        assert "本次處理 1 個" in text4, text4

        # the environment switch is the same door, for a scheduled run that cannot answer
        # a prompt: DEOB_WATCH_MOVE=0 keeps in place without the flag.
        old = m.os.environ.get("DEOB_WATCH_MOVE")
        try:
            m.os.environ["DEOB_WATCH_MOVE"] = "0"
            other = Path(d) / "other"
            other.mkdir()
            (other / "Env.lua").write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
            rc5, text5 = _run_main(m, ["--watch", str(other), "--once",
                                       "--out", str(Path(d) / "out"), "--desktop-dir", str(desk)])
            assert rc5 == 0 and (other / "Env.lua").is_file(), text5
        finally:
            if old is None:
                m.os.environ.pop("DEOB_WATCH_MOVE", None)
            else:
                m.os.environ["DEOB_WATCH_MOVE"] = old


def t_the_run_says_what_the_script_will_be_capped_at():
    """#67: the caps are put on the child by core/sandbox.py, so nothing on the console ever
    proved they were there - a limit nobody can see reads the same as no limit. A plan that
    runs the built-in tracer has to state them; a plan of only external decompilers must not
    claim a sandbox it never uses."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        src = Path(d) / "MyScript.lua"
        src.write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        old = m.os.environ.get("DEOB_SANDBOX_MEM_MB")
        m.os.environ["DEOB_SANDBOX_MEM_MB"] = "1234"
        try:
            def plan(key):
                _fake_success_run(m, key)
                return _run_main(m, [str(src), "--out", str(Path(d) / f"out_{key}"),
                                     "--no-desktop"])
            rc, text = plan("main_launcher")
            assert rc == 0, text
            assert "[分析] 腳本沙盒 : 1234 MB per process" in text, text
            assert "processes per run" in text, text
            rc, text = plan("unluac")
            assert rc == 0, text
            assert "腳本沙盒" not in text, text
            # the wording comes out of core/sandbox.py, not a second copy of the numbers
            own = Path(__file__).resolve().parent.parent / "auto-decompile.py"
            assert "MB per process" not in own.read_text(encoding="utf-8"), \
                "the dispatcher carries its own copy of the caps wording"
            assert m.sandbox_caps(["main_deobx"]).startswith("1234 MB"), \
                m.sandbox_caps(["main_deobx"])
        finally:
            if old is None:
                m.os.environ.pop("DEOB_SANDBOX_MEM_MB", None)
            else:
                m.os.environ["DEOB_SANDBOX_MEM_MB"] = old


def t_a_tools_own_output_folder_is_not_where_the_run_promised():
    """The built-in pipeline writes next to the file it was given, so `[輸出] <dir>` named a
    folder the winning result was never in - and `output/` is the folder the .bat opens after
    a run. The winner has to be copied into the promised folder: additively (the tool's own
    file stays), and never over a different result that happens to share the name."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        src = Path(d) / "MyScript.lua"
        src.write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        out_dir = Path(d) / "out"

        def fake(tool, s, out, dry, **kw):
            own = s.parent / "deob_output"
            own.mkdir(exist_ok=True)
            (own / f"{s.stem}.out.lua").write_text("-- lifted by the pipeline\n", encoding="utf-8")
            return True

        m.run = fake
        m.discover_tools = lambda: [m.Tool("main_launcher", "fake own tool", ["x", "{input}"], mode="own")]
        m.pick = lambda tools, kind, obfs, order=None: tools
        rc, text = _run_main(m, [str(src), "--out", str(out_dir), "--no-desktop"])
        assert rc == 0, text
        delivered = out_dir / "MyScript.out.lua"
        assert delivered.is_file(), text + str(sorted(p.name for p in out_dir.iterdir()))
        assert "-- lifted by the pipeline" in delivered.read_text(encoding="utf-8")
        assert f"[輸出目錄] {delivered}" in text, text
        assert (src.parent / "deob_output" / "MyScript.out.lua").is_file(), "the tool's own copy must stay"

        near, a_dir, b_dir = Path(d) / "near", Path(d) / "a", Path(d) / "b"
        for p in (near, a_dir, b_dir):
            p.mkdir()
        (a_dir / "x.out.lua").write_text("A\n", encoding="utf-8")
        (b_dir / "x.out.lua").write_text("B\n", encoding="utf-8")
        fa = m.place_in_output(a_dir / "x.out.lua", near)
        fb = m.place_in_output(b_dir / "x.out.lua", near)
        assert fa.name == "x.out.lua" and fb.name == "x.out (2).lua", (fa, fb)
        assert fa.read_text(encoding="utf-8") == "A\n" and fb.read_text(encoding="utf-8") == "B\n"
        # the same result twice is one file, not two
        assert m.place_in_output(a_dir / "x.out.lua", near) == fa
        assert sorted(p.name for p in near.glob("x.out*")) == ["x.out (2).lua", "x.out.lua"]
        # and a result that already lives in the promised folder is not copied over
        assert m.place_in_output(fa, near) == fa


def t_a_folder_on_a_result_name_is_walked_past_not_written_into():
    """#264, measured 2026-10-11 (scratch/p460_probe264.py). Both of the dispatcher's own name
    walks asked "is this a file?" where the question had to be "can this name hold my result?":

      * place_in_output() answered no for a folder and fell straight through to the copy, whose
        IsADirectoryError its own `except OSError` swallowed - so one folder anywhere in the
        `(2)` chain left the winning file outside the `--out` folder the run had just printed,
        and the user opened that folder and found nothing.
      * _out_free() said a folder was free, and claim_out() handed that directory to an external
        tool as its output path; the write came back PermissionError.

    Removing either `is_dir()` line makes this red. Note what this does NOT claim: an existing
    *file* on a numbered spelling is still reused, because engine output carries no header this
    tool could recognise, and demanding one would turn every re-drop into a new `(N)` copy."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        out_dir, tool_dir = root / "out", root / "tool"
        out_dir.mkdir()
        tool_dir.mkdir()
        result = tool_dir / "a.out.lua"
        result.write_text("-- lifted\n", encoding="utf-8")
        (out_dir / "a.out.lua").mkdir()
        placed = m.place_in_output(result, out_dir)
        assert placed == out_dir / "a.out (2).lua", placed
        assert placed.read_text(encoding="utf-8") == "-- lifted\n"
        assert list((out_dir / "a.out.lua").iterdir()) == [], "the folder was used as a target"

        r2 = tool_dir / "c.out.lua"
        r2.write_text("-- second\n", encoding="utf-8")
        (out_dir / "c.out.lua").mkdir()
        (out_dir / "c.out (2).lua").write_text("human answer\n", encoding="utf-8")
        placed2 = m.place_in_output(r2, out_dir)
        assert placed2 == out_dir / "c.out (3).lua", placed2
        assert (out_dir / "c.out (2).lua").read_text(encoding="utf-8") == "human answer\n"

        claimed = root / "results"
        claimed.mkdir()
        (claimed / "game_unluau.lua").mkdir()
        m.claimed_out.clear()
        got = m.claim_out(claimed, root / "game.lua", "unluau")
        assert not got.is_dir(), f"claim_out handed out the folder {got}"
        assert got.name == "game.lua_unluau.lua", got
        got.write_text("engine output\n", encoding="utf-8")   # this write used to fail
        assert list((claimed / "game_unluau.lua").iterdir()) == []
        m.claimed_out.clear()


def t_a_promised_folder_that_refuses_writes_says_so_instead_of_promising_itself():
    """#267, measured 2026-10-12 (scratch/p504_probe265_batchdenied.log, case H): `--out` a folder
    that exists and refuses new files - 受控資料夾存取 (Defender), a read-only share, a full disk;
    there an `icacls /deny *SID:(WD,AD)`, which still answers stat, read and listdir normally, so it
    is the state the delivery code has to survive rather than a broken path.

    `prepare_out_dir` cannot see it (`mkdir(exist_ok=True)` on an existing folder succeeds), and
    `place_in_output`'s `except OSError` returned the tool's own path without a word. So the run
    printed `[OK] <real path>`, kept every copy out of the folder it had promised, and still closed
    with `[總結] 1/1 成功` and `[輸出] <那個空資料夾>` - the line a drag-and-drop user acts on, because
    that is the folder they open.

    What this does NOT claim: that the restore failed. It did not - the result is on disk where the
    tool wrote it, which is why the notice points there and the success count stays as it is.
    """
    m = load()

    class Refusing:
        """Only `copyfile` refuses; everything else the run does through shutil still works."""
        def __init__(self, real): self.real = real
        def __getattr__(self, name): return getattr(self.real, name)
        def copyfile(self, src, dst, *a, **kw):
            raise PermissionError(13, "存取被拒", str(dst))

    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        m.BASE = root
        src = root / "MyScript.lua"
        src.write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        out_dir = root / "out"
        out_dir.mkdir()

        def fake(tool, s, out, dry, **kw):
            own = s.parent / "deob_output"
            own.mkdir(exist_ok=True)
            (own / f"{s.stem}.out.lua").write_text("-- lifted by the pipeline\n", encoding="utf-8")
            return True

        m.run = fake
        m.discover_tools = lambda: [m.Tool("main_launcher", "fake own tool", ["x", "{input}"], mode="own")]
        m.pick = lambda tools, kind, obfs, order=None: tools
        m.out_refused.clear()
        real = m.shutil
        m.shutil = Refusing(real)
        try:
            rc, text = _run_main(m, [str(src), "--out", str(out_dir), "--no-desktop"])
        finally:
            m.shutil = real

        assert (src.parent / "deob_output" / "MyScript.out.lua").is_file(), text[-800:]
        assert list(out_dir.iterdir()) == [], "the folder refused writes and something landed in it"
        # the notice names the folder and the reason, and the closing promise is qualified
        assert "[!] 這個輸出目錄拒絕新增檔案" in text, text[-1200:]
        assert str(out_dir) in text
        lines = text.splitlines()
        at = [i for i, ln in enumerate(lines) if ln.startswith("[輸出]")]
        assert at, text[-800:]
        # the promise line itself has to carry the qualification: in this shape the refusal happens
        # while the steps run, so `[!]` is already above, and a user who only reads the closing two
        # lines would otherwise still be told to open an empty folder.
        assert "但這個目錄這一次拒絕新增檔案" in lines[at[-1] + 1], lines[at[-1]:at[-1] + 3]
        assert "存取被拒" in lines[at[-1] + 1], lines[at[-1]:at[-1] + 3]
        assert min(i for i, ln in enumerate(lines)
                   if ln.startswith("[!] 這個輸出目錄拒絕新增檔案")) < at[-1], text[-1200:]
        # one notice per folder, however many results the run tried to put there
        assert text.count("[!] 這個輸出目錄拒絕新增檔案") == 1, text[-1200:]
        assert list(m.out_refused) == [out_dir], m.out_refused
        m.out_refused.clear()


def t_a_tool_with_its_own_cwd_is_given_absolute_paths():
    """Every child is started inside *its* folder (Tool.cwd), so a path the user typed
    relatively is read against the tool's tree, not against ours. Measured on 2026-10-07:
    `python auto-decompile.py <Ironveil>/Samples/obf.lua --out iv` handed index.js the
    literal 'iv\\obf_ironveil.lua', node opened it under deobfuscator/, the engine answered
    ENOENT with exit 1, and step 1 of a chain that restores that file byte for byte was lost.
    Tool.expand now absolutises both placeholders against our cwd; drop that and this is red
    on the first brand engine it looks at."""
    m = load()
    tools = m.discover_tools()
    brand = [t for t in tools if Path(t.cwd).resolve() != Path(m.BASE).resolve()]
    keys = {t.key for t in brand}
    for want in ("clyde", "ironveil", "leakd_luaobf", "hercules_deobf"):
        assert want in keys, f"{want} is a vendored tool that runs in its own folder: {sorted(keys)}"
    rel_in, rel_out = os.path.join("we", "in.lua"), os.path.join("we", "out.lua")
    for t in brand:
        argv = t.expand(Path(rel_in), Path(rel_out))
        if "{input}" in t.argv:
            assert os.path.abspath(rel_in) in argv, (t.key, argv)
        if "{output}" in t.argv:
            assert os.path.abspath(rel_out) in argv, (t.key, argv)
        assert not any(a in (rel_in, rel_out) for a in argv), (t.key, argv)


def t_the_vendored_ironveil_sample_restores_through_our_entry_point():
    """The brand routing in signatures.json is only worth anything if a file that carries the
    brand actually reaches the engine that reads it, through the shipped entry point. This runs
    the upstream Ironveil sample (123 KB, obfuscated) through auto-decompile.py from a copied
    tree - Samples/ is read-only fixtures, and a live tool may not write beside them - and
    requires the [1/2] step to be the vendored engine and its recovered body to equal the
    upstream's expected output byte for byte beneath the dispatcher's mandatory unproven-lift
    cap. Point --out back at a relative path and the ENOENT above returns; that is the other
    half of this guard."""
    iv = ROOT / "decompiler-tools" / "2-deobfuscators" / "IronveilDeobfuscatorV1"
    obf, want = iv / "Samples" / "obf.lua", iv / "Samples" / "deobfuscated.lua"
    if not (obf.is_file() and want.is_file()) or shutil.which("node") is None:
        print("  SKIP t_the_vendored_ironveil_sample_restores_through_our_entry_point")
        return
    m = load()
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "iv_obf.lua"
        shutil.copyfile(obf, src)
        out_dir = Path(d) / "o"
        rc, text = _run_main(m, [str(src), "--out", str(out_dir), "--no-desktop",
                                 "--no-provision"])
        assert rc == 0, text[-900:]
        assert "[分析] 混淆器   : ironveil" in text, text[-900:]
        assert "[計畫] 依序嘗試 : ironveil" in text, text[-900:]
        assert "[!] exit=" not in text, text[-1500:]
        got = out_dir / "iv_obf_ironveil.lua"
        assert got.is_file(), sorted(p.name for p in out_dir.iterdir()) if out_dir.is_dir() else "no out dir"
        lines = m.decode_bytes(got.read_bytes()).splitlines(keepends=True)
        assert lines[0].startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), lines[:2]
        assert lines[1].startswith("-- 提升來源:") and "ironveil" in lines[1], lines[:2]
        assert lines[2].startswith("-- external lift report (upstream provenance follows):"), lines[:3]
        assert "".join(lines[3:]).encode("utf-8") == want.read_bytes(), \
            "the engine ran but did not reproduce the upstream's expected restore beneath its cap"
        assert m.detect_obfuscators(got) == [], \
            f"the restored file still carries a brand signature: {m.detect_obfuscators(got)}"


LUAST_DIR = ROOT / "decompiler-tools" / "2-deobfuscators" / "LuastDeobfuscator"
# a pool read (the alias names are the sample's own two spellings) and the statement shape the
# generator swaps its pool with at boot: `av[140], av[69.], ... = av[11], ...`
_LUAST_READ = re.compile(r"\b(?:au|av)\s*\[\s*(\d+(?:\.0*)?)\s*\]")
_LUAST_SWAP = re.compile(r"[A-Za-z_]\w*\s*\[\s*\d+(?:\.0*)?\s*\]\s*"
                         r"(?:,\s*[A-Za-z_]\w*\s*\[\s*\d+(?:\.0*)?\s*\]\s*)*=(?![=])")


def _luast_reads(text):
    """Every pool read in `text`, bucketed by the position it sits in - which is exactly the
    question restore.py's guard asks, so the buckets are scanned here and never taken from the
    engine's own printout."""
    spans = []
    for m in _LUAST_SWAP.finditer(text):
        s = e = m.start()
        while s > 0 and text[s - 1] not in ";\n":
            s -= 1
        while e < len(text) and text[e] not in ";\n":
            e += 1
        spans.append((s, e))
    out = []
    for m in _LUAST_READ.finditer(text):
        nxt = text[m.end()] if m.end() < len(text) else ""
        two = text[m.end():m.end() + 2]
        if nxt == "(":
            kind = "call"
        elif nxt == "[":
            kind = "index"
        elif nxt == ":":
            kind = "method"
        elif nxt == "." and not two.startswith(".."):
            kind = "field"
        elif any(s <= m.start() < e for s, e in spans):
            kind = "in-swap"
        else:
            kind = "value"
        out.append((kind, spans, m.group(0)))
    return out, [text[s:e] for s, e in spans]


def _luast_buckets(text):
    reads, swaps = _luast_reads(text)
    counts = {"call": 0, "index": 0, "method": 0, "field": 0, "in-swap": 0, "value": 0}
    for kind, _s, _txt in reads:
        counts[kind] += 1
    return counts, swaps


def _luast_parse_ok(path):
    """True, False, or None when this machine has no parser to ask (bin/luau-ast is shipped, but
    a Linux checkout may not carry a binary for it)."""
    exe = ROOT / "bin" / ("luau-ast.exe" if os.name == "nt" else "luau-ast")
    if not exe.is_file():
        return None
    r = subprocess.run([str(exe), str(path)], capture_output=True)
    return r.returncode == 0


def t_the_luast_engine_is_registered_with_its_measured_limits():
    """#270. Upstream's own `deobfuscate` entry prints `Deobfuscated script successfully written
    to: <path>` and returns 0 while writing nothing (measured 2026-10-11 and again 2026-10-12), so
    the dispatcher must point at our adapter instead - and the label a user reads in `--list` is
    the only place this engine's limits can be stated. Both numbers in it are the sample's: the
    fold covers 386 of its 537 pool reads, and level 2/3's string ciphers are not touched at all
    (upstream wrote b4_inv/decode_stream and never wired them)."""
    if shutil.which("python") is None and shutil.which("python3") is None:
        print("  SKIP t_the_luast_engine_is_registered_with_its_measured_limits")
        return
    assert (LUAST_DIR / "restore.py").is_file(), "the vendored adapter is not in the tree"
    m = load()
    hits = [t for t in m.discover_tools() if t.key == "luast"]
    assert len(hits) == 1, f"luast must be registered exactly once, got {len(hits)}"
    t = hits[0]
    assert t.argv[1] == str(LUAST_DIR / "restore.py"), \
        f"the engine does not run our adapter: {t.argv}"
    assert "{input}" in t.argv and "{output}" in t.argv, t.argv
    assert "deobfuscate" not in " ".join(t.argv), \
        "upstream's entry writes no file but reports success - the dispatcher may not name it"
    assert Path(t.cwd).resolve() == LUAST_DIR.resolve(), t.cwd
    assert t.produces == "source", t.produces
    label = t.label
    assert "386/537" in label, f"the measured coverage is missing from the label: {label}"
    assert "前綴" in label and "開機置換" in label, \
        f"the label must say what it leaves alone: {label}"
    assert "level 2/3" in label and "不解" in label, \
        f"the label must not promise the string ciphers: {label}"


def t_the_luast_adapter_folds_only_reads_that_are_values():
    """#270, the guard that decides whether the shipped file compiles. Upstream's classifier calls
    slot 35 of this sample a `number` while its raw text is a whole worker closure, and a read the
    generator used as a call/index/method prefix or as an assignment target cannot be replaced by
    a literal at all: measured before the guard existed, folding those 105 extra reads gave text
    `bin/luau-ast.exe` refused (`(37,160) Expected identifier when parsing expression, got
    "WalkSpeed"`) and trusting the label pasted four copies of two worker bodies into the source.
    So the fold asks the value's own shape and the read's own position, and the four buckets below
    are what it must leave exactly where they were."""
    sample = LUAST_DIR / "samples" / "Tapping Simulator level 1.lua"
    if not sample.is_file():
        print("  SKIP t_the_luast_adapter_folds_only_reads_that_are_values")
        return
    with tempfile.TemporaryDirectory() as d:
        src, out = Path(d) / "in.lua", Path(d) / "out.lua"
        shutil.copyfile(sample, src)
        r = subprocess.run([sys.executable, str(LUAST_DIR / "restore.py"), str(src), str(out)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           cwd=str(LUAST_DIR), timeout=300)
        assert r.returncode == 0, r.stderr[-600:]
        assert out.is_file(), "the adapter reported success and wrote no file (upstream's defect)"
        a, b = src.read_text(encoding="utf-8"), out.read_text(encoding="utf-8")
        ca, swaps_a = _luast_buckets(a)
        cb, swaps_b = _luast_buckets(b)
        # 2026-10-12, this sample: 537 pool reads = 416 value + 98 inside a swap statement
        # + 7 call + 7 index + 9 method prefixes; nothing in it uses a read as a field prefix.
        assert sum(ca.values()) == 537, ca
        assert (ca["call"], ca["index"], ca["method"], ca["field"]) == (7, 7, 9, 0), ca
        assert ca["in-swap"] == 98 and ca["value"] == 416, ca
        # the fold covers the value reads OUTSIDE the swap statements, and nothing else
        assert cb["value"] == 416 - 386, f"folded reads: {416 - cb['value']}, expected 386"
        assert sum(cb.values()) == 151, cb
        assert (cb["call"], cb["index"], cb["method"], cb["field"]) == (7, 7, 9, 0), \
            "a prefix read was folded - the text this engine hands back does not compile"
        assert cb["in-swap"] == 98, "the boot-time swap statements were rewritten"
        assert len(swaps_b) == 6 and all(s in a for s in swaps_b), swaps_b
        # folding on upstream's label instead of the value's shape grows the file with copies of
        # the worker bodies it just inlined - a state machine appearing twice is that defect
        assert b.count("while true do") == a.count("while true do") == 7, \
            f"dispatcher loops: {a.count('while true do')} -> {b.count('while true do')}"
        parsed = _luast_parse_ok(out)
        assert parsed is not False, f"Luau refuses the restored file (parser present): {out}"


def t_a_luast_file_is_delivered_by_its_own_engine_and_parses():
    """The routing row for this brand is `["luast"]` alone, and that is a measured choice, not a
    preference: chained behind it, the built-in pipeline handed back a 541-byte PARTIALLY_RESOLVED
    trace shell in place of the 15,991-byte restored file (re-measured 2026-10-12 with the shipped
    adapter: `--order luast,main_launcher` still delivers `..._luast.out.lua` at 541 bytes and
    reports 部分還原, scratch/p547_chain.log), because the shell carries no surviving
    signature and the general comparison prefers a shell over a script. This is the user's path:
    drop the file, get the restored script, and the console must not report a failed step."""
    sample = LUAST_DIR / "samples" / "Tapping Simulator level 1.lua"
    if not sample.is_file() or (shutil.which("python") is None and shutil.which("python3") is None):
        print("  SKIP t_a_luast_file_is_delivered_by_its_own_engine_and_parses")
        return
    m = load()
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "luast_sim.lua"
        shutil.copyfile(sample, src)
        out_dir = Path(d) / "o"
        rc, text = _run_main(m, [str(src), "--out", str(out_dir), "--no-desktop",
                                 "--no-provision"])
        assert rc == 0, text[-900:]
        assert "[分析] 混淆器   : luast" in text, text[-900:]
        assert "[計畫] 依序嘗試 : luast（共 1 步）" in text, text[-900:]
        assert "[!] exit=" not in text, text[-1500:]
        assert "[總結] 1/1 成功" in text, text[-900:]
        got = out_dir / "luast_sim_luast.lua"
        assert got.is_file(), sorted(p.name for p in out_dir.iterdir()) if out_dir.is_dir() else "no out dir"
        direct = Path(d) / "direct.lua"
        subprocess.run([sys.executable, str(LUAST_DIR / "restore.py"), str(src), str(direct)],
                       capture_output=True, cwd=str(LUAST_DIR), timeout=300)
        assert got.read_bytes() == direct.read_bytes(), \
            "the delivered bytes are not what the adapter produces on the same input"
        assert _luast_parse_ok(got) is not False, "the delivered file does not parse"


def t_the_luast_adapter_refuses_a_file_it_has_nothing_to_fold():
    """#270's honesty contract, and the only thing standing between this engine and a fake
    delivery: a table that merely LOOKS like a constant pool is not proof of a Luast file.
    Measured 2026-10-12 - our own `deobx.js` opens as a 2-slot pool whose every read is an
    arithmetic index, so nothing is foldable in it. Writing the input back out with our restore
    header on it would tell the dispatcher (and the user, through the desktop copy) that this
    engine lifted something when it lifted nothing. Refusing means exit 1 AND no file at all,
    which is the same contract xhider's adapter keeps for the same reason."""
    if shutil.which("python") is None and shutil.which("python3") is None:
        print("  SKIP t_the_luast_adapter_refuses_a_file_it_has_nothing_to_fold")
        return
    foreign = ROOT / "deobx.js"
    if not foreign.is_file():
        print("  SKIP t_the_luast_adapter_refuses_a_file_it_has_nothing_to_fold")
        return
    with tempfile.TemporaryDirectory() as d:
        # two different ways to not be a Luast file: shaped like a pool with nothing in it to
        # fold, and no pool at all
        pool_like = Path(d) / "pool_like.lua"
        shutil.copyfile(foreign, pool_like)
        want = bytes(pool_like.read_bytes())
        plain = Path(d) / "plain.lua"
        plain.write_text('print("hello")\nlocal a = 1\n', encoding="utf-8")
        for give, says in ((pool_like, "not a restorable Luast file"),
                           (plain, "not a Luast constant-pool file")):
            out = Path(d) / (give.stem + ".out.lua")
            r = subprocess.run([sys.executable, str(LUAST_DIR / "restore.py"), str(give), str(out)],
                               capture_output=True, text=True, encoding="utf-8", errors="replace",
                               cwd=str(LUAST_DIR), timeout=300)
            assert r.returncode == 1, \
                f"rc={r.returncode} for {says}\nout: {r.stdout[-400:]}\nerr: {r.stderr[-400:]}"
            assert not out.exists(), \
                f"{says}: nothing was folded yet a 交付檔 was written: {out}"
            assert says in r.stderr, f"{says}: {r.stderr[-400:]}"
        assert pool_like.read_bytes() == want, "the user's input was edited in place"


def t_a_pool_slot_the_file_writes_after_boot_is_never_folded():
    """#270 found this shape by trying to write a fixture for the assignment-target guard and
    measuring what the fold did with it. Upstream replays the boot-time SWAPS
    (`av[2], av[3] = av[3], av[2]`) and nothing else, so a plain pool write - `au[1] = 7` - has no
    runtime value this pass can know. Before the guard, the fixture restored as
    `au[1] = 7` + `print("WalkSpeed", …)`: a literal that parses fine and is the wrong constant,
    which is the one thing a static restore must not ship silently. So a slot the file writes
    outside a swap is left as a read everywhere, and the delivered header says how many.

    The bundled sample has no such write (all 82 of its target reads live inside its six swap
    statements), which is why the shape needs its own fixture rather than another bucket count."""
    if shutil.which("python") is None and shutil.which("python3") is None:
        print("  SKIP t_a_pool_slot_the_file_writes_after_boot_is_never_folded")
        return
    fixture = ('-- generated by luast v1.0.1 https://luast.clv.cloud\n'
               'au = {"WalkSpeed", "Players", 42}\n'
               'local av = au\n'
               'au[1] = 7\n'
               'av[2], av[3] = av[3], av[2]\n'
               'print(au[1], au[2], au[3], av[1])\n')
    with tempfile.TemporaryDirectory() as d:
        src, out = Path(d) / "in.lua", Path(d) / "out.lua"
        src.write_text(fixture, encoding="utf-8")
        r = subprocess.run([sys.executable, str(LUAST_DIR / "restore.py"), str(src), str(out)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           cwd=str(LUAST_DIR), timeout=300)
        assert r.returncode == 0, r.stderr[-600:]
        b = out.read_text(encoding="utf-8")
        # the write itself is untouched: a string literal is not an assignment target
        assert "au[1] = 7" in b, b
        assert '"WalkSpeed" = 7' not in b, "a pool write was turned into a literal assignment"
        line = next((l for l in b.splitlines() if l.startswith("print(")), "")
        assert line, b
        # slot 1 is the written one, so every read of it stays a read; the swapped slots 2/3 are
        # knowable and do fold (av[2], av[3] = av[3], av[2] -> 42, "Players")
        assert "au[1]" in line and "av[1]" in line, line
        assert '"WalkSpeed"' not in line, f"a stale pool value was folded in: {line}"
        assert 'print(au[1], 42, "Players", av[1])' == line, line
        assert "一律不摺" in b, "the header does not say why those reads were left"
        assert _luast_parse_ok(out) is not False, f"Luau refuses the restored file: {out}"


def t_the_second_step_is_told_who_handed_it_the_file():
    """#199's dispatcher half, without waiting for a real engine chain. A tool that writes its
    result and a tool that reads it are the same two lines of `run()` apart, but the claim the
    second one puts in its header depends on knowing the first one exists: DEOB_LIFTED_BY is how
    that travels. The user's own file never carries one (a first step must still be allowed to
    say "your input"), and a step that comes after a *failed* step is handed the original again,
    so it must not be told a chain that produced nothing."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "dual.lua"
        src.write_text(OUTER, encoding="utf-8")
        outer = m.Tool("shellbin", "外殼", ["shellbin", "{input}", "{output}"],
                       mode="file", needs="source", produces="source")
        inner = m.Tool("main_launcher", "主管線", ["nodebin", "{input}", "{output}"],
                       mode="file", needs="source", produces="source")
        m.discover_tools = lambda: [outer, inner]
        m.pick = lambda _t, _k, obfs, order=None: (
            [inner] if any(o.startswith("luraph") for o in obfs) else [outer])
        seen: dict[str, dict] = {}
        writes = _writer(m, {"shellbin": INNER_LURAPH, "nodebin": "local a = 1\n"})
        real = m.capped_external_run

        def recording(argv, **kw):
            seen[argv[0]] = kw.get("env") or {}
            return writes(argv, **kw)

        m.capped_external_run = recording
        try:
            rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "out"),
                                     "--no-desktop", "--no-provision"])
        finally:
            m.capped_external_run = real
        assert rc == 0, text[-900:]
        assert "shellbin" in seen and "nodebin" in seen, sorted(seen)
        assert "DEOB_LIFTED_BY" not in seen["shellbin"], \
            "the first step was told an earlier step lifted something it never saw"
        assert seen["nodebin"].get("DEOB_LIFTED_BY") == "shellbin", \
            f"the chained step got {seen['nodebin'].get('DEOB_LIFTED_BY')!r}"

        # a step whose engine produced nothing leaves the original in the pool: the next one is
        # still holding the user's file, and the env for it has to stay unset.
        m2 = load()
        gave = m2.Tool("shellbin", "空手", ["shellbin", "{input}", "{output}"],
                       mode="file", needs="source", produces="source")
        after = m2.Tool("main_launcher", "主管線", ["nodebin", "{input}", "{output}"],
                        mode="file", needs="source", produces="source")
        m2.discover_tools = lambda: [gave, after]
        m2.pick = lambda tools, _k, _o, order=None: list(tools)
        seen2: dict[str, dict] = {}
        writes2 = _writer(m2, {"shellbin": INNER_LURAPH, "nodebin": "local a = 1\n"})

        class _Failed:
            returncode, stdout, stderr = 1, "", ""

        def run_fails(argv, **kw):
            seen2[argv[0]] = dict(kw.get("env") or {})
            if argv[0] == "shellbin":
                return _Failed()          # nothing written: this step produced no file
            return writes2(argv, **kw)

        m2.capped_external_run = run_fails
        try:
            with tempfile.TemporaryDirectory() as d2:
                s2 = Path(d2) / "twin.lua"
                s2.write_text(OUTER, encoding="utf-8")
                rc2, text2 = _run_main(m2, [str(s2), "--out", str(Path(d2) / "o"),
                                            "--no-desktop", "--no-provision"])
        finally:
            # `m.subprocess` is the one shared `subprocess` module, not a copy: leaving this
            # patch on replaces every later test's real tool with a writer that hands back
            # CLEAN, and a chained run then reports 「已宣告完全還原」 for a file no engine
            # ever produced. Measured 2026-10-09 on the test right below this one.
            m2.capped_external_run = real
        assert rc2 == 0, text2[-900:]
        assert "nodebin" in seen2, sorted(seen2)
        assert "DEOB_LIFTED_BY" not in seen2["nodebin"], \
            f"a failed step handed credit for a lift it never did: {seen2['nodebin']}"


def t_a_third_step_is_told_which_of_the_two_before_it_lifted():
    """#199, the `mode="own"` half of the same map. The dispatcher writes provenance in two places:
    a tool that puts its result where it was told (`producer[out]`) and a tool that names its own
    output file, whose result is first copied into the run's output folder (`producer[placed]`). A
    two-step chain only ever reads the first one - the real `ironveil -> main_launcher` run ends at
    step 2 - so the second site would ship with nothing behind it, which is the exact shape #189's
    and #198's audits kept unearthing. Three planned steps, the middle one `mode="own"`: the third
    is holding the MIDDLE step's bytes, and must be told the middle step's key."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "three.lua"
        src.write_text(OUTER, encoding="utf-8")
        first = m.Tool("shellbin", "外殼", ["shellbin", "{input}", "{output}"],
                       mode="file", needs="source", produces="source")
        # main_deobx is a NODE_PIPELINE key, so output_hint() really gives it a position of its own
        middle = m.Tool("main_deobx", "主管線", ["nodebin", "{input}"],
                        mode="own", needs="source", produces="source")
        last = m.Tool("thirdbin", "內建二", ["thirdbin", "{input}", "{output}"],
                      mode="file", needs="source", produces="source")
        m.discover_tools = lambda: [first, middle, last]
        # planning and cascade alike name the same three, and `queued` then refuses any fourth:
        # the chain this case is about is the plan, not something the detector grew.
        m.pick = lambda tools, _k, _o, order=None: list(tools)
        seen: dict[str, dict] = {}

        class _Ok:
            returncode, stdout, stderr = 0, "", ""

        BODIES = {"shellbin": INNER_LURAPH,
                  "nodebin": "-- lifted by the middle step\nlocal z = 3\n",
                  "thirdbin": CLEAN}

        def run_three(argv, **kw):
            seen[argv[0]] = dict(kw.get("env") or {})
            if argv[0] == "nodebin":
                # an own-mode tool writes beside the file it was handed, inside its own folder
                given = Path(argv[1])
                to = given.parent / "deob_output" / f"{given.stem}.out.lua"
            else:
                to = Path(argv[-1])
            to.parent.mkdir(parents=True, exist_ok=True)
            to.write_text(BODIES[argv[0]], encoding="utf-8")
            return _Ok()

        real = m.capped_external_run
        m.capped_external_run = run_three
        try:
            rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "o"),
                                     "--no-desktop", "--no-provision"])
        finally:
            m.capped_external_run = real
        assert rc == 0, text[-900:]
        assert sorted(seen) == ["nodebin", "shellbin", "thirdbin"], (sorted(seen), text[-900:])
        assert "DEOB_LIFTED_BY" not in seen["shellbin"], seen["shellbin"]
        assert seen["nodebin"].get("DEOB_LIFTED_BY") == "shellbin", seen["nodebin"]
        assert seen["thirdbin"].get("DEOB_LIFTED_BY") == "main_deobx", \
            f"the third step holds the middle step's file but was told " \
            f"{seen['thirdbin'].get('DEOB_LIFTED_BY')!r}: {text[-900:]}"


def t_an_unproven_lift_hands_its_finding_to_every_step_that_follows():
    """#285's dispatcher half, on the same fake-tool harness as #199 rather than on a 60-second
    engine chain. `Tool.unproven_lift` marks a step whose own gates cannot show that what it
    delivered is the whole program, and the finding has to travel with the FILE: measured
    2026-10-13 on the vendored LeakD engine, a hand-written 10-statement program came out of a
    Medium artifact as 243 bytes with an empty warning list and `statements=5`, and the next step
    in the plan - which found no shell in those bytes, correctly - stamped the result
    FULLY_RESOLVED and had the plan's last step skipped as unnecessary.
    Three planned steps cover both `producer[...]` sites: the first is `mode="file"`, the middle
    is `mode="own"` (its result is copied into the run's output folder, so its artifact is a
    different Path), the last reads what the middle one handed over. The last step must be told
    the FIRST step's key - the loss is the lift's, not the layout pass's. A step whose engine
    produced nothing leaves the original file in the pool, so it must not hand out a finding
    either (the same rule #199 holds for provenance)."""
    m = load()
    LIFTED = "local a = 1\nprint(a)\n"          # a real file, and no status line in it
    MID = "-- re-laid out by the middle step\nlocal z = 3\n"
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "chain.lua"
        src.write_text(OUTER, encoding="utf-8")
        first = m.Tool("unprovbin", "靜態提升", ["unprovbin", "{input}", "{output}"],
                       mode="file", needs="source", produces="source", unproven_lift=True)
        middle = m.Tool("main_deobx", "主管線", ["nodebin", "{input}"],
                        mode="own", needs="source", produces="source")
        last = m.Tool("thirdbin", "內建二", ["thirdbin", "{input}", "{output}"],
                      mode="file", needs="source", produces="source")
        m.discover_tools = lambda: [first, middle, last]
        m.pick = lambda tools, _k, _o, order=None: list(tools)
        seen: dict[str, dict] = {}
        BODIES = {"unprovbin": LIFTED, "nodebin": MID, "thirdbin": CLEAN}

        class _Ok:
            returncode, stdout, stderr = 0, "", ""

        def run_three(argv, **kw):
            seen[argv[0]] = dict(kw.get("env") or {})
            if argv[0] == "nodebin":
                given = Path(argv[1])
                to = given.parent / "deob_output" / f"{given.stem}.out.lua"
            else:
                to = Path(argv[-1])
            to.parent.mkdir(parents=True, exist_ok=True)
            to.write_text(BODIES[argv[0]], encoding="utf-8")
            return _Ok()

        real = m.capped_external_run
        m.capped_external_run = run_three
        try:
            rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "o"),
                                     "--no-desktop", "--no-provision"])
        finally:
            m.capped_external_run = real
        assert rc == 0, text[-900:]
        assert sorted(seen) == ["nodebin", "thirdbin", "unprovbin"], (sorted(seen), text[-900:])
        assert "DEOB_LIFT_UNPROVEN" not in seen["unprovbin"], \
            "the first step was told about a lift that had not happened yet"
        assert seen["nodebin"].get("DEOB_LIFT_UNPROVEN") == "unprovbin", seen["nodebin"]
        assert seen["thirdbin"].get("DEOB_LIFT_UNPROVEN") == "unprovbin", \
            f"the loss belongs to the lift, but this step was told {seen['thirdbin'].get('DEOB_LIFT_UNPROVEN')!r}: " \
            f"{text[-900:]}"

    # a step that writes nothing has lifted nothing: the next step still holds the user's file
    m2 = load()
    with tempfile.TemporaryDirectory() as d2:
        s2 = Path(d2) / "failed.lua"
        s2.write_text(OUTER, encoding="utf-8")
        gave = m2.Tool("unprovbin", "空手", ["unprovbin", "{input}", "{output}"],
                       mode="file", needs="source", produces="source", unproven_lift=True)
        after = m2.Tool("main_launcher", "主管線", ["nodebin", "{input}", "{output}"],
                        mode="file", needs="source", produces="source")
        m2.discover_tools = lambda: [gave, after]
        m2.pick = lambda tools, _k, _o, order=None: list(tools)
        seen2: dict[str, dict] = {}
        writes2 = _writer(m2, {"unprovbin": LIFTED, "nodebin": MID})

        class _Failed:
            returncode, stdout, stderr = 1, "", ""

        def run_fails(argv, **kw):
            seen2[argv[0]] = dict(kw.get("env") or {})
            if argv[0] == "unprovbin":
                return _Failed()
            return writes2(argv, **kw)

        m2.capped_external_run = run_fails
        try:
            rc2, text2 = _run_main(m2, [str(s2), "--out", str(Path(d2) / "o"),
                                         "--no-desktop", "--no-provision"])
        finally:
            m2.capped_external_run = real
        assert rc2 == 0, text2[-900:]
        assert "nodebin" in seen2, sorted(seen2)
        assert "DEOB_LIFT_UNPROVEN" not in seen2["nodebin"], \
            f"a refused lift was credited to the next step anyway: {seen2['nodebin']}"


def t_a_step_that_strips_nothing_still_hands_the_marking_to_the_next_one():
    """#285's other propagation site, which is the one the shipped plan actually walks. The
    three-step case above puts a `mode="own"` step between the lift and the reader; that branch
    copies the result into the output folder, so the artifact it records is a different Path. The
    leakd plan is `leakd_prom -> prometheus_v2 -> main_launcher`: two engines in a row that each
    write the file named by `{output}` and record the plan's own artifact. A step that neither
    marks itself nor carries the mark forward still leaves its file in the pool, so everything
    behind it is handed those bytes with no finding attached, and the next engine reads a clean
    file and says so. Two unmarked file-mode steps after the lift are what makes the plain
    engine's own assignment the only thing keeping the last step honest."""
    m = load()
    LIFTED = "local a = 1\nprint(a)\n"
    RELAY = "local a = 1\nprint(a)\n-- re-written, nothing stripped\n"
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "two.lua"
        src.write_text(OUTER, encoding="utf-8")
        first = m.Tool("unprovbin", "靜態提升", ["unprovbin", "{input}", "{output}"],
                       mode="file", needs="source", produces="source", unproven_lift=True)
        relay = m.Tool("relaybin", "整理", ["relaybin", "{input}", "{output}"],
                       mode="file", needs="source", produces="source")
        last = m.Tool("thirdbin", "內建二", ["thirdbin", "{input}", "{output}"],
                      mode="file", needs="source", produces="source")
        m.discover_tools = lambda: [first, relay, last]
        m.pick = lambda tools, _k, _o, order=None: list(tools)
        seen: dict[str, dict] = {}
        BODIES = {"unprovbin": LIFTED, "relaybin": RELAY, "thirdbin": CLEAN}

        class _Ok:
            returncode, stdout, stderr = 0, "", ""

        def run_three(argv, **kw):
            seen[argv[0]] = dict(kw.get("env") or {})
            to = Path(argv[-1])
            to.parent.mkdir(parents=True, exist_ok=True)
            to.write_text(BODIES[argv[0]], encoding="utf-8")
            return _Ok()

        real = m.capped_external_run
        m.capped_external_run = run_three
        try:
            rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "o"),
                                     "--no-desktop", "--no-provision"])
        finally:
            m.capped_external_run = real
        assert rc == 0, text[-900:]
        assert sorted(seen) == ["relaybin", "thirdbin", "unprovbin"], (sorted(seen), text[-900:])
        assert seen["relaybin"].get("DEOB_LIFT_UNPROVEN") == "unprovbin", seen["relaybin"]
        assert seen["thirdbin"].get("DEOB_LIFT_UNPROVEN") == "unprovbin", \
            f"the mark did not survive a step that stripped nothing: {seen['thirdbin'].get('DEOB_LIFT_UNPROVEN')!r}: " \
            f"{text[-900:]}"


def t_a_v10_luau_chunk_lifts_to_text_that_cannot_be_credited_and_a_v6_chunk_can():
    """The cap that `risky_luau_lift` puts on a Luau step, measured on the same fake-tool harness.
    `Tool.unproven_lift` marks an engine whose *own* gates cannot show completeness; here the
    file decides it. The vendored lifter models the Roblox opcode table and upstream says the two
    tables part from opcode 84 at BCVersion 10, so the same source compiled by the official
    compiler twice (scratch/p671_ceiling.log) is two different promises: BCVersion 6 -> 585
    characters with all six shapes, BCVersion 14 -> 357 with `add` and `fib` gone and their calls
    collapsed to `(...)`. Only the second has to be capped, and the cap has to reach the *next*
    step's environment, because that is the step that would otherwise print 完全還原 over it.
    Nothing here runs the decompiled program: the fake `luau_dec` writes a plausible script and
    the test only reads what the dispatcher hands the step behind it."""
    for version, want_cap in ((14, True), (6, False), (3, False)):
        m = load()
        LIFTED = "local a = 1\nprint(a)\n"
        RELAY = "local a = 1\nprint(a)\n-- 重新排版, 沒有剝掉東西\n"
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / f"in_v{version}.luac"
            src.write_bytes(bytes([version]) + b"\x03\x00\x00\x01\x02")
            dec = m.Tool("luau_dec", "解譯器", ["decbin", "{input}", "{output}"],
                         mode="file", needs="bytecode", produces="source")
            relay = m.Tool("main_launcher", "主管線", ["nodebin", "{input}", "{output}"],
                           mode="file", needs="source", produces="source")
            m.discover_tools = lambda: [dec, relay]
            m.pick = lambda tools, _k, _o, order=None: list(tools)
            seen: dict[str, dict] = {}

            class _Ok:
                returncode, stdout, stderr = 0, "", ""

            def run_two(argv, **kw):
                seen[argv[0]] = dict(kw.get("env") or {})
                to = Path(argv[-1])
                to.parent.mkdir(parents=True, exist_ok=True)
                to.write_text(LIFTED if argv[0] == "decbin" else RELAY, encoding="utf-8")
                return _Ok()

            real = m.capped_external_run
            m.capped_external_run = run_two
            try:
                rc, text = _run_main(m, [str(src), "--out", str(Path(d) / "o"),
                                         "--no-desktop", "--no-provision"])
            finally:
                m.capped_external_run = real
            assert rc == 0, f"v{version}: {text[-900:]}"
            assert sorted(seen) == ["decbin", "nodebin"], (sorted(seen), text[-900:])
            got = seen["nodebin"].get("DEOB_LIFT_UNPROVEN", "")
            if want_cap:
                assert got == f"luau_dec-BC{version}", \
                    (f"a v{version} lift reached the next step as {got!r}, but the cap only "
                     f"engages if the value is the tag deob.js accepts")
                assert re.fullmatch(r"[A-Za-z0-9_.-]{1,32}", got), \
                    f"liftedUnproven() drops anything else, silently un-capping the delivery: {got!r}"
                assert f"[!] 這一步讀到的位元組碼是 BCVersion {version}" in text, text[-900:]
            else:
                assert "DEOB_LIFT_UNPROVEN" not in seen["nodebin"], \
                    (f"a v{version} chunk, inside the range the vendored lifter declares, was "
                     f"capped anyway: {seen['nodebin']['DEOB_LIFT_UNPROVEN']!r}")
            assert "DEOB_LIFT_UNPROVEN" not in seen["decbin"], "the lift step was pre-blamed"


def t_a_real_v12_chunk_is_capped_in_the_file_it_ships_and_a_v6_one_is_not():
    """The same cap, on the shipped entry point and the real vendored decompiler. The fake-tool
    case above can only show that a finding is handed over; the promise the user reads is the
    status line inside the delivered file. Measured 2026-10-18 the first version of this rule
    passed that test and still shipped a v14 chunk with `FULLY_RESOLVED (完全還原)` over a lift
    whose two functions had vanished, because the value it handed on was a Chinese sentence and
    `deob.js::liftedUnproven()` accepts only `^[A-Za-z0-9_.-]{1,32}$` - it dropped the finding
    silently. So this asserts the file, the console line and the untouched input, on both sides
    of the ceiling, exactly as `t_the_ironveil_lift_is_capped_...` does for the marked engines.

    The tag is matched as `<engine>-BC<version>`, not as one engine's key: which engine wins a
    v10+ chunk became a measured question on 2026-10-30 (scratch/p682_luau_corpus_ab.log -
    Luadicrous reads a v14 chunk into text that prints the original program's stdout character for
    character, where the vendored lifter's v14 lift had both functions vanished), so the v10+ row
    now tries a second reader last and its text is what ships. What this test exists to pin is not
    the engine's name but that the shipping file is capped and names the step that lifted it, so
    the assertion follows whichever key the run actually tagged - and the v6 side is now held to
    *no* `-BC` tag from any engine, not only `luau_dec-BC`."""
    luau = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luau-decompiler"
    dec = luau / "bin" / "luau-decompiler.exe"
    core = luau / "crates" / "luau-core"
    v12 = core / "tests" / "fixtures" / "v10plus" / "loop_v12.luac"
    v6 = core / "probe" / "fixtures" / "p03_unary.luac"
    if not (dec.is_file() and v12.is_file() and v6.is_file() and shutil.which("node")):
        print("  SKIP t_a_real_v12_chunk_is_capped_in_the_file_it_ships_and_a_v6_one_is_not")
        return
    for chunk, version, capped in ((v12, 12, True), (v6, 6, False)):
        m = load()
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / f"probe_v{version}.luac"
            shutil.copyfile(chunk, src)
            before = src.read_bytes()
            out_dir = Path(d) / "o"
            rc, text = _run_main(m, [str(src), "--out", str(out_dir),
                                     "--no-desktop", "--no-provision"])
            assert rc == 0, f"v{version}: {text[-900:]}"
            assert src.read_bytes() == before, f"v{version}: the run rewrote the input"
            assert (f"[!] 這一步讀到的位元組碼是 BCVersion {version}" in text) is capped, \
                f"v{version} cap line: {text[-1200:]}"
            shipped = [p for p in out_dir.rglob("*.out.lua")
                       if p.read_text(encoding="utf-8", errors="replace")
                       .startswith("-- Devirtualization")]
            assert shipped, f"v{version}: nothing reached the pipeline: {text[-900:]}"
            for p in shipped:
                head = "\n".join(p.read_text(encoding="utf-8", errors="replace")
                                 .splitlines()[:12])
                if capped:
                    assert "PARTIALLY_RESOLVED" in head, f"v{version} {p.name}: {head[:400]}"
                    assert "FULLY_RESOLVED" not in head, f"v{version} {p.name}: {head[:400]}"
                    tag = re.findall(r"[A-Za-z0-9_.-]{1,32}-BC" + str(version) + r"\b", head)
                    assert tag, (f"v{version} {p.name}: the shipped file is capped but names no "
                                 f"`<engine>-BC{version}` step, so a reader cannot tell which "
                                 f"lift this cap is about: {head[:400]}")
                    assert re.fullmatch(r"[A-Za-z0-9_.-]{1,32}", tag[0]), tag[0]
                else:
                    assert not re.search(r"[A-Za-z0-9_.-]{1,32}-BC\d", head), \
                        f"a v{version} chunk, inside the range the decompiler declares, was " \
                        f"capped by this rule anyway: {head[:400]}"


def t_the_second_luau_reader_is_planned_only_where_it_measured_better():
    """Luadicrous joined the Luau side on 2026-10-30 as a *second* reader, and every part of
    that sentence is a measured claim this test exists to keep:

    - it is on the v10+ row and NOT on the v3-v9 row, because over all 29 chunks this tree can
      see the vendored lifter returns more readable text there (23,557 B over 29 deliveries
      against 19,604 B over 27 - scratch/p682_luau_corpus_ab.log);
    - it goes last among the bytecode steps, before the first step that needs source, so its
      text is what 主管線 re-flows and a refusal leaves the previous step's file in play;
    - the switch happens on `magic.luau.version_byte_risky_min`, the same number the 封頂 rule
      reads, so the row cannot drift away from the cap that justifies it;
    - `--order` still overrules the whole table, and a machine that does not have the exe does
      not get a step that can only fail.

    Without this, `luau_plan()` and the risky row are decoration: dropping Luadicrous from the
    table changes nothing anyone checks, and the delivery silently reverts to the lifter whose
    own --help stops at v9."""
    m = load()
    by_kind = m.SIG["tool_order"]["by_kind"]
    safe, risky = by_kind["luau_bytecode"], by_kind["luau_bytecode_risky"]
    assert "luadicrous" not in safe, f"the v3-v9 row was changed: {safe}"
    assert risky[:len(safe)] == safe, f"the risky row no longer starts as the v3-v9 row: {risky}"
    assert risky[len(safe):] == ["luadicrous"], \
        f"the v10+ row must add exactly the second reader: {risky}"

    def mk(key, needs, produces):
        return m.Tool(key, key, ["/bin/" + key, "{input}", "-o", "{output}"],
                      needs=needs, produces=produces, timeout=5)

    tools = [mk("unluau", "bytecode", "source"), mk("luau_dec", "bytecode", "source"),
             mk("luadicrous", "bytecode", "source"), mk("main_launcher", "source", "source")]

    for version in range(3, m.LUAU_V_RISKY):
        keys = [t.key for t in m.luau_plan(tools, "luau_bytecode", [], None, version)]
        assert "luadicrous" not in keys, f"a v{version} chunk gained the second reader: {keys}"
    for version in (m.LUAU_V_RISKY, 14):
        keys = [t.key for t in m.luau_plan(tools, "luau_bytecode", [], None, version)]
        assert keys == ["unluau", "luau_dec", "luadicrous", "main_launcher"], \
            f"a v{version} chunk planned as {keys}"

    # a machine without the exe: the row names a tool nobody discovered, so it must drop out
    # rather than become a step that can only fail.
    keys = [t.key for t in m.luau_plan([t for t in tools if t.key != "luadicrous"],
                                       "luau_bytecode", [], None, 14)]
    assert keys == ["unluau", "luau_dec", "main_launcher"], keys

    # an explicit --order replaces the table on the risky side too, exactly as on the safe one
    assert [t.key for t in m.luau_plan(tools, "luau_bytecode", [], ["luau_dec"], 14)] == ["luau_dec"]

    # non-Luau kinds never see the row, whatever their version byte would have been
    assert "luadicrous" not in [t.key for t in m.luau_plan(tools, "lua_bytecode", [], None, 14)]


def _luadicrous_row(m):
    """The registered row for the second Luau reader, or None on a machine without the exe -
    `discover_tools()` only appends it when the bundled binary (or $LUADICROUS_EXE) is a file,
    so a missing row means "not installed here", never "the wiring is broken"."""
    return next((t for t in m.discover_tools() if t.key == "luadicrous"), None)


def t_the_bundled_second_reader_is_registered_from_the_tree_and_inherits_the_cap():
    """Two halves of the promise, checked where a user cannot see them.

    (1) the row is discovered from inside this tree and not from a hand-written absolute path -
    `decompiler-tools/1-bytecode-decompilers/luadicrous/bin/` is the only place we ship it, and a
    registration that pointed outside ROOT would be an engine the zip does not contain;
    (2) the cap follows it for free. `risky_luau_lift()` keys off `produces == "source"` plus the
    chunk's own BCVersion, not off a list of engine names, so the second reader cannot be added to
    the v10+ row without its lift also being carried as unproven. That is the exact hole #285 was
    opened for: a v14 chunk shipped as 完全還原 in 2026-10-18 because nothing checked the tag on
    the way out. If someone marks this engine trusted, or the row grows an engine the cap misses,
    this is what goes red."""
    m = load()
    row = _luadicrous_row(m)
    if row is None:
        print("  SKIP t_the_bundled_second_reader_is_registered_from_the_tree_and_inherits_the_cap")
        return
    assert row.needs == "bytecode" and row.produces == "source", \
        f"the row is routed as a bytecode reader: {row.needs} -> {row.produces}"
    exe = Path(row.argv[0])
    assert exe.is_file(), f"registered but the binary is not there: {exe}"
    assert str(exe).startswith(str(ROOT)), \
        f"{exe} is outside this tree, so the delivered zip cannot contain it"
    assert "decompile" in row.argv and "{input}" in row.argv and "-o" in row.argv, row.argv

    luau = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luau-decompiler"
    v12 = luau / "crates" / "luau-core" / "tests" / "fixtures" / "v10plus" / "loop_v12.luac"
    v6 = luau / "crates" / "luau-core" / "probe" / "fixtures" / "p03_unary.luac"
    if not (v12.is_file() and v6.is_file()):
        print("  SKIP t_the_bundled_second_reader_is_registered_from_the_tree_and_inherits_the_cap (fixtures)")
        return
    version, tag = m.risky_luau_lift(row, v12)
    assert (version, tag) == (12, "luadicrous-BC12"), \
        f"a v10+ lift by the second reader must travel as an unproven lift: {(version, tag)}"
    assert re.fullmatch(r"[A-Za-z0-9_.-]{1,32}", tag), \
        f"deob.js::liftedUnproven() drops anything else and the delivery loses its cap: {tag!r}"
    assert m.risky_luau_lift(row, v6) == (0, ""), \
        "a v6 chunk is inside the range the lifter declares; capping it would be a new false claim"


def t_the_chunk_the_second_reader_refuses_still_ships_the_reader_before_it():
    """The other half of "second reader, not replacement", on the real binary.

    Measured 2026-10-30 on the vendored `callheavy_v12_fboff.luac` (v12, type feedback OFF): the
    engine refuses outright - exit 1, `neither strict constant flavor matched`, and no file at the
    path it was told to write. That is only a non-event if the chain survives it, so this asserts
    the whole shape: the step is planned and run, its refusal is printed, nothing of its name
    reaches the output folder, and the delivery is still the file `luau_dec` returned one step
    earlier - capped, and naming the step that lifted it. A plan that put this engine *first*
    would turn that refusal into a lost restore, which is why the row is ordered the way
    `t_the_second_luau_reader_is_planned_only_where_it_measured_better` pins it."""
    m = load()
    if _luadicrous_row(m) is None or shutil.which("node") is None:
        print("  SKIP t_the_chunk_the_second_reader_refuses_still_ships_the_reader_before_it")
        return
    fixture = (ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luau-decompiler"
               / "crates" / "luau-core" / "tests" / "fixtures" / "v10plus"
               / "callheavy_v12_fboff.luac")
    if not fixture.is_file():
        print("  SKIP t_the_chunk_the_second_reader_refuses_still_ships_the_reader_before_it (no fixture)")
        return
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "fboff.luac"
        shutil.copyfile(fixture, src)
        before = src.read_bytes()
        out_dir = Path(d) / "o"
        rc, text = _run_main(m, [str(src), "--out", str(out_dir),
                                 "--no-desktop", "--no-provision"])
        assert rc == 0, text[-900:]
        assert src.read_bytes() == before, "the run rewrote the input"
        assert "[計畫] 依序嘗試 : unluau -> luau_dec -> luadicrous -> main_launcher" in text, \
            text[-1500:]
        assert "luadicrous-rs" in text, f"the step was planned but never executed: {text[-1500:]}"
        assert "neither strict constant flavor matched" in text, \
            f"this fixture is only evidence while the engine still refuses it: {text[-1500:]}"
        assert not list(out_dir.rglob("*luadicrous*")), \
            "a refused engine still left a file behind, so the delivery could be blamed on it"
        shipped = [p for p in out_dir.rglob("*.out.lua")
                   if p.read_text(encoding="utf-8", errors="replace")
                   .startswith("-- Devirtualization")]
        assert shipped, f"nothing reached the pipeline: {text[-900:]}"
        head = "\n".join(shipped[0].read_text(encoding="utf-8", errors="replace")
                         .splitlines()[:12])
        assert "PARTIALLY_RESOLVED" in head and "FULLY_RESOLVED" not in head, head[:400]
        assert "luau_dec-BC12" in head, \
            f"the fallthrough delivery should be credited to the step that actually lifted: {head[:400]}"
        assert "[總結] 2/4 成功" in text, text[-900:]


def t_the_rows_that_cannot_prove_their_own_lift_are_exactly_the_marked_ones():
    """The flag is a claim about one engine, so the registry is the place to check it. Every tool
    that hands back something the pipeline then signs off on - a script, or the bytecode a
    decompiler turns into one - could in principle be marked; measured
    2026-10-13, two are. Six of the produces="source" rows read bytecode, where the parse gate at
    least checks what came back. Of the ones that rewrite a script, this is the measured state of
    the rest (scratch/p609_promotion_measure.log, scratch/p611_card_check.log):
    `hercules_deobf`, `clyde`, `leakd_luaobf` and `xhider` could not be run at all here - the only
    protected file in the Hercules folder is a 2-byte stub and the other three ship no sample - so
    they are UNMEASURED, not safe. `ironveil` (#288, wired 2026-10-14) is the second row that
    reaches the verdict #285 exists for: over its sample its lift is byte-identical to the card
    upstream ships beside it, and after `ironveil -> main_launcher` the delivered header said
    FULLY_RESOLVED. That card only speaks for that file; on a user's script nothing here can tell
    a complete lift from a lossy one, so it carries the same cap. `moonveil_deobf` (#296, wired
    2026-10-15) is marked for the same reason with the proof on the other side of the trade: the
    engine's own equivalence check is a trace comparison it runs inside the official Luau CLI,
    and with the runtime bundled in `bin/` that comparison fails on its own shipped sample at
    event 13 and the engine then writes nothing at all - so we pass `--no-verify`, get 49,246 B of
    parsed-and-gated Luau for a 93,317 B input, and cannot claim it behaves like the original.
    `moonveil_profile` (#296's successor, wired 2026-10-31) is the same trade with the proof on the
    engine's own lips rather than a flag we pass: it names its status `recovered_unverified`, ships
    no equivalence prover at all (`--require-verified` never emits a file), and supports one
    analysed structural family - so a statement it dropped and a statement it restored look
    identical to it, over an 83,078 B shell it lifts to 58,924 B.
    Pinning the set here is what makes the next engine added to this table a decision rather
    than an accident."""
    if shutil.which("node") is None or not (LEAKD_DIR / "restore.js").is_file():
        print("  SKIP t_the_rows_that_cannot_prove_their_own_lift_are_exactly_the_marked_ones")
        return
    m = load()
    tools = m.discover_tools()
    marked = sorted(t.key for t in tools if t.unproven_lift)
    # the rows this was measured on; a row this machine cannot discover at all is not a
    # missing cap, so the expectation is filtered by what is actually registered.
    # `ironbrew` joined on 2026-10-19 and it is the first cap on a bytecode producer: the
    # vendored devirtualizer writes a stock Lua 5.1 chunk and then dies in its own
    # Console.ReadKey, and nothing in those bytes says how much of the original program they
    # hold (measured: a 14,114 B classic shell gave back 1,597 B of chunk that decompiles to
    # one print statement). Marking it unproven is what keeps the step that receives the file
    # from signing off 完全還原 on the strength of a parsed header.
    # `unpromised` joined 2026-11-28 (p695): a pure-Lua static devirtualizer whose AST has no
    # equivalence prover. Measured on its bundled 128,725 B Prometheus medium fixture it hands
    # back 671 B; a statement it dropped and one it restored look identical to it, so the cap is
    # what keeps 主管線 from signing off 完全還原 over bytes this engine never proved. Whether it
    # is discovered here depends on a Lua 5.1 interpreter being present, hence the same filter.
    # `peel_lua` joined 2026-11-29 (p700): the sandbox's `verified` only says each pass kept
    # observable behaviour unchanged. It cannot prove a lifted statement was in the original,
    # so the cap is what stops a 262 B layer peel from being signed off as the whole program.
    # `universal_lua` joined 2026-12-06 (p708): a source-level rolling-XOR/string.char decoder
    # with no equivalence proof; its decoded string table could be the whole program or one
    # statement out of many, so the cap keeps 主管線 from signing off 完全還原 on it.
    # `luraph_v152` joined 2026-12-11 (p713): the same input-executing sandbox trade as
    # luraph_v151 but with a v15.2-aware VM map; no equivalence prover on an arbitrary file.
    # `multi_layered` joined 2026-12-12 (p714): replays the loader in an offline Luau sandbox to
    # capture decrypted constants; it recovers a string table, not a whole program, and has no
    # equivalence prover, so the cap keeps 主管線 from signing off 完全還原 over those bytes.
    # `zionqyl_luau_dec` joined 2026-12-13 (p715): a second independent Luau reader (prebuilt MIT
    # binary). Its own JSON `complete=true` only means it finished decoding that program; upstream
    # says complete_for_all_programs:false, so there is no equivalence proof and the cap stands.
    # `fission_dec` joined 2026-12-13 (p716): a third independent Luau reader (prebuilt MIT
    # Fission.Batch binary); upstream publishes no semantic-equivalence proof, so the cap stands.
    # `bacon_deobf` joined 2026-12-14 (p717): Bacon Guard / FORGE offline deobfuscator (Apache-2.0
    # prebuilt binary, offline file mode); one byte-exact answer card is not an equivalence proof.
    # `luraph_buffer` joined 2026-12-15 (p718): buffer-v1 static reader (MIT); one authored
    # payload and a parse gate prove the path, not semantic equivalence for arbitrary files.
    # `rusty_lua_dec` joined 2026-12-15 (p719): static Lua 5.4 bytecode STRUCTURE reader (MIT);
    # a structure/disassembly listing reconstructs no statements, so it is capped too.
    # `nexus_deobf` joined 2026-12-16 (p720): static NexusServices VM deobfuscator (MIT); it
    # reproduces its own three answer cards but has no equivalence prover on arbitrary files.
    # `luaobf_deobf` joined 2026-12-17 (p721): static LuaObfuscator six-stage deobfuscator (MIT);
    # it reproduces its own Chaotic-Evil answer card but has no equivalence prover on arbitrary files.
    # `unprom_deobf` joined 2026-12-18 (p723): static Prometheus AST deobfuscator (MIT); it
    # reproduces its own answer cards but returns less than the existing chain on the frozen
    # Prometheus shell, and has no equivalence prover on arbitrary files.
    # `obscura_lift` joined 2026-12-21 (p738): recomputes the base64+xor string pool of an
    # Obscura level 1/2/3 shell (15 constants on the frozen 5,414 B sample, parse gate clean),
    # but CFF, opaque predicates, dead code and the VM layer are all still in the file, so there
    # is no equivalence proof for arbitrary inputs and the cap keeps 主管線 from signing off
    # 完全還原 over bytes this engine only partially lifted.
    # `goldzik_luraph_deob` joined 2026-12-23 (p753): partial-evaluation devirtualizer for
    # Luraph v14.0-v15.2 (MIT commit 0aba9f72...), which runs the protected script's bootstrap
    # inside its own isolated JS mock host and has no equivalence prover; an authored synthetic
    # fixture and a parse gate prove the path, not semantic equivalence for arbitrary files, and
    # the cap keeps 主管線 from signing off 完全還原 over bytes this engine only partially lifted.
    # `ironbrew_static_deob` joined 2026-12-24 (p755): pure-static IronBrew 2 devirtualizer
    # (Apache-2.0 commit b4e937ba...), never executes the input, but its real-shell output still
    # has Lua 5.2 goto/labels and unresolved registers, failing the Lua 5.1 parse gate, so there
    # is no equivalence proof for arbitrary files and the cap keeps 主管線 from signing off
    # 完全還原 over bytes this engine only partially lifted.
    # The list is deliberately hand-maintained: deriving it from the registry would make this
    # assertion vacuous and let a new engine silently drop its cap.
    want = [k for k in ("bacon_deobf", "fission_dec", "goldzik_luraph_deob", "ironbrew", "ironbrew2_deob", "ironbrew_static_deob", "ironveil", "leakd_prom",
                        "luadejit", "luaobf_deobf", "luraph_buffer", "luraph_v151", "luraph_v152", "moonveil_axom",
                        "moonveil_deobf", "moonveil_profile", "multi_layered", "nexus_deobf",
                        "obfio_deobf", "obscura_lift", "peel_lua", "prometheus_fixed", "pyluajit",
                        "rusty_lua_dec", "universal_lua", "unprom_deobf", "unpromised", "voltfuscator", "yanto_v3",
                        "zionqyl_luau_dec")
            if any(t.key == k for t in tools)]
    assert marked == want, \
        f"unproven_lift is a per-engine claim; the registry now marks {marked}, want {want}"
    src_tools = sorted(t.key for t in tools if t.produces == "source")
    assert "leakd_prom" in src_tools and "ironveil" in src_tools and len(src_tools) >= 2, src_tools
    for key in marked:
        row = next(t for t in tools if t.key == key)
        assert "證明不了" in row.label and "部分還原" in row.label, \
            f"--list is the only place a drag-and-drop user reads this limit: {row.label}"


def t_a_generated_prometheus_file_is_capped_instead_of_being_declared_done():
    """#285 on the shipped entry point, on the real generator: the default plan for a Medium
    artifact is `leakd_prom -> prometheus_v2 -> main_launcher -> prometheus`, and before the cap
    that run printed `3/3 成功（另有 1 步不必執行: 前面交出來的檔案已完全還原）` over a 243-byte
    lift of a 10-statement program, with the Desktop copy headed `完全還原`. Both halves of the
    fix are asserted here: the delivered header of the step that strips nothing says
    PARTIALLY_RESOLVED and names the lift it cannot vouch for, and the plan's last step is no
    longer skipped. `--order` shortens it to the three steps that matter so the case does not
    also wait on the v1 deobfuscator's own pipeline."""
    why = _leakd_ready()
    if why:
        print(f"  SKIP t_a_generated_prometheus_file_is_capped_instead_of_being_declared_done ({why})")
        return
    with tempfile.TemporaryDirectory() as d:
        art = _prom_artifact(d, "Medium")
        out = Path(d) / "deob"
        r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(art),
                            "--order", "leakd_prom,main_launcher,prometheus",
                            "--no-desktop", "--out", str(out)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=600)
        assert r.returncode == 0, (r.returncode, r.stdout[-900:], r.stderr[-400:])
        assert "[跳過]" not in r.stdout, \
            f"an unproven lift still silenced a planned step:\n{r.stdout[-900:]}"
        assert "已宣告完全還原" not in r.stdout, r.stdout[-900:]
        headed = [p for p in out.glob("*.lua")
                  if p.read_text(encoding="utf-8", errors="replace").startswith("-- Devirtualization")]
        # more than one is normal here: the plan's last step re-delivers what the step before it
        # placed, under its own engine key. The claim is what is pinned, not the count - a file
        # that carries our status header must carry the capped one, wherever it landed.
        assert headed, [p.name for p in out.glob("*.lua")]
        for p in headed:
            text = p.read_text(encoding="utf-8", errors="replace")
            head = text.split("\nprint", 1)[0][:1400]
            assert "-- Devirtualization status: PARTIALLY_RESOLVED" in head, \
                f"{p.name}: {head[:600]}"
            assert "FULLY_RESOLVED" not in head, f"{p.name}: {head[:600]}"
            assert "-- 提升來源:" in text and "leakd_prom" in text, f"{p.name}: {head[:600]}"
        # the intermediate the engine itself delivered carries its own report, so the file the
        # user can still find in the output folder says what it is even without the next step
        side = next((p for p in out.glob("*leakd_prom.lua")
                     if "-- engine: leakd_prom" in p.read_text(encoding="utf-8", errors="replace")[:600]),
                    None)
        assert side is not None, [p.name for p in out.glob("*.lua")]
        st = side.read_text(encoding="utf-8", errors="replace")[:600]
        assert "-- engine: leakd_prom" in st and "statements=" in st, st


def t_a_chained_step_says_which_step_lifted():
    """#199, on the shipped entry point and a real chain. The plan is
    `ironveil -> main_launcher`: the second step is handed the first one's output, finds no
    shell in it (correct - the shell is gone), and used to write 「下面這份就是原始輸入本身」 over
    16,768 bytes of someone else's work while the user's file on disk is 123,142 bytes. The
    delivered copy is what lands on the Desktop beside `*_原始混淆.lua`, so the sentence is the
    one thing a reader will check the two files against. This asserts both directions: a chained
    step names the step before it, and a first step still speaks about the user's own file."""
    iv = ROOT / "decompiler-tools" / "2-deobfuscators" / "IronveilDeobfuscatorV1"
    obf = iv / "Samples" / "obf.lua"
    if not obf.is_file() or shutil.which("node") is None:
        print("  SKIP t_a_chained_step_says_which_step_lifted")
        return
    m = load()
    LIFT = "這一步收到的不是你原本的檔案"
    OLD = ("就是原始輸入本身", "就是你輸入的檔案")
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "iv_obf.lua"
        shutil.copyfile(obf, src)
        out_dir = Path(d) / "o"
        rc, text = _run_main(m, [str(src), "--out", str(out_dir), "--no-desktop",
                                 "--no-provision"])
        assert rc == 0, text[-900:]
        assert "[計畫] 依序嘗試 : ironveil -> main_launcher" in text, text[-900:]
        # the guard is worth nothing if the plan stops before the chained step ever runs
        assert "[跳過] [2/2] main_launcher" not in text, text[-1500:]
        outs = sorted(p for p in out_dir.rglob("*.out.lua"))
        assert outs, f"no engine result in {out_dir}"
        head = outs[-1].read_text(encoding="utf-8", errors="replace")[:4000]
        assert LIFT in head, f"the chained claim is missing:\n{head[:900]}"
        assert "前面那一步（ironveil）" in head, f"the chain is unnamed:\n{head[:900]}"
        for lie in OLD:
            assert lie not in head, f"still claims these bytes are {lie}:\n{head[:900]}"
        # and the same run's console line, written by the child process: proof the engine key
        # crossed the process boundary rather than only existing inside this file's strings
        logs = [p.read_text(encoding="utf-8", errors="replace")
                for p in out_dir.rglob("*.log.txt")]
        assert any("同輪前面那一步（ironveil）" in s for s in logs), \
            "the child never saw the provenance: " + "###".join(s[-600:] for s in logs)

        # the other half: one step, the user's own bytes, and the old sentence is the true one.
        plain = Path(d) / "plain.lua"
        plain.write_text("local a = 1\nlocal b = 2\nprint(a + b)\n", encoding="utf-8")
        out2 = Path(d) / "o2"
        rc2, text2 = _run_main(m, [str(plain), "--out", str(out2), "--no-desktop",
                                   "--no-provision"])
        assert rc2 == 0, text2[-900:]
        head2 = "".join(p.read_text(encoding="utf-8", errors="replace")[:4000]
                        for p in sorted(out2.rglob("*.out.lua")))
        assert LIFT not in head2, f"a single step was told a chain it is not in:\n{head2[:900]}"
        assert "本檔沒有偵測到任何保護" in head2, head2[:900]


def t_the_ironveil_lift_is_capped_because_nothing_vouches_for_its_completeness():
    """#288, on the shipped entry point and the engine's own vendored pair. The plan is
    `ironveil -> main_launcher` - the same run #199 pins the provenance sentence of - and
    measured 2026-10-13 (scratch/p609_promotion_measure.log) its delivered header said
    FULLY_RESOLVED. `Samples/deobfuscated.lua` is upstream's answer card for `Samples/obf.lua`
    and nothing else: on a user's script no gate here can tell a complete lift from a lossy one,
    so the cap that #285 added for leakd_prom has to cover this row too. Asserted on three
    surfaces, because each of them is a place a reader could be lied to: the final delivered
    header, the console summary line, and the stripped file the engine itself placed."""
    iv = ROOT / "decompiler-tools" / "2-deobfuscators" / "IronveilDeobfuscatorV1"
    obf = iv / "Samples" / "obf.lua"
    if not obf.is_file() or shutil.which("node") is None:
        print("  SKIP t_the_ironveil_lift_is_capped_because_nothing_vouches_for_its_completeness")
        return
    m = load()
    if not any(t.key == "ironveil" for t in m.discover_tools()):
        print("  SKIP t_the_ironveil_lift_is_capped_because_nothing_vouches_for_its_completeness (no ironveil row)")
        return
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "iv_cap.lua"
        shutil.copyfile(obf, src)
        before = src.read_bytes()
        out_dir = Path(d) / "o"
        rc, text = _run_main(m, [str(src), "--order", "ironveil,main_launcher",
                                 "--out", str(out_dir), "--no-desktop", "--no-provision"])
        assert rc == 0, text[-900:]
        assert "已宣告完全還原" not in text, text[-900:]
        outs = sorted(p for p in out_dir.rglob("*.out.lua"))
        assert outs, f"no engine result in {out_dir}"
        for p in outs:
            body = p.read_text(encoding="utf-8", errors="replace")
            if not body.startswith("-- Devirtualization"):
                continue
            head = body.split("\nprint", 1)[0][:1600]
            assert "-- Devirtualization status: PARTIALLY_RESOLVED" in head, \
                f"{p.name}: {head[:700]}"
            assert "FULLY_RESOLVED" not in head, f"{p.name}: {head[:700]}"
            assert ("提升來源" in body or "lift source" in body) and "ironveil" in body, \
                f"{p.name} names no lift: {head[:700]}"
        # the engine's own output is kept and delivered, so the cap never means "lost work"
        lifted = [p for p in out_dir.rglob("*.lua") if "ironveil" in p.name.lower()]
        assert lifted, [p.name for p in out_dir.rglob("*.lua")]
        # and capping the verdict is not a licence to touch the user's file
        assert src.read_bytes() == before, "the run rewrote the input"


MOONVEIL_DIR = ROOT / "decompiler-tools" / "2-deobfuscators" / "MoonVeilDeobfuscator"


def _moonveil_row(m):
    """The registered row, or None on a machine where this engine was not discovered at all."""
    return next((t for t in m.discover_tools() if t.key == "moonveil_deobf"), None)


def t_the_moonveil_engine_is_planned_first_and_for_that_brand_only():
    """#296's routing half, read out of the table rather than inferred from a run: the brand that
    named itself gets the new engine first, the pipeline that already handled it stays behind it
    (that second step is what carries a 2.0.23 file, which this engine refuses), and no other
    verdict is allowed to send work to an engine that only reads MoonVeil banners."""
    sig = json.loads((ROOT / "src" / "signatures.json").read_text(encoding="utf-8"))
    assert sig["tool_order"]["by_verdict"]["moonveil"] == \
        ["luauvmp_analyse", "moonveil_deobf", "main_launcher"], sig["tool_order"]["by_verdict"].get("moonveil")
    for verdict, order in sig["tool_order"]["by_verdict"].items():
        # 2026-10-31: the version row for 2.0.26 chains through this engine on purpose - a file
        # the profile engine refuses must still reach the readers that handled MoonVeil before it.
        if verdict not in ("moonveil", "moonveil_2_0_26"):
            assert "moonveil_deobf" not in order, f"the {verdict} row routes to the MoonVeil engine"
    m = load()
    if _moonveil_row(m) is None:
        print("  SKIP t_the_moonveil_engine_is_planned_first_and_for_that_brand_only (not discovered)")
        return
    # the container reporter is only on this route when the package is actually on disk, but the
    # engine that lifts and the pipeline behind it never change order.
    table = {t.key: t for t in m.discover_tools()}
    expected = [k for k in ("luauvmp_analyse", "moonveil_deobf", "main_launcher") if k in table]
    plan = [t.key for t in m.pick(m.discover_tools(), "lua_source", ["moonveil"], None)]
    assert plan == expected, plan
    assert "moonveil_deobf" in plan and "main_launcher" in plan \
        and plan.index("moonveil_deobf") < plan.index("main_launcher"), plan
    for verdict in ("luraph_v15", "prometheus", "moonsec"):
        got = [t.key for t in m.pick(m.discover_tools(), "lua_source", [verdict], None)]
        assert "moonveil_deobf" not in got, f"{verdict} reaches the MoonVeil engine: {got}"


def t_the_moonveil_wrapper_hands_the_chain_a_file_only_when_its_engine_wrote_one():
    """The exit codes of `moonveil_lift.py` are what makes chaining this engine safe, so they are
    asserted on the real wrapper: 0 means a file exists and says 部分還原, 2 means the engine
    refused and NOTHING was written, and a wrong-brand input can therefore never come back
    wearing this engine's name. Three regressions from 2026-10-15 live in here too, all found by
    running this chain end to end rather than by reading the wrapper: `(r.stderr or "")` turns an
    engine that stayed silent into a `str` and the wrapper then dies on `.decode` **on the runs
    that succeeded**; a relative input path points at a different file for the child (whose
    working directory is this folder) than for the caller; and the engine's own summary line ends
    with the path of our temporary file, which must not travel into a delivered script.

    The fixture is upstream's synthetic source-level file - 825 B, recovers in a fraction of a
    second, and needs no `--no-verify`, so this case does not wait on the 93 KB sample."""
    lift = MOONVEIL_DIR / "moonveil_lift.py"
    fx = MOONVEIL_DIR / "tests" / "fixtures" / "source_level.lua"
    luau = ROOT / "bin" / ("luau" + (".exe" if os.name == "nt" else ""))
    if not (lift.is_file() and fx.is_file() and luau.is_file()):
        print("  SKIP t_the_moonveil_wrapper_hands_the_chain_a_file_only_when_its_engine_wrote_one")
        return
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "lifted.lua"
        r = subprocess.run([sys.executable, str(lift), str(fx), str(out), "--luau", str(luau)],
                           capture_output=True, cwd=str(ROOT), timeout=300)
        err = (r.stderr or b"").decode("utf-8", errors="replace")
        assert r.returncode == 0, f"rc={r.returncode} {err[-400:]}"
        assert "AttributeError" not in err, f"the wrapper died on its own pipes: {err[-300:]}"
        assert out.is_file(), "rc=0 without a file: the chain would place nothing"
        body = out.read_text(encoding="utf-8")
        assert body.startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), body[:200]
        assert "提升來源" in body and "moonveil_lift" not in body.split("\n")[0]
        head = "\n".join(body.splitlines()[:12])
        assert not re.search(r"[A-Za-z]:[\\/]", head), \
            f"a delivered header must not carry this machine's paths: {head[:400]}"
        assert "instruction slots" in head, f"the engine's own report is gone: {head[:300]}"

        # a relative path from the caller still means the same file to the child
        out2 = Path(d) / "relative.lua"
        r2 = subprocess.run([sys.executable, str(lift), os.path.relpath(fx, d), str(out2),
                             "--luau", str(luau)], capture_output=True, cwd=str(d), timeout=300)
        assert r2.returncode == 0 and out2.is_file(), \
            (r2.stderr or b"").decode("utf-8", "replace")[-400:]

        # and a file of another brand is refused with no output at all
        alien = Path(d) / "alien.lua"
        alien.write_text("-- Luraph Obfuscator v15\nlocal a = 1\nreturn a\n", encoding="utf-8")
        out3 = Path(d) / "never.lua"
        r3 = subprocess.run([sys.executable, str(lift), str(alien), str(out3), "--luau", str(luau)],
                            capture_output=True, cwd=str(ROOT), timeout=300)
        assert r3.returncode == 2, f"rc={r3.returncode} on a wrong-brand input"
        assert not out3.exists(), "a refused input still produced a file"
        assert (r3.stderr or b"").decode("utf-8", "replace").find("only MoonVeil v1.4.5") >= 0, \
            "the refusal did not say which brand it wanted"


def t_the_moonveil_lift_survives_the_step_that_runs_after_it():
    """#296 on the shipped entry point and the engine's own real sample. This case exists because
    the first chained run delivered the WRONG file: step 2 read the top of our lift, where the
    engine writes `-- Reconstructed from MoonVeil Obfuscator v1.4.5`, matched the banner rule
    against our own output, announced that this folder has no engine for that shell, and handed
    over a `UNRESOLVED` pass-through instead of the 49 KB of recovered Luau. The fix was the
    table's report-line ignore list, and the guard is that sentence never appearing again while
    the lift is still there. Asserted on four surfaces: the plan line, the console, the artifact
    set, and the ranking the delivery step actually used."""
    m = load()
    if _moonveil_row(m) is None or shutil.which("node") is None:
        print("  SKIP t_the_moonveil_lift_survives_the_step_that_runs_after_it")
        return
    sample = MOONVEIL_DIR / "samples" / "raw-3.txt"
    if not sample.is_file():
        print("  SKIP t_the_moonveil_lift_survives_the_step_that_runs_after_it (no sample)")
        return
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "mv_real.lua"
        shutil.copyfile(sample, src)
        before = src.read_bytes()
        out_dir = Path(d) / "o"
        rc, text = _run_main(m, [str(src), "--out", str(out_dir), "--no-desktop", "--no-provision"])
        assert rc == 0, text[-900:]
        assert "moonveil_deobf -> main_launcher" in text, text[:900]
        assert "沒有能剝這層殼的引擎" not in text, \
            "a step read our own report header as a leftover shell: " + text[-1200:]
        lifted = out_dir / "mv_real_moonveil_deobf.lua"
        assert lifted.is_file(), [p.name for p in out_dir.rglob("*.lua")]
        assert lifted.stat().st_size > 45_000, lifted.stat().st_size
        assert m.detect_obfuscators(lifted) == [], \
            f"our lift still reads as protected: {m.detect_obfuscators(lifted)}"
        reflowed = sorted(p for p in out_dir.rglob("*.out.lua"))
        assert reflowed, [p.name for p in out_dir.rglob("*.lua")]
        for p in reflowed + [lifted]:
            head = p.read_text(encoding="utf-8", errors="replace")[:600]
            if head.startswith("-- Devirtualization"):
                assert "UNRESOLVED" not in head, f"{p.name}: {head[:300]}"
        # the delivery step's own comparison, which is what names the Desktop file
        assert m.result_score(lifted) <= min(m.result_score(p) for p in reflowed), \
            "the chain ranks our lift below a step that only reflowed it"
        assert src.read_bytes() == before, "the run rewrote the input"


def t_a_moonveil_version_the_engine_refuses_still_reaches_the_pipeline():
    """The chained second step is not decoration: MoonVeil 2.0.23 (the carrier family #279/#280
    describe) is devirtualized by nothing here, and this engine decides that by itself from the
    banner it reads. Measured 2026-10-15 with the vendored sample's banner rewritten to 2.0.23:
    the step exits 2 in a fraction of a second, writes no file, and 主管線 then runs on the
    untouched original - the same behaviour this file had before the row existed. Routing the
    brand to the engine alone would have taken that away, so this is the case that keeps the
    chain in the table."""
    m = load()
    if _moonveil_row(m) is None or shutil.which("node") is None:
        print("  SKIP t_a_moonveil_version_the_engine_refuses_still_reaches_the_pipeline")
        return
    sample = MOONVEIL_DIR / "samples" / "raw-3.txt"
    if not sample.is_file():
        print("  SKIP t_a_moonveil_version_the_engine_refuses_still_reaches_the_pipeline (no sample)")
        return
    text_in = sample.read_text(encoding="utf-8", errors="replace")
    assert "MoonVeil Obfuscator v1.4.5" in text_in, "the vendored sample's banner moved"
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "mv_2023.lua"
        src.write_text(text_in.replace("MoonVeil Obfuscator v1.4.5",
                                       "MoonVeil Obfuscator v2.0.23", 1), encoding="utf-8")
        before = src.read_bytes()
        out_dir = Path(d) / "o"
        rc, text = _run_main(m, [str(src), "--out", str(out_dir), "--no-desktop", "--no-provision"])
        assert rc == 0, text[-900:]
        assert "supports only MoonVeil v1.4.5" in text, text[-1200:]
        # measured on 2026-10-20 with the container reporter in front of this route: the reporter
        # succeeds (2 lines of comments on the untouched body), the engine then refuses, and the
        # pipeline still runs on that file - so the step count went 1/2 -> 2/3. The number asserted
        # below is the run's own, not a guess; the guarantee is that the refused input never stops
        # the chain and never comes back wearing this engine's name.
        steps = len([t.key for t in m.pick(m.discover_tools(), "lua_source", ["moonveil"], None)])
        assert f"[總結] {steps - 1}/{steps} 成功" in text, (steps, text[-900:])
        assert not list(out_dir.rglob("*moonveil_deobf*")), \
            "a refused input still left a file behind"
        traced = sorted(p.name for p in out_dir.rglob("*.out.lua"))
        assert traced, [p.name for p in out_dir.rglob("*.lua")]
        assert src.read_bytes() == before, "the run rewrote the input"


PROFILE_DIR = ROOT / "decompiler-tools" / "2-deobfuscators" / "MoonveilProfileToolkit"
PROFILE_SAMPLE = PROFILE_DIR / "samples" / "rideafish-input.obfuscated.lua"
PROFILE_WRAPPER = ROOT / "tools" / "moonveil_profile.py"


def _profile_row(m):
    """The registered row, or None on a machine where this engine was not discovered at all."""
    return next((t for t in m.discover_tools() if t.key == "moonveil_profile"), None)


def _profile_ready(m):
    if _profile_row(m) is None:
        return "not discovered"
    if shutil.which("node") is None:
        return "no Node.js on PATH (the vendored parser runs on it)"
    if not (PROFILE_SAMPLE.is_file() and PROFILE_WRAPPER.is_file()):
        return "no bundled MoonVeil 2.0.26 sample or wrapper"
    return ""


def t_the_2_0_26_banner_gets_the_profile_engine_first_and_keeps_the_others_behind():
    """A brand row is a route, and this one must not take anything away: MoonVeil writes its
    version into the same banner sentence, so a 2.0.26 file names itself both `moonveil_2_0_26`
    and `moonveil`, and the dispatcher's verdict list is the detector's own order. Measured
    2026-10-31 on the vendored 83,078 B shell: the plan is
    `moonveil_profile -> luauvmp_analyse -> moonveil_deobf -> main_launcher` - the new engine
    first, and the three readers that already handled a MoonVeil file still behind it, because a
    profile engine that only knows one family is a gain only while a refusal still falls through."""
    sig = json.loads((ROOT / "src" / "signatures.json").read_text(encoding="utf-8"))
    rows = list(sig["signatures"])
    assert rows.index("moonveil_2_0_26") < rows.index("moonveil"), \
        "the narrower version must be named before the generic row, or the profile never runs first"
    assert sig["tool_order"]["by_verdict"]["moonveil_2_0_26"] == \
        ["moonveil_profile", "luauvmp_analyse", "moonveil_deobf", "main_launcher"], \
        sig["tool_order"]["by_verdict"].get("moonveil_2_0_26")
    assert sig["tool_order"]["by_verdict"]["moonveil"] == \
        ["luauvmp_analyse", "moonveil_deobf", "main_launcher"], "the 1.4.5 route moved"
    m = load()
    if _profile_row(m) is None:
        print("  SKIP t_the_2_0_26_banner_gets_the_profile_engine_first_and_keeps_the_others_behind"
              " (not discovered)")
        return
    plan = [t.key for t in m.pick(m.discover_tools(), "lua_source",
                                  ["moonveil_2_0_26", "moonveil"], None)]
    assert plan[0] == "moonveil_profile", plan
    assert plan[1:] == ["luauvmp_analyse", "moonveil_deobf", "main_launcher"] or \
        [k for k in plan if k in ("moonveil_deobf", "main_launcher")] == \
        ["moonveil_deobf", "main_launcher"], plan
    # one deduplicated visit per engine even though both verdict rows name it
    assert len(plan) == len(set(plan)), plan


def t_a_moonveil_version_without_a_profile_route_never_asks_for_that_engine():
    """The version is the whole claim: this engine says `unsupported` for anything outside the one
    profile family it was built for, so it must not be planned for 2.0.23, for 1.4.5, or for a
    brand that merely shares a word with it. Measured 2026-10-31 on both vendored samples."""
    m = load()
    why = _profile_ready(m)
    if why:
        print(f"  SKIP t_a_moonveil_version_without_a_profile_route_never_asks_for_that_engine "
              f"({why})")
        return
    banner_23 = ("-- This script was generated using MoonVeil 2.0.23 [https://moonveil.cc]\n"
                 "local a = 1\nreturn a\n")
    assert m.detect_obfuscators_in(banner_23) == ["moonveil"], "a 2.0.23 file took the new brand"
    plan = [t.key for t in m.pick(m.discover_tools(), "lua_source", ["moonveil"], None)]
    assert "moonveil_profile" not in plan, plan
    for verdict in ("luraph_v15", "prometheus", "moonsec", "ironbrew2"):
        got = [t.key for t in m.pick(m.discover_tools(), "lua_source", [verdict], None)]
        assert "moonveil_profile" not in got, f"{verdict} reaches the profile engine: {got}"
    real = PROFILE_SAMPLE.read_text(encoding="utf-8", errors="replace")[:6000]
    assert m.detect_obfuscators_in(real) == ["moonveil_2_0_26", "moonveil"], \
        "the vendored shell no longer names both brands, so the order above is untested"


def t_the_profile_wrapper_hands_the_chain_a_file_only_when_its_engine_lifted_one():
    """Same refusal contract as `moonveil_lift.py`, because the chain depends on it: 0 means a file
    exists, its first line caps the state at 部分還原, and every byte count it states is the one on
    disk; 2 means the engine refused and NOTHING was written, so a wrong-brand input can never come
    back wearing this engine's name. The accounting line is asserted against the real file because
    the first version of it printed the engine's own `output_bytes` (58,841 B) as the delivered
    size while the wrapper had already added a 1,134 B header - a header that understates its own
    file is worse than no header."""
    wrapper, sample = PROFILE_WRAPPER, PROFILE_SAMPLE
    if not wrapper.is_file():
        print("  SKIP t_the_profile_wrapper_hands_the_chain_a_file_only_when_its_engine_lifted_one")
        return
    why = _profile_ready(load())
    if why:
        print(f"  SKIP t_the_profile_wrapper_hands_the_chain_a_file_only_when_its_engine_lifted_one"
              f" ({why})")
        return
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "lifted.lua"
        r = subprocess.run([sys.executable, str(wrapper), str(sample), str(out)],
                           capture_output=True, cwd=str(ROOT), timeout=600)
        err = (r.stderr or b"").decode("utf-8", "replace")
        assert r.returncode == 0, f"rc={r.returncode} {err[-500:]}"
        assert out.is_file(), "rc=0 without a file: the chain would place nothing"
        raw = out.read_bytes()
        body = raw.decode("utf-8")
        assert body.startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), body[:200]
        head = "\n".join(body.splitlines()[:10])
        assert not re.search(r"[A-Za-z]:[\\/]", head), \
            f"a delivered header must not carry this machine's paths: {head[:400]}"
        assert "recovered_unverified" in head, f"the cap lost its reason: {head[:400]}"
        stated = re.search(r"所以這一個檔案共 ([\d,]+) B", body)
        assert stated, f"no byte accounting in the header: {head[:400]}"
        assert int(stated.group(1).replace(",", "")) == len(raw), \
            f"the header says {stated.group(1)} B, the file is {len(raw):,} B"
        # a relative path from the caller still means the same file to the child process
        out2 = Path(d) / "relative.lua"
        r2 = subprocess.run([sys.executable, str(wrapper), os.path.relpath(sample, d), str(out2)],
                            capture_output=True, cwd=str(d), timeout=600)
        assert r2.returncode == 0 and out2.is_file(), \
            (r2.stderr or b"").decode("utf-8", "replace")[-400:]
        # and every other brand is refused with no output at all
        for name, text in (("mv_145", (MOONVEIL_DIR / "samples" / "raw-3.txt")),
                           ("luraph", None)):
            alien = Path(d) / f"alien_{name}.lua"
            if text is None:
                alien.write_text("-- Luraph Obfuscator v15\nlocal a = 1\nreturn a\n",
                                 encoding="utf-8")
            else:
                if not Path(text).is_file():
                    continue
                shutil.copyfile(text, alien)
            never = Path(d) / f"never_{name}.lua"
            r3 = subprocess.run([sys.executable, str(wrapper), str(alien), str(never)],
                                capture_output=True, cwd=str(ROOT), timeout=600)
            assert r3.returncode == 2, f"{name}: rc={r3.returncode} on an input it cannot lift"
            assert not never.exists(), f"{name}: a refused input still produced a file"


def t_the_profile_wrapper_refuses_to_write_its_lift_over_its_own_input():
    """The one loss this step can cause by itself: `moonveil_profile.py <file> <file>` would replace
    the user's shell with an `unproven_lift` copy that has no equivalence prover behind it, and the
    original would be gone. Refusing is cheaper than being sorry, so the check is in the script - and
    it is placed **before** the engine and Node checks, so it holds on a machine that cannot run the
    engine at all. Nothing here needs the engine: the point is that no byte is written."""
    wrapper = PROFILE_WRAPPER
    if not wrapper.is_file():
        print("  SKIP t_the_profile_wrapper_refuses_to_write_its_lift_over_its_own_input")
        return
    with tempfile.TemporaryDirectory() as d:
        if not PROFILE_SAMPLE.is_file():
            print("  SKIP t_the_profile_wrapper_refuses_to_write_its_lift_over_its_own_input "
                  "(no bundled 2.0.26 sample)")
            return
        victim = Path(d) / "mv2026.lua"
        shutil.copyfile(PROFILE_SAMPLE, victim)
        before = victim.read_bytes()
        r = subprocess.run([sys.executable, str(wrapper), str(victim), str(victim)],
                           capture_output=True, cwd=str(ROOT), timeout=300)
        err = (r.stderr or b"").decode("utf-8", "replace")
        assert r.returncode == 2, f"same-path call returned {r.returncode}: {err[-300:]}"
        assert "same file" in err, f"refused for some other reason: {err[-300:]}"
        assert victim.read_bytes() == before, "the refusal still rewrote the input"


def t_a_profile_lift_is_capped_and_never_reads_back_as_a_shell():
    """The shipped entry point, on the engine's real sample: the plan names the new step, the file
    the chain delivers is the recovered program (not a pass-through of the 83 KB carrier), its
    header still says 部分還原 after 主管線 reflowed it, and re-scanning our own lift finds no brand
    - the two halves that made #296's chain safe apply here unchanged. Measured 2026-10-31:
    83,078 B in, 58,924 B of source out, 929 constants and 21 functions accounted for, and the
    delivered `.out.lua` keeps the cap."""
    m = load()
    why = _profile_ready(m)
    if why:
        print(f"  SKIP t_a_profile_lift_is_capped_and_never_reads_back_as_a_shell ({why})")
        return
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "mv2026.lua"
        shutil.copyfile(PROFILE_SAMPLE, src)
        before = src.read_bytes()
        out_dir = Path(d) / "o"
        rc, text = _run_main(m, [str(src), "--out", str(out_dir), "--no-desktop",
                                 "--no-provision"])
        assert rc == 0, text[-900:]
        assert "moonveil_profile ->" in text, text[:900]
        assert "沒有能剝這層殼的引擎" not in text, \
            "a step read our own report header as a leftover shell: " + text[-1200:]
        lifted = out_dir / "mv2026_moonveil_profile.lua"
        assert lifted.is_file(), [p.name for p in out_dir.rglob("*.lua")]
        assert lifted.stat().st_size > 55_000, lifted.stat().st_size
        assert m.detect_obfuscators(lifted) == [], \
            f"our lift still reads as protected: {m.detect_obfuscators(lifted)}"
        first = lifted.read_text(encoding="utf-8").splitlines()[0]
        assert first.startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), first
        assert "FULLY_RESOLVED" not in lifted.read_text(encoding="utf-8")[:700]
        reflowed = sorted(p for p in out_dir.rglob("*.out.lua"))
        assert reflowed, [p.name for p in out_dir.rglob("*.lua")]
        for p in reflowed:
            head = p.read_text(encoding="utf-8", errors="replace")[:900]
            assert "PARTIALLY_RESOLVED" in head, f"{p.name} lost the cap: {head[:300]}"
        assert src.read_bytes() == before, "the run rewrote the input"


def t_a_gutted_signature_table_is_refused_rather_than_believed():
    """Every detection this dispatcher makes reads src/signatures.json. A hand-edited copy
    that lost a key was refused already, but one that still has the keys and no *rules* in
    them loaded fine and then said 「沒有保護」 about every obfuscated file in turn - a broken
    install reporting itself as a clean script. An empty rule set is refused like a missing
    one, and the refusal names the section so the user can put it back."""
    m = load()
    good = json.loads((m.BASE / "src" / "signatures.json").read_text(encoding="utf-8"))
    with tempfile.TemporaryDirectory() as d:
        for gut in ("missing key", "empty rules", "empty order", "empty magic"):
            table = json.loads(json.dumps(good))
            if gut == "missing key":
                table.pop("tool_order")
                want = "tool_order"
            elif gut == "empty rules":
                table["signatures"] = {}
                want = "signatures"
            elif gut == "empty magic":
                # the two sections read by key right below this loader used to arrive as a
                # KeyError traceback instead of a line naming the file to fix
                table["magic"] = {}
                want = "magic"
            else:
                table["tool_order"] = {}
                want = "tool_order"
            p = Path(d) / f"{gut.replace(' ', '_')}.json"
            p.write_text(json.dumps(table, ensure_ascii=False), encoding="utf-8")
            try:
                m.load_signatures(p)
                raise AssertionError(f"{gut} was accepted")
            except SystemExit as e:
                assert want in str(e), (gut, str(e))
            except Exception as e:
                raise AssertionError(f"{gut} raised {type(e).__name__} instead of SystemExit: {e}")
        # ... and the shipped table still loads, so this is a guard, not a new requirement
        assert m.load_signatures(m.BASE / "src" / "signatures.json")["signatures"]


def t_the_obfuscator_honours_the_byte_order_mark_it_is_given():
    """`[11]` hands the staged bytes straight to a Lua tool, and none of the five bundled
    obfuscators reads the encoding Notepad saves as "Unicode": a UTF-16 script answered
    `Unexpected character '\\xff' (1:1)`, which reads to an end user as a broken script
    instead of a broken byte order. One place decides that, and a mark that lies must leave
    the bytes alone - a mangled guess is worse than the engine's own honest error."""
    obf = load_obf()
    body = 'print("玩家")\n'
    utf8 = body.encode("utf-8")
    cases = [
        (b"\xff\xfe" + body.encode("utf-16-le"), utf8, "UTF-16 LE"),
        (b"\xfe\xff" + body.encode("utf-16-be"), utf8, "UTF-16 BE"),
        (b"\xef\xbb\xbf" + utf8, utf8, "BOM"),
        (utf8, utf8, None),
        # a file that only claims to be UTF-16: decoding it would invent NULs
        (b"\xff\xfeabcd\x00", b"\xff\xfeabcd\x00", None),
        (b"\xff\xfe" + b"A\x00B\x00\x00\x00", b"\xff\xfe" + b"A\x00B\x00\x00\x00", None),
        # an unpaired surrogate has no UTF-8 spelling: encoding it would invent one
        (b"\xff\xfe" + b"\x00\xd8\x41\x00", b"\xff\xfe" + b"\x00\xd8\x41\x00", None),
        # a whole code unit is missing at the end - not a UTF-16 text we may guess about
        (b"\xff\xfeA\x00B", b"\xff\xfeA\x00B", None),
        # compiled bytecode is not text at all: its bytes survive, and the user is told what
        # they handed in instead of reading the engine's parse error as a broken script
        (b"\x1bLua\x53\x01\x19\x93\n\x01\r\n\x1a\n" + b"\x00\xff\x00\xfe",
         b"\x1bLua\x53\x01\x19\x93\n\x01\r\n\x1a\n" + b"\x00\xff\x00\xfe", "位元組碼"),
    ]
    for data, want, note in cases:
        got, why = obf.stage_bytes(data)
        assert got == want, (data[:24], got[:24], want[:24])
        if note is None:
            assert why is None, (data[:12], why)
        else:
            assert note in why, (data[:12], why, note)


def t_a_utf16_script_is_obfuscated_instead_of_refused():
    """The unit above is not enough: the staged copy is what the engines, the parse gate and
    the equivalence baseline all read, so the whole `[11]` run has to come back green for a
    script saved as UTF-16 - while the user's own file keeps its bytes exactly as they were."""
    obf = load_obf()
    body = 'local s = "玩家"\nprint(s, 1 + 2)\nreturn s\n'
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "u16.lua"
        src.write_bytes(b"\xff\xfe" + body.encode("utf-16-le"))
        before = src.read_bytes()
        out = Path(d) / "o"
        cmd = [sys.executable, str(ROOT / "auto-obfuscate.py"), str(src), "--out", str(out),
               "--engine", "zero_offline", "--level", "1", "--no-desktop", "--no-roundtrip"]
        r = subprocess.run(cmd, capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=300)
        text = (r.stdout or "") + (r.stderr or "")
        assert r.returncode == 0, text[-1200:] or src
        assert "UTF-16" in text, text[-600:]
        assert "失敗" not in text, text[-600:]
        assert src.read_bytes() == before, "[11] rewrote the user's own file"
        staged = next(out.rglob("input.lua"), None)
        assert staged is not None, sorted(p.name for p in out.rglob("*"))
        assert staged.read_bytes() == body.encode("utf-8"), staged.read_bytes()[:40]
        art = next(out.rglob("obfuscated.lua"), None)
        assert art is not None, sorted(p.name for p in out.rglob("*"))
        blob = art.read_bytes()
        assert b"\x00" not in blob, blob[:40]
        assert "玩家" in blob.decode("utf-8"), blob[:80]


def t_the_obfuscator_detection_fallback_agrees_about_a_utf16_file():
    """`[11]` grades its own round trip with the dispatcher's detector, and re-reads
    src/signatures.json itself only when that import is unavailable. The fallback is a second
    reader of the same file, so it has to make the same byte-order decision as the reader it
    stands in for - or one entry point says a script is Luraph and the other says 沒有保護
    about the very same bytes."""
    obf = load_obf()
    body = ("-- protected using Luraph Obfuscator v15.0\n"
            "local e = LPH_ENCSTR\nprint(1)\n")
    real = obf._dispatcher
    with tempfile.TemporaryDirectory() as d:
        files = []
        for enc, bom in (("utf-16-le", b"\xff\xfe"), ("utf-16-be", b"\xfe\xff"), (None, b"\xef\xbb\xbf")):
            p = Path(d) / f"fb_{enc or 'bom'}.lua"
            p.write_bytes(bom + (body.encode(enc) if enc else body.encode("utf-8")))
            files.append((enc or "bom", p))
        with_dc = {name: obf.detect_labels(p) for name, p in files}
        obf._dispatcher = lambda: None
        try:
            without = {name: obf.detect_labels(p) for name, p in files}
        finally:
            obf._dispatcher = real
        for name, _ in files:
            assert "luraph_v15" in with_dc[name], (name, with_dc[name])
            assert set(without[name]) == set(with_dc[name]), (name, without[name], with_dc[name])
        # a file the fallback used to read as noise is not quietly 沒有保護 either
        assert "luraph_v15" in without["utf-16-le"], without


def t_a_tool_that_writes_along_its_input_is_handed_a_copy():
    """pol.py (Prometheus v1) takes no output argument at all: it writes
    `sys.argv[1].replace(".lua", "_deobf.lua")`. For a `.lua` input that only lands next to
    the file, but [1] also accepts `.txt` and `.bin` (and a folder drop takes them), and for
    those the replace matches nothing - the output path IS the input path, so the user's own
    script is rewritten in place. Measured 2026-10-07 on a real `[11]` Prometheus product
    handed to the vendored pol.py: the victim's md5 went 090b563ef206b822f38998843913d9d4 ->
    5e203d3e6cf508fa397e1541a9b3bc0c and no other file appeared. Such a tool must be given a
    staged copy inside the run's own output folder, always ending in .lua."""
    m = load()
    fake_pol = (
        "import sys\n"
        "src = sys.argv[1]\n"
        "text = open(src, encoding='utf-8').read()\n"
        "open(src.replace('.lua', '_deobf.lua'), 'w', encoding='utf-8')"
        ".write('-- [POL] reversed\\n' + text)\n"
    )
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        script = root / "fake_pol.py"
        script.write_text(fake_pol, encoding="utf-8")
        out = root / "out"
        out.mkdir()
        body = "-- keepme marker\nprint(1)\n"
        tool = m.Tool("prometheus", "fake pol.py", [sys.executable, str(script), "{input}"],
                      mode="own", writes_along_input=True)
        # the loss case: an extension [1] accepts that has no ".lua" in it
        victim = root / "victim.txt"
        victim.write_text(body, encoding="utf-8")
        out_file = out / "victim.prometheus.lua"
        given = m.tool_input_path(tool, victim, out_file)
        assert given == out / "victim.prometheus.lua", given
        assert given.suffix == ".lua", given
        # a dry run plans the staged path but writes nothing anywhere
        assert m.run(tool, victim, out_file, True) is False
        assert not given.exists(), "a dry run created the staging copy"
        assert victim.read_text(encoding="utf-8") == body
        assert m.run(tool, victim, out_file, False) is True
        assert victim.read_text(encoding="utf-8") == body, "the user's own file was rewritten"
        hint = tool.output_hint(given)
        assert hint.is_file(), (hint, sorted(p.name for p in out.iterdir()))
        assert hint.read_text(encoding="utf-8").startswith("-- [POL] reversed"), hint
        # a normal .lua input is staged too, so the tool no longer drops a result inside
        # the folder the user dropped their script from
        real = root / "real.lua"
        real.write_text(body, encoding="utf-8")
        assert m.run(tool, real, out / "real.prometheus.lua", False) is True
        assert real.read_text(encoding="utf-8") == body
        assert {p.name for p in root.iterdir()} == {"fake_pol.py", "out", "victim.txt", "real.lua"}
    # the vendored tool this is about must actually carry the flag, or the guard above
    # protects a path the dispatcher never takes
    pol_src = (m.BASE / "decompiler-tools" / "2-deobfuscators"
               / "Prometheus-Deobfuscator" / "pol.py")
    if pol_src.is_file() and (shutil.which("python") or shutil.which("python3")):
        prom = [x for x in m.discover_tools() if x.key == "prometheus"]
        assert prom and prom[0].writes_along_input, "pol.py is discoverable but not staged"
    # any tool that is handed an input and no output has to be declared: it either prints
    # (we capture) or names its own file after what it was given (we stage). A tool that takes
    # its paths from a console line instead of argv counts as told where to write - but only
    # when that line really carries both, which is what the next assert checks.
    for x in m.discover_tools():
        if "{output}" in " ".join(x.argv):
            continue
        if x.stdin_line:
            assert "{input}" in x.stdin_line and "{output}" in x.stdin_line, \
                f"{x.key} is driven by a console line that names no output: {x.stdin_line}"
            continue
        assert x.mode == "stdout" or x.key in m.NODE_PIPELINE_KEYS or x.writes_along_input, \
            (x.key, x.argv, x.mode)


def t_restore_one_reports_the_staged_result_and_keeps_the_input():
    """The previous test covers run(); the loop that calls it looks up where a mode="own"
    tool left its file a second time. Computed from the dropped path instead of the staged
    copy, the answer names a file that does not exist, so the run prints 「(輸出位置由工具
    自訂)」, scores nothing and delivers nothing - a restored file the user never sees.
    Drive the whole chain on a `.txt`."""
    m = load()
    fake_pol = (
        "import sys\n"
        "src = sys.argv[1]\n"
        "text = open(src, encoding='utf-8').read()\n"
        "open(src.replace('.lua', '_deobf.lua'), 'w', encoding='utf-8')"
        ".write('-- [POL] reversed\\n' + text)\n"
    )
    body = "-- keepme marker\nprint(1)\n"
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        script = root / "fake_pol.py"
        script.write_text(fake_pol, encoding="utf-8")
        out = root / "out"
        victim = root / "victim.txt"
        victim.write_text(body, encoding="utf-8")
        tool = m.Tool("prometheus", "fake pol.py", [sys.executable, str(script), "{input}"],
                      cwd=root, mode="own", writes_along_input=True)
        args = types.SimpleNamespace(out=out, dry_run=False, all=False,
                                     order=["prometheus"], no_desktop=True,
                                     no_original=False, desktop_dir=None)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = m.restore_one(victim, [tool], args)
        shown = buf.getvalue()
        assert rc == 0, shown
        assert victim.read_text(encoding="utf-8") == body, shown
        assert (out / "victim.prometheus_deobf.lua").is_file(), shown
        assert "victim.prometheus_deobf.lua" in shown, shown
        assert "(輸出位置由工具自訂)" not in shown, shown
        assert f"[輸出] {out}" in shown, shown


def _args(m, d, **kw):
    a = types.SimpleNamespace(out=Path(d) / "out", dry_run=False, all=False, order=None,
                              no_desktop=True, no_original=False, desktop_dir=None)
    for k, v in kw.items():
        setattr(a, k, v)
    return a


def t_a_file_another_program_holds_is_explained_not_crashed():
    """Explorer/Notepad/anti-virus holding the dropped file made `open()` raise
    PermissionError inside detect_kind, so the window showed a Python traceback and the
    user got a Chinese explanation of nothing. The kind "unreadable" has to be reported in
    words, exit 1, and above all leave the file and the output folder untouched."""
    import builtins
    m = load()
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "held.lua"
        src.write_bytes(b"local a = 1\nprint(a)\n")
        before = src.read_bytes()
        out = Path(d) / "out"
        real_open = builtins.open

        def blocked(p, *a, **k):
            if Path(str(p)) == src:
                raise PermissionError(13, "another program holds this file open")
            return real_open(p, *a, **k)

        builtins.open = blocked
        try:
            assert m.detect_kind(src) == "unreadable"
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = m.restore_one(src, [], _args(m, d))
        finally:
            builtins.open = real_open
        shown = buf.getvalue()
        assert rc == 1, shown
        assert "讀不到這一檔" in shown, shown
        assert "正被別的程式使用" in shown, shown
        assert not out.exists(), f"a folder was made for a file that was never read: {out}"
        assert src.read_bytes() == before, "the user's file changed"


def t_out_dir_that_is_a_file_is_refused_in_words():
    """`--out` is the one path typed by hand and it went straight to mkdir(): an existing
    file raised FileExistsError, a path under one raised NotADirectoryError - both as a
    traceback."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "in.lua"
        src.write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        blocker = Path(d) / "notafolder"
        blocker.write_text("x", encoding="utf-8")

        rc, shown = _run_main(m, [str(src), "--out", str(blocker), "--no-provision", "--no-desktop"])
        assert rc == 2, shown
        assert "輸出目錄不能用" in shown, shown
        assert "已經是一個檔案" in shown, shown
        assert "Traceback" not in shown, shown

        rc, shown = _run_main(m, [str(src), "--out", str(blocker / "deeper"), "--no-provision", "--no-desktop"])
        assert rc == 2, shown
        assert "輸出目錄不能用" in shown, shown
        assert not (blocker / "deeper").exists(), shown


def t_every_tool_refusing_still_delivers_the_users_bytes():
    """A truncated .luac: every engine stops at the same missing bytes, `best` stays None,
    and the run used to print 「[輸出] <dir>」 and then leave that folder empty. The honest
    delivery is the original itself (bytecode takes no comment header), and re-dropping the
    same file must not grow a second copy of it."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        src = Path(d) / "cut.luac"
        src.write_bytes(b"\x1bLuaU\x24")          # real magic, nothing after it
        before = src.read_bytes()

        def failing(tool, s, out, dry, **kw):
            return False
        m.run = failing
        tool = m.Tool("faker", "fake tool", ["x", "{input}", "{output}"], produces="source")
        m.discover_tools = lambda: [tool]
        m.pick = lambda tools, kind, obfs, order=None: tools

        out = Path(d) / "out"
        rc, shown = _run_main(m, [str(src), "--out", str(out), "--no-provision", "--no-desktop"])
        assert rc == 1, shown
        kept = out / src.name
        assert kept.is_file(), f"nothing was delivered into {out}: {shown[-800:]}"
        assert kept.read_bytes() == before, "the copy is not the user's bytes"
        assert "已把原檔放進輸出目錄" in shown, shown
        assert src.read_bytes() == before, "the dropped file was rewritten"

        _run_main(m, [str(src), "--out", str(out), "--no-provision", "--no-desktop"])
        assert not (out / "cut (2).luac").exists(), "the second pass spammed a duplicate copy"


def t_the_last_resort_copy_refused_is_said_to_be_refused():
    """The other half of #267, and the one the mode=own case cannot see.

    When every tool refuses, nothing is lifted (`best is None`), so `place_in_output` is never
    called and the only writer to the promised folder is `original_in_out`, the last-resort copy of
    the user's own bytes. It used to answer `None` silently, and the run then printed
    「[交付] 連原檔都放不進這個輸出目錄, 原因見上面的 [!]／[X] 說明」 pointing at a `[!]` line that no
    one had ever printed, beside an unqualified 「[輸出] <那個空資料夾>」.

    Same shape as the mode=own test on purpose - one ACE refuses new files in a folder that still
    answers stat, read and listdir (scratch/p510 / p497: `icacls /deny *SID:(WD,AD)`), proxied here
    by a shutil whose `copyfile` is the only thing that fails.
    """
    m = load()

    class Refusing:
        def __init__(self, real): self.real = real
        def __getattr__(self, name): return getattr(self.real, name)
        def copyfile(self, src, dst, *a, **kw):
            raise PermissionError(13, "存取被拒", str(dst))

    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        m.BASE = root
        src = root / "cut.luac"
        src.write_bytes(b"\x1bLuaU\x24")
        m.run = lambda tool, s, out, dry, **kw: False
        m.discover_tools = lambda: [m.Tool("faker", "fake tool", ["x", "{input}", "{output}"],
                                           produces="source")]
        m.pick = lambda tools, kind, obfs, order=None: tools
        m.out_refused.clear()
        out_dir = root / "out"
        out_dir.mkdir()
        real = m.shutil
        m.shutil = Refusing(real)
        try:
            rc, text = _run_main(m, [str(src), "--out", str(out_dir),
                                     "--no-provision", "--no-desktop"])
        finally:
            m.shutil = real

        assert rc == 1, text[-800:]
        assert list(out_dir.iterdir()) == [], "the folder refused writes and something landed in it"
        assert "[!] 這個輸出目錄拒絕新增檔案" in text, text[-1200:]
        assert "連原檔都放不進這個輸出目錄" in text, text[-1200:]
        # this test is what pins the original_in_out call site: the mode=own case never reaches it
        assert list(m.out_refused) == [out_dir], m.out_refused
        lines = text.splitlines()
        at_out = [i for i, ln in enumerate(lines) if ln.startswith("[輸出]")]
        at_note = [i for i, ln in enumerate(lines) if ln.startswith("[!] 這個輸出目錄拒絕新增檔案")]
        at_del = [i for i, ln in enumerate(lines) if ln.startswith("[交付]")]
        # what this pins, in the run's order: the refusal is printed inside the closing report,
        # between the 「[輸出]」 folder line and the 「[交付]」 line that used to point at it empty.
        assert len(at_out) == 1 and len(at_note) == 1 and len(at_del) == 1, text[-1200:]
        assert at_out[0] < at_note[0] < at_del[0], (at_out, at_note, at_del)
        # `note_out_refused`'s default sentence promises 「上面每一行 [OK]」 - here no tool lifted
        # anything, so there is no such line and printing it would point the user at a result that
        # does not exist. The call site's `where=` is the only reason this run says 原檔 instead.
        assert "要放進這個目錄的是您的原檔" in text, text[-1200:]
        assert "上面每一行 [OK]" not in text, text[-1200:]
        # NOT pinned here, and pinned only by the mode=own test: the 「但這個目錄這一次拒絕新增檔案」
        # qualifier under `[輸出]`. It is read from `out_refused` before `original_in_out` fills it,
        # so this shape can never reach that branch - a window around `[輸出]` here matches the `[!]`
        # notice two lines below, which is why the assertions above name the lines instead.
        m.out_refused.clear()


def t_a_link_we_cannot_fetch_names_its_protocol():
    r"""file:///C:/Windows/win.ini used to be treated as a file name; Windows ate the colons
    and the answer was 「檔案不存在: C:Windows\win.ini」 - neither what was typed nor
    anything the user could act on. A drive letter is still a path, though."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        for link in ["file:///C:/x/y.lua", "ftp://host/a.lua", "data:text/plain,print(1)"]:
            rc, shown = _run_main(m, [link, "--out", str(Path(d) / "out"), "--no-provision", "--no-desktop"])
            assert rc == 2, f"{link}: {shown[-600:]}"
            assert "協定是" in shown, f"{link}: {shown[-600:]}"
            assert "http://" in shown, f"{link}: {shown[-600:]}"
        rc, shown = _run_main(m, [r"C:\ghost\path.lua", "--out", str(Path(d) / "out"),
                                  "--no-provision", "--no-desktop"])
        assert "協定是" not in shown, f"a Windows drive path was read as a protocol: {shown[-600:]}"


def t_a_broken_https_link_is_not_blamed_for_its_protocol():
    """「https://cdn.example/my script.lua」 genuinely cannot be fetched, but the refusal it
    used to get - 「協定是 https:, 工具只抓 http:// 與 https://」 - told the user the protocol
    was wrong when the protocol was the one thing they got right. Say what is actually
    broken, and keep the protocol line for the links that really are an unsupported scheme."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        for link in ["https://example.com/a b.lua", "http://example.com/a\tb.lua",
                     "http:://example.com/a.lua", "https:/example.com/a.lua"]:
            rc, shown = _run_main(m, [link, "--out", str(Path(d) / "out"),
                                      "--no-provision", "--no-desktop"])
            assert rc == 2, f"{link!r}: {shown[-600:]}"
            assert "形狀不完整" in shown, f"{link!r}: {shown[-600:]}"
            assert "空白" in shown, f"{link!r} got no way to fix it: {shown[-600:]}"
            assert "協定是" not in shown, f"{link!r} was told its protocol is wrong: {shown[-600:]}"
            assert "Traceback" not in shown, shown[-600:]
        # the control flow the new branch shares with the old one still refuses by protocol
        rc, shown = _run_main(m, ["ftp://host/a.lua", "--out", str(Path(d) / "out"),
                                  "--no-provision", "--no-desktop"])
        assert rc == 2 and "協定是" in shown, shown[-600:]
        assert "形狀不完整" not in shown, f"an unsupported scheme was called a typo: {shown[-600:]}"


def t_a_pasted_link_that_carries_an_escape_is_spelled_out():
    """Everything the user pastes is quoted back on the 「[啟動]」 and 「檔案不存在」 lines.
    A real Windows file name cannot hold an ESC, but an argument can - copy a link out of a
    chat window and the byte comes with it. Such a link is also not a link any more: it used
    to pass `is_url` (a control byte is not a space), go to urllib, and come back as an
    http.client InvalidURL traceback."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)

        def no_network(_request):
            raise AssertionError("a link with a control byte was handed to the network")
        old_open, m._urlopen = m._urlopen, no_network
        try:
            for arg in ["https://example.com/a\x1b]0;pwned\x07.lua", "C:\\ghost\x1b[2J\\x.lua"]:
                rc, shown = _run_main(m, [arg, "--out", str(Path(d) / "out"),
                                          "--no-provision", "--no-desktop"])
                assert rc == 2, f"{arg!r}: {shown[-600:]}"
                assert "\x1b" not in shown and "\x07" not in shown, f"{arg!r} reached the console raw"
                assert "<ESC>" in shown, f"{arg!r}: the byte was hidden instead of spelled out: {shown[-600:]}"
                assert "Traceback" not in shown, shown[-800:]
            assert not m.is_url("https://example.com/a\x1bb.lua"), "a control byte still reads as a link"
            assert m.is_url("https://example.com/我的腳本.lua"), "a CJK link stopped being fetchable"
        finally:
            m._urlopen = old_open
        # a name without control bytes is echoed exactly as typed (no dot-mangling)
        rc, shown = _run_main(m, [str(Path(d) / "我的 腳本.lua"), "--out", str(Path(d) / "out"),
                                  "--no-provision", "--no-desktop"])
        assert "檔案不存在: " + str(Path(d) / "我的 腳本.lua") in shown, shown[-600:]


def t_download_url_answers_in_words_when_the_socket_layer_refuses():
    """`http.client.InvalidURL` is a plain Exception, not a ValueError or URLError, so the
    net except clause in download_url() let it walk out of main() as a traceback. Every layer
    below the fetch has to come back as a sentence, including the part that stores the bytes."""
    m = load()
    body = b"print(1)\n"
    for boom in (http.client.InvalidURL("URL can't contain control characters."),
                 http.client.RemoteDisconnected("closed"),
                 ValueError("unknown url type: 'htp://x'")):
        def raising(_request, _e=boom):
            raise _e
        got, why = m.download_url("https://example.com/a.lua", Path("unused"), opener=raising)
        assert got is None and "連線失敗" in why, (got, why)

    with tempfile.TemporaryDirectory() as d:
        blocker = Path(d) / "blocker"
        blocker.write_text("i am a file, not a folder", encoding="utf-8")
        got, why = m.download_url("https://example.com/a.lua", blocker,
                                  opener=_opener(_FakeResponse(body, "text/plain", "https://example.com/a.lua")))
        assert got is None and "存不下" in why, (got, why)

        # urllib raises for a malformed IPv6 host while *building* the Request, before any
        # opener is consulted - so the Request has to be inside the try, not above it
        got, why = m.download_url("https://[bad/a.lua", Path(d))
        assert got is None and "連線失敗" in why, (got, why)
        rc, shown = _run_main(m, ["https://[bad/a.lua", "--out", str(Path(d) / "out"),
                                  "--no-provision", "--no-desktop"])
        assert rc == 2 and "Traceback" not in shown, shown[-800:]


def t_a_link_with_chinese_in_it_is_encoded_the_way_a_browser_does():
    """http.client writes the request line in latin-1, so a pasted 中文 file name used to
    abort the fetch with a codec complaint. Percent-encoding the path is what the browser
    does with the same link - and the local file the user is handed still carries the name
    they typed, because filename_from_url() decodes it again."""
    m = load()
    assert m.iri_to_url("https://s/我的腳本.lua") == "https://s/%E6%88%91%E7%9A%84%E8%85%B3%E6%9C%AC.lua"
    for same in ["https://raw.githubusercontent.com/o/r/main/a.lua", "https://s/a%20b.lua",
                 "https://s/a-b_c.lua?raw=1", "https://s/a+b.lua", "https://s/d/f.lua#frag",
                 "https://s:8443/a.lua", "https://u:p@s/a.lua", "https://s/a.lua?v=1%25"]:
        assert m.iri_to_url(same) == same, same

    seen = {}

    def grab(request):
        seen["url"] = request.full_url
        return _FakeResponse(b"print(1)\n", "text/plain", request.full_url)

    with tempfile.TemporaryDirectory() as d:
        got, why = m.download_url("https://example.com/我的腳本.lua", Path(d), opener=grab)
        assert got is not None, why
        assert "%E6" in seen["url"], seen["url"]
        assert got.name == "我的腳本.lua", got.name


def t_a_refusal_that_is_valid_lua_is_not_handed_back_as_a_script():
    """A protected script's host answers 200 with a one-line comment ('-- bad: …') and
    410/403 with a Lua error call ('error("[RJR] …",0)'). Both parse as clean Lua source,
    so before no_program_in() the tool saved the refusal, ran the pipeline on it, printed
    1/1 成功 and delivered a file whose header claimed it was the input script. Every case
    below is a real answer measured off the loader stubs in scratch/, plus the neighbours
    this must not fire on."""
    m = load()

    def refusal(body):
        return m.no_program_in(body.encode())

    assert refusal("-- bad: 缺少设备标识") == "-- bad: 缺少设备标识"
    assert refusal("-- bad: 内容不是有效的 JSON\n") == "-- bad: 内容不是有效的 JSON"
    assert refusal('error("[RJR] 下发链接已失效，请重新执行加载代码",0)')
    assert refusal('error("[RJR] 未检测到 Roblox 运行环境：请在游戏内执行加载代码",0)')
    # only these two shapes are a refusal: a second statement, or anything wrapped around
    # the call, is a program and stays untouched
    assert m.no_program_in(b'error("x") print("y")') == ""
    assert m.no_program_in(b'error("a".."b")') == ""
    assert m.no_program_in(b'local a = 1\nerror("boom")\n') == ""
    assert m.no_program_in(b'--[[ c\nprint(1)\n]]\n') == ""
    assert m.no_program_in(b"") == ""
    # the program test looks at every non-comment line, not only the first one: a real script
    # that happens to open with an error() call is still a script
    assert m.no_program_in(b'error("boom")\nprint("x")\n') == ""
    assert m.no_program_in(b'error("[RJR] \xe5\xb7\xb2\xe5\xa4\xb1\xe6\x95\x88",0)\nprint(1)\n') == ""
    # while a header comment in front of that single call is still just one statement
    assert m.no_program_in(b'-- loader answer\nerror("[RJR] \xe5\xb7\xb2\xe5\xa4\xb1\xe6\x95\x88",0)\n') != ""
    # the size cap is the last line of this reasoning, so pin both sides of it
    assert m.no_program_in(b"-- " + b"x" * (m.REFUSAL_MAX_BYTES - 5)) != ""
    assert m.no_program_in(b"-- " + b"x" * m.REFUSAL_MAX_BYTES) == ""

    with tempfile.TemporaryDirectory() as d:
        folder = Path(d)
        for body in [b"-- bad: \xe7\xbc\xba\xe5\xb0\x91\xe8\xae\xbe\xe5\xa4\x87\xe6\xa0\x87\xe8\xaf\x86",
                     b'error("[RJR] \xe4\xb8\x8b\xe5\x8f\x91\xe9\x93\xbe\xe6\x8e\xa5\xe5\xb7\xb2\xe5\xa4\xb1\xe6\x95\x88",0)']:
            got, why = m.download_url("https://s/x.lua", folder,
                                      opener=_opener(_FakeResponse(body, "text/plain",
                                                                   "https://s/x.lua")))
            assert got is None, got
            assert why.splitlines()[0].startswith(m.REFUSAL_HEAD), why
            assert "沒有任何程式在裡面" in why, why
        # nothing was fetched-as-code, so nothing was written for the pipeline to chew on
        assert list(folder.iterdir()) == [], list(folder.iterdir())

        # the answer the user needs is the server's own sentence, quoted, not a guess
        got, why = m.download_url("https://s/x.lua", folder, opener=_opener(_FakeResponse(
            b"local a = 1\nprint(a)\n", "text/plain", "https://s/x.lua")))
        assert got is not None, why
        assert got.read_bytes() == b"local a = 1\nprint(a)\n"

    # an HTTP error whose body is a refusal is not a web page either
    def http_error(code, reason, body):
        import io as _io
        return m.urllib.error.HTTPError("https://s/x.lua", code, reason, {}, _io.BytesIO(body))

    report = m.download_failure(http_error(410, "Gone",
                                           b'error("[RJR] \xe5\xb7\xb2\xe5\xa4\xb1\xe6\x95\x88",0)'))
    assert m.REFUSAL_HEAD in report, report
    assert "像一般網頁" not in report, report
    assert "HTTP 410 Gone" in report, report
    page = m.download_failure(http_error(403, "Forbidden", b"<html>Access denied</html>"))
    assert "像" in page and m.REFUSAL_HEAD not in page, page

    # and the advice block must stop telling people to save a refusal from a browser
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        m.report_blocked("https://s/x.lua", report)
    said = buf.getvalue()
    assert "停在這裡是刻意的" in said, said
    assert "在瀏覽器開這個連結" not in said, said
    buf2 = io.StringIO()
    with contextlib.redirect_stdout(buf2):
        m.report_blocked("https://s/x.lua", "伺服器拒絕回應: HTTP 403 Forbidden\n回應內容像封鎖頁")
    assert "在瀏覽器開這個連結" in buf2.getvalue(), buf2.getvalue()


def t_obfuscate_out_dir_that_is_a_file_is_refused():
    """[11] has its own entry point and its own `--out`; the same mkdir() traceback was
    waiting there, so both halves of the dispatcher refuse the same way."""
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "hello.lua"
        src.write_text('print("a")\n', encoding="utf-8")
        blocker = Path(d) / "notafolder"
        blocker.write_text("x", encoding="utf-8")
        r = subprocess.run([sys.executable, str(ROOT / "auto-obfuscate.py"), str(src),
                            "--engine", "hercules", "--level", "1", "--out", str(blocker)],
                           capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=300)
        assert r.returncode == 2, (r.returncode, r.stdout[-600:], r.stderr[-600:])
        assert "輸出目錄不能用" in r.stdout, r.stdout[-600:]
        assert "已經是一個檔案" in r.stdout, r.stdout[-600:]
        assert "Traceback" not in r.stdout + r.stderr, r.stderr[-600:]


class _FrozenClock:
    """The obfuscator names its work folders with a per-second stamp; freezing the clock makes
    two inputs of one batch land in the same stamp folder, which is exactly the case that used to
    collide. Everything else about the module's `time` keeps working through delegation."""

    def __init__(self, real):
        self._real = real

    def strftime(self, fmt):
        return "20261008-000000"

    def __getattr__(self, name):
        return getattr(self._real, name)


def _obf_quick(argv):
    return [*argv, "--engine", "prometheus", "--level", "1", "--no-desktop", "--no-roundtrip"]


def t_free_workdir_only_moves_the_second_claimant():
    obf = load_obf()
    with tempfile.TemporaryDirectory() as d:
        parent = Path(d) / "20261008-000000"
        parent.mkdir()
        assert obf.free_workdir(parent, "x") == parent / "x"
        assert (parent / "x").is_dir()
        assert obf.free_workdir(parent, "x") == parent / "x (2)"
        assert obf.free_workdir(parent, "x") == parent / "x (3)"
        assert obf.free_workdir(parent, "y") == parent / "y"


def t_under_and_results_folder_only_name_a_folder_inside_the_drop():
    obf = load_obf()
    with tempfile.TemporaryDirectory() as d:
        drop = Path(d) / "drop"
        inner = drop / "out"
        inner.mkdir(parents=True)
        assert obf.under(inner / "20261008-000000" / "x" / "obfuscated.lua", inner)
        assert not obf.under(drop / "x.lua", inner)
        assert obf.results_folder(inner, drop) == inner
        # `--out` being the dropped folder itself (or above it) is a normal way to say "results
        # go next to my scripts", so treating it as our own would discard the user's inputs.
        assert obf.results_folder(drop, drop) is None
        assert obf.results_folder(Path(d), drop) is None
        assert obf.results_folder(drop / "not-created-yet", drop) is None


def t_two_inputs_with_the_same_stem_do_not_share_one_work_folder():
    """`dirA\\x.lua` and `dirB\\x.lua` in one batch both asked for `<stamp>\\x`, so the second
    engine wrote its `obfuscated.lua` over the first one's while the terminal printed two
    `[輸出]` lines pointing at the SAME path - one of them describing bytes no longer on disk."""
    obf = load_obf()
    with tempfile.TemporaryDirectory() as d:
        drop = Path(d) / "drop"
        (drop / "dirA").mkdir(parents=True)
        (drop / "dirB").mkdir(parents=True)
        (drop / "dirA" / "x.lua").write_text("local a = 1\nprint(a)\n", encoding="utf-8")
        (drop / "dirB" / "x.lua").write_text("local b = 22222\nprint(b)\n", encoding="utf-8")
        out = Path(d) / "out"
        old, obf.time = obf.time, _FrozenClock(obf.time)
        try:
            rc, text = _run_main(obf, _obf_quick([str(drop), "--out", str(out)]))
        finally:
            obf.time = old
        paths = re.findall(r"\[輸出\]\s+(.+obfuscated\.lua)", text)
        assert len(paths) == 2, (len(paths), text[-900:])
        assert len(set(paths)) == 2, paths
        assert len({Path(p).read_bytes() for p in paths}) == 2, paths
        assert sorted(Path(p).parent.name for p in paths) == ["x", "x (2)"], paths
        assert "已被這一批裡另一個同名檔案用過" in text, text[-900:]
        # the moved folder carries a space, and [指令] is the line people copy into a shell
        lines = [ln for ln in text.splitlines() if ln.startswith("[指令]")]
        assert len(lines) == 2, text[-900:]
        assert sum(1 for ln in lines if '"' in ln) == 1, lines
        assert rc in (0, 3), (rc, text[-900:])


def t_show_command_quotes_only_the_arguments_that_need_it():
    obf = load_obf()
    line = obf.show_command(["lua.exe", r"C:\a b\input.lua", "--preset", "Minify"])
    assert line == r'lua.exe "C:\a b\input.lua" --preset Minify', line


def t_the_obfuscator_does_not_obfuscate_its_own_output_folder_again():
    """A `--out` inside the dropped folder holds this tool's own `input.lua`/`output.lua`/
    `obfuscated.lua` per script, and the next drop of that folder fed them straight back in:
    one script became four, the batch growing on its own every time it was dragged."""
    obf = load_obf()
    with tempfile.TemporaryDirectory() as d:
        drop = Path(d) / "drop"
        drop.mkdir()
        src = drop / "one.lua"
        src.write_text("local a = 1\nprint(a)\n", encoding="utf-8")
        argv = _obf_quick([str(drop), "--out", str(drop / "out")])
        rc1, text1 = _run_main(obf, argv)
        ours = sorted(p.name for p in (drop / "out").rglob("*.lua"))
        assert ours, list((drop / "out").rglob("*"))
        rc2, text2 = _run_main(obf, argv)
        assert src.read_text(encoding="utf-8") == "local a = 1\nprint(a)\n"
        assert text1.count("[輸出] ") == 1, text1[-900:]
        assert text2.count("[輸出] ") == 1, (ours, text2[-900:])
        assert "略過" in text2 and "輸出目錄" in text2, text2[-900:]
        assert "找不到可混淆" not in text2, text2[-900:]
        assert rc1 == rc2, (rc1, rc2, text2[-900:])


def t_an_out_folder_that_is_the_drop_itself_is_still_an_input_folder():
    """The other half of the same rule: excluding everything under `--out` when `--out` IS the
    dropped folder would silently turn the batch into zero files."""
    obf = load_obf()
    with tempfile.TemporaryDirectory() as d:
        drop = Path(d) / "drop"
        drop.mkdir()
        (drop / "a.lua").write_text("print(1)\n", encoding="utf-8")
        (drop / "b.lua").write_text("print(2)\n", encoding="utf-8")
        rc, text = _run_main(obf, _obf_quick([str(drop), "--out", str(drop)]))
        assert text.count("[輸出] ") == 2, text[-900:]
        assert "略過" not in text, text[-900:]
        assert rc in (0, 3), (rc, text[-900:])


def t_the_dispatcher_excludes_only_a_folder_inside_the_dropped_one():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        drop = Path(d) / "drop"
        inner = drop / "out"
        inner.mkdir(parents=True)
        assert m.under(inner / "game_shellbin.lua", inner)
        assert not m.under(drop / "game.lua", inner)
        assert m.results_folder(inner, drop) == inner
        assert m.results_folder(drop, drop) is None
        assert m.results_folder(Path(d), drop) is None
        assert m.results_folder(drop / "not-created-yet", drop) is None


def t_a_results_folder_inside_a_dropped_folder_is_not_a_second_batch():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        drop = Path(d) / "drop"
        drop.mkdir()
        (drop / "One.lua").write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        (drop / "Two.lua").write_text("local LPH_ENCSTR = 2\n", encoding="utf-8")
        out = drop / "out"
        _fake_success_run(m)
        argv = [str(drop), "--out", str(out), "--no-desktop"]
        rc1, text1 = _run_main(m, argv)
        assert "[批次] 可還原檔 : 2 個" in text1, text1[-900:]
        assert "略過" not in text1, text1[-900:]
        delivered = sorted(p.name for p in out.glob("*.lua"))
        assert delivered, list(out.rglob("*"))
        rc2, text2 = _run_main(m, argv)
        assert "[批次] 可還原檔 : 2 個" in text2, (delivered, text2[-1200:])
        assert "略過" in text2 and "輸出目錄" in text2, text2[-1200:]
        assert (rc1, rc2) == (0, 0), (rc1, rc2, text2[-600:])


def t_a_folder_batch_pointing_its_out_at_the_drop_keeps_every_script():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        drop = Path(d) / "drop"
        drop.mkdir()
        (drop / "One.lua").write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        (drop / "Two.lua").write_text("local LPH_ENCSTR = 2\n", encoding="utf-8")
        _fake_success_run(m)
        rc, text = _run_main(m, [str(drop), "--out", str(drop), "--no-desktop"])
        assert "[批次] 可還原檔 : 2 個" in text, text[-900:]
        assert "略過" not in text, text[-900:]
        assert rc == 0, (rc, text[-600:])


def t_watch_refuses_an_out_folder_that_is_the_inbox_itself():
    """An `--out` equal to the watched folder puts every result back where the poller looks for
    new scripts, so the queue never empties - the same file is restored again and again, forever.
    Refusing with one sentence about the knob to move beats an endless loop."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        inbox = Path(d) / "inbox"
        inbox.mkdir()
        src = inbox / "Dropped.lua"
        src.write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        _fake_success_run(m)
        rc, text = _run_main(m, ["--watch", str(inbox), "--once", "--out", str(inbox)])
        assert rc == 2, (rc, text[-900:])
        assert "輸出目錄不能就是收件資料夾" in text, text[-900:]
        assert "沒有處理任何檔案" in text, text[-900:]
        assert src.read_text(encoding="utf-8") == "local LPH_ENCSTR = 1\n"
        assert sorted(p.name for p in inbox.iterdir()) == ["Dropped.lua"], list(inbox.rglob("*"))


def t_the_obfuscator_refuses_a_file_it_cannot_obfuscate_in_words():
    """A dropped `.txt` used to be staged as `input.lua` and handed to the engine, which answered
    in its own parser words (`PROMETHEUS: Parsing Error at Position 1:5 …`). Whether the file is
    Lua source is known here without running anything."""
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "notes.txt"
        src.write_text("hello\n", encoding="utf-8")
        r = subprocess.run([sys.executable, str(ROOT / "auto-obfuscate.py"), str(src),
                            "--out", str(Path(d) / "out"), "--no-desktop", "--no-roundtrip"],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert r.returncode == 2, (r.returncode, r.stdout[-600:], r.stderr[-400:])
        assert "副檔名是 .txt" in r.stdout, r.stdout[-600:]
        assert "沒有啟動任何工具" in r.stdout, r.stdout[-600:]
        assert "PROMETHEUS" not in r.stdout.upper(), r.stdout[-600:]
        assert not (Path(d) / "out").exists(), list(Path(d).rglob("*"))
        assert src.read_text(encoding="utf-8") == "hello\n"


def _v15_devirt():
    """The built-in v15 lifter as a module: its own header puts `core/` on sys.path, so the
    sibling imports (`backend`, `luasym`, `ir`) resolve the way the driver loads them."""
    path = ROOT / "core" / "obfuscators" / "luraph_v15" / "devirt.py"
    spec = importlib.util.spec_from_file_location("luraph_v15_devirt", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def t_a_captured_proto_that_was_never_lifted_says_so_where_the_status_is_read():
    """#295: a 170,950-byte Luraph v15 script delivered 75 bytes and the file said
    FULLY_RESOLVED. Measuring it (scratch/p639_guard295.log) showed that lift really was
    complete - one proto captured, one lifted - but nothing in the delivery could have *shown*
    that had it not been: a proto the trace captured and no walk ever entered leaves no
    unlifted block, no error and no fallback, so every counter stays at zero and `src/status.js`
    reads an empty guard list as a clean lift. The lift now accounts for every captured proto of
    the script's own VM and writes one `devirt: ...` guard per miss.

    Three things have to hold at once and none of them implies the others: the set difference
    (a captured proto the walk skipped), the wording the Node side counts, and the id space. The
    dump keys a captured proto by its proto number, or by `t<table id>` when the trace never gave
    it one (`runtime/envlog.luau`), and `pid_of_table` only knows the numbered half - so a lift
    that compared numbers alone called every unnumbered proto lost. Measured 2026-10-16 on
    `sample/9eccab05cff67267.lua`: 3 of the first 7 guards named a function the file had in
    fact delivered."""
    dv = _v15_devirt()
    assert dv.unreached_protos(["1", 2, "3"], {"1", "2"}) == ["3"]
    assert dv.unreached_protos([7, 8], {"7", "8"}) == [], "the two id spaces drifted apart"
    assert dv.unreached_protos(["t206"], {"t206"}) == [], "an unnumbered proto counted as lost"
    assert dv.unreached_protos(["t206", "t71"], {"t206"}) == ["t71"]
    assert dv.unreached_protos([], {"1"}) == []

    text = "\n".join(dv.unlifted_proto_stubs(["12", "34"]))
    assert text.count('error("devirt: proto #') == 2, text
    assert "local function proto_12_not_lifted(...)" in text, text
    assert "proto_t206_not_lifted" in "\n".join(dv.unlifted_proto_stubs(["t206"])), \
        "an unnumbered proto needs a legal identifier in its name"

    # read the classifier's own regexes out of the file that uses them: a wording change on
    # either side has to break this test, not silently un-count the guard
    js = (ROOT / "src" / "status.js").read_text(encoding="utf-8")

    def count_of(field):
        m = re.search(r"%s: count\(/(.*?)/g\)" % field, js)
        assert m, field
        return m.group(1)

    assert len(re.findall(count_of("otherDevirtGuards"), text)) == 2, "the guard is not counted"
    assert not re.search(count_of("unexploredSuccessors"), text), "counted in the wrong bucket"
    assert not re.search(count_of("runtimeStubs"), text), "read as a runtime stub"


def t_an_unreached_proto_is_lifted_from_the_capture_without_losing_its_guard():
    """#295's guard says a function is missing; the dump still holds that function's
    instructions, so the pass now lifts it standalone as well. Measured 2026-10-17 on
    `sample/9eccab05cff67267.lua`: 24 protos captured, 18 entered by the walk, 6 guarded,
    and 158 of those 6 protos' lines are a buffer XOR-decrypt loop the delivered file did
    not contain at all. Three decisions matter here and the test breaks them one at a time:
    the guard stays for every unreached proto (a body nobody entered does not make the run
    know the script called it - `classify()` counts guards, so dropping one would silently
    upgrade a PARTIALLY_RESOLVED file), a proto the lifter cannot read is skipped instead of
    guessed at, and the constant requests these bodies add are put back, because otherwise
    every file that ever lost a function would pay a fetch round for code nothing entered."""
    dv = _v15_devirt()

    class FakeDump:
        def __init__(self, protos):
            self.protos = protos
            # what `buffer_patches()` reads: the driver compares this between devirt rounds
            self.buf_patch = {}
            self.tab_patch = {}

    class FakeVm:
        def vmobj_of(self, cap):
            return object()

        def proto_of(self, cap):
            return object()

    class FakeProg:
        def __init__(self, protos, requests):
            self.dump = FakeDump(protos)
            self.requests = set(requests)

        def vm_of(self, cap):
            return FakeVm()

    def lifter(body=None, raises=False, per_call_s=0.0, asks=None, patches=None):
        def lift(self, *a, **k):
            import time as _t
            if per_call_s:
                _t.sleep(per_call_s)
            if raises:
                raise dv.Unsupported("no handler for this proto")
            if patches:
                # what a real lift does when it decrypts a string in place
                self.prog.dump.buf_patch.update(patches)
            if asks:
                # exactly what a real lift does to the program (`self.prog.requests |=
                # lf.requests`), so the pass's own restore is what this test measures
                self.prog.requests = self.prog.requests | set(asks)
            return list(body or [])

        return type("Lifter", (), {"__init__": lambda self, prog: setattr(self, "prog", prog) or None,
                                   "lift": lift})

    real = dv.FunctionLifter
    try:
        # 1. the body is written, labelled, and the caller's request set is restored
        dv._CAPTURE_WINDOW_END = None
        dv.FunctionLifter = lifter(["\treturn 1"], asks=["for,a,never-entered,proto"])
        prog = FakeProg({"7": {"self": 7}}, {"already,requested"})
        text = "\n".join(dv.captured_proto_blocks(prog, ["7"], budget_s=5))
        assert "local function proto_7_captured_never_entered(...)" in text, text
        assert "\treturn 1" in text, text
        assert dv.CAPTURED_PROTO % "7" in text, "the body has to say no traced instruction ran it"
        assert "1 of 1 unreached protos lifted from the capture" in text, text
        assert prog.requests == {"already,requested"}, \
            "a never-entered body must not add a fetch round to the run: %s" % (prog.requests,)

        # 2. unreadable proto -> no body at all, only the guard the caller already wrote
        dv._CAPTURE_WINDOW_END = None
        dv.FunctionLifter = lifter(raises=True)
        text2 = "\n".join(dv.captured_proto_blocks(FakeProg({"t206": {"self": 1}}, set()), ["t206"], 5))
        assert text2.strip() == "", "an unreadable proto must not produce a guessed body"
        assert "captured_never_entered" not in text2

        # 3. a proto the dump does not hold cannot be lifted either
        dv._CAPTURE_WINDOW_END = None
        dv.FunctionLifter = lifter(["\treturn 1"])
        assert dv.captured_proto_blocks(FakeProg({}, set()), ["9"], 5) == []

        # 4. an empty body is not a recovery
        dv._CAPTURE_WINDOW_END = None
        dv.FunctionLifter = lifter(["", "  "])
        assert dv.captured_proto_blocks(FakeProg({"3": {"self": 3}}, set()), ["3"], 5) == []

        # 5. the walk stops at its budget and says which proto it stopped at
        dv._CAPTURE_WINDOW_END = None
        dv.FunctionLifter = lifter(["\treturn 1"], per_call_s=0.05)
        many = [str(i) for i in range(200)]
        prog4 = FakeProg({k: {"self": k} for k in many}, set())
        text4 = "\n".join(dv.captured_proto_blocks(prog4, many, budget_s=0.2))
        assert "budget" in text4 and "0.2s" in text4, text4[-400:]
        assert text4.count("captured_never_entered(") < 200, "the walk ran past its budget"

        # 6. the window belongs to the devirt PROCESS, not to the call: `driver.py` lifts
        #    again on every full round, and a budget per round measured 2026-10-17 pushed a
        #    real 222 KB run past the Node-side `devirtTimeout`, killed the worker and
        #    delivered a 1,597 byte behaviour trace in place of 454,366 bytes of source.
        dv._CAPTURE_WINDOW_END = None
        dv.FunctionLifter = lifter(["\treturn 1"], per_call_s=0.05)
        dv.captured_proto_blocks(FakeProg({"1": {"self": 1}}, set()), ["1"], budget_s=0.1)
        import time as _t
        _t.sleep(0.15)
        spent = dv.captured_proto_blocks(FakeProg({"2": {"self": 2}}, set()), ["2"],
                                         budget_s=dv.CAPTURED_BUDGET_S)
        assert spent == [], "a later round must not reopen the window the first one spent"

        # 7. and the round decision itself must not see these bodies: `driver.py` compares
        #    `buffer_patches()` between devirt rounds (`same_patches`), so a patch set changed
        #    by a capture lift buys a whole extra full lift - measured 189.5s on
        #    `sample/9eccab05cff67267.lua`, the difference between converging in 367s and being
        #    SIGTERM'd at the 600s `devirtTimeout` and delivering a 1,597 byte trace.
        dv._CAPTURE_WINDOW_END = None
        dv.FunctionLifter = lifter(["\treturn 1"], patches={("a,b", 3): 120})
        prog6 = FakeProg({"5": {"self": 5}}, set())
        prog6.dump.buf_patch[("c,d", 1)] = 7
        prog6.dump.tab_patch[("e", "k")] = 2
        before = (dict(prog6.dump.buf_patch), dict(prog6.dump.tab_patch))
        body7 = "\n".join(dv.captured_proto_blocks(prog6, ["5"], budget_s=5))
        assert "proto_5_captured_never_entered" in body7, body7
        assert (dict(prog6.dump.buf_patch), dict(prog6.dump.tab_patch)) == before, \
            "a capture body must not change the patches the driver compares rounds on"
    finally:
        dv.FunctionLifter = real
        dv._CAPTURE_WINDOW_END = None

    # 8. and the wiring: the guard list and the capture bodies come from the same branch, or
    #    one of the two can vanish while the delivery still looks complete
    src = (ROOT / "core" / "obfuscators" / "luraph_v15" / "devirt.py").read_text(encoding="utf-8")
    window = src[src.index("if missed:"):src.index("if missed:") + 400]
    assert "unlifted_proto_stubs" in window and "captured_proto_blocks" in window, window


def t_an_unnumbered_proto_is_named_by_what_it_holds_not_by_the_trace():
    """The delivery names every proto the walk never entered, and until 2026-11-03 an
    unnumbered proto was named with the trace's own visit counter (`t<table id>`, written by
    `runtime/envlog.luau:4153`). Two consecutive runs of `sample/9eccab05cff67267.lua` on the
    released build therefore came back as different bytes - 449,936 B md5 427a40de31cb and
    449,928 B md5 3e77f17acd42 - and all sixteen differing lines were those identifiers
    (scratch/p687_proto_key_nondeterminism.log, scratch/bak/p687_evidence/keyrun1_out.lua and
    keyrun2_out.lua). The name now comes from what the proto holds, so dropping the same file
    twice gives the same file back, which is what every `md5 ==` gate here already assumes.

    Five things, none of which follows from another: a numbered proto keeps the script's own
    number, an unnumbered one keeps its name when the trace re-numbers it, two different
    protos do not fold onto one name, a proto the dump does not hold is still accounted for,
    and the list arrives in a content order because the trace order is the thing being
    removed.
    """
    dv = _v15_devirt()

    class FakeDump:
        def __init__(self, protos):
            self.protos = protos
            self.buf_patch = {}
            self.tab_patch = {}

    class FakeProg:
        def __init__(self, protos):
            self.dump = FakeDump(protos)

    def named(protos, pids):
        return dict(dv.missed_proto_names(FakeProg(protos), pids))

    moved = named({"t11": {"code": 7, "k": b"abc"}, "t999": {"code": 7, "k": b"abc"}},
                  ["t11"])
    other = named({"t11": {"code": 7, "k": b"abc"}, "t999": {"code": 7, "k": b"abc"}},
                  ["t999"])
    assert moved and other, (moved, other)
    assert list(moved.values()) == list(other.values()), \
        "the identifier moved with the trace key: %s vs %s" % (moved, other)
    one = list(moved.values())[0]
    assert re.fullmatch(r"s[0-9a-f]{12}", one), "an unnumbered proto is named by a content hash: %s" % one

    diff = named({"t1": {"code": 7}, "t2": {"code": 8}}, ["t1", "t2"])
    assert diff["t1"] != diff["t2"], "two protos holding different things share one name"

    # the shape being replaced is written by the trace itself: if that fallback changes spelling,
    # UNNUMBERED_KEY matches nothing and the delivery silently goes back to per-run identifiers
    luau = (ROOT / "runtime" / "envlog.luau").read_text(encoding="utf-8")
    at = luau.index("R.insert(protos,")
    assert '"t" .. ids[proto]' in luau[at:at + 200], luau[at:at + 200]
    assert dv.UNNUMBERED_KEY.match("t4153") and not dv.UNNUMBERED_KEY.match("4153")

    # content past the fold cap must still reach the identifier, and identical content must not
    # hand two protos one identifier: the capture writes a `local function` per proto, so a second
    # definition under the same name would shadow the first body
    # the two keys are the same length as the 48 others and sort after them, so the only thing
    # that tells these protos apart is the part the 48-entry cap drops
    big = {"k%03d" % i: 1 for i in range(dv.SIG_ITEMS)}
    pair = {"t1": dict(big, z001=1), "t2": dict(big, z002=2)}
    fwd = dict(dv.missed_proto_names(FakeProg(pair), ["t1", "t2"]))
    rev = dict(dv.missed_proto_names(FakeProg(pair), ["t2", "t1"]))
    assert fwd["t1"] == rev["t1"], \
        "which proto keeps the bare name is decided by the order the trace handed them over"
    assert re.fullmatch(r"s[0-9a-f]{12}", fwd["t1"]), fwd
    twins = FakeProg({"t1": dict(big, z001=1), "t9": dict(big, z001=1)})
    tn = [n for _, n in dv.missed_proto_names(twins, ["t9", "t1"])]
    assert len(set(tn)) == 2, "two protos share one identifier and shadow each other: %s" % tn
    assert re.fullmatch(r"s[0-9a-f]{12}", tn[0]) and tn[1] == tn[0] + "2", tn
    assert tn == [n for _, n in dv.missed_proto_names(twins, ["t1", "t9"])], \
        "the order the trace handed over still decides the identifiers"

    assert named({"12": {"code": 7}}, ["12"]) == {"12": "12"}, \
        "a proto the trace numbered already carries the script's own number"

    unheld = dv.missed_proto_names(FakeProg({}), ["t5", "t6"])
    assert [n for _, n in unheld] == ["unknown1", "unknown2"], unheld

    pairs = dv.missed_proto_names(FakeProg({"t1": {"code": 1}, "t2": {"code": 2},
                                           "7": {"code": 3}}), ["t2", "7", "t1"])
    got = [n for _, n in pairs]
    assert got == sorted(got), "the delivery order came from the trace, not from the content"

    # the wording the Node side counts still wraps the new identifier (#295's contract)
    js = (ROOT / "src" / "status.js").read_text(encoding="utf-8")
    guard = re.search(r"otherDevirtGuards: count\(/(.*?)/g\)", js)
    assert guard, "the guard regex is gone from src/status.js"
    text = "\n".join(dv.unlifted_proto_stubs(got))
    assert len(re.findall(guard.group(1), text)) == 3, text
    assert re.search(r"proto #s[0-9a-f]{12} was captured by the trace but never lifted", text), text

    # and the reader has to be told what an `s…` name is, without the note reading as a guard
    noted = "\n".join(dv.unlifted_proto_note(pairs) + dv.unlifted_proto_stubs(got))
    assert len(re.findall(guard.group(1), noted)) == 3, noted
    assert re.search(r"-- devirt: the names below are not the script's own proto numbers", noted), noted
    assert dv.unlifted_proto_note([("7", "7"), ("12", "12")]) == [], \
        "a fully numbered delivery gained a comment it never needed"


def t_the_conservation_triple_reaches_the_users_file_with_no_debug_switch():
    """2026-11-05 (p689): the `-- conservation: N protos captured, M lifted, K never entered` line
    used to be written only under `DEVIRT_DEBUG` (`core/obfuscators/luraph_v15/devirt.py`, the
    payload branch of `lift_program`). That made the daily depth ruler set the variable
    (`scratch/depth_measure.py`), which also switched on every other debug-only comment - and
    because those labels still followed the trace order, the same sample measured +380 B in one
    tree on 2026-11-04: the ruler's --zip flag only hashed the archive and still measured the tree it was run from, so scratch/p688_depth.log (454,739 B) and p688_depth_published.log (454,746 B) were the SAME tree, differing only by the debug-only "-- proto t71"/"-- proto t179" trace counter. Measured 2026-11-05 with --zip fixed: the 2026-11-04 archive delivers 450,311 B for this file and this tree delivers 450,557 B, both on the user path with no env override.
    The triple is a claim about THIS delivery, so it goes out on the user path now and the ruler
    reads what a user receives.

    Five things, none of which follows from another: the line is there with the variable absent;
    that same file also carries the loader-VM exclusion note (27 protos left out of the count), so
    a `FULLY_RESOLVED` header cannot hide what was excluded; the run still has no `-- VM … root
    proto #` debug comment in it; two runs of the same file give the same bytes back; and neither
    emit sits under a `DEVIRT_DEBUG` test in the source any more.
    """
    src = ROOT / "core" / "obfuscators" / "luraph_v15" / "devirt.py"
    body = src.read_text(encoding="utf-8", errors="replace").splitlines()
    emit = [i for i, l in enumerate(body) if 'out.append("-- conservation:' in l]
    assert len(emit) == 1, emit
    prev = [l for l in body[:emit[0]] if l.strip()]
    assert "DEVIRT_DEBUG" not in prev[-1], prev[-3:]
    # 同一輪（蘇格拉底 Q7）：被排除的載入器 VM 那行也不能只留在除錯路徑上——一份自己寫著
    # FULLY_RESOLVED 的交付如果悄悄把 27 支載入器原型體拿掉，使用者無從知道它排除了什麼。
    loader = [i for i, l in enumerate(body)
              if 'out.append("-- (Luraph loader VM' in l]
    assert len(loader) == 1, loader
    prev_l = [l for l in body[:loader[0]] if l.strip()]
    assert "DEVIRT_DEBUG" not in prev_l[-1], prev_l[-3:]

    sample = ROOT / "sample" / "5ae248d6527b5c01.lua"
    if not sample.is_file():
        raise AssertionError("the shipped Luraph v15 sample is missing: %s" % sample)
    env = dict(os.environ)
    env.pop("DEVIRT_DEBUG", None)
    env.pop("DEVIRT_LOADERS", None)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    texts = []
    with tempfile.TemporaryDirectory() as d:
        for run in ("a", "b"):
            out = Path(d) / run
            r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(sample),
                                "--no-desktop", "--out", str(out)],
                               capture_output=True, text=True, encoding="utf-8", errors="replace",
                               timeout=600, env=env)
            assert r.returncode == 0, (run, r.returncode, r.stdout[-700:], r.stderr[-300:])
            delivered = list(out.rglob("*.out.lua"))
            assert len(delivered) == 1, (run, delivered)
            texts.append(delivered[0].read_text(encoding="utf-8", errors="replace"))
    text = texts[0]
    assert "-- conservation: 1 protos captured, 1 lifted, 0 never entered" in text, text[:400]
    # 中間那個數可以大於第一個（它數這輪抬升完的所有原型體），所以那一行要自己解釋該讀哪個數
    assert "the number to read is the last one" in text, text[:600]
    # 被排除的載入器原型體要和使用者的檔案一起出廠，不是只在 DEBUG 側看得見
    assert "-- (Luraph loader VM" in text, text[:600]
    assert "27 protos: not part of the script, not lifted" in text, text[:600]
    assert not re.search(r"^-- VM .* root proto #", text, re.M), text[:400]
    assert texts[0] == texts[1], "two runs of the same file came back as different text"


def t_a_real_sample_that_skipped_27_loader_protos_is_not_signed_fully_restored():
    """p690 left this as the headline: the same 170,950 B real Luraph v15 input delivered 411 B
    whose very first line read `FULLY_RESOLVED (完全還原)` while its second line named 27 protos
    "not part of the script, not lifted". Measured 2026-11-07 over all three trees
    (scratch/p691_loader_vm_scan.json): 11 distinct deliveries carry that note, 5 distinct ones
    signed FULLY, and the excluded count is 27 on one input and 30 on another - so the note is
    this run's own accounting, not a proven property of Luraph's loader. The gate is written the
    only way that cannot be talked around: the number comes out of the regex src/status.js itself
    uses, and the rule is `number > 0 implies no FULLY_RESOLVED` on the file the pipeline handed
    over. Remove the cap in src/status.js and this is red; the byte-for-byte twin of the delivered
    body is what proves the cap only ever touches the claim, never the user's program."""
    m = load()
    js = (ROOT / "src" / "status.js").read_text(encoding="utf-8")
    guard = re.search(r"const EXCLUDED_PROTOS = /(.*?)/g;", js)
    assert guard, "the loader-VM exclusion regex is gone from src/status.js"
    sample = ROOT / "sample" / "5ae248d6527b5c01.lua"
    assert sample.is_file(), sample
    env = dict(os.environ)
    env.pop("DEVIRT_DEBUG", None)
    env.pop("DEVIRT_LOADERS", None)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "run"
        r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(sample),
                            "--no-desktop", "--out", str(out)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=600, env=env)
        assert r.returncode == 0, (r.returncode, r.stdout[-700:], r.stderr[-400:])
        delivered = list(out.rglob("*.out.lua"))
        assert len(delivered) == 1, delivered
        text = delivered[0].read_text(encoding="utf-8", errors="replace")

    excluded = sum(int(n) for n in re.findall(guard.group(1), text))
    assert excluded == 27, (excluded, text[:400])
    status = re.search(r"^-- Devirtualization status: (\w+)", text, re.M).group(1)
    assert status != "FULLY_RESOLVED", ("27 protos were skipped and the file still signed full", text[:400])
    assert status == "PARTIALLY_RESOLVED", status
    # the number has to be readable from the header, not only from a body comment two screens down
    top = text.splitlines()[:10]
    assert any(ln.startswith("-- Devirtualization status:") and "FULLY" not in ln for ln in top), top
    assert any(ln.rstrip().endswith(": 27") for ln in top), top
    assert any("Luraph" in ln and "not lifted" in ln for ln in top), top
    # and the user's program is untouched by all of that: same code, same conservation line
    assert 'print("hello")' in text, text[:400]
    assert "-- conservation: 1 protos captured, 1 lifted, 0 never entered" in text, text[:400]


def t_a_delivery_that_is_only_comments_loses_to_one_with_code():
    """#312. Measured 2026-10-18 on the frozen probe: the vendored Prometheus v1 tool re-emits
    every line it touches with its own `-- PHASE_BOUNDARY:INIT ` marker, so its whole output -
    our report header included - is Lua comments, and it had no statements in it at all. It still
    won the ranking because nothing in it reads as a shell and the mangled header kept the word
    PARTIALLY_RESOLVED. The guard is that a candidate with no program text can never outrank one
    that has some, while still being deliverable when it is the only thing the run produced."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        code = Path(d) / "has_code.lua"
        code.write_text("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
                        "-- 未還原的 runtime stub: 0\n"
                        "local function add(a, b) return a + b end\n"
                        "print(add(1, 2))\n", encoding="utf-8")
        commented = Path(d) / "all_comments.lua"
        commented.write_text("\n".join("-- PHASE_BOUNDARY:INIT " + ln
                                       for ln in code.read_text(encoding="utf-8").splitlines())
                             + "\n", encoding="utf-8")
        assert m.no_program_text(commented) is True, commented.read_text(encoding="utf-8")
        assert m.no_program_text(code) is False
        assert m.detect_obfuscators(commented) == m.detect_obfuscators(code) == []
        assert m.result_score(commented) > m.result_score(code), \
            "an all-comment artifact still outranks the step that left real statements behind"
        # two comment-only candidates still rank against each other on the old terms: the veto
        # demotes this shape, it never turns a run's only output into no output. The intact
        # header is what makes the second term of the tuple agree with the first here.
        full = Path(d) / "all_comments_full.lua"
        full.write_text("-- Devirtualization status: FULLY_RESOLVED (完全還原)\n"
                        "-- print('hello')\n", encoding="utf-8")
        assert m.no_program_text(full) and m.no_program_text(commented)
        assert m.result_score(full) < m.result_score(commented)
        # what the chain's own pick does with the measured shape: the step that left real
        # statements behind wins, so the file handed over opens with our status line
        assert min([code, commented, full], key=m.result_score) is code
        # a blank file and an unreadable path must not both read as "comments only": one is
        # nothing at all, the other is a read failure, and neither is a ranking veto
        empty = Path(d) / "empty.lua"
        empty.write_text("", encoding="utf-8")
        assert m.no_program_text(empty) is False
        assert m.no_program_text(Path(d) / "missing.lua") is False


def t_the_run_warns_when_what_it_hands_over_has_only_comments():
    """The other half of #312. The ranking puts an all-comment artifact behind anything with
    statements, so the only way such a file is delivered is when nothing in the run left code
    behind - and it still opens with `-- Devirtualization status:`, which is what a person who
    drags a file onto the shortcut reads as "restored". Measured 2026-10-18 on the frozen probe:
    the vendored Prometheus tool re-emits each line with its own `-- PHASE_BOUNDARY:INIT ` marker,
    and a 2,308-byte delivery of pure comments was what reached the folder. So the closing report
    names the shape. Neuter the notice and this is red; neuter the ranking term and the test
    above is red. What the notice does NOT do is refuse the delivery - the text is evidence the
    user keeps, not something to throw away."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        m.BASE = root
        src = root / "MyShell.lua"
        src.write_text("local LPH_ENCSTR = 1\n", encoding="utf-8")
        out_dir = root / "out"

        def fake(tool, s, out, dry, **kw):
            own = s.parent / "deob_output"
            own.mkdir(exist_ok=True)
            (own / f"{s.stem}.out.lua").write_text(
                "-- PHASE_BOUNDARY:INIT -- Devirtualization status: PARTIALLY_RESOLVED\n"
                "-- PHASE_BOUNDARY:INIT local x = 1\n", encoding="utf-8")
            return True

        m.run = fake
        m.discover_tools = lambda: [m.Tool("main_launcher", "fake own tool",
                                           ["x", "{input}"], mode="own")]
        m.pick = lambda tools, kind, obfs, order=None: tools
        rc, text = _run_main(m, [str(src), "--out", str(out_dir), "--no-desktop"])
        assert rc == 0, text[-800:]
        assert text.count("[!] 交出的這一份每一行都是註解") == 1, text[-900:]
        lines = text.splitlines()
        at_out = [i for i, ln in enumerate(lines) if ln.startswith("[輸出]")]
        at_note = [i for i, ln in enumerate(lines) if "[!] 交出的這一份每一行都是註解" in ln]
        assert at_out and at_out[-1] < at_note[0], lines[-8:]
        delivered = sorted(out_dir.glob("*.lua"))
        assert delivered, [p.name for p in out_dir.rglob("*")]
        assert m.no_program_text(delivered[0]), "warned about a file that does have statements"


def t_luauvmp_analyse_is_registered_as_a_container_reporter():
    """2026-10-20: luau-vmp-deobf sat in decompiler-tools/ since 2026-10-15 with no row in
    --list and no place in any route, so a Luraph or MoonVeil file never asked for it. The row
    that went in describes the shell only - the guard here is the wording, because the same
    package refuses to devirtualise these files and a label that hinted otherwise would be the
    #285 defect class wearing a new name."""
    m = load()
    table = {t.key: t for t in m.discover_tools()}
    if "luauvmp_analyse" not in table:
        raise AssertionError("luauvmp_analyse is not discovered on this machine")
    row = table["luauvmp_analyse"]
    assert "靜態容器分析" in row.label, row.label
    for must in ("不去虛擬化", "不多還原任何語句", "拆不出載體時不交檔"):
        assert must in row.label, (must, row.label)
    assert row.produces == "source" and row.needs == "source", (row.needs, row.produces)
    # it lifts nothing, so it must not carry the flag that means "this step's lift may be
    # incomplete" - that flag belongs to a step that claims to have restored code.
    assert row.unproven_lift is False, row.unproven_lift
    assert row.stdin_line is None


def t_luauvmp_analyse_runs_before_the_engines_that_need_the_shell():
    """Measured 2026-10-20: handed the restored file this analyser reports nothing at all
    (luraph-diagnose says detected=no, inspect finds 0 dispatch loops) because the shell it
    describes is gone by then. So the row has to sit in front of the engines that eat the
    shell, not behind them - and it may not displace them."""
    sig = json.loads((ROOT / "src" / "signatures.json").read_text(encoding="utf-8"))
    rows = sig["tool_order"]["by_verdict"]
    assert rows["luraph_v15"][0] == "luauvmp_analyse", rows["luraph_v15"]
    assert "main_launcher" in rows["luraph_v15"][1:], rows["luraph_v15"]
    assert rows["moonveil"][0] == "luauvmp_analyse", rows["moonveil"]
    assert rows["moonveil"][1:3] == ["moonveil_deobf", "main_launcher"], rows["moonveil"]


def t_luauvmp_analyse_refuses_without_writing_anything():
    """The refusal contract: no shell to describe means no file and a non-zero code, so the
    dispatcher hands the user's own bytes to the next step instead of an annotated copy of
    them. Without this the row would rewrite every clean script that passes through."""
    adapter = ROOT / "tools" / "luauvmp_analyse.py"
    assert adapter.is_file(), adapter
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "plain.lua"
        src.write_text("local a = 1\nprint(a)\n", encoding="utf-8")
        out = Path(d) / "chain" / "plain_luauvmp_analyse.lua"
        r = subprocess.run([sys.executable, str(adapter), str(src), str(out)],
                           capture_output=True, text=True, errors="replace", timeout=300)
        assert r.returncode != 0, (r.returncode, r.stdout, r.stderr)
        assert not out.exists(), out.read_text(encoding="utf-8", errors="ignore")[:200]


def t_luauvmp_analyse_keeps_the_body_and_the_banner_byte_for_byte():
    """When it does report, the only bytes it may add are Lua comments after the body: the
    brand detector reads the first 4096 bytes, so anything written in front of the script
    would change which engine the following steps are chosen for."""
    adapter = ROOT / "tools" / "luauvmp_analyse.py"
    sample = ROOT / "decompiler-tools" / "2-deobfuscators" / "MoonVeilDeobfuscator" \
        / "samples" / "raw-3.txt"
    if not sample.is_file():
        print("  SKIP t_luauvmp_analyse_keeps_the_body_and_the_banner_byte_for_byte "
              "(no bundled MoonVeil sample)")
        return
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "annotated.lua"
        r = subprocess.run([sys.executable, str(adapter), str(sample), str(out)],
                           capture_output=True, text=True, errors="replace", timeout=600)
        assert r.returncode == 0, (r.returncode, r.stdout[-400:], r.stderr[-400:])
        body = sample.read_bytes()
        got = out.read_bytes()
        assert got[:len(body)] == body, "the body was rewritten, not appended to"
        added = got[len(body):].decode("utf-8")
        for line in added.splitlines():
            if line:
                assert line.startswith("--"), line
        assert "[實測]" in added and "沒有多還原任何語句" in added, added[:300]
        # the console only sees the last stdout line, so that line has to carry the numbers
        assert "[實測] 容器分析" in r.stdout, r.stdout[-400:]



def _luauprotect_exe():
    """The vendored companion protector, or None on a machine without that folder."""
    cand = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luau-decompiler" / "bin"
    for name in ("luau-protect.exe", "luau-protect"):
        f = cand / name
        if f.is_file():
            return f
    return None


LP_PROBE_SRC = '-- built by the test below, on this machine, offline; the literals are the answer card\nlocal ServerName = "MeiTuan Happy Dog"\nlocal WelcomeMessage = "welcome to the arena"\nlocal secretToken = "X-Secret-AB7C9D"\n\nlocal function check_token(token)\n    if token == secretToken then\n        print("accepted for " .. ServerName)\n        return true\n    end\n    print(WelcomeMessage)\n    return false\nend\n\nlocal queue = { 12, 30, 7, 5 }\nlocal total = 0\nfor i = 1, #queue do\n    total = total + queue[i]\nend\nprint(check_token(secretToken), total, "Rex")\n'


def _luauprotect_build(work, exe, extra):
    """Run the vendored generator itself (offline, pinned seed) and hand back the carrier."""
    src = work / "probe.lua"
    src.write_text(LP_PROBE_SRC, encoding="utf-8")
    out = work / "carrier.luau"
    r = subprocess.run([str(exe), str(src), "-o", str(out), "--seed", "424242", *extra],
                       capture_output=True, text=True, errors="replace", timeout=120)
    assert r.returncode == 0 and out.is_file(), (r.returncode, r.stdout, r.stderr)
    return src, out


def t_luauprotect_unpack_is_registered_as_a_static_reader():
    """2026-10-21: the companion protector has been vendored inside the luau-decompiler folder
    since 2026-10-05, yet nothing in --list or in any route knew its name, so a luau-protect
    file was never asked for. The row that went in describes constants and instructions - the
    guard here is the wording again, because it does not devirtualise and a label hinting
    otherwise would be the #285 defect class wearing a new name."""
    m = load()
    table = {t.key: t for t in m.discover_tools()}
    if "luauprotect_unpack" not in table:
        raise AssertionError("luauprotect_unpack is not discovered on this machine")
    row = table["luauprotect_unpack"]
    assert "靜態拆殼器" in row.label, row.label
    for must in ("不去虛擬化", "種子對不上時不交檔", "不上傳任何東西"):
        assert must in row.label, (must, row.label)
    assert row.produces == "source" and row.needs == "source", (row.needs, row.produces)
    # it lifts no statements, so it must not carry the flag that means "this step's lift
    # may be incomplete" - that flag belongs to a step claiming to have restored code.
    assert row.unproven_lift is False, row.unproven_lift
    assert row.stdin_line is None


def t_luauprotect_unpack_routes_alone_because_chaining_was_measured():
    """The alone-routing is a measurement, not a taste: chained as
    `luauprotect_unpack -> main_launcher`, step 2 ran behaviour tracking over the analysis file
    and handed back a 665 B UNRESOLVED trace shell in place of the 36,208 B file (the `luast`
    row records the same failure mode - the ranking prefers a small shell over a real file). So
    this row stays one step, and no other verdict may reach it."""
    sig = json.loads((ROOT / "src" / "signatures.json").read_text(encoding="utf-8"))
    rows = sig["tool_order"]["by_verdict"]
    assert rows["luau_protect"] == ["luauprotect_unpack"], rows["luau_protect"]
    for verdict, order in rows.items():
        if verdict != "luau_protect":
            assert "luauprotect_unpack" not in order, f"the {verdict} row routes here"
    # detection reads the generator's own banner, not a shape this table invented for the test.
    rules = sig["signatures"]["luau_protect"]
    assert [r["where"] for r in rules] == ["banner", "token"], rules
    assert "Generated by luau-protect v" in rules[0]["re"], rules[0]


def t_luauprotect_unpack_recovers_the_literals_the_source_wrote():
    """The proof that this is a decoder and not a reporter: build a carrier here, offline, with a
    pinned seed, then require (a) the seed it was given is the seed it reports back, (b) every
    string literal the probe source wrote reappears in plaintext, (c) the numbers too, and (d)
    the user's bytes are still in front, byte for byte, with only Lua comments after them."""
    exe = _luauprotect_exe()
    adapter = ROOT / "tools" / "luauprotect_unpack.py"
    assert adapter.is_file(), adapter
    if exe is None:
        print("  SKIP t_luauprotect_unpack_recovers_the_literals_the_source_wrote "
              "(no vendored luau-protect on this machine)")
        return
    with tempfile.TemporaryDirectory() as d:
        work = Path(d)
        src, carrier = _luauprotect_build(work, exe, ["--max"])
        out = work / "unpacked.lua"
        r = subprocess.run([sys.executable, str(adapter), str(carrier), str(out)],
                           capture_output=True, text=True, errors="replace", timeout=600)
        assert r.returncode == 0, (r.returncode, r.stdout[-500:], r.stderr[-500:])
        body = carrier.read_bytes()
        got = out.read_bytes()
        assert got[:len(body)] == body, "the body was rewritten, not appended to"
        added = got[len(body):].decode("utf-8")
        for line in added.splitlines():
            if line:
                assert line.startswith("--"), line
        assert "種子=424242" in r.stdout, r.stdout[-400:]
        for lit in ("MeiTuan Happy Dog", "welcome to the arena", "X-Secret-AB7C9D",
                    "accepted for ", "print", "Rex"):
            assert ('"' + lit + '"') in added, f"literal {lit} never came back"
        for num in ("12", "30", "7", "5"):
            assert f"數值 {num}" in added, f"number {num} never came back"
        assert "沒有去虛擬化" in added and "[同價]" in added, added[:300]


def t_luauprotect_unpack_refuses_without_writing_anything():
    """No luau-protect banner means no file and a non-zero code, so the dispatcher hands the
    user's own bytes on untouched. Without this the row would annotate ordinary scripts."""
    adapter = ROOT / "tools" / "luauprotect_unpack.py"
    assert adapter.is_file(), adapter
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "plain.lua"
        src.write_text("local a = 1" + chr(10) + "print(a)" + chr(10), encoding="utf-8")
        out = Path(d) / "chain" / "plain_luauprotect_unpack.lua"
        r = subprocess.run([sys.executable, str(adapter), str(src), str(out)],
                           capture_output=True, text=True, errors="replace", timeout=300)
        assert r.returncode != 0, (r.returncode, r.stdout, r.stderr)
        assert not out.exists(), out.read_text(encoding="utf-8", errors="ignore")[:200]


def t_luauprotect_unpack_refuses_a_carrier_that_was_touched_after_build():
    """The generator's own integrity design says a wrong seed decrypts to garbage; that has to be
    this tool's refusal too, or it would print a confidently wrong instruction listing. One
    escaped byte is flipped in a real carrier and the tool must exit non-zero, write nothing,
    and say why."""
    exe = _luauprotect_exe()
    adapter = ROOT / "tools" / "luauprotect_unpack.py"
    if exe is None:
        print("  SKIP t_luauprotect_unpack_refuses_a_carrier_that_was_touched_after_build "
              "(no vendored luau-protect on this machine)")
        return
    with tempfile.TemporaryDirectory() as d:
        work = Path(d)
        _, carrier = _luauprotect_build(work, exe, ["--max"])
        raw = carrier.read_bytes()
        hits = list(re.finditer(rb"\\\d{3}", raw))[:3]
        assert len(hits) == 3, f"carrier carries too few escapes to test ({len(hits)})"
        for k, h in enumerate(hits):
            new = b"\\" + ("%03d" % ((int(h.group(0)[1:]) + 1) % 256)).encode()
            bad = work / ("tampered" + str(k) + ".luau")
            bad.write_bytes(raw[:h.start()] + new + raw[h.end():])
            out = work / ("out" + str(k) + ".lua")
            r = subprocess.run([sys.executable, str(adapter), str(bad), str(out)],
                               capture_output=True, text=True, errors="replace", timeout=300)
            assert r.returncode != 0, (k, r.returncode, r.stdout[-300:])
            assert not out.exists(), f"tampered carrier {k} still delivered a file"
            assert "拆不開" in (r.stderr + r.stdout), (r.stderr[-300:], r.stdout[-300:])


def t_luauprotect_unpack_refuses_naming_the_check_that_broke():
    """2026-10-21 (拆衛審計第 6 欄): the first audit set the dispatch-tree check to `if False:`
    and this file still stayed green - one flipped escape trips both refusals at once and the
    older assertion only read the shared 「拆不開」 prefix, so that red line had no guard of its
    own. The generator's plaintext (--no-encrypt) build decrypts nothing, so each broken shape
    here can only trip ONE check: an opcode moved off the carrier's own dispatch tree leaves the
    pool printable, and an unprintable pool leaves the code intact. Each refusal has to name the
    check that fired, which is what makes both red lines individually provable."""
    exe = _luauprotect_exe()
    adapter = ROOT / "tools" / "luauprotect_unpack.py"
    if exe is None:
        print("  SKIP t_luauprotect_unpack_refuses_naming_the_check_that_broke "
              "(no vendored luau-protect on this machine)")
        return
    with tempfile.TemporaryDirectory() as d:
        work = Path(d)
        src, carrier = _luauprotect_build(work, exe, ["--no-encrypt"])
        raw = carrier.read_bytes()
        text = raw.decode("latin-1")
        assert "_decrypt_module" not in text, "generator wrapped this build in the seed layer anyway"
        leaves = {int(m) for m in re.findall(r"if op == (\d+) then", text)}
        assert len(leaves) >= 8, sorted(leaves)
        off = next(v for v in range(255, 0, -1) if v not in leaves)

        # (a) 只有第一條指令的作業碼挪出這個封裝自己的分派樹，常數池保持明文
        head = 'local _P = {{c="'
        anchor = text.index(head) + len(head)
        first = re.match(r"\\(\d{3})", text[anchor:])
        assert first, repr(text[anchor:anchor + 8])
        bad = raw[:anchor] + ("\\%03d" % off).encode() + raw[anchor + 4:]
        f1, o1 = work / "offtree.luau", work / "offtree.out.lua"
        f1.write_bytes(bad)
        r1 = subprocess.run([sys.executable, str(adapter), str(f1), str(o1)],
                            capture_output=True, text=True, errors="replace", timeout=300)
        msg1 = r1.stdout + r1.stderr
        assert r1.returncode != 0 and not o1.exists(), (r1.returncode, msg1[-300:])
        assert "作業碼位元組" in msg1, msg1[-400:]
        assert "字串常數" not in msg1, msg1[-400:]

        # (b) 只有常數池全換成不可印位元組，指令碼一字未動
        c0, c1 = text.index("local _C"), text.index("local _P")
        pool = text[c0:c1]
        quoted = re.findall(r'"[^"\\\n]*(?:\\.[^"\\\n]*)*"', pool)
        assert quoted, pool[:200]
        nulled = re.sub(r'"[^"\\\n]*(?:\\.[^"\\\n]*)*"', r'"\\001\\002"', pool)
        f2, o2 = work / "badpool.luau", work / "badpool.out.lua"
        f2.write_bytes(raw[:c0] + nulled.encode("latin-1") + raw[c1:])
        r2 = subprocess.run([sys.executable, str(adapter), str(f2), str(o2)],
                            capture_output=True, text=True, errors="replace", timeout=300)
        msg2 = r2.stdout + r2.stderr
        assert r2.returncode != 0 and not o2.exists(), (r2.returncode, msg2[-300:])
        assert "字串常數" in msg2, msg2[-400:]
        assert "作業碼位元組" not in msg2, msg2[-400:]
        # only the pool region moved on that side: everything after it is byte-identical
        tail = raw[c1:]
        assert f2.read_bytes()[-len(tail):] == tail

        # (c) 從指令碼拿掉一整節：長度不再是 5 的倍數，而上游每節固定 5 bytes
        cut = raw[:anchor] + raw[anchor + 4:]
        f3, o3 = work / "shortcode.luau", work / "shortcode.out.lua"
        f3.write_bytes(cut)
        r3 = subprocess.run([sys.executable, str(adapter), str(f3), str(o3)],
                            capture_output=True, text=True, errors="replace", timeout=300)
        msg3 = r3.stdout + r3.stderr
        assert r3.returncode != 0 and not o3.exists(), (r3.returncode, msg3[-300:])
        assert "5 的倍數" in msg3, msg3[-400:]


def t_luauprotect_unpack_says_so_when_the_build_has_nothing_to_decrypt():
    """The upstream generator can switch its own crypto layer off (`--no-encrypt`). On that build
    there is no seed row and nothing was ever encrypted, so the honest line is 「這一包沒有加密層」;
    claiming a recovered seed there would be the #285 defect class - a number this tool never
    actually had - printed on a file the user trusts."""
    exe = _luauprotect_exe()
    adapter = ROOT / "tools" / "luauprotect_unpack.py"
    if exe is None:
        print("  SKIP t_luauprotect_unpack_says_so_when_the_build_has_nothing_to_decrypt "
              "(no vendored luau-protect on this machine)")
        return
    with tempfile.TemporaryDirectory() as d:
        work = Path(d)
        src, carrier = _luauprotect_build(work, exe, ["--no-encrypt"])
        assert b"_decrypt_module" not in carrier.read_bytes()
        out = work / "plain_unpacked.lua"
        r = subprocess.run([sys.executable, str(adapter), str(carrier), str(out)],
                           capture_output=True, text=True, errors="replace", timeout=600)
        assert r.returncode == 0, (r.returncode, r.stdout[-300:], r.stderr[-300:])
        added = out.read_bytes()[len(carrier.read_bytes()):].decode("utf-8")
        assert "這一包沒有加密層" in added, added[:400]
        assert "種子由載體自己的密文摺疊還原" not in added, added[:400]
        assert "種子=無加密層" in r.stdout, r.stdout[-400:]


def _i18n_headers(key: str) -> list[str]:
    """The exact strings `src/i18n.js` writes for one header key, in both languages. Tests that
    assert on what the pipeline says take the words from the file that says them, so a reword
    here fails the test instead of silently moving the goalposts under a ranking rule."""
    text = (ROOT / "src" / "i18n.js").read_text(encoding="utf-8")
    return re.findall(rf"{key}: '(.*?)',\n", text)


def t_jte_dec_is_registered_from_the_bundle_and_reads_a_51_chunk():
    """2026-11-01: jte/lua-decompiler (upstream commit feef0240, MIT + Apache-2.0, vendored under
    decompiler-tools/1-bytecode-decompilers/jte_lua_decompiler/, see its SOURCE.txt) is this
    round's new bytecode reader. Three things are guarded at once: that it is discovered from
    inside the bundle (same rule as unluac-rs - no PATH, no env var), that its argv is exactly
    the static `--decompile` mode that was measured, and NOT `--deobfuscate`/`--flatten`, which
    this round never proved so never routes, and that the label keeps the measured wording - a
    label quietly upgraded from "appended reader" to "the best engine" is the #285 defect class
    wearing friendlier words. The proof that it decompiles rather than reports runs offline here
    on a Lua 5.1 chunk already in the tree: the concatenation fixture comes back as the four
    `..` statements its own source wrote."""
    m = load()
    bc = m.BASE / "decompiler-tools" / "1-bytecode-decompilers"
    exe = bc / "jte_lua_decompiler" / "bin" / ("jte-lua-decompiler" + m.platform_candidates()[1])
    table = {t.key: t for t in m.discover_tools()}
    # the discovery rule holds even on a machine without the exe: named iff on disk, so nobody
    # gets a step that can only fail.
    assert ("jte_dec" in table) == exe.is_file(), (exe.is_file(), sorted(table))
    if not exe.is_file():
        print("  SKIP t_jte_dec_is_registered_from_the_bundle_and_reads_a_51_chunk "
              "(no vendored jte-lua-decompiler on this machine)")
        return
    row = table["jte_dec"]
    assert Path(row.argv[0]) == exe, row.argv
    assert row.argv[1:3] == ["{input}", "{output}"], row.argv
    assert row.argv[3:] == ["--decompile"], row.argv
    assert row.needs == "bytecode" and row.produces == "source", (row.needs, row.produces)
    assert row.timeout == 600 and row.stdin_line is None, row.timeout
    assert row.unproven_lift is False, "a plain bytecode reader must not carry the lift flag"
    for must in ("176,912", "697", "可讀總量 4,547,731 B", "47 支、那一輪最高的 unluac-rs 是 46 支",
                 "實際需要 161.5 秒", "派工給這一行的上限是 600 秒",
                 "attempt to perform arithmetic (add) on nil",
                 "棒次因此不排在最後", "插在 unluac-rs 之後當追加讀者",
                 "LuaJIT 那一列它放在 ljd 之前", "沒有」進 Luau 那兩列", "看得懂卻是錯的"):
        assert must in row.label, (must, row.label[:200])
    # the two A/B logs disagree on one 1.6 MB file because the probe's own cap was too tight;
    # the label has to name both logs, or it quotes one run's number as if it were the engine's
    for log in ("p686_jte_ab.log", "p686_jte_ab2.log", "p686_jte_scale.log"):
        assert log in row.label, log

    with tempfile.TemporaryDirectory() as d:
        src = bc / "luac-parser-rs" / "tests" / "lua51" / "concat-int.luac"
        assert src.is_file(), src
        assert m.detect_kind(src) == "lua_bytecode", m.detect_kind(src)
        out = Path(d) / "concat.lua"
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            ok = m.run(row, src, out, False)
        assert ok is True, buf.getvalue()[-500:]
        got = out.read_text(encoding="utf-8", errors="replace")
        for lit in ('.. 1', '.. 2', '.. 1337', '.. "test"'):
            assert lit in got, (lit, got[:200])
        # it reads the chunk and writes program text: no header of ours, no commented-out body
        assert not got.lstrip().startswith("--"), got[:120]
        assert m.no_program_text(out) is False and m.restore_status(out) == "", out


def t_jte_dec_sits_in_the_two_lua_rows_exactly_where_the_measurement_put_it():
    """The placement IS the finding, so it is data plus a test. `pool[-1]` (the last successful
    bytecode step) is what 主管線 re-flows, and a pipeline product outranks any external engine's
    raw text, so an appended new engine silently takes over the delivery: measured on
    scratch/p686_slot_pipe_ab.log, `xunlei/checkEnv.lua` went 24,250 B -> 51,140 B and
    `defense_witches/game.lua` went 176,912 B/8,453 行 -> a 697 B/26 行 behaviour trace. It is
    therefore named *inside* both rows and never last, which is what
    scratch/p686_slot_final_ab.log re-measured to md5-identical deliveries on all 9 runs. The
    Luau rows stay untouched for the reason recorded in `_by_kind_jte_why` (it passed the parse
    gate on our own v14 probe chunk and returned a file that dies at line 9 - understanding it
    wrongly is worse than not reading it)."""
    m = load()
    by_kind = m.SIG["tool_order"]["by_kind"]
    assert by_kind["lua_bytecode"] == ["unluac_rs", "jte_dec", "clua_decompiler", "unluac"], \
        by_kind["lua_bytecode"]
    assert by_kind["luajit_bytecode"] == ["jte_dec", "ljd", "unluac"], by_kind["luajit_bytecode"]
    for row in ("luau_bytecode", "luau_bytecode_risky"):
        assert "jte_dec" not in by_kind[row], f"{row} gained the engine that misreads Luau"
    # the never-last rule, stated as the guard rather than left to the exact rows above
    assert by_kind["lua_bytecode"][-1] != "jte_dec", by_kind["lua_bytecode"]
    assert by_kind["luajit_bytecode"][-1] != "jte_dec", by_kind["luajit_bytecode"]
    # on the Lua row the floor that unluac-rs provides (external text scoring first) is kept,
    # so the new reader can only ever be an addition, never a replacement
    assert by_kind["lua_bytecode"][0] == "unluac_rs", by_kind["lua_bytecode"]

    why = m.SIG["tool_order"]["_by_kind_jte_why"]
    for must in ("pool[-1]", "176,912 B/8,453 行", "697 B/26 行", "no_lifter_ran",
                 "p686_slot_pipe_ab.log", "p686_slot_final_ab.log", "111122223333.0",
                 "attempt to perform arithmetic (add) on nil", "17,993 B 對 22,938 B"):
        assert must in why, must
    # and the record that the veto is a safety net, not a licence to move it last: measured with
    # the veto in place, the last-slot wiring still delivers 106,950 B against 176,912 B
    for must in ("106,950", "安全網", "p686_neuter_jte_guards.log"):
        assert must in why, must
    # anti-overclaim guard (p686 three-way review): the middle slot is a *mechanical* floor, and
    # 49 samples never reached it (`jte 獨交 0` in all four kinds). The wording must keep saying
    # which measured thing it is - never that the new engine carried a file nobody else could.
    for must in ("獨交 0", "p686_jte_ab2.log", "機制上的下限位置"):
        assert must in why, must
    assert "把可讀文字撐住" not in why
    # Reviewer C, p686: the guard above only bans one *exact* phrase, and nothing pinned the
    # true capability - so deleting the honest positive sentence would also "pass". Both halves
    # are now required: the measured wins (3 of 49) and the one kind where it really outranks
    # another working reader (`luajit_bytecode` ahead of `ljd`, 2/2 bytecode samples).
    for positive in ("勝 3", "luajit_bytecode"):
        assert positive in why, positive
    # and every remaining 撐住 has to sit inside a negation, measured not by phrase but by the
    # clause around it (an affirmative "撐住過東西" is exactly what shipped by accident today)
    for i in [k for k in range(len(why)) if why.startswith("撐住", k)]:
        window = why[max(0, i - 34):i + 12]
        assert any(n in window for n in ("不能宣稱", "還沒有", "沒有「", "只能宣稱")), window

    def mk(key):
        return m.Tool(key, key, ["/bin/" + key, "{input}", "{output}"],
                      needs="bytecode", produces="source", timeout=5)

    tools = [mk(k) for k in ("main_launcher", "unluac", "jte_dec", "clua_decompiler",
                             "unluac_rs", "ljd")]
    got = [t.key for t in m.pick(tools, "lua_bytecode", [])]
    assert got == ["unluac_rs", "jte_dec", "clua_decompiler", "unluac", "main_launcher"], got
    got = [t.key for t in m.pick(tools, "luajit_bytecode", [])]
    assert got == ["jte_dec", "ljd", "unluac", "main_launcher"], got
    # a machine without the exe loses the step and keeps today's plan (no failing placeholder)
    got = [t.key for t in m.pick([t for t in tools if t.key != "jte_dec"], "lua_bytecode", [])]
    assert got == ["unluac_rs", "clua_decompiler", "unluac", "main_launcher"], got
    # and a caller who wants it first still can - the table is a default, not a cage
    got = [t.key for t in m.pick(tools, "lua_bytecode", [], ["jte_dec", "unluac_rs"])]
    assert got[:2] == ["jte_dec", "unluac_rs"], got


def t_a_trace_that_says_no_lifter_ran_never_covers_a_decompiled_script():
    """The delivery-level veto added with the new engine, and the fix for the collapse above.
    `src/status.js` writes two different claims over a behaviour trace, and only one of them
    means "nothing was decoded here": `hdrNoDevirt` (沒有經過去虛擬化 / never devirtualized) says
    no lifter ever ran, so the body is just the lines the VM executed - on the vendored
    `defense_witches/game.lua` that was 697 B / 26 行 sitting on top of the 176,912 B / 8,453 行
    script the previous step had already decompiled, and it won the ranking because its own
    header gave it a better rank than an external tool's raw text. Byte size is not the rule
    (a real partial lift is legitimately small); the pipeline's own words are. The positive
    controls here are the load-bearing part: `hdrTrace` means a devirtualization started and did
    not finish, and `hdrTraceFailed` keeps the user's own script - neither is vetoed, or this
    would bury honest partial restores, which is the outcome #295 exists to prevent."""
    m = load()
    no_devirt = _i18n_headers("hdrNoDevirt")
    trace = _i18n_headers("hdrTrace")
    failed = _i18n_headers("hdrTraceFailed")
    assert len(no_devirt) == 2 and len(trace) == 2 and len(failed) == 2, \
        (no_devirt, trace, failed)

    external = ("local x = 1\nfunction f(a) return a .. x end\nprint(f(2))\n" * 6)
    with tempfile.TemporaryDirectory() as d:
        def w(name, header, body):
            p = Path(d) / name
            text = "-- Devirtualization status: PARTIALLY_RESOLVED\n"
            if header:
                text += f"-- {header}\n"
            p.write_text(text + body, encoding="utf-8")
            return p

        vetoed = [w(f"never{i}.lua", h, "print(1)\n") for i, h in enumerate(no_devirt)]
        kept = [w(f"partial{i}.lua", h, "print(1)\n") for i, h in enumerate(trace)]
        kept += [w(f"failed{i}.lua", h, "print(1)\n") for i, h in enumerate(failed)]
        plain = Path(d) / "external.lua"
        plain.write_text(external, encoding="utf-8")

        for p in vetoed:
            assert m.no_lifter_ran(p) is True, p.name
        for p in kept:
            assert m.no_lifter_ran(p) is False, f"{p.name} is a real partial, do not bury it"
        assert m.no_lifter_ran(plain) is False, "an external engine writes no such header"

        # the veto has to decide the ranking, and it has to be the term that decides it
        for p in vetoed:
            assert m.result_score(p) > m.result_score(plain), (p.name, m.result_score(p),
                                                              m.result_score(plain))
            without = m.result_score(p)[:1] + m.result_score(p)[2:]
            assert without < m.result_score(plain)[:1] + m.result_score(plain)[2:], \
                f"{p.name}: the trace wins without the veto term, so the term is load-bearing"
        for p in kept:
            assert m.result_score(p) < m.result_score(plain), \
                f"{p.name} came out of 主管線 and must still outrank raw text"

        # unreadable input answers False: a veto over a ranking, not a way to hide a delivery
        assert m.no_lifter_ran(Path(d) / "不存在的檔.lua") is False

    src = (ROOT / "auto-decompile.py").read_text(encoding="utf-8")
    assert "主管線這一次交回的只是行為追蹤" in src, \
        "the ranking must say so on the console, not only decide it silently"
    assert "NO_LIFTER_RE" in src and "trace_only" in src


def t_the_bytecode_reading_group_stops_at_a_ceiling_above_the_measured_worst_case():
    """等待時間這一軸在 2026-11-01 沒有任何閘門（那天報告第 6 節自己承認的）。今天的補法是先歸因、
    再設上限，而**歸因兩次**：第一次（scratch/p687_wait_profile.log，空載單跑）量到本樹最大的純
    位元組碼 JX3_BF_Quest_Data.lua（1,602,043 B）牆鐘 185.5 秒、四台讀者 181 秒（unluac-rs 16 +
    jte_dec 88 + clua 74 + unluac 3）、主管線自己 0.5 秒 —— 昨天那句「指向我們這一側對 1.87 MB
    文字的後續處理」因此是錯的，在這裡撤回。
    第二次歸因是今天自己的上限咬人之後做的（scratch/p687_ceiling_load.log）：同一支檔 2 台同時跑
    344.8 秒、4 台同時跑 761.2-762.7 秒，而 7 次「不砍」全部交回同一份 2,081,849 B。把 cut 設在
    空載值的 1.5 倍（=300 秒）時，機器一忙就砍掉棒次最後的 `unluac`，而那正是這支檔的贏家，
    交付掉到 1,806,115 B（−275,734 B）。被 cut 少派的永遠是「還沒跑的那一步」，所以餘裕必須跟著
    檔案大小走。這一格因此釘四件事：地板值／每 KiB／天花板三個數字的推導、它在實測併發最壞值之上、
    警告與少派是兩條不同的線、以及兩條都能被環境變數壓低（拆衛用）。"""
    m = load()
    idle_readers_s = 181          # p687_wait_profile.log：空載單跑，四台讀者合計
    loaded_4way_wall_s = 763      # p687_ceiling_load.log：4 台同時跑，最慢那台的牆鐘
    subject_bytes = 1602043       # JX3_BF_Quest_Data.lua

    # (1) 警告那一條 = 空載實測最壞值，而且它不少派任何一步
    assert m.READER_WARN_S == idle_readers_s, m.READER_WARN_S
    # (2) 硬性那一條是「地板 + 每 KiB 一秒 + 天花板」，三個數字各自有出處
    assert m.READER_CEILING_BASE_S == 300 and m.READER_CEILING_PER_KB_S == 1 \
        and m.READER_CEILING_MAX_S == 1800, (m.READER_CEILING_BASE_S,
                                             m.READER_CEILING_PER_KB_S,
                                             m.READER_CEILING_MAX_S)
    kb = subject_bytes // 1024
    assert m.reader_ceiling(subject_bytes) == min(m.READER_CEILING_MAX_S, kb), \
        m.reader_ceiling(subject_bytes)
    # 小檔吃地板值，不因「大檔的公式」被砍；大檔吃每 KiB 一秒；再大才有天花板
    assert m.reader_ceiling(219) == m.READER_CEILING_BASE_S, "219 B 的控制組不該被公式縮小"
    assert m.reader_ceiling(66456) == m.READER_CEILING_BASE_S, "game.lua 那一級要有地板值"
    assert m.reader_ceiling(4 * 1024 * 1024) == m.READER_CEILING_MAX_S, "天花板要在某處落下"
    sizes = (219, 66456, subject_bytes, 2 * 1024 * 1024, 4 * 1024 * 1024)
    assert all(m.reader_ceiling(a) <= m.reader_ceiling(b) for a, b in zip(sizes, sizes[1:])), \
        "預算必須隨檔案大小單調不減，否則大檔反而先被砍"
    # 這格是今天那 275,734 B 的直接防堵：預算必須落在**併發實測**之上，不只是落在空載之上
    assert m.reader_ceiling(subject_bytes) > loaded_4way_wall_s, \
        f"上限 {m.reader_ceiling(subject_bytes)} 不高於 4 台併發實測 {loaded_4way_wall_s}，它會改變交付"
    assert m.reader_ceiling(subject_bytes) >= 2 * loaded_4way_wall_s, \
        "至少兩倍餘裕：實測是 4 台，機器可能更忙"
    assert m.reader_ceiling(subject_bytes) > idle_readers_s, "硬性值必須在空載最壞值之上"

    old = {k: os.environ.get(k) for k in (m.READER_CEILING_ENV, m.READER_WARN_ENV)}
    try:
        # 環境值是整個取代公式，不是加減 —— 拆衛要把任何大小都壓到一步不派
        os.environ[m.READER_CEILING_ENV] = "1"
        assert m.reader_ceiling(subject_bytes) == 1, "環境值沒被讀，那拆衛就拆不到任何東西"
        assert m.reader_ceiling(219) == 1, "地板值不能蓋過明確設定的環境值"
        os.environ[m.READER_CEILING_ENV] = "不是數字"
        assert m.reader_ceiling(subject_bytes) == min(m.READER_CEILING_MAX_S, kb), \
            "壞值要退回依大小推導的內建值，不能變成 0"
        os.environ[m.READER_CEILING_ENV] = "-5"
        assert m.reader_ceiling(subject_bytes) == 0, "負數按 0 處理：0 表示一步都不派工"
        del os.environ[m.READER_CEILING_ENV]
        os.environ[m.READER_WARN_ENV] = "7"
        assert m.reader_warn() == 7, "警告那一條也要能被壓低，才拆得動"
        os.environ[m.READER_WARN_ENV] = "不是數字"
        assert m.reader_warn() == m.READER_WARN_S
        os.environ[m.READER_WARN_ENV] = "-1"
        assert m.reader_warn() == 0
        del os.environ[m.READER_WARN_ENV]
        assert m.reader_warn() == m.READER_WARN_S
    finally:
        for k, v in old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    src = (ROOT / "auto-decompile.py").read_text(encoding="utf-8")
    assert "[上限]" in src, "到達上限要在控制台講出來，不能靜靜少派一台"
    # 「不必執行（前面已完全還原）」和「沒派工（已達時間上限）」是兩件事；加進同一個數字會讓
    # [總結] 那句說明變得不實（`[跳過]` 有兩義是 2026-11-01 點名、仍開著的那條）
    assert "capped = 0" in src and "len(chosen) - skipped - capped" in src, \
        "上限跳過要自成一格計數，不能混進 skipped 那個「已完全還原」的數字"
    # 同一趟量測（scratch/p687_flow_tree.log 的提醒那格）抓到的第三義：`pool` 空白了也會印
    # `[跳過]`，但那一句既不是「已完全還原」也不是時間上限，而它之前不計任何數 -> [總結] 的分母
    # 把一步沒東西可讀的派工算成有派工。今天把它拆成第三格計數。
    assert "noinput = 0" in src and "noinput += 1" in src, \
        "「前面沒有產生這種輸出」那一格要自己計數"
    assert "len(chosen) - skipped - capped - noinput" in src, \
        "分母要扣掉它，否則 [總結] 那句「x/y 成功」把沒跑的也算進 y"
    assert "另有 {noinput} 步沒有東西可讀" in src, "第三義要有一句自己的話，不能借用前兩句的措辭"
    # 第四義：`[慢]` 講的是「等比實測最壞值久」，但那一步**有派工**，所以它既不在分母裡、
    # 也不能借用上面任何一句的話。今天缺的就是這條——只有砍、沒有講，於是砍錯也沒人知道。
    assert "[慢]" in src and "slow += 1" in src, "超過實測最壞值要在控制台講出來"
    assert "- skipped - capped - noinput - slow" not in src and "- slow" not in src, \
        "警告那一格不準進分母：它沒有少派任何一步"
    assert "這一步照樣派工" in src, "警告那一句要講明它不影響派工，否則跟 [上限] 分不開"
    assert "這一次的交付因此可能比機器空著時小" in src, \
        "真的少派一步時要講出代價，不能只講『前面交回的文字照舊交付』"


def t_luad_inspect_is_registered_and_refuses_without_writing_anything():
    """今天進場的 luad 結構檢視器（上游 dweekly/luad 0.4.1，MIT＋Apache-2.0，HEAD 1973cf08）。
    它交回的是結構報表、不是原始碼，所以它**不在任何 by_kind 棒次列裡** —— 這一支就釘這件事，
    加上「不是已知位元組碼時非零結束、不寫檔」那條輸出契約（先例：luauprotect_unpack 同款契約）。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "luad_inspect" in tools, sorted(tools)
    t = tools["luad_inspect"]
    assert t.needs == "bytecode" and t.produces is None and t.mode == "own", \
        (t.needs, t.produces, t.mode)
    # 不交原始碼的東西不能進排名列：進了就可能把用戶的交付換成一份結構報表
    for kind, row in m.SIG["tool_order"]["by_kind"].items():
        assert "luad_inspect" not in row, f"{kind} 這一列不該有它：{row}"
    exe = next((p for p in [ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luad" / "bin" /
                            ("luad.exe" if os.name == "nt" else "luad")] if p.is_file()), None)
    assert exe is not None, "隨附的 luad 二進位要在樹裡，否則這一列只是宣稱"
    wrapper = ROOT / "tools" / "luad_inspect.py"
    assert wrapper.is_file()

    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "probe_luad_inspect.lua"
        # 一份可讀的 Lua 原始碼不是位元組碼：上游認不出檔頭，我們這一側就不交檔
        src = Path(d) / "readable.lua"
        src.write_text("print('not a chunk')\n", encoding="utf-8")
        r = subprocess.run([sys.executable, str(wrapper), str(src), str(out)],
                           capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=180)
        assert r.returncode != 0, f"不是位元組碼也交檔了：{r.stdout[:200]}"
        assert not out.exists() and not out.with_suffix(".json").exists(), \
            "拒絕時要連一份半成品都不留"

        # 正向對照：這一棵樹自己看得到的真 5.1 位元組碼，要交回一份講得出數字的報表
        chunk = next((q for q in (ROOT / "decompiler-tools").rglob("*.lua")
                      if q.stat().st_size > 2000 and q.read_bytes()[:4] == b"\x1bLua"), None)
        assert chunk is not None, "這棵樹找不到任何 5.1 位元組碼樣本，正向對照無從做起"
        out2 = Path(d) / "real_luad_inspect.lua"
        r2 = subprocess.run([sys.executable, str(wrapper), str(chunk), str(out2)],
                            capture_output=True, text=True, encoding="utf-8",
                            errors="replace", timeout=180)
        rep = out2.with_suffix(".json")
        assert r2.returncode == 0 and rep.is_file(), f"真位元組碼這側沒交檔 rc={r2.returncode}"
        data = json.loads(rep.read_text(encoding="utf-8"))
        assert data["dialect"] and data["verdict"], data
        assert data["main_proto"]["instructions"] > 0, data["main_proto"]
        # 它必須在檔案裡自己講清楚「這是結構、不是原始碼」，否則用戶會讀成一次還原
        text = rep.read_text(encoding="utf-8")
        assert "STRUCTURE report" in text, text[:400]


def t_tovek_reads_v12_and_is_refused_a_place_in_the_ranking_rows():
    """2026-11-05 進場的 Tovek luau-lifter V2.7（上游 Kiet1308/Tovek，MIT，HEAD a7072017，本機
    以 nightly-2026-06-15 建置）。它是 Luau 位元組碼的第四位讀者，也是這棵樹裡唯一一台自己宣稱
    讀得動 v4-v14 的；實測（scratch/p689_tovek_ab.log）在它讀得到的每一支都過 bin/luau-ast.exe
    那道只解析不執行的閘門，但它讀不了 BCVersion 3（凍結語料 29 支裡 24 支是 v3），整批 15,274 B
    對現行鏈的 40,138 B、逐支 0 勝 —— 所以它**不在任何棒次列裡**，這一支先釘這句話，再釘它實際
    交出的東西：v12 的真實 chunk 要交回帶原始局部名的文字，而 v3 那一側要非零結束、不寫檔。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "tovek_dec" in tools, sorted(tools)
    tk = tools["tovek_dec"]
    assert tk.needs == "bytecode" and tk.produces == "source" and tk.mode == "stdout", \
        (tk.needs, tk.produces, tk.mode)
    # 交得出原始碼卻在實測上沒贏過任何一支的，不能進排名列：進了只會替用戶換一份更小的檔案，
    # 還要多花一趟執行時間。要它得自己點名。
    for kind, row in m.SIG["tool_order"]["by_kind"].items():
        assert "tovek_dec" not in row, f"{kind} 這一列不該有它：{row}"
    for verdict, row in m.SIG["tool_order"].get("by_verdict", {}).items():
        assert "tovek_dec" not in row, f"by_verdict 的 {verdict} 這一列不該有它：{row}"
    assert "--order tovek_dec" in tk.label, "描述要告訴使用者怎麼把它點名出來"

    vendored = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "Tovek"
    assert (vendored / "SOURCE.txt").is_file(), "vendored 資料夾要先有出處檔（第 6 步第 2 條）"
    assert (vendored / "LICENSE.txt").is_file(), "上游授權副本要在樹裡"
    src_txt = (vendored / "SOURCE.txt").read_text(encoding="utf-8", errors="replace")
    assert "a70720174f61028af9e38e8f6761d18c422c0bc7" in src_txt, "釘的 SHA 要和派工讀的那份一致"
    assert "864fa522768722558cb107681a70dd280699dca98a59d5177dad8bba50539bac" in src_txt
    exe = next((p for p in (vendored / "bin" / ("luau-lifter.exe" if os.name == "nt"
                                                else "luau-lifter"),) if p.is_file()), None)
    assert exe is not None, "隨附的 luau-lifter 二進位不在樹裡，那這一列只是宣稱"

    v12 = (ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luau-decompiler" / "crates"
           / "luau-core" / "tests" / "fixtures" / "v10plus" / "loop_v12.luac")
    assert v12.is_file(), "上游隨附的 v12 真 chunk 要在樹裡，否則正向對照無從做起"
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "run"
        r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(v12),
                            "--order", "tovek_dec,luau_dec,main_launcher", "--no-desktop",
                            "--no-provision", "--out", str(out)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=600)
        assert r.returncode == 0, (r.returncode, r.stdout[-700:], r.stderr[-300:])
        assert "[執行] [1/3] Tovek luau-lifter" in r.stdout, r.stdout[-700:]
        step = sorted(out.rglob("*_tovek_dec.lua"))
        assert len(step) == 1, step
        text = step[0].read_text(encoding="utf-8", errors="replace")
        # 它交的是讀得懂的原始碼，不是一份結構報表：原名與算術都要在
        assert "local sum = 0" in text and "sum += i * 2" in text, text[:400]
        assert "ipairs" in text and "print" in text, text[:400]
        ast = ROOT / "bin" / "luau-ast.exe"
        if ast.is_file():
            pr = subprocess.run([str(ast), str(step[0])], capture_output=True, text=True,
                                encoding="utf-8", errors="replace", timeout=120)
            assert pr.returncode == 0, (pr.returncode, pr.stdout[-300:], pr.stderr[-300:])

        # 負向：BCVersion 3 不在上游實作的區間裡，它要當場拒絕、stdout 一個字都不給。
        # 哪一檔是 v3 由這棵樹自己的分類器回答（detect_kind / luau_version），不在測試裡重打 magic bytes。
        v3 = next((q for q in sorted((ROOT / "decompiler-tools").rglob("*"),
                                     key=lambda p: p.stat().st_size if p.is_file() else 0)
                   if q.is_file() and m.detect_kind(q) == "luau_bytecode"
                   and m.luau_version(q) == 3), None)
        assert v3 is not None, "這棵樹找不到 v3 的 Luau chunk，負向對照無從做起"
        neg = subprocess.run([str(exe), str(v3)], capture_output=True, text=True,
                             encoding="utf-8", errors="replace", timeout=120)
        assert neg.returncode != 0, f"讀不懂的檔它也交檔了：{neg.stdout[:200]}"
        assert neg.stdout.strip() == "", "拒絕時 stdout 要留空，否則用戶會拿到半份文字"


def t_opsleuth_repairs_a_renumbered_project_and_refuses_when_the_table_is_incomplete():
    """2026-11-04 進場的 opsleuth（上游 zzoraemon043/opsleuth 0.2.0，MIT，HEAD b37f39c0）。

    它修的是「作業碼被重新編號」的 Lua 5.1 位元組碼：保護器把指令集的編號洗掉重排，這一棵樹
    原本的讀者對這種檔一份都交不出來（scratch/p688_opsleuth_e2e_dev.log 的 B 側：rc=1、0 份、
    0 B），加上這一棒之後 7/7 支的交付與「直接讀 stock 原件」的基準逐字相同。四件事各自成立，
    少任何一件這一列就只是宣稱：
      1. 修好的檔案要與 stock 原件**逐位元組相同**（不是看起來像）；
      2. 表推不齊時不交檔 —— 逐尺寸實測（scratch/p688_opsleuth_batch.log）：1 支推 27 欄（24 欄對）、
         2 支 32（29 對）、3 到 6 支都停在 37（36 對），7 支才 38/38 全對，而錯的表修出來的檔案照樣過
         上游自己的 verify、照樣被讀者解成通順卻不是原腳本的文字；
      3. LuaJIT 2.1 一律拒絕（實測 62/85 欄、5 欄接到別的指令、7 支只有 1 支修回與 stock 相同）；
      4. 本來就是標準表的檔案不準被動（修完與原檔相同 → 不交檔）。
    樣本是上游自己的產生器（`scramble`）產的、真值也在它手上，所以這裡不需要相信任何描述。
    """
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "opsleuth" in tools, sorted(tools)
    t = tools["opsleuth"]
    assert t.needs == "bytecode" and t.produces == "bytecode" and t.mode == "file", \
        (t.needs, t.produces, t.mode)
    for row_name in ("by_kind", "by_verdict"):
        for kind, row in m.SIG["tool_order"][row_name].items():
            assert "opsleuth" not in row, f"{row_name}.{kind} 這一列不該有它：{row}"

    up = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "opsleuth"
    corpus = up / "tests" / "data"
    wrapper = ROOT / "tools" / "opsleuth_repair.py"
    assert wrapper.is_file() and (up / "opsleuth" / "cli.py").is_file(), \
        "隨附的上游與外層都要在樹裡，否則這只是宣稱"
    five1 = sorted(p for p in (corpus / "luac51").iterdir() if p.is_file()) if (
        corpus / "luac51").is_dir() else []
    # 這一棵樹把上游連同它的測試語料一起出貨（SOURCE.txt 記了為什麼留），所以語料不在就是樹壞了，
    # 不是「跳過」：上一版在這裡 print 後 return，缺 fixture 時這條照樣綠，等於假安全感。
    assert len(five1) >= 2, "上游隨附的 5.1 語料不在樹裡（%s）：這一列無法自證，要紅不要跳" % (
        corpus / "luac51")

    def scramble(files, dest, seed):
        return subprocess.run([sys.executable, "-X", "utf8", "-m", "opsleuth", "scramble",
                               *[str(f) for f in files], "-o", str(dest), "--seed", seed],
                              cwd=str(up), capture_output=True, text=True, encoding="utf-8",
                              errors="replace", timeout=300)

    def repair(src, out):
        return subprocess.run([sys.executable, "-X", "utf8", str(wrapper), str(src), str(out)],
                              cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8",
                              errors="replace", timeout=600)

    with tempfile.TemporaryDirectory() as d:
        d = Path(d)
        proj, solo = d / "proj", d / "solo"
        proj.mkdir(); solo.mkdir()
        assert scramble(five1, proj, "7").returncode == 0, "上游自己的樣本產生器就跑了"
        arts = sorted(p for p in proj.iterdir() if p.is_file())
        first = five1[0]

        got = proj / "repaired.lua"
        r = repair(arts[0], got)
        assert r.returncode == 0 and got.is_file(), \
            "整批一起解時它必須交檔：rc=%s %s" % (r.returncode, r.stdout[-400:])
        assert got.read_bytes() == first.read_bytes(), \
            "修好的檔案要與 stock 原件逐位元組相同（%d B vs %d B）" % (
                got.stat().st_size, first.stat().st_size)
        assert "38" in r.stdout, r.stdout[-400:]

        shutil.copyfile(arts[0], solo / arts[0].name)
        out2 = solo / "out.lua"
        r2 = repair(solo / arts[0].name, out2)
        assert r2.returncode != 0 and not out2.exists(), \
            "單檔那張表只有 27/38 欄，錯的表不能交檔：rc=%s %s" % (r2.returncode, r2.stdout[-300:])
        assert "不完整" in r2.stdout, r2.stdout[-300:]

        out3 = d / "stock_out.lua"
        r3 = repair(first, out3)
        assert r3.returncode != 0 and not out3.exists(), \
            "stock 原件不能被『修』出一份新的檔案：rc=%s" % r3.returncode

        lj = sorted(p for p in (corpus / "luajit").iterdir() if p.is_file())
        assert lj, "LuaJIT 那兩支樣本不在樹裡：%s：拒絕 LuaJIT 這一條要紅不要跳" % (corpus / "luajit")
        out4 = d / "lj_out.lua"
        r4 = repair(lj[0], out4)
        assert r4.returncode != 0 and not out4.exists(), "LuaJIT 那一側要一律拒絕"
        assert "LuaJIT" in r4.stdout, r4.stdout[-300:]


def t_no_bytecode_reader_is_cut_off_below_what_a_loaded_run_measured():
    """p687 留的「per-step timeout 不隨載放大」這一格，今天量完了才動得下手。

    scratch/p688_load_steps.log（同一支 1,528 KiB 的 5.1 位元組碼，JX3_BF_Quest_Data.lua）：
    空載時 cLuaDecompiler 這一棒 70 秒、四台同時跑 256/256/257/258 秒，而註冊表當時寫死 300 秒
    —— 餘裕 1.16 倍，使用者再開第二個批次就會把這一棒當場殺掉（引擎整個消失，交付變小）。
    同一批 jte 是 80 → 312-318 秒、unluac-rs 14 → 41 秒，膨脹 3.5-4.0 倍，所以「外層上限」不能
    只按空載寫。今天把 cLua 那列舉到與同排其他讀者相同的 600 秒（258 秒的 2.3 倍），並由這一列
    釘住：**每一台位元組碼讀者的外層上限都要至少是實測併發最壞那一棒的兩倍**。
    """
    m = load()
    readers = [t for t in m.discover_tools() if t.needs == "bytecode" and t.produces == "source"]
    assert len(readers) >= 4, [t.key for t in readers]
    worst_measured = 258   # scratch/p688_load_steps.log: 4 台併發下最慢的那一棒（cLua）
    for t in readers:
        assert t.timeout >= worst_measured * 2, \
            "%s 的外層上限 %ss，實測 4 台併發最慢 %ss：餘裕不到兩倍" % (
                t.key, t.timeout, worst_measured)
    # 這一列本身也要能被拆：把 cLua 舉回 600 是唯一讓它綠的動作，而不是放寬尺
    clua = next(t for t in readers if t.key == "clua_decompiler")
    assert clua.timeout == 600, clua.timeout


def t_narsil_hands_back_the_literals_of_a_real_luraph_file_and_no_place_in_the_ranking_rows():
    """2026-11-06 進場的 NARSIL 0.3.0（上游 windaswitness/narsil，MIT，HEAD b41aa020）。

    它是這棵樹第一台對 Luraph **v15.1** 講得出話的工具：上游隨附的那支 312,087 B 真樣本，我們的
    主管線只交回 785 B 行為追蹤，而且提升器自己喊「this build uses a VM layout the lifter cannot
    read (no closure makers / dispatchers found; likely a method-based state-machine VM)」
    （scratch/p690_moondiety_run.log）。同一支檔它的 `inspect` 在 0.6 秒抽出 212,365 B 的載荷 blob、
    16 個字串常數、61,867 個詞元（scratch/p690_narsil_works.log）。

    它交的是**字面值清單**、不是還原後的原始碼，所以它不在任何棒次列裡：進了排名列只會讓用戶拿到
    一份更小的檔案。這一支先釘這句話，再釘它實際交出的東西，最後釘它「無事可做時不交檔」。
    """
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "narsil_inspect" in tools, sorted(tools)
    nk = tools["narsil_inspect"]
    assert nk.needs == "source" and nk.produces is None and nk.mode == "own", \
        (nk.needs, nk.produces, nk.mode)
    for kind, row in m.SIG["tool_order"]["by_kind"].items():
        assert "narsil_inspect" not in row, f"{kind} 這一列不該有它：{row}"
    for verdict, row in m.SIG["tool_order"].get("by_verdict", {}).items():
        assert "narsil_inspect" not in row, f"by_verdict 的 {verdict} 這一列不該有它：{row}"
    assert "--order narsil_inspect" in nk.label, "描述要告訴使用者怎麼把它點名出來"

    vendored = (ROOT / "decompiler-tools" / "2-deobfuscators" / "NarsilLuraphRecovery")
    assert (vendored / "SOURCE.txt").is_file(), "vendored 資料夾要先有出處檔（第 6 步第 2 條）"
    assert (vendored / "LICENSE").is_file(), "上游授權副本要在樹裡"
    src_txt = (vendored / "SOURCE.txt").read_text(encoding="utf-8", errors="replace")
    assert "b41aa02018906717c9b9fe080989ad59b21c9ece" in src_txt, "釘的 SHA 要和派工讀的那份一致"
    assert "bf9422ab92d0c1a1f169eb62c99ce3ac0e0f8bfc25997d4b1c247f4a7e7f90f0" in src_txt
    assert "What we changed: nothing" in src_txt, "改過就要照實寫，沒改就要這句話在"

    sample = ROOT / "sample" / "5ae248d6527b5c01.lua"
    assert sample.is_file(), "樹內那支真 Luraph v15 樣本要在，正向對照才不是拿一個不在包裡的檔案講故事"
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "run"
        r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(sample),
                            "--order", "narsil_inspect,main_launcher", "--no-desktop",
                            "--no-provision", "--out", str(out)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=900)
        assert r.returncode == 0, (r.returncode, r.stdout[-700:], r.stderr[-300:])
        assert "[執行] [1/2] NARSIL 字面值檢視器" in r.stdout, r.stdout[-700:]
        reports = sorted(out.rglob("*_narsil_inspect.json"))
        assert len(reports) == 1, reports
        rep = json.loads(reports[0].read_text(encoding="utf-8"))
        assert rep["executed_input"] is False, rep          # 這一步絕不執行輸入
        # 2026-11-06 對這一支 170,950 B 的真樣本實測：63,262 個詞元、29 個字串常數、
        # 一個 72,706 B 的載荷 blob（scratch/p690_narsil_works.log）
        assert rep["string_literals"] >= 29, rep
        assert rep["large_blobs"] >= 1, rep
        assert rep["tokens"] >= 63262, rep
        # 上游那行「沒有還原原始程式」要逐字帶著走，不能由我們改寫成比較悅耳的一句話
        assert "Static literal normalization only" in rep["upstream_status_verbatim"], rep
        blobs = [k for k in rep["files_kept"] if k["file"].endswith(".bin")]
        assert blobs and blobs[0]["bytes"] > 70000, rep["files_kept"]

        # 它不碰交付：它自己的檔案一律不叫 `*.out.lua`，所以交付挑選那條規則（永遠先用 .out.lua）
        # 不可能把它誤選成交付；交付仍是主管線那一份
        step_dir = next(iter(sorted(out.glob("*_narsil"))), None)
        assert step_dir is not None and step_dir.is_dir(), list(out.rglob("*"))
        assert not [p for p in step_dir.iterdir() if p.name.endswith(".out.lua")], \
            "這一步的產物用了交付的檔名，等於插隊"
        deliv = sorted(out.rglob("*.out.lua"))
        assert len(deliv) == 1, deliv
        assert deliv[0] != reports[0]
        assert "-- Devirtualization status:" in \
            deliv[0].read_text(encoding="utf-8", errors="replace")[:400]

        # 負向：無可正規化之物時不交檔（0 字串 0 blob 也算成功就是把「零交付」寫成成果）
        plain = Path(d) / "plain.lua"
        # bytes 級寫入：文字模式在 Windows 會把 \n 換成 \r\n，那一格就成了 23 B，
        # 「21 B 的明文」這句話就變成看作業系統臉色
        plain.write_bytes(b"local a = 1\nprint(a)\n")
        step_out = Path(d) / "plain_step.lua"
        w = subprocess.run([sys.executable, "-X", "utf8", str(ROOT / "tools" / "narsil_inspect.py"),
                            str(plain), str(step_out)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=300)
        assert w.returncode != 0, (w.returncode, w.stdout, w.stderr)
        assert not step_out.with_suffix(".json").exists(), "拒絕這一側不該留下報表"
        # 大小要照實寫：這一格是 21 個位元組，不是文件裡那個 16（2026-11-06 三方審查 Q3）
        assert plain.stat().st_size == 21, plain.stat().st_size


def t_the_literal_step_leaves_no_trace_of_having_executed_its_input():
    """`executed_input: false` 是上游 manifest 自報的（Q12），我們把它逐字帶進報表，但那是抄來的。

    真正的證據有兩層，這一案只負責其中**較弱**的那一層，所以這裡把等級講明，不讓它被讀成防衛：

      * 靜態查證（比較硬）：`narsil/cli.py:104` 的 `inspect` 只 import `.inspection`，整個
        `narsil/*.py` 的 import 面裡沒有 subprocess／socket／urllib／eval／exec（唯一的
        『subprocess』字樣出現在 pipeline.py:19 那行說明文字自己）——記錄在
        `scratch/p690_narsil_import_scan.log`。
      * 這一案的 canary（煙霧偵測器，不是防衛）：造一份「只要被執行就會在工作目錄落一個檔案」的
        Lua 源碼，走我們這一步一次，然後把這一步可能站過的三個目錄都查一遍（倉庫根、隨附上游夾、
        暫存區）。因為上游沒有直譯器，這一案在構造上不會紅；它的價值是**日後有人把執行能力加進
        那一棒時它會變紅**，不是今天證明瞭什麼。正向對照（「真的執行就會落檔」）本樹沒有做，
        那是這一格不能宣稱的事。
    """
    canary = "DEOB_NARSIL_CANARY.txt"
    src_text = ('local f = io.open("%s", "w")\n'
                'if f then f:write("the input was executed") f:close() end\n' % canary)
    nar = ROOT / "decompiler-tools" / "2-deobfuscators" / "NarsilLuraphRecovery"
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "canary.lua"
        src.write_text(src_text, encoding="utf-8")
        step_out = Path(d) / "canary_step.lua"
        for p in (ROOT / canary, nar / canary, Path(d) / canary):
            if p.exists():
                raise AssertionError(f"測試開始前就有殘留：{p}")
        w = subprocess.run([sys.executable, "-X", "utf8", str(ROOT / "tools" / "narsil_inspect.py"),
                            str(src), str(step_out)],
                           cwd=str(ROOT), capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=300)
        assert w.returncode == 0, (w.returncode, w.stdout, w.stderr)
        rep = json.loads(step_out.with_suffix(".json").read_text(encoding="utf-8"))
        assert rep["executed_input"] is False, rep
        assert rep["string_literals"] >= 1, rep
        left = [str(p) for p in (ROOT / canary, nar / canary, Path(d) / canary) if p.exists()]
        assert not left, f"這一步把輸入當程式執行了，留下：{left}"


def t_a_reader_this_machine_never_registered_stops_the_claim_of_completeness():
    """2026-11-06 修掉的缺陷（p689 §7.1 交下來的那一格）。

    `unluac` 只有 `if jar and shutil.which("java")` 才註冊；機器上沒有 Java 時整台引擎從棒次表裡
    消失，而下游沒有任何一層分得出「那台讀者沒跑」與「那台讀者跑過、沒找到東西」。實測同一支
    JX3_BF_Quest_Data.lua（1,602,043 B）：有 unluac 交 2,081,849 B（部分還原）、無 unluac 交
    1,753,537 B —— 少 328,312 B —— 卻在檔頭寫著 `FULLY_RESOLVED (完全還原)`
    （scratch/p689_jar_ab.log；今天重跑成改動前／改動後兩側：scratch/p690_cap_ab.log）。

    修法只有一件事：把「表裡點名、機器上沒註冊」這件事送到判詞那一側（DEOB_ENGINES_MISSING），
    判詞就準「不寫完全還原」，交付檔自己也要寫明少了哪幾台。位元組一個都不該因此改變 —— 這一格
    改的是宣稱，不是讀者。
    """
    m = load()
    # 這一案不能假設「這台電腦有 Java」。第一版用 `m.discover_tools()` 當地基，結果在驗證
    # 發布包的那一圈（PATH 裡沒有 java）就紅了 —— 紅的是測試對機器的假設，不是產品。
    # 所以地基一律用合成的工具清單：把棒次表點名的每一台都擺上去，只留 psu_deobf 缺席
    #（那台上游無授權宣告，任何電腦都不該由我們附上）。
    row = list(dict.fromkeys(m.plan_seq("lua_bytecode", ["shell:psu_obfuscator"],
                                        m.SIG["tool_order"])))
    made = lambda k: m.Tool(k, k, ["x"], mode="own", needs="bytecode", timeout=30)
    have = [made(k) for k in row if k != "psu_deobf"]
    # 表裡點名、這台電腦卻沒有：這一側唯一的缺席就是 psu_deobf。
    # absent_readers 不看 absent_notes，所以日後新增引擎不必有人記得寫說明才不會漏封頂。
    assert m.absent_readers(have, "lua_bytecode", ["shell:psu_obfuscator"]) == ["psu_deobf"]
    assert m.absent_readers(have, "lua_bytecode", []) == [], "這一檔的棒次表在本機是齊的"
    # 抽掉一台讀者，那一側就要點名它：這正是 p689 那格缺陷的形狀
    wo = [t for t in have if t.key != "unluac"]
    assert len(wo) == len(have) - 1, "拆的不是那一台"
    assert "unluac" in m.absent_readers(wo, "lua_bytecode", [])
    assert "unluac" not in m.absent_readers(have, "lua_bytecode", [])
    # plan_seq 與 pick 必須出自同一個定義，否則封頂讀的是一個清單、派工跑的是另一個
    for obfs in ([], ["shell:psu_obfuscator"]):
        seq = list(dict.fromkeys(m.plan_seq("lua_bytecode", obfs, m.SIG["tool_order"])))
        avail = {t.key for t in wo}
        assert [t.key for t in m.pick(wo, "lua_bytecode", obfs)] == [k for k in seq if k in avail]
        assert m.absent_readers(wo, "lua_bytecode", obfs) == [k for k in seq if k not in avail]
    # 這條線斷了就等於回到那個假宣稱：派工要把缺席清單交給每一步
    code = m.run.__code__
    assert "engines_missing" in code.co_varnames[:code.co_argcount], code.co_varnames
    # 2026-11-06 三方審查 Q9：昨天那個「1,753,537 B 卻寫 FULLY」的形狀正是 `--order` 測出來的，
    # 所以使用者自己點名的棒次也在封頂範圍內。
    assert m.absent_in_order(["unluac_rs", "unluac", "main_launcher"], wo, "lua_bytecode", []) == ["unluac"]
    assert m.absent_in_order(["unluac_rs", "main_launcher"], have, "lua_bytecode", []) == []
    assert m.absent_in_order(["unluac", "unluac_rs", "unluac"], wo, "lua_bytecode", []) == ["unluac"], \
        "同一台不該列兩次"
    # 第二輪 Q9 的另一半：使用者打了一個棒次表根本沒點名的名字，那不能變成檔頭裡的一句宣稱
    # （`pick()` 已經會印「跳過」，那一種名字不是「棒次少了」，是打錯字）。
    assert m.absent_in_order(["totally_bogus_key", "unluac"], wo, "lua_bytecode", []) == ["unluac"]
    assert m.absent_in_order(["..\\..", "C:\\path\\java.exe"], wo, "lua_bytecode", []) == []

    # 參數名在，不等於值有送到孩子那邊（2026-11-06 三方審查 Q15 點名的就是這一段：原本這一格
    # 只釘到變數名）。所以真的跑一次：子行程自己把環境抄進交付檔，讀回來比對。
    script = ("import os,sys;"
              "os.makedirs(os.path.dirname(sys.argv[1]),exist_ok=True);"
              "open(sys.argv[1],'w',encoding='utf-8')"
              ".write('MISS=['+os.environ.get('DEOB_ENGINES_MISSING','')+']')\n")
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "wire.lua"
        src.write_bytes(b"local x = 1\n")
        hint = Path(d) / "deob_output" / "wire.out.lua"
        tool = m.Tool("wire_probe", "main", [sys.executable, "-c", script, str(hint)],
                      cwd=d, mode="own", timeout=120)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            assert m.run(tool, src, hint, False, engines_missing="unluac,jte_dec") is True
        assert hint.read_text(encoding="utf-8").strip() == "MISS=[unluac,jte_dec]", \
            f"缺席清單沒有送到判詞那一側：{hint.read_text(encoding='utf-8')!r}"
        # 反方向也要成立：本機棒次齊全時，那一個鍵根本不存在（判詞靠「沒有這個鍵」讀出零退步）
        hint.unlink()
        with contextlib.redirect_stdout(io.StringIO()):
            assert m.run(tool, src, hint, False) is True
        assert hint.read_text(encoding="utf-8").strip() == "MISS=[]", \
            f"零退步的一側不該帶著缺席宣告：{hint.read_text(encoding='utf-8')!r}"


def t_luau_diagnose_is_registered_and_says_only_what_upstream_proved():
    """2026-11-07 進場的 `luau_diagnose`：隨附上游 luau-decompiler.exe 0.2.0 的 `diagnose` 子命令。

    這棵樹的 Luau 閘門從頭到尾只問「交回的文字開不開得起來」（bin/luau-ast 只解析），所以
    「看得懂卻是錯的」這一站一直沒有數字。上游自己那條命令的口徑比較硬：`Wrong findings are
    provable defects; Suspicious findings are dropped-value / gaming-risk candidates that never
    count toward the corpus defect rate`。這一層外層把它交回的計數句與逐條判定原封帶進 JSON，
    而且照 narsil_inspect／luad_inspect 的慣例**不進任何棒次列**：它交的是報表不是原始碼，
    進了排名列只會讓用戶拿到一份更小的檔案。
    """
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "luau_diagnose" in tools, sorted(tools)
    tk = tools["luau_diagnose"]
    assert tk.needs == "bytecode" and tk.produces is None and tk.mode == "own", \
        (tk.needs, tk.produces, tk.mode)
    for kind, row in m.SIG["tool_order"]["by_kind"].items():
        assert "luau_diagnose" not in row, f"{kind} 這一列不該有它：{row}"
    for verdict, row in m.SIG["tool_order"].get("by_verdict", {}).items():
        assert "luau_diagnose" not in row, f"by_verdict 的 {verdict} 這一列不該有它：{row}"
    assert "--order luau_diagnose" in tk.label, "描述要告訴使用者怎麼把它點名出來"

    wrap = ROOT / "tools" / "luau_diagnose.py"
    exe = next((p for p in (ROOT / "decompiler-tools" / "1-bytecode-decompilers" /
                           "luau-decompiler" / "bin").glob("luau-decompiler*")), None)
    assert exe is not None and exe.is_file(), "這一步吃的是樹內那支 exe，它不在就沒有任何說法"
    assert (exe.parent.parent / "SOURCE.txt").is_file(), "vendored 資料夾要先有出處檔（第 6 步第 2 條）"

    chunk = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "unluau" / \
        "Unluau.Test" / "Binary" / "BinaryExpressionSimple.luau"
    assert chunk.is_file(), chunk
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "run"
        out.mkdir()
        r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(chunk),
                            "--order", "luau_diagnose,luau_dec", "--no-desktop", "--no-provision",
                            "--out", str(out)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=900)
        assert r.returncode == 0, (r.returncode, r.stdout[-700:], r.stderr[-300:])
        assert "[執行] [1/2] Luau 語意檢查器" in r.stdout, r.stdout[-700:]
        reports = sorted(out.rglob("*_luau_diagnose.json"))
        assert len(reports) == 1, reports
        rep = json.loads(reports[0].read_text(encoding="utf-8"))
        assert rep["executed_input"] is False, rep
        # 2026-11-07 實測：這一支被上游點名 1 條可證明缺陷，規則名 branch_local_discarded
        assert rep["counts"]["provable_defects"] == 1, rep
        assert rep["counts"]["suspicious_candidates"] == 0, rep
        assert "count/line disagreement" not in rep, rep
        assert [f["rule"] for f in rep["findings"]] == ["branch_local_discarded"], rep["findings"]
        assert rep["findings"][0]["kind"] == "wrong", rep["findings"]
        # 報表不是交付：它自己的檔不叫 *.out.lua，交付仍是讀者那一份
        assert not [p for p in out.rglob("*_luau_diagnose.json") if p.name.endswith(".out.lua")]
        # 報表不是交付：這一步交的是 .json，結構上就進不了只收 `.lua` 產物的交付挑選
        assert [q.name for q in sorted(out.glob("*.json"))] == \
            ["BinaryExpressionSimple_luau_diagnose.json"], list(out.rglob("*"))
        assert (out / "BinaryExpressionSimple_luau_dec.lua").is_file(), list(out.rglob("*"))
        assert not [q for q in out.rglob("*.lua") if "luau_diagnose" in q.name], \
            "報表被當成交付，等於用一份判定清單取代使用者的程式"

        # 0 有兩種：上游認得這一版的 0 才是「比過且乾淨」；v10+ 那一側上游自己不建模，
        # 它的 `info` 自己寫 plausible-but-wrong code。把兩種 0 講成同一句話就是這一層自己造假。
        v12 = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luau-decompiler" /             "crates" / "luau-core" / "tests" / "fixtures" / "v10plus" / "loop_v12.luac"
        v = subprocess.run([sys.executable, str(wrap), str(v12), str(out / "v12.lua")],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=300)
        assert v.returncode == 0, (v.returncode, v.stdout[-300:])
        rep12 = json.loads((out / "v12.json").read_text(encoding="utf-8"))
        assert rep12["counts"] == {"provable_defects": 0, "suspicious_candidates": 0}, rep12
        assert rep12["verified_clean"] is False, rep12
        assert rep12["upstream_models_this_version"] is False, rep12
        assert "plausible-but-wrong code" in rep12["upstream_declines_this_version"],             rep12["upstream_declines_this_version"]
        assert "不等於檢查過" in v.stdout, v.stdout[-300:]

        # 認不出來的輸入：非零結束、不寫半份檔案（上游這一條的結束碼是 0，所以這一層自己擋）
        luraph = ROOT / "sample" / "5ae248d6527b5c01.lua"
        w = subprocess.run([sys.executable, str(wrap), str(luraph), str(out / "nope.lua")],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=300)
        assert w.returncode != 0, (w.returncode, w.stdout[-300:])
        assert not (out / "nope.json").exists(), "拒絕了卻留了一份空報表"
        assert "不交檔" in w.stdout, w.stdout[-300:]


def t_the_luau_reader_gets_more_from_its_own_opcode_evidence():
    """2026-11-07：把隨附上游那格 `--opmap-cache` 接進棒次表，交付因此真的變多。

    這一維不是措辭：上游 `decompile` 的預設路徑只用「這一支檔自己那一輪偵測到的作業碼」，而它另有
    一格 `--opmap-cache`，把同一份檔的多份獨立解讀池化後再解。對本樹看得到的 29 支 chunk 逐支對打
    （scratch/p691_luau_cli/per_file_pool_ab.json）：一支 12,314 B 的 v4 chunk 從 16,734 B 變成
    30,422 B，另外 28 支逐字相同，**沒有任何一支變少**，同一支連跑兩次逐位元組相同。

    這裡釘三件事，每一件都是把接線拆掉就會紅的那一種：argv 帶著那個旗標與 `{runstore}`；
    證據檔落在這一次執行的暫存區、不在用戶的輸出目錄、而且每一步都是空的（跨檔共用會讓同一支檔的
    結果取決於「先跑到了哪一支」，那是交付不可重現那一格的新變體）；以及對同一支 chunk，
    主管線交回的文字 ≥ 25,000 B（基準 16,734 B，實測 30,422 B／交付 26,372 B）。
    """
    m = load()
    tk = {t.key: t for t in m.discover_tools()}["luau_dec"]
    assert "--opmap-cache" in tk.argv, tk.argv
    assert "{runstore}" in tk.argv, "旗標在但路徑沒接上，等於把上游的參數吞掉"
    a = m.run_store(Path("x") / "alpha.lua")
    b = m.run_store(Path("x") / "beta.lua")
    assert a != b, "兩支檔共用同一份證據 -> 結果會取決於檔序"
    for p in (a, b):
        assert not Path(p).exists(), "這一步的證據檔必須從空檔開始"
        assert Path(p).resolve().is_relative_to(Path(tempfile.gettempdir()).resolve()), \
            "證據檔不在暫存區，就會留在用戶看得見的某個資料夾裡"

    chunk = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "unluau" / \
        "Unluau.Test" / "Binary" / "test.luau"
    assert chunk.stat().st_size == 12314, chunk.stat().st_size
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "run"
        r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(chunk),
                            "--no-desktop", "--no-provision", "--out", str(out)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=900)
        assert r.returncode == 0, (r.returncode, r.stdout[-700:], r.stderr[-300:])
        step = next(iter(sorted(out.glob("*_luau_dec.lua"))), None)
        assert step is not None, list(out.rglob("*"))
        got = step.read_bytes()
        assert len(got) >= 25000, "這一棒退回沒有池化證據的那 16,734 B 了"
        assert b"80 opcodes detected" in got, got[:400]
        assert b"-- opmap evidence: 56/71" in got, got[:600]
        deliv = sorted(out.rglob("*.out.lua"))
        assert deliv, list(out.rglob("*"))
        assert max(q.stat().st_size for q in deliv) >= 25000, \
            [(q.name, q.stat().st_size) for q in deliv]


def t_luaunveil_reads_v12_off_the_ranking_rows_and_refuses_by_the_book():
    """2026-11-17 進場的 Luaunveil/luau-decompiler（MIT，上游 commit 45b85ad0，單檔 Lua 5.1、
    零依賴）。它是 Luau 位元組碼的第五位靜態讀者，也是本樹唯二保留原變數名的（和 tovek 同一格
    旁證）。實測（scratch/p692_luaunveil/ab.json）：凍結語料 29 支裡 28 支交回源碼共 29,170 B、
    28/28 過只解析不執行的 Luau 閘門，現行鏈每一支都交得比它多（53,826 B），點名它交付 0 支會變
    —— 所以它**不在任何棒次列裡**。這一支釘四件事：它註冊的形狀（needs/produces/mode 與棒次列
    逐列缺席）、vendored 出處（SHA＋sha256 逐字在 SOURCE.txt 裡）、真 v12 chunk 端到端交回帶原名
    的源碼並過閘門、讀不懂的檔（callheavy_v12_fboff）非零結束且**不寫檔**，同檔兩跑逐字相同。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "luaunveil_dec" in tools, sorted(tools)
    lv = tools["luaunveil_dec"]
    assert lv.needs == "bytecode" and lv.produces == "source" and lv.mode == "file", \
        (lv.needs, lv.produces, lv.mode)
    for kind, row in m.SIG["tool_order"]["by_kind"].items():
        assert "luaunveil_dec" not in row, f"{kind} 這一列不該有它：{row}"
    for verdict, row in m.SIG["tool_order"].get("by_verdict", {}).items():
        assert "luaunveil_dec" not in row, f"by_verdict 的 {verdict} 這一列不該有它：{row}"
    assert "--order luaunveil_dec" in lv.label, "描述要告訴使用者怎麼把它點名出來"
    # 上游宣稱 v3-v14，本樹今天沒有 v14 檔可餵：描述只準引用、不準背書。
    assert "引用、不背書" in lv.label, "v14 那一格必須以引用語氣出現，本樹沒有 v14 實測"

    vendored = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "LuaunveilDecompiler"
    assert (vendored / "SOURCE.txt").is_file(), "vendored 資料夾要先有出處檔（第 6 步第 2 條）"
    assert (vendored / "LICENSE").is_file(), "上游授權副本要在樹裡"
    script = vendored / "decompiler.lua"
    assert script.is_file(), "單檔主體不在樹裡，那這一列只是宣稱"
    src_txt = (vendored / "SOURCE.txt").read_text(encoding="utf-8", errors="replace")
    assert "45b85ad0480e859a896255e6461d3753dd74e47e" in src_txt, "釘的 SHA 要和派工讀的那份一致"
    import hashlib
    assert ("0caf767a8b9a08da9913f8713df388906efb284bba859e502fc25cd133706333"
            == hashlib.sha256(script.read_bytes()).hexdigest()), \
        "碟上這份 decompiler.lua 和 SOURCE.txt 記的 sha256 不再是同一個東西"

    lua = next((str(p) for p in ((ROOT / "decompiler-tools" / "3-obfuscators" / "Prometheus"
                                 / "bin" / n) for n in ("lua.exe", "lua")) if p.is_file()),
               None) or shutil.which("lua") or shutil.which("lua5.1")
    assert lua, "這一步需要 Lua 5.1 直譯器；隨附那份不見了就要在描述裡改口，不能假綠"

    fx = (ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luau-decompiler" / "crates"
          / "luau-core" / "tests" / "fixtures" / "v10plus")
    v12 = fx / "loop_v12.luac"
    assert v12.is_file(), "上游隨附的 v12 真 chunk 要在樹裡，否則正向對照無從做起"

    # 端到端：點名它，console 要有它的 [執行] 行，步驟檔要帶原始局部名，並過解析閘門。
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "run"
        r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(v12),
                            "--order", "luaunveil_dec,luau_dec,main_launcher", "--no-desktop",
                            "--no-provision", "--out", str(out)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=600)
        assert r.returncode == 0, (r.returncode, r.stdout[-700:], r.stderr[-300:])
        assert "[執行] [1/3] Luaunveil Luau 靜態反編譯器" in r.stdout, r.stdout[-700:]
        step = sorted(out.rglob("*_luaunveil_dec.lua"))
        assert len(step) == 1, step
        text = step[0].read_text(encoding="utf-8", errors="replace")
        for want in ("local sum = 0", "for i = 1, 10", "ipairs", "return sum"):
            assert want in text, (want, text[:300])
        ast = ROOT / "bin" / "luau-ast.exe"
        if ast.is_file():
            pr = subprocess.run([str(ast), str(step[0])], capture_output=True, text=True,
                                encoding="utf-8", errors="replace", timeout=120)
            assert pr.returncode == 0, (pr.returncode, pr.stdout[-300:], pr.stderr[-300:])

        # 可重現性：同一支連跑兩次逐位元組相同（交付可重現的舊指定，用在這台新讀者身上）。
        again = Path(d) / "run2"
        r2 = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(v12),
                             "--order", "luaunveil_dec,luau_dec,main_launcher", "--no-desktop",
                             "--no-provision", "--out", str(again)],
                            capture_output=True, text=True, encoding="utf-8", errors="replace",
                            timeout=600)
        assert r2.returncode == 0
        step2 = sorted(again.rglob("*_luaunveil_dec.lua"))
        assert len(step2) == 1
        assert step[0].read_bytes() == step2[0].read_bytes(), "同一支兩跑不逐字相同"

    # 負向：fboff 那一支它今天讀不了，要非零結束、不寫檔（拒絕句原樣來自上游）。
    refused = fx / "callheavy_v12_fboff.luac"
    assert refused.is_file()
    with tempfile.TemporaryDirectory() as d:
        dst = Path(d) / "should_not_exist.luau"
        neg = subprocess.run([lua, str(script), str(refused), "-o", str(dst)],
                             capture_output=True, text=True, encoding="utf-8",
                             errors="replace", timeout=120)
        assert neg.returncode != 0, f"讀不懂的檔它也交檔了：{neg.stdout[:200]}"
        assert not dst.exists(), "拒絕時不能留下半份檔案"


# --- xLua framing reader (p693, 2026-11-18) -------------------------------------------
# The fixture is a real Lua 5.4.6 chunk (compiled by this project's own luac5.4) re-framed
# the way Tencent xLua writes it: "?@<path>.lua" + 80 80 00, root proto starting at nupval.
# Generated and proved in scratch/p693_xlua_works.log: 4/4 behaviour-identical round trips
# under lua5.4.exe, 4/4 negative controls (raw xLua fed to unluac is refused).
XLUA_GREET_HEX = (
    "3f406173736574732f636861696e5f67726565742e6c7561808000010793510000004f000000"
    "8180ff7f0101008081010280010200804a010100a2000105ae000506498101000b0100008001"
    "000003820000c401020200020100830201000183fe7f44010501460101018304867072696e74"
    "0486776f726c64130000000000000c408101000081808183010003858300000000010000b500"
    "0200c8000200c700010081048768656c6c6f2080808501000000018081856e616d6580858093"
    "010201010000000100ff0300000000000000008086866772656574829386746f74616c83938c"
    "28666f7220737461746529868a8c28666f7220737461746529868a8c28666f72207374617465"
    "29868a8269878981855f454e56"
)


def t_xlua_framing_is_detected_by_prefix_and_marker():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        cases = [(bytes.fromhex(XLUA_GREET_HEX), "xlua_bytecode"),
                 (b"?@assets/a.lua\x80\x80\x00\x01\x02", "xlua_bytecode"),
                 (b"?@assets/a.lua return 1", "lua_source"),
                 (b"\x1bLua54abc", "lua_bytecode"),
                 (b"local x = 1", "lua_source")]
        for i, (blob, want) in enumerate(cases):
            p = Path(d) / f"x{i}"
            p.write_bytes(blob)
            got = m.detect_kind(p)
            assert got == want, f"{blob[:16]!r}: {got} != {want}"


def t_xlua_marker_window_is_bounded():
    """The marker sits after a source path of arbitrary length; the window is 2048 bytes.
    A marker past the window must NOT classify the file as xLua: a wrong kind would send
    the bytes to a reader that cannot frame them."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        near = b"?@" + b"a" * 1500 + b"\x80\x80\x00\x01\x02"
        far = b"?@" + b"a" * 3000 + b"\x80\x80\x00\x01\x02"
        for name, blob, want in (("near", near, "xlua_bytecode"), ("far", far, "lua_source")):
            p = Path(d) / name
            p.write_bytes(blob)
            assert m.detect_kind(p) == want, name


def t_xlua_table_rows_pin_the_reader_and_the_framing():
    m = load()
    assert m.SIG["tool_order"]["by_kind"]["xlua_bytecode"] == ["xlua_dec"]
    magic = m.SIG["magic"]["xlua_bytecode"]
    assert magic["prefix_hex"] == "3f40" and magic["marker_hex"] == "808000"
    assert magic["marker_window"] == 2048


def t_xlua_reader_registers_only_with_jar_and_java():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        m.BASE = Path(d)
        (Path(d) / "tools").mkdir()
        (Path(d) / "tools" / "xlua_decompile.py").write_text("#x", encoding="utf-8")
        up = (Path(d) / "decompiler-tools" / "1-bytecode-decompilers"
              / "xlua-decompiler" / "xlua_decompiler")
        up.mkdir(parents=True)
        (up / "converter.py").write_text("#x", encoding="utf-8")
        jar = Path(d) / "decompiler-tools" / "_downloaded" / "unluac" / "unluac.jar"
        jar.parent.mkdir(parents=True)
        jar.write_bytes(b"PK\x03\x04fake")
        real_which = shutil.which
        saved = m.os.environ.pop("UNLUAC_JAR", None)
        m.shutil.which = lambda name: {"java": "/fake/java", "python": "/fake/python"}.get(name)
        try:
            assert "xlua_dec" in [x.key for x in m.discover_tools()]
            jar.unlink()
            assert "xlua_dec" not in [x.key for x in m.discover_tools()]
            alt = Path(d) / "elsewhere.jar"
            alt.write_bytes(b"PK\x03\x04fake")
            m.os.environ["UNLUAC_JAR"] = str(alt)
            assert "xlua_dec" in [x.key for x in m.discover_tools()]
        finally:
            m.shutil.which = real_which
            m.os.environ.pop("UNLUAC_JAR", None)
            if saved is not None:
                m.os.environ["UNLUAC_JAR"] = saved


def t_xlua_wrapper_refuses_non_xlua_input():
    """rc=3 and no delivered file: a plain source file must never reach the framing
    converter, and the refusal must be distinguishable from a failed decompile (rc=1)."""
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "plain.lua"
        src.write_text("return 1", encoding="utf-8")
        out = Path(d) / "out.lua"
        r = subprocess.run([sys.executable, str(ROOT / "tools" / "xlua_decompile.py"),
                            str(src), str(out)], capture_output=True, text=True, timeout=60)
        assert r.returncode == 3, (r.returncode, r.stdout, r.stderr)
        assert not out.exists()


def t_xlua_wrapper_refuses_a_truncated_chunk():
    """Prefix and marker intact but the body cut: convert must refuse and no file may be
    delivered. (On a machine without the provisioned jar the wrapper also exits 1, at the
    jar guard - either way the contract is rc=1 and no output.)"""
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "cut.xlua.lua"
        src.write_bytes(bytes.fromhex(XLUA_GREET_HEX)[:40])
        out = Path(d) / "out.lua"
        r = subprocess.run([sys.executable, str(ROOT / "tools" / "xlua_decompile.py"),
                            str(src), str(out)], capture_output=True, text=True, timeout=60)
        assert r.returncode == 1, (r.returncode, r.stdout, r.stderr)
        assert not out.exists()


def t_xlua_wrapper_round_trips_a_real_chunk():
    """End to end through the shipped wrapper: framing -> standard 5.4 -> unluac. Needs
    the provisioned unluac.jar and java; where they are absent this case stands down (the
    full behaviour proof lives in scratch/p693_xlua_works.log and the zip-tree proof)."""
    jar = ROOT / "decompiler-tools" / "_downloaded" / "unluac" / "unluac.jar"
    if not shutil.which("java") or not jar.is_file():
        return
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "greet.xlua.lua"
        src.write_bytes(bytes.fromhex(XLUA_GREET_HEX))
        out = Path(d) / "greet.out.lua"
        r = subprocess.run([sys.executable, str(ROOT / "tools" / "xlua_decompile.py"),
                            str(src), str(out)], capture_output=True, text=True, timeout=180)
        assert r.returncode == 0, (r.returncode, r.stdout, r.stderr)
        text = out.read_text(encoding="utf-8")
        for must in ("greet", "hello", "3.5", "print"):
            assert must in text, (must, text[:200])
        # 覆蓋閘門的參照側檔：改寫後的標準 5.4 位元組碼要留在輸出旁，而且上游那個
        # 隨附交付的原始碼目錄不準被 import 弄出 __pycache__（p693 三審 B 的 H1）。
        side = Path(str(out) + ".ref.luac")
        assert side.is_file(), "the coverage reference sidecar was not written"
        assert side.read_bytes().startswith(b"\x1bLua\x54"), side.read_bytes()[:8]
        assert not (ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "xlua-decompiler"
                    / "xlua_decompiler" / "__pycache__").exists(), \
            "the wrapper dirtied the shipped upstream folder with bytecode caches"


def t_fresh_tree_fetches_the_xlua_reader_before_planning():
    """A fresh zip-extract tree has no unluac.jar, so xlua_dec is not registered yet.
    restore_one must fetch it through the product's own auto:true provision path before
    the plan is picked - unless the user said no network (DEOB_PROVISION=0), the reader
    is already present, or the file is not xLua at all."""
    m = load()
    calls = []
    real_prov, real_disc = m.provision, m.discover_tools
    fake = types.SimpleNamespace(key="xlua_dec")
    other = types.SimpleNamespace(key="main_launcher")
    saved = m.os.environ.pop("DEOB_PROVISION", None)
    buf = io.StringIO()
    try:
        with contextlib.redirect_stdout(buf):
            m.provision = lambda ids: calls.append(list(ids)) or 1
            tools = [other]
            m.ensure_xlua_reader("xlua_bytecode", tools)
            assert calls == [["unluac"]], calls
            assert [t.key for t in tools] == ["main_launcher"]  # failed fetch swaps nothing
            calls.clear()
            m.os.environ["DEOB_PROVISION"] = "0"
            m.ensure_xlua_reader("xlua_bytecode", tools)
            assert calls == []
            m.os.environ.pop("DEOB_PROVISION", None)
            m.ensure_xlua_reader("lua_source", tools)
            assert calls == []
            m.ensure_xlua_reader("xlua_bytecode", [fake])
            assert calls == []
            m.provision = lambda ids: calls.append(list(ids)) or 0
            m.discover_tools = lambda: [fake, other]
            tools = [other]
            keep = tools
            m.ensure_xlua_reader("xlua_bytecode", tools)
            assert calls == [["unluac"]]
            assert tools is keep and [t.key for t in tools] == ["xlua_dec", "main_launcher"]
    finally:
        m.provision, m.discover_tools = real_prov, real_disc
        m.os.environ.pop("DEOB_PROVISION", None)
        if saved is not None:
            m.os.environ["DEOB_PROVISION"] = saved


COV_U = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "unluau" / "Unluau.Test"
LUA54_HEAD = b"\x1bLua\x54\x00\x19\x93\r\n\x1a\n"
COV_2753 = ROOT / "decompiler-tools" / "2-deobfuscators" / "77fuscatorDeobfuscator" / "tests" / "sample-2753.luac"


def t_cov_check_cli_reports_pass_fail_unknown():
    """tools/cov_check.js is the dispatcher's half of the coverage gate: same src/bcconsts.js
    check deob.js runs, callable on a reference bytecode plus a delivery text. pass on the
    ground-truth answer, fail naming the lost constant, unknown (never pass) on a format the
    model does not cover."""
    node = shutil.which("node")
    assert node, "this suite's product needs node; the checker cannot stand in for it"
    cli = str(ROOT / "tools" / "cov_check.js")
    ref = COV_U / "Binary" / "Vararg04.luau"
    good = (COV_U / "Expect" / "Vararg04.lua").read_text(encoding="utf-8")
    with tempfile.TemporaryDirectory() as d:
        delivery = Path(d) / "delivery.lua"

        def verdict(reference, text):
            delivery.write_text(text, encoding="utf-8")
            r = subprocess.run([node, cli, str(reference), str(delivery)],
                               capture_output=True, text=True, timeout=120)
            assert r.returncode == 0, (r.returncode, r.stderr)
            return json.loads(r.stdout.strip().splitlines()[-1])

        v = verdict(ref, good)
        assert v["verdict"] == "pass", v
        assert v["checkedNumbers"] >= 1, v
        v = verdict(ref, "local v1, v2 = ...\n")
        assert v["verdict"] == "fail", v
        assert 1 in v["missingNumbers"], v
        for name, raw in (("lua54.luac", LUA54_HEAD), ("luajit.luac", b"\x1bLJ\x02\x00rest")):
            bad = Path(d) / name
            bad.write_bytes(raw)
            v = verdict(bad, good)
            assert v["verdict"] == "unknown", (name, v)


def t_coverage_gate_keeps_fullly_only_with_evidence():
    """A FULLY claim that survives the check keeps its status, and the header gains the
    evidence line - the claim and its proof travel together. The program text is untouched."""
    m = load()
    good = (COV_U / "Expect" / "Vararg04.lua").read_text(encoding="utf-8")
    with tempfile.TemporaryDirectory() as d:
        best = Path(d) / "best.lua"
        best.write_text("-- Devirtualization status: FULLY_RESOLVED (完全還原)\n" + good,
                        encoding="utf-8")
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            m.coverage_gate(best, COV_U / "Binary" / "Vararg04.luau", "luau_bytecode",
                            {"source": [best], "bytecode": []})
        data = best.read_text(encoding="utf-8")
        assert "FULLY_RESOLVED" in data.splitlines()[0], data[:200]
        assert "位元組碼指令流有引用" in data, data[:400]
        assert data.endswith(good), "the gate touched the program text"
        assert "[覆蓋閘門]" in buf.getvalue(), buf.getvalue()


def t_coverage_gate_demotes_fullly_when_constants_are_missing():
    """The pinned Vararg04 counterexample: the delivery dropped `local var0 = 1`, so the
    referenced number 1 is absent. FULLY must become PARTIAL and the header must name what
    is missing - the same demotion deob.js does on its own route, here on the dispatcher's."""
    m = load()
    body = "local v1, v2 = ...\n"
    with tempfile.TemporaryDirectory() as d:
        best = Path(d) / "best.lua"
        head = "-- Devirtualization status: FULLY_RESOLVED (完全還原)\n" + body
        best.write_text(head, encoding="utf-8")
        # place_in_output 複製出來的雙生副本（主管線的 deob_output 那份）也要一起改簽，
        # 不然同一個輸出資料夾裡一份說部分還原、另一份還掛著完全還原。
        twin = Path(d) / "deob_output" / "best.out.lua"
        twin.parent.mkdir()
        twin.write_text(head, encoding="utf-8")
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            m.coverage_gate(best, COV_U / "Binary" / "Vararg04.luau", "luau_bytecode",
                            {"source": [best], "bytecode": []}, {best: twin})
        data = best.read_text(encoding="utf-8")
        assert data.splitlines()[0].startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), data[:200]
        assert "找不到" in data, data[:400]
        assert "\n--   1\n" in data, data[:400]
        assert data.endswith(body), "the gate touched the program text"
        assert twin.read_text(encoding="utf-8") == data, "the byte-identical twin kept the old FULLY claim"


def t_coverage_gate_unknown_format_is_not_a_pass():
    """Lua 5.4 is outside the modelled formats (Luau v3-v9, Lua 5.1). The check cannot verify
    the delivery, and an unverified file is not signed fully restored."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        ref = Path(d) / "in.luac"
        ref.write_bytes(LUA54_HEAD)
        best = Path(d) / "best.lua"
        best.write_text("-- Devirtualization status: FULLY_RESOLVED (完全還原)\nprint(1)\n",
                        encoding="utf-8")
        with contextlib.redirect_stdout(io.StringIO()):
            m.coverage_gate(best, ref, "lua_bytecode", {"source": [best], "bytecode": []})
        data = best.read_text(encoding="utf-8")
        assert "PARTIALLY_RESOLVED" in data.splitlines()[0], data[:200]
        assert "無法驗證" in data, data[:400]


def t_coverage_gate_leaves_non_fullly_and_already_stamped_files_alone():
    """PARTIAL/TRACE/UNRESOLVED claims are not upgraded or re-labelled, and a header that
    already carries coverage evidence (deob.js's own route) is not stamped twice."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        for head in ("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n",
                     "-- Devirtualization status: TRACE_ONLY (僅行為追蹤)\n",
                     "-- Devirtualization status: FULLY_RESOLVED (完全還原)\n"
                     "-- 位元組碼指令流有引用、而且在本檔裡找得到的常數（字串／數字）: 0s/1n\n"):
            best = Path(d) / "best.lua"
            before = (head + "print(1)\n").encode("utf-8")
            best.write_bytes(before)
            with contextlib.redirect_stdout(io.StringIO()):
                m.coverage_gate(best, COV_U / "Binary" / "Vararg04.luau", "luau_bytecode",
                                {"source": [best], "bytecode": []})
            assert best.read_bytes() == before, head


def t_coverage_gate_xlua_uses_the_converted_sidecar_not_the_framed_original():
    """xlua_dec writes <output>.ref.luac (the standard 5.4 it actually decompiled). The gate
    must prefer that reference over the framed original: here the original is a Luau chunk
    the delivery WOULD cover, while the sidecar is 5.4 (unmodelled) - so a gate that wrongly
    read the original would pass, and the honest answer is unknown -> PARTIAL."""
    m = load()
    good = (COV_U / "Expect" / "Vararg04.lua").read_text(encoding="utf-8")
    with tempfile.TemporaryDirectory() as d:
        art = Path(d) / "art.lua"
        art.write_text(good, encoding="utf-8")
        Path(str(art) + ".ref.luac").write_bytes(LUA54_HEAD)
        best = Path(d) / "best.lua"
        best.write_text("-- Devirtualization status: FULLY_RESOLVED (完全還原)\n" + good,
                        encoding="utf-8")
        with contextlib.redirect_stdout(io.StringIO()):
            m.coverage_gate(best, COV_U / "Binary" / "Vararg04.luau", "xlua_bytecode",
                            {"source": [art], "bytecode": []})
        data = best.read_text(encoding="utf-8")
        assert "PARTIALLY_RESOLVED" in data.splitlines()[0], data[:200]
        assert "無法驗證" in data, data[:400]


def t_dispatcher_bytecode_chain_fullly_is_gated_before_delivery():
    """Integration through restore_one: a bytecode reader hands back text signed FULLY while
    a referenced constant is missing (the exact shape of Review A's HIGH - deob.js never sees
    the reference on this route). The delivered file must leave the chain PARTIAL, and the
    positive control must keep FULLY with the evidence line. Removing the gate call reds both."""
    m = load()
    good = (COV_U / "Expect" / "Vararg04.lua").read_text(encoding="utf-8")
    for body, want, evidence in (("local v1, v2 = ...\n", "PARTIALLY_RESOLVED", False),
                                 (good, "FULLY_RESOLVED", True)):
        with tempfile.TemporaryDirectory() as d:
            script = Path(d) / "fake_bc.py"
            script.write_text(
                "import sys\n"
                "hdr = '-- Devirtualization status: FULLY_RESOLVED (完全還原)\\n'\n"
                f"body = {body!r}\n"
                "open(sys.argv[2], 'w', encoding='utf-8').write(hdr + body)\n",
                encoding="utf-8")
            src = Path(d) / "in.luau"
            shutil.copyfile(COV_U / "Binary" / "Vararg04.luau", src)
            tool = m.Tool("fakebc", "fake bytecode reader",
                          [sys.executable, str(script), "{input}", "{output}"],
                          mode="file", needs="bytecode", produces="source", timeout=60)
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = m.restore_one(src, [tool], _args(m, d, order=["fakebc"]))
            shown = buf.getvalue()
            assert rc == 0, shown
            assert "[覆蓋閘門]" in shown, shown
            delivered = [p for p in (Path(d) / "out").rglob("*.lua")
                         if p.read_text(encoding="utf-8").startswith("-- Devirtualization status:")]
            assert delivered, shown
            for p in delivered:
                head = p.read_text(encoding="utf-8")
                assert head.splitlines()[0].startswith(f"-- Devirtualization status: {want}"), (p, head[:300])
                if evidence:
                    assert "位元組碼指令流有引用" in head, (p, head[:400])
            if not evidence:
                assert "部分還原" in shown, shown


def t_cov_check_cli_reports_full_missing_counts():
    """The missing-constant lists are display samples capped at 3; the counts must be the
    FULL totals (p693 三審 A2 MED1). sample-2753 references 101 strings / 63 numbers; a
    delivery keeping only `print(1)` loses 101s/62n and must not be described as losing 3."""
    node = shutil.which("node")
    assert node, "this suite's product needs node; the checker cannot stand in for it"
    with tempfile.TemporaryDirectory() as d:
        delivery = Path(d) / "delivery.lua"
        delivery.write_text("print(1)\n", encoding="utf-8")
        r = subprocess.run([node, str(ROOT / "tools" / "cov_check.js"), str(COV_2753),
                            str(delivery)], capture_output=True, text=True, timeout=120)
        assert r.returncode == 0, (r.returncode, r.stderr)
        v = json.loads(r.stdout.strip().splitlines()[-1])
        assert v["verdict"] == "fail", v
        assert v["missingStringCount"] == 101 and v["missingNumberCount"] == 62, v
        assert len(v["missingStrings"]) <= 3 and len(v["missingNumbers"]) <= 3, v


def t_coverage_gate_fail_header_counts_every_missing_constant():
    """Gate level of MED1: the demotion header states the FULL number of lost constants,
    not the size of the capped display sample - 101s/62n here, never 3s/3n."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        best = Path(d) / "best.lua"
        best.write_text("-- Devirtualization status: FULLY_RESOLVED (完全還原)\nprint(1)\n",
                        encoding="utf-8")
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            m.coverage_gate(best, COV_2753, "lua_bytecode", {"source": [best], "bytecode": []})
        data = best.read_text(encoding="utf-8")
        assert data.splitlines()[0].startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), data[:200]
        mm = re.search(r"不是完全還原: (\d+)s/(\d+)n", data)
        assert mm, data[:400]
        assert (int(mm.group(1)), int(mm.group(2))) == (101, 62), data[:400]
        assert "101 字串／62 數字" in buf.getvalue(), buf.getvalue()


def t_coverage_gate_skip_needs_the_header_evidence_line_not_a_body_quote():
    """MED2: a string constant in the BODY quoting the evidence phrase is not evidence.
    The skip honours only the full evidence-line shape inside the leading header comment
    block; otherwise a crafted input makes the gate skip itself and FULLY leaves unverified.
    Here the quoted line sits within the first 400 characters, so a whole-file substring
    skip (the old shape) would return early and leave this FULLY - it must demote instead."""
    m = load()
    body = ("local s = [[\n"
            "-- 位元組碼指令流有引用、而且在本檔裡找得到的常數（字串／數字）: 99s/99n\n"
            "]]\nlocal v1, v2 = ...\n")
    with tempfile.TemporaryDirectory() as d:
        best = Path(d) / "best.lua"
        best.write_text("-- Devirtualization status: FULLY_RESOLVED (完全還原)\n" + body,
                        encoding="utf-8")
        with contextlib.redirect_stdout(io.StringIO()):
            m.coverage_gate(best, COV_U / "Binary" / "Vararg04.luau", "luau_bytecode",
                            {"source": [best], "bytecode": []})
        data = best.read_text(encoding="utf-8")
        assert data.splitlines()[0].startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), data[:300]
        assert data.endswith(body), "the gate touched the program text"


def t_dispatcher_gate_checks_every_fullly_candidate_not_only_the_winner():
    """MED3 through restore_one: two bytecode readers both hand back FULLY text with a lost
    constant; only one wins. Every FULLY candidate in the delivery folder is a claim the
    user can read, so both must leave PARTIAL - winner-only rechecking leaves the loser
    FULLY. Removing the all-artifacts loop reds this case."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        tools = []
        # the two bodies must DIFFER: byte-identical candidates would be covered by twin
        # stamping even under winner-only gating, and the loop would not be pinned.
        for key, tail in (("fakea", ""), ("fakeb", "print('b')\n")):
            script = Path(d) / f"{key}.py"
            script.write_text(
                "import sys\n"
                "hdr = '-- Devirtualization status: FULLY_RESOLVED (完全還原)\\n'\n"
                f"open(sys.argv[2], 'w', encoding='utf-8').write(hdr + 'local v1, v2 = ...\\n' + {tail!r})\n",
                encoding="utf-8")
            tools.append(m.Tool(key, f"fake reader {key}",
                                [sys.executable, str(script), "{input}", "{output}"],
                                mode="file", needs="bytecode", produces="source", timeout=60))
        src = Path(d) / "in.luau"
        shutil.copyfile(COV_U / "Binary" / "Vararg04.luau", src)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = m.restore_one(src, tools, _args(m, d, order=["fakea", "fakeb"]))
        shown = buf.getvalue()
        assert rc == 0, shown
        delivered = [p for p in (Path(d) / "out").rglob("*.lua")
                     if p.read_text(encoding="utf-8").startswith("-- Devirtualization status:")]
        assert len(delivered) >= 2, shown
        for p in delivered:
            head = p.read_text(encoding="utf-8")
            assert head.splitlines()[0].startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), (p, head[:300])


def t_unpromised_is_registered_and_kept_off_the_default_rows():
    """UnPromised is a real, opt-in static deobfuscator: registered when its wrapper, the
    vendored CLI and a Lua 5.1 interpreter all exist, but deliberately absent from every
    by_verdict / by_kind row so it cannot shrink a normal delivery (measured 2026-11-28: its
    615 B lift on the frozen Prometheus L3 file is smaller than the chain's 2,308 B)."""
    m = load()
    names = [t.key for t in m.discover_tools()]
    if not (ROOT / "decompiler-tools" / "3-obfuscators" / "Prometheus" / "bin" /
            ("lua.exe" if os.name == "nt" else "lua")).is_file() and not shutil.which("lua"):
        return  # no interpreter on this machine: the row is allowed to stand down
    assert "unpromised" in names, names[-12:]
    order = m.SIG["tool_order"]
    for group in ("by_kind", "by_verdict"):
        rows = order.get(group, {})
        for k, v in rows.items():
            if isinstance(v, (list, tuple)):
                assert "unpromised" not in v, (group, k)
    default_rows = order.get("default", [])
    assert "unpromised" not in default_rows, default_rows
    row = next(t for t in m.discover_tools() if t.key == "unpromised")
    assert row.unproven_lift is True, "the static lift must cap the next step's verdict"


def t_unpromised_wrapper_refuses_a_plain_file_and_a_missing_one():
    """Refusal contract: a non-obfuscated input (engine output == input) and a missing file
    both return non-zero and never write an output file - a wrong input cannot come back
    wearing this engine's PARTIALLY_RESOLVED header."""
    wrap = ROOT / "tools" / "unpromised_lift.py"
    with tempfile.TemporaryDirectory() as d:
        plain = Path(d) / "plain.lua"
        plain.write_text('print("hello")\n', encoding="utf-8")
        out = Path(d) / "out.lua"
        r = subprocess.run([sys.executable, str(wrap), str(plain), str(out)],
                           capture_output=True, text=True, timeout=60)
        assert r.returncode == 3, (r.returncode, r.stdout, r.stderr)
        assert not out.exists()
        r2 = subprocess.run([sys.executable, str(wrap), str(Path(d) / "absent.lua"), str(out)],
                            capture_output=True, text=True, timeout=60)
        assert r2.returncode == 3, (r2.returncode, r2.stdout, r2.stderr)
        assert not out.exists()


def t_unpromised_beep_is_disabled_in_the_lua_prelude():
    """The upstream engine beeps through pcall(os.execute, ...) / pcall(io.popen, ...) on every
    pass. That is a host side effect, so the wrapper MUST neutralise both globals in the Lua
    prelude it passes to the interpreter (upstream files stay byte-identical). This case scores
    the exact prelude string, so removing the guard turns this case red - a probe that printed
    a claim without asserting it would be the p676 mistake."""
    wrap = (ROOT / "tools" / "unpromised_lift.py").read_text(encoding="utf-8")
    assert 'os.execute=nil;io.popen=nil' in wrap, "the beep-neutralising prelude was removed"
    src = (ROOT / "decompiler-tools" / "2-deobfuscators" / "UnPromisedDeobfuscator" /
           "src" / "pipeline" / "deobf.lua").read_text(encoding="utf-8")
    assert "os.execute" in src and "io.popen" in src, \
        "the upstream beep we documented in SOURCE.txt is no longer there - re-audit the claim"


def t_unpromised_wrapper_restores_a_real_fixture_without_executing_it():
    """End to end on the vendored real Prometheus medium fixture: the wrapper must hand back
    readable source with a PARTIALLY_RESOLVED header and no personal absolute path. The beep
    side effect itself is scored by t_unpromised_beep_is_disabled_in_the_lua_prelude."""
    up = ROOT / "decompiler-tools" / "2-deobfuscators" / "UnPromisedDeobfuscator"
    fixture = up / "tests" / "not" / "obfuscated" / "non_roblox" / "prometheus" / "medium" / "lua.lua"
    wrap = ROOT / "tools" / "unpromised_lift.py"
    if not fixture.is_file() or not wrap.is_file():
        return
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "restored.lua"
        r = subprocess.run([sys.executable, str(wrap), str(fixture), str(out)],
                           capture_output=True, text=True, timeout=180)
        assert r.returncode == 0, (r.returncode, r.stdout, r.stderr)
        text = out.read_text(encoding="utf-8")
        assert text.splitlines()[0].startswith(
            "-- Devirtualization status: PARTIALLY_RESOLVED"), text[:200]
        for must in ("standalone-lua", "sum", "ipairs"):
            assert must in text, (must, text[:400])
        assert "C:\\Users" not in text and "/Users/" not in text, "absolute path leaked"


def t_prometheus_fixed_is_registered_static_and_opt_in():
    """The newly vendored second reader is real but must not replace the default chain: its
    smaller, provenance-free output measured below the incumbent on the frozen shell."""
    m = load()
    if shutil.which("node") is None:
        print("  SKIP t_prometheus_fixed_is_registered_static_and_opt_in (no node)")
        return
    root = ROOT / "decompiler-tools" / "2-deobfuscators" / "Prometheus-Deobfuscator-Fixed"
    row = next((t for t in m.discover_tools() if t.key == "prometheus_fixed"), None)
    assert row is not None, "prometheus_fixed was not discovered"
    assert Path(row.argv[1]) == root / "bin" / "pdeobf.js", row.argv
    assert row.produces == "source" and row.unproven_lift is True
    assert "moonveil_deobf" in m.INPUT_EXECUTING_EXTERNAL_KEYS
    assert "prometheus_fixed" not in m.INPUT_EXECUTING_EXTERNAL_KEYS
    for group in ("by_kind", "by_verdict"):
        for key, seq in m.SIG["tool_order"].get(group, {}).items():
            assert "prometheus_fixed" not in seq, (group, key)
    with tempfile.TemporaryDirectory() as d:
        plain = Path(d) / "plain.lua"
        plain.write_text('print("hello")\n', encoding="utf-8")
        out = Path(d) / "refused.lua"
        cmd = [str(x).replace("{input}", str(plain)).replace("{output}", str(out))
               for x in row.argv]
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        assert r.returncode == 3 and not out.exists(), (r.returncode, r.stdout, r.stderr)


def t_prometheus_fixed_restores_a_generated_shell_through_the_chain():
    """Positive control on the actual dispatcher and final Desktop selection. Both the exact
    one-step order and the two-step order must deliver a capped artifact; two independent runs
    of each order must agree byte for byte, with no duplicate status header."""
    import hashlib
    m = load()
    if not any(t.key == "prometheus_fixed" for t in m.discover_tools()):
        print("  SKIP t_prometheus_fixed_restores_a_generated_shell_through_the_chain")
        return
    with tempfile.TemporaryDirectory() as d:
        art = _prom_artifact(d, "Medium")
        final_hashes = {}
        for order in ("prometheus_fixed", "prometheus_fixed,main_launcher"):
            snapshots = []
            for attempt in (1, 2):
                base = Path(d) / f"{order.replace(',', '_')}_{attempt}"
                out, desk = base / "deob", base / "desktop"
                r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(art),
                                    "--order", order, "--desktop", "--desktop-dir", str(desk),
                                    "--no-original", "--no-provision", "--out", str(out)],
                                   capture_output=True, text=True, encoding="utf-8", errors="replace",
                                   timeout=600)
                assert r.returncode == 0, (order, attempt, r.returncode, r.stdout[-1200:], r.stderr[-400:])
                assert "[執行]" in r.stdout and "prometheus_fixed" in r.stdout, r.stdout[-1200:]
                assert "交付那份的檔頭自己寫著：部分還原" in r.stdout, r.stdout[-1200:]
                delivered = desk / "obfuscated_反混淆.lua"
                assert delivered.is_file(), (order, attempt, r.stdout[-1200:], list(desk.glob("*")))
                final = delivered.read_text(encoding="utf-8", errors="replace")
                assert final.count("-- Devirtualization status:") == 1, (order, attempt, final[:800])
                assert final.startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), final[:800]
                assert "FULLY_RESOLVED" not in final[:1200], final[:800]
                assert "prometheus_fixed" in final[:1200] \
                    and ("lift source" in final[:1200] or "提升來源" in final[:1200]), final[:800]
                final_hashes[order] = hashlib.sha256(delivered.read_bytes()).hexdigest()
                files = sorted(list(out.rglob("*.lua")) + list(desk.glob("*.lua")))
                assert files, (order, attempt)
                for p in files:
                    text = p.read_text(encoding="utf-8", errors="replace")
                    assert text.count("-- Devirtualization status:") == 1, (order, attempt, p, text[:800])
                    assert text.startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), \
                        (order, attempt, p, text[:800])
                    assert "FULLY_RESOLVED" not in text[:1200], (order, attempt, p, text[:800])
                    assert "prometheus_fixed" in text[:1200] \
                        and ("lift source" in text[:1200] or "提升來源" in text[:1200]), \
                        (order, attempt, p, text[:800])
                snapshots.append({str(p.relative_to(base)): hashlib.sha256(p.read_bytes()).hexdigest()
                                  for p in files})
            assert snapshots[0] == snapshots[1], (order, snapshots)
        assert final_hashes["prometheus_fixed"] != final_hashes["prometheus_fixed,main_launcher"], \
            "adding the successful Node step must still promote its partial result over a raw external lift"


def t_prometheus_fixed_static_chain_never_executes_its_canary():
    """A protected canary program must be lifted without its file-writing statement running."""
    m = load()
    if not any(t.key == "prometheus_fixed" for t in m.discover_tools()):
        print("  SKIP t_prometheus_fixed_static_chain_never_executes_its_canary")
        return
    with tempfile.TemporaryDirectory() as d:
        canary = Path(d) / "prometheus_fixed_canary.txt"
        source = _LEAKD_SRC + [
            'if os.getenv("PROM_FIXED_CANARY") == "1" then',
            '  local f = io.open("%s", "w")' %
            str(canary).replace("\\", "\\\\").replace('"', '\\"'),
            '  if f then f:write("executed") f:close() end',
            'end',
        ]
        old = os.environ.pop("PROM_FIXED_CANARY", None)
        try:
            art = _prom_artifact(d, "Medium", source)
        finally:
            if old is not None:
                os.environ["PROM_FIXED_CANARY"] = old
        assert not canary.exists(), "the obfuscator fixture generator ran the canary"
        env = dict(os.environ, PROM_FIXED_CANARY="1")
        out = Path(d) / "deob"
        r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(art),
                            "--static-only", "--order", "prometheus_fixed,main_launcher",
                            "--no-desktop", "--no-provision", "--out", str(out)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=600, env=env)
        assert r.returncode == 0, (r.returncode, r.stdout[-1200:], r.stderr[-400:])
        assert "[執行]" in r.stdout and "prometheus_fixed" in r.stdout, r.stdout[-1200:]
        assert not canary.exists(), "the protected input's canary statement ran"
        text = "\n".join(p.read_text(encoding="utf-8", errors="replace")
                         for p in out.rglob("*.lua"))
        assert "hello" in text and "PARTIALLY_RESOLVED" in text, text[:800]
        lua = next((ROOT / "decompiler-tools" / "3-obfuscators" / "Prometheus" / "bin" / n
                    for n in ("lua.exe", "lua")
                    if (ROOT / "decompiler-tools" / "3-obfuscators" / "Prometheus" / "bin" / n).is_file()),
                   shutil.which("lua"))
        assert lua, "no Lua 5.1 runtime for the canary positive control"
        r2 = subprocess.run([str(lua), str(art)], capture_output=True, text=True,
                            encoding="utf-8", errors="replace", timeout=60, env=env, cwd=d)
        assert canary.exists(), \
            "negative control failed: executing the same artifact did not run the canary (%s)" % \
            (r2.stdout[-800:] + r2.stderr[-300:])


def t_unproven_lift_cap_stamps_one_header_and_preserves_the_body():
    """The dispatcher's own artifact needs the cap too, including a raw last-step result.
    Re-stamping is byte-stable, a shebang/BOM stays first, and a quoted status in the program
    body is not mistaken for a second delivered header."""
    m = load()
    body = "local answer = 42\r\nprint(answer)\r\n"
    canonical = ('-- lift source: external static lift (prometheus_fixed) cannot prove '
                 'completeness; omitted statements cannot be recovered by later steps, so the '
                 'status is capped at "partially resolved".\n')
    cases = [
        (body.encode(), "PARTIALLY_RESOLVED", True),
        (("-- Devirtualization status: FULLY_RESOLVED (fully resolved)\n"
          "-- engine: prometheus_fixed (external)\n" + body).encode(), "PARTIALLY_RESOLVED", False),
        (("-- Devirtualization status: FULLY_RESOLVED (完全還原)\n" + body).encode(),
         "PARTIALLY_RESOLVED", True),
        (("-- Devirtualization status: PARTIALLY_RESOLVED (partially resolved)\n"
          + canonical + body).encode(), "PARTIALLY_RESOLVED", False),
        (("-- Devirtualization status: TRACE_ONLY (trace only)\n" + body).encode(),
         "TRACE_ONLY", False),
        (("#!/usr/bin/env lua\n" + body).encode(), "PARTIALLY_RESOLVED", True),
        (b"\xef\xbb\xbf" + body.encode(), "PARTIALLY_RESOLVED", True),
        (("local quoted = [[\n-- Devirtualization status: FULLY_RESOLVED\n]]\n"
          + body).encode(), "PARTIALLY_RESOLVED", True),
    ]
    with tempfile.TemporaryDirectory() as d:
        for i, (raw, want, zh) in enumerate(cases):
            p = Path(d) / f"case{i}.lua"
            p.write_bytes(raw)
            twin = Path(d) / f"twin{i}.lua"
            twin.write_bytes(raw)
            assert m.cap_unproven_lift(p, "prometheus_fixed", {"source": [p, twin]})
            capped = p.read_bytes()
            text = m.decode_bytes(capped)
            assert text.count("-- Devirtualization status:") == (2 if i == 7 else 1), (i, text[:500])
            assert m.restore_status(p) == want, (i, text[:500])
            status_line = next(ln for ln in text.splitlines()
                               if ln.startswith("-- Devirtualization status:"))
            assert "fully resolved" not in status_line and "完全還原" not in status_line, \
                (i, status_line)
            assert "prometheus_fixed" in text[:1200], (i, text[:500])
            assert ("提升來源" if zh else "lift source") in text[:1200], (i, text[:500])
            assert twin.read_bytes() == capped, i
            if i == 1:
                assert "-- engine: prometheus_fixed (external)" in text
                assert "-- external lift report (upstream provenance follows):" in text
            if i == 3:
                assert capped == raw, "an already capped artifact must remain byte-identical"
            if i in (0, 1, 2, 4, 5, 6):
                assert text.endswith(body), (i, text[-200:])
            assert m.cap_unproven_lift(p, "prometheus_fixed", {"source": [p, twin]})
            assert p.read_bytes() == capped, f"case {i} changed on the second stamp"
        p = Path(d) / "upstream-report.lua"
        p.write_bytes(("-- engine: fixture\n--   liftedBlocks=3\n" + body).encode())
        assert m.cap_unproven_lift(p, "fixture", {"source": [p]})
        text = m.decode_bytes(p.read_bytes())
        assert "-- external lift report (upstream provenance follows):" in text
        assert "-- engine: fixture" in text and "--   liftedBlocks=3" in text


def t_final_winner_is_capped_for_each_unproven_order_and_plain_files_are_unchanged():
    """Exercise output selection, not just propagation: a raw FULLY external lift cannot
    outrank a later partial result, and it remains capped when the later step fails or the
    external lift itself is the last delivered step."""
    class _Ok:
        returncode, stdout, stderr = 0, "", ""

    class _Failed:
        returncode, stdout, stderr = 1, "", ""

    for order, last_unproven, fail_last, want_state in (
            ("prometheus_fixed", False, False, "PARTIALLY_RESOLVED"),
            ("prometheus_fixed,main_launcher", False, True, "PARTIALLY_RESOLVED"),
            ("prometheus_fixed,main_launcher", False, False, "PARTIALLY_RESOLVED"),
            ("prometheus_fixed,last_external", True, False, "PARTIALLY_RESOLVED")):
        m = load()
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "chain.lua"
            src.write_text(OUTER, encoding="utf-8")
            before = src.read_bytes()
            keys = order.split(",")
            tools = [m.Tool(k, k, [k, "{input}", "{output}"], produces="source",
                            unproven_lift=(k == "prometheus_fixed" or
                                           (k == "last_external" and last_unproven)))
                     for k in keys]
            m.discover_tools = lambda: tools
            m.pick = lambda _t, _k, _o, seq=None: [
                next(t for t in tools if t.key == k) for k in seq]
            seen: dict[str, dict] = {}

            def fake_run(argv, **kw):
                key = argv[0]
                seen[key] = dict(kw.get("env") or {})
                if key == "main_launcher" and fail_last:
                    return _Failed()
                body = ("local answer = 42\nprint(answer)\n" if key == "prometheus_fixed" else
                        "-- Devirtualization status: FULLY_RESOLVED (fully resolved)\n"
                        "local answer = 42\nprint(answer)\n")
                Path(argv[-1]).write_text(body, encoding="utf-8")
                return _Ok()

            real = m.capped_external_run
            m.capped_external_run = fake_run
            try:
                rc, shown = _run_main(m, [str(src), "--out", str(Path(d) / "out"),
                                          "--order", order, "--no-desktop", "--no-provision"])
            finally:
                m.capped_external_run = real
            assert rc == 0, (order, shown[-1200:])
            assert src.read_bytes() == before, order
            assert "交付那份的檔頭自己寫著：部分還原" in shown, (order, shown[-1000:])
            if len(keys) > 1:
                assert seen[keys[-1]].get("DEOB_LIFT_UNPROVEN") == "prometheus_fixed", seen
            outs = list((Path(d) / "out").rglob("*.lua"))
            assert outs, (order, shown)
            for p in outs:
                text = p.read_text(encoding="utf-8")
                assert text.count("-- Devirtualization status:") == 1, (order, p, text[:500])
                assert m.restore_status(p) == want_state, (order, p, text[:500])
                assert ("lift source" in text or "提升來源" in text) \
                    and "prometheus_fixed" in text, (order, p, text[:500])
                assert "FULLY_RESOLVED" not in text[:500], (order, p, text[:500])

    for plain in (False, True):
        m = load()
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "plain.lua"
            src.write_text("local a = 1\nprint(a)\n" if plain else OUTER, encoding="utf-8")
            proven = m.Tool("proven_lift", "proven", ["proven", "{input}", "{output}"],
                            produces="source", unproven_lift=False)
            m.discover_tools = lambda: [proven]
            m.pick = lambda tools, _k, _o, seq=None: tools
            real = m.capped_external_run
            m.capped_external_run = _writer(m, {"proven": CLEAN})
            try:
                rc, shown = _run_main(m, [str(src), "--out", str(Path(d) / "out"),
                                          "--no-desktop", "--no-provision"])
            finally:
                m.capped_external_run = real
            assert rc == 0, shown[-900:]
            out = next((Path(d) / "out").rglob("*.lua"))
            assert out.read_bytes() == CLEAN.replace("\n", os.linesep).encode("utf-8"), \
                (plain, out.read_text())
            assert "lift source" not in out.read_text(encoding="utf-8")
            assert "部分還原" not in shown, shown[-900:]


def t_unproven_last_bytecode_step_keeps_a_valid_coverage_verdict_json():
    """The final cap changes the claim, not the recovered bytes or the checker's JSON
    contract. This external unproven reader is the entire ordered plan and the final winner."""
    m = load()
    good = (COV_U / "Expect" / "Vararg04.lua").read_text(encoding="utf-8")
    with tempfile.TemporaryDirectory() as d:
        script = Path(d) / "external_last.py"
        script.write_text(
            "import sys\n"
            "hdr = '-- Devirtualization status: FULLY_RESOLVED (fully resolved)\\n'\n"
            f"body = {good!r}\n"
            "open(sys.argv[2], 'w', encoding='utf-8', newline='').write(hdr + body)\n",
            encoding="utf-8")
        src = Path(d) / "in.luau"
        shutil.copyfile(COV_U / "Binary" / "Vararg04.luau", src)
        before = src.read_bytes()
        tool = m.Tool("external_last", "external last",
                      [sys.executable, str(script), "{input}", "{output}"],
                      needs="bytecode", produces="source", unproven_lift=True)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = m.restore_one(src, [tool], _args(m, d, order=["external_last"]))
        shown = buf.getvalue()
        assert rc == 0, shown
        assert src.read_bytes() == before
        out = next((Path(d) / "out").rglob("*.lua"))
        text = out.read_text(encoding="utf-8")
        assert text.count("-- Devirtualization status:") == 1, text[:500]
        assert m.restore_status(out) == "PARTIALLY_RESOLVED", text[:500]
        assert "lift source" in text and "external_last" in text, text[:500]
        assert text.endswith(good), "the cap rewrote recovered program bytes"
        assert "部分還原" in shown, shown[-900:]
        r = subprocess.run([shutil.which("node"), str(ROOT / "tools" / "cov_check.js"),
                            str(src), str(out)], capture_output=True, text=True, timeout=120)
        assert r.returncode == 0, (r.returncode, r.stdout, r.stderr)
        verdict = json.loads(r.stdout.strip().splitlines()[-1])
        assert verdict["verdict"] == "pass", verdict
        assert verdict["checkedStrings"] + verdict["checkedNumbers"] >= 1, verdict


def t_user_guides_do_not_confuse_delivery_with_completeness_or_deny_local_patches():
    guide = (ROOT / "Documentation" / "自動化腳本說明.md").read_text(encoding="utf-8")
    assert "代碼 0 只表示至少一步有交付，包含部分還原" in guide
    assert "它的 3 是「沒有可執行的計畫」，不是部分還原" in guide
    assert "非 0（含 3＝部分還原）" not in guide
    tools = (ROOT / "decompiler-tools" / "README.md").read_text(encoding="utf-8")
    assert "不可假設每個資料夾都完全未修改" in tools
    assert "每個資料夾都是原專案，沒有改過" not in tools


def t_luadejit_is_registered_static_and_kept_off_default_rows():
    m = load()
    root = ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luadejit"
    assert (root / "LICENSE").is_file() and (root / "SOURCE.txt").is_file()
    row = next((t for t in m.discover_tools() if t.key == "luadejit"), None)
    if os.name != "nt":
        assert row is None, "this round ships only the measured Windows binary"
        return
    assert row is not None, "luadejit was not discovered"
    assert Path(row.argv[0]) == root / "bin" / "win-x64" / "luadejit.exe", row.argv
    assert row.argv[1:] == ["{input}"] and row.mode == "stdout", row.argv
    assert row.needs == "bytecode" and row.produces == "source", (row.needs, row.produces)
    assert row.unproven_lift is True
    assert "luadejit" not in m.INPUT_EXECUTING_EXTERNAL_KEYS
    for group in ("by_kind", "by_verdict"):
        for key, seq in m.SIG["tool_order"].get(group, {}).items():
            assert "luadejit" not in seq, (group, key)
    assert "luadejit" not in m.SIG["tool_order"]["default"]


def t_luadejit_direct_positive_and_negative_controls():
    m = load()
    row = next((t for t in m.discover_tools() if t.key == "luadejit"), None)
    if row is None:
        return
    fixture = (ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luac-parser-rs" /
               "tests" / "luajit" / "string.luac")
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "string.lua"
        cmd = [str(x).replace("{input}", str(fixture)).replace("{output}", str(out))
               for x in row.argv]
        r = subprocess.run(cmd, capture_output=True, timeout=60)
        assert r.returncode == 0 and r.stdout.strip(), (r.returncode, r.stdout, r.stderr)
        out.write_bytes(r.stdout)
        lua = shutil.which("lua")
        if not lua:
            print("  SKIP t_luadejit_direct_positive_and_negative_controls behavior compare (needs Lua 5.1)")
        if lua:
            a = subprocess.run([lua, str(fixture.with_suffix(".lua"))],
                               capture_output=True, timeout=20)
            b = subprocess.run([lua, str(out)], capture_output=True, timeout=20)
            assert a.returncode == b.returncode == 0, (a.stderr, b.stderr)
            assert a.stdout == b.stdout, (a.stdout, b.stdout)
        plain = Path(d) / "plain.ljbc"
        plain.write_text('print("not bytecode")\n', encoding="utf-8")
        r2 = subprocess.run([str(row.argv[0]), str(plain)], capture_output=True, timeout=60)
        assert r2.returncode != 0 and r2.stdout == b"", (r2.returncode, r2.stdout, r2.stderr)
        r3 = subprocess.run([str(row.argv[0]), str(Path(d) / "missing.ljbc")],
                            capture_output=True, timeout=60)
        assert r3.returncode != 0 and r3.stdout == b"", (r3.returncode, r3.stdout, r3.stderr)


def t_luadejit_ljbc_dispatches_statically_and_repeats_byte_for_byte():
    import hashlib
    m = load()
    if not any(t.key == "luadejit" for t in m.discover_tools()):
        return
    assert ".ljbc" in m.SCRIPT_EXT and ".ljbc" in m.DOWNLOAD_EXT and ".ljbc" in m.REPO_SCRIPT_EXT
    fixture = (ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luac-parser-rs" /
               "tests" / "luajit" / "string.luac")
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "string.ljbc"
        shutil.copyfile(fixture, src)
        before = src.read_bytes()
        snapshots = []
        for attempt in (1, 2):
            out = Path(d) / f"out{attempt}"
            r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(src),
                                "--static-only", "--order", "luadejit,main_launcher",
                                "--no-desktop", "--no-provision", "--out", str(out)],
                               capture_output=True, text=True, encoding="utf-8", errors="replace",
                               timeout=180)
            assert r.returncode == 0, (r.returncode, r.stdout[-1200:], r.stderr[-400:])
            assert "[執行]" in r.stdout and "luadejit" in r.stdout, r.stdout[-1200:]
            delivered = sorted(out.glob("*.out.lua"))
            assert len(delivered) == 1, (delivered, r.stdout[-1200:])
            text = delivered[0].read_text(encoding="utf-8")
            assert text.startswith("-- Devirtualization status: PARTIALLY_RESOLVED"), text[:500]
            assert "FULLY_RESOLVED" not in text[:1200], text[:500]
            snapshots.append({p.relative_to(out).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                              for p in delivered})
        assert snapshots[0] == snapshots[1], snapshots
        assert src.read_bytes() == before


def t_luadejit_is_not_used_for_plain_ljbc_or_default_dispatch():
    import re
    m = load()
    if not any(t.key == "luadejit" for t in m.discover_tools()):
        return
    fixture = (ROOT / "decompiler-tools" / "1-bytecode-decompilers" / "luadejit" /
               "crates" / "luadejit-core" / "tests" / "fixtures" / "return_str" / "input.bc")
    with tempfile.TemporaryDirectory() as d:
        plain = Path(d) / "plain.ljbc"
        plain.write_text('print("PLAIN_LJBC_WITNESS")\n', encoding="utf-8")
        for name, src, extra in (("plain", plain, []),
                                 ("default", fixture, []),
                                 ("explicit", fixture, ["--order", "luadejit,main_launcher"])):
            out = Path(d) / ("out_" + name)
            r = subprocess.run([sys.executable, str(ROOT / "auto-decompile.py"), str(src),
                                "--static-only", "--no-desktop", "--no-provision", "--out", str(out)]
                               + extra, capture_output=True, text=True, encoding="utf-8",
                               errors="replace", timeout=180)
            ran = re.findall(r"^\[執行\].* luadejit \(", r.stdout, re.M)
            if name == "explicit":
                assert ran, r.stdout[-1200:]
            else:
                assert not ran, (name, r.stdout[-1200:])


def t_luadejit_harness_refuses_all_failed_behaviour_cards():
    import importlib.util
    spec = importlib.util.spec_from_file_location("p703_luadejit_verify", ROOT / "tools" / "luadejit_verify.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    report = {
        "fixtures": 88, "real_files": 9, "fixture_failed": 0, "behaviour_mismatch": 0,
        "behaviour_cards": 87, "behaviour_both_rc0": 0, "behaviour_equal": 87,
        "both_error_equal_not_success": 87, "negative_controls": [{"rc": 1, "stdout_bytes": 0}],
        "fuzz_failed": 0, "cargo": [],
    }
    assert not mod.report_passes(report, "lua")
    report.update(behaviour_both_rc0=71, both_error_equal_not_success=16)
    assert mod.report_passes(report, "lua")
    source = (ROOT / "tools" / "luadejit_verify.py").read_text(encoding="utf-8")
    assert "cwd=ENGINE" in source, "cargo quality commands must run inside the pinned engine"


def t_pyluajit_is_opt_in_static_capped_and_strips_upstream_bom():
    """PythonLuaJITDecompiler（0o120，MIT commit dbbad388）是 2026-12-03 進場的第二台
    純 Python LuaJIT 靜態讀者：本樹 7 支真 .ljbc 7/7 rc=0、去 BOM 後全過 luac -p。
    它沒有等價性證明（unproven_lift），文字比 LJD 少，所以不進任何預設棒次、點名才跑。
    上游逐位元組不變；BOM 由我們自己的 wrapper 去掉（Lua 5.1 luac -p 會在 byte 0 的
    EF BB BF 直接報 unexpected symbol）。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "pyluajit" in tools, "今天進場的工具必須真的註冊，不是只寫在 README"
    pj = tools["pyluajit"]
    assert pj.unproven_lift is True, "它沒有答案卡等價性證明，狀態必須封頂"
    assert pj.produces == "source" and pj.mode == "stdout"
    routed = {k for group in (m.SIG["tool_order"]["by_kind"],
                              m.SIG["tool_order"]["by_verdict"])
              for seq in group.values() for k in seq}
    assert "pyluajit" not in routed, "它是 opt-in，不得進預設路由"
    assert "pyluajit" not in m.SIG["tool_order"]["default"]
    assert "pyluajit" not in m.INPUT_EXECUTING_EXTERNAL_KEYS, "它是純靜態，不執行輸入"

    root = m.BASE
    vend = root / "decompiler-tools" / "1-bytecode-decompilers" / "PythonLuaJITDecompiler"
    assert (vend / "SOURCE.txt").is_file(), "SOURCE.txt 必須在 vendored 資料夾裡"
    assert (vend / "LICENSE").is_file()
    up = (vend / "luajit-decompiler.py").read_bytes()
    assert len(up) == 692996, "上游單檔被改過（上游承諾逐位元組不變）"
    wrap = (root / "src" / "pyluajit_cli.py").read_text(encoding="utf-8")
    assert 'b"\\xef\\xbb\\xbf"' in wrap, "BOM 去除的守衛不見了"
    assert "--fail-on-unsupported-statements" in wrap, "上游的保守開關沒接上"


def t_pyluajit_timeout_has_two_x_load_headroom():
    """p688 的「外層上限至少是實測併發最慢兩倍」這條尺對每一台 bytecode reader 都適用，
    新進場的 pyluajit 也在內。2026-12-03 第一次註冊給 180s，完整 npm test 的
    t_no_bytecode_reader_is_cut_off_below_what_a_loaded_run_measured 當場抓到：
    同排最慢那一棒實測 258s，180s 連一倍都不到。改成 600s（258s 的 2.3 倍），
    與 cLua 同排一致。wrapper 自己對單檔的 120s 上限保持不變（單檔實測最慢 10.6s），
    這裡管的是整條鏈的外層餘裕。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    if "pyluajit" not in tools:
        print("  SKIP t_pyluajit_timeout_has_two_x_load_headroom (pyluajit not installed here)")
        return
    assert tools["pyluajit"].timeout == 600, tools["pyluajit"].timeout
    assert tools["pyluajit"].timeout >= 258 * 2


def t_voltfuscator_is_opt_in_static_capped_and_vendored_untouched():
    """VoltFuscator（axom0022/voltfuscator-deobfuscator-byaxom，MIT，釘 b4ce9cac）是
    2026-12-04 進場的第一台 VoltFuscator v8/v8.1 靜態讀者：它沒有等價性證明
    （unproven_lift），所以不進任何預設棒次、點名才跑；上游逐位元組不變，SOURCE.txt
    必須先於任何程式碼存在於 vendored 資料夾。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "voltfuscator" in tools, "今天進場的工具必須真的註冊，不是只寫在 README"
    vf = tools["voltfuscator"]
    assert vf.unproven_lift is True, "它沒有答案卡等價性證明，狀態必須封頂"
    assert vf.produces == "source" and vf.mode == "file"
    routed = {k for group in (m.SIG["tool_order"]["by_kind"],
                              m.SIG["tool_order"]["by_verdict"])
              for seq in group.values() for k in seq}
    assert "voltfuscator" not in routed, "它是 opt-in，不得進預設路由"
    assert "voltfuscator" not in m.SIG["tool_order"]["default"]
    assert "voltfuscator" not in m.INPUT_EXECUTING_EXTERNAL_KEYS, "它是純靜態，不執行輸入"

    root = m.BASE
    vend = root / "decompiler-tools" / "2-deobfuscators" / "VoltFuscatorDeobfuscator"
    assert (vend / "SOURCE.txt").is_file(), "SOURCE.txt 必須在 vendored 資料夾裡"
    assert (vend / "LICENSE").is_file()
    assert "voltfuscatordeobfuscate.py" in (
        vend / "SOURCE.txt").read_text(encoding="utf-8"), "entry 名字要寫進出處"
    up = (vend / "source" / "voltfuscatordeobfuscate.py").read_bytes()
    assert len(up) == 24701, "上游單檔被改過（上游承諾逐位元組不變）"
    wrap = (root / "tools" / "voltfuscator_lift.py").read_text(encoding="utf-8")
    assert "Devirtualization status" in wrap, "狀態列守衛不見了"
    assert "body.strip() == original.strip()" in wrap, "拒絕原地交付的守衛不見了"
    assert "--force" in wrap, "上游的 --force 沒接上"


def t_voltfuscator_wrapper_recovers_fixtures_byte_exact_and_refuses_bad():
    """外層對上游 4 支小樣本的交付：檔頭是我們加的狀態列、本體逐位元組等於上游
    outputs/ 的答案卡；兩支大樣本與一支純 Lua 如實拒絕、不交檔、不 manufacture。"""
    import subprocess
    import tempfile
    m = load()
    root = m.BASE
    vend = root / "decompiler-tools" / "2-deobfuscators" / "VoltFuscatorDeobfuscator"
    wrap = root / "tools" / "voltfuscator_lift.py"
    py = shutil.which("python") or shutil.which("python3")
    assert wrap.is_file() and py
    hdr = b"-- Devirtualization status: PARTIALLY_RESOLVED"
    expect = {"voltfuscator v8 sample.txt": "v8.lua",
              "voltfuscator v8.1 normal robloxexec sample.txt": "normal.lua",
              "voltfuscator v8.1 ultra robloxexec sample.txt": "ultra.lua",
              "voltfuscator v8.1 ultra robloxexec sample2.txt": "ultra2.lua"}
    with tempfile.TemporaryDirectory() as d:
        out = Path(d)
        for name, ans in expect.items():
            target = out / (ans + ".out.lua")
            r = subprocess.run([py, str(wrap), str(vend / "samples" / name), str(target)],
                               capture_output=True, cwd=str(root))
            assert r.returncode == 0, (name, r.stderr[-300:])
            dbytes = target.read_bytes()
            assert dbytes.startswith(hdr)
            assert dbytes.split(b"\n", 1)[1] == (vend / "outputs" / ans).read_bytes(), name
        # negative: an unsupported large sample and a plain Lua file must be refused
        for bad in ("093_large_ultra_luau.lua.txt",):
            target = out / (bad + ".out.lua")
            r = subprocess.run([py, str(wrap), str(vend / "samples" / bad), str(target)],
                               capture_output=True, cwd=str(root))
            assert r.returncode != 0 and not target.exists(), bad
        plain = out / "plain.lua"
        plain.write_text('print("hi")\n', encoding="utf-8")
        target = out / "plain.out.lua"
        r = subprocess.run([py, str(wrap), str(plain), str(target)],
                           capture_output=True, cwd=str(root))
        assert r.returncode != 0 and not target.exists()


def t_luraph_v151_is_auto_routed_input_executing_and_vendored_untouched():
    """Luraph v15/v15.1（wawa2009，MIT，釘 afb699d0）：2026-12-17 依使用者裁決改為
    v15.1 版本自動路由（banner `Luraph Obfuscator v15.1` -> by_verdict.luraph_v151 首棒，
    不必手動 --order）；它會在隨附離線 Luau 沙盒裡執行輸入，所以 --static-only 必須丟掉它；
    上游逐位元組不變，SOURCE.txt 必須先於程式碼存在。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "luraph_v151" in tools, "今天進場的工具必須真的註冊，不是只寫在 README"
    lv = tools["luraph_v151"]
    assert lv.unproven_lift is True, "五份答案卡證明不了任意檔等價，狀態必須封頂"
    assert lv.produces == "source" and lv.mode == "file"
    assert lv.timeout >= 900
    # 2026-12-17 使用者明確授權打破原 opt-in 規則：v15.1 走版本自動路由，不必手動 --order。
    assert "luraph_v151" in m.SIG["tool_order"]["by_verdict"], "v15.1 必須進 by_verdict 自動路由"
    assert m.SIG["tool_order"]["by_verdict"]["luraph_v151"][0] == "luraph_v151", \
        "v15.1 dv 首棒必須是它自己，其它引擎只作 fallback"
    banners = [r["re"] for r in m.SIG["signatures"]["luraph_v151"]]
    assert any("15\\.1" in r for r in banners), "v15.1 banner 簽名必須存在才能自動辨識"
    assert "luraph_v151" in m.INPUT_EXECUTING_EXTERNAL_KEYS, "它會執行輸入，靜態模式要丟掉"

    root = m.BASE
    vend = root / "decompiler-tools" / "2-deobfuscators" / "LuraphV151Deobfuscator"
    assert (vend / "SOURCE.txt").is_file(), "SOURCE.txt 必須在 vendored 資料夾裡"
    assert (vend / "LICENSE").is_file()
    assert "afb699d0e320d195b6d80960dd3e7b6378d65270" in (
        vend / "SOURCE.txt").read_text(encoding="utf-8")
    entry = (vend / "deob.js").read_bytes()
    assert len(entry) == 8778, "上游 deob.js 被改過（上游承諾逐位元組不變）"
    wrap = (root / "tools" / "luraph_v151_lift.py").read_text(encoding="utf-8")
    assert "Devirtualization status" in wrap, "狀態列守衛不見了"
    assert "body.strip() == src.read_bytes().strip()" in wrap, "拒絕原地交付的守衛不見了"
    assert 'TemporaryDirectory(prefix="luraph-v151-")' in wrap, "上游會寫輸入旁邊，必須隔離工作目錄"


def t_luraph_v151_wrapper_recovers_answer_card_and_refuses_plain_lua():
    """外層把上游 2153b779fa7a87f2 的 372 B 混淆檔還原成逐位元組等於上游答案卡的 Lua，
    狀態列是我們加的；純 Lua 如實拒絕，不 manufacture。"""
    import subprocess
    import tempfile
    m = load()
    root = m.BASE
    vend = root / "decompiler-tools" / "2-deobfuscators" / "LuraphV151Deobfuscator"
    wrap = root / "tools" / "luraph_v151_lift.py"
    py = shutil.which("python") or shutil.which("python3")
    assert wrap.is_file() and py
    samples = vend / "samples_v15.1_deobfuscated"
    inp = samples / "2153b779fa7a87f2_obfuscated.lua"
    answer = (samples / "2153b779fa7a87f2_Deobfuscated.lua").read_bytes()
    hdr = b"-- Devirtualization status: PARTIALLY_RESOLVED"
    with tempfile.TemporaryDirectory() as d:
        local_in = Path(d) / "2153b779fa7a87f2_obfuscated.lua"
        shutil.copyfile(inp, local_in)
        out = Path(d) / "v151.out.lua"
        r = subprocess.run([py, str(wrap), str(local_in), str(out)],
                           capture_output=True, cwd=str(root), timeout=600)
        assert not (Path(d) / "output").exists(), "上游會在使用者輸入旁邊留下 output/，外層必須隔離"
        assert r.returncode == 0, r.stderr[-400:]
        body = out.read_bytes()
        assert body.startswith(hdr)
        assert body.split(b"\n", 1)[1] == answer, (len(body), len(answer))
        plain = Path(d) / "plain.lua"
        plain.write_text('print("hi")\n', encoding="utf-8")
        bad = Path(d) / "plain.out.lua"
        r2 = subprocess.run([py, str(wrap), str(plain), str(bad)],
                            capture_output=True, cwd=str(root), timeout=600)
        assert r2.returncode != 0 and not bad.exists()


def t_universal_lua_is_opt_in_static_capped_and_vendored_untouched():
    """Universal Lua Decompiler（ollieegg/luadecompiler，MIT，釘 4be076ce）是
    2026-12-06 進場的第一台 rolling-XOR 字串表/string.char 級聯靜態解碼器。它沒有
    等價性證明（unproven_lift），所以不進任何預設棒次、點名才跑；上游逐位元組不變，
    SOURCE.txt 必須先於任何程式碼存在於 vendored 資料夾。"""
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "universal_lua" in tools, "今天進場的工具必須真的註冊，不是只寫在 README"
    ul = tools["universal_lua"]
    assert ul.unproven_lift is True, "它沒有答案卡等價性證明，狀態必須封頂"
    assert ul.produces == "source" and ul.mode == "file"
    routed = {k for group in (m.SIG["tool_order"]["by_kind"],
                              m.SIG["tool_order"]["by_verdict"])
              for seq in group.values() for k in seq}
    assert "universal_lua" not in routed, "它是 opt-in，不得進預設路由"
    assert "universal_lua" not in m.SIG["tool_order"]["default"]
    assert "universal_lua" not in m.INPUT_EXECUTING_EXTERNAL_KEYS, "它是純靜態，不執行輸入"

    root = m.BASE
    vend = root / "decompiler-tools" / "2-deobfuscators" / "UniversalLuaDeobfuscator"
    assert (vend / "SOURCE.txt").is_file(), "SOURCE.txt 必須在 vendored 資料夾裡"
    assert (vend / "LICENSE").is_file()
    assert "4be076ce247749756c319c0856d05fa5cbd3b30b" in (
        vend / "SOURCE.txt").read_text(encoding="utf-8"), "SHA 要寫進出處"
    # 上游 core/deobfuscator.py 逐位元組不變（本樹承諾不改上游）。
    assert len((vend / "core" / "deobfuscator.py").read_bytes()) == 13068, \
        "上游 deobfuscator.py 被改過"
    wrap = (root / "tools" / "universal_lua_lift.py").read_text(encoding="utf-8")
    assert "Devirtualization status" in wrap, "狀態列守衛不見了"
    assert "norm(body) == norm(original)" in wrap, "拒絕原地交付的守衛不見了"


def t_universal_lua_wrapper_decodes_xor_and_refuses_plain():
    """外層對一支 16-byte rolling-XOR 混淆原始碼真的解出明文（本體逐位元組等於原
    明文），加上我們自己的狀態列；對一段本來就可讀的純 Lua 則 rc=3 不交檔。"""
    import subprocess
    import tempfile
    m = load()
    root = m.BASE
    wrap = root / "tools" / "universal_lua_lift.py"

    key = [11, 242, 184, 1, 35, 202, 52, 114, 139, 121, 248, 117, 28, 68, 248, 220]
    plain = "meituan_happy_dog_ground_truth_20261206"
    enc = [(plain.encode("utf-8")[i] ^ key[i % 16] ^ (((i * 31) + 7) % 256)) % 256
           for i in range(len(plain))]
    src = ("local r0_0 = { %s }\nlocal function r0_1(...)\n"
           "  local a = {...}\n  local o = {}\n"
           "  for i=1,#a do o[i]=string.char((a[i]~r0_0[((i-1)%%16)+1]~(((i-1)*31+7)%%256))%%256) end\n"
           "  return table.concat(o)\nend\nlocal d = r0_1(%s)\nreturn d\n"
           % (", ".join(str(x) for x in key), ", ".join(str(x) for x in enc)))
    with tempfile.TemporaryDirectory() as td:
        inp = Path(td) / "xor.lua"
        out = Path(td) / "restored.lua"
        inp.write_text(src, encoding="utf-8")
        r = subprocess.run([sys.executable, str(wrap), str(inp), str(out)],
                           capture_output=True, text=True, timeout=60)
        assert r.returncode == 0, (r.returncode, r.stderr[-400:])
        body = out.read_text(encoding="utf-8")
        assert body.startswith("-- Devirtualization status: PARTIALLY_RESOLVED")
        assert plain in body, body[:300]
        assert "r0_0" not in body and "r0_1" not in body, "key table/decoder 應被移除"

        plain_in = Path(td) / "plain.lua"
        plain_out = Path(td) / "plain_out.lua"
        plain_in.write_text("local n = 1\nreturn n\n", encoding="utf-8")
        r2 = subprocess.run([sys.executable, str(wrap), str(plain_in), str(plain_out)],
                            capture_output=True, text=True, timeout=60)
        assert r2.returncode == 3, (r2.returncode, r2.stderr[-400:])
        assert not plain_out.exists(), "原地交付不得偽裝成 lift"


def t_obfio_deobf_is_opt_in_static_capped_and_vendored_untouched():
    """obfio_deobf（memcpython/lua-deobfuscators 的 obfuscator.io-debofuscator/，
    MIT，釘 e4432c20）是 2026-12-08 進場的第一台 JavaScript 靜態去混淆器。它沒有
    等價性證明，所以不進任何預設棒次、點名才跑；上游逐位元組不變，
    SOURCE.txt 必須先於任何程式碼存在於 vendored 資料夾。"""
    import hashlib
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "obfio_deobf" in tools, "今天進場的工具必須真的註冊，不是只寫在 README"
    od = tools["obfio_deobf"]
    assert od.unproven_lift is True, "它沒有等價性證明，狀態必須封頂"
    assert od.produces == "source" and od.mode == "file"
    routed = {k for group in (m.SIG["tool_order"]["by_kind"],
                              m.SIG["tool_order"]["by_verdict"])
              for seq in group.values() for k in seq}
    assert "obfio_deobf" not in routed, "它是 opt-in，不得進預設路由"
    assert "obfio_deobf" not in m.SIG["tool_order"]["default"]
    assert "obfio_deobf" not in m.INPUT_EXECUTING_EXTERNAL_KEYS, "它是純靜態，不執行輸入"

    root = m.BASE
    vend = root / "decompiler-tools" / "2-deobfuscators" / "ObfioDeobfuscator"
    assert (vend / "SOURCE.txt").is_file(), "SOURCE.txt 必須在 vendored 資料夾裡"
    assert (vend / "LICENSE").is_file()
    src_txt = (vend / "SOURCE.txt").read_text(encoding="utf-8")
    assert "e4432c201a578489843f5c70af49c5d0cdc788b4" in src_txt, "SHA 要寫進出處"
    expect = {"src/cli.js": (4433, "7898e41bdc340772be83e921a62990b8"),
              "src/core/deobfuscator.js": (4422, "c1ea0152638c0deda7fe1d82d6d2a6eb"),
              "samples/testing.js": (68590, "4d2ebfc4ceacc786a26027c065f3d04c")}
    for rel, (size, md5) in expect.items():
        raw = (vend / rel).read_bytes()
        assert (len(raw), hashlib.md5(raw).hexdigest()) == (size, md5), f"上游 {rel} 被改過"
    wrap = (root / "tools" / "obfio_lift.py").read_text(encoding="utf-8")
    assert "Devirtualization status" in wrap, "狀態列守衛不見了"
    assert "norm(body) == norm(original)" in wrap, "拒絕原地交付的守衛不見了"
    assert "MIN_CHANGES" in wrap and (root / "tools" / "obfio_report.cjs").is_file(), \
        "上游變換計數的拒絕守衛不見了"
    engine_src = "\n".join(p.read_text(encoding="utf-8", errors="replace")
                           for p in (vend / "src").rglob("*.js"))
    assert "child_process" not in engine_src and "eval(" not in engine_src, \
        "上游若有執行輸入的路徑，這台就不能算是靜態工具"


def t_obfio_lift_recovers_real_sample_and_refuses_plain():
    """外層對上游隨附 68,590 B 混淆 JS 真的解出 300 B 以上的可讀原始碼，
    答案卡那一行 ('return known text' / 'Hello Bill') 必須出現；對本來就可讀的
    純 JS 則 rc=3 不交檔。"""
    import subprocess
    import tempfile
    m = load()
    root = m.BASE
    wrap = root / "tools" / "obfio_lift.py"
    vend = root / "decompiler-tools" / "2-deobfuscators" / "ObfioDeobfuscator"
    with tempfile.TemporaryDirectory() as td:
        inp = Path(td) / "obfuscated.js"
        out = Path(td) / "restored.lua"
        inp.write_bytes((vend / "samples" / "testing.js").read_bytes())
        r = subprocess.run([sys.executable, str(wrap), str(inp), str(out)],
                           capture_output=True, text=True, timeout=120)
        assert r.returncode == 0, (r.returncode, r.stderr[-400:])
        body = out.read_text(encoding="utf-8")
        assert body.startswith("-- Devirtualization status: PARTIALLY_RESOLVED")
        assert "return known text" in body and "Hello Bill" in body, body[:400]
        assert len(body.encode("utf-8")) > 300

        plain_in = Path(td) / "plain.js"
        plain_out = Path(td) / "plain_out.lua"
        plain_in.write_text("const n = 1;\nconsole.log(n);\n", encoding="utf-8")
        r2 = subprocess.run([sys.executable, str(wrap), str(plain_in), str(plain_out)],
                            capture_output=True, text=True, timeout=120)
        assert r2.returncode == 3, (r2.returncode, r2.stderr[-400:])
        assert not plain_out.exists(), "原地交付不得偽裝成 lift"


def t_yanto_v3_is_static_capped_default_for_prometheus_and_vendored_untouched():
    """yanto_v3（itscflat/yanto-v3-deobfuscator，GPL-3.0，釘 3b08a276）是 2026-12-09
    進場的第一台 Yanto v3.0 靜態還原器，2026-12-10 起是 prometheus 品牌的第一步。
    沒有等價性證明，所以仍然封頂部分還原；SOURCE.txt 必須先於任何程式碼存在。"""
    import hashlib
    m = load()
    tools = {t.key: t for t in m.discover_tools()}
    assert "yanto_v3" in tools, "今天進場的工具必須真的註冊，不是只寫在 README"
    ya = tools["yanto_v3"]
    assert ya.unproven_lift is True, "它沒有等價性證明，狀態必須封頂"
    assert ya.produces == "source" and ya.mode == "file"
    routed = {k for group in (m.SIG["tool_order"]["by_kind"],
                              m.SIG["tool_order"]["by_verdict"])
              for seq in group.values() for k in seq}
    prom = m.SIG["tool_order"]["by_verdict"]["prometheus"]
    assert prom[0] == "yanto_v3", "2026-12-10 起 Prometheus 殼先交給這台靜態重組器"
    assert "yanto_v3" in routed and "yanto_v3" not in m.SIG["tool_order"]["default"]
    assert all("yanto_v3" not in seq for verdict, seq in
               m.SIG["tool_order"]["by_verdict"].items() if verdict != "prometheus"), \
           "它只認得出 Prometheus/Yanto 具名分派器，不準放進別的品牌列"
    assert "yanto_v3" not in m.INPUT_EXECUTING_EXTERNAL_KEYS, "它是純靜態，不執行輸入"
    chosen = m.pick(list(tools.values()), "lua_source", ["prometheus"])
    assert chosen and chosen[0].key == "yanto_v3", \
        "派工表講了還不夠，pick() 真的要把 Prometheus 排到它"
    plain = m.pick(list(tools.values()), "lua_source", [])
    assert all(t.key != "yanto_v3" for t in plain), "沒有品牌判詞不能被它接走"

    root = m.BASE
    vend = root / "decompiler-tools" / "2-deobfuscators" / "YantoV3Deobfuscator"
    assert (vend / "SOURCE.txt").is_file() and (vend / "LICENSE").is_file()
    assert "3b08a2760307735f8cd733b9c551c1ca5d3cb1c25dec6d875d23acd3691db627" in \
        (vend / "SOURCE.txt").read_text(encoding="utf-8")
    expect = {"LICENSE": (35149, "1ebbd3e34237af26da5dc08a4e440464"),
              "src/build.py": (2311, "832c0f98ca5ed5b7ebfb758796558e58"),
              "src/luau_deobfuscator/pipeline.py": (10885, "bb1818013644b74b4aa83636182c44e8"),
              "src/luau_deobfuscator/luraph.py": (25384, "a119b7d6cb9bb9b6ef7094c4b534d4b2")}
    for rel, (size, md5) in expect.items():
        raw = (vend / rel).read_bytes()
        assert (len(raw), hashlib.md5(raw).hexdigest()) == (size, md5), f"上游 {rel} 被改過"
    wrap = (root / "tools" / "yanto_lift.py").read_text(encoding="utf-8")
    assert "Devirtualization status" in wrap and "python-static-simplification" in wrap, \
        "狀態列與靜態 simplification 守衛都必須在"
    engine_src = "\n".join(p.read_text(encoding="utf-8", errors="replace")
                           for p in (vend / "src").rglob("*.py"))
    assert "urllib" not in engine_src and "requests" not in engine_src, \
        "上游若有下載或連線路徑，這台的靜態宣告就不成立"


def t_yanto_lift_recovers_real_sample_and_refuses_plain():
    """外層對凍結的 22,686 B Prometheus 分派器真的交回 43,111 B 可讀來源；
    對本來就可讀的純 Lua 則 rc=3 不交檔。"""
    import subprocess
    import tempfile
    m = load()
    root = m.BASE
    wrap = root / "tools" / "yanto_lift.py"
    frozen = Path.home() / "OneDrive" / "Desktop" / "2026-10-02" / "workspace" / "scratch" \
        / "strength_corpus" / "prometheus_L3_6179d1c4a574.lua"
    if not frozen.is_file():
        print("  SKIP t_yanto_lift_recovers_real_sample_and_refuses_plain: "
              "frozen host corpus not present in this delivery")
        return  # the frozen corpus belongs to the host workspace, not to the archive
    with tempfile.TemporaryDirectory() as td:
        out = Path(td) / "restored.lua"
        r = subprocess.run([sys.executable, str(wrap), str(frozen), str(out)],
                           capture_output=True, text=True, timeout=180)
        assert r.returncode == 0, (r.returncode, r.stderr[-400:])
        body = out.read_text(encoding="utf-8")
        assert body.startswith("-- Devirtualization status: PARTIALLY_RESOLVED")
        assert len(body.encode("utf-8")) > 40000, len(body)
        # These are structured tokens, not "fully readable": the tamper string is
        # still there, so the header cap is not a formality.
        assert "getfenv" in body and "Tamper Detected" in body, body[:600]
        parser = root / "bin" / "luau-ast.exe"
        if parser.is_file():
            pr = subprocess.run([str(parser), str(out)],
                                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                timeout=60)
            assert pr.returncode == 0, pr.stderr[-300:]

        plain_in = Path(td) / "plain.lua"
        plain_out = Path(td) / "plain_out.lua"
        plain_in.write_text("local x = 1\nreturn x + 2\n", encoding="utf-8")
        r2 = subprocess.run([sys.executable, str(wrap), str(plain_in), str(plain_out)],
                            capture_output=True, text=True, timeout=180)
        assert r2.returncode == 3, (r2.returncode, r2.stderr[-400:])
        assert not plain_out.exists(), "原地交付不得偽裝成 lift"

        # The 2026-12-09 review found that a plain file carrying an embedded
        # bytecode-looking literal can flip upstream's family to unknown-vm while
        # only being reformatted. That case must be refused too.
        embedded = Path(td) / "embedded.lua"
        embedded.write_text(
            'local s = "\\27Lua\\81\\0\\1\\4\\4\\4\\4\\4"\n'
            'local function f(x) return x + 1 end\nreturn f(2), s\n', encoding="utf-8")
        emb_out = Path(td) / "embedded_out.lua"
        r3 = subprocess.run([sys.executable, str(wrap), str(embedded), str(emb_out)],
                            capture_output=True, text=True, timeout=180)
        assert r3.returncode == 3, (r3.returncode, r3.stderr[-400:])
        assert not emb_out.exists()

        r4 = subprocess.run([sys.executable, str(wrap), str(frozen), str(frozen)],
                            capture_output=True, text=True, timeout=180)
        assert r4.returncode == 2, (r4.returncode, r4.stderr[-400:])

        # p712 review: upstream calls the frozen IronBrew2 dispatcher
        # `family=prometheus` (numeric-dispatch-vm), so its own verdict is not
        # enough. The wrapper must re-check the input against the shared
        # signatures.json table and refuse it (measured 23,065 B false lift
        # before this guard).
        other = frozen.with_name("ironbrew2_L3_12211f0860e8.lua")
        if other.is_file():
            ib_out = Path(td) / "ironbrew_out.lua"
            r6 = subprocess.run([sys.executable, str(wrap), str(other), str(ib_out)],
                                capture_output=True, text=True, timeout=180)
            assert r6.returncode == 3, (r6.returncode, r6.stderr[-400:])
            assert not ib_out.exists()

        # A banner alone must not be enough: this input passes the table brand
        # check but has no named dispatcher, so the opaque-pattern guard is the
        # only thing that can refuse it (p712 neuter audit case).
        banner = frozen.read_bytes()[:4096].decode("utf-8", "ignore").splitlines()[0]
        sham = Path(td) / "banner_only.lua"
        sham.write_text(banner + "\nlocal x = 1\nreturn x + 1\n", encoding="utf-8")
        sham_out = Path(td) / "banner_only_out.lua"
        r7 = subprocess.run([sys.executable, str(wrap), str(sham), str(sham_out)],
                            capture_output=True, text=True, timeout=180)
        assert r7.returncode == 3 and "no named opaque dispatcher" in r7.stderr, \
            (r7.returncode, r7.stderr[-400:])
        assert not sham_out.exists()

        # p712: the engine must not merely work when named --order; the Prometheus
        # verdict row must really carry it in the default chain.
        default_out = Path(td) / "default_chain"
        r5 = subprocess.run([sys.executable, str(root / "auto-decompile.py"), str(frozen),
                             "--out", str(default_out), "--no-desktop"],
                            capture_output=True, text=True, timeout=480, cwd=str(root))
        assert r5.returncode == 0, (r5.returncode, r5.stderr[-400:])
        # main_launcher re-formats the 43,352 B lift into 35,495 B; the measured
        # 2026-12-10 default-chain delivery is that 35,495 B file, not 2,016 B.
        lifts = [p for p in default_out.rglob("*.out.lua") if p.stat().st_size > 30000]
        assert lifts, "預設鏈沒有把 yanto_v3 的交付帶進來: " + r5.stdout[-600:]
        head = lifts[0].read_text(encoding="utf-8", errors="replace")[:200]
        assert "PARTIALLY_RESOLVED" in head, head

        # p712 post-publication catch: the lift is Luau source (it keeps the
        # Luau `continue;` statement), so the Luau parser must accept it. If a
        # Lua 5.1 luac rejects it because of that dialect, the shipped docs have
        # to say so - otherwise a user sees a syntax error and assumes the file
        # is corrupted. This assertion counts the dialect behaviour, it does not
        # silently relax the frozen strength index's parse_pass counter.
        luau_ast = root / "bin" / "luau-ast.exe"
        if luau_ast.is_file():
            r8 = subprocess.run([str(luau_ast), str(lifts[0])],
                                capture_output=True, text=True, timeout=120)
            assert r8.returncode == 0, (r8.returncode, r8.stderr[-400:])
            text = lifts[0].read_text(encoding="utf-8", errors="replace")
            if "continue;" in text:
                docs = (root / "README_ENGINES.md").read_text(encoding="utf-8")
                assert "continue;`" in docs and "方言提醒" in docs, \
                    "Luau 方言沒有在交付文件裡講清楚"


def t_local_runtimes_are_discovered_without_a_system_path():
    """p710：本機已有的可攜式 Java/.NET 要被主程式自己找到，不能靠操作員手動 export。"""
    import os
    # other tests in this suite set a fake JAVA_EXE to prove a refusal path; clear it
    # for this load so discovery works from the same clean state as a fresh process.
    saved_java = os.environ.pop("JAVA_EXE", None)
    saved_dotnet = os.environ.pop("DOTNET_ROOT", None)
    try:
        m = load()
    finally:
        if saved_java is not None:
            os.environ["JAVA_EXE"] = saved_java
        if saved_dotnet is not None:
            os.environ["DOTNET_ROOT"] = saved_dotnet
    assert hasattr(m, "bootstrap_local_runtimes"), "自動探索函式不存在"
    assert isinstance(m.LOCAL_RUNTIMES, list)
    portable_roots = [Path.home() / "OneDrive" / "Desktop", Path.home() / "Desktop"]
    has_portable_java = any(root.is_dir() and any(root.glob("*/workspace/scratch/_portable_java"))
                            for root in portable_roots)
    if has_portable_java and shutil.which("java") is None:
        assert any("JAVA_EXE" in x for x in m.LOCAL_RUNTIMES), \
            "工作區已有可攜式 Java，主程式卻沒有發現它"
    if any("JAVA_EXE" in x for x in m.LOCAL_RUNTIMES):
        j = os.environ.get("JAVA_EXE", "")
        assert j and Path(j).is_file(), "JAVA_EXE 指向不存在的執行檔"
    if any("DOTNET_ROOT" in x for x in m.LOCAL_RUNTIMES):
        d = os.environ.get("DOTNET_ROOT", "")
        assert d and Path(d).is_dir(), "DOTNET_ROOT 指向不存在的資料夾"
    src = (m.BASE / "auto-decompile.py").read_text(encoding="utf-8")
    assert "os.environ[\"PATH\"] = str(root) + os.pathsep" in src, \
        "不得改系統 PATH，只能在這一個行程前面加可攜式目錄"
    assert "C:\\Users" not in src, "探索邏輯不得寫死個人絕對路徑"


def t_luraph_v152_is_opt_in_input_executing_and_vendored_untouched():
    """2026-12-11 (p713): the v15.2 reader is a distinct MIT repo pinned at 194880ce.
    It runs the input inside its own offline Luau sandbox, so it must be opt-in,
    dropped by --static-only, and capped unproven. Upstream files stay byte-for-byte;
    SOURCE.txt must exist before any wiring and the licence must be MIT."""
    m = load()
    tools = m.discover_tools()
    names = {t.key for t in tools}
    assert "luraph_v152" in names, "工具沒被註冊"
    tk = next(t for t in tools if t.key == "luraph_v152")
    assert "--order luraph_v152" in tk.label, "描述要告訴使用者怎麼點名它"
    assert "v15.2" in tk.label and "194880ce" in tk.label
    assert tk.unproven_lift is True, "沒有等價證明, 必須封頂"
    # opt-in: not in any default / by_verdict / by_kind route
    routed = set(m.SIG["tool_order"].get("default", []))
    for group in m.SIG["tool_order"].values():
        if isinstance(group, (list, tuple)):
            for v in group:
                if isinstance(v, (list, tuple)):
                    routed |= set(v)
                elif isinstance(v, str):
                    routed.add(v)
    assert "luraph_v152" not in routed, "它是 opt-in, 不得進任何預設路由"
    assert "luraph_v152" in m.INPUT_EXECUTING_EXTERNAL_KEYS
    args = types.SimpleNamespace(static_only=True, allow_execute=False)
    with contextlib.redirect_stdout(io.StringIO()) as buf:
        out = m.static_plan([tk], args)
    assert out == [], buf.getvalue()
    assert "luraph_v152" in buf.getvalue(), "橋接的丟棄要出聲"
    root = m.BASE
    vend = root / "decompiler-tools" / "2-deobfuscators" / "LuraphV152Deobfuscator"
    assert (vend / "deob.js").is_file()
    src = (vend / "SOURCE.txt").read_text(encoding="utf-8")
    assert "194880ce6c4cfa85ee45781d5541907c0434bf1c" in src
    assert "MIT" in src and "codeload.github.com" in src
    lic = (vend / "LICENSE").read_text(encoding="utf-8")
    assert "MIT License" in lic and "yooohubyooodev-serverscript" in lic
    # the shipped wrapper must be ours, refuse empty/unchanged output, and scrub paths
    wrap = (root / "tools" / "luraph_v152_lift.py").read_text(encoding="utf-8")
    assert "PARTIALLY_RESOLVED" in wrap
    assert "engine returned the input unchanged" in wrap
    assert "engine wrote an empty candidate" in wrap
    assert "ABSOLUTE_PATH" in wrap
    assert "C:\\Users" not in wrap, "wrapper 不得寫死個人絕對路徑"


def t_luraph_v152_wrapper_refuses_unchanged_and_nonsource_output():
    """Neuter test: the wrapper's three refusal gates are real. If any gate is removed,
    an unchanged/empty/non-source engine output would be shipped as 'restored' - proven
    here by importing the module and calling looks_like_source() directly on each shape."""
    m = load()
    wrap_src = (m.BASE / "tools" / "luraph_v152_lift.py").read_text(encoding="utf-8")
    ns: dict = {"__file__": str(m.BASE / "tools" / "luraph_v152_lift.py"), "__name__": "lv2mod"}
    exec(compile(wrap_src, "luraph_v152_lift.py", "exec"), ns)
    looks = ns["looks_like_source"]
    real = b"-- status\nrepeat\n\ttask.wait()\nuntil game:IsLoaded()\nlocal a=1\nlocal b=2\n" \
           b"local c=3\nlocal d=4\nfunction f() return a+b+c+d end\nreturn f()\n"
    assert looks(real) is True, "真正的 Lua 來源被誤拒"
    assert looks(b"") is False, "空輸出必須被拒"
    assert looks(b'{"protos":[1,2,3],"trace":"x"}\n{"n":1}\n') is False, "JSON trace 不得冒充原始碼"
    # refuse unchanged and empty: main() must actually run both gates, not just carry
    # a looks_like_source helper. Asserting the gate lines is what makes neutering them red.
    assert "body.strip() == src.read_bytes().strip()" in wrap_src
    assert "if not body.strip():" in wrap_src
    assert "engine wrote an empty candidate" in wrap_src


def t_v151_wrapper_drops_only_unreferenced_payload_closures():
    """P1: the vendored v15.1 lifter also dumps closures the script created at run time as
    top-level `local function payload_fn_N ... end`. A closure nobody references is dead
    (defining a Lua local function has no effect until it is called), and the ground-truth
    source has no such statement. Our wrapper must drop only those: a payload that is
    called/captured elsewhere is live and must survive. This is what lifts the 99ba sample
    from T4 (all IR dims differ) to near-exact without touching the pinned engine."""
    spec = importlib.util.spec_from_file_location("luraph_v151_lift", ROOT / "tools" / "luraph_v151_lift.py")
    lift = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(lift)

    dead = (b"-- function created 412-th by the script at run time\n"
            b"local function payload_fn_412()\n"
            b"\tCurrentCamera.CFrame = SavedCFrame\n"
            b"\tRestorePending = false\n"
            b"end\n"
            b"local Players = game:GetService('Players')\n")
    new, n = lift.drop_dead_payload_functions(dead)
    assert n == 1 and b"payload_fn_412" not in new and b"created 412-th" not in new, new
    assert b"local Players = game:GetService('Players')" in new, new

    live = (b"-- function created 9-th by the script at run time\n"
            b"local function payload_fn_9()\n"
            b"\treturn 1\n"
            b"end\n"
            b"local x = payload_fn_9\n")
    new2, n2 = lift.drop_dead_payload_functions(live)
    assert n2 == 0 and new2 == live and b"payload_fn_9" in new2

    mixed = (b"local function payload_fn_3()\n"
             b"\tif x then\n\t\tend\n"
             b"end\n"
             b"local keep = true\n")
    new3, n3 = lift.drop_dead_payload_functions(mixed)
    assert n3 == 1 and b"local keep = true" in new3, new3

    plain = b"-- just a header\nlocal a = 1\nprint(a)\n"
    new4, n4 = lift.drop_dead_payload_functions(plain)
    assert n4 == 0 and new4 == plain


def t_no_case_is_defined_after_the_suite_runner():
    """2026-11-07: a case that is defined below the runner is a case that never runs.

    Today two of the three tests written for this round (the diagnose wrapper and the opmap pool
    evidence) were appended AFTER `if __name__ == '__main__': raise SystemExit(main())`. Python
    executes that line before it ever reaches the definitions below it, so `main()` collected 209
    functions, printed `209 tests passed`, and never ran the two new cases - while running them by
    name (which is exactly what the guard-neuter audit does) looked completely green. The count in
    the log was honest and the file was not. This case compares what the module actually collected
    against what the source says is there, so the next append past the runner fails here instead of
    silently dropping a test.
    """
    src = Path(__file__).read_text(encoding="utf-8")
    lines = src.split("\n")
    guard = [i for i, ln in enumerate(lines) if ln.startswith("if __name__ ==")]
    assert guard, "this file lost its runner"
    after = [ln[4:60] for ln in lines[guard[-1]:] if ln.startswith("def t_")]
    assert not after, f"這些案例定義在 runner 之後，永遠不會被跑到：{after}"
    defined = [ln[4:].split("(")[0] for ln in lines if ln.startswith("def t_")]
    collected = sorted(k for k in globals() if k.startswith("t_") and callable(globals()[k]))
    assert sorted(defined) == collected, (
        f"檔裡寫了 {len(defined)} 支、模組其實收到 {len(collected)} 支；"
        f"少了：{sorted(set(defined) - set(collected))[:5]}")


def main():
    tests = [v for k, v in sorted(globals().items()) if k.startswith("t_")]

    # every test runs even when an earlier one is red: the guard audit identifies a guard by
    # the one PASS line that disappears, which needs the rest of the file to keep going
    failed = []
    for fn in tests:
        assert isinstance(fn, types.FunctionType)
        try:
            fn()
            print(f"  PASS {fn.__name__}")
        except Exception:
            failed.append(fn.__name__)
            print(f"  FAIL {fn.__name__}")
            traceback.print_exc()
    print(f"{len(tests) - len(failed)} tests passed")
    if failed:
        print(f"{len(failed)} FAILED: {', '.join(failed)}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Self-running tests for the platform layer (src/signatures.json "platform",
src/platform.js, the apphost lookups in auto-decompile.py / auto_tool_launcher.js /
src/engines.js, and the POSIX entry script).

The review point: the bundle is Windows-shaped everywhere a compiled tool is named -
`win-x64/Unluau.CLI.exe`, `bin/luau.exe` - so on Linux and macOS the tools that were
actually present looked absent, and a tool that really cannot run was skipped without a
word. These tests ask each layer what it would do on a foreign platform, which needs no
foreign machine: the filename rules are data, and the two branches that depend on the
host (exec bit, dotnet) take that question as a parameter.
"""
from __future__ import annotations

import importlib.util
import json
import re
import subprocess
import sys
import tempfile
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TABLE = ROOT / "src" / "signatures.json"
READERS = (ROOT / "auto-decompile.py", ROOT / "src" / "platform.js",
           ROOT / "auto_tool_launcher.js", ROOT / "src" / "engines.js")

_loaded = None


def dispatcher():
    global _loaded
    if _loaded is None:
        spec = importlib.util.spec_from_file_location("auto_decompile", ROOT / "auto-decompile.py")
        m = importlib.util.module_from_spec(spec)
        sys.modules["auto_decompile"] = m
        spec.loader.exec_module(m)
        _loaded = m
    return _loaded


def table() -> dict:
    return json.loads(TABLE.read_text(encoding="utf-8"))


def node(code: str, *argv: str) -> str:
    r = subprocess.run(["node", "-e", code, *argv], cwd=str(ROOT),
                       capture_output=True, text=True, encoding="utf-8", errors="replace",
                       timeout=120)
    assert r.returncode == 0, r.stdout + r.stderr
    return r.stdout.strip()


def tree(**files) -> Path:
    """A published-tool folder: tree(**{'win-x64/Unluau.CLI.exe': 'MZ'})"""
    d = Path(tempfile.mkdtemp(prefix="deobf_plat_"))
    for rel, blob in files.items():
        p = d / Path(rel)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(blob.encode() if isinstance(blob, str) else blob)
    return d


def t_the_spelling_rules_are_data_not_scattered_literals():
    m = dispatcher()
    sig = table()["platform"]
    # one table, asked per system
    assert m.platform_candidates("win32") == (tuple(sig["rids"]["win32"]), ".exe")
    assert m.platform_candidates("linux") == (tuple(sig["rids"]["linux"]), "")
    assert m.platform_candidates("darwin") == (tuple(sig["rids"]["darwin"]), "")
    assert m.platform_candidates("win32") != m.platform_candidates("linux"), "a table with one answer"
    js = node("const p=require('./src/platform');"
              "console.log(JSON.stringify([p.ridDirs('win32'),p.ridDirs('linux'),p.ridDirs('darwin'),"
              "[p.exeSuffix('win32'),p.exeSuffix('linux'),p.exeSuffix('darwin')]]))")
    rid_win, rid_linux, rid_dar, suf = json.loads(js)
    assert (tuple(rid_win), tuple(rid_linux), tuple(rid_dar)) == \
           (tuple(sig["rids"]["win32"]), tuple(sig["rids"]["linux"]), tuple(sig["rids"]["darwin"])), js
    assert suf == [".exe", "", ""], suf
    # and no reader kept its own copy of the folder names in code (prose may name them)
    for f in READERS:
        code = "\n".join(line for line in f.read_text(encoding="utf-8").splitlines()
                         if not line.lstrip().startswith(("#", "//", "*", "/*")))
        assert "win-x64" not in code, f"{f.name} hardcodes a runtime identifier again"
        assert re.search(r"luau(?:-ast)?\.exe", code) is None, f"{f.name} hardcodes a .exe binary name"
    assert "exeSuffix" in (ROOT / "src" / "platform.js").read_text(encoding="utf-8"), \
        "the one module that owns the spelling has none"


def t_both_layers_point_at_the_same_bundled_tools():
    m = dispatcher()
    sig = table()["platform"]["apphosts"]
    assert set(sig) == {"unluau", "moonsec", "ironbrew", "fuscator77", "xhider"}, sorted(sig)
    for key in sorted(sig):
        dirs, stem = m.apphost_dirs(key)
        assert stem == sig[key]["stem"], key
        assert all(str(ROOT / "decompiler-tools") in str(d) for d in dirs), dirs
        js = node("const p=require('./src/platform');"
                  "const a=p.appHostDirs(process.argv[1], process.argv[2]);"
                  "console.log(JSON.stringify([a.stem, a.dirs.map((d)=>d.split(/[\\\\/]/).join('/'))]))",
                  key, str(ROOT / "decompiler-tools"))
        j_stem, j_dirs = json.loads(js)
        assert j_stem == stem, (j_stem, stem)
        assert [d.replace("\\", "/") for d in map(str, dirs)] == j_dirs, (j_dirs, dirs)


def t_a_windows_only_build_is_reported_instead_of_looking_absent():
    m = dispatcher()
    d = tree(**{"win-x64/Unluau.CLI.exe": "MZ"})
    m.SKIPPED_TOOLS.clear()
    assert m._app_host([d], "Unluau.CLI", "linux") is None
    text = "\n".join(m.SKIPPED_TOOLS)
    assert "只找到其他平台的版本" in text, text
    assert "Unluau.CLI.exe" in text, text
    m.SKIPPED_TOOLS.clear()
    assert m._app_host([d], "Unluau.CLI", "darwin") is None
    assert m.SKIPPED_TOOLS, "macOS was told nothing either"
    # the control: the same bytes are the tool on the system they were built for
    m.SKIPPED_TOOLS.clear()
    cmd, binp = m._app_host([d], "Unluau.CLI", "win32")
    assert cmd == [str(d / "win-x64" / "Unluau.CLI.exe")], cmd
    assert binp.name == "Unluau.CLI.exe"
    assert m.SKIPPED_TOOLS == []


def t_the_suffix_less_linux_binary_is_the_one_used_on_linux():
    m = dispatcher()
    d = tree(**{"win-x64/Unluau.CLI.exe": "MZ", "linux-x64/Unluau.CLI": "ELF"})
    cmd, _ = m._app_host([d], "Unluau.CLI", "linux", access=lambda *a: True)
    assert cmd == [str(d / "linux-x64" / "Unluau.CLI")], cmd
    # and it is not offered to a system that cannot exec it
    cmd, _ = m._app_host([d], "Unluau.CLI", "win32")
    assert cmd == [str(d / "win-x64" / "Unluau.CLI.exe")], cmd
    js = node("const p=require('./src/platform');const fs=require('fs');const path=require('path');"
              "const d=process.argv[1];"
              "console.log(JSON.stringify(p.findAppHost([d],'Unluau.CLI',"
              "{platform:'linux',access:()=>true}).cmd.map((c)=>c.split(/[\\\\/]/).pop())))",
              str(d))
    assert json.loads(js) == ["Unluau.CLI"], js


def t_a_binary_without_the_exec_bit_is_named_rather_than_ignored():
    m = dispatcher()
    d = tree(**{"linux-x64/Unluau.CLI": "ELF"})
    m.SKIPPED_TOOLS.clear()
    assert m._app_host([d], "Unluau.CLI", "linux", access=lambda *a: False) is None
    assert "沒有可執行權限" in "\n".join(m.SKIPPED_TOOLS), m.SKIPPED_TOOLS
    assert "chmod" in "\n".join(m.SKIPPED_TOOLS)
    js = node("const p=require('./src/platform');"
              "console.log(JSON.stringify([p.findAppHost([process.argv[1]],'Unluau.CLI',"
              "{platform:'linux',access:()=>false}).note, p.runnable("
              "require('path').join(process.argv[1],'linux-x64','Unluau.CLI'),'linux',()=>false)]))",
              str(d))
    note, ran = json.loads(js)
    assert "chmod" in note and ran is False, (note, ran)


def t_a_dotnet_build_without_an_apphost_runs_through_dotnet_when_it_is_installed():
    m = dispatcher()
    d = tree(**{"MoonsecDeobfuscator.dll": "BM"})
    cmd, binp = m._app_host([d], "MoonsecDeobfuscator", "linux",
                            which=lambda n: "/usr/bin/dotnet" if n == "dotnet" else None)
    assert cmd == ["/usr/bin/dotnet", str(d / "MoonsecDeobfuscator.dll")], cmd
    assert binp.name == "MoonsecDeobfuscator.dll"
    m.SKIPPED_TOOLS.clear()
    assert m._app_host([d], "MoonsecDeobfuscator", "linux", which=lambda n: None) is None
    assert "需要 dotnet" in "\n".join(m.SKIPPED_TOOLS), m.SKIPPED_TOOLS
    js = node("const p=require('./src/platform');"
              "const a=p.findAppHost([process.argv[1]],'MoonsecDeobfuscator',{platform:'linux',dotnet:true});"
              "const b=p.findAppHost([process.argv[1]],'MoonsecDeobfuscator',{platform:'linux',dotnet:false});"
              "console.log(JSON.stringify([a.cmd,b.note]))", str(d))
    cmd2, note2 = json.loads(js)
    assert cmd2[0] == "dotnet" and cmd2[1].endswith("MoonsecDeobfuscator.dll"), cmd2
    assert "需要 dotnet" in note2, note2


def t_the_reason_line_is_printed_once_and_then_forgotten():
    m = dispatcher()
    from io import StringIO
    m.SKIPPED_TOOLS.clear()
    m.SKIPPED_TOOLS.append("[!] alpha")
    buf = StringIO()
    old = sys.stdout
    sys.stdout = buf
    try:
        m.report_skipped()
        m.report_skipped()
    finally:
        sys.stdout = old
    assert buf.getvalue() == "[!] alpha\n", repr(buf.getvalue())
    assert m.SKIPPED_TOOLS == []


def t_engines_refuse_a_windows_command_off_windows_with_that_reason():
    js = node("Object.defineProperty(process,'platform',{value:'linux'});"
              "const e=require('./src/engines.js');"
              "const out=e.run({name:'unluau_cli',cmd:['Q:/nowhere/Unluau.CLI.exe','{input}','-o','{output}']},"
              "'a.lua','b.lua',{});"
              "console.log(JSON.stringify([out.ok,out.log]));"
              "const PF=require('./src/platform');"
              "const fs=require('fs'),path=require('path'),os=require('os');"
              "const d=fs.mkdtempSync(path.join(os.tmpdir(),'pl_'));"
              "fs.writeFileSync(path.join(d,'Tool'),'ELF');fs.chmodSync(path.join(d,'Tool'),0o755);"
              "const r=PF.resolveCommand([path.join(d,'Tool.exe'),'x'],{platform:'linux',access:()=>true});"
              "console.log(JSON.stringify([r.cmd&&r.cmd[0],r.note]))")
    lines = [json.loads(l) for l in js.splitlines() if l.startswith("[")]
    ok, log = lines[0]
    assert ok is False and "Windows 執行檔" in log, lines[0]
    assert "ENOENT" not in log, log
    resolved, note = lines[1]
    assert resolved and resolved.endswith("Tool") and not note, lines[1]


def t_the_posix_entry_script_forwards_the_work_and_survives_a_stub_python():
    sh = ROOT / "auto-decompile.sh"
    assert sh.is_file(), "no POSIX entry point"
    text = sh.read_text(encoding="utf-8")
    assert b"\r\n" not in sh.read_bytes(), "a CRLF shell script cannot be run by /bin/sh"
    r = subprocess.run(["bash", "-n", str(sh)], cwd=str(ROOT), capture_output=True,
                       text=True, encoding="utf-8", errors="replace")
    assert r.returncode == 0, r.stderr
    assert 'auto-decompile.py "$@"' in text, text
    # a candidate has to start, not just exist: Windows' python3 is a store stub that
    # prints nothing and exits 49
    assert re.search(r"-c 'import sys'", text), "python candidates are trusted blindly"
    r = subprocess.run(["bash", str(sh)], cwd=str(ROOT), capture_output=True,
                       text=True, encoding="utf-8", errors="replace")
    assert r.returncode == 2, (r.returncode, r.stdout, r.stderr)
    assert "用法" in r.stdout, r.stdout


def t_discovery_on_this_machine_still_finds_what_it_found_before():
    """The platform work must not cost the Windows user a tool: the same keys, and every
    compiled one named with this system's spelling. The two compiled tools in the bundle are
    published as Windows apphosts, so off Windows the honest result is that they are not
    there - what must hold everywhere is that no foreign-spelled binary is ever offered."""
    m = dispatcher()
    tools = m.discover_tools()
    keys = [t.key for t in tools]
    assert "main_launcher" in keys, keys
    exe = m.platform_candidates()[1]
    for t in tools:
        if t.key in ("unluau", "moonsec"):
            assert t.argv[0].endswith(exe) or t.argv[0] == "dotnet", t.argv
    if sys.platform.startswith("win"):
        for want in ("unluau", "moonsec"):
            assert want in keys, keys
    else:
        # a Windows .exe offered to this system would be the exact bug this layer fixed
        for t in tools:
            if t.key in ("unluau", "moonsec"):
                assert not t.argv[0].lower().endswith(".exe"), t.argv


def t_the_scanner_asks_the_same_table_for_the_same_tools():
    spec = importlib.util.spec_from_file_location("compatibility_check",
                                                  ROOT / "compatibility_check.py")
    c = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(c)
    entries = c._apphost_entries()
    sig = table()["platform"]["apphosts"]
    assert set(entries) == {s.get("label", s["stem"]) for s in sig.values()}, sorted(entries)
    exe = c.EXE
    for label, info in entries.items():
        paths = [str(p).replace("\\", "/") for p in info["paths"]]
        assert info["kind"] == "apphost"
        assert paths[0].endswith(sig_path_suffix(sig, label, exe)), (label, paths[0])
        assert any("/win-x64/" in p for p in paths), paths
        assert any("/linux-x64/" in p for p in paths), paths
        assert any("/osx-arm64/" in p for p in paths), paths


def sig_path_suffix(sig: dict, label: str, exe: str) -> str:
    stem = next(s["stem"] for s in sig.values() if s.get("label", s["stem"]) == label)
    return stem + exe


def t_the_scanner_tells_a_windows_build_from_a_usable_one():
    spec = importlib.util.spec_from_file_location("compatibility_check",
                                                  ROOT / "compatibility_check.py")
    c = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(c)
    from pathlib import PurePosixPath
    win = PurePosixPath("d/win-x64/Unluau.CLI.exe")
    nix = PurePosixPath("d/linux-x64/Unluau.CLI")
    dll = PurePosixPath("d/MoonsecDeobfuscator.dll")
    assert c._usable(win, nt=True) is True
    assert c._usable(win, nt=False) is False, "a PE image is not a Linux tool"
    assert c._usable(nix, nt=True) is False
    assert c._usable(nix, nt=False, access=lambda *a: True) is True
    assert c._usable(nix, nt=False, access=lambda *a: False) is False, "no exec bit, no tool"
    assert c._usable(dll, nt=False, which=lambda n: None) is False
    assert c._usable(dll, nt=False, which=lambda n: "/usr/bin/dotnet") is True


def t_the_scanner_still_reads_the_magic_from_the_table():
    spec = importlib.util.spec_from_file_location("compatibility_check",
                                                  ROOT / "compatibility_check.py")
    c = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(c)
    sig = table()["magic"]["luau"]
    assert (c.LUAU_V_MIN, c.LUAU_V_MAX, c.LUAU_V_TEXT_FREE) == (
        sig["version_byte_min"], sig["version_byte_max"], sig["text_free_version_max"]), \
        "the scanner stopped reading the bare-version rule from the table"
    assert c.classify(bytes([6, 3, 0, 0, 1])) == "Luau bytecode (BCVersion 6)", c.classify(bytes([6, 3, 0, 0, 1]))
    assert c.classify(b"\t\x00local x = 1") is None, "a whitespace-opened text file is not bytecode"
    assert c._usable(Path("x"), nt=True) is False, "a plain file is not a Windows binary"


def t_the_run_says_out_loud_why_a_bundled_binary_was_not_used():
    """report_skipped() has to be on the path the user actually runs: a helper that only
    the tests call would leave the promise ("we tell you what we skipped") unkept."""
    m = dispatcher()
    saved = m.discover_tools

    def fake():
        m.SKIPPED_TOOLS.append("[!] Unluau.CLI 只找到其他平台的版本（此系統跑不了）")
        return []

    from io import StringIO
    m.discover_tools = fake
    buf, old_out, old_argv = StringIO(), sys.stdout, sys.argv
    sys.stdout = buf
    sys.argv = ["auto-decompile.py", "--list"]
    try:
        rc = m.main()
    finally:
        sys.stdout, sys.argv, m.discover_tools = old_out, old_argv, saved
        m.SKIPPED_TOOLS.clear()
    assert rc == 0, rc
    text = buf.getvalue()
    assert "只找到其他平台的版本" in text, text
    assert m.SKIPPED_TOOLS == []


def main() -> int:
    tests = sorted((k, v) for k, v in globals().items()
                   if k.startswith("t_") and callable(v))
    # every test runs even when an earlier one is red: the guard audit identifies a guard by
    # the one PASS line that disappears, which needs the rest of the file to keep going
    failed = []
    for name, fn in tests:
        try:
            fn()
            print(f"PASS {name}")
        except Exception:
            failed.append(name)
            print(f"FAIL {name}")
            traceback.print_exc()
    print(f"{len(tests) - len(failed)} tests passed")
    if failed:
        print(f"{len(failed)} FAILED: {', '.join(failed)}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

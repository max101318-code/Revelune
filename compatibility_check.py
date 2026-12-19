#!/usr/bin/env python3
"""Compatibility scanner for the fused Luraph/Lua tool bundle.
Inspects file presence/headers and host commands; never executes the input file or bundled third-party binaries.
"""
from __future__ import annotations
import argparse, hashlib, json, os, re, shutil, subprocess, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parent
EXE = ".exe" if os.name == "nt" else ""
REQUIRED = [
    Path("deob.js"), Path("deobx.js"), Path("src/detect.js"),
    Path("src/bytecode.js"), Path("src/engines.js"), Path("src/devirt_bridge.py"),
    Path("src/signatures.json"),
    Path("bin/luau" + EXE), Path("bin/luau-ast" + EXE),
]


def _magic_table():
    """The Luau bytecode header comes from the same table the dispatcher and the Node
    detector read. It is a bare BCVersion byte - no 'luau' literal exists in the format, and
    the 0x00luau this file used to test matched nothing, not even the 2021 version-0 dump
    (which is a compilation-error container, not bytecode)."""
    try:
        sig = json.loads((ROOT / "src" / "signatures.json").read_text(encoding="utf-8"))["magic"]["luau"]
        return (int(sig["version_byte_min"]), int(sig["version_byte_max"]),
                int(sig["text_free_version_max"]))
    except (OSError, ValueError, KeyError) as e:
        print(f"[!] src/signatures.json unreadable ({e}); assuming BCVersion 3-16, text-free up to 8")
        return 3, 16, 8


LUAU_V_MIN, LUAU_V_MAX, LUAU_V_TEXT_FREE = _magic_table()


def is_luau_head(data: bytes) -> bool:
    if len(data) < 2: return False
    v = data[0]
    if not LUAU_V_MIN <= v <= LUAU_V_MAX: return False
    if v <= LUAU_V_TEXT_FREE: return True
    return 1 <= data[1] <= LUAU_V_TEXT_FREE


def _signature_table():
    """The whole table, or {} when it cannot be read; every use below has a fallback that
    still says what is missing rather than crashing the scan."""
    try:
        return json.loads((ROOT / "src" / "signatures.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


SIG = _signature_table()


def _luraph_header():
    """The v15 banner line, from the same table the two detectors read; without it the
    scanner still classifies the file, it just cannot name the version."""
    pat = (SIG.get("node_pipeline") or {}).get("luraph_header")
    if not pat:
        print('[!] src/signatures.json has no node_pipeline.luraph_header; '
              'Luraph versions will not be named in the input line')
        return None
    return re.compile(pat)


LURAPH_HEADER = _luraph_header()


def _apphost_entries():
    """The bundled compiled tools, spelled for this platform from the `platform` section -
    the same section the Python dispatcher and the Node launcher read, so a folder move is
    one edit instead of three. This system's spellings come first; the other systems' are
    kept behind them so a folder that only holds a foreign build can be reported as such
    instead of as an empty MISS."""
    plat = (SIG.get("platform") or {}).get("apphosts") or {}
    section = SIG.get("platform") or {}
    own = (section.get("rids") or {}).get(_system_key(), [])
    foreign = [r for group in (section.get("rids") or {}).values() for r in group if r not in own]
    exe = (section.get("exe_suffix") or {}).get(_system_key(), EXE)
    out = {}
    for spec in plat.values():
        stem, label = spec["stem"], spec.get("label", spec["stem"])
        entry = {"kind": "apphost", "paths": []}
        cands = []
        for group, names in ((own, [stem + exe, stem]), (foreign, [stem, stem + ".exe"])):
            for d in spec["dirs"]:
                for rid in group:
                    for name in names:
                        cands.append(Path(f"decompiler-tools/{d}/{rid}/{name}"))
        for d in spec["dirs"]:
            for name in (stem + exe, stem, stem + ".exe", stem + ".dll"):
                cands.append(Path(f"decompiler-tools/{d}/{name}"))
        entry["paths"] = list(dict.fromkeys(cands))
        out[label] = entry
    return out


def _system_key():
    return "win32" if os.name == "nt" else ("darwin" if sys.platform == "darwin" else "linux")


def _usable(rel: Path, system=None, nt=None, which=shutil.which, access=os.access):
    """Does a candidate on disk start on this system? (a Windows apphost on Linux, or a
    bare .dll with no dotnet, is on disk and still not a tool). `nt`/`system` and the two
    probes are parameters because the suite has to be able to ask about a Linux box while
    it is standing on Windows."""
    if nt is None:
        nt = (system or _system_key()) == "win32"
    name = str(rel).lower()
    if nt:
        return name.endswith(".exe")
    if name.endswith(".exe"):
        return False
    if name.endswith(".dll"):
        return which("dotnet") is not None
    return access(str(ROOT / rel), os.X_OK)


# Each entry is a list of candidate paths: the .exe names are the Windows builds, the
# extension-less ones the native POSIX builds (the luau binaries themselves are built with
# `python deobf/build_luau.py`). A tool that has no build for this system is reported as
# windows_only / needs-dotnet rather than as a mysterious MISS.
OPTIONAL_LOCAL_TOOLS = {
    **_apphost_entries(),
    "Luraph v14/v15 Luau runtime": {"kind": "file", "paths": [
        Path("decompiler-tools/2-deobfuscators/luraph-v14x-v15-deobfuscator/Deobfuscator/deobf/bin/luau" + EXE)]},
    "Luraph v14/v15 Luau AST": {"kind": "file", "paths": [
        Path("decompiler-tools/2-deobfuscators/luraph-v14x-v15-deobfuscator/Deobfuscator/deobf/bin/luau-ast" + EXE)]},
    "Luraph v11 Java library": {"kind": "file", "paths": [
        Path("decompiler-tools/2-deobfuscators/Luraph-v11-Deobfuscator/lib/antlr-4.8-complete.jar")]},
}
def cmd_version(cmd, flag="--version"):
    exe=shutil.which(cmd)
    if not exe: return None
    try:
        p=subprocess.run([exe,flag],capture_output=True,text=True,timeout=4)
        lines=(p.stdout or p.stderr).strip().splitlines(); return lines[0] if lines else "available"
    except Exception as e: return f"available (probe failed: {e.__class__.__name__})"
def sha256(path: Path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for b in iter(lambda:f.read(1024*1024),b''): h.update(b)
    return h.hexdigest()
def classify(data: bytes):
    if data[:4]==b'\x1bLua':
        v=data[4] if len(data)>4 else None; names={0x51:'5.1',0x52:'5.2',0x53:'5.3',0x54:'5.4'}
        return f"Lua {names.get(v, hex(v) if v is not None else '?')} bytecode"
    if data[:3]==b'\x1bLJ':
        v=data[3] if len(data)>3 else None; return f"LuaJIT bytecode (version {v if v is not None else '?'})"
    if is_luau_head(data):
        return f"Luau bytecode (BCVersion {data[0]})"
    return None
def source_kind(path: Path):
    data=path.read_bytes(); bc=classify(data[:64])
    if bc: return bc
    head=data[:250_000].decode('utf-8','replace'); m=LURAPH_HEADER.search(head[:500]) if LURAPH_HEADER else None
    if m: return f"Luraph v{m.group(1)}{('.'+m.group(2)) if m.group(2) else ''} source/loader"
    if re.search(r'Luraph|LPH_',head,re.I): return 'Lua/Luau source with Luraph-like markers'
    if path.suffix.lower() in {'.lua','.luau','.txt'}: return 'Lua/Luau source candidate'
    return 'unknown/unclassified'
def main():
    ap=argparse.ArgumentParser(description='Check fused toolchain compatibility without executing input scripts.')
    ap.add_argument('input',nargs='?',help='Optional Lua/Luau/bytecode file to classify'); ap.add_argument('--json',action='store_true')
    args=ap.parse_args(); result={'required_files_ok':True,'required_files':{},'local_tools':{},'environment':{},'input':None}
    for rel in REQUIRED:
        ok=(ROOT/rel).is_file(); result['required_files'][str(rel)]=ok; result['required_files_ok'] &= ok
    for label,spec in OPTIONAL_LOCAL_TOOLS.items():
        cands = spec["paths"]
        present = [c for c in cands if (ROOT / c).is_file()]
        # on disk is not the same as usable here: a Windows apphost on Linux reads
        # WINDOWS-ONLY, a bare assembly without dotnet NEEDS-DOTNET, and only a binary this
        # system can start is a PASS.
        usable = next((c for c in present if _usable(c)), None) if spec["kind"] == "apphost"                  else (present[0] if present else None)
        status = 'PASS' if usable else ('WINDOWS-ONLY' if present and str(present[0]).lower().endswith('.exe')
                                        and os.name != 'nt' else ('NEEDS-DOTNET' if present and
                                        str(present[0]).lower().endswith('.dll') else
                                        ('OTHER-BUILD' if present else 'MISS')))
        found = usable or (present[0] if present else None)
        result['local_tools'][label] = {
            'path': str(found) if found else str(cands[0]),
            'present': usable is not None,
            'status': status,
            'windows_only': status in ('WINDOWS-ONLY', 'OTHER-BUILD'),
            'sha256': sha256(ROOT / found) if found else None}
    for cmd in ('node','python','java','dotnet','cargo'): result['environment'][cmd]=cmd_version(cmd, "-version" if cmd=="java" else "--version")
    nm=re.search(r'(?:node v)?(\d+)',result['environment']['node'] or ''); result['environment']['node_ok']=bool(nm and int(nm.group(1))>=18)
    result['environment']['python_ok']=bool(result['environment']['python'])
    if args.input:
        p=Path(args.input).expanduser().resolve()
        if not p.is_file(): result['input']={'error':f'not found: {p}'}
        else: result['input']={'path':str(p),'bytes':p.stat().st_size,'kind':source_kind(p),'sha256':sha256(p)}
    if args.json:
        import json; print(json.dumps(result,ensure_ascii=False,indent=2)); return 0 if result['required_files_ok'] else 2
    print('=== Fused Luraph/Lua Toolchain Compatibility Check ==='); print(f'Project root: {ROOT}')
    print(f'Platform: {sys.platform} (binaries looked for with the "{EXE}" suffix)')
    print(f"Core files: {'PASS' if result['required_files_ok'] else 'FAIL'}")
    if not result['required_files_ok']:
        for rel,ok in result['required_files'].items():
            if not ok: print(f'  MISSING: {rel}')
    print('Environment:')
    print(f"  Node.js : {result['environment']['node'] or 'NOT FOUND'} (>= 18 required by main project)")
    print(f"  Python  : {result['environment']['python'] or 'NOT FOUND'}")
    print(f"  Java    : {result['environment']['java'] or 'NOT FOUND'} (Java-based tools only)")
    print(f"  .NET    : {result['environment']['dotnet'] or 'NOT FOUND'} (.NET tools only)")
    print(f"  Cargo   : {result['environment']['cargo'] or 'NOT FOUND'} (Rust build tools only)")
    print('Bundled optional tools:')
    for label,info in result['local_tools'].items():
        note = ' (a build for another system; this one is needed to run it here)' if info['windows_only'] else ''
        if info.get('status') == 'NEEDS-DOTNET': note = ' (install .NET / dotnet to run this assembly)'
        print(f"  [{info.get('status', 'MISS'):<12}] {label}{note}  [{info['path']}]")
    if result['input']:
        if 'error' in result['input']: print(f"Input ERROR: {result['input']['error']}")
        else:
            print(f"Input type: {result['input']['kind']}"); print(f"Input size: {result['input']['bytes']} bytes"); print(f"Input SHA-256: {result['input']['sha256']}")
    print('PASS means the required files/dependencies are present; it does not guarantee every protected script is decompilable.')
    return 0 if result['required_files_ok'] else 2
if __name__=='__main__': raise SystemExit(main())

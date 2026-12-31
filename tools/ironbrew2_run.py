#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ironbrew2_run.py - adapter for the vendored IronBrew2Deobfuscator (.NET 8, MIT).

Upstream's CLI takes an OUTPUT ROOT and writes the restored program inside it as
`<stem>_deobfuscated.lua`, next to three sidecars (.luac / .disasm.txt / .map.txt).
Our dispatcher hands every step one output FILE, and one rule from the daily audit
log (leakd_prom, p691's diagnose layer) says the exit code of a stranger's CLI is
not evidence: the shape it hands back is. So this layer:

  * runs the bundled exe in a private temporary directory, so no sidecar of a
    stranger's build ever lands in the user's output folder,
  * copies ONLY a non-empty `<stem>_deobfuscated.lua` out of it to {output},
  * exits non-zero WITHOUT producing {output} otherwise, quoting upstream's own
    last lines so the user sees the reason it refused,
  * prints upstream's own `ok:`/`source:` lines on success, and never upgrades a
    "partial unluac" answer: the caller's step caps at partially restored anyway
    (registered with unproven_lift), because neither this engine nor this layer can
    show the recovered text is the WHOLE program.

Paths derive from this file's own location; nothing is hard-coded per machine.
"""
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

UPSTREAM = "IronBrew2Deobfuscator"
TIMEOUT_S = 300


def exe_path(root: Path):
    stem = UPSTREAM + (".exe" if os.name == "nt" else "")
    cand = root / "decompiler-tools" / "2-deobfuscators" / UPSTREAM / "bin" / "Release" / "net8.0" / stem
    return cand if cand.is_file() else None


def decompile_bytecode(root: Path, luac: Path, outp: Path):
    """Decompile the IronBrew2 .luac with the decompilers shipped in the tree.

    Returns the decompiler name on success (outp written, non-empty), None otherwise."""
    bc = root / "decompiler-tools" / "1-bytecode-decompilers"
    rs = bc / "unluac-rs" / "bin" / ("unluac-cli.exe" if os.name == "nt" else "unluac-cli")
    if rs.is_file():
        tmp_out = outp.with_name(outp.name + ".rs.tmp")
        try:
            if tmp_out.exists():
                tmp_out.unlink()
            r = subprocess.run([str(rs), "-i", str(luac), "-o", str(tmp_out), "-n", "heuristic"],
                               capture_output=True, text=True, errors="replace", timeout=180)
            if r.returncode == 0 and tmp_out.is_file() and tmp_out.stat().st_size > 0:
                shutil.copyfile(tmp_out, outp)
                tmp_out.unlink()
                return "unluac-rs"
        except Exception:
            pass
        try:
            if tmp_out.exists():
                tmp_out.unlink()
        except Exception:
            pass
    clua = bc / "LuaDecompiler" / "bin" / ("cLuaDecompiler.exe" if os.name == "nt" else "cLuaDecompiler")
    if clua.is_file():
        try:
            r = subprocess.run([str(clua), "--dec", str(luac)], capture_output=True, timeout=180)
            if r.returncode == 0 and len(r.stdout or b"") > 64:
                outp.write_bytes(r.stdout)
                return "cLuaDecompiler"
        except Exception:
            pass
    return None


def main(argv):
    if len(argv) != 3:
        print("用法: ironbrew2_run.py <輸入.lua> <輸出.lua>", file=sys.stderr)
        return 2
    inp, outp = Path(argv[1]), Path(argv[2])
    if not inp.is_file():
        print(f"輸入不存在: {inp}", file=sys.stderr)
        return 2
    root = Path(__file__).resolve().parent.parent
    exe = exe_path(root)
    if exe is None:
        print("隨附的 IronBrew2Deobfuscator 二進位不在樹裡（bin/Release/net8.0）", file=sys.stderr)
        return 3
    # Upstream's success path ends by running its OWN bundled unluac.jar through java. When
    # java is missing the exe still extracts the complete IronBrew2 bytecode (`<stem>.luac`)
    # and then dies on the java step, so this layer decompiles that .luac itself with the
    # decompilers shipped in the tree (measured 2026-12-26: 5/5 bundled IronBrew samples -
    # Classic + NonMinified - lifted to readable Lua this way; unluac-rs refused 1 of 5 with
    # "helper instruction after raw pc 23 must be JMP", cLuaDecompiler read all 5).
    tmp = tempfile.mkdtemp(prefix="ironbrew2_run_")
    try:
        try:
            r = subprocess.run([str(exe), str(inp), tmp], capture_output=True,
                               text=True, errors="replace", timeout=TIMEOUT_S)
        except subprocess.TimeoutExpired:
            print(f"IronBrew2Deobfuscator 超過 {TIMEOUT_S} 秒被剪斷，不交檔", file=sys.stderr)
            return 1
        produced = sorted(Path(tmp).glob("*_deobfuscated.lua"))
        got = [p for p in produced if p.stat().st_size > 0]
        fallback_only = False
        if got:
            head = "\n".join(got[0].read_text(encoding="utf-8", errors="replace").splitlines()[:6])
            fallback_only = "IronBrew2 recovered source fallback" in head
        if r.returncode != 0 or not got or fallback_only:
            if fallback_only:
                # 上游自己檔頭寫著 prefer unluac output；要求被取代的文字不準取代別人。
                print("IronBrew2Deobfuscator 交回的是它自己檔頭標明的 fallback"
                      "（VM IR 轉儲，非源碼，它寫著 prefer unluac output）；這一步不交檔，後續棒次照跑。",
                      file=sys.stderr)
            # Try the bytecode the exe extracted before it hit the missing-java step.
            luacs = [p for p in sorted(Path(tmp).glob("*.luac")) if p.stat().st_size > 0]
            # p773：這條後備會在缺 Java 時接走 unluac_rs 的經典語料
            # （ib_classic_cflow：4,977 B PARTIAL → 1,043 B UNRESOLVED），
            # 因此改為 opt-in，且不對 fallback_only 啟用，不改變預設棒次與凍存語料強度。
            if luacs and not fallback_only and os.environ.get("REVELUNE_IB2_BYTECODE_FALLBACK") == "1":
                dec = decompile_bytecode(root, luacs[0], outp)
                if dec:
                    print("上游 exe 已抽出 IronBrew2 位元組碼（Java 不在這台機器上，改用隨附的 %s 反編譯）" % dec)
                    print("  狀態封頂在部分還原（無等價性證明）。")
                    return 0
            lines = [l.strip() for l in ((r.stdout or "") + "\n" + (r.stderr or "")).splitlines() if l.strip()]
            tail = " | ".join(lines[-4:]) if lines else f"exit {r.returncode}"
            print(f"IronBrew2Deobfuscator 沒交出源碼: {tail}", file=sys.stderr)
            return 1
        head = "\n".join(got[0].read_text(encoding="utf-8", errors="replace").splitlines()[:6])
        shutil.copyfile(got[0], outp)
        marks = [l for l in (r.stdout or "").splitlines() if l.strip().startswith(("ok:", "source:", "warn:"))]
        print("上游自報（不等於本專案的完整性判定，狀態封頂在部分還原）：")
        for m in marks[:12]:
            print("  " + m.strip())
        return 0
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main(sys.argv))

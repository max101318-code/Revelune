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
    # Upstream's success path ends by running its OWN bundled unluac.jar through java.
    # Say so up front when java is missing, instead of letting the user decode
    # "IronBrew2Deobfuscator 沒交出源碼" (README.md 選單 [8] is where environments go).
    if shutil.which("java") is None and not os.environ.get("JAVA_EXE"):
        print("這一步還需要 Java（上游用自己隨附的 unluac.jar 反編譯）；"
              "用 START 選單 [8] 補 Java，或設 JAVA_EXE 指向 java 執行檔。", file=sys.stderr)
        return 4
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
        if r.returncode != 0 or not got:
            lines = [l.strip() for l in ((r.stdout or "") + "\n" + (r.stderr or "")).splitlines() if l.strip()]
            tail = " | ".join(lines[-4:]) if lines else f"exit {r.returncode}"
            print(f"IronBrew2Deobfuscator 沒交出源碼: {tail}", file=sys.stderr)
            return 1
        head = "\n".join(got[0].read_text(encoding="utf-8", errors="replace").splitlines()[:6])
        if "IronBrew2 recovered source fallback" in head:
            # Upstream's own header: "Decompiler unavailable/error ... Prefer unluac
            # output when available." 2026-11-17 measured: on the vendored classic
            # sample cflow.lua this fallback (1,043 B of VM-IR moves) won the chain
            # away from the incumbent's 4,977 B source. A text that asks to be
            # superseded must not supersede.
            why = next((l for l in head.splitlines() if "Decompiler unavailable" in l), "")
            print("IronBrew2Deobfuscator 交回的是它自己檔頭標明的 fallback（VM IR 轉儲，"
                  "非源碼，它寫著 prefer unluac output）；這一步不交檔，後續棒次照跑。",
                  file=sys.stderr)
            print("  " + why[:200], file=sys.stderr)
            return 5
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

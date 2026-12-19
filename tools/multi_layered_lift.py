#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Our wrapper around the vendored MULTI-DEOBFUSCATOR `deob_live` engine (p714, 2026-12-12).

Upstream (broskieking/MULTI-DEOBFUSCATOR, MIT, pinned 9f9127f6) is a stdlib-only
Python front-end whose built-in `layered` engine recovers plaintext constants and
strings from multi-layer LuaU VM protectors. It wraps local decryptor calls in a
recorder, replays the loader inside a real offline Luau runtime so buffer/bit32 and
stream ciphers behave natively, stops at the first real Roblox API call, and dumps
every string the loader decrypted. It genuinely EXECUTES the input, so this row is
opt-in (--order multi_layered), never in a default route, and dropped by
--static-only / PUBLIC_MODE via INPUT_EXECUTING_EXTERNAL_KEYS.

What this wrapper adds, as for the other opt-in lifts in this tree:
  * points LUAU at this tree's own bin/luau.exe (no download, no PATH dependency);
  * the status line every later step reads (`-- Devirtualization status: <TOKEN>`);
  * refusal for empty / no-string / unchanged candidates, so rc=0 with no real
    recovery cannot be sold as a lift (leakd_prom lesson);
  * scrubbing of absolute paths upstream writes into report.json, so none land
    in the delivery;
  * a real Lua-source deliverable: the recovered-strings table plus a succinct
    evidence header, not just a dry report.

usage: python multi_layered_lift.py <input> <output>

Exit codes:
  0  the engine recovered at least one plaintext string or blob; <output> written
  2  the engine refused / errored / timed out - <output> is NOT created
  3  the engine exited 0 but recovered nothing - NOT created

Standard library only.
"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE = HERE.parent
ENGINE_DIR = (BASE / "decompiler-tools" / "2-deobfuscators"
              / "MultiDeobfuscator")
ENGINE_CLI = ENGINE_DIR / "deob_live.py"
# The tree's own offline Luau; fall back to the v15.2 reader's bundled copy.
_LUAU_CANDIDATES = (
    BASE / "bin" / ("luau.exe" if os.name == "nt" else "luau"),
    BASE / "decompiler-tools" / "2-deobfuscators" / "LuraphV152Deobfuscator"
        / "bin" / ("luau.exe" if os.name == "nt" else "luau"),
)
STATUS_LINE = "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)"
KIND_LINE = ("-- 這一檔是 multi_layered 從分層 VM 載入器離線重放還原出的字串常數表"
             "（Lua 原始碼），不是完整原始程式")
TIMEOUT_S = 240

ABSOLUTE_PATH = re.compile(r"[A-Za-z]:[\\/][^\r\n\"']*|(?:(?:/Users|/home|/tmp)/)[^\r\n\"']*")


def scrub(text: str) -> str:
    return ABSOLUTE_PATH.sub("<path>", text)


def find_luau() -> Path | None:
    for p in _LUAU_CANDIDATES:
        if p.is_file():
            return p
    found = shutil.which("luau")
    return Path(found) if found else None


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        sys.stderr.write("usage: multi_layered_lift.py <input> <output>\n")
        return 2
    src = Path(argv[1]).resolve()
    out = Path(argv[2]).resolve()
    py = sys.executable or "python"
    if not src.is_file() or not ENGINE_CLI.is_file():
        sys.stderr.write("input or engine not found\n")
        return 2
    luau = find_luau()
    if not luau:
        sys.stderr.write("offline luau runtime not found in this tree\n")
        return 2

    env = dict(os.environ)
    env["LUAU"] = str(luau)
    env["PYTHONDONTWRITEBYTECODE"] = "1"

    with tempfile.TemporaryDirectory(prefix="multi-layered-") as tmp:
        outdir = Path(tmp) / "recovered"
        cmd = [py, str(ENGINE_CLI), str(src), "--out", str(outdir),
               "--flat", "--quiet", "--timeout", str(TIMEOUT_S - 20)]
        try:
            run = subprocess.run(cmd, cwd=str(ENGINE_DIR), env=env,
                                 capture_output=True, timeout=TIMEOUT_S)
        except subprocess.TimeoutExpired:
            sys.stderr.write("engine timed out\n")
            return 2
        if run.returncode == 2 or run.returncode == 3:
            tail = scrub((run.stderr or run.stdout).decode("utf-8", errors="replace"))
            sys.stderr.write((tail.strip() or "engine refused the input") + "\n")
            return 2
        report_path = outdir / "report.json"
        if not report_path.is_file():
            sys.stderr.write("engine gave no report\n")
            return 2
        try:
            report = json.loads(report_path.read_text(encoding="utf-8"))
        except (ValueError, OSError):
            sys.stderr.write("engine report unreadable\n")
            return 2
        strings_n = int(report.get("strings", 0) or 0)
        blobs_n = int(report.get("blobs", 0) or 0)
        recorded = int(report.get("recorded_calls", 0) or 0)
        # rc=4 means "ran but nothing came out"; never sell that as a lift.
        if run.returncode != 0 or (strings_n == 0 and blobs_n == 0) or recorded == 0:
            sys.stderr.write(f"engine recovered nothing useful (rc={run.returncode}, "
                             f"strings={strings_n}, blobs={blobs_n}, calls={recorded})\n")
            return 3
        recovered = outdir / "recovered_strings.lua"
        if not recovered.is_file():
            sys.stderr.write("engine wrote no recovered-source candidate\n")
            return 3
        body = recovered.read_bytes()
        if not body.strip():
            sys.stderr.write("engine wrote an empty candidate\n")
            return 3
        # The engine's own recovered_strings.lua is a Lua table of plaintext; a
        # trivial input would echo literals already present, so require the
        # recorder actually replaced encrypted data (recorded_calls) - checked above.
        try:
            original = src.read_bytes()
        except OSError:
            original = b""
        norm = lambda b: b.strip().replace(b"\r\n", b"\n")
        if norm(body) == norm(original):
            sys.stderr.write("engine returned the input unchanged\n")
            return 3

        err = scrub(str(report.get("error", "") or "")).splitlines()
        err0 = err[0][:160] if err else "replay completed"
        header = (
            STATUS_LINE + "\n"
            + KIND_LINE + "\n"
            + f"-- multi_layered: {strings_n} 個明文字串、{blobs_n} 個二進位載荷、"
              f"{recorded} 次解密呼叫被離線重放捕獲\n"
            + f"-- 重放停止點: {err0}\n"
        )
        out.write_bytes(header.encode("utf-8") + b"\n" + body)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

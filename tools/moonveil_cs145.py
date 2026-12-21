# -*- coding: utf-8 -*-
r"""tools/moonveil_cs145.py — prostone4 MoonVeil 1.4.4/1.4.5 C# 工具的本地包裝器（p739）。

上游   : https://github.com/prostone4/Moonveil-1.4.5-Deobfuscator (MIT, LeakD)
原始碼 : decompiler-tools/2-deobfuscators/MoonveilCSharp145/（SOURCE.txt 記來源）
需要的本機環境（缺一就如實回 unavailable，不假裝成功）：
  * .NET 10 SDK — 用 winget 裝 Microsoft.DotNet.SDK.10；本機落在
    C:\Program Files\dotnet\dotnet.exe，也可能在 PATH。
  * luau — 交付包根目錄 bin/luau.exe（上游 CLI 執行期要用）。

這支包裝器做什麼：
  1. 找 dotnet（PATH → 常見絕對路徑）；找不到就回 {status: unavailable}。
  2. 首次自動 dotnet build -c Release（產物在工具目錄 bin/，不進 GitHub/zip）。
  3. 呼叫 MoonVeil.dll <input> -o <output>，並用包內 luau-ast 解析閘驗輸出。
  4. 加「部分還原」狀態頭；解析不過就拒絕交檔（fail-closed）。

它證明什麼（範圍很窄）：上游自述只支援 1.4.4/1.4.5，不是新版 2.x；
輸出通過 luau-ast 只證明語法合法，不證明語義等價 → 封頂 PARTIAL/unproven_lift。
不執行使用者的 Lua（解密在上游自己的 Luau AST/求值裡），不上網、不改輸入。

用法：
  python tools/moonveil_cs145.py <input.lua> <output.lua> [--json <report.json>]
  python tools/moonveil_cs145.py --self-test
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
TOOL_DIR = BASE / "decompiler-tools" / "2-deobfuscators" / "MoonveilCSharp145"
CSPROJ = TOOL_DIR / "MoonVeil" / "MoonVeil.csproj"
DLL = TOOL_DIR / "MoonVeil" / "bin" / "Release" / "net10.0" / "MoonVeil.dll"
LUAU_AST = BASE / "bin" / "luau-ast.exe"
TOOL_VERSION = "1.0"

HONESTY = (
    "上游 prostone4/Moonveil-1.4.5-Deobfuscator (MIT, LeakD) 只支援 MoonVeil 1.4.4/1.4.5，"
    "不是新版 2.x。包裝器加部分還原狀態頭；luau-ast 解析通過只證明語法合法，"
    "不證明語義等價，交付封頂 PARTIAL/unproven_lift。缺 .NET 10 SDK 或 luau 時如實回 unavailable。"
)


def find_dotnet() -> str | None:
    p = shutil.which("dotnet")
    if p:
        return p
    for cand in (
        r"C:\Program Files\dotnet\dotnet.exe",
        r"C:\Program Files (x86)\dotnet\dotnet.exe",
        str(Path.home() / ".dotnet" / "dotnet.exe"),
    ):
        if Path(cand).is_file():
            return cand
    return None


def find_luau() -> Path | None:
    p = shutil.which("luau")
    if p:
        return Path(p)
    if LUAU_AST.is_file():
        return LUAU_AST.parent / "luau.exe"
    return None


def ensure_built(dotnet: str) -> tuple[bool, str]:
    """首次組譯；已組譯就跳過。回 (ok, log)。"""
    if DLL.is_file():
        return True, "already built"
    if not CSPROJ.is_file():
        return False, f"原始碼缺失: {CSPROJ}"
    try:
        r = subprocess.run([dotnet, "build", str(CSPROJ), "-c", "Release"],
                           capture_output=True, text=True, encoding="utf8",
                           errors="replace", timeout=300, cwd=TOOL_DIR)
        return (r.returncode == 0 and DLL.is_file()), (r.stdout + r.stderr)[-2000:]
    except Exception as e:
        return False, f"{type(e).__name__}: {e}"


def ast_ok(path: Path) -> bool:
    if not LUAU_AST.is_file():
        return False
    try:
        r = subprocess.run([str(LUAU_AST), str(path)], capture_output=True,
                           timeout=60)
        return r.returncode == 0 and bool(r.stdout.strip())
    except Exception:
        return False


def run(src: Path, out: Path, report: Path | None = None) -> dict:
    res = {
        "tool": "moonveil_cs145", "tool_version": TOOL_VERSION,
        "status": "unavailable", "honesty": HONESTY,
    }
    dotnet = find_dotnet()
    if not dotnet:
        res["reason"] = "找不到 .NET 10 SDK（winget install Microsoft.DotNet.SDK.10）"
        return res
    luau = find_luau()
    if not luau or not luau.is_file():
        res["reason"] = "找不到 luau（交付包根目錄 bin/luau.exe）"
        return res
    ok, log = ensure_built(dotnet)
    if not ok:
        res["reason"] = "dotnet build 失敗"
        res["log"] = log
        return res

    env = dict(os.environ)
    env["PATH"] = str(luau.parent) + os.pathsep + env.get("PATH", "")
    src_abs, out_abs = src.resolve(), out.resolve()
    out_abs.parent.mkdir(parents=True, exist_ok=True)
    try:
        r = subprocess.run([dotnet, str(DLL), str(src_abs), "-o", str(out_abs)],
                           capture_output=True, text=True, encoding="utf8",
                           errors="replace", timeout=600, env=env, cwd=TOOL_DIR)
    except Exception as e:
        res["reason"] = f"執行失敗: {type(e).__name__}: {e}"
        return res
    if r.returncode != 0 or not out.is_file() or out.stat().st_size == 0:
        res["reason"] = f"上游回 rc={r.returncode}: {(r.stdout + r.stderr)[-500:]}"
        return res

    if not ast_ok(out):
        out.unlink(missing_ok=True)
        res["reason"] = "luau-ast 解析閘失敗，拒絕交檔（fail-closed）"
        return res

    original = src.read_text(encoding="utf8", errors="replace")
    body = out.read_text(encoding="utf8", errors="replace")
    if body == original:
        out.unlink(missing_ok=True)
        res["reason"] = "輸出與輸入逐位元組相同，不算還原"
        return res

    header = (
        "-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
        "-- 提升來源: moonveil_cs145 (prostone4 MoonVeil 1.4.4/1.4.5, MIT LeakD)\n"
        "-- unproven_lift: 只對 MoonVeil 1.4.4/1.4.5 有效；luau-ast 解析通過只證明語法合法，\n"
        "-- 不證明語義等價。CFF / 控制流 / 其他層未證明完整等效。\n"
        f"-- 已解密位元組: {len(body.encode('utf8'))}\n"
    )
    out.write_text(header + body, encoding="utf8")

    res.update({
        "status": "PARTIALLY_RESOLVED",
        "unproven_lift": True,
        "in_bytes": len(original.encode("utf8")),
        "out_bytes": out.stat().st_size,
        "ast_ok": True,
    })
    if report is not None:
        report.write_text(json.dumps(res, ensure_ascii=False, indent=2), encoding="utf8")
    return res


def main(argv: list[str]) -> int:
    if len(argv) >= 2 and argv[1] == "--self-test":
        dotnet = find_dotnet()
        print(f"  dotnet: {dotnet or 'NOT FOUND'}")
        print(f"  luau:   {find_luau() or 'NOT FOUND'}")
        print(f"  csproj: {CSPROJ.is_file()}")
        print(f"  dll:    {DLL.is_file()}")
        return 0 if dotnet and CSPROJ.is_file() else 1
    if len(argv) < 3:
        print("[moonveil_cs145] 用法：python tools/moonveil_cs145.py <輸入.lua> <輸出.lua> "
              "[--json <報告.json>]", file=sys.stderr)
        return 2
    src, out = Path(argv[1]), Path(argv[2])
    if not src.is_file():
        print(f"[moonveil_cs145] 找不到輸入: {src}", file=sys.stderr)
        return 2
    if out.resolve() == src.resolve():
        print("[moonveil_cs145] 拒絕覆蓋輸入檔", file=sys.stderr)
        return 2
    report = None
    if "--json" in argv:
        i = argv.index("--json")
        if i + 1 < len(argv):
            report = Path(argv[i + 1])
    res = run(src, out, report)
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0 if res.get("status") == "PARTIALLY_RESOLVED" else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

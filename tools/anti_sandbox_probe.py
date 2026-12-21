# -*- coding: utf-8 -*-
"""tools/anti_sandbox_probe.py — 靜態反沙盒／環境依賴探針（五階段路線階段四前置）。

階段四要做 Concolic 路徑探索：當腳本因為環境檢測（PlaceId／角色名／UserId 檢查）
或 table.create 負數陷阱而在沙盒裡走不到某個分支時，先「記錄條件」，才能決定要
偽造哪些環境回傳值重跑。本工具就是把那些條件**靜態列出來**的前置層。

它是**純靜態、不執行輸入**的掃描器（純標準函式庫）：讀文字、不 loadstring、
不上網、不改寫輸入檔。報告只說「這段文字裡有哪些環境依賴與比較值」，
讓 Concolic 層知道要注入什麼；它**不**自己偽造、**不**自己重跑、**不**保證
哪個分支真的被隱藏。

誠實限制（寫進每一份報告，不可拿掉）：
  * 這是啟發式，不是等價證明，也不是「這支腳本一定有反沙盒」的判定。
  * 變數別名（把 game.PlaceId 存到區域變數再比）只在小視窗內追；跨函式、
    執行期拼接的比較會漏報；無害的 PlaceId 判斷也可能誤報。
  * 「沒有發現」不等於「沒有環境檢測」；只等於這套規則在這個文字檔上沒命中。
  * suggested_fake 是「若要讓 Concolic 走進這個分支，可以注入的值」的候選，
    不是已經驗證過的結果；注入後仍要跑一遍才知道分支是否真的被解鎖。

拒收／不交檔的情形（非零結束、不寫報告、不動使用者原件）：
  * 輸入不存在、不是 UTF-8 文字、報告路徑等於輸入檔、報告寫入失敗。

用法：
  python tools/anti_sandbox_probe.py <輸入.lua> [--json <報告.json>] [--text]
  python tools/anti_sandbox_probe.py --self-test
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

TOOL_VERSION = "1.0"

HONESTY = (
    "靜態啟發式掃描，非等價證明、非反沙盒判定；別名跨函式與執行期拼接會漏報，"
    "無害的 PlaceId 判斷可能誤報；「沒有發現」不等於「沒有環境檢測」。"
    "本工具不執行輸入、不上網、不改寫輸入檔；suggested_fake 僅為 Concolic 注入候選，"
    "未經重跑驗證。"
)

# 環境讀取點。每條：(kind, 相比較的鍵, 編譯過的 regex, 說明)。全用有限量詞。
ENV_READS = [
    ("env.placeid", "PlaceId", re.compile(r"\bgame\s*\.\s*PlaceId\b|\bplaceId\s*=\s*game\s*\.\s*PlaceId\b", re.I),
     "遊戲 PlaceId 讀取"),
    ("env.userid", "UserId", re.compile(r"\b(?:LocalPlayer|localPlayer|player)\s*\.\s*UserId\b", re.I),
     "玩家 UserId 讀取"),
    ("env.playername", "Name", re.compile(r"\b(?:LocalPlayer|localPlayer)\s*\.\s*Name\b", re.I),
     "本機玩家名稱讀取"),
    ("env.charname", "CharacterName", re.compile(r"\b(?:Character|character)\s*\.\s*Name\b|\bName\s*=\s*localPlayer\s*\.\s*Name\b", re.I),
     "角色名稱讀取"),
]

# 反沙盒／陷阱形狀。每條：(kind, severity, regex, 說明, 注入建議的鍵或 None)。
TRAPS = [
    ("trap.tablecreate_negative", "HIGH",
     re.compile(r"\btable\s*\.\s*create\s*\(\s*-\s*\d", re.I),
     "table.create 負數長度（常見 Anti-Sandbox 錯誤陷阱）", "table_create_negative"),
    ("trap.debug_getinfo", "MEDIUM",
     re.compile(r"\bdebug\s*\.\s*getinfo\s*\(", re.I),
     "堆疊檢查（偵測是否在預期執行環境）", "debug_getinfo"),
    ("trap.os_clock", "LOW",
     re.compile(r"\bos\s*\.\s*clock\s*\(", re.I),
     "時鐘讀取（可能用於時間差反沙盒）", "os_clock"),
    ("trap.getfenv_script", "MEDIUM",
     re.compile(r"\bgetfenv\s*\([^)]*\)\s*\.\s*script\b|\bgetgenv\s*\(\)", re.I),
     "環境表讀取（可能有執行環境完整性檢查）", "getfenv"),
]

# 比較值：環境讀取點之後 WINDOW 內的 `== <字面量>` / `~= <字面量>`。
WINDOW = 240
EQ_RE = re.compile(r"(==|~=)\s*(0[xX][0-9a-fA-F]{1,16}|\d{1,20}|[\"']([^\"']{1,64})[\"'])")
MAX_VALUES = 12


def _line_of(text: str, pos: int) -> int:
    return text.count("\n", 0, pos) + 1


def _snippet(text: str, pos: int, end: int, width: int = 90) -> str:
    a = max(0, pos - width // 2)
    b = min(len(text), end + width // 2)
    return text[a:b].replace("\n", " ").replace("\r", " ")[:width]


def _lit_value(lit: str) -> str:
    try:
        if lit.lower().startswith("0x"):
            return str(int(lit, 16))
    except ValueError:
        pass
    return lit


def _finding(kind, severity, line, snippet, detail, key=None, values=None, suggested=None) -> dict:
    return {"kind": kind, "severity": severity, "line": line, "snippet": snippet,
            "detail": detail, "env_key": key, "compared_values": values or [],
            "suggested_fake": suggested}


def scan(text: str) -> dict:
    """純函式：掃描文字，回傳結構化報告（不執行、不寫檔、不改輸入）。"""
    findings: list[dict] = []

    for kind, key, rx, detail in ENV_READS:
        for m in rx.finditer(text):
            tail = text[m.end():min(len(text), m.end() + WINDOW)]
            values: list[str] = []
            for eq in EQ_RE.finditer(tail):
                # group(3) 是引號內的字串內容；group(2) 是完整的 hex/數字/帶引號字串。
                raw = eq.group(3) if eq.group(3) is not None else eq.group(2)
                v = _lit_value(raw)
                if v not in values:
                    values.append(v)
                if len(values) >= MAX_VALUES:
                    break
            suggested = values[0] if values else None
            findings.append(_finding(
                kind, "MEDIUM", _line_of(text, m.start()),
                _snippet(text, m.start(), m.end()), detail,
                key=key, values=values, suggested=suggested))

    for kind, sev, rx, detail, key in TRAPS:
        for m in rx.finditer(text):
            findings.append(_finding(
                kind, sev, _line_of(text, m.start()),
                _snippet(text, m.start(), m.end()), detail, key=key))

    # 同一鍵多值 → 白名單形狀，值得 Concolic 逐值重跑。
    by_key: dict[str, list[str]] = {}
    for f in findings:
        if f["env_key"] and f["compared_values"]:
            by_key.setdefault(f["env_key"], [])
            for v in f["compared_values"]:
                if v not in by_key[f["env_key"]]:
                    by_key[f["env_key"]].append(v)
    whitelists = {k: v for k, v in by_key.items() if len(v) >= 2}

    env_hits = sum(1 for f in findings if f["kind"].startswith("env."))
    trap_hits = sum(1 for f in findings if f["kind"].startswith("trap."))
    if whitelists or any(f["severity"] == "HIGH" for f in findings):
        verdict = "CONCOLIC_WORTHY"
    elif env_hits or trap_hits:
        verdict = "ENV_DEPENDENT"
    else:
        verdict = "NO_ENV_DEPENDENCY_FOUND"

    return {
        "tool": "tools/anti_sandbox_probe.py", "version": TOOL_VERSION,
        "verdict": verdict,
        "counts": {"env_reads": env_hits, "traps": trap_hits,
                   "whitelists": len(whitelists), "high": sum(1 for f in findings if f["severity"] == "HIGH")},
        "whitelists": whitelists, "findings": findings, "honesty": HONESTY,
    }


def render_text(report: dict, name: str, size: int, lines: int) -> str:
    out = [f"Revelune 反沙盒／環境依賴探針 — {name}",
           f"大小 {size:,} B / {lines:,} 行",
           f"判定：{report['verdict']}  "
           f"(環境讀取 {report['counts']['env_reads']} / 陷阱 {report['counts']['traps']} / "
           f"白名單 {report['counts']['whitelists']} / 高風險 {report['counts']['high']})", ""]
    for f in report["findings"]:
        extra = ""
        if f["compared_values"]:
            extra = f"  比較值={f['compared_values']}  注入候選={f['suggested_fake']}"
        out.append(f"  [{f['severity']:<8}] L{f['line']:<6} {f['kind']:<26} {f['detail']}{extra}")
        out.append(f"             {f['snippet']}")
    if report["whitelists"]:
        out.append("")
        out.append("白名單（Concolic 應逐值重跑）：")
        for k, vals in report["whitelists"].items():
            out.append(f"  {k}: {vals}")
    out.append("")
    out.append("注意：" + report["honesty"])
    return "\n".join(out)


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--self-test" in argv:
        return _self_test()
    src = None
    json_out = None
    as_text = False
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--json" and i + 1 < len(argv):
            json_out = Path(argv[i + 1]); i += 2; continue
        if a == "--text":
            as_text = True; i += 1; continue
        if a.startswith("-"):
            print(f"[anti_sandbox_probe] 未知參數 {a}", file=sys.stderr)
            return 1
        if src is None:
            src = Path(a)
        else:
            print("[anti_sandbox_probe] 只能給一個輸入檔", file=sys.stderr)
            return 1
        i += 1
    if src is None:
        print("用法: python tools/anti_sandbox_probe.py <輸入.lua> [--json 報告.json] [--text]", file=sys.stderr)
        return 1
    src = src.resolve()
    if not src.is_file():
        print(f"[anti_sandbox_probe] 找不到輸入檔 {src}", file=sys.stderr)
        return 1
    try:
        text = src.read_text(encoding="utf-8")
    except UnicodeDecodeError as e:
        print(f"[anti_sandbox_probe] 輸入不是 UTF-8 文字：{e}", file=sys.stderr)
        return 1
    if json_out is not None:
        json_out = json_out.resolve()
        if json_out == src:
            print("[anti_sandbox_probe] 報告路徑不可等於輸入檔，拒絕覆蓋原件", file=sys.stderr)
            return 1

    def scrub(s: str) -> str:
        s = re.sub(r"[A-Za-z]:\\Users\\[^\s\"']+", "<absolute-path>", s)
        return re.sub(r"/(?:home|Users)/[^\s\"']+", "<absolute-path>", s)

    report = scan(text)
    for f in report["findings"]:
        f["snippet"] = scrub(f["snippet"])
    report["source"] = {"name": src.name, "bytes": src.stat().st_size,
                        "lines": text.count("\n") + 1}
    rendered = render_text(report, src.name, report["source"]["bytes"], report["source"]["lines"])
    print(rendered if as_text else json.dumps(report, ensure_ascii=False, indent=2))
    if json_out is not None:
        try:
            json_out.parent.mkdir(parents=True, exist_ok=True)
            json_out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        except OSError as e:
            print(f"[anti_sandbox_probe] 寫報告失敗：{e}", file=sys.stderr)
            return 1
        print(f"[anti_sandbox_probe] 報告已寫 {json_out}", file=sys.stderr)
    return 0


def _self_test() -> int:
    ok = 0
    def check(name: str, cond: bool):
        nonlocal ok
        if not cond:
            raise AssertionError(name)
        ok += 1

    clean = scan("local x = 1\nlocal function add(a,b) return a+b end\nprint(add(1,2))\n")
    check("clean verdict", clean["verdict"] == "NO_ENV_DEPENDENCY_FOUND")
    check("clean counts", all(v == 0 for v in clean["counts"].values()))

    place = scan('local placeId = game.PlaceId\nif placeId == 2753915549 or placeId == 4442272183 then\n')
    check("placeid read", any(f["kind"] == "env.placeid" for f in place["findings"]))
    check("placeid values", "2753915549" in place["whitelists"].get("PlaceId", []))
    check("placeid whitelist", place["counts"]["whitelists"] >= 1)
    check("placeid verdict", place["verdict"] == "CONCOLIC_WORTHY")

    name = scan('if localPlayer.Name == "KXbMrzy" or localPlayer.Name == "fanoffgteev999" then\n')
    check("name read", any(f["kind"] == "env.playername" for f in name["findings"]))
    check("name whitelist", "KXbMrzy" in name["whitelists"].get("Name", []))
    check("name suggested", any(f["suggested_fake"] == "KXbMrzy" for f in name["findings"]))

    userid = scan('local s = tostring(localPlayer.UserId):sub(2,4)\n')
    check("userid read", any(f["kind"] == "env.userid" for f in userid["findings"]))

    neg = scan("local t = table.create(-1, 5)\n")
    check("negative trap", any(f["kind"] == "trap.tablecreate_negative" for f in neg["findings"]))
    check("negative high", neg["counts"]["high"] >= 1)
    check("negative verdict", neg["verdict"] == "CONCOLIC_WORTHY")

    debug = scan("local info = debug.getinfo(1)\n")
    check("debug trap", any(f["kind"] == "trap.debug_getinfo" for f in debug["findings"]))

    clock = scan("local t = os.clock()\n")
    check("clock trap", any(f["kind"] == "trap.os_clock" for f in clock["findings"]))
    check("clock verdict", clock["verdict"] == "ENV_DEPENDENT")

    hexv = scan("local p = game.PlaceId\nif p == 0xA40F5 then\n")
    hex_dec = str(int("A40F5", 16))
    check("hex converted", any(hex_dec in f["compared_values"] for f in hexv["findings"]))

    check("honesty present", "非等價證明" in clean["honesty"])
    check("suggested is candidate", "未經重跑驗證" in clean["honesty"])
    print(f"[anti_sandbox_probe] self-test {ok} passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

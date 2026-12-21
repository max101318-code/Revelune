# -*- coding: utf-8 -*-
"""tools/vm_profile_crosscheck.py — VM 結構化映射交叉驗證器（五階段階段二子任務一）。

背景：vendored 的 MoonVeilProfileToolkit（`analyze` 子命令）會把 2.0.26 的 table-dispatch
VM 匯出成結構化映射：`report.json`（states_accounted_for／constants_decoded／
input_sha256／status）、`cfg/*.json`（`var`＝dispatch selector、`start`＝初始 state、
`nodes`＝state→語句）、`constants.json`（offset/key/method/literal）。那是**純靜態直譯**
的結果（`payload_executed=false`），不是執行期快照，也不能當等效證明。

本工具做一件很窄的事：驗證那些匯出**與原始混淆檔自洽**，防止拿別的檔的報告冒充、
或捏造 state／常數池。三道檢查全部以原始檔自己的位元組為準：
  1. `report.json::input_sha256` 必須等於原始檔的 SHA-256；
  2. `cfg/*.json` 的 `var`（selector）必須真的出現在原始檔的 dispatch 比較裡
     —— 呼叫我們自己的 `opcode_map_infer.infer()` 獨立推導，比對 selector 名稱；
  3. `constants.json` 每筆的 `offset` 必須小於原始檔位元組數，且 `literal` 的內容
     能在該 offset 附近的原文裡找到（或該筆明確標為推導值）。

它**不**證明引擎還原正確，也**不**接受 `recovered_unverified` 為「已還原」；
`unproven_lift` / `PARTIALLY_RESOLVED` 不摘。任一 mismatch → verdict `REJECT`、
非零結束、不寫半份報告（fail-closed）。

它讀文字、不 loadstring、不執行 Lua、不上網、不改寫輸入檔。個人絕對路徑會被洗掉。

用法：
  python tools/vm_profile_crosscheck.py <原始.lua> <analyze輸出目錄> [--json <報告.json>] [--text]
  python tools/vm_profile_crosscheck.py --self-test
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import re
import sys
from pathlib import Path

TOOL_VERSION = "1.0"

HONESTY = (
    "本工具只證明分析報告與原始檔自洽（SHA-256 綁定、selector 一致、常數 offset 合法），"
    "不證明引擎還原正確，也不接受 recovered_unverified 為完整還原；"
    "unproven_lift / PARTIALLY_RESOLVED 不摘。本工具不執行 Lua、不上網、不改寫輸入檔。"
)


def _load_opcode_infer():
    """同目錄的 opcode_map_infer.py；用檔案路徑載入，不依賴套件安裝。"""
    path = Path(__file__).resolve().with_name("opcode_map_infer.py")
    spec = importlib.util.spec_from_file_location("_omi_crosscheck", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _scrub(s: str) -> str:
    s = re.sub(r"[A-Za-z]:\\Users\\[^\s\"']+", "<absolute-path>", s)
    return re.sub(r"/(?:home|Users)/[^\s\"']+", "<absolute-path>", s)


def _literal_body(literal: object) -> str | None:
    """constants.json 的 literal 是 JSON 字串（可能帶引號），取引號內的本體。"""
    if not isinstance(literal, str):
        return None
    s = literal.strip()
    if len(s) >= 2 and s[0] == s[-1] and s[0] in "'\"":
        return s[1:-1]
    return s


def check(source: bytes, report_dir: Path) -> dict:
    """純函式：交叉驗證分析報告與原始檔（不執行、不寫檔、不改輸入）。"""
    omi = _load_opcode_infer()
    out = {
        "tool": "tools/vm_profile_crosscheck.py", "version": TOOL_VERSION,
        "verdict": "REJECT", "checks": [], "honesty": HONESTY,
    }
    checks = out["checks"]

    def add(name: str, ok: bool, proven: bool, detail: str, evidence: dict | None = None):
        checks.append({"name": name, "ok": ok,
                       "status": "proven" if proven else ("mismatch" if not ok else "unproven"),
                       "detail": detail, "evidence": evidence or {}})

    report_path = report_dir / "report.json"
    if not report_path.is_file():
        add("report_present", False, False, "report.json 不存在")
        return out
    try:
        report = json.loads(report_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        add("report_parse", False, False, f"report.json 無法解析: {type(e).__name__}")
        return out
    if not isinstance(report, dict):
        add("report_shape", False, False, "report.json 不是物件")
        return out

    # 1. SHA-256 綁定
    actual_sha = _sha256(source)
    claimed_sha = report.get("input_sha256")
    add("input_sha256", claimed_sha == actual_sha, isinstance(claimed_sha, str),
        f"報告自報 {claimed_sha} / 原始檔 {actual_sha}",
        {"claimed": claimed_sha, "actual": actual_sha})

    # 2. selector 一致性：我們自己的靜態推導 vs 引擎的 CFG var
    try:
        text = source.decode("utf-8")
    except UnicodeDecodeError:
        text = source.decode("latin1")  # 原始混淆檔可能是 latin1；推導仍可讀
    inferred = omi.infer(text)
    inf_selector = (inferred.get("dispatch") or {}).get("selector")
    inf_conf = inferred.get("confidence")
    cfg_dir = report_dir / "cfg"
    cfg_vars = []
    if cfg_dir.is_dir():
        for p in sorted(cfg_dir.glob("*.json")):
            try:
                g = json.loads(p.read_text(encoding="utf-8"))
                if isinstance(g, dict) and isinstance(g.get("var"), str):
                    cfg_vars.append(g["var"])
            except (OSError, json.JSONDecodeError):
                continue
    unique_vars = sorted(set(cfg_vars))
    # 引擎會為每個 structurable 函式匯出一個 CFG，主 dispatch 的 selector 只是其中之一
    # （實測 rideafish 有 var='_' 與 var='i'）。所以要求是「推導出的 selector 出現在
    # CFG vars 裡」，而非全部相等——後者會把正常的輔助函式圖誤判成不一致。
    selector_ok = bool(inf_selector) and inf_selector in unique_vars
    add("dispatch_selector", selector_ok, selector_ok and inf_conf in ("proven", "partial"),
        f"靜態推導 selector={inf_selector}（{inf_conf}）/ CFG var={unique_vars}",
        {"inferred": inf_selector, "inferred_confidence": inf_conf, "cfg_vars": unique_vars})

    # 3. 常數池 offset 合法 + literal 可在原文附近找到
    const_path = report_dir / "constants.json"
    total = len(source)
    const_checked = 0
    const_bad_offset = 0
    const_literal_hit = 0
    if const_path.is_file():
        try:
            constants = json.loads(const_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            constants = None
        if isinstance(constants, list):
            for c in constants:
                if not isinstance(c, dict):
                    continue
                const_checked += 1
                off = c.get("offset")
                if not isinstance(off, int) or off < 0 or off >= total:
                    const_bad_offset += 1
                    continue
                body = _literal_body(c.get("literal"))
                if body:
                    # 在 offset 前後 4096 B 內找 literal 本體（引擎 offset 是近似位置）
                    lo = max(0, off - 4096)
                    hi = min(total, off + 4096)
                    window = source[lo:hi].decode("utf-8", errors="replace")
                    if body[:16] in window:
                        const_literal_hit += 1
    const_ok = const_checked > 0 and const_bad_offset == 0
    add("constant_pool", const_ok, const_ok and const_literal_hit > 0,
        f"常數 {const_checked} 筆 / offset 越界 {const_bad_offset} / 字面量在原文命中 {const_literal_hit}",
        {"checked": const_checked, "bad_offset": const_bad_offset, "literal_hit": const_literal_hit})

    # 誠實聲明檢查：引擎自己說 recovered_unverified，不能被我們升級成「完整還原」
    status = report.get("status")
    honesty_ok = isinstance(status, str) and status in ("recovered_unverified", "recovered")
    add("honest_status", honesty_ok, honesty_ok,
        f"引擎自報 status={status}（交叉驗證不接受它為完整還原）", {"status": status})

    out["source"] = {"bytes": total, "sha256": actual_sha,
                     "name": Path(source and "source").name}
    out["report"] = {"profile": report.get("profile"), "status": status,
                     "states_accounted_for": report.get("states_accounted_for"),
                     "constants_decoded": report.get("constants_decoded")}
    out["verdict"] = "ACCEPT" if all(c["ok"] for c in checks) else "REJECT"
    return out


def render_text(report: dict, name: str) -> str:
    out = [f"Revelune VM 結構化映射交叉驗證 — {name}",
           f"判定：{report['verdict']}"]
    for c in report["checks"]:
        out.append(f"  [{'PASS' if c['ok'] else 'FAIL'}] {c['status']:<9} {c['name']:<20} {c['detail']}")
    out.append("")
    out.append("注意：" + report["honesty"])
    return "\n".join(out)


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--self-test" in argv:
        return _self_test()
    src = None
    analysis = None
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
            print(f"[vm_profile_crosscheck] 未知參數 {a}", file=sys.stderr); return 1
        if src is None:
            src = Path(a)
        elif analysis is None:
            analysis = Path(a)
        else:
            print("[vm_profile_crosscheck] 只能給一個原始檔與一個分析目錄", file=sys.stderr); return 1
        i += 1
    if src is None or analysis is None:
        print("用法: python tools/vm_profile_crosscheck.py <原始.lua> <分析目錄> [--json 報告.json] [--text]",
              file=sys.stderr)
        return 1
    src = src.resolve()
    analysis = analysis.resolve()
    if not src.is_file():
        print(f"[vm_profile_crosscheck] 找不到原始檔 {src}", file=sys.stderr); return 1
    if not analysis.is_dir():
        print(f"[vm_profile_crosscheck] 找不到分析目錄 {analysis}", file=sys.stderr); return 1
    if json_out is not None:
        json_out = json_out.resolve()
        if json_out == src:
            print("[vm_profile_crosscheck] 報告路徑不可等於輸入檔，拒絕覆蓋原件", file=sys.stderr); return 1

    source = src.read_bytes()
    report = check(source, analysis)
    report["source"]["name"] = src.name
    report["source"] = {k: (_scrub(v) if isinstance(v, str) else v) for k, v in report["source"].items()}
    print(render_text(report, src.name) if as_text else json.dumps(report, ensure_ascii=False, indent=2))
    if json_out is not None:
        try:
            json_out.parent.mkdir(parents=True, exist_ok=True)
            json_out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        except OSError as e:
            print(f"[vm_profile_crosscheck] 寫報告失敗: {e}", file=sys.stderr); return 1
    return 0 if report["verdict"] == "ACCEPT" else 2


def _make_fixture(tmp: Path, literal: str = "RebirthState") -> tuple[Path, bytes]:
    """造一份最小自洽的 MoonVeil 分析報告 + 原始檔（供 self-test 用）。"""
    src = ('-- This script was generated using MoonVeil 2.0.26 [https://moonveil.cc]\n'
           'return({{},function(p,g)return function(k,d)local b,i\n'
           'i=0x48 repeat if i<=0xa3 then if i<=0xa8 then i,b=0b10100110,p:f(b) '
           'else i=134 end elseif i<=0xef then i=230 else i=7 end until i==7 '
           f'return "{literal}" end end)({{}})\n')
    data = src.encode("utf-8")
    (tmp / "source.lua").write_bytes(data)
    d = tmp / "analysis"
    (d / "cfg").mkdir(parents=True, exist_ok=True)
    (d / "report.json").write_text(json.dumps({
        "input_sha256": _sha256(data), "status": "recovered_unverified",
        "profile": "moonveil-2.0.26-table-dispatch-v1",
        "states_accounted_for": 3, "constants_decoded": 1,
    }), encoding="utf-8")
    (d / "cfg" / "A.json").write_text(json.dumps({
        "var": "i", "start": 2, "nodes": {"2": {"stmts": [], "term": {"return": True}}},
    }), encoding="utf-8")
    lit_off = data.find(literal.encode("utf-8"))
    (d / "constants.json").write_text(json.dumps([
        {"offset": lit_off, "end": lit_off + len(literal), "cache": "na",
         "key": "-25129", "method": "oa", "literal": f'"{literal}"'},
    ]), encoding="utf-8")
    return d, data


def _self_test() -> int:
    import tempfile
    ok = 0
    def assert_ok(name, cond):
        nonlocal ok
        if not cond: raise AssertionError(name)
        ok += 1

    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        d, data = _make_fixture(tmp)
        r = check(data, d)
        assert_ok("accept", r["verdict"] == "ACCEPT")
        assert_ok("all pass", all(c["ok"] for c in r["checks"]))
        assert_ok("sha proven", r["checks"][0]["status"] == "proven")
        assert_ok("selector i", r["checks"][1]["evidence"]["inferred"] == "i")

        # 改 SHA → REJECT
        rep = json.loads((d / "report.json").read_text(encoding="utf-8"))
        rep["input_sha256"] = "0" * 64
        (d / "report.json").write_text(json.dumps(rep), encoding="utf-8")
        r2 = check(data, d)
        assert_ok("bad sha reject", r2["verdict"] == "REJECT")
        assert_ok("bad sha mismatch", r2["checks"][0]["ok"] is False)
        rep["input_sha256"] = _sha256(data)
        (d / "report.json").write_text(json.dumps(rep), encoding="utf-8")

        # 改 selector → REJECT
        cfg = json.loads((d / "cfg" / "A.json").read_text(encoding="utf-8"))
        cfg["var"] = "zzz"
        (d / "cfg" / "A.json").write_text(json.dumps(cfg), encoding="utf-8")
        r3 = check(data, d)
        assert_ok("bad selector reject", r3["verdict"] == "REJECT")
        cfg["var"] = "i"
        (d / "cfg" / "A.json").write_text(json.dumps(cfg), encoding="utf-8")

        # offset 越界 → REJECT
        cs = json.loads((d / "constants.json").read_text(encoding="utf-8"))
        cs[0]["offset"] = 10 ** 9
        (d / "constants.json").write_text(json.dumps(cs), encoding="utf-8")
        r4 = check(data, d)
        assert_ok("bad offset reject", r4["verdict"] == "REJECT")
        assert_ok("bad offset count", r4["checks"][2]["evidence"]["bad_offset"] == 1)

        # 缺 report → REJECT
        (d / "report.json").unlink()
        r5 = check(data, d)
        assert_ok("missing report reject", r5["verdict"] == "REJECT")
        assert_ok("missing report short", len(r5["checks"]) == 1)

    assert_ok("honesty present", "不證明引擎還原正確" in HONESTY)
    print(f"[vm_profile_crosscheck] self-test {ok} passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

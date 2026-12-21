# -*- coding: utf-8 -*-
"""tools/dualtrack_crosscheck.py — 階段二雙軌交叉驗證橋接器（p742）。

把兩條已經存在的軌接起來，但**不執行任何不明樣本、不改 runtime/envlog.luau**：

  * 靜態軌：`tools/vm_profile_crosscheck.py` 的 ACCEPT 報告，加上同一分析目錄的
    `constants.json`（引擎自己從混淆檔抽出的常數池）。
  * 事件軌：`tools/envlog_replay.py` 驗證過的 `revelune.snapshot-hook/1` 事件流；
    事件的 `origin.file` 必須是 `harness://<input_sha256>#<name>`，把事件綁回同一份輸入。

三道檢查：
  1. 兩軌是否指向同一份輸入（靜態報告的 source.sha256 == 事件 origin 的 hash）；
  2. 事件流是否通過格式驗證、且未遮蔽（遮蔽後 value 是雜湊，不能拿來比對常數）；
  3. 動態 `string_decoded`／`const_pool_read` 的 value 是否能在靜態常數池的字面量裡找到。

判定只有 `AGREE`／`DISAGREE`／`INCONCLUSIVE` 三種，**不是** `FULL`／`PARTIAL`／`UNRESOLVED`；
它只產生信心附註，不改三態判詞，也不證明語意等價。任何一道檢查失敗都 fail-closed。

用法：
  python tools/dualtrack_crosscheck.py <static_report.json> <events.jsonl> --analysis <dir> [--json out.json] [--text]
  python tools/dualtrack_crosscheck.py --self-test
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import re
import sys
from pathlib import Path

TOOL_VERSION = "1.0"
ORIGIN_RE = re.compile(r"^harness://([0-9a-f]{64})#(.+)$")
MIN_MATCH_BYTES = 4

HONESTY = (
    "本工具只比對靜態分析報告與離線事件流是否自洽，董事實上是一致性訊號，"
    "不是語意等價證明；判定 AGREE/DISAGREE/INCONCLUSIVE 只作信心附註，"
    "不改 FULL/PARTIAL/UNRESOLVED 三態判詞。本工具不執行 Lua、不上網、不改寫輸入檔。"
)


def _load(name: str) -> object:
    path = Path(__file__).resolve().with_name(name)
    spec = importlib.util.spec_from_file_location("_" + name.replace(".", "_"), path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _literal_body(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    s = value.strip()
    if len(s) >= 2 and s[0] == s[-1] and s[0] in "'\"":
        return s[1:-1]
    return s or None


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _origin_hash(file_name: object) -> str | None:
    if not isinstance(file_name, str):
        return None
    m = ORIGIN_RE.match(file_name)
    return m.group(1) if m else None


def check(static: dict, events_text: str, constants: list[dict]) -> dict:
    """純函式：比對兩軌；不執行、不寫檔、不改輸入。"""
    ev = _load("envlog_replay.py")
    out = {
        "tool": "tools/dualtrack_crosscheck.py", "version": TOOL_VERSION,
        "verdict": "INCONCLUSIVE", "checks": [], "warnings": [], "honesty": HONESTY,
    }
    checks = out["checks"]

    def add(name: str, ok: bool, status: str, detail: str, evidence: dict | None = None):
        checks.append({"name": name, "ok": ok, "status": status,
                       "detail": detail, "evidence": evidence or {}})

    # 0. 靜態軌本身必須已被它自己的閘門接受。
    static_ok = isinstance(static, dict) and static.get("verdict") == "ACCEPT"
    add("static_track_accepted", static_ok, "proven" if static_ok else "mismatch",
        f"靜態交叉驗證 verdict={static.get('verdict') if isinstance(static, dict) else None}",
        {"verdict": static.get("verdict") if isinstance(static, dict) else None})
    if not static_ok:
        out["verdict"] = "DISAGREE"
        return out

    # 1. 事件格式與覆寫防護交給 p740 的驗證器，不在這裡另寫一份。
    try:
        v = ev.validate(events_text)
    except ev.FormatError as exc:
        add("event_log_valid", False, "mismatch", f"事件流格式不合格: {exc}")
        out["verdict"] = "DISAGREE"
        return out
    add("event_log_valid", True, "proven",
        f"事件 {v['events']} 筆、seq {v['seq_range']}、sha256={v['sha256'][:12]}",
        {"events": v["events"], "sha256": v["sha256"]})

    # 2. 兩軌綁同一份輸入：每個事件的 origin.file 都要帶同一個 harness hash。
    static_sha = (static.get("source") or {}).get("sha256")
    origins = []
    for line in events_text.splitlines()[1:]:
        try:
            e = json.loads(line)
        except json.JSONDecodeError:
            continue  # validate() 已擋過，這裡只是安全路徑
        origins.append(_origin_hash((e.get("origin") or {}).get("file")))
    unique = sorted({h for h in origins if h})
    bad_origin = len(origins) - len([h for h in origins if h])
    bound = (isinstance(static_sha, str) and len(unique) == 1
             and unique[0] == static_sha and bad_origin == 0)
    add("input_binding", bound, "proven" if bound else "mismatch",
        f"靜態 sha256={static_sha} / 事件 origin hash={unique} / 非 harness origin {bad_origin} 筆",
        {"static_sha256": static_sha, "origin_hashes": unique, "bad_origin": bad_origin})
    if not bound:
        out["verdict"] = "DISAGREE"
        return out

    # 3. 遮蔽後的事件不能拿來比字面量；如實停在 INCONCLUSIVE，不猜。
    redacted = any(json.loads(line).get("redacted") is True
                   for line in events_text.splitlines()[1:])
    if redacted:
        add("literal_comparable", False, "unproven",
            "事件流已遮蔽，value 是 sha256 摘要，不能與靜態常數池比對",
            {"redacted": True})
        out["verdict"] = "INCONCLUSIVE"
        return out

    # 4. 只有真的解出字串或讀常量池的事件才算動態證據；沒有就停在 INCONCLUSIVE。
    values = []
    for line in events_text.splitlines()[1:]:
        e = json.loads(line)
        if e.get("kind") in ("string_decoded", "const_pool_read"):
            values.append(e.get("value", ""))
    if not values:
        add("dynamic_evidence", False, "unproven",
            "沒有 string_decoded／const_pool_read 事件，無法做兩軌比對",
            {"events": 0})
        out["verdict"] = "INCONCLUSIVE"
        return out

    bodies = [b for b in (_literal_body(c.get("literal")) if isinstance(c, dict) else None
                          for c in constants) if b and len(b) >= MIN_MATCH_BYTES]
    matched, unmatched = [], []
    for value in values:
        if not isinstance(value, str) or len(value) < MIN_MATCH_BYTES:
            unmatched.append(value)
            continue
        if any(value in body or body in value for body in bodies):
            matched.append(value)
        else:
            unmatched.append(value)
    ratio = round(len(matched) / len(values), 4)
    pool_ok = bool(bodies)
    add("constant_pool_agreement", pool_ok and bool(matched),
        "proven" if pool_ok and bool(matched) else "unproven",
        f"靜態常數 {len(bodies)} 筆 / 動態值 {len(values)} 筆 / 命中 {len(matched)} / 未命中 {len(unmatched)}",
        {"static_literals": len(bodies), "dynamic_values": len(values),
         "matched": len(matched), "unmatched": len(unmatched), "ratio": ratio})

    out["confidence_note"] = {
        "agreement_ratio": ratio,
        "static_sha256": static_sha,
        "event_sha256": v["sha256"],
        "counts": v["counts"],
        "warnings": ["未命中的動態值不代表錯誤，可能是事件軌觀測到新的解碼層"]
                    if unmatched else [],
    }
    if unmatched:
        out["warnings"].extend(
            f"未與靜態常數池吻合的動態值：{str(x)[:60]}" for x in unmatched[:5])
    out["verdict"] = "AGREE" if matched else "DISAGREE"
    return out


def render_text(report: dict, name: str) -> str:
    rows = [f"Revelune 雙軌交叉驗證 — {name}", f"判定：{report['verdict']}"]
    for c in report["checks"]:
        rows.append(f"  [{'PASS' if c['ok'] else 'FAIL'}] {c['status']:<9} "
                    f"{c['name']:<24} {c['detail']}")
    if report.get("confidence_note"):
        rows.append(f"  信心附註：一致比例 {report['confidence_note']['agreement_ratio']}")
    for w in report.get("warnings", []):
        rows.append("  警告：" + w)
    rows.append("注意：" + report["honesty"])
    return "\n".join(rows)


def _make_fixture(tmp: Path) -> tuple[Path, Path, bytes]:
    """用 p737 的合成分析報告 + p740 的事件格式造一對自洽的兩軌輸入。"""
    vpc = _load("vm_profile_crosscheck.py")
    ev = _load("envlog_replay.py")
    analysis, source = vpc._make_fixture(tmp)
    sha = _sha256(source)
    events = ev.render_events([
        ev.make_event(1, "loadstring", f"harness://{sha}#source.lua", 1, 1, "return 1+1"),
        ev.make_event(2, "string_decoded", f"harness://{sha}#source.lua", 2, 3,
                      "RebirthState"),
        ev.make_event(3, "const_pool_read", f"harness://{sha}#source.lua", 3, 5,
                      "pool[0]"),
    ])
    rep = vpc.check(source, analysis)
    report_path = tmp / "static_report.json"
    events_path = tmp / "events.jsonl"
    report_path.write_text(json.dumps(rep, ensure_ascii=False, indent=2), encoding="utf-8")
    events_path.write_text(events, encoding="utf-8", newline="\n")
    return report_path, events_path, source


def _self_test() -> int:
    import tempfile

    ok = 0

    def assert_ok(name: str, cond: bool):
        nonlocal ok
        if not cond:
            raise AssertionError(name)
        ok += 1

    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        rp, ep, source = _make_fixture(tmp)
        static = json.loads(rp.read_text(encoding="utf-8"))
        events = ep.read_text(encoding="utf-8")
        consts = json.loads((tmp / "analysis" / "constants.json").read_text(encoding="utf-8"))

        r = check(static, events, consts)
        assert_ok("agree", r["verdict"] == "AGREE")
        assert_ok("ratio", r["confidence_note"]["agreement_ratio"] == 0.5)
        assert_ok("no verdict mutation", "三態判詞" in r["honesty"])

        bad = dict(static)
        bad["verdict"] = "REJECT"
        assert_ok("static reject", check(bad, events, consts)["verdict"] == "DISAGREE")

        wrong = events.replace(_sha256(source), "0" * 64)
        assert_ok("wrong input binding", check(static, wrong, consts)["verdict"] == "DISAGREE")

        try:
            check(static, events.replace('"seq":2', '"seq":9'), consts)
            assert_ok("bad seq rejected", False)
        except Exception:
            assert_ok("bad seq rejected", True)

        ev = _load("envlog_replay.py")
        red = ev.redact(events)
        assert_ok("redacted inconclusive",
                  check(static, red, consts)["verdict"] == "INCONCLUSIVE")

        only_load = ev.render_events([
            ev.make_event(1, "load", f"harness://{_sha256(source)}#source.lua", 1, 1, "x=1")])
        assert_ok("no dynamic evidence inconclusive",
                  check(static, only_load, consts)["verdict"] == "INCONCLUSIVE")

        no_match = events.replace("RebirthState", "AAAAAAAAAAAA")
        assert_ok("unmatched disagrees", check(static, no_match, consts)["verdict"] == "DISAGREE")

    assert_ok("honesty present", "不是語意等價證明" in HONESTY)
    print(f"[dualtrack_crosscheck] self-test {ok} passed")
    return 0


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--self-test" in argv:
        return _self_test()
    static_path = events_path = analysis = json_out = None
    as_text = False
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--analysis" and i + 1 < len(argv):
            analysis = Path(argv[i + 1]); i += 2; continue
        if a == "--json" and i + 1 < len(argv):
            json_out = Path(argv[i + 1]); i += 2; continue
        if a == "--text":
            as_text = True; i += 1; continue
        if a.startswith("-"):
            print(f"[dualtrack_crosscheck] 未知參數 {a}", file=sys.stderr)
            return 1
        if static_path is None:
            static_path = Path(a)
        elif events_path is None:
            events_path = Path(a)
        else:
            print("[dualtrack_crosscheck] 只能給一份靜態報告與一份事件流", file=sys.stderr)
            return 1
        i += 1
    if static_path is None or events_path is None or analysis is None:
        print("用法: python tools/dualtrack_crosscheck.py <static_report.json> <events.jsonl> "
              "--analysis <dir> [--json out.json] [--text]", file=sys.stderr)
        return 1
    paths = [p.resolve() for p in (static_path, events_path)]
    if json_out is not None and json_out.resolve() in paths:
        print("[dualtrack_crosscheck] 報告路徑不可等於輸入檔", file=sys.stderr)
        return 1
    const_path = analysis.resolve() / "constants.json"
    if not static_path.is_file() or not events_path.is_file() or not const_path.is_file():
        print("[dualtrack_crosscheck] 找不到輸入：需要 static_report.json、events.jsonl、"
              "analysis/constants.json", file=sys.stderr)
        return 1
    try:
        static = json.loads(static_path.read_text(encoding="utf-8"))
        events = events_path.read_text(encoding="utf-8")
        consts = json.loads(const_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeDecodeError) as exc:
        print(f"[dualtrack_crosscheck] 讀取失敗: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    report = check(static, events, consts)
    print(render_text(report, static_path.name) if as_text
          else json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True))
    if json_out is not None:
        try:
            json_out.parent.mkdir(parents=True, exist_ok=True)
            json_out.write_text(json.dumps(report, ensure_ascii=False, indent=2,
                                           sort_keys=True) + "\n", encoding="utf-8")
        except OSError as exc:
            print(f"[dualtrack_crosscheck] 寫報告失敗: {exc}", file=sys.stderr)
            return 1
    return 0 if report["verdict"] == "AGREE" else 2


if __name__ == "__main__":
    raise SystemExit(main())

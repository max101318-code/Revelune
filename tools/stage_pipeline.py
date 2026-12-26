# -*- coding: utf-8 -*-
r"""tools/stage_pipeline.py — 自動化五階段統一收口管線（p770）。

把先前各自落地的五個階段串成一條可重複、可重查的端到端管線：
  1. 階段一：`tools/stage1_acceptance.py` — 真實 MoonVeil 1.2.2 樣本 341/370
     有界收斂與驗收閘（其餘 29 處靜態證明不可安全折）。
  2. 階段二：`tools/envlog_trace_hook.py`＋`tools/dualtrack_crosscheck.py` —
     受控合成夾具動態追蹤事件流（六種 kind）＋雙軌交叉驗證。
  3. 階段三：`tools/ir_printer.py`＋`tools/ir_passes.py` — IR↔Lua 往返閘與
     窄域常數摺疊 Pass 的 CONSERVED/UNPROVEN 閉環。
  4. 階段四：`tools/concolic_explore.py`＋`tools/auto_pattern_mine.py` —
     受控合成夾具多輪 Concolic 探索與差分對照模式遷移。
  5. 階段五：`tools/worker_pool.py` — 白名單自檢並行調度彙總。

安全邊界（寫死，fail-closed，不是靠自覺）：
  * 所有執行都走各階段既有白名單：只跑專案自帶無害合成夾具（階段二、四）或
    唯讀靜態分析（階段一、三）；不執行不明樣本、不碰 sample/、不開網路、
    不改寫輸入、不改 runtime/envlog.luau。
  * 階段一需 node、階段三需 bin/luau-ast.exe；缺少時該階段如實標 SKIPPED，
    不冒充通過。
  * 輸出 FULL/PARTIAL/UNRESOLVED 三態判詞一個字都不碰；CONSERVED/UNPROVEN、
    事件流與模式清單都只是信心附註，不是語意等價證明，也不宣稱真實腳本已還原。

用法：
  python tools/stage_pipeline.py --self-test
  python tools/stage_pipeline.py --discover
  python tools/stage_pipeline.py --run [--json <report.json>] [--text]
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import sys
from pathlib import Path

TOOL_VERSION = "1.0"
PIPELINE_SCHEMA = "revelune.stage-pipeline/1"
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent

STAGES = (
    (1, "有界常量傳播與 XOR 解碼（astclean）"),
    (2, "受控動態追蹤 hook＋雙軌交叉驗證"),
    (3, "IR 核心／Pass／方言語法閘"),
    (4, "Concolic 路徑探索＋Auto-Pattern Mining"),
    (5, "受控 Worker Pool＋本地回環儀表板"),
)

HONESTY = (
    "本管線只把五個階段各自已落地、白名單內的自檢與受控合成夾具執行串成一條"
    "可重查的端到端流程：階段一、三為唯讀靜態分析，階段二、四只跑專案自帶無害"
    "合成夾具，階段五只並行調度白名單自檢。不執行不明樣本、不碰 sample/、不開"
    "網路、不改寫輸入、不改 runtime/envlog.luau。結果只是各階段在受控環境下的"
    "實際通過與否，不是語意等價證明、不宣稱任何真實腳本已被還原，也不改 "
    "FULL/PARTIAL/UNRESOLVED 三態判詞。"
)

_STAGE_NAMES = dict(STAGES)


def _load(name: str):
    path = HERE / name
    spec = importlib.util.spec_from_file_location("_stage_pipeline_" + path.stem, str(path))
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    return mod


def _row(sid: int, status: str, evidence: dict) -> dict:
    return {"id": sid, "name": _STAGE_NAMES[sid], "status": status, "evidence": evidence}


# ---------------------------------------------------------------- stage 1

def _stage1() -> dict:
    try:
        sa = _load("stage1_acceptance.py")
    except Exception as exc:  # noqa: BLE001 - 載入失敗如實記 FAIL
        return _row(1, "FAIL", {"error": f"{type(exc).__name__}: {exc}"[:240]})
    try:
        data = sa.run_probe(sa.find_node())
    except Exception as exc:  # noqa: BLE001 - 缺 node 時如實 SKIPPED
        return _row(1, "SKIPPED", {"error": f"{type(exc).__name__}: {exc}"[:240]})
    fails = sa.evaluate(data)
    ok = not fails
    return _row(1, "DONE" if ok else "FAIL", {
        "verdict": "PASS" if ok else "FAIL",
        "safe_ceiling": f"{sa.EXPECTED_SAFE_FOLDS}/{sa.EXPECTED_TOTAL}",
        "residuals": sa.EXPECTED_RESIDUALS,
        "clean_text_md5": data.get("clean_text_md5"),
        "sample_bytes": data.get("sample_bytes"),
        "fails": fails[:5],
    })


# ---------------------------------------------------------------- stage 2

def _stage2() -> dict:
    try:
        th = _load("envlog_trace_hook.py")
    except Exception as exc:  # noqa: BLE001
        return _row(2, "FAIL", {"error": f"{type(exc).__name__}: {exc}"[:240]})
    fixtures = sorted(th.FIXTURE_DIR.glob("*.luau"))
    if not fixtures:
        return _row(2, "SKIPPED", {"error": "no synthetic trace fixtures"})
    runs: list[dict] = []
    all_ok = True
    kinds: set[str] = set()
    for fx in fixtures:
        try:
            r = th.trace(fx)
        except Exception as exc:  # noqa: BLE001
            all_ok = False
            runs.append({"fixture": fx.name, "ok": False, "error": str(exc)[:160]})
            continue
        ok = bool(r["ok"]) and int(r["report"].get("events", 0)) > 0
        all_ok = all_ok and ok
        for k, v in (r["report"].get("counts") or {}).items():
            if v:
                kinds.add(k)
        runs.append({"fixture": fx.name, "ok": ok,
                     "events": int(r["report"].get("events", 0)),
                     "origin": r["origin"]})
    xc_verdict = None
    try:
        r0 = th.trace(fixtures[0])
        pool = th._constants_pool(["print", "return 40 + 2", "return 'ok'"])
        v = th.crosscheck(r0["events_jsonl"], th._static_report_for(r0["origin"]), pool)
        xc_verdict = v.get("verdict")
    except Exception as exc:  # noqa: BLE001
        xc_verdict = f"ERROR: {type(exc).__name__}"
    ok = all_ok and xc_verdict == "AGREE" and len(kinds) == 6
    return _row(2, "DONE" if ok else "FAIL", {
        "fixtures": runs,
        "kinds_observed": sorted(kinds),
        "crosscheck_verdict": xc_verdict,
    })


# ---------------------------------------------------------------- stage 3

def _stage3() -> dict:
    try:
        ip = _load("ir_printer.py")
        ipa = _load("ir_passes.py")
    except Exception as exc:  # noqa: BLE001
        return _row(3, "FAIL", {"error": f"{type(exc).__name__}: {exc}"[:240]})
    rt: dict[str, str] = {}
    rt_ok = 0
    try:
        srcs = ip.sample_sources()
    except Exception as exc:  # noqa: BLE001
        return _row(3, "FAIL", {"error": f"{type(exc).__name__}: {exc}"[:240]})
    for name, src in sorted(srcs.items()):
        try:
            r = ip.check_roundtrip(src)
            rt[name] = r["verdict"]
            if r["verdict"] == "CONSERVED":
                rt_ok += 1
        except Exception as exc:  # noqa: BLE001
            rt[name] = "ERROR: " + type(exc).__name__
    folds: dict[str, str] = {}
    f_ok = 0
    fold_total = 0
    fs = ipa.sample_sources()
    for name, src in sorted(fs.items()):
        try:
            r = ipa.verify_fold(src)
            folds[name] = r["verdict"]
            if r["verdict"] == "CONSERVED":
                f_ok += 1
                fold_total += int(r.get("fold_count") or 0)
        except Exception as exc:  # noqa: BLE001
            folds[name] = "ERROR: " + type(exc).__name__
    ok = rt_ok == len(srcs) and f_ok >= 1
    return _row(3, "DONE" if ok else "FAIL", {
        "printer_roundtrip_conserved": f"{rt_ok}/{len(srcs)}",
        "printer_verdicts": rt,
        "fold_conserved": f"{f_ok}/{len(fs)}",
        "fold_sites_total": fold_total,
        "fold_verdicts": folds,
    })


# ---------------------------------------------------------------- stage 4

def _stage4() -> dict:
    try:
        ce = _load("concolic_explore.py")
        apm = _load("auto_pattern_mine.py")
    except Exception as exc:  # noqa: BLE001
        return _row(4, "FAIL", {"error": f"{type(exc).__name__}: {exc}"[:240]})
    fixtures = sorted(ce.FIXTURE_DIR.glob("*.luau"))
    rounds: list[dict] = []
    rounds_all_ok = len(fixtures) > 0
    for fx in fixtures:
        try:
            r = ce.explore(fx)
            good = r["rounds_total"] > 1 and r["rounds_ok"] == r["rounds_total"]
            rounds_all_ok = rounds_all_ok and good
            rounds.append({"fixture": fx.name, "rounds": r["rounds_total"],
                           "rounds_ok": r["rounds_ok"],
                           "unlocked": len(r["unlocked_by_injection"]),
                           "origin": r["origin"]})
        except Exception as exc:  # noqa: BLE001
            rounds_all_ok = False
            rounds.append({"fixture": fx.name, "error": str(exc)[:160]})
    mine_ok = False
    mine_ev: dict = {}
    try:
        rep = apm.mine()
        conf = [e for e in rep["confirmed_patterns"] if e.get("cross_fixture_confirmed")]
        crosschecks = rep["crosschecks"]
        struct_ok = [c for c in crosschecks
                     if c["structural_matched"] == c["structural_total"]
                     and c["structural_total"] >= 3]
        exact_none = [c for c in crosschecks if c["exact_value_matched"] == 0]
        mine_ok = (len(conf) >= 3 and len(struct_ok) >= 2
                   and len(exact_none) == len(crosschecks) and len(crosschecks) >= 2)
        mine_ev = {
            "confirmed_structural": len(conf),
            "env_keys": sorted(e["env_key"] for e in conf),
            "crosschecks": len(crosschecks),
            "structural_all_transfer": len(struct_ok),
            "exact_none_transfer": len(exact_none),
            "origin": rep["origin"],
        }
    except Exception as exc:  # noqa: BLE001
        mine_ev = {"error": f"{type(exc).__name__}: {exc}"[:200]}
    ok = rounds_all_ok and mine_ok
    return _row(4, "DONE" if ok else "FAIL", {
        "fixtures": rounds,
        "pattern_mining": mine_ev,
    })


# ---------------------------------------------------------------- stage 5

def _stage5() -> dict:
    try:
        wp = _load("worker_pool.py")
        rep = wp.run_pool()
    except Exception as exc:  # noqa: BLE001
        return _row(5, "FAIL", {"error": f"{type(exc).__name__}: {exc}"[:240]})
    ok = rep["tasks_total"] > 0 and rep["tasks_passed"] == rep["tasks_total"]
    return _row(5, "DONE" if ok else "FAIL", {
        "tasks_passed": rep["tasks_passed"],
        "tasks_total": rep["tasks_total"],
        "tasks": [r["name"] for r in rep["results"]],
        "origin": rep["origin"],
    })


_STAGE_FNS = {1: _stage1, 2: _stage2, 3: _stage3, 4: _stage4, 5: _stage5}


# ---------------------------------------------------------------- run / render

def run() -> dict:
    """依序跑五個階段，回可重查、origin 綁定的報告。"""
    rows = [_STAGE_FNS[sid]() for sid in (1, 2, 3, 4, 5)]
    body = {
        "schema": PIPELINE_SCHEMA,
        "tool": "tools/stage_pipeline.py",
        "version": TOOL_VERSION,
        "stages_total": len(rows),
        "stages_done": sum(1 for r in rows if r["status"] == "DONE"),
        "all_done": all(r["status"] == "DONE" for r in rows),
        "stages": rows,
        "honesty": HONESTY,
    }
    canon = json.dumps(body, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    body["origin"] = "pipeline://" + hashlib.sha256(canon.encode("utf-8")).hexdigest()
    return body


def render_text(report: dict) -> str:
    out = [
        "Revelune 自動化五階段統一管線 — %d/%d DONE" % (
            report["stages_done"], report["stages_total"]),
        "origin: " + report["origin"],
        "",
    ]
    for r in report["stages"]:
        out.append("[%s] 階段%d %s" % (r["status"], r["id"], r["name"]))
        ev = r.get("evidence") or {}
        if r["id"] == 1 and "safe_ceiling" in ev:
            out.append("    safe_ceiling=%s residuals=%s clean_md5=%s" % (
                ev["safe_ceiling"], ev.get("residuals"), ev.get("clean_text_md5")))
        elif r["id"] == 2:
            out.append("    fixtures=%d kinds=%s crosscheck=%s" % (
                len(ev.get("fixtures", [])), ",".join(ev.get("kinds_observed", [])),
                ev.get("crosscheck_verdict")))
        elif r["id"] == 3:
            out.append("    printer=%s fold=%s fold_sites=%s" % (
                ev.get("printer_roundtrip_conserved"), ev.get("fold_conserved"),
                ev.get("fold_sites_total")))
        elif r["id"] == 4:
            pm = ev.get("pattern_mining", {})
            out.append("    confirmed_structural=%s env_keys=%s exact_none=%s" % (
                pm.get("confirmed_structural"), ",".join(pm.get("env_keys", [])),
                pm.get("exact_none_transfer")))
        elif r["id"] == 5:
            out.append("    tasks=%s/%s" % (ev.get("tasks_passed"), ev.get("tasks_total")))
        if "error" in ev:
            out.append("    error=" + str(ev["error"])[:160])
    out.append("")
    out.append("注意：" + report["honesty"])
    return "\n".join(out)


# ---------------------------------------------------------------- self-test

def self_test() -> int:
    cases: list[tuple[str, bool]] = []

    def check(name: str, cond: bool) -> None:
        cases.append((name, bool(cond)))

    check("五個階段定義齊全", [s[0] for s in STAGES] == [1, 2, 3, 4, 5])
    check("自帶誠實宣告", "不是語意等價證明" in HONESTY
          and "不改 FULL/PARTIAL/UNRESOLVED 三態判詞" in HONESTY
          and "不執行不明樣本" in HONESTY)

    rep = run()
    check("五階段全部 DONE", rep["all_done"] and rep["stages_done"] == rep["stages_total"] == 5)
    check("origin 綁定報告 sha256",
          rep["origin"].startswith("pipeline://") and len(rep["origin"]) == len("pipeline://") + 64)
    check("不碰三態判詞", not any(w in json.dumps(rep, ensure_ascii=False)
                                for w in ("FULLY_RESOLVED", "PARTIALLY_RESOLVED")))
    by_id = {r["id"]: r for r in rep["stages"]}
    check("階段一 341/370 驗收", by_id[1]["evidence"].get("safe_ceiling") == "341/370"
          and by_id[1]["evidence"].get("residuals") == 29)
    check("階段二六種事件＋雙軌 AGREE",
          len(by_id[2]["evidence"].get("kinds_observed", [])) == 6
          and by_id[2]["evidence"].get("crosscheck_verdict") == "AGREE")
    check("階段三往返閘全 CONSERVED",
          by_id[3]["evidence"].get("printer_roundtrip_conserved") == "3/3")
    check("階段四結構模式 3/3 遷移、具體值 0 遷移",
          by_id[4]["evidence"].get("pattern_mining", {}).get("confirmed_structural", 0) >= 3
          and by_id[4]["evidence"].get("pattern_mining", {}).get("exact_none_transfer", -1)
          == by_id[4]["evidence"].get("pattern_mining", {}).get("crosschecks", -2))
    ev5 = by_id[5]["evidence"]
    check("階段五全部白名單任務通過",
          ev5.get("tasks_total", 0) > 0 and ev5.get("tasks_passed") == ev5.get("tasks_total"))
    check("階段五任務數在界內", 4 <= int(ev5.get("tasks_total", 0)) <= 8)

    ok = 0
    for name, passed in cases:
        print(("ok  " if passed else "FAIL ") + name)
        ok += int(passed)
    print("# [stage_pipeline] self-test %d/%d %s" % (
        ok, len(cases), "passed" if ok == len(cases) else "FAILED"))
    return 0 if ok == len(cases) else 1


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if "--self-test" in args:
        return self_test()
    if "--discover" in args:
        print(json.dumps({
            "tool": "tools/stage_pipeline.py",
            "version": TOOL_VERSION,
            "schema": PIPELINE_SCHEMA,
            "stages": [{"id": i, "name": n} for i, n in STAGES],
            "honesty": HONESTY,
        }, ensure_ascii=False, indent=2, sort_keys=True))
        return 0
    if "--run" in args:
        rep = run()
        j = args.index("--json") if "--json" in args else -1
        if j >= 0 and j + 1 < len(args):
            Path(args[j + 1]).write_text(
                json.dumps(rep, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
                encoding="utf-8")
        if "--text" in args or j < 0:
            print(render_text(rep))
        return 0 if rep["all_done"] else 1
    print("[stage_pipeline] 用法：python tools/stage_pipeline.py --self-test | --discover | "
          "--run [--json <report.json>] [--text]")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

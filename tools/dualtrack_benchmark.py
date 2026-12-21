# -*- coding: utf-8 -*-
"""雙軌交叉驗證的可重複基準語料流程（p743，階段二最後一刀）。

`stage2_dualtrack_design.md` 的「下一刀」要求：把 `dualtrack_crosscheck` 接到
可重複的基準語料，用合成／預錄事件產生兩軌輸入，量出**一致比例**與**未解析區段數**，
做為日後信心附註的來源；沙盒加固未完成前仍不執行真樣本。

本工具就是那條流程：

  * 讀一份 manifest（案例食譜清單）。每案是 `synthetic`（用既有夾具生成器合成兩軌）
    或 `prerecorded`（從一個目錄讀已錄好的 static_report.json／events.jsonl／
    constants.json）。**預錄事件也是當成位元組讀，不執行、不重演 Lua**。
  * 逐案呼叫 `dualtrack_crosscheck.check()`，記下 verdict 與 confidence_note。
  * 聚合成 agreement_ratio／conclusive_ratio／unresolved_segments，寫成 JSON 報告。

誠實邊界（寫死在 HONESTY，不準拿掉）：

  * 這是「橋接器在合成／預錄資料上是否自洽」的量測，不是語意等價證明，
    也不是真樣本還原率；`AGREE` 只表示兩軌在常數池層面吻合。
  * 判詞 `AGREE`／`DISAGREE`／`INCONCLUSIVE` 只進信心附註，
    不改 `FULL`／`PARTIAL`／`UNRESOLVED` 三態。
  * 不執行 Lua、不上網、不改寫任何輸入檔；案例的輸出報告一律寫到指定 `--out`。

用法：
  python tools/dualtrack_benchmark.py --self-test
  python tools/dualtrack_benchmark.py --manifest cases.json --out report.json [--text]
  python tools/dualtrack_benchmark.py --builtin --out report.json [--text]

`--builtin` 用內建的八案基準（一個自洽、七種失敗/未解析形狀），
不需要任何外部檔案，適合 CI 與每日重跑。
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import sys
import tempfile
from pathlib import Path

TOOL_VERSION = "1.0"

HONESTY = (
    "本工具量的是雙軌橋接器在合成／預錄資料上的自洽比例，不是語意等價證明，"
    "也不是真樣本還原率；AGREE 只表示兩軌在常數池層面吻合。"
    "判定只進信心附註，不改 FULL/PARTIAL/UNRESOLVED 三態判詞。"
    "本工具不執行 Lua、不上網、不改寫任何輸入檔。"
)

# 內建八案：一案自洽，七案覆蓋 check() 的每條 fail-closed 路徑。
BUILTIN_CASES: list[dict] = [
    {"name": "agree_basic", "scenario": "agree"},
    {"name": "static_reject", "scenario": "static_reject"},
    {"name": "wrong_binding", "scenario": "wrong_binding"},
    {"name": "non_harness_origin", "scenario": "non_harness_origin"},
    {"name": "bad_seq", "scenario": "bad_seq"},
    {"name": "redacted", "scenario": "redacted"},
    {"name": "no_dynamic_evidence", "scenario": "no_dynamic_evidence"},
    {"name": "unmatched_literal", "scenario": "unmatched_literal"},
]

SCENARIOS = {c["scenario"] for c in BUILTIN_CASES}


def _load(name: str) -> object:
    path = Path(__file__).resolve().with_name(name)
    spec = importlib.util.spec_from_file_location("_" + name.replace(".", "_"), path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _synthetic_track(tmp: Path, scenario: str) -> tuple[dict, str, list[dict]]:
    """用既有夾具生成器造一對兩軌輸入；scenario 決定如何破壞其中一軌。"""
    dt = _load("dualtrack_crosscheck.py")
    ev = _load("envlog_replay.py")
    d = tmp / "work"
    d.mkdir(parents=True, exist_ok=True)
    rp, ep, source = dt._make_fixture(d)
    static = json.loads(rp.read_text(encoding="utf-8"))
    events = ep.read_text(encoding="utf-8")
    consts = json.loads((d / "analysis" / "constants.json").read_text(encoding="utf-8"))
    sha = _sha256(source)

    if scenario == "agree":
        pass
    elif scenario == "static_reject":
        static = dict(static)
        static["verdict"] = "REJECT"
    elif scenario == "wrong_binding":
        events = events.replace(sha, "0" * 64)
    elif scenario == "non_harness_origin":
        events = events.replace(f"harness://{sha}#source.lua", "source.lua")
    elif scenario == "bad_seq":
        events = events.replace('"seq":2', '"seq":9')
    elif scenario == "redacted":
        events = ev.redact(events)
    elif scenario == "no_dynamic_evidence":
        events = ev.render_events([
            ev.make_event(1, "load", f"harness://{sha}#source.lua", 1, 1, "x=1")])
    elif scenario == "unmatched_literal":
        events = events.replace("RebirthState", "AAAAAAAAAAAA")
    else:
        raise ValueError(f"未知情境 {scenario}")
    return static, events, consts


def _prerecorded_track(base: Path) -> tuple[dict, str, list[dict]]:
    """從一個目錄讀已錄好的兩軌；只當位元組讀，不執行。"""
    want = ["static_report.json", "events.jsonl", "constants.json"]
    paths = [base / n for n in want]
    missing = [n for n, p in zip(want, paths) if not p.is_file()]
    if missing:
        raise FileNotFoundError(f"預錄案例缺檔: {missing}")
    static = json.loads(paths[0].read_text(encoding="utf-8"))
    events = paths[1].read_text(encoding="utf-8")
    consts = json.loads(paths[2].read_text(encoding="utf-8"))
    return static, events, consts


def _unresolved_for(result: dict) -> int:
    """未解析區段數：INCONCLUSIVE 記 1，加上常數池未命中的動態值數。"""
    unresolved = 1 if result.get("verdict") == "INCONCLUSIVE" else 0
    for check in result.get("checks", []):
        if check.get("name") == "constant_pool_agreement":
            unresolved += int((check.get("evidence") or {}).get("unmatched", 0))
    return unresolved


def run_manifest(cases: list[dict], manifest_dir: Path | None = None) -> dict:
    """跑完整份 manifest，回聚合報告。純函式（除了 tempdir 合成夾具）。"""
    dt = _load("dualtrack_crosscheck.py")
    results = []
    with tempfile.TemporaryDirectory(prefix="dualtrack_bench_") as td:
        tmp = Path(td)
        for idx, case in enumerate(cases):
            name = case.get("name")
            kind = case.get("kind", "synthetic")
            if not isinstance(name, str) or not name:
                raise ValueError(f"第 {idx + 1} 案缺 name")
            if kind == "synthetic":
                scenario = case.get("scenario")
                if scenario not in SCENARIOS:
                    raise ValueError(f"案例 {name} 的情境不在內建集合: {scenario}")
                static, events, consts = _synthetic_track(tmp / f"case{idx}", scenario)
            elif kind == "prerecorded":
                rel = case.get("dir")
                if not isinstance(rel, str) or not rel:
                    raise ValueError(f"案例 {name} 缺 dir")
                base = Path(rel)
                if not base.is_absolute() and manifest_dir is not None:
                    base = manifest_dir / base
                static, events, consts = _prerecorded_track(base)
            else:
                raise ValueError(f"案例 {name} 的 kind 未知: {kind}")

            result = dt.check(static, events, consts)
            results.append({
                "name": name, "kind": kind,
                "verdict": result.get("verdict"),
                "unresolved_segments": _unresolved_for(result),
                "confidence_note": result.get("confidence_note"),
            })

    total = len(results)
    agree = sum(1 for r in results if r["verdict"] == "AGREE")
    disagree = sum(1 for r in results if r["verdict"] == "DISAGREE")
    inconclusive = sum(1 for r in results if r["verdict"] == "INCONCLUSIVE")
    conclusive = agree + disagree
    digest = _sha256(json.dumps(
        [{"name": r["name"], "verdict": r["verdict"]} for r in results],
        ensure_ascii=False, sort_keys=True).encode("utf-8"))

    return {
        "tool": "tools/dualtrack_benchmark.py", "version": TOOL_VERSION,
        "total": total,
        "counts": {"AGREE": agree, "DISAGREE": disagree, "INCONCLUSIVE": inconclusive},
        "agreement_ratio": round(agree / total, 4) if total else 0.0,
        "conclusive_ratio": round(conclusive / total, 4) if total else 0.0,
        "unresolved_segments": sum(r["unresolved_segments"] for r in results),
        "cases_digest": digest,
        "results": results,
        "honesty": HONESTY,
    }


def render_text(report: dict) -> str:
    c = report["counts"]
    rows = [
        "Revelune 雙軌基準語料流程",
        f"案例 {report['total']} 筆：AGREE {c['AGREE']} / "
        f"DISAGREE {c['DISAGREE']} / INCONCLUSIVE {c['INCONCLUSIVE']}",
        f"一致比例 agreement_ratio={report['agreement_ratio']} "
        f"（判得決的比例 conclusive_ratio={report['conclusive_ratio']}）",
        f"未解析區段 unresolved_segments={report['unresolved_segments']}",
        f"案例指紋 cases_digest={report['cases_digest'][:16]}",
    ]
    for r in report["results"]:
        rows.append(f"  [{r['verdict']:<12}] {r['name']:<22} "
                    f"未解析 {r['unresolved_segments']}")
    rows.append("注意：" + report["honesty"])
    return "\n".join(rows)


def _self_test() -> int:
    ok = 0

    def check(name: str, cond: bool):
        nonlocal ok
        if not cond:
            raise AssertionError(name)
        ok += 1

    r = run_manifest(BUILTIN_CASES)
    check("total 8", r["total"] == 8)
    check("one agree", r["counts"]["AGREE"] == 1)
    check("redacted inconclusive", r["counts"]["INCONCLUSIVE"] == 2)
    check("five disagree", r["counts"]["DISAGREE"] == 5)
    check("agreement ratio", r["agreement_ratio"] == 0.125)
    check("conclusive ratio", r["conclusive_ratio"] == 0.75)
    check("unresolved counted", r["unresolved_segments"] >= 2)
    check("digest stable", r["cases_digest"] == run_manifest(BUILTIN_CASES)["cases_digest"])
    check("honesty intact", "不是語意等價證明" in HONESTY)
    check("three-state untouched", "不改 FULL/PARTIAL/UNRESOLVED" in HONESTY)

    # 預錄案例：用合成的兩軌落到目錄再讀回，結果要與合成路徑一致。
    dt = _load("dualtrack_crosscheck.py")
    with tempfile.TemporaryDirectory(prefix="dualtrack_bench_pre_") as td:
        base = Path(td)
        rp, ep, source = dt._make_fixture(base)
        consts = json.loads((base / "analysis" / "constants.json").read_text(encoding="utf-8"))
        (base / "static_report.json").write_bytes(rp.read_bytes())
        (base / "events.jsonl").write_bytes(ep.read_bytes())
        (base / "constants.json").write_text(
            json.dumps(consts, ensure_ascii=False), encoding="utf-8")
        pr = run_manifest([{"name": "pre_agree", "kind": "prerecorded", "dir": "."}], base)
        check("prerecorded agree", pr["counts"]["AGREE"] == 1)
        try:
            run_manifest([{"name": "missing", "kind": "prerecorded", "dir": "nope"}], base)
            check("missing prerecorded rejected", False)
        except FileNotFoundError:
            check("missing prerecorded rejected", True)

    try:
        run_manifest([{"name": "bad", "scenario": "not_a_scenario"}])
        check("bad scenario rejected", False)
    except ValueError:
        check("bad scenario rejected", True)

    print(f"[dualtrack_benchmark] self-test {ok} passed")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="雙軌交叉驗證的可重複基準流程")
    grp = ap.add_mutually_exclusive_group(required=True)
    grp.add_argument("--builtin", action="store_true", help="用內建八案基準")
    grp.add_argument("--manifest", help="案例食譜 JSON 檔")
    grp.add_argument("--self-test", action="store_true", help="跑自測")
    ap.add_argument("--out", help="報告輸出 JSON（不可等於 manifest）")
    ap.add_argument("--text", action="store_true", help="印可讀文字而非 JSON")
    args = ap.parse_args(argv)

    if args.self_test:
        return _self_test()

    if args.builtin:
        cases = BUILTIN_CASES
        manifest_dir = None
    else:
        mp = Path(args.manifest).resolve()
        if not mp.is_file():
            print(f"[dualtrack_benchmark] 找不到 manifest: {mp}", file=sys.stderr)
            return 1
        try:
            loaded = json.loads(mp.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError, UnicodeDecodeError) as exc:
            print(f"[dualtrack_benchmark] manifest 讀取失敗: {type(exc).__name__}: {exc}",
                  file=sys.stderr)
            return 1
        if not isinstance(loaded, list):
            print("[dualtrack_benchmark] manifest 必須是案例陣列", file=sys.stderr)
            return 1
        cases = loaded
        manifest_dir = mp.parent

    if args.out:
        op = Path(args.out).resolve()
        if manifest_dir is not None and op == (manifest_dir / Path(args.manifest).name).resolve():
            print("[dualtrack_benchmark] 報告路徑不可等於 manifest", file=sys.stderr)
            return 1

    try:
        report = run_manifest(cases, manifest_dir)
    except (ValueError, FileNotFoundError, OSError, json.JSONDecodeError,
            UnicodeDecodeError) as exc:
        print(f"[dualtrack_benchmark] 執行失敗: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 2

    print(render_text(report) if args.text
          else json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True))
    if args.out:
        try:
            op.parent.mkdir(parents=True, exist_ok=True)
            op.write_text(json.dumps(report, ensure_ascii=False, indent=2,
                                     sort_keys=True) + "\n", encoding="utf-8")
        except OSError as exc:
            print(f"[dualtrack_benchmark] 寫報告失敗: {exc}", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

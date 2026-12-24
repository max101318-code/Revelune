# -*- coding: utf-8 -*-
r"""tools/auto_pattern_mine.py — 階段四第二刀：Auto-Pattern Mining 差分對照學習（p757）。

把第一刀 `tools/concolic_explore.py` 在多份受控合成夾具上跑出的多輪差分當作語料，
自動挖出兩類「環境守衛 → 解鎖」模式，並用差分對照驗證其可遷移性：

  * 具體值模式（exact_value）：`PlaceId=2753915549 ⇒ branch:placeid_whitelist,
    const:1`，字面值綁死在單一夾具上，預期**不可**遷移到別的夾具。
  * 結構模式（structural）：`env_key=PlaceId ⇒ 解鎖 {branch, const} 且兩者 value
    相同`，抽象掉字面值，跨夾具對照後由 ≥2 份夾具共同證實者標為
    `cross_fixture_confirmed`。

對照學習的關鍵不是背誦字面值，而是證明「哪些模式的結構可以從一份夾具遷移到另一份、
哪些不能」，因此同時輸出 exact_value_transfer（預期 0）與 structural_transfer（預期一致），
避免把死記硬背誤當成學會了規律。

安全邊界（寫死，fail-closed，不是靠自覺）：
  * 只接受 `tests/fixtures/synthetic_concolic/` 內、且首行帶
    `-- REVELUNE-SYNTHETIC-CONCOLIC-FIXTURE` 標記的夾具（複用第一刀的驗證）；
    拒絕執行不明樣本、不碰 `sample/`、不開網路、不改 `runtime/envlog.luau`。
  * 任何 Lua 執行都只經第一刀 `concolic_explore.explore()` → `core/sandbox.py::spawn`
    → `bin/luau.exe`，本工具自己不 spawn 任何行程跑 Lua。
  * 有界：夾具數上限 MAX_FIXTURES、每份輪次上限由第一刀 MAX_ROUNDS 保證。
  * origin.file 固定 `pattern://<語料sha256>#<mode>`，把模式綁回同一批輸入位元組。
  * 輸出 `FULL/PARTIAL/UNRESOLVED` 三態判詞一個字都不碰；模式清單只是信心附註，
    不是語意等價證明，也不宣稱任何真實腳本的模式已被自動還原。

用法：
  python tools/auto_pattern_mine.py --self-test
  python tools/auto_pattern_mine.py --discover
  python tools/auto_pattern_mine.py --run <fixture_or_dir> [--json <report.json>] [--text]
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import sys
from pathlib import Path

TOOL_VERSION = "1.0"
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
FIXTURE_DIR = ROOT / "tests" / "fixtures" / "synthetic_concolic"
MARKER = "-- REVELUNE-SYNTHETIC-CONCOLIC-FIXTURE"
MAX_FIXTURES = 8
MIN_FIXTURES_FOR_CROSSCHECK = 2

HONESTY = (
    "本工具只對專案自帶無害合成夾具的第一刀 Concolic 差分結果做模式挖掘與對照，"
    "拒絕執行不明樣本；挖出的具體值模式與結構模式只描述合成夾具在受控環境下的"
    "實際行為，不是語意等價證明、不宣稱任何真實腳本已被自動還原或反沙盒已被繞過，"
    "也不改 FULL/PARTIAL/UNRESOLVED 三態判詞。不開網路、不改寫輸入、不改 "
    "runtime/envlog.luau 或 runtime/envlog_trace_hook.luau。"
)


def _load(name: str) -> object:
    path = HERE / name
    spec = importlib.util.spec_from_file_location(path.stem, str(path))
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _validate_fixture(path: Path) -> bytes:
    """複用第一刀的 allowlist + 標記 + 大小驗證，杜絕目錄外或未標記的檔。"""
    ce = _load("concolic_explore.py")
    return ce._validate_fixture(path)


def _check_marker(path: Path) -> bool:
    """本工具自帶的合成標記復檢（縱深防禦，不只依賴第一刀）。"""
    first = path.read_bytes().split(b"\n", 1)[0].decode("utf-8", "replace").strip()
    return first.startswith(MARKER)


def _discover() -> list[Path]:
    if not FIXTURE_DIR.is_dir():
        return []
    return sorted(FIXTURE_DIR.glob("*.luau"))


def _resolve_inputs(target: Path | None) -> list[Path]:
    if target is None:
        items = _discover()
    elif target.is_dir():
        items = sorted(target.glob("*.luau"))
    else:
        items = [target]
    if not items:
        raise ValueError("no synthetic fixtures found")
    if len(items) > MAX_FIXTURES:
        raise ValueError(f"too many fixtures: {len(items)} > {MAX_FIXTURES}")
    # 每一份都先過 allowlist + 標記，任何一份不合法就整體拒絕（fail-closed）
    # 本工具自己再覆核一次合成標記（縱深防禦，不只依賴第一刀的驗證）
    for p in items:
        _validate_fixture(p)
        if not _check_marker(p):
            raise ValueError(f"缺少合成標記 {MARKER!r}：{p}")
    return items


def _frame_sig(frame: dict) -> tuple[str, str, str]:
    return (frame["kind"], frame["key"], frame["value"])


def _mine_one(report: dict) -> dict:
    """從一份第一刀報告的多輪差分裡，歸因出「注入守衛 → 解鎖」模式。"""
    baseline = {_frame_sig(f) for f in report["baseline_frames"]}
    exact: dict[tuple[str, str], set[tuple[str, str, str]]] = {}
    by_key: dict[str, set[tuple[str, str, str]]] = {}
    key_rounds: dict[str, int] = {}
    for r in report["round_detail"]:
        if r["rc"] != 0:
            continue
        inj = r["injections"]
        if not inj:
            continue
        delta = {_frame_sig(f) for f in r["frames"]} - baseline
        if not delta:
            continue
        for key, val in inj.items():
            exact.setdefault((key, val), set()).update(delta)
            by_key.setdefault(key, set()).update(delta)
            key_rounds[key] = key_rounds.get(key, 0) + 1

    # 結構指紋：每個守衛鍵解鎖的 kind 集合 + branch/const 是否共享 value
    structural: dict[str, dict] = {}
    for key, frames in sorted(by_key.items()):
        kinds = sorted({k for k, _, _ in frames})
        branch_vals = {v for k, _, v in frames if k == "branch" and v != "none"}
        const_vals = {v for k, _, v in frames if k == "const"}
        structural[key] = {
            "env_key": key,
            "unlock_kinds": kinds,
            "branch_const_shared_value": bool(branch_vals and const_vals and branch_vals == const_vals),
            "unlocked_count": len(frames),
            "rounds_hit": key_rounds.get(key, 0),
        }
    return {
        "fixture": report["fixture"],
        "origin": report["origin"],
        "exact": {f"{k}={v}": sorted(frames) for (k, v), frames in sorted(exact.items())},
        "structural": structural,
    }


def _transfer(train: dict, heldout: dict) -> dict:
    """差分對照：用 train 的模式去解釋 heldout 的解鎖，分別量具體值與結構可遷移性。"""
    exact_hits = 0
    exact_total = 0
    for sig, frames in heldout["exact"].items():
        exact_total += 1
        if sig in train["exact"] and set(train["exact"][sig]) == set(frames):
            exact_hits += 1
    struct_hits = 0
    struct_total = 0
    struct_detail = {}
    for key, shape in heldout["structural"].items():
        struct_total += 1
        ok = (key in train["structural"]
              and train["structural"][key]["unlock_kinds"] == shape["unlock_kinds"]
              and train["structural"][key]["branch_const_shared_value"] == shape["branch_const_shared_value"])
        if ok:
            struct_hits += 1
        struct_detail[key] = "MATCH" if ok else "NO_MATCH"
    return {
        "train_fixture": train["fixture"],
        "heldout_fixture": heldout["fixture"],
        "exact_value_transfer": f"{exact_hits}/{exact_total}",
        "exact_value_matched": exact_hits,
        "exact_value_total": exact_total,
        "structural_transfer": f"{struct_hits}/{struct_total}",
        "structural_matched": struct_hits,
        "structural_total": struct_total,
        "structural_detail": struct_detail,
    }


def mine(target: Path | None = None) -> dict:
    """對 allowlist 夾具跑第一刀並做差分對照學習，回完整報告。"""
    ce = _load("concolic_explore.py")
    items = _resolve_inputs(target)
    corpus_hash = _sha256(b"".join(_validate_fixture(p) for p in items))
    origin = f"pattern://{corpus_hash}#auto_pattern_mine"

    reports = [ce.explore(p) for p in items]
    per_fixture = [_mine_one(r) for r in reports]

    # 交叉證實的結構模式：在 ≥2 份夾具上出現完全相同的 {env_key, unlock_kinds, shared_value}
    confirmed: dict[str, dict] = {}
    for m in per_fixture:
        for key, shape in m["structural"].items():
            sig = (key, tuple(shape["unlock_kinds"]), shape["branch_const_shared_value"])
            entry = confirmed.setdefault(sig, {
                "env_key": key,
                "unlock_kinds": list(shape["unlock_kinds"]),
                "branch_const_shared_value": shape["branch_const_shared_value"],
                "support_fixtures": [],
            })
            if m["fixture"] not in entry["support_fixtures"]:
                entry["support_fixtures"].append(m["fixture"])
    confirmed_list = sorted(
        (dict(e, cross_fixture_confirmed=len(e["support_fixtures"]) >= MIN_FIXTURES_FOR_CROSSCHECK)
         for e in confirmed.values()),
        key=lambda e: (e["env_key"], e["unlock_kinds"]),
    )

    crosschecks = []
    if len(per_fixture) >= MIN_FIXTURES_FOR_CROSSCHECK:
        for i in range(len(per_fixture)):
            for j in range(len(per_fixture)):
                if i != j:
                    crosschecks.append(_transfer(per_fixture[i], per_fixture[j]))

    return {
        "tool": "tools/auto_pattern_mine.py",
        "version": TOOL_VERSION,
        "origin": origin,
        "corpus_sha256": corpus_hash,
        "fixtures": [p.name for p in items],
        "fixture_origins": [r["origin"] for r in reports],
        "exact_value_patterns": {m["fixture"]: m["exact"] for m in per_fixture},
        "structural_patterns": {m["fixture"]: m["structural"] for m in per_fixture},
        "confirmed_patterns": confirmed_list,
        "crosschecks": crosschecks,
        "honesty": HONESTY,
    }


def render_text(report: dict) -> str:
    out = [
        f"Revelune 階段四 Auto-Pattern Mining 差分對照學習 — {len(report['fixtures'])} 份合成夾具",
        f"origin: {report['origin']}",
        f"語料: {', '.join(report['fixtures'])}",
        "",
        "交叉證實的結構模式（≥2 份夾具一致）:",
    ]
    conf = [e for e in report["confirmed_patterns"] if e["cross_fixture_confirmed"]]
    if not conf:
        out.append("  （無；需 ≥2 份夾具呈現相同守衛結構）")
    for e in conf:
        out.append(f"  env_key={e['env_key']} -> unlock_kinds={e['unlock_kinds']} "
                   f"shared_value={e['branch_const_shared_value']} "
                   f"support={','.join(e['support_fixtures'])}")
    out.append("")
    out.append("差分對照（train -> heldout）:")
    for c in report["crosschecks"]:
        out.append(f"  {c['train_fixture']} -> {c['heldout_fixture']}: "
                   f"具體值遷移 {c['exact_value_transfer']}、結構遷移 {c['structural_transfer']}")
    out.append("")
    out.append("注意：" + report["honesty"])
    return "\n".join(out)


def self_test() -> int:
    ce = _load("concolic_explore.py")
    cases: list[tuple[str, bool]] = []

    def check(name: str, cond: bool) -> None:
        cases.append((name, bool(cond)))

    items = _discover()
    check("至少兩份合成夾具", len(items) >= 2)
    check("皆在第一刀 allowlist 內", all(_validate_fixture(p) for p in items))
    check("不超過夾具上限", len(items) <= MAX_FIXTURES)

    rep = mine()
    check("origin 綁定語料 sha256", rep["origin"] == f"pattern://{rep['corpus_sha256']}#auto_pattern_mine")
    check("每個夾具 origin 皆為 concolic://", all(o.startswith("concolic://") for o in rep["fixture_origins"]))
    conf = [e for e in rep["confirmed_patterns"] if e["cross_fixture_confirmed"]]
    check("有交叉證實的結構模式", len(conf) >= 3)
    check("結構模式涵蓋 PlaceId/Name/UserId",
          {e["env_key"] for e in conf} >= {"PlaceId", "Name", "UserId"})
    check("交叉對照有結果", len(rep["crosschecks"]) >= 2)
    check("具體值模式不遷移（不把死記當學習）",
          all(c["exact_value_matched"] == 0 for c in rep["crosschecks"]))
    check("結構模式全數遷移",
          all(c["structural_matched"] == c["structural_total"] and c["structural_total"] >= 3
              for c in rep["crosschecks"]))
    check("自帶誠實宣告", "不是語意等價證明" in rep["honesty"])
    check("不碰三態判詞", not any(w in json.dumps(rep, ensure_ascii=False)
                                for w in ("FULLY_RESOLVED", "PARTIALLY_RESOLVED")))

    # fail-closed：拒絕目錄外 / 無標記
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        outside = Path(td) / "evil.luau"
        outside.write_text(f"{MARKER}\nprint('x')\n", encoding="utf-8")
        try:
            _resolve_inputs(outside)
            check("拒絕目錄外夾具", False)
        except ValueError:
            check("拒絕目錄外夾具", True)
        unmarked = FIXTURE_DIR / "_unmarked_probe.luau"
        try:
            unmarked.write_text("print('no marker')\n", encoding="utf-8")
            check("本工具 marker 復檢拒無標記", not _check_marker(unmarked))
            check("本工具 marker 復招收合格夾具", _check_marker(items[0]))
            try:
                _resolve_inputs(unmarked)
                check("拒絕無標記夾具", False)
            except ValueError:
                check("拒絕無標記夾具", True)
        finally:
            unmarked.unlink(missing_ok=True)

    for name, ok in cases:
        print(("ok  " if ok else "FAIL ") + name)
    print(f"# [auto_pattern_mine] self-test {sum(1 for _, ok in cases if ok)}/{len(cases)} "
          f"{'passed' if all(ok for _, ok in cases) else 'FAILED'}")
    return 0 if all(ok for _, ok in cases) else 1


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--self-test" in argv:
        return self_test()
    if "--discover" in argv:
        for p in _discover():
            print(p.name)
        return 0
    if "--run" in argv:
        i = argv.index("--run")
        if i + 1 >= len(argv):
            print("[auto_pattern_mine] --run 需要目標夾具或目錄")
            return 2
        target = Path(argv[i + 1])
        try:
            rep = mine(target)
        except ValueError as exc:
            print(f"[auto_pattern_mine] 拒絕：{exc}")
            return 2
        j = argv.index("--json") if "--json" in argv else -1
        if j >= 0 and j + 1 < len(argv):
            out = Path(argv[j + 1])
            if out.resolve() in {p.resolve() for p in _resolve_inputs(target)}:
                print("[auto_pattern_mine] 拒絕覆蓋輸入夾具")
                return 2
            out.write_text(json.dumps(rep, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if "--text" in argv or j < 0:
            print(render_text(rep))
        return 0
    print("[auto_pattern_mine] 用法：python tools/auto_pattern_mine.py "
          "--self-test | --discover | --run <fixture_or_dir> [--json <report.json>] [--text]")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

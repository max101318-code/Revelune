# -*- coding: utf-8 -*-
"""Luraph v15 性能對照表（p745）。

拿倉庫內同一批 sample 實際跑 `deob.js`，產生與對方 README 同欄位的表格：
樣本 / 大小 / 函數數量 / Revelune 時間 / 結果狀態 / 常數覆蓋率。

定義（不灌水）：
- 函數數量：最後一次 devirt 統計的 `functions`；若沒有 devirt 統計，則該欄為
  `AST:<n>`，表示輸入 AST 可解析的函數節點數，不冒充已提升函數數。
- 常數覆蓋率：`decoded live / 本輪累計新常數請求`。沒有請求時顯示 `—`。
  這是 lifter 向執行期字串池取回常數的比例，不是「還原正確率」。
- 結果狀態：直接讀交付檔頭三態，不把信心附註或 benchmark 層級改寫成更高狀態。

全程只跑本樹隨附樣本，不下載腳本、不改輸入、不上網。
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SAMPLES = [
    "Blox Fruit.lua",
    "+1 Speed Keyboard Escape.lua",
    "Grow A Garden 2 (1).lua",
    "Grow a Garden.lua",
    "9eccab05cff67267.lua",
    "5ae248d6527b5c01.lua",
]

STATUS_RE = re.compile(r"^-- Devirtualization status: (\w+)", re.M)
FUNCS_RE = re.compile(r"(\d+) functions|(\d+)\s*個函式")
REQ_RE = re.compile(r"(\d+) new constant requests|(\d+)\s*個新常數請求")
DECODED_RE = re.compile(r"\((\d+) decoded live\)")


def first_ints(pattern, text):
    out = []
    for m in pattern.finditer(text):
        for g in m.groups():
            if g is not None:
                out.append(int(g))
                break
    return out


def hsize(n: int) -> str:
    return f"{n / 1000:.0f} KB" if n < 1_000_000 else f"{n / 1_000_000:.2f} MB"


def htime(sec: float) -> str:
    if sec < 60:
        return f"{sec:.1f}s"
    return f"{int(sec // 60)}m {sec % 60:04.1f}s"


def ast_functions(path: Path) -> int | None:
    exe = ROOT / ("bin/luau-ast.exe" if sys.platform == "win32" else "bin/luau-ast")
    if not exe.is_file():
        return None
    try:
        r = subprocess.run([str(exe), str(path)], capture_output=True, timeout=120)
        if r.returncode != 0:
            return None
        data = json.loads(r.stdout.decode("latin-1"))
    except Exception:
        return None
    n = 0
    stack = [data.get("root")]
    while stack:
        cur = stack.pop()
        if isinstance(cur, dict):
            if cur.get("type") in ("AstExprFunction", "AstStatFunction"):
                n += 1
            stack.extend(cur.values())
        elif isinstance(cur, list):
            stack.extend(cur)
    return n


def parse_stats(log: str) -> dict:
    funcs = first_ints(FUNCS_RE, log)
    reqs = sum(first_ints(REQ_RE, log))
    decoded = sum(int(x) for x in DECODED_RE.findall(log))
    return {
        "functions": funcs[-1] if funcs else None,
        "constant_requests": reqs,
        "constants_decoded": decoded,
        "constant_coverage": round(decoded / reqs, 4) if reqs else None,
    }


def run_one(name: str, out_dir: Path, timeout: int) -> dict:
    src = ROOT / "sample" / name
    if not src.is_file():
        raise SystemExit(f"missing bundled sample: {src}")
    dst = out_dir / name
    cmd = ["node", str(ROOT / "deob.js"), str(src), "-o", str(dst)]
    row = {"sample": name, "size_bytes": src.stat().st_size, "size": hsize(src.stat().st_size)}
    t0 = time.monotonic()
    try:
        r = subprocess.run(cmd, cwd=str(ROOT), capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=timeout)
        rc, log = r.returncode, (r.stdout or "") + (r.stderr or "")
    except subprocess.TimeoutExpired as e:
        rc, log = -1, f"TIMEOUT after {timeout}s\n" + (e.stdout or "") + (e.stderr or "")
    row["elapsed_sec"] = round(time.monotonic() - t0, 1)
    row["time"] = htime(row["elapsed_sec"])
    row["rc"] = rc
    log_path = out_dir / (name + ".log")
    log_path.write_text(log, encoding="utf-8", errors="replace")
    row["log"] = log_path.name

    stats = parse_stats(log)
    row.update(stats)
    if row["functions"] is None:
        ast_n = ast_functions(src)
        row["functions"] = ast_n
        row["functions_source"] = "ast" if ast_n is not None else "unavailable"
    else:
        row["functions_source"] = "devirt"

    delivery = dst if dst.is_file() else None
    if delivery is None:
        # deob.js may append an engine suffix to the reserved delivery name
        cands = sorted(out_dir.glob(name.rsplit(".", 1)[0] + "*.lua"))
        delivery = cands[0] if cands else None
    if delivery is not None:
        text = delivery.read_text(encoding="utf-8", errors="replace")
        m = STATUS_RE.search(text)
        row["status"] = m.group(1) if m else "NO_HEADER"
        row["delivery_bytes"] = delivery.stat().st_size
        row["delivery"] = delivery.name
    else:
        row["status"] = "NO_DELIVERY"
        row["delivery_bytes"] = 0
    return row


def markdown(rows: list[dict]) -> str:
    out = [
        "| 樣本 | 大小 | 函數數量 | Revelune 時間 | 結果狀態 | 常數覆蓋率 |",
        "| --- | -: | ---: | ---: | ---- | ----: |",
    ]
    for r in rows:
        f = str(r["functions"]) if r["functions"] is not None else "—"
        if r.get("functions_source") == "ast":
            f = f"AST:{f}"
        cov = "—" if r["constant_coverage"] is None else f"{r['constant_coverage'] * 100:.1f}%"
        out.append(f"| `{r['sample']}` | {r['size']} | {f} | {r['time']} | {r['status']} | {cov} |")
    return "\n".join(out)


def main() -> int:
    ap = argparse.ArgumentParser(description="Luraph v15 performance table")
    ap.add_argument("--out-dir", help="全新輸出目錄（絕對路徑）")
    ap.add_argument("--report", required=True, help="JSON 報告路徑（絕對路徑）")
    ap.add_argument("--timeout", type=int, default=900, help="每支樣本上限秒數")
    ap.add_argument("--samples", default=",".join(SAMPLES), help="逗號分隔樣本名")
    ap.add_argument("--reparse-report", help="只重算既有報告的統計（配合 --logs-dir，不重跑）")
    ap.add_argument("--logs-dir", help="既有報告的 log 目錄（絕對路徑）")
    a = ap.parse_args()
    out_dir, report = (Path(a.out_dir) if a.out_dir else None), Path(a.report)
    if not report.is_absolute():
        raise SystemExit("--report 要絕對路徑")
    if a.reparse_report:
        src = Path(a.reparse_report)
        logs = Path(a.logs_dir) if a.logs_dir else None
        if not src.is_absolute() or logs is None or not logs.is_absolute():
            raise SystemExit("--reparse-report/--logs-dir 要絕對路徑")
        data = json.loads(src.read_text(encoding="utf-8"))
        for row in data["rows"]:
            lp = logs / Path(row["log"]).name
            row.update(parse_stats(lp.read_text(encoding="utf-8", errors="replace")))
            row["functions_source"] = "devirt" if row["functions"] is not None else "unavailable"
            row["log"] = lp.name
            if row.get("delivery"):
                row["delivery"] = Path(row["delivery"]).name
        data["markdown"] = markdown(data["rows"])
        report.parent.mkdir(parents=True, exist_ok=True)
        report.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        print(data["markdown"])
        print(f"report -> {report}")
        return 0
    if out_dir is None or not out_dir.is_absolute():
        raise SystemExit("--out-dir 要絕對路徑")
    if out_dir.exists():
        raise SystemExit(f"--out-dir 已存在：{out_dir}")
    out_dir.mkdir(parents=True)
    names = [x.strip() for x in a.samples.split(",") if x.strip()]
    rows = []
    for name in names:
        row = run_one(name, out_dir, a.timeout)
        rows.append(row)
        print(f"{name:36s} {row['size']:>10s} {row['time']:>10s} "
              f"{row['status']:18s} cov={row['constant_coverage']}", flush=True)
    data = {
        "generated": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "tool": "tools/luraph_perf_table.py",
        "definitions": {
            "functions": "final devirt stats; AST:<n> fallback is not a lifted-function count",
            "constant_coverage": "decoded live / cumulative new constant requests; not correctness",
            "status": "delivery header three-state; confidence notes never promote it",
        },
        "rows": rows,
        "markdown": markdown(rows),
    }
    report.parent.mkdir(parents=True, exist_ok=True)
    report.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    print(data["markdown"])
    print(f"report -> {report}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

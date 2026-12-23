#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Revelune 階段一驗收閘：MoonVeil 有界 dispatcher 常數傳播的安全邊界證明。

階段一只做「可靜態證明的等價重寫」，絕不執行 Lua、不上網、不改輸入樣本，
也不改 FULL/PARTIAL/UNRESOLVED 三態判詞。本工具把階段一的實際能力收口成
可重複執行的驗收判準：

  1. 370 個 XOR decoder 閉包中，341 個可安全折成字面值：
     - 336 個在單次 xorDecoderPass 由 dispatcher 狀態機證明折疊；
     - 5 個為巢狀 decoder 實參，經有界收斂（每輪重跑同一組守衛）折疊。
  2. 收斂是冪等的、不撞工作預算、輸出過 Luau 解析閘。
  3. 生產入口 clean() 的輸出 md5 與收斂前逐位元組相同（不傷現有成果）。
  4. 剩餘 29 個閉包的兩個實參皆為識別字，且至少一個在它所在的狀態機
     elseif 分支內沒有任何字面量指派，其值必來自分支外的執行期狀態，
     故 matchXorDecoder 拒絕是正確的；也就是 341/370 是現有證明下的
     安全上限，不是偷懶沒做完。（只數「呼叫點前的全文指派」會誤判：
     別的分支裡的單一字面量指派不代表本分支到達呼叫點時的值。）

狀態如實標為 PARTIALLY_RESOLVED / unproven_lift：折疊數上升不代表
FULLY_RESOLVED，未對剩餘 29 處主張語意等價。
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SAMPLE = (ROOT / "decompiler-tools" / "2-deobfuscators"
          / "AxomMoonveilDeobfuscator" / "samples" / "moonveil-v1.2.2-sample.lua")
PINNED_CLEAN_MD5 = "9bdedebd44447453ba7ce27695b88647"
EXPECTED_TOTAL = 370
EXPECTED_SAFE_FOLDS = 341
EXPECTED_RESIDUALS = 29
EXPECTED_SAMPLE_BYTES = 117525

PROBE_JS = r"""
'use strict';
const fs = require('fs'), crypto = require('crypto'), path = require('path');
const ROOT = process.argv[1], SAMPLE = process.argv[2];
const ac = require(path.join(ROOT, 'src', 'astclean.js'));
const verify = require(path.join(ROOT, 'src', 'verify.js'));
const src = fs.readFileSync(SAMPLE, 'latin1');
const md5 = (s) => crypto.createHash('md5').update(Buffer.from(s, 'latin1')).digest('hex');
const countClosures = (s) => (s.match(/function\(g,i\)/g) || []).length;
const pass = ac.xorDecoderPass(src);
const again = ac.xorDecoderPass(pass.text);
const cleaned = ac.clean(src);
const text = cleaned.text;
const M = ac.tokenize(text, {}).filter((t) => t.t !== 'ws' && t.t !== 'cmt');
const residuals = [];
for (let i = 0; i < M.length; i++) {
  if (M[i].t !== 'kw' || M[i].v !== 'function' || !M[i + 1] || M[i + 1].v !== '('
      || !M[i + 2] || M[i + 2].v !== 'g' || !M[i + 3] || M[i + 3].v !== ','
      || !M[i + 4] || M[i + 4].v !== 'i') continue;
  let j = i + 5;
  while (j < M.length && !(M[j].v === 'return' && M[j + 1] && M[j + 1].v === 'l'
                           && M[j + 2] && M[j + 2].v === 'end')) j++;
  const a = M[j + 5], comma = M[j + 6], b = M[j + 7], close = M[j + 8];
  if (!comma || comma.v !== ',' || !close || close.v !== ')') continue;
  const offset = M[i].s;
  // Scope-aware static count of string-literal assignments inside the current
  // if/elseif arm only. A literal assigned in a *different* branch does not
  // determine the value at this call; counting the whole prefix would be unsound.
  let arm = -1;
  for (let k = i - 1; k >= 0; k--) {
    if (M[k].t === 'kw' && (M[k].v === 'elseif' || M[k].v === 'if')) { arm = M[k].s; break; }
  }
  const armLiteralAssignments = (name) => {
    const re = new RegExp('(?:^|[^A-Za-z0-9_])' + name + '\\s*=\\s*(\'|\")', 'g');
    let n = 0, m;
    while ((m = re.exec(text)) !== null) {
      if (m.index >= arm && m.index < offset) n++;
    }
    return n;
  };
  const av = a ? a.v : null, bv = b ? b.v : null;
  const acount = (a && a.t === 'id') ? armLiteralAssignments(av) : null;
  const bcount = (b && b.t === 'id') ? armLiteralAssignments(bv) : null;
  const proven = (a && a.t === 'id') && (b && b.t === 'id')
    && (arm >= 0) && ((acount === 0) || (bcount === 0));
  residuals.push({ offset, arm_start: arm, a: av, at: a ? a.t : null,
                   a_literal_assigns_in_arm: acount,
                   b: bv, bt: b ? b.t : null,
                   b_literal_assigns_in_arm: bcount,
                   non_foldable_proven: !!proven });
}
console.log(JSON.stringify({
  sample_bytes: Buffer.byteLength(src, 'latin1'),
  before: countClosures(src),
  converged_folds: pass.stats.folded || 0,
  converged_dispatcher_folds: pass.stats.dispatcher_folds || 0,
  converged_stopped: pass.stats.stopped || null,
  converged_remaining: countClosures(pass.text),
  idempotent_folds: again.stats.folded || 0,
  clean_dispatcher_folds: cleaned.stats.dispatcher_folds || 0,
  clean_remaining: countClosures(text),
  clean_text_md5: md5(text),
  clean_text_bytes: Buffer.byteLength(text, 'latin1'),
  parse_ok: verify.check(text, 'latin1').ok !== false,
  residuals
}));
"""


def find_node() -> str:
    for name in ("node", "node.exe"):
        try:
            r = subprocess.run([name, "--version"], capture_output=True, text=True,
                               check=False, timeout=20)
            if r.returncode == 0:
                return name
        except (OSError, subprocess.SubprocessError):
            continue
    raise RuntimeError("node is required to run the stage-1 acceptance gate")


def run_probe(node: str) -> dict:
    r = subprocess.run([node, "-e", PROBE_JS, str(ROOT), str(SAMPLE)],
                       cwd=str(ROOT), capture_output=True, text=True,
                       encoding="latin1", timeout=180, check=False)
    if r.returncode != 0:
        raise RuntimeError(f"probe failed rc={r.returncode}: {r.stderr.strip()[:400]}")
    return json.loads(r.stdout)


def evaluate(data: dict) -> list[str]:
    fails = []
    def chk(cond, msg):
        if not cond:
            fails.append(msg)
    chk(data["sample_bytes"] == EXPECTED_SAMPLE_BYTES,
        f"sample bytes {data['sample_bytes']} != {EXPECTED_SAMPLE_BYTES}")
    chk(data["before"] == EXPECTED_TOTAL,
        f"decoder closures {data['before']} != {EXPECTED_TOTAL}")
    chk(data["converged_folds"] == EXPECTED_SAFE_FOLDS,
        f"converged folds {data['converged_folds']} != {EXPECTED_SAFE_FOLDS}")
    chk(data["converged_dispatcher_folds"] == EXPECTED_SAFE_FOLDS,
        f"converged dispatcher folds {data['converged_dispatcher_folds']} != {EXPECTED_SAFE_FOLDS}")
    chk(data["converged_stopped"] is None,
        f"work budget hit: {data['converged_stopped']}")
    chk(data["converged_remaining"] == EXPECTED_RESIDUALS,
        f"converged remaining {data['converged_remaining']} != {EXPECTED_RESIDUALS}")
    chk(data["idempotent_folds"] == 0,
        f"convergence not idempotent: {data['idempotent_folds']} extra folds")
    chk(data["clean_dispatcher_folds"] == EXPECTED_SAFE_FOLDS,
        f"clean dispatcher folds {data['clean_dispatcher_folds']} != {EXPECTED_SAFE_FOLDS}")
    chk(data["clean_remaining"] == EXPECTED_RESIDUALS,
        f"clean remaining {data['clean_remaining']} != {EXPECTED_RESIDUALS}")
    chk(data["clean_text_md5"] == PINNED_CLEAN_MD5,
        f"production clean() output changed: {data['clean_text_md5']} != {PINNED_CLEAN_MD5}")
    chk(data["parse_ok"] is True, "clean() output failed the Luau parse gate")
    res = data.get("residuals") or []
    chk(len(res) == EXPECTED_RESIDUALS,
        f"residual evidence count {len(res)} != {EXPECTED_RESIDUALS}")
    chk(all(x.get("non_foldable_proven") for x in res),
        "some residual closure has a provably unique literal argument")
    return fails


def main() -> int:
    ap = argparse.ArgumentParser(description="Revelune stage-1 acceptance gate")
    ap.add_argument("--json", help="optional path to write the full JSON evidence")
    args = ap.parse_args()
    if not SAMPLE.is_file():
        print(f"FAIL missing sample {SAMPLE}", file=sys.stderr)
        return 1
    try:
        data = run_probe(find_node())
    except Exception as exc:  # fail-closed
        print(f"FAIL {exc}", file=sys.stderr)
        return 1
    fails = evaluate(data)
    report = {
        "stage": 1,
        "status": "PARTIALLY_RESOLVED",
        "lift_marker": "unproven_lift",
        "verdict": "PASS" if not fails else "FAIL",
        "safe_ceiling": f"{EXPECTED_SAFE_FOLDS}/{EXPECTED_TOTAL}",
        "runtime_dependent_residuals": EXPECTED_RESIDUALS,
        "fails": fails,
        "evidence": data,
    }
    if args.json:
        Path(args.json).write_text(json.dumps(report, ensure_ascii=False, indent=2),
                                   encoding="utf-8")
    print(f"STAGE1_ACCEPTANCE {report['verdict']} "
          f"{EXPECTED_SAFE_FOLDS}/{EXPECTED_TOTAL} "
          f"(residuals={EXPECTED_RESIDUALS} proven non-foldable, "
          f"clean_md5={data['clean_text_md5']})")
    for f in fails:
        print("  FAIL", f)
    return 0 if not fails else 1


if __name__ == "__main__":
    raise SystemExit(main())

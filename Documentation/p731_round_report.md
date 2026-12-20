# p731 輪次 — v15.1 真成對語料凍結／卡點診斷；README 重量＋故事與致謝；完整重發布

> 今日強度倍率 `146,239.8` ／ 昨日 `146,239.8` ＝ `1.0`，未達 `1.20` 門檻（門檻值 `175,487.8`）。
> 本輪新增的是 **byte-inert 量測工具**：不進派工鏈、不改 `signatures.json`／`tool_order`／`engines.json`／既有 `decompiler-tools/` 內容，凍結語料一個位元組都沒動。

## 0. 最新檔狀態（開工先取證）

- 桌面唯一交付：`Revelune-20261220.zip`，md5 `06261f424f1679889324f2129710d0fb`，`121,542,035` B，`7,333` entries。
- 桌面／`Documents\LuaRestore`／`scratch\_zipbuild.zip` 三份逐位元組相同；`p180` MISMATCHES 0。
- 昨日 `Revelune-20261219.zip`（`98a0d918dbdb42386329e2de97237175`）已移入 `bak\desktop_superseded_zips\`，未刪除；同日被取代的 `b2d896c9a121e527a4309a45a1ed6c3a` 也由 `--install` 自動歸檔，未刪除。
- 開工取證：最大 `pNNN`＝p730 → 本輪 p731；`qoder_cron` 缺席，dev tree 近 12 分鐘零寫入，沒有並行執行。
- 指數版本 `v6-22dims-ffc-reverify` 零改動；昨日最後一筆 composite `146,239.8`。

## 1. 今天新增的工具，以及它真的能 work

**`tools/v15_pair_freeze.py`（`v15pairfreeze-2.0`）＋ `tests/test_v15_pair_freeze.py`（13 案）**。

動機是使用者今天給的方法論：把 Luraph v15.1 真成對樣本（obf ↔ 答案）的 hash 與分層結果凍結成可回歸檢查的清單，避免日後修補把已還原樣本弄壞，並把卡點分成可判定的名字。工具只吃 `benchmark_pairs.py` 的結果（單一來源），自己不重造分數：

```
classify(cov, ir_equal, status, tier):
    tier == "NO_DELIVERY"        -> NO_DELIVERY
    cov < 1.0                    -> LITERAL_DECRYPTION
    not ir_equal                 -> STRUCTURAL
    status != "FULLY_RESOLVED"   -> STATUS_CEILING
    else                         -> EVIDENCED
```

`build` 需要 `--pairs-dir`／`--out`／`--bench-report`；`check` 額外需要 `--lock`。`--bench-report` 對兩者都是必填，避免「沒有基準就靜默全是 NO_DELIVERY」。鎖的內容包含兩份 SHA256、tier、literal coverage、IR 相等、卡點語意，以及 `benchmark_pairs.py` 自身的 SHA256 `a1ca474f9f67ec851d25bdd52397ab6ac3c47ef05087c60955dbfcfcc8c05cf9`。

三項 work 證明：

- 開發源真樣本：`p731_work_dev.json`，5 對、`STATUS_CEILING` 4／`STRUCTURAL` 1；`p731_pair_freeze_build.log`／`p731_pair_freeze_check.log`（`problems: []`，`pass: true`）。
- 安裝副本：`p731_work_inst.json`，同樣 5 對；出貨層 `p731_shipproof_inst2.json`。
- 桌面 zip 解壓樹：`p731_shipproof_zip2.json`；與安裝副本逐欄相同（`SAME=YES`）。
- 拆衛審計：先拿掉 `cov < 1.0` 那一條，13 案變 `12 passed, 1 failed`（`p731_neuter_audit_v2.log` 前半）；還原後 `13 passed, 0 failed`，原檔逐位元組相同。另測 obf SHA 污染、tier 退化、coverage 下降、IR 相等失落、benchmark 來源改變，全部如實變紅（`p731_pair_freeze_guard_red.log`／`p731_pair_freeze_guard_sha_red.log`）。
- 三方互審（兩位 general-purpose 子代理）提出 10 條 high：T3 名稱混淆、卡點名像完成度、`coverage` 詞義過寬、`check` 漏 report、未鎖 benchmark 來源、CFG 無據、build 無 report 會靜默等；全部在 v2 落實（改名、加語意警告、必填 report、鎖來源、13 案測試）。

技能節奏（`js-reverse-hunt`）：`p731_skill_selftest.log` 35/35；`p731_flowtree.log` 13 節點／14 邊／0 error／0 warning；`p731_gates.md` G1–G4 passed、G5 因強度 wip，4/5。

## 2. 今日安裝

**今日無需安裝**。取證在 `p731_installs.log`：Python 3.13.14；這個 Python 沒有 `lupa`，但本輪工具是純 Python 標準庫＋樹內 `benchmark_pairs.py`，不需要它；可攜 JRE／.NET 目錄沿用既有安裝，未改系統 PATH、未覆寫使用者工具。

## 3. 今日相容性增強

以凍結語料的可守護量測代替改交付：5 對真 v15.1 成對樣本的基準（`p731_bench_baseline.json`）：`T1_exact` 1、`T2_tokens` 3、`T4_literals` 1；平均 literal coverage `1.0`；IR 相等 4 對；5 對 verdict 全為 `PARTIAL_NOT_PROVEN`。這推翻了舊 p717 那份「5 對全 T4／cov 0／TRACE_ONLY」的過期數字，原因是 p722 的 v15.1 路由改動已生效。

凍結清單 `p731_v15_frozen.json` 的卡點分布：`STATUS_CEILING` 4、`STRUCTURAL` 1、`LITERAL_DECRYPTION` 0、`EVIDENCED` 0、`NO_DELIVERY` 0。也就是說**不是字面值沒解出來**，而是 4 對內容逐 token 相等、卻被 `unproven_lift` 檔頭封頂；剩下 1 對（703 KB）字面值全到但 IR 不同，卡在結構化。

另外修掉一個真缺陷（第 4.5 步體檢抓到）：`README.md` 的歸檔數字還寫著 7,322 entries／320.5 MB／119.6 MB／2026-12-18，重量最終包後改為 7,333／320.2／119.3／2026-12-20，MiB 一對 305.4／115.9，原生效檔 108 支／179.7 MB 改為 106 支／177.4 MB。順手修 `p614_zip_measures.py` 的舊品牌 glob（只認 `美團快樂狗*.zip`），現在先認 `Revelune-*.zip`，舊前綴仍可量。

並依使用者要求把「開發緣起與故事／Story Behind Revelune／特別致謝」寫進 README（ccjvwsod 的反虛擬化核心原始碼、育成的技術啟發與資源），簡繁掃描 0 hit（`p731_readme_zh.log`）。

最終 `npm test` 在故事／致謝與歸檔數字都改完之後重跑：`p731_npmtest_final.log.rc`＝0，`^ok ` 937 行、`^PASS` 51 行、`^not ok` 0 行；13 案 `test_v15_pair_freeze` 全綠，`hygiene.test.js` 與 295 支 Python 測試全過。

## 4. 今日強度倍率（用最終包重算）

今日強度倍率 `146,239.8` ／ 昨日 `146,239.8` ＝ `1.0`，未達 `1.20` 門檻（門檻值 `175,487.8`）。
實測輸出：`p731_strength_final_run.log`（`TODAY composite=146239.8 / PRIOR(2026-12-19)=146239.8 -> RATIO=1.0`）。22 維全部 Δ0，因為本輪工具是 byte-inert 量測工具、README 是文件改動，都沒有動凍結語料：

| 維度 | 昨日(12-19) | 今日(12-20) | Δ |
|---|---:|---:|---:|
| readable_bytes | 133,997 | 133,997 | +0 |
| readable_lines | 3,203 | 3,203 | +0 |
| lifted_strings | 6 | 6 | +0 |
| full_count | 1 | 1 | +0 |
| partial_count | 6 | 6 | +0 |
| parse_pass | 9 | 9 | +0 |
| brand_hits | 10 | 10 | +0 |
| unresolved_count | 1 | 1 | +0 |
| false_pos | 0 | 0 | +0 |
| conservation_captured | 184 | 184 | +0 |
| conservation_never | 6 | 6 | +0 |
| py_tests | 295 | 295 | +0 |
| js_tests | 814 | 814 | +0 |
| brand_fp_files | 34 | 34 | +0 |
| false_full_claims | 0 | 0 | +0 |
| trace_only_count | 2 | 2 | +0 |
| luau_lifted_bytes | 56,627 | 56,627 | +0 |
| shell_residue_markers | 1 | 1 | +0 |
| luau_v10plus_parse_pass | 3 | 3 | +0 |
| perm_bytecode_readable_bytes | 26,943 | 26,943 | +0 |
| user_conservation_claims | 2 | 2 | +0 |
| literal_inventory_samples | 2 | 2 | +0 |

`strength_ledger.json` 今日那筆已用最終包 `06261f424f16` 重算並標同一指數版本 `v6-22dims-ffc-reverify`；被取代的舊筆已移進 `strength_ledger_superseded_2026-12-20.json`，未刪除。沒有調權重、沒有縮分母、沒有換語料。

## 5. 今日深度推進

`depth_ledger.json` 新增 2026-12-20 條目，`v15_pairs` 軸記下上面 5 對的 tier／coverage／IR／卡點；conservation 沿用 6 支凍結樣本 `184 / 6`，今日條目的 `zip_md5` 已綁最終包 `06261f424f16`。17 個既有結構軸 Δ0、`never entered` 仍是 6，未提前蓋 `FULLY_RESOLVED`。誠實講：今天推進的是**可守護的量測基準**，不是多還原一個 proto。

## 6. 發布前體檢（檢查→修→再檢查，共 4 圈）

| 圈 | 八九項結果 | 綁定的包 | 處理 |
|---|---|---|---|
| 1 | 8/8 PASS | `05143fc2…`（121,540,532 B） | build 重算 SBOM/SHA 造成 mtime 漂移，作廢 |
| 2 | 8/8 PASS | `d9230bbd…`（121,540,532 B） | 同上，繼續凍結 mtime |
| 3 | 8/8 PASS | `b2d896c9…`（121,540,532 B） | 首次安裝；收尾抓到 README 歸檔數字過期 |
| 4 | 8/8 PASS | `06261f42…`（121,542,035 B） | README 重量＋故事/致謝後整圈重跑，綁最終包 |

第 4 圈每項都有實測數字：回歸 8 台／32 格、上調 0；不實宣稱 0；覆寫風險第二遍消失 0／被改 0；殘留 `__pycache__` 24／`deob_output` 75／`output` 85，zip 內 0；紅線 `decompiler-tools/` 被改 0、`engines.json` md5 與昨天相同；效能 `--list` rc=0／64 行；偽陽性方向一 0／方向二 0，正向對照 2 支 luaxen 產物都命中；洩漏個人路徑 0、簡繁 OURS 20 glyphs／4 檔／13 行（既有例外，新行 0）。詳 `p731_prepublish_audit_run1.log`～`run4.log`，通過圈另存 `p731_prepublish_audit.log`。

## 7. 發布門逐項證據

- `npm test`：最終一次 `p731_npmtest_final.log` rc=0，988 行 `ok`／0 行 `not ok`，13 案 v15_pair_freeze 全綠。（第一次重跑遇到已知的 `astclean.test.js` budget 抖動，隔離重跑 9m50s 全綠，非產品缺陷。）
- `sync_install.py --apply`：`p731_sync_final3.log`，differing=0。
- `verify_zip.py`：`p731_verify_desktop.log` rc=0、`ZIP VERIFIED`，全新解壓目錄。
- `p180` MISMATCHES 0；`p179` TOTAL 0；`p318` unexplained 0／zip-only 0（local 9,475／zip 7,333）；`p550` rc=0、OURS 20 glyphs／4 檔／13 行；`p614` 八數字與最終包一致；`p269` ADDED 2／REMOVED 0／CHANGED 5（README +40/−7，合計 +66/−19）。
- 雙側 shipproof：`p731_shipproof_inst2.json` 與 `p731_shipproof_zip2.json` 內容相同。
- 桌面只有一份 `Revelune-*.zip`；舊包全部進 bak，沒有刪除任何 zip。

## 8. 誠實負面與已知限制

- 今日強度未達 1.20；byte-inert 量測工具與 README 文件改動都不會推 `readable_bytes`。沒有調權重、沒有縮分母、沒有換語料。
- 4 對 v15.1 樣本「內容逐 token 相等」仍不叫完全還原：檔頭 `PARTIALLY_RESOLVED`／`unproven_lift` 是唯一封頂依據，照實保留。
- 1 對 703 KB 樣本卡在 `STRUCTURAL`，不是字面值解密；下一步要看 IR 差在哪一段。
- `p614_report_zh.py` 對本報告的簡繁掃描結果：`p731_report_zh.log`：`0 hit line(s)`、`0 distinct shape(s)`，rc=0。

## 9. 今天同步到 GitHub

已把今日源碼、文件、兩支新工具與本報告同步到 `max101318-code/Revelune` 的 `main`：commit `fca0daa`，訊息 `p731: freeze v15.1 paired benchmarks, add story and credits, remeasure README archive`，推送 rc=0（上一筆 `3122adf`）。README 的「開發緣起與故事／Story Behind Revelune／特別致謝」已在 GitHub 頁面可見。

## 10. 明日第一步

強度仍卡 `readable_bytes`。合法方向只有兩條：把 ZERO／IronBrew VM 指令集提升接進凍結語料路由量 `readable_bytes`，或新增可量維度並回溯重算所有舊日；不調權重、不縮分母、不走遠端 oracle。v15.1 那一對 `STRUCTURAL` 樣本可直接用今天凍結的 benchmark 清單當回歸基準，別重造分數。Luraph 六個 `never entered` proto 與 MoonVeil 17 軸已飽和，別再加碼。

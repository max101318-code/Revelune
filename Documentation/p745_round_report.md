# p745 輪次報告 — 上游 v15.2 正規化、性能對照表與 GitHub 第一印象

日期：2026-12-22。使用者指出 `caomod2077/Deobfuscator-Luraph-V15` 在 2026-12-21 有新更新，
並要求補三件事：同格式性能表、把 Luraph v15 核心流程拉到首頁主線、改善 GitHub metadata。
本輪逐項查證後落地，沒有把「開源」當成「可再散布」：上游根目錄 LICENSE 是 MIT，
因此只納入有明確授權與可驗證證據的最小補丁。

## 一、上游盤點與授權

- 上游 HEAD `d941f25ccc8c6d0cd519aeaf00433dbba96c554b`（PR #10，TurGangS）改了 7 檔、+313/-1。
- 授權：上游根目錄 `LICENSE` 為 MIT，`Copyright (c) 2026 caomod2077`，已逐字收錄到
  `THIRD_PARTY_LICENSES.md` 第 0 節；`normalize152.py` 檔頭也標明來源 commit 與作者。
- 納入內容：
  - `core/obfuscators/luraph_v15/normalize152.py`：把 v15.2 兩層 closure maker 正規化成 v15.0
    maker 形狀；沒有這種形狀就 exit 3，不改檔、不執行不明輸入。
  - `devirt.py`／`driver.py`／`core/harness.py`／`deob.js`／`runtime/envlog.luau`／`src/driver.js`：
    factory -> proto 綁定、harness 退出回報、常數輪失敗仍提升、live REPL 路徑 JSON 轉義、
    `keep_harness` 傳遞。
- 沒有整包搬上游、沒有改 `src/signatures.json`、沒有把 v15.2 冒稱「支援」：
  v15.2 仍無 detector 行，覆蓋矩陣維持「部分」。

## 二、首頁與性能對照

- README 首頁新增「核心主線：Luraph v15」：明確寫出
  `Revelune's core engine targets Luraph v15 with AST hooking, offline VM simulation, live REPL decryption, CFG/SSA lifting, and verifiable outputs.`
  其他引擎移到「擴充路由（第二層）」。
- 新增 `tools/luraph_perf_table.py` 與 `Documentation/p745_perf_report.json`：同一批隨附樣本、
  同一個 `deob.js`，產出與對方 README 同欄位的表格。定義寫死在工具與報告：
  函數數取最後一輪 devirt；常數覆蓋率＝已取回常數／新常數請求，不是正確率；
  狀態直接讀交付檔頭三態。
- 實測（Node 22.23.4／Python 3.13.14，Windows 本機）：

| 樣本 | 大小 | 函數數量 | Revelune 時間 | 結果狀態 | 常數覆蓋率 |
| --- | -: | ---: | ---: | ---- | ----: |
| `Blox Fruit.lua` | 646 KB | 520 | 55.5s | PARTIALLY_RESOLVED | 100.0% |
| `+1 Speed Keyboard Escape.lua` | 544 KB | 316 | 32.5s | PARTIALLY_RESOLVED | 100.0% |
| `Grow A Garden 2 (1).lua` | 646 KB | 545 | 1m 53.0s | PARTIALLY_RESOLVED | 100.0% |
| `Grow a Garden.lua` | 804 KB | 1 | 10.6s | TRACE_ONLY | — |
| `9eccab05cff67267.lua` | 222 KB | 1 | 15.7s | TRACE_ONLY | — |
| `5ae248d6527b5c01.lua` | 171 KB | 1 | 4.6s | PARTIALLY_RESOLVED | — |

## 三、GitHub metadata

- 已設定 description、homepage 與 9 個 topics（`luau`、`lua`、`luraph`、`luraph-v15`、
  `deobfuscator`、`devirtualizer`、`roblox`、`reverse-engineering`、`static-analysis`）。
- `LICENSE` 改為 GNU AGPL-3.0 官方全文在前、Revelune 作者與再散布要求附在文末；
  `NOTICE` 與 README 仍保留作者 **ezez.ez**、協助者 **caomod2077** 與特別致謝。
  目的是讓 GitHub 的 license metadata 能從 root LICENSE 認出 AGPL-3.0，而不是 NOASSERTION；
  推送後 API 覆核結果如實記在第六節。

## 四、門檢結果

- 工具自測 9/9、單測 9/9；`npm test` rc=0（27 Node／27 Python，13.1 分鐘）；
  `npm run regression` 10/10；hygiene 16/16；簡繁守衛全綠。
- 圖形 exe 因 README／文件變更要重建兩次（第二次修正封存數字）：
  最終 `Revelune-GUI-v1.1.exe` md5 `7a1ef6305faa74778cb3c27c719e6d51`，66,881,027 B。
  重建前把 `tools/gui/_build` 移入 bak，沒有刪檔。
- 候選包 md5 `f2379eea9f9c20a0b9bdf9dbb0fed834`，7,460 entries／189,013,679 B
  （390.7 MB unpacked／186.7 MB compressed stream／189.0 MB file）。README 封存數字先改、
  再重建 exe、再重建 zip；`p684_readme_bullet_check.py` 13 項全 OK。
- 八項體檢三圈全部 **8/8**，三圈放行記號都綁同一 md5 `f2379eea…`。
- install 期間 mtime 漂移一次，先用 `p733_freeze_mtime.py` 凍到放行包 entry mtime 再 install，
  最終桌面與安裝副本 zip 同 md5；`sync_install.py --apply` 後 differing=0。
- `verify_zip.py` 全新解壓目錄 `ZIP VERIFIED` rc=0；p180 MISMATCHES 0；p318 未覆蓋 0；
  p550 rc0；shipproof 兩側 10/10，除路徑與標籤外逐行相同；
  p269 ADDED 4／REMOVED 0／CHANGED 17，全為預期。
- 桌面最後只留 `Revelune-GUI-v1.1.exe` 與 `Revelune-20261222.zip`；上一輪包已歸檔未刪。

## 五、強度／深度（如實）

- 強度 `145,029.6 / 145,047.6 = 1.0`，**未達 1.20**（如實）。本輪新增的是上游 MIT 正規化器、
  性能量測工具與文件，不增加凍結語料的可計分還原力；ledger note 綁定最終 md5，
  不灌水、不調權重、不縮分母。
- 深度對 2026-12-21 帳本出現負值：`luraph_lifted -18`、`luraph_never_entered -6`、
  `luraph_delivered_bytes -450,290`、`luraph_stub_lines -35`、`luraph_residual_brand_files -1`。
  這不是提升，不能被性能表的 100% 常數覆蓋率抵消；逐欄在 `p745_depth.log`。

## 六、邊界與後刀

- 推送後 GitHub API 覆核：description 與 homepage 已寫入，9 個 topics 全在，
  license metadata 從 `NOASSERTION` 變成 `AGPL-3.0`（GitHub 的 SPDX 顯示值），
  default branch `main`、stars 仍為 1，沒有灌 star。
- v15.2 正規化只處理上游 PR #10 認得的兩層 maker 形狀；本輪沒有真實 v15.2 樣本可證明端到端提升，
  因此 maintenance 文件維持「部分」，不報 FULLY_RESOLVED。
- 性能表量的是時間／已提升函式數／新常數請求取回率；它讓使用者能與對方 README 逐欄對照，
  但不是語意等價證明，也不會把 `PARTIALLY_RESOLVED` 升級。
- 階段三後刀（IR→Lua printer、方言語法閘、第一個有內容的 Pass）未啟動；
  階段四～五仍未啟動。

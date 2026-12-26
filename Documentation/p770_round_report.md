# p770 輪次報告 — 五階段收口：統一管線 `stage_pipeline`＋Worker Pool 擴為 8 項

## 一、最新檔狀態（0-2）

- 桌面唯一交付（私人 VIP）：`Revelune-20261226(VIP).zip`（7,984 entries／207,739,212 B／
  md5 `556395bdc61a7ae71d820203c9dff1bc`）＋
  `Revelune-GUI-v1.1(VIP).exe`（75,369,850 B、md5 `bb339653…`，使用者自改，本輪原樣未動）。
- 乾淨開源版歸檔在 `乾淨開源版/`：`Revelune-20261226.zip`（7,983 entries／191,136,168 B／
  md5 `101d2ae9bac6a2edef1bea8eeca87577`）＋`Revelune-GUI-v1.1.exe`
  （67,069,514 B／md5 `6d77da64102c1f7d5968f4f3a762d89d`）；與 `_zipbuild.zip`、
  安裝副本三側一致（`p180` MISMATCHES 0）。

## 二、題目：把五階段從「各自落地」收口成一條端到端管線

p754～p759 已把自動化五階段各自落地，但彼此孤立（階段五只調度 4 項自檢、儀表板
只顯示靜態階段表、沒有一個入口能一次跑完五階段並回報每階段的真實結果）。本輪把
「五階段做完」定義為：**五個階段全部可重查地串成一條管線，每階段如實回報 DONE／
FAIL／SKIPPED，且階段五的白名單覆蓋全部已落地工具**，落地如下：

- 新增 `tools/stage_pipeline.py`（純標準函式庫）：依序跑
  - 階段一：`stage1_acceptance` 真樣本驗收（341/370、29 處靜態證明不可安全折、clean md5 釘選）；
  - 階段二：`envlog_trace_hook`＋`dualtrack_crosscheck`（兩份合成夾具、六種事件、雙軌 AGREE）；
  - 階段三：`ir_printer`＋`ir_passes`（往返閘 3/3 CONSERVED、窄域摺疊 3/10 CONSERVED 其餘 fail-closed UNPROVEN）；
  - 階段四：`concolic_explore`＋`auto_pattern_mine`（結構模式 3/3 遷移、具體值 0/5 遷移）；
  - 階段五：`worker_pool` 白名單自檢全數通過。
  報告 `schema=revelune.stage-pipeline/1`、`origin=pipeline://<報告sha256>`、
  缺 node／luau-ast 時如實標 SKIPPED 不冒充通過；自測 11/11、單測 9/9
  （含 origin／階段失敗兩項拆衛）。
- `tools/worker_pool.py` 白名單 4→8：加入 `concolic_explore`、`envlog_trace_hook`、
  `ir_passes`、`ir_printer`，覆蓋五階段全部已落地工具的 `--self-test`；
  `MAX_WORKERS` 仍 4、`TIMEOUT_SEC` 仍 120、子行程仍經 `core/sandbox.py::run` 硬上限。
- `tools/local_dashboard.py`：`STAGES` 同步為收口後狀態（階段一如實維持
  `PARTIALLY_RESOLVED`），self-test 的白名單任務數釘為 8。
- 新增 `tests/test_stage_pipeline.py`（套件數 46→47）；`package.json`、`README.md`
  （27 Node＋47 Python、entries 7,981→7,983）、`README_ENGINES.md`（p770 段）、
  `Documentation/自動化腳本說明.md`（47、工具條目）、`Documentation/README_DETAILS.md`、
  `Documentation/stage3_ir_design.md`（「階段四～五仍未啟動」更新為 p756～p758 落地、
  p770 收口）皆已同步。

## 三、邊界（誠實聲明）

- 階段二、四只跑專案自帶無害合成夾具；階段一、三為唯讀靜態分析；階段五只調度
  白名單自檢。不執行不明樣本、不碰 `sample/`、不開網路、不改寫輸入、不改
  `runtime/envlog.luau`。
- CONSERVED/UNPROVEN、事件流與模式清單只是信心附註，**不是語意等價證明、不宣稱
  任何真實腳本已被還原、不改 FULL/PARTIAL/UNRESOLVED 三態判詞**；五階段「做完」
  不等於 Luraph v15／MoonVeil 真實還原完成，`unproven_lift` 不摘。
- 加密 exe `luarmor-link-gui\連結抓取工具.exe`（md5 `dd8574d2…`）與使用者自改
  patch 仍不代執行、不代維護（延續 p768 裁決）。

## 四、發布鏈實測

- `npm test` rc=0（36m12s，27 Node＋47 Python 套件全綠，含新 `test_stage_pipeline.py`
  9/9、`test_worker_pool.py` 11/11、`test_local_dashboard.py` 8/8）。
- exe 重建：`Revelune-GUI-v1.1.exe` 67,069,514 B、md5 `6d77da64102c1f7d5968f4f3a762d89d`。
- 第一次候選（`ab6b0dff…`、7,983 entries）被 `p684` 擋下：README entries 仍寫 7,981
  （新增 2 檔）→ 依鐵律改 README（7,981→7,983）→ 重建 exe → 重建 zip
  （`101d2ae9…`、191,136,168 B）→ `p684` 13/13、0 drift。
- 體檢三圈各 8/8（`p770_audit_lap1–3.out`，皆跑在 `101d2ae9…` 上）→
  `p746_freeze_mtime.py` 凍 mtime → `build_zip.py --install --round=770` 放行。
- `verify_zip.py` rc=0／ZIP VERIFIED（16m14s，extract `C:/Users/user/AppData/Local/Temp/vz_p770`，bypass env）。
- `p180` MISMATCHES 0／`p179` TOTAL NEEDLE PROBLEMS 0／`p318` unexplained 0、zip-only 0／
  `p550` OURS 20 glyphs／4 檔／13 行（皆既有 fixture，本輪新行 0）／
  `p684` BULLET OK 13/13／`p770_shipproof.py` SHIP_TREE_PROOF PROVEN
  （開源兩側一致、zip 內 `stage_pipeline` 5 階段、`worker_pool` 8 任務、
  `local_dashboard` 5 階段、桌面源碼乾淨、加密 exe md5 未變）。
- **強度**：`145047.0 / 145047.2 = 1.0`（threshold 1.20，**如實未達**）；
  本輪是五階段收口管線與調度覆蓋，不進凍結語料、不改變可計分還原力，
  無調權重／分母／語料。
- **深度**：16 軸 Δ0（`_p770_depth.log`）。本輪不動任何提升路徑，維持 `unproven_lift`，
  沒有提前蓋 `FULLY_RESOLVED`。

## 五、交付與同步

- 乾淨開源：歸檔 `乾淨開源版/`（舊 `e79e5571…`／舊 exe `7a844284…` 移 `W\bak\`，未刪）；
  GitHub `max101318-code/Revelune` main 同步（`p770_gh_sync.py`）：首筆 commit `ca0109d`
  （11 個路徑：新增 `tools/stage_pipeline.py`、`tests/test_stage_pipeline.py`、
  `Documentation/p770_round_report.md`；修改 `tools/worker_pool.py`、
  `tools/local_dashboard.py`、`package.json`、`README.md`、`README_ENGINES.md`、
  `Documentation/自動化腳本說明.md`、`Documentation/README_DETAILS.md`、
  `Documentation/stage3_ir_design.md`），local／remote HEAD 一致。
- 私人 VIP：桌面 `Revelune-20261226(VIP).zip`（7,984 entries／207,739,212 B／md5
  `556395bdc61a7ae71d820203c9dff1bc`）＝最新 `_zipbuild.zip` 全部條目，保留使用者自改的
  4 檔（自改 `Revelune-GUI-v1.1.exe` md5 `bb339653`、`SBOM.json` `f7174ab0`、
  `SHA256SUMS.txt` `2d0ac47a`、`VIP私人工具/連結抓取工具.exe` md5 `dd8574d2`）；
  舊 VIP 包 `4a45d8d5…` 移 `W\bak\vip_superseded_*`（未刪）；
  `Revelune-GUI-v1.1(VIP).exe` 原樣未動（`bb339653…`）。
- 套件數：Python 46→47（新增 `test_stage_pipeline.py`）；entries 7,981→7,983；
  `p770_finalize.py` 修掉 p769 版「同日重跑時 VIP 源檔與輸出同名、寫完又被搬進 bak」
  的缺陷（先讀 4 檔→寫 `.part`→移舊 VIP→改名），本輪同日重跑驗證通過。

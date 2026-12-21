# p737 輪次報告 — 階段二子任務一：VM 結構化映射交叉驗證與基準語料

日期：2026-12-21
最終桌面包：`Revelune-20261221.zip`
zip md5：`0a52ab7d8e4e435af7f86476fccdc8ca`
zip 位元組：188,095,841 B；7,359 entries；解開 387.7 MB；壓縮流 185.8 MB；下載檔 188.1 MB
圖形 exe：`Revelune-GUI-v1.1.exe`，md5 `cadbaacd5a45561dac21945a5270d393`，66,847,888 B
GitHub 第一部分 commit：`373811e7d2054b182ca764c09b19769c122b10f1`（交叉驗證器、測試、語料、文件）
GitHub 第二部分 commit：`d8dfab64065994576d02e2dfd446f789408109e3`（本輪次報告）

## 本輪做了甚麼

依使用者選擇「按建議：交叉驗證＋語料」，階段二子任務一落地為一個新工具、
兩套基準語料與一組隨包出貨的測試，沒有改 `runtime/envlog.luau`，也沒有把上游引擎
的 `recovered_unverified` 冒充成完整還原。

### 新工具 `tools/vm_profile_crosscheck.py`

vendored `MoonVeilProfileToolkit analyze` 會把 2.0.26 的 table-dispatch VM 匯出成
`report.json`、`cfg/*.json`、`constants.json`。工具只驗證那些匯出**與原始混淆檔自洽**：

1. `report.json::input_sha256` 必須等於原始檔的 SHA-256；
2. 我們自己用 `opcode_map_infer.infer()` 推出的 dispatch selector，必須出現在引擎
   CFG 的 `var` 集合裡（實測 rideafish 有 `_` 與 `i`，所以是「出現在集合裡」，不是全部相等）；
3. `constants.json` 每筆 offset 必須在檔內，literal 要能在 offset 附近找到；
4. 引擎自報 `recovered_unverified` 不能被升級成 `FULLY_RESOLVED`。

任一項失敗就 `REJECT`、非零結束、不寫半份報告。工具不執行 Lua、不上網、不改輸入檔。
self-test 12 passed。真實 `rideafish-input.obfuscated.lua`（83,078 B）配精簡分析夾具
實測 `ACCEPT`，四道檢查全 `proven`：187 個 state、929 個常數、
`payload_executed=false`、`status=recovered_unverified`。

### 基準語料

- `tests/fixtures/moonveil_variants/`：3 份 MoonVeil 原始混淆檔（2.0.26／1.2.2／1.4.5）
  ＋ `manifest.json`，SHA-256 與 vendored 原件逐位元組相同。
- `tests/fixtures/ib2_variants/`：3 份 IronBrew2 原始混淆檔＋ `manifest.json`；
  manifest 只記答案在 vendored 樹的相對路徑與雜湊，**答案原始碼沒有進包**。
- `tests/fixtures/moonveil_variants/rideafish_analysis/`：只帶
  `report.json`、`constants.json`、`cfg/A.json` 三檔，供解包後獨立重跑真實交叉驗證；
  `recovered.unverified.lua` 與 `decoded.partial.lua` 刻意不隨包出貨。
- 上述所有夾具雜湊由 `tests/test_vm_profile_crosscheck.py` 的 11 案鎖住，
  包含換 SHA、改 selector、offset 越界、缺報告、格式破損、狀態升級等紅測。

### 誠實邊界

這是「報告可信度」的提升，不是還原深度的提升。17 軸深度、`unproven_lift` 與
`PARTIALLY_RESOLVED` 沒有放寬。交叉驗證 `ACCEPT` 只代表分析報告與原始檔自洽，
不代表引擎還原正確；階段二動態快照 hook 仍未實作，留待下一輪先出設計再決定是否改
`runtime/envlog.luau`。階段一補完到 370 仍舊不可安全達成（剩 34 處帶執行期狀態依賴），
本輪沒有重試強折。

## 門檻結果

- `node tests/hygiene.test.js`：16/16 綠（繁簡守衛、個人路徑守衛、套件清單一致）。
- `python tests/test_self_running_suites.py`：3 shim tests passed。
- `npm test`：rc=0，27 個 Node 套件＋19 個 Python 套件全綠；新增的
  `test_vm_profile_crosscheck` 11 passed、工具 self-test 12 passed。
- `npm run regression`：10/10 真檔解析與等價檢查全過。
- 八項體檢 `prepublish_audit.py`：第 1／2／3 圈均 8/8 通過，皆綁 md5
  `0a52ab7d8e4e435af7f86476fccdc8ca`（檢查→再檢查，無需修補）。
- `verify_zip.py`：全新解壓目錄 `_zipcheck_p737_final`，`ZIP VERIFIED`，rc=0；
  包內 `test_vm_profile_crosscheck.py` 也從解包樹跑過 11 passed。
- `build_zip.py --install`：放行記號第 1 圈 md5 與重建位元組相同；桌面與安裝副本
  的 zip md5 都是 `0a52ab7d…`。
- `p180_four_way_md5.py`：第一次 5 處 `MISMATCH`（README／自動化說明／package.json／
  SBOM／SHA256SUMS 的安裝副本還是舊版）。跑 `sync_install.py --apply` 後重跑，
  `MISMATCHES 0`。沒有改動任何產品碼。
- `p269_round_inventory.py`：相對上一包 7,346 entries → 7,359 entries，
  ADDED 13、REMOVED 0、CHANGED 6（README、自動化說明、package.json、SBOM、
  SHA256SUMS、exe）。
- `p318_missing_classify.py`：`not covered by any exclusion or prune rule: 0`；
  `zip but not local: 0`。
- `p550_tscan_zip.py`：rc=0；`OURS` 20 glyphs / 4 files，全部是既有測試中引用上游
  簡體字串的引號內容，本輪沒有新增簡體字進產品文件或測試註解。
- `p729_shipproof.py`：安裝副本與包內樹 `SAME=YES`。

## 強度與深度（如實）

- 強度：`146,242.8 / 146,241.2 = 1.0`，**未達 1.20 門檻**。
  本輪新增的是工具、測試與語料，沒有增加凍結語料上的可計分還原能力；
  沒有調權重、縮分母或換語料。帳本已綁最終包 md5。
- 深度：17 軸對前一日全部 Δ0（`luraph_lifted`、`moonveil_delivered_bytes`、
  `mv2026_states_accounted_for` 等都沒有上升）。沒有虛報 FULL。

## 過程中的兩個如實記錄

1. 第一次自動重建 exe 時，`PermissionError [WinError 32]`：桌面上有兩個
   `Revelune-GUI-v1.1` 行程正開著 `message (8).lua`，占用 exe。我們請使用者關閉後
   才重跑，沒有強制殺掉行程或改安全軟體設定。
2. 重建前依既有鐵律把 `tools/gui/_build` 移入 `bak/p737_gui_build_old` 與
   `bak/p737_gui_build_old2`，沒有刪除任何東西。

## 未啟動的範圍

- 階段二動態快照 hook（需先設計，不在本輪）。
- 階段三～五。
- 沒有改 `decompiler-tools/`、`engines.json` 語意、系統 PATH 或任何既有 zip。

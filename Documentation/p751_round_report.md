# p751 輪次報告 — 階段三第一個有內容的 Pass＋GUI 預設英文四語切換

日期：2026-12-23。使用者 `GO` 指示兩件事：① 接續推階段三（第一個有內容的 Pass，需靜態等效證明，證不出維持 `unproven_lift`）；② 把 exe 開啟時的 GUI 改成預設英文，並能切換中英日（繁簡）。

## 一、做了什麼

### 1. 階段三第一個有內容的 IR Pass：`tools/ir_passes.py`＋`tests/test_ir_passes.py`

- 不同於 `ir_pipeline.identity_pass`，本 Pass 真的改寫程式：把 `1 + 2 * 3` 收成 `7`，但只在可靜態證明的窄域內——僅 `Add/Sub/Mul`，且 `|a|, |b|, |result| <= 2^31`（整數字面量）。
- **靜態等效證明（不執行 Lua）**：
  1. Luau 整數字面量是 int64 子型別；`|a|,|b| <= 2^31` 時 `a+b / a-b / a*b` 絕對值 `<= 2^62 < 2^63-1`，不溢位回繞。
  2. 若解析器視為 IEEE-754 double，`|a|,|b| <= 2^31 <= 2^53` 與結果 `|r| <= 2^31 <= 2^53` 皆精確，double 與整數運算逐位相同。
  3. 兩操作數皆字面量 number，不觸發 metatable、副作用、除零、NaN、Inf。
- **閉環檢查 `verify_fold()`**：`S0→parse→AST0→lift→IR0→fold→IR1→emit→AST1→render→S1→parse→AST2`，要求 (a) lift/emit 無損、(b) 剝位置後 `AST1==AST2`、(c) 每處摺疊過 `check_proof()`、(d) `AST0→AST1` 的結構差異全部落在已證明摺疊點（`_fold_sites` 對上同 location 同 result 的 proof）。四者全過才 `CONSERVED`，任一不符 fail-closed 降 `UNPROVEN`。
- **誠實邊界**：浮點、除法、字串、一元、跨型別、超界一律不摺疊；`CONSERVED/UNPROVEN` 是信心附註，不改 `FULL/PARTIAL/UNRESOLVED` 三態判詞；不執行 Lua、不上網、不改寫輸入。
- 自測 8 案、正式測試 12 案全綠。

### 2. GUI 預設英文＋繁中／簡中／日文切換

- 新增 `assets/gui_i18n.json`：四語（`en` 預設／`zh-Hant`／`zh-Hans`／`ja`）各 54 個鍵，key 集合與 `{placeholder}` 完全一致，附 `lang_names` 四語顯示名。
- 修改 `tools/gui/revelune_gui.py`：
  - `APP_TITLE` 改英文 `Revelune v1.1 — Local Deobfuscator`、`<html lang="en">`；
  - 頂部加語言下拉選單，預設英文，`localStorage`記住選擇，切換時即時重譯所有靜態（`data-i18n`／`data-i18n-html`）與動態（狀態、檔案清單、引擎徽章、日誌）文字；
  - `Api` 後端訊息亦依所選語言本地化（`tr()`），但工具 stdout 與 `<name>_體檢.json`／`<name>_反混淆.lua` 等真實檔名如實保留不翻譯。
  - `build_html()` 純字串注入四語字典並轉義 `</`，不執行任何程式。
- **簡繁守衛和諧**：語言包放在 hygiene 簡繁守衛豁免的 `assets/`（`SKIP_DIR`），`.py` 只留 ASCII 鍵名與繁體註解，故簡中／日文文案不觸發繁體掃描。
- 新增 `tests/test_gui_i18n.py` 14 案（包內無 `tools/gui/` 時自動 7 案 skip、7 案語言包校驗仍跑）；自測注入／JS 語法／四語 key 與佔位符一致／`Api` 本地化全綠。

### 3. 接入與文件

Python suites 30→32，寫入 `package.json`、`verify_zip.py`、README、`Documentation/自動化腳本說明.md`、`Documentation/README_DETAILS.md`、`Documentation/stage3_ir_design.md`。

## 二、紅線守護

- `npm test` rc=0（27 Node suites＋32 Python suites 全綠，約 11.9 分）；hygiene 16/16 通過。
- `p684_readme_bullet_check.py` 13/13 數字全 OK（7,484 entries／391.1 MB unpacked／187.1 MB compressed／189.4 MB file／373.0 MiB／180.6 MiB／包內日期 2026-12-23）。
- 故事三節、ccjvwsod／育成 致謝、作者 ezez.ez／協助者 caomod2077 標示全部保留。
- **A/B 雙格式對照（p746 鐵律）**：核心原始碼 77/77 與上輪發布包逐位元組相同；真實 v15.0 主力樣本 `9eccab05cff67267.lua` 跑 `auto-decompile.py` 得 451,788 B，與 p746 基線逐位元組一致，舊格式未誤傷。

## 三、完整發布鏈（改 README → 重建 exe → 重建 zip）

README／Documentation／GUI 變動 → `build_exe.py` 內嵌 README.md／Documentation／assets，照鐵律先重建 exe（從 PyInstaller CArchive 抽出確認內嵌 `README.md` 與 `Documentation/README_DETAILS.md` 皆為 32 Python suites＋`test_ir_passes`＋`test_gui_i18n`，且 `revelune_core\assets\gui_i18n.json` 四語齊全、預設 `en`）→ bundle → 重建 zip → 封存數字迭代至 0 drift（PyInstaller 非決定性使 exe 大小在 391.05 MB 邊界 ±2KB 抖動）→ 三圈八項體檢 lap1/2/3 全 8/8 → 凍 mtime 立刻 install。

- 桌面與安裝副本 zip 同 md5 `42e929049016df476540008508d53a7e`（7,484 entries／189,370,503 B）；
  SHA-256 `905b714517c446b8aa8db1f4fbec00f0e243b587b230a4f793082816ce7f9484`。
- exe SHA-256 `099b24eec90e436eee0da959fdc5b05a3231a4c47059feef5b9f62c7e7ac78ca`
  （67,038,967 B；CArchive 抽出確認內嵌 `README.md` 為 32 Python suites＋7,484 entries＋
  `391.1 MB unpacked, 187.1 MB`＋`test_ir_passes`＋`test_gui_i18n`，且
  `revelune_core\assets\gui_i18n.json` 四語齊全、預設 `en`）。
- verify_zip rc=0 `ZIP VERIFIED`（包內 `test_gui_i18n.py` # 7 passed 0 failed 7 skipped、
  `test_ir_passes.py` # 12 passed、`test_ir_printer.py` # 19 passed、
  `test_envlog_trace_hook.py` # 16 passed、`test_dialect_syntax_gate.py` # 13 passed）；
  p180 MISMATCHES 0（同步 5 檔後）；p318 未覆蓋 0；p550 rc0；shipproof 兩側各 10/10 PROVEN。
- **首次 verify_zip 在 `shortcut.test.js` 的 `-Refresh` 抓到真實 bug**：robocopy `/E /IS /IT`
  對「大小相同＋時間戳相同」的檔案（如等長的 `old build\n`→`new build\n`）仍當 `Same` 略過，
  等長內容更新被靜默丟棄。修法：`tools/make-shortcut.ps1` 在 `-Refresh` 備份後，只把「套件內也有」
  的目標檔時間戳回撥到 2000-01-01 強制來源勝出，目標獨有檔（自行抓取工具／使用者結果）不回撥、
  不被 `/E` 刪除；鎖定失敗如實記數警告。並在 `tests/shortcut.test.js` 加釘選時間戳的回歸測試
  （`11 tests passed`）。修正後重建 zip（exe 內嵌不含 shortcut 檔，故不重建 exe）、三圈體檢 8/8、
  凍 mtime install、verify_zip rc=0 `ZIP VERIFIED`、p180 0（同步 7 檔）、p318 0、p550 rc0、
  shipproof 兩側各 10/10 PROVEN。桌面只留 `Revelune-20261223.zip`＋`Revelune-GUI-v1.1.exe`。

## 四、邊界與如實

- 窄域常數摺疊 Pass 的 `CONSERVED` 只表示「在上述窄域與證明下數語意守恆」，不是去混淆、不產生三態判詞、不提高凍結語料的可計分還原力。
- GUI 四語只翻譯介面，不翻譯工具輸出、不改判定、不執行不明樣本；`FULL/PARTIAL/UNRESOLVED` 三態與 `PARTIALLY_RESOLVED`/`unproven_lift` 檔頭標記原樣保留。
- 強度／深度如實不灌水。

## 五、強度／深度（如實）

- 強度 `145,047.6 / 145,047.6 = 1.0`，**未達 1.20**。量測對最終包 `e0032ff6ed3f`（shortcut 修復前同內容包，`p751_strength.log`；shortcut 修復只改安裝腳本與測試，不影響凍結語料可計分還原力）。
- 深度對前一日帳本**全軸 Δ0**（16 軸全 0），ledger 同綁 `e0032ff6ed3f`（`p751_depth.raw.log`）。

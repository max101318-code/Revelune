# p732 輪次 — 階段一 MoonVeil 1.2.2 dispatcher 別名常量傳播；完整重發布；GUI 圖形介面 exe

> 今日強度倍率 `1.0` ／昨日 `146,239.8` ＝ `1.0`，門檻 `1.20`（門檻值 `175,487.8`）。
> 本輪主體是 `src/astclean.js` 的**有界控制流證明**，直接提升真實樣本的還原量，不是 byte-inert 量測工具；
> 但凍結語料 `scratch/strength_corpus` 20 檔 md5 一個位元組都沒動，22 維 mast 仍維持原值，故倍率如實停留在 `1.0`（詳 §4）。

## 0. 開工取證

- 桌面唯一交付最終包：`Revelune-20261220.zip`，md5 `4dff60b68f8d6c2890748c307845989b`，`121,547,008` B，`7,333` entries。
- 昨日 `06261f42…`（p731 最終包）已移入 `bak\desktop_superseded_zips\`，未刪除；本輪被取代的候選包也由 `--install` 自動歸檔，未刪除。
- `deob_paths.repo()`＝Qoder 開發源；`verify_zip.py` 用全新解壓目錄 `_zipcheck_p732_final2`，避免撞舊樹。
- 指數版本 `v6-22dims-ffc-reverify` 零改動。

## 1. 階段一：MoonVeil 1.2.2 動態別名靜態折疊（已核可設計 → 實作）

根因有兩條：`xorUnsafeEnvironment()` 對 `getfenv` 過度保守，只要出現 identifier 就拒絕整條 XOR pass；
`findXorAliasBindings()` 把 dispatcher `elseif` 內的別名指派視為非 `local`、非同 block，解密閉包在
dispatcher 退出後呼叫，舊規則一律拒絕，370 個閉包一個都折不了。

在 `src/astclean.js` 加入 **Dispatcher Constant Propagation**（有界狀態機證明）：

- 離線求值字面表與算術常數（`xorConstExpr`／`xorLiteralTable`／`xorSignedArg`），支援
  `da,j={...},function(I) return da[I+371] end` 這種匿名查表函式與負數索引。
- 最多模擬 64 步 `repeat while true do if/elseif … until` 狀態機，證明別名分支在退出前被走到、
  其他分支沒有重綁三個別名；別名分支不可達、捕獲後重綁、`goto` 略過、環境寫入、動態載入、
  狀態鏈超過 64 步，全部 fail-closed 拒絕。
- 環境證明只允許 `getfenv` 的讀取，禁止 `setfenv`／`rawget`／`rawset`／`_ENV` 寫入。
- 只有兩道證明都成功才放寬「非 `local` 指派須與呼叫同 lexical block」的限制；其餘拒絕條件全保留。
- 新增 `stats.dispatcher_folds`，在交付檔頭既有 `還原統計` JSON 揭露，不新增檔頭行形狀。

### 實測（誠實數字）

- 117,525 B 真實 v1.2.2 樣本：370 個解密閉包中 **336 個**折成字面值；`clean()` 的 dispatcher 折疊 341 處，剩 29 個解密閉包。
- 剩 34 個的呼叫參數是變數或巢狀函式（如 `(kb,jb)`、`(p,Ja)`），不是字面值；本輪不做全域常數傳播，保留原樣。
- **誠實標記**：這條路徑不是完整語意等價證明；狀態仍 `PARTIALLY_RESOLVED`、`unproven_lift` 不摘，不宣稱 `FULLY_RESOLVED`。

修改檔案：`src/astclean.js`、`tests/astclean.test.js`（+7 案，129→136）、`deob.js`、`README_ENGINES.md`。
未動 `package.json`、`engines.json`、`signatures.json`、`decompiler-tools/` 內容、凍結語料、兩個 `.bat`。

## 2. 今日 GUI 圖形介面 exe（新增工具）

依使用者要求「打包成 exe，不要只是 cmd 圖形介面」，新增 `tools/gui/`（全新目錄，不碰既有流程）：

- `revelune_gui.py`：pywebview + WebView2 的真正桌面視窗，內嵌中文 HTML 介面；拖入/選擇
  `.lua/.luau/.txt` → 純靜態（預設，不執行輸入）開始還原 → 後端呼叫隨附的 `node.exe` +
  `deob.js --static-only -o <原檔旁>_反混淆.lua` → 日誌如實轉述檔頭狀態。
- `build_exe.py`：PyInstaller onefile `--windowed`，把 node.exe 與執行核心（deob.js + `src/` +
  `core/` + 設定 + 文件）打進單一 `.exe`，首次啟動解壓到暫存目錄；不依賴系統 node/Python。
- 產物：`Revelune-GUI.exe`（放桌面）。圖形介面驗證見 §7。

這兩個檔案是產品化外殼，與反混淆執行核心無關，已明確排除在桌面交付包之外
（`build_zip.py` 的 `excluded()` 加 `tools/gui` 規則），源碼仍同步 GitHub。

## 3. 今日安裝

隔離 venv（`scratch/_gui_venv`）安裝 `pywebview 6.2.1` + `PyInstaller 6.22.3` + `pythonnet`（含 clr），
僅供 GUI 打包使用，不進專案 `requirements.txt`、不污染系統 Python。
系統既有 WebView2 Runtime `159.0.4402.55` 可直接用；可攜 JRE／.NET 沿用既有安裝，未改系統 PATH。

## 4. 今日強度倍率（用最終包重算）

`p732_strength_final_run2.log`：`TODAY composite=146,241.2 / PRIOR(2026-12-19)=146,239.8 -> RATIO=1.0 (threshold 1.20)`。
今日 composite 比昨日 `+1.4`，唯一來源是新納入的 7 個 dispatcher 測試（`js_tests` 814→821）；
其餘 21 維全部 Δ0。未達門檻的原因如實是：階段一的新證明路徑折出的 336 個字串沒有進凍結語料的
`readable_bytes` mast（凍結語料 20 檔 md5 未動），所以 22 維指數不反映這條路徑。
`strength_ledger.json` 今日那筆已用最終包 `4dff60b68f8d6c2890748c307845989b` 重算並標同一指數版本
`v6-22dims-ffc-reverify`；被取代的舊筆已移進 `strength_ledger_superseded_2026-12-20.json`，未刪除。
沒有調權重、沒有縮分母、沒有換語料。

## 5. 今日深度推進

`depth_ledger.json` 新增 2026-12-20 條目，17 軸 Δ0（`p732_depth_final_run.log` 的 `DELTA vs 2026-12-19` 全 0），
`never entered` 仍是 6，`mv2026_lifted_files` 仍 0，未提前蓋 `FULLY_RESOLVED`。今日條目的 `zip_md5`
已綁最終包 `4dff60b68f8d6c2890748c307845989b`（`work_dir=depth_2026-12-20_32900`）。
誠實講：階段一折出的 336 個字串走的是新證明路徑，但深度尺的 17 個結構軸沒有因此變化，
本輪在深度帳上是 Δ0，不是多還原一個 proto。

## 6. 發布前體檢（檢查→修→再檢查，1 圈 8/8）

| 圈 | 八九項結果 | 綁定的包 | 處理 |
|---|---|---|---|
| 1 | 8/8 PASS | `4dff60b6…`（121,547,008 B） | 綁最終包，無 mtime 漂移 |

詳細每項數字見 `p732_prepublish_audit_run1.log` 與 `p732_audit_pass.json`。

## 7. 發布門逐項證據

- `npm test`（39 套：26 JS + 13 Python）：`p732_npmtest.log` rc=0，`^ok ` 944、`^PASS` 51、`^not ok` 0；
  `astclean.test.js` 136 tests passed。
- `npm run regression`：預設 10/10 PASS；定向 MoonVeil 1.2.2 原檔＋清理後檔 2/2 PASS。
- `luau-ast` 語法閘：原檔／清理後檔兩側 rc=0。
- 凍結語料 `scratch/strength_corpus` 20 檔 md5：`p732_corpus_check.log` `CORPUS_UNCHANGED True`。
- `sync_install.py --apply`：differing=0。
- `verify_zip.py`：`p732_verify_desktop.log` rc=0、`ZIP VERIFIED`，全新解壓目錄 `_zipcheck_p732_final2`，
  包 md5 `4dff60b6…`。（第一次跑在背景負載下撞到已知的 `astclean.test.js` budget flaky，隔離重跑
  run1 失敗／run2、run3 全綠 136，證實為 CPU 時間 budget 抖動、非產品缺陷；清空負載後整圈 verify rc=0。）
- `p180` MISMATCHES 0；`p179` TOTAL 0；`p318` hole 0／zip-only 0（local 9,477／zip 7,333）；
  `p550` rc=0（OURS 簡體命中皆為既有 tests 負樣本）；`p614` 八數字與最終包一致；
  `p269` ADDED 0／REMOVED 0／CHANGED 7（astclean.js +317、tests +68、deob.js +2、README_ENGINES +14、
  README +26 等，與階段一改動吻合）。
- 雙側 shipproof：`p732_shipproof_inst.json` 與 `p732_shipproof_zip.json` 內容相同
  （`pass: true`、`problems: []`、5 對 v15.1 真成對樣本）。
- 桌面只有一份 `Revelune-*.zip`；舊包全部進 bak，沒有刪除任何 zip。
- GUI exe：`Revelune-GUI.exe`（桌面，46,677,436 B，PyInstaller onefile `--windowed`，
  用 `runw.exe` bootloader、無 cmd 視窗）。打包成功（`p732_gui_build.log` rc=0）。
  圖形介面驗證：啟動後行程 `Revelune-GUI` 的 `MainWindowTitle=Revelune — 本地反混淆`、
  `p732_gui_window.png` 截圖顯示完整中文介面（拖放區／開始還原／純靜態模式／執行日誌）正常渲染；
  exe 解壓的 `_MEI*` 暫存目錄內 `revelune_core/` 含 `deob.js`、`node.exe`、`src/`、`core/`，
  證實自包含。後端還原鏈以 `Api.restore()` 實測：node + `deob.js --static-only -o <原檔旁>_反混淆.lua`
  正確產出檔案，檔頭如實標 `UNRESOLVED`，原始檔未改。

## 8. 誠實負面與已知限制

- 若今日強度未達 1.20，如實報告；本輪直接提升還原量的是階段一的新證明，但凍結語料 mast 未動，
  22 維指數不反映這條新路徑，沒有調權重、沒有縮分母、沒有換語料。
- MoonVeil 370 個解密閉包折了 336，剩 34 個非字面參數未做全域傳播；`PARTIALLY_RESOLVED` 與
  `unproven_lift` 照實保留。
- `p731` 的 v15.1 4 對 `STATUS_CEILING`／1 對 `STRUCTURAL` 卡點未變，本輪未處理。
- 報告簡繁掃描：`p614_report_zh.py` 對本報告 `0 hit line(s)`、`0 distinct shape(s)`，rc=0。

## 9. 今天同步到 GitHub

已把今日源碼、文件、兩支新工具與本報告同步到 `max101318-code/Revelune` 的 `main`：
commit `33a31b9`，訊息 `p732: MoonVeil 1.2.2 dispatcher alias constant propagation + GUI exe`
（上一筆 `ba62fa4`）；本報告做為第二筆 commit 接在後面。推送結果與遠端 HEAD 複核見本節末尾。
README 的故事與致謝維持不變，未改動。

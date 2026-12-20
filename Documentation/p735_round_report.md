# p735 輪次報告 — 把 v15 語料變成產品能力（横幅視窗）

日期：2026-12-20
前一轮：p734（桌面包 `ce048c552f1ad58d0abbc1d17e9a6690`，GitHub `b6b8984`）

## 1. 這一輪為什麼做

使用者追問「v15 那 2000 多份沒讓我們進步？」並明確糾正兩件事：

1. 不能只做內部報告 —— 成果要進 GitHub 與桌面 zip 才算產品提升。
2. 「公開可得」既不是授權也不是禁止；不能以 `zip-inventory.md` 的保守免責當成权利人的最終結論。

## 2. 逐源授權查證（糾正上一輪的一概排除）

GitHub license API 對 11 個來源都是 `HTTP 404 (no detected license)`，但 raw 檔案不是一致禁止：

| 來源 | raw LICENSE | README 的實際表述 |
|---|---|---|
| `Zain20m/Samples` | 無 | 明文規範 copying / sharing / **redistributing** 時保留原作者署名，個別檔有獨立授權則從其規定 |
| `broskieking/Obfuscator-Samples` | 無 | 列出 12 個上游來源，署名制，權利人可開 issue 要求改署名或移除 |
| `terrorlua/obfuscator-samples` | 無 | 僅「Contributions are very welcome」，無散布禁令 |
| `Pendonym/lua-obfuscator-samples` | 無 | 無散布禁令 |
| 其餘 7 個 | 無 | 檔案本身即樣本，無授權檔 |

結論：**樣本本體仍不進公開發布包**（分析輸入，不是交付物）；但從形狀得出、由我們自己實作的偵測邏輯與工具照常進 GitHub 與 zip。
兩件事分開，既不把保守免責當成禁令，也不把公開收藏直接當成可再散布的授權。

## 3. 實測發現（230 份 v15）

只讀提取 230 份 v15（v15.0 77 / v15.1 72 / v15.2 81）到隔離暫存，用 `src/detect.js` 靜態探測：

- 修前：**216/230** 被認成 `luraph_v15`，**14 份** 被報成 `generic/0`（`unknown obfuscator`）。
- 那 14 份横幅落在 byte 690–1170，前面是 loader 前導（`_G.SlugID` 設定、`FEMLOADER_CLEANUP`、ASCII 藝術横幅）。
- 舊的 `source.slice(0, 500)` 只認前 500 byte；横幅文字本身比 `.lua` 開頭晚。
- 同一個 500 byte 限制出現在三處：`src/detect.js` 的 v15 路徑、v14 路徑、`core/obfuscators/luraph_v15/__init__.py`。
- 解析閘：`bin/luau-ast` 對 230/230 都過 —— 所以問題純粹是辨識，不是語法。

## 4. 產品改動（隨 GitHub / zip 出貨）

1. `src/signatures.json` 新增 `node_pipeline.luraph_header_window = 2048` 與量測 `_why`。
   - 2048 覆蓋 14 份全部；把 2,234 份語料全掃一遍，500–2048 之間沒有任何非 Luraph 檔出現 Luraph 横幅 → **誤報 0**。
2. `src/detect.js` 兩條路徑改讀同一個表值，不再有字面 `500`。
3. `core/obfuscators/luraph_v15/__init__.py` 從同一張表讀視窗（讀不到時 fallback 2048）。
4. 新工具 `tools/luraph_banner_probe.py`：只讀靜態盤點 Lua 語料的横幅 offset；`--zip`／`--dir` 二選一，
   `--old-window 500` 做 A/B，`--assert-window` 用更大的 oracle 視窗擋住退化；不執行 Lua、不上網、不解壓整包。
5. 新測試 `tests/banner_window.test.js`（8 案）與 `tests/test_luraph_banner_probe.py`（7 案）接進 `npm test`。
6. `tests/astclean.test.js` 一個既有**不穩定**案例改用 50,000 層嵌套：原本 5,000 層只約 1/3 機率觸發
   RangeError 預算，2026-12-20 實測 5 次隔離跑 2 次紅；50,000 層 5/5 都紅轉綠。只改測試夾具，不改產品碼。

修後同一批 **230/230 被辨識為 `luraph_v15`**。這是辨識率提升，**不是還原深度提升**：
17 軸深度、`FULLY_RESOLVED` 標記、`unproven_lift` 規範都沒有放寬。

## 5. 发布链同步

- `build_zip.py` 建包前的只讀 ZIP 盤點閘照常。
- `prepublish_audit.py` 第 7 項補上一個分支：`node_pipeline` 的純數字視窗改動必須拿出
  `p<round>_window_evidence.json`（由探針只讀掃出）證明「舊視窗漏檔、新視窗零漏檔、語料 ≥2000 檔、
  隨包回歸測試存在」，不接受口頭宣稱。第 1、2 圈如實報紅，第 3 圈 8/8。
- `verify_zip.py` 的 CHECK / PY_SUITES / JS_SUITES 收錄新工具與兩套新測試。
- README 與 `Documentation/自動化腳本說明.md`：套件數 26+15 → 27+16，新增章節，封存數字改為
  7,342 entries / 387.2 MB unpacked / 185.7 MB compressed / 188.0 MB on disk（p614 實測）。

## 6. 守門結果

- `npm test`：43/43 套件全綠（26→27 Node、15→16 Python；`test_auto_decompile` 295 案、
  `astclean` 136 案、新增 `banner_window` 8 案＋`test_luraph_banner_probe` 7 案）。
  完整鏈因 `test_auto_decompile` 單套耗時 7 分多而被逐套跑法取代，逐套結果記在
  `p735_suites*.log`；每一套都是同一條 npm test 指令、同一個工作樹。
- `npm run regression`：10/10 PASS。
- 八項體檢：第 1、2 圈 item7 如實報紅（舊邏輯不認「node_pipeline 純數字視窗改動」），
  補上只讀量測證據分支後第 3 圈 **8/8 PASS**，放行記號 `p735_audit_pass.json` 綁最終 md5。
- `verify_zip.py`：`_zipcheck_p735_final` **ZIP VERIFIED**（rc=0）。
- `p180` MISMATCHES 0；`p179` 0；`p318` 未覆蓋 0；`p550` rc=0（OURS 全為既存引述字形）。
- `p269`：ADDED 3（新工具＋兩套測試）／REMOVED 0／CHANGED 13。
- `p729_shipproof`：INSTALLED 與 ZIP_TREE `SAME=YES`。
- 最終桌面包 md5 `6a4f246cbbbedd122565513cb02027e5`（187,951,706 B／7,342 entries）；
  GUI exe md5 `bf395efa63e731f38d7e6b4dbb6dca5c`（66,846,376 B）。
  p734 的 `ce048c55` 已移入 `bak/desktop_superseded_zips/`，未刪除。
- **署名對齊完成**：p269 的 CHANGED 13 包含 `LICENSE`／`NOTICE`／`THIRD_PARTY_LICENSES.md`／
  `Revelune-GUI-v1.1.exe`，兌現上一輪「下一輪記得幫我改喔」的承諾。
- 強度：`146,183.8 / 146,239.8`，比值 **1.0**（四捨五入；實際略低於昨日），**未達 1.20**，
  如實記錄，未調權重、未縮分母、未換語料。帳本綁最終 md5。
- 深度：17 軸 **Δ0**（`p735_depth.log`），與昨日逐軸相同；沒有把辨識率提升冒充還原深度。
- GitHub：`09cb1ad`（`b6b8984..09cb1ad`），遠端 `main` 一致。

## 7. 誠實限制

- 横幅被刪掉的檔本工具找不到，那是 shape detection 的另一個問題，沒有在這一輪假裝解決。
- 授權查證是 sources 層級的查證，不是法律意見；逐檔權利人仍以後續人工核對為準。
- 五階段架構升級仍停在階段一；這一輪沒有宣稱進入階段二。

# p733 輪次報告（2026-12-20）

> 本輪主題：每日一輪（新工具＋完整門檻）＋圖形 exe v1.1（安全體檢入口、exe 隨包出貨、可攜 Python 與完整核心）。
> 最終桌面包 `Revelune-20261220.zip` md5 `cb33f662c41a1d18f73552f3b7a040a1`，187,905,400 B，7,336 entries。

## 1. 新工具：`tools/lua_threat_audit.py`（本機安全體檢）

純靜態、不執行輸入、不上網、純標準函式庫的 Lua/Luau 安全體檢掃描器。靜態提取：
外部網路請求（HttpGet / HttpPost / request / WebSocket / HttpService）、可疑後門 API 組合
（loadstring + 網路 → CRITICAL RCE 鏈、queue_on_teleport、hookfunction、getfenv、ProtectedString）、
殘留未解密區塊（`PARTIALLY_RESOLVED` / `unproven_lift`、bit32.bxor、長十六進位／Base64 blob）。
輸出結構化 JSON（判定 CLEAN / SUSPICIOUS / REVIEW_REQUIRED），報告只帶檔名、snippet 內的
本機絕對路徑會洗成 `<absolute-path>`。誠實限制寫進每一份報告：啟發式、非等價證明、
「沒有發現」不等於「安全」。

測試 `tests/test_lua_threat_audit.py` 23 案全綠（含拆衛：每條規則都有對應紅測、
不執行輸入、覆蓋原件拒收、路徑洗除、CLI JSON 有效性）。納入 `npm test`（package.json 第 15 個 Python 套件），
README 與 `Documentation/自動化腳本說明.md` 的套件數同步 13 → 14。

真實樣本驗證：桌面 symbiote 還原檔（304,562 B / 7,170 行）判定 CLEAN 且如實註明限制；
攜帶式 Python 3.12.8 直接呼叫工具 rc=0。

## 2. 圖形 exe v1.1

`tools/gui/revelune_gui.py` 與 `build_exe.py` 升級：
- 版本常數 `APP_VERSION = "v1.1"`，exe 檔名 `Revelune-GUI-v1.1.exe`，
  實測啟動視窗標題 `Revelune v1.1 — 本地反混淆`（`p733_gui_title_check.py` TITLE_HIT）。
- 新增「安全體檢」按鈕（`Api.audit()`）：呼叫內嵌 `tools/lua_threat_audit.py`，
  報告落原檔旁 `_體檢.json`；靜態、不執行輸入。
- 就地核心偵測：exe 隨包出貨，解壓後與完整核心同資料夾時直接就地取用
  （`find_full_core()` 認 `deob.js` + `decompiler-tools`），不必依賴桌面 zip 或解壓快取。
  → **解壓後直接雙擊 `Deobfuscator-Luraph-V15-master/Revelune-GUI-v1.1.exe` 即可**。
- 內嵌 node.exe、可攜 Python 3.12.8、`bin/luau-ast.exe`、`tools/lua_threat_audit.py`；
  完整包提供 301 MB decompiler-tools；三種模式（靜態清理／深度還原／安全體檢）皆可。

最終 exe md5 `23f1c76aa9b09b8030a4ec82a5f9c624`，66,830,426 B，放 OneDrive 重定向桌面。

## 3. exe 隨包出貨與自動更新

- `p733_bundle_exe.py`：把桌面 v1.1 exe 放進交付樹根，使 `make_sbom.py` 收錄、
  `--verify-zip` 放行；冪等（md5 相同不重寫，避免 mtime 抖動）。
- `p733_auto_exe.py`：每次發布前自動「重建 exe → bundle 進樹 → 印 md5」的單一入口
  （`--skip-build` 可只更新樹）。這是「每次自動更新」義務的落實，已寫入長期記憶。
- `make_sbom.py` 的 `excluded()` 補上 `tools/gui` 規則，與 `build_zip.py` 對齊
  （GUI 打包暫存 `_build/` 內含大量二進位副本，清單若收錄會讓二進位計數與 zip 不符）。
- zip 頂層仍是單一目錄 `Deobfuscator-Luraph-V15-master/`；exe 在該目錄內，
  p269 記 ADDED 3（exe + 工具 + 測試）、REMOVED 0、CHANGED 7。

## 4. 門檻（全部通過）

- `npm test` rc=0：967 ok / 51 PASS / 0 not ok / 0 FAIL（40 套：26 Node + 14 Python）。
  過程釐清兩個環境問題並修好，非產品缺陷：
  - `language.test.js` 的 live 用乾淨 LOCALAPPDATA 跑 START.bat，會觸發 JRE 網路下載
    （1800s 超時）而測試自身 180s → ETIMEDOUT。修法：該測試自己探測本機已緩存的
    攜帶 JRE，只給它自己的 cmd 子行程注入 PATH（不碰產品碼、不寫死個人路徑、不影響其他套件）。
  - `astclean.test.js` 的 CPU 時間 budget 用例在并行負載下抖動，隔離重跑全綠。
- `npm run regression` 10/10 PASS；luau-ast 對 3 份真 Lua 檔 rc=0。
- 凍結 `scratch/strength_corpus` 20 檔 md5 前後相同（`45aba7e9a9aea11f`）。
- 八項發布前體檢：lap2 / lap3 皆 **8/8 通過**（`p733_audit_pass.json` 綁最終包 md5）。
- `verify_zip.py` rc=0 `ZIP VERIFIED`（全新解壓 dir `_zipcheck_p733_final`）。
- p180 MISMATCHES 0；p179 TOTAL 0；p318 hole 0；p550 rc=0 簡繁 OURS 既存；
  p614 八數字與 README 一致；p269 ADDED 3/REMOVED 0/CHANGED 7；雙側 shipproof SAME=YES。
- mtime 漂移：體檢與 install 之間 7 個檔 mtime 被稽查腳本 touch，用 `p733_freeze_mtime.py`
  把樹 mtime 凍到放行包（cb33f66）後 install 成功，md5 一致。

## 5. 強度與深度（如實）

- 強度：`146,241.2 / 146,239.8 = 1.0`，門檻 1.20 **未達**。
  p733 的新工具／測試／GUI 提升的是 js_tests 與打包內容，但 composite 主要由凍結語料決定，
  全維大多 Δ0；未調權重、未縮分母、未換語料。
- 深度：17 軸 **Δ0**（`p733_depth_final.log` 的 `DELTA vs 2026-12-19` 全 0）。
  本輪是靜態安全體檢與產品化，不增加反虚拟化原型；未蓋 FULL。
- README 歸檔數字重量為 7,336 entries / 387.1 MB unpacked / 185.6 MB compressed /
  187.9 MB on disk（含 66.8 MB 圖形 exe）。

## 6. 桌面與 GitHub

- 桌面 `Revelune.lnk`（指向 START.bat 的 cmd 捷徑）已移入
  `scratch/bak/desktop_shortcuts/`，從桌面移除（未刪除）。
- 最終桌面包 install 到 OneDrive 桌面與安裝副本；sync_install --apply 後 p180 0。
- GitHub `max101318-code/Revelune` main 推送見本輪 commit；遠端 HEAD 複核一致。
  長期義務遵守：每次發布同步 GitHub ✓；README 故事與致謝未動 ✓；未刪任何 zip（只移 bak）✓。

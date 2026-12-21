# p738 輪次報告 — 強度四目標的如實盤點與 Obscura 真實提升

日期：2026-12-21
起點：使用者問「強度為啥都沒增加」，並要求把四個維度一起拉：
`obscura UNRESOLVED→PARTIAL`、`brand_fp_files 34 降`、`shell_residue_markers 1→0`、
`conservation_never 6 降`。盤點後使用者選「真實能力路徑」：只攻 A，B/C/D 如實保留，
且明確要求「偵測器對這些樣本變瞎不行」。

## 一、四目標逐項盤點（只讀，附源頭）

### A. obscura UNRESOLVED → PARTIAL — 可真做，已做
- 種子常數與密文表從殼裡抽得出來，解密器是自包含純函式。**Python 重算同一套算術**
  就能解出明文，`number`／`unreachable`／`shadow`／`sum=`／` fib10=`／` idx=`／`nil`／
  `CFF Error: Invalid state` 都對上了原始程式。
- 從前 obscura 因為「樹裡沒有對應引擎」走直通路，一個字串都沒解就 `UNRESOLVED`（#198）。
  現在有真實還原動作，交付檔頭如實改 `PARTIALLY_RESOLVED`／`unproven_lift`。
- CFF、不透明謂詞、死碼、VM 層全都在檔裡，證明不了完整等價，**永不蓋 FULLY_RESOLVED**。
- 簽名表認 obscura 的規則一個字沒動：真實 5,414 B 殼 `--detect` 仍回 `obscura`，
  deobx 96 案全過（含「具名殼永不當未保護交付」）。**偵測器沒有變瞎**。

### B. brand_fp_files 34 → 降 — 如實不做
- 34 個全部在 `decompiler-tools/` 下，是上游工具**隨附的混淆樣本**
  （`*_obfuscated.lua`、`SON.LUA`、`v14.7.txt`、`test_samples/…`）與自述檔 `SOURCE.txt`。
  偵測器在這些檔裡認出品牌是**正確的**，不是產品缺陷。
- strength 把它算 FP，是 `FP_SKIP` 規則沒覆蓋這些樣本目錄名。要降只能：
  改尺（改 `FP_SKIP` 並回溯重算所有歷史日）或讓偵測器對這些樣本閉眼。
  後者正是使用者明令禁止的退步；前者是尺漲不是能力漲。**兩條都不做。**

### C. shell_residue_markers 1 → 0 — 如實不做
- 唯一命中是 `sample/output/5ae248d6527b5c01.lua` 裡原始混淆檔自帶的橫幅。
  那份交付檔頭自己就寫「完全沒有被去虛擬化，混淆仍原封不動」，所以記號在是**誠實的**。
- 刪橫幅等於掩蓋「沒還原」的事實；**不做**。

### D. conservation_never 6 → 降 — 真實上限，如實不做
- 9eccab 的深度追蹤在 `table.create`／`buffer.create`（size out of range）就 crash
  （見 log：`script error: invalid argument #1 to 'create'`），6 個 proto 被捕獲並靜態提升
  進交付（`proto_*_captured_never_entered`），但**沒有任何被追蹤指令進入它們**。
  `never_entered=6` 是如實的執行期覆蓋上限，不是 bug。
- `unreached_protos` 的 guard 更不能去掉：那會把 PARTIAL 悄悄升級成 FULLY（測試逐項釘住）。
- `anti_sandbox_probe` 對 9eccab 回 `NO_ENV_DEPENDENCY_FOUND`，這不是反沙盒陷阱，是目標腳本
  自己的執行期錯誤。**不虛報、不改帳本、不動 guard。**

## 二、A 的實作與驗證

新增 `tools/obscura_lift.py`（純標準函式庫）+ `tests/test_obscura_lift.py`（27 案）+ 註冊：
- `auto-decompile.py::discover_tools()` 註冊 `obscura_lift`（`unproven_lift=True`）。
- `src/signatures.json::tool_order.by_verdict.obscura = ["obscura_lift"]`（終點步驟，
  避免被 `main_launcher` 的品牌規則重蓋成 UNRESOLVED；該規則由 deobx 測試釘住，不可動）。
- 解密是重算不是 eval：測試用「寫 EXECUTED 檔」的惡意殼驗證**沒有執行副作用**。
- 排版用本樹自己的 `luafmt.format`，並用 `equivcheck.conserved` 確認 token 等價；
  Node 不在就退回原文（仍誠實，只是行數少）。
- luau-ast 解析閘 rc=0；delivery grade=PARTIAL。

## 三、門檢（全部跑在最終包上）

- GUI exe 重建：`Revelune-GUI-v1.1.exe` md5 `e8162f7c33392544c18536e09c9d305f`，66,849,950 B。
- 最終桌面包 `Revelune-20261221.zip`：md5 `0514f6dac9cd6481cdf9649836f946f4`，188,108,780 B，
  7,361 entries；387.7 MB unpacked／185.8 MB compressed stream／188.1 MB 檔案。
- 八項體檢三圈全部 **8/8**：`p738_audit_pass.json` 三圈都綁同一包 md5（`0514f6da`）。
  - 中途 item8 曾 7/8：`src/signatures.json` 被 `json.dumps(indent=2)` 整體重排，
    歷史稽核腳本的固定 needle 對不上。已從 GitHub 工作副本還原原格式，
    只最小插入一行 `"obscura": ["obscura_lift"]`；`p179` 從 14 個問題回到 0。
- `verify_zip.py` 在全新解壓目錄 `_zipcheck_p738_C1`：**ZIP VERIFIED**。
  - 正規 `_zipcheck` 曾對 `auto-decompile.bat` 回 `PermissionError`（防毒干擾），
    改用腳本既有 `DEOB_VERIFY_EXTRACT` 環境變數指定新目錄，未改任何產品檔。
- 四方一致 `p180` MISMATCHES 0；盤點 `p269` ADDED 2／REMOVED 0／CHANGED 9；
  盤點新增的 2 檔是 `tools/obscura_lift.py` 與 `tests/test_obscura_lift.py`。
  遺漏分類 `p318` 未覆蓋 0；簡繁 `p550` rc=0；出貨證明 `p729` SAME=YES。
- 繁簡守衛 16/16；`test_auto_decompile` 295 passed（單套隔離跑，rc=0）。
- regression 10/10（真實 1.77 MB 樣本在內）。
- 其餘 Node／Python 套件逐套跑（避免完整 npm test 鏈的已知資源爭用）。
- deobx 96/96（品牌安全與 #198/#199 全過）。

## 四、強度的如實結論（關鍵）

**A 是真實能力提升，但這把強度尺量不到，甚至會倒退。**

- 舊交付：7,025 B / 172 行 / `UNRESOLVED`（未破解的殼，單純排版）。
- 新交付：5,823 B / 171 行 / `PARTIAL`（15 個字串解成明文）。
- 位元組差 −1,202：base64 密文比明文長，解密後**合法地變短**。尺的
  `readable_bytes`（權重 1.0）與 `readable_lines`（權重 1.0）把這記成退步；
  只有 `unresolved→partial` 的 +9 分回來，淨約 −1,185。
- 這正是先前跟使用者解釋過的同一個結構性問題：這把尺用「交付位元組數」當強度代理，
  凡是「把編碼還原成較短短明文」的真實提升，在它眼裡都是變小。
- 使用者選了「如實出貨倒退」，沒有灌水位元組、沒有調權重、沒有縮分母、沒有換語料。

## 五、最終帳本與量測限制（如實）

- 最終包入账：`144,988.7 / 146,241.2 = 0.991`（門檻 1.20，**未達**）。
  账本绑最终包 md5 `0514f6dac9cd6481cdf9649836f946f4`。
- 維度變化：`readable_bytes 133,997→132,792`、`partial_count 6→7`、
  `unresolved_count 1→0`；`brand_fp_files 34`、`shell_residue_markers 1`、
  `conservation_never 6` 三項照使用者決定如實保留。
- `py_tests` 這一筆記 **0**，是量測限制不是產品失敗：強度尺的 `py_test_count()`
  對包內 `tests/test_auto_decompile.py` 只給 600 秒，本輪在最終包全新解壓副本上
  復現（`p738_pytests_recheck2.log`）確定 **TIMEOUT wall 600.1**；同一套測試在
  開發樹隔離跑是 **295 passed**（`p738_tad.log`）。不為了一筆分數改尺的 timeout
  或回溯重算歷史日，所以它讓這次的退步看起來更多，方向仍然保守。
- 深度 `depth_measure.py --zip` 最終包 rc=0，17 軸 Δ 全 0（`p738_depth.log`）。
- 第一次強度跑完在收尾 `shutil.rmtree` 撞沙箱批量刪除確認、沒寫账本；改帶
  `--keep-extract` 重跑才入账，舊解壓目錄一律移入 `bak/`，沒有刪檔。

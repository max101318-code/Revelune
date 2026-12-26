# p772 輪次報告 — 真實 v15.1 A/B 差距＋純靜態結構探針落地

## 一、起點：使用者提供的三份真實檔 A/B（離線比對）

使用者提供原碼 `message (10).lua`（Luraph v15.1、8,066,447 B／2 行）、
我們輸出 `message (10)_反混淆_反混淆.lua`（9,357,113 B／23,438 行）、
別人輸出 `message (5).txt`（13,439 B／322 行，ObfuscX bot 7.0），要求比較差距。

**量測結論（如實）**：

- 我們檔頭自己標 `UNRESOLVED (未還原)` 與「行為追蹤沒有產出，所以這支檔案完全沒有被去虛擬化」。
- 把我們輸出去掉標頭、去空白後與原碼逐字比：8,044,159 字元中只有 9 處多餘括號
  （18 字元）被 astclean 拿掉，其餘完全相同；227 個 `rPy[...]` 常數表條目一項未動。
  等於交付的是「排版後的原殼」，**0 還原**。
- 原碼／我們輸出中 `JUNKIE`、`SCRIPT_KEY`、`No script key provided`、`jnkie.com`、
  `HttpGet`、`CoreGui` 全為 0 次；別人輸出分別為 50／51／51／1／1／102 次。
  別人拿到的是 VM 解開後的真實 loader／key-check 邏輯；`Vector3.new` 在原碼常數表
  `rPy[1264]=(Vector3.new)` 確實存在，與別人輸出對得上，屬同一支樣本的真還原。

**靜態成因（本輪補上的證據）**：

- `vmmap.find_dispatchers` 找到 4 個派發迴圈，但 `vmmap.maker_info` 找到 0 個 classic VM 模型；
  這支 v15.1 的外層 maker 有 17 個參數（含重名），派發迴圈包在再多 1–2 層巢狀函式裡，
  `maker_info` 只看「最近一層 ≥2 參數函式的下一層」因而漏掉。
- 放寬到外層 maker 後能建出 4 個 `VMModel`，但 `_find_state_vars` 認出 **0 個 state_vars**；
  `devirt.lift_program` 需要 `Dump`（`PROTOS`／`FORCE`／`UNSCRAMBLED`）與狀態變數才能跑多輪常數請求，
  所以 `deob.js` 在追蹤失敗時走 `staticFallback(..., 'hdrTraceFailed')`，退回 UNRESOLVED。

**邊界**：Open source 路線不執行不明樣本、不模擬真實 Roblox 用戶端、不連外網；
使用者私人 VIP 的 Hook 模式（20:39 自改）屬同一紅線，本輪不執行、不移植、不代維護。
三份真實樣本只做離線比對，**沒有放進公開包、exe、GitHub 或任何測試夾具**。

## 二、本輪落地：純靜態 v15.1 結構探針

新增 `tools/luraph_v151_static_probe.py`＋`tests/test_luraph_v151_static_probe.py`
（Python 套件 47→48），只讀文字並呼叫自帶 `bin/luau-ast.exe`：

- 量派發迴圈（op／arr／pc）、外層 17 參數 maker 與派發迴圈的巢狀間距、
  classic／outer VM 模型數、`state_vars` 數、`rPy[...]` 常數表分布
  （entries／functions／literals／expressions）。
- `verdict` 固定 `STATIC_ONLY_NO_LIFT`（信心附註，**不是**三態判詞），
  `trace_required=true` 如實指出仍須行為追蹤或純靜態 VM 狀態變數還原；
  不執行 Lua、不連網、不產出還原腳本、不改輸入。
- `origin=probe://<sha256>` 綁定報告；AST 剖析失敗時 fail-closed。
- 自測 8/8、單測 8/8（全用合成夾具，無真實樣本內容）；
  `verify_zip.py` 的 `PY_SUITES` 收錄這支，在交付位元組上實跑 8/8。
- 對上述真實 v15.1 殼的離線量測（只記結構與位元組數，不落樣本本體）：
  8,066,447 B／3 行、4 個派發迴圈、227 個 `rPy` 條目（124 函式／6 字面值／97 運算式）、
  classic_vms=0、outer_vms=4、state_vars=0、trace_required=true。
- 文件同步：`README.md`（48 Python suites、entries 7,985、量測日 2026-12-27）、
  `package.json`、`Documentation/自動化腳本說明.md`、`Documentation/README_DETAILS.md`。

## 三、發布鏈實測

- `npm test` rc=0（50m57s，27 Node＋48 Python 全綠，含 `test_luraph_v151_static_probe.py` 8/8、
  `hygiene.test.js` 16/16）。
- 第一個候選（`f6b45545…`）被 `p684` 擋下：跨日使量測日由 2026-12-26 變 2026-12-27 →
  依鐵律改 README 日期 → 重建 exe `157f699443cedb95841d89186e36c8cf`（67,068,228 B）→
  重建 zip（`f93c274a1d95…`、7,985 entries／191,142,374 B）→ `p684` 13/13、0 drift。
- 體檢三圈各 8/8（`p772_audit_lap1–3.out`，三圈 md5 同為 `f93c274a1d95…`）→
  `p746_freeze_mtime.py` → `build_zip.py --install --round=772` 放行。
- `verify_zip.py` rc=0／ZIP VERIFIED（10m01s，extract `C:/Users/user/AppData/Local/Temp/vz_p772`，
  log 內 `py test_luraph_v151_static_probe.py: 8 tests passed`）。
- `p180` MISMATCHES 0／`p179` TOTAL NEEDLE PROBLEMS 0／`p318` unexplained 0、zip-only 0／
  `p550` 僅既有 fixture／`p684` BULLET OK 13/13／`p772_shipproof.py` SHIP_TREE_PROOF PROVEN
  （含 `V151_STATIC_PROBE_OK`、`PRIVATE_VIP_GUARD_OK`、桌面源碼乾淨、加密 exe `dd8574d2…` 未變）。
- **強度**：`145047.0 / 145047.0 = 1.0`（門檻 1.20，**如實未達**）；本輪是靜態診斷能力，不進凍結語料、不調權重／分母／語料。
- **深度**：16 軸 Δ0（`_p772_depth.log`）；維持 `unproven_lift`，不碰三態判詞，不聲稱該 v15.1 樣本已還原。

## 四、交付與同步

- 乾淨開源：`Revelune-20261227.zip`（7,985／191,142,374 B／`f93c274a1d95…`）與
  `Revelune-GUI-v1.1.exe`（`157f6994…`）歸檔 `乾淨開源版/`，與 `_zipbuild.zip`、
  安裝副本三側一致；桌面 `Revelune-20261226.exe` 同步為本輪乾淨 exe。
- 私人 VIP：桌面 `Revelune-20261227(VIP).zip`（7,989 entries／207,961,613 B／md5 `2049d0ef79bcd0dbe1a1947f1a5db521`）＝最新 `_zipbuild.zip` 全部條目，
  由 `p772_finalize.py` 動態保留使用者 20:39 自改的全部 11 檔；
  `Revelune-GUI-v1.1(VIP).exe`（75,550,912 B／`4f858dad…`）原樣未動，與 zip 內嵌入 exe 一致；
  舊 VIP 包移 `W\bak\vip_superseded_*`（未刪）。
- GitHub `max101318-code/Revelune` main 同步（`p772_gh_sync.py`）：首筆 commit `ac6a720`（7 個路徑：`tools/luraph_v151_static_probe.py`、`tests/test_luraph_v151_static_probe.py`、`README.md`、`package.json`、`Documentation/自動化腳本說明.md`、`Documentation/README_DETAILS.md`、`Documentation/p772_round_report.md`），local／remote HEAD 一致。

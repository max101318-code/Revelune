# p736 輪次報告 — 靜態 opcode 區間推導 ＋ 反沙盒探針（階段二／四靜態前置）

## 1. 本輪做了什麼

依使用者「加兩個目前最缺的工具，類型，然後完整一輪發布到 GitHub」的要求，挑了兩個
**有真實缺口證據、能靜態證明、能出貨**的工具：

| 工具 | 類型 | 路線對應 | 缺口證據 |
|---|---|---|---|
| `tools/opcode_map_infer.py` | 靜態 VM opcode 區間推導器 | 階段二「由 AST 特徵自動推導 Opcode 映射，減少對寫死 Profile 的依賴」 | 既有 `luauvmp_analyse.py` 只引用上游自報的 `identified opcodes`，我們自己沒有推導能力 |
| `tools/anti_sandbox_probe.py` | 靜態反沙盒／環境檢測探針 | 階段四 Concolic 路徑探索前置 | 既有 `lua_threat_audit.py` 只查外聯與後門 API，不識別環境檢測分支 |

兩支都是純標準函式庫、不執行輸入、不上網、不改寫原件；fail-closed 條件與誠實限制
寫在每份報告的 `honesty` 欄，且由測試鎖住不可拿掉。

### 實測（真實語料，不是合成）
- `opcode_map_infer.py` 對一份 1.6 MB v15 樣本（`_p735_v15/000_…lua`）推出 `while true do if e<=7 …`
  二分判定樹的 **0–16 完整區間**，與該檔自己的比較一致；邊界全部來自檔內比較，非內建表。
- `anti_sandbox_probe.py` 對 `sample/BloxFruit.lua`（191,163 B）抓到 **6 個 PlaceId 白名單值**
  （`2753915549` 等）、**4 個使用者名稱白名單值**（`KXbMrzy` 等）、1 個 `os.clock` 檢查，
  判定 `CONCOLIC_WORTHY`。注入候選值直接來自比較字面量。

### 測試
- `tests/test_opcode_map_infer.py`：16 案（二分樹區間、證據逐區間、default 段、五種 fail-closed、
  CLI 拒收、不執行輸入）。
- `tests/test_anti_sandbox_probe.py`：16 案（PlaceId/Name/UserId/Character 讀取、白名單、
  負數陷阱、debug/os.clock/getfenv、hex 轉換、值上限、誠實標記、CLI 拒收、不執行輸入）。
- 兩支工具各有 `[--self-test]`（14／19 案）。
- 繁簡守衛 `hygiene.test.js` 16/16 綠（修掉一個「准→準」簡字）。

## 2. 階段一補完的調查結論（誠實：本輪未補完）

使用者要求「順便跑第二階段（第一階段還沒補完就補）」。我做了完整只讀調查，結論是
**階段一剩餘 34 處在同一套靜態證明下不可安全折到 370**，理由如下（都有實測證據）：

- 樣本 `moonveil-v1.2.2-sample.lua`（117,525 B，370 個 decoder），現行 `xorDecoderPass`
  折 336，`dispatcher_folds=336`，剩 34。
- 剩 34 處中約 29 處的實參是狀態機局部 upvalue（`(kb,jb)`、`(p,Ja)`、`(gb,_)`、`(P,h)`、
  `(h,Za)`、`(mb,D)` 等）。逐個追蹤發現：在呼叫點前，`jb` 賦值 **0 次**（即 `nil`）、
  `Ja` 0 次、`Za` 0 次、`D` 0 次；其餘多在呼叫點前被賦值多次且帶狀態依賴。
  也就是說這些「第二實參（key）」的值由**執行期狀態**決定，不是靜態可確定的唯一字面量。
- 強行把這些實參當字面量折疊會改變語意（例如把 `key=nil` 當成某個字串），
  這正是原作者保留 `unproven_lift` / `PARTIALLY_RESOLVED` 的原因。我拒絕為湊數字而破壞語意。
- 曾嘗試放寬 `foldOutSafe` 對 `]` 的拒絕（字面量作 table key 時 `]` 是閉合括號，
  直覺上可安全折），實測折疊數仍為 336 —— 那 5 處在更早的 dispatcher 覆蓋範圍守衛就被拒，
  不是 `foldOutSafe` 的問題。該改動**已完整回退**（`src/astclean.js` md5 與備份逐位元組相同）。

一個例外值得記錄：字面量作 table key 的形狀 `t[(function...)("…","…")]` 折成 `t["decoded"]`
在 Lua 語法上合法，若日後要做是獨立且可證的一小塊；但它不在本輪 34 處的實際攔截點上。

## 3. 階段二的調查結論（誠實：本輪只完成靜態前置）

完整階段二要求在 `runtime/envlog.luau`（4,886 行）加「無侵入式初始化快照」，
在 VM 反序列化完成、進入主迴圈前匯出結構化映射表。盤點結果：
- envlog.luau 現有 logging proxy / handler 機制，但**沒有**任何 snapshot / deserialization
  hook 的雛形；這是從零研究，不是接線。
- 變體語料（moonveil_variants/、ib2_variants/）需由 vendored 引擎生成，且鐵律禁止改
  `decompiler-tools/` 內容。
- 依鐵律 1「每次只專注攻克一個子任務，先盤點設計方案再動手」，我不把這塊和本輪工具發布
  擠在一起草率實作。本輪交付的 `opcode_map_infer.py` 正是階段二「AST 特徵推導 Opcode 映射」
  那一項的**靜態落地**，且已進 GitHub 與 zip。動態快照 hook 留待下一輪先出設計方案。

## 4. 守門結果

| 門檻 | 結果 |
|---|---|
| `npm test` | rc=0，1039 個 `ok`、51 個 `PASS`、0 個 `not ok`（43 套全綠）|
| `npm run regression` | 10/10 PASS，rc=0 |
| 八項體檢 | 第 1／2／3 圈皆 8/8，md5 `24876273106cfad2aff7822dc0499b99` 逐圈綁定 |
| `verify_zip.py` | 第 2 次（全新解壓目錄 `_zipcheck_p736_final2`）`ZIP VERIFIED` rc=0 |
| install | 桌面 `Revelune-20261221.zip` md5 `24876273106c…`，與放行包逐位元組相同 |
| p180 / p318 / p550 | MISMATCHES 0 / rc=0 / rc0（簡繁掃的是上游既有行）|
| p269 | OLD 7,339 → NEW 7,346 entries，ADDED 7（含兩支新工具與兩套測試）|
| shipproof | INSTALLED vs ZIP_TREE `SAME=YES` |
| 繁簡守衛 | `hygiene.test.js` 16/16 綠 |

### 關於 Norton 誤報
2026-12-21 07:46 Norton 行為防護把 `auto-decompile.bat` 判成 `IDP.Generic` 並封鎖。
查證：開發樹／安裝副本／GitHub 工作副本／放行包內四份 md5 皆 `696a93059a40f1600c23ebc28129c615`、
SHA256 `d9c438ce53aa68406565f4fb060019c54a3fa9e27165e78510aff6d9dc0c9c3e`（與 SBOM 相符），
檔案未被刪除或改寫。它只是呼叫本機 Python 的 3 KB 批次啟動器，沒有下載／自我複製。
觸發時間正落在體檢／verify 大量 spawn node/python 子行程的窗口，判定為通用啟發式誤報。
第一次 verify 的 6 個 bat 測試失敗即發生在該窗口；單獨重跑同一解壓樹 `295 tests passed` rc=0，
全新解壓目錄整圈 verify `ZIP VERIFIED` rc=0 —— 產品無缺陷，未為此改任何檔案。

### 強度／深度（誠實數字）
- 強度 composite `146,242.7`，前一日 `146,241.2`，比值 **1.0**，**未達 1.20 門檻**。
  帳本綁最終包 md5 `24876273106cfad2aff7822dc0499b99`。本輪兩個工具是**只讀分析工具**，
  不改變反混淆還原能力，所以強度不該上升；沒有調權重、沒有縮分母、沒有換語料。
- 深度 17 軸 Δ0（2026-12-21 vs 2026-12-20 全軸 0）。本輪沒有聲稱任何 `FULLY_RESOLVED`
  提升；`unproven_lift` / `PARTIALLY_RESOLVED` 規範未放寬。

## 5. 桌面包與 GitHub
- 桌面包 `Revelune-20261221.zip`（187,969,502 B，7,346 entries）
  md5 `24876273106cfad2aff7822dc0499b99`；GUI exe `Revelune-GUI-v1.1.exe`
  md5 `88071dd1716f3345ae3cdfbcf553de8c`（66,847,297 B）。
- GitHub commit：`eb14fa8`（兩個新工具＋測試＋文件＋輪次報告），遠端 main 一致。

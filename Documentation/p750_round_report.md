# p750 輪次報告 — 階段三 IR→Lua printer 與方言語法閘接入交付閘

日期：2026-12-23。使用者 `GO` 啟動（末尾多一個引號屬誤觸），依承諾接續推階段三。
本輪補上階段三兩刀：**IR→Lua printer（token 守恆閉環，接 `equivcheck` 的 token signature）**
與**方言語法閘接入統一交付閘**（p747 落地、本輪接上），全程守住「三態只由 parser/equivcheck 決定、
工具只附註 CONSERVED/UNPROVEN、不執行 Lua、不碰三態判詞」紅線。

## 一、做了什麼

1. **`tools/ir_printer.py`（新）**：IR→Lua printer，靜態可證明閉環。
   - `render_ir()`：`ir_pipeline.emit()` 把 IR 還原 AST → `core/luauast.render()` 印成 Lua 文字。
   - `token_signature()`：直接呼叫 `src/equivcheck.js::signature()`，與交付最後一哩同一把尺（`kind:value` 逐 token）。
   - `check_roundtrip(S0)` 建立閉環 `S0 --parse--> AST0 --lift--> IR --emit--> AST --render--> S1 --parse--> AST1`，
     要求三者全過才記 `CONSERVED`：(a) `ir_pipeline.roundtrip(AST0)` 無損；(b) 剝除 `location`／`argLocation`
     後的 `AST0==AST1`；(c) `equivcheck` 顯著 token 簽名 `S0==S1`。任一不成立 fail-closed 記 `UNPROVEN`。
   - **誠實邊界寫死在 HONESTY**：AST/IR 層不保留註解與原始位置、會把字串統一雙引號；
     非規範引號（如單引號）如實降為 `UNPROVEN`，**不放寬檢查器**。CONSERVED/UNPROVEN 是信心附註，
     不改 FULL/PARTIAL/UNRESOLVED 三態判詞；只做靜態語法解析，不執行 Lua、不上網、不改寫輸入。
   - CLI：`--self-test`、`--print <ir.json>`、`--check <source.lua>`、`--token-sig <source.lua>`。
   - 自測 14 案、正式測試 `tests/test_ir_printer.py` 19 案全綠。
2. **方言語法閘接入統一交付閘**：`scratch/prepublish_audit.py` item4 新增 `[4d]`——
   對包內 `tests/fixtures/synthetic_trace/*.luau` 受控合成夾具跑 `tools/dialect_syntax_gate.py --dialect luau`，
   主 parser 失敗才紅、skip 不冒充通過，八項總數不變。本輪體檢三圈實測 `2 夾具 (ok 2, fail 0, skip 0)`。
3. **接入與文件**：Python suites 29→30，寫入 `package.json`、`verify_zip.py`、README、
   `Documentation/自動化腳本說明.md`、`Documentation/README_DETAILS.md`、`Documentation/stage3_ir_design.md`。

## 二、紅線守護

- `npm test` rc=0（27 Node suites＋30 Python suites 全綠，耗時約 11.7 分）；hygiene 16/16 通過。
- `p684_readme_bullet_check.py` **13/13 數字全 OK**（7,480 entries／391.0 MB unpacked／187.1 MB
  compressed／189.3 MB file／372.9 MiB／180.6 MiB／包內日期 2026-12-23）。
- 故事三節、ccjvwsod／育成 致謝、作者 ezez.ez／協助者 caomod2077 標示全部保留。
- **A/B 雙格式對照（p746 鐵律）**：本輪只新增工具／測試／文件，核心原始碼 77/77 與上輪發布包逐位元組相同；
  真實 v15.0 主力樣本 `9eccab05cff67267.lua` 跑 `auto-decompile.py` 得 451,788 B，
  與 p746 基線逐位元組一致（部分還原，未誤傷舊格式）。

## 三、完整發布鏈（改 README → 重建 exe → 重建 zip）

README／Documentation 變動 → `build_exe.py` 內嵌 README.md／Documentation，照鐵律先重建 exe
（`a7e0ca24118a06fd42e93622131375cc`，67,030,855 B；從 PyInstaller CArchive 抽出確認內嵌
`README.md` 與 `Documentation/README_DETAILS.md` 皆為 30 Python suites＋`test_ir_printer`＋
`7,480 entries`＋`391.0 MB unpacked, 187.1 MB`）→ bundle → 重建 zip → 封存數字推進到 0 drift
（PyInstaller 非決定性使 exe 大小在 391.05 MB 邊界 ±2KB 抖動，固定 README=391.0 迭代至不動點）→
三圈八項體檢 lap1/2/3 全 8/8 → 凍 mtime 立刻 install。

- 桌面與安裝副本 zip 同 md5 `533a0bd22389bd2312f9d3fa35bc340a`（7,480 entries／189,346,491 B）；
  SHA-256 `0b1b57d70b853f989af8c885b264409abd2941147edefe85ba1ab64edf6b0950`。
- exe SHA-256 `19ae377f7b842c731e77420dd7d70b98ecd0cfbe899c589ef8ba80899232d076`。
- verify_zip rc=0 `ZIP VERIFIED`（包內 `test_ir_printer.py` # 19 passed、`test_envlog_trace_hook.py` # 16 passed、
  `test_dialect_syntax_gate.py` # 13 passed）；p180 MISMATCHES 0（同步 5 檔後）；p318 未覆蓋 0；
  p550 rc0；shipproof 兩側各 10/10 PROVEN。
- 桌面只留 `Revelune-20261223.zip`＋`Revelune-GUI-v1.1.exe`，上一輪包已由 install 歸檔。

## 四、邊界與如實

- IR→Lua printer 閉環是**表示層＋token 層守恆**，不是語意等價證明，也不是去混淆；
  不保留註解／位置、字串統一雙引號皆如實揭露，非規範引號如實降 UNPROVEN 不放寬檢查器。
  三態判詞完全不受影響。
- 本輪屬階段三工具鏈補完，不增加凍結語料可計分還原力，強度／深度如實不灌水。
- 方言語法閘已接入交付閘，但只查包內受控合成夾具；不執行 Lua、不碰三態。
- 階段三剩餘：第一個真正有內容的 Pass（例如常數摺疊的 IR 版本），並為它做靜態等效證明；
  證明不出來就維持 `unproven_lift`。

## 五、強度／深度（如實）

- 強度 `145,047.6 / 145,047.6 = 1.0`，**未達 1.20**。量測對最終包 `533a0bd22389…`（`p750_strength.log`）。
- 深度對前一日帳本**全軸 Δ0**（16 軸全 0），ledger 同綁 `533a0bd22389…`（`p750_depth.raw.log`）。

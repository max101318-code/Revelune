# 階段三設計 — IR 與 Pass 管線（第一刀：IR 核心＋Pass 骨架＋無損往返閘）

## 一、盤點（2026-12-22 實測）

### 現況
- `src/astclean.js` 是**位元組守恆**的清理器：tokenize→常數折疊→精確字串拼接，
  安全合約是「只做語意守恆的重寫、解析失敗就零編輯」。它不是 IR，沒有跨工具可交換的
  中介表示，也沒有 Pass 管線。
- `core/luauast.py::parse()` 呼叫 `bin/luau-ast.exe`，輸出 luau-ast 原生 AST JSON
  （`AstStatBlock` / `AstStatLocal` / `AstExprBinary` / `AstExprConstantNumber` …），
  每個節點帶 `type` 與 `location`（`行,欄 - 行,欄`）。這是本刀 IR 的輸入形狀。
- `src/equivcheck.js` 證明的是「空白更動不改 token 序列」——它是**文字層**的最後一哩，
  不是 IR 層的等價證明。
- 階段二已交付靜態前置、離線事件流、雙軌橋接、可重複基準；但那些都停在「報告／事件」層，
  沒有可以讓後續 Pass 操作的結構化表示。

### 缺口
1. 沒有一個**各方共用、可序列化、可指紋**的 IR 資料結構。
2. 沒有 Pass 協定：無法表達「這個轉換是否語意守恆」，也無法累積 provenance。
3. 沒有一個**可靜態證明的無損檢查**：把 AST 抬升成 IR 後，憑什麼相信沒丟欄位。

## 二、裁決（本刀範圍）

1. **IR 是表示，不是去混淆**。抬升（lift）只做忠實正規化，不改任何節點語意；
   本刀唯一的 Pass 是 identity。IR 不產生 FULL/PARTIAL/UNRESOLVED 判詞。
2. **無損往返做為可證明的不變量**：`emit(lift(ast))` 與原 `ast` 的正規化位元組必須相同
   （`json.dumps(sort_keys=True)` 的規範形式）。任一欄位被丟、被改、順序被動，往返就失敗，
   fail-closed。這不需要執行 Lua、不需要 luau-ast 二進位、不需要 tokenize。
3. **Pass 協定帶誠實標記**：`equivalence ∈ {preserved, unproven}`。只有 `preserved`
   且往返守恆的 Pass 才能讓結果記 `CONSERVED`；任何 `unproven` Pass 立刻把結果降為
   `UNPROVEN`。`CONSERVED/UNPROVEN` 是信心附註，**不是**三態判詞。
4. **額度與深度上限**：node/depth budget 防止惡意深巢造成資源耗盡；超額直接拒絕。
5. **printer 往後一刀**：本刀的 `emit()` 是「IR→AST JSON」的結構還原，用來證明無損；
   「IR→Lua 文字」的 printer 與方言語法閘是下一刀，不混進來。

## 三、落地

- `tools/ir_pipeline.py`：純標準庫。IR schema `revelune.ir/1`；`lift()` / `emit()` /
  `roundtrip()` / `apply_passes()` / `dump_ir()` / `load_ir()` / `fingerprint()`；
  identity pass 內建；`--self-test` 與 CLI。
- `tests/test_ir_pipeline.py`：自跑單測，涵蓋往返無損、欄位守恆、list 節點、深巢、額度、
  pass 軌跡、unproven 降級、指紋穩定、判詞不污染。

## 四、邊界（誠實聲明，寫死在 HONESTY，不準拿掉）
- 本工具量的是「AST↔IR 往返是否無損」，這是表示層的正確性，**不是**語意等價證明。
- identity pass 不改程式；未來的轉換 Pass 若宣稱 `preserved`，必須另外提出靜態證明，
  否則只能標 `unproven`。
- 本工具不執行 Lua、不上網、不改寫輸入檔、不改 `FULL/PARTIAL/UNRESOLVED` 三態判詞。

## 五、下一刀（尚未啟動）
本刀已由 `tools/ir_pipeline.py`＋`tests/test_ir_pipeline.py` 落地（p744）：IR schema
`revelune.ir/1`、無損往返閘、Pass 骨架、identity Pass、指紋與額度；自測 16 案、單測 22 案全綠。

p747 與 p750 已補上兩刀：
- **方言語法閘**——`tools/dialect_syntax_gate.py`＋`tests/test_dialect_syntax_gate.py`
  落地（p747，自測 10 案、單測 13 案全綠），並於 **p750 接入統一交付閘
  `prepublish_audit.py` item4 `[4d]`**：對包內受控合成夾具實際跑這道閘，主 parser 失敗才紅、
  skip 不冒充通過，八項總數不變。
- **IR→Lua printer**——`tools/ir_printer.py`＋`tests/test_ir_printer.py` 落地（p750，
  自測 14 案、單測 19 案全綠）。`render_ir()` 把 IR 經 `emit()` 還原 AST 再交
  `core/luauast.render()` 印回 Lua；`check_roundtrip()` 建立靜態可證明閉環：
  `S0 --parse--> AST0 --lift--> IR --emit--> AST --render--> S1 --parse--> AST1`，
  要求 lift/emit 無損、剝除 location 的 `AST0==AST1`、且 `src/equivcheck.js` 的
  顯著 token 簽名 `S0==S1` 三者全過才記 CONSERVED。接 equivcheck 同一把尺，不執行 Lua、
  不上網、不改寫輸入；註解與原始位置不保留、字串統一雙引號皆如實揭露，非規範引號
  如實降為 UNPROVEN 不放寬檢查器；CONSERVED/UNPROVEN 是信心附註，不碰三態判詞。

p751 已補上第一個有內容的 Pass：
- **窄域整數常數摺疊 Pass**——`tools/ir_passes.py`＋`tests/test_ir_passes.py` 落地（p751，
  自測 8 案、單測 12 案全綠）。只摺疊 Add/Sub/Mul 且 |a|,|b|,|result| ≤ 2^31 的整數常量；
  以 int64 不溢位與 IEEE-754 double 精確表示的雙重論證提出靜態等效證明，並以
  `S0→parse→lift→fold→emit→render→S1→parse` 閉環＋結構差分確認每個改寫都落在已證明摺疊點，
  越域（浮點、除法、字串、一元、跨型別、超界）一律 fail-closed 降 UNPROVEN。
  CONSERVED/UNPROVEN 是信心附註，不碰三態判詞、不執行 Lua、不上網、不改寫輸入。

同時 p751 將 GUI 介面預設改成英文並支援繁中／簡中／日文切換
（`assets/gui_i18n.json`＋`tools/gui/revelune_gui.py`＋`tests/test_gui_i18n.py`）。

至此階段三的四刀（IR 核心＋Pass 骨架、方言語法閘、IR→Lua printer、有內容的 Pass＋靜態證明）皆已落地；
階段四～五於 p756～p758 落地（`concolic_explore.py`／`auto_pattern_mine.py`／`worker_pool.py`／
`local_dashboard.py`），並於 p770 由 `tools/stage_pipeline.py` 把五階段串成一條端到端統一管線
（自測 11/11、單測 9/9）。五階段「全部做完」的邊界不變：階段二、四只跑自帶無害合成夾具，
階段一、三為唯讀靜態分析，不執行不明樣本、不碰三態、不宣稱真實腳本已被還原。

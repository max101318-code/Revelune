# p744 輪次報告 — 階段三第一刀：IR 核心＋Pass 骨架＋無損往返閘

日期：2026-12-22。階段二已於 p743 補完。使用者指示「階段三 GO」，依五階段鐵律
（漸進一次一個子任務、先盤點設計再改、不破壞現有功能、不改凍結語料、無靜態證明就維持
`unproven_lift`）本輪只做第一刀：IR 資料結構與 Pass 管線骨架，printer 與方言語法閘留待後刀。

## 一、落地

- `tools/ir_pipeline.py`（純標準函式庫）：
  - 定義 IR schema `revelune.ir/1`：節點 `{k:型別, s:原始 location, a:純量欄位, c:子節點}`。
    把 luau-ast 的 AST JSON 忠實抬升成可序列化、可指紋的 IR，保留每個節點的 source span。
  - **無損往返閘**：`emit(lift(ast))` 與原 AST 的 `canon()`（sort_keys 正規位元組）相同才判
    `CONSERVED`，任一欄位被丟／被改就 fail-closed 判 `UNPROVEN`。這不需執行 Lua、不需
    luau-ast 二進位、不需 tokenize，是表示層可靜態證明的不變量。
  - Pass 骨架：`apply_passes()` 接受有序的 `{name, fn, equivalence}` 宣告；只有
    `equivalence=preserved` 且 re-emit 成功的 Pass 才讓結果保持 `CONSERVED`，任何
    `unproven`／拋錯／re-emit 失敗的 Pass 立刻降為 `UNPROVEN`。內建唯一 Pass 是 identity。
  - node/depth budget 雙上限 fail-closed；`dump_ir()`／`load_ir()` 正規序列化與 schema 驗證；
    `fingerprint()` 是規範 IR 位元組的 sha256，同樹跨次穩定。
  - CLI 接受真實 luau-ast AST JSON；實測 `bin/luau-ast.exe` 輸出往返 `CONSERVED`，11 節點。
- `tests/test_ir_pipeline.py`：22 案（無損往返、schema、node count、純量欄位、list 子節點、
  深巢二元式、location span、identity pass、unproven 降級、拋錯停鏈、指紋穩定、dump/load、
  檔案往返、node/depth/pass budget、坏 schema、三態不洩漏、誠實宣告）。
- 誠實邊界寫死在 `HONESTY`：往返無損是**表示層正確性，不是語意等價證明**；內建 Pass 只有
  identity；未來任何 Pass 宣稱 `preserved` 都要另提靜態證明，否則只能標 `unproven`；
  `CONSERVED/UNPROVEN` 是信心附註，**不改 FULL/PARTIAL/UNRESOLVED 三態**；不執行 Lua、
  不上網、不改寫輸入檔。
- Python 套件 25→26，接入 `package.json`、README、README_DETAILS、
  `Documentation/自動化腳本說明.md`、`verify_zip.py`（CHECK＋PY_SUITES 兩處）。
  新增 `Documentation/stage3_ir_design.md` 記載盤點、裁決與後刀（IR→Lua printer、
  方言語法閘、第一個有內容的 Pass）。

## 二、門檢結果

- 工具自測 16/16、單測 22/22、hygiene 16/16（含簡繁守衛——本輪抓到四個簡體字
  （交換／憑什麼／不準的簡體形狀）並逐字改為繁體）；報告本身也過守衛。
- `npm test` rc=0（27 Node／26 Python，14.6 分鐘無孤兒卡住）；`npm run regression` 10/10。
- 圖形 exe 因 README／文件變更要重建：`Revelune-GUI-v1.1.exe` md5
  `e7058324053b6bb5fc267fcc2897a425`，66,875,798 B；重建前把 `tools/gui/_build` 移入
  `bak/p744_gui_build_old*`，沒有刪檔。
- 候選包 md5 `e44d22d533a4f92988f227196f8ae6fa`，7,456 entries／188,992,421 B
  （390.6 MB unpacked／186.7 MB compressed stream／189.0 MB file）。因新增 3 檔，
  README 封存 entries 從 7,453→7,456（日期已是 2026-12-22），已先改 README 與
  README_DETAILS 再重建 exe 與 zip，`p684_readme_bullet_check.py` 13 項全 OK。
- 八項體檢三圈全部 **8/8**，三圈放行記號都綁同一 md5 `e44d22d5…`。
- `verify_zip.py` 全新解壓目錄 `ZIP VERIFIED` rc=0（含 26 個 Python 套件在乾淨解壓內全綠）。
- install 成功；四方 md5 p180 第一次 5 處（安裝副本 README／package.json／自動化說明／
  SBOM／SHA256SUMS 舊檔，`ext=zip` 一致只有 `inst` 不同），`sync_install.py --apply` 後
  **MISMATCHES 0**。p318 未覆蓋 0、p550 rc0、shipproof SAME。
- p269（上一輪 p743 包 `7a831442…` → 本輪）：ADDED 3（IR 工具／測試／設計文件）、
  REMOVED 0、CHANGED 7（README、README_DETAILS、自動化說明、package.json、SBOM、
  SHA256SUMS、exe，全為預期）。

## 三、發布成果

- 桌面 `Revelune-20261222.zip`：md5 `e44d22d533a4f92988f227196f8ae6fa`，
  7,456 entries／188,992,421 B。
- `Revelune-GUI-v1.1.exe`：md5 `e7058324053b6bb5fc267fcc2897a425`，66,875,798 B。
- 桌面只留 v1.1 exe＋當日 zip；上一輪 p743 包已移入 `bak/desktop_superseded_zips/`。

## 四、強度／深度（如實）

- 強度 `145,047.6 / 145,047.6 = 1.0`，**未達 1.20**（如實）。本輪新增的是表示層 IR 工具，
  不增加凍結語料的可計分還原力，賬本 note 記 `no frozen-corpus lift` 並綁定最終 md5
  `e44d22d5…`；不灌水、不調權重、不縮分母。
- 深度 17 軸 **Δ0**（新工具不作用於凍結深度樣本）。

## 五、階段進度與後刀

- 階段一：有界常數傳播維持 PARTIAL，336→370 補完證實不安全已回退。
- 階段二：p737→p740→p742→p743 四刀補完；動態追蹤 hook／`runtime/envlog.luau` 仍未啟動。
- 階段三：本刀（IR 核心＋Pass 骨架＋無損往返閘）完成。後刀：IR→Lua printer（token 守恆，
  接 `equivcheck`）、方言語法閘、第一個有內容的 Pass（需靜態等效證明，證明不出維持
  `unproven_lift`）。
- 階段四～五：未啟動。

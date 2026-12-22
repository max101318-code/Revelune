# p747 輪次報告 — 階段三下一刀：方言導向語法閘

日期：2026-12-22。承接 p744 的 IR 核心與 p746 的修復，本輪落地 `Documentation/stage3_ir_design.md`
列出的階段三後刀之一：**方言導向語法閘**。使用者以 `go` 表示「繼續接下去」，本輪照慣例接下一刀。

## 一、為什麼選這一刀

- 階段三設計檔列的後刀：IR→Lua printer、方言語法閘、第一個有內容的 Pass。
- 方言語法閘滿足「可靜態證明、範圍單一、不碰三態、不破壞現有功能」：
  它只回答「這段文字能不能被該方言的解析器讀進去」，不做語意等價、不執行 Lua、
  不上網、不改寫輸入。選它作下一刀風險最低。
- 依 p740 三項裁決的方言導向 parser 方針落地：
  Luau → `luau-ast`、Lua 5.1 → `luac -p`、LuaJIT → `luajit -bl`。

## 二、新工具與測試

- 新工具 `tools/dialect_syntax_gate.py`：
  - `discover()` 從 `bin/` 與 `decompiler-tools/` 找解析器，**如實回報版本**
    （找到 5.3/5.4 就說 5.3/5.4，不冒充 5.1）。
  - `_check_luau()`／`_check_luac()`／`_check_luajit()` 只做語法解析，不執行 Lua。
  - `check(text, dialect, parsers=...)` 裁決：`ok`／`fail`／`skip` 三值；
    **只有主解析器失敗才判 fail**，其他解析器不同意只記 warning，解析器不可用記 skip、不冒充通過。
  - CLI：`--self-test`、`--discover`、`FILE [-d luau|lua51|luajit|all]`。
  - 誠實聲明 `HONESTY` 寫死在檔內，明確「不碰 FULL/PARTIAL/UNRESOLVED 三態判詞」。
- 新測試 `tests/test_dialect_syntax_gate.py`（13 案）：self-test 全過、主 parser ok/fail/skip、
  其他 parser 不同意只 warning、無 parser 記 skip、不碰三態、JSON 可序列化、
  真 luau-ast 整合（解析合法 Lua／拒絕非法 Lua）、版本如實回報。
- 接入：`package.json` test 腳本、`verify_zip.py`（CHECK／必要檔／PY_SUITES）、
  `README.md` 與 `Documentation/README_DETAILS.md`（28 Python suites）、
  `Documentation/自動化腳本說明.md`（工具說明）、
  `Documentation/coverage_matrix.md`（方言 parser 裁決落地狀態）、
  `Documentation/stage3_ir_design.md`（標記方言語法閘已落地）。

## 三、誠實邊界

- 語法閘不是語意證明，輸出 `ok/fail/skip` 只是「能不能解析」。
- 未接入統一交付閘：三態（FULL/PARTIAL/UNRESOLVED）仍只由 parser／equivcheck 決定，
  語法閘不影響判詞。coverage_matrix 因此維持「3（落地 1）」，不誇大。
- 動態追蹤 hook 與 `runtime/envlog.luau` 仍未啟動（禁執行不明樣本）。

## 四、發布前真實回歸（p746 鐵律）

- A/B 對照（隔離目錄、真實樣本）：
  - v15.0（舊格式、主力）9eccab → **451,788 B／部分還原／僅行為追蹤 0**，
    log 顯示 `normalize152: no v15.2 two-level makers`，正確走 v15.0 路徑。
  - v15.2（新格式）由 normalize152 9 案覆蓋，npm test 全綠。
- 結論：**新格式生效、舊格式不被誤傷**。A/B 閘綠了才 install。
- 完整 log 與輸出在 `p747_AB/`。

## 五、門檢結果（如實）

- `npm test` rc=0（27 Node／28 Python），新增套件 13/13、self-test 10/10。
- hygiene 16/16、regression 10/10。
- 八項體檢：對最終發布包跑，**lap1/2/3 全部 8/8 PASS**，放行記號都綁
  `md5=a5fb659b…`（189,024,023 B／7,462 entries）。
- install：先凍 mtime 對齊放行包再立刻 install，桌面與安裝副本 zip 同 md5 `a5fb659b…`。
- verify_zip rc=0，`ZIP VERIFIED`，dispatcher **295 tests passed**（本輪 Norton 未復發）。
- p180 四方 md5 **MISMATCHES 0**（`sync_install` 補 SBOM.json／SHA256SUMS.txt 後）。
- p318 未覆蓋 0；p550 rc0；shipproof **安裝副本側與 zip 解壓側各 10/10 PROVEN**。

## 六、強度／深度（如實）

- 強度 `145,047.6 / 145,047.6 = 1.0`，**未達 1.20**。語法閘是表示層／語法檢查工具，
  不增加凍結語料可計分還原力；不灌水、不調權重、不縮分母。最終量測對重發包
  `3667fd0b…` 進行（`p747_strength_v2.log`；首輪 `a5fb659b…` 量到 `145,029.6`，
  見 `p747_strength.log`），舊同日記錄移到 `strength_ledger_superseded_2026-12-22.json`。
- 深度對 2026-12-21 帳本**全軸 Δ0**（`luraph_lifted`、`luraph_delivered_bytes`、
  `moonveil_*`、`mv2026_*` 等 16 軸全 0），逐欄在 `p747_depth_v2.log`，ledger 同綁
  `3667fd0b…`，舊同日記錄移到 `depth_ledger_superseded_2026-12-22.json`。
  語法閘不碰凍結語料，如實記錄。

## 七、exe 內嵌 README 修正（發布後自查抓到）

- 首輪 install 後自查發現：桌面／包內的圖形 exe 是 p746 建的（`f6bbf819`，19:24），
  但 p747 在 21:07 改了 README 的套件數（27→28 Python suites）並改了四份 Documentation。
  `build_exe.py` 的 `core_specs()` 會把 `README.md` 與 `Documentation/` 內嵌進
  `revelune_core/`，所以 exe 內仍是舊的「27 Node suites and 27 Python suites」。
  實測從 CArchive 抽出 `revelune_core\README.md` 與 `README_DETAILS.md` 都印 27，
  與 zip 內 README 的 28 不一致 —— 違反「README 改完先重建 exe 再重建 zip」鐵律。
- 修正：先把 `tools/gui/_build` 移 bak，再用 `p733_auto_exe.py` 重建 exe
  （`f6bbf819`→`2423c28ac2e79b7fd06e5054748206a0`，66,884,168 B；
  從 CArchive 抽出內嵌 README 印「27 Node suites and 28 Python suites」已對齊）
  並 bundle 進交付樹，然後**整圈重發**：
  - 重建 zip `a5fb659b`→`3667fd0b6f7898563180e0760f60a932`（7,462 entries／189,025,194 B，
    `RELEASE_ZIP_AUDIT PASS`）；舊包 `a5fb659b` 歸檔未刪。
  - 八項體檢 lap4/5/6 全 8/8 PASS，放行記號都綁 `3667fd0b…`；凍 mtime 立刻 install，
    桌面與安裝副本 zip 同 md5 `3667fd0b…`。
  - verify_zip rc=0 `ZIP VERIFIED`、dispatcher 295 tests passed；
    p180 MISMATCHES 0（sync SBOM.json／SHA256SUMS.txt 後）、p318 0、p550 rc0；
    shipproof 兩側各 10/10 PROVEN。
  - 強度／深度在 `3667fd0b…` 上重測（本報告第六節）。
  - exe 66 MB 不進 GitHub。
- 這是自查抓到的問題，不是測試綠了就發；照 p746 教訓「先檢查再發布」處置。

## 八、後刀

- 階段三仍餘：IR→Lua printer（token 守恆接 equivcheck）、第一個有內容的 Pass
  （需靜態證明等效，否則維持 `unproven_lift`）。
- 方言語法閘已落地但未接入統一交付閘；接入與否留待後刀與三態判詞繼續綁定時決定。
- 階段四～五仍未啟動。

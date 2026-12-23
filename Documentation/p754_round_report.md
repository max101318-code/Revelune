# p754 輪次報告 — 補階段一到安全上限 341/370 與可重複驗收閘，完整一輪發布

## 一、最新檔狀態（0-2，本報告開頭必列）

- 桌面唯一交付包：`Revelune-20261224.zip`，md5 `e00a7f87a7731f4b46922813e12e06e5`、
  7,833 entries、190,804,768 B（395,056,111 B unpacked／188,404,354 B compressed stream）。
- 上一輪桌面包 `e02ef67c5c8be00af37f2c44941bc539`（7,831 entries、190,794,031 B）已依規
  移進 `W\bak\desktop_superseded_zips\`，未刪任何 zip。
- 圖形 exe：`Revelune-GUI-v1.1.exe`，md5 `437b36dbfc764bff4adc2c87bde499ce`、67,044,124 B；
  以 PyInstaller `CArchiveReader` 抽出內嵌 `README.md` 與開發源逐位元組相同
  （md5 `57819a568e79a0e2dfd04727751f106d`）。
- 桌面只留 `Revelune-GUI-v1.1.exe` 與當日 `Revelune-20261224.zip` 各一份。

## 二、頭號題目：補階段一到完成（安全上限 341/370）

使用者要求「補階段1到完成然後完整一輪發布流程」。本輪先如實重新取證，不憑記憶：
p736 記載的「336/370、剩 34」其實是**單次** `xorDecoderPass` 的數字，而正式入口
`clean()` 的多輪迭代早已折到 341。逐 token 分析那 34 個 `function(g,i)` 閉包，
發現其中 5 個不是「索引位置的字面量」，而是**巢狀 decoder 實參**：外層解密閉包的
第二個實參本身又是內層解密閉包，內層折出字面串後，外層才具備兩個字面實參。

據此落地三件事：

1. `src/astclean.js`：把單輪本體抽成 `xorDecoderPassOnce`，外層 `xorDecoderPass`
   做最多 4 輪的有界收斂——每輪對已證輸出重跑完全同一組守衛，不鬆綁任何一格；
   遇 budget/deadline 如實回報 `stopped` 並保留先前已證折疊；結果冪等。
   117,525 B 真實 MoonVeil 1.2.2 樣本：單次呼叫即折 341／370，且 `clean()`
   輸出 md5 `9bdedebd44447453ba7ce27695b88647` 與改前逐位元組相同（不傷現有成果）。
2. 新增 `tools/stage1_acceptance.py`（本輪新工具，真正可 work 的可重複驗收閘）：
   檢查 341/370、冪等、Luau 解析閘、`clean()` 輸出 md5 釘選、29 處分支域不可折
   證據，狀態如實 `PARTIALLY_RESOLVED`／`unproven_lift`。 prove 關鍵修正：只數
   「呼叫點前全文指派」會誤判（offset 19573 的 `(_,Da)` 即實例，別的分支裡的
   單一字面量指派不代表本分支到達呼叫點時的值），故改用**所在 if/elseif 分支域**
   的靜態指派計數：29 處皆至少有一個實參在所在分支內零字面量指派，其值必來自
   分支外的執行期狀態。
3. 新增 `tests/test_stage1_acceptance.py`（17/17，含 3 項拆衛）並接入 npm test 鏈；
   `tests/astclean.test.js` 真樣本斷言收緊到 341／29，補巢狀收斂正／反例；
   `README.md`／`Documentation/自動化腳本說明.md` 套件數 33→34；
   `README_ENGINES.md` 追加 p754 收口說明。

**為什麼是 341/370 而不是 370/370**：餘 29 處的兩實參皆為識別字，且至少一個在所在
狀態機分支內沒有任何字面量指派，其值依執行期狀態而定；強行折疊會改變語意，
p736 已證實不安全並完整回退。故 341/370 是「不執行 Lua、可靜態證明等價」定義下
的**安全上限**，不是偷懶沒做完；不據此主張 `FULLY_RESOLVED`，`unproven_lift` 不摘。

## 三、三方互審與流程樹（第 4.4 步）

- `js-reverse-hunt` selftest 35/35 PASS；`p754_flowtree.md` 流程樹 14 節點／20 邊／
  0 錯 0 提醒（`--strict` PASS）。
- 三方互審：① 靜態證明側（341 折皆通過既有 dispatcher 守衛、每輪重跑不鬆綁）；
  ② 反證側（29 處分支域零字面量指派、3 項拆衛全紅）；③ 回歸側（`clean()` 輸出
  md5 逐位元組不變、138 項 astclean 測試全綠）。技能輸出僅作輔助，放行以完整閘門為準。

## 四、完整閘門證據

- `npm test` rc=0（1,144 `^ok`／0 `^FAIL`，27 Node＋34 Python suites，`p754_npmtest.log`）。
  期間抓到並修好簡繁守衛：一個簡體冪字改為繁體冪字（`tests/hygiene.test.js` 16/16 PASS）。
- 體檢（第 4.5 步）三圈全過：`p754_prepublish_audit_run1/2/3.log` 各 8/8，圈間以
  `p746_freeze_mtime.py` 凍 mtime；`p754_audit_pass.json` 第 1 圈 md5
  `e00a7f87a773` 與發布位元組相同。
- `p684_readme_bullet_check.py` 對最終包 13/13 數字全由同包重量出來、0 drift
  （一次收斂）；`p614_zip_measures.py` 覆核一致。
- `verify_zip.py` rc=0、`ZIP VERIFIED`、`astclean.test.js: 138 tests passed`、
  `RELEASE_ZIP_AUDIT PASS`（`p754_verify.log`）。
- `p180` MISMATCHES 0、`p179` TOTAL NEEDLE PROBLEMS 0、`p318` unexplained 0／zip-only 0
  （local 10,178／zip 7,833）、`p550` rc0 OURS 20 glyphs／4 files／13 行（皆為既有
  引述上游字串，新行 0）、`p614_report_zh.py` 對本輪所有新增／修改文件 0 hit。
- 雙側 shipproof：`p754_shipproof.py` 在安裝副本與 zip 解壓樹皆 `SAME=YES`、
  `SHIP_TREE_PROOF PROVEN`（341/370、29 residuals、clean md5 一致）。
- GitHub 同步：工作副本 `p729_gh_repo` 先變基到遠端並存 `index.html`／`.nojekyll` 等
  GitHub Pages 檔，再推送 commit `79bad418590a81fd1e947a63133bdc20f769e679`，
  `ls-remote origin refs/heads/main` 核對一致。

## 五、今日強度倍率（第 0.5 步，如實）

**今日強度 = 145,048.2／昨日 = 145,047.6 → 倍率 1.0（門檻 1.20）→ 未達標**
（`p754_strength.log`）。`readable_bytes` 仍為 132,792，複合分微升 0.6 來自新增
一支 Python 測試套件的附帶計分；本輪核心是已有組件的有界收斂與安全上限收口，
未新增可讀反編譯輸出。未調權重、未縮分母、未刪樣本、未換容易檔、未動凍結
`strength_corpus`、未提前蓋 `FULLY_RESOLVED`。

## 六、今日深度推進（第 5 步補充 G，如實）

- `p754_depth.log`／`depth_ledger.json`：16 項 totals 計數全 Δ0，Luraph v15 lift
  與 MoonVeil lift 已飽和。階段一的安全上限 341/370 與驗收閘已落地，但不改 depth
  量測口徑、不偽造深度上升。

## 七、邊界與如實（誠實負面／已知限制）

- 階段一收口在 341/370 的安全上限；餘 29 處屬執行期狀態依賴，不可靜態安全折疊。
- 強度 1.0 未達 1.20、深度 16 軸 Δ0 如實未達標；ZERO v2.21／IronBrew2 VM 指令集
  的提升仍是基本面，未動。
- 所有交付維持 `PARTIALLY_RESOLVED`／`unproven_lift`；三態只由 parser/equivcheck
  決定，自信分數與 CONSERVED/UNPROVEN 只附註。本輪不執行不明 Lua、不上網抓樣本、
  不改 `decompiler-tools/`／`engines.json`／`signatures.json`／系統 PATH。

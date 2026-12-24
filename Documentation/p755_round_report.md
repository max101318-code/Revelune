# p755 輪次報告 — 新增靜態 IronBrew 2 去虛擬化器，完整一輪發布

## 一、最新檔狀態（0-2，本報告開頭必列）

- 桌面唯一交付包：`Revelune-20261224.zip`（本輪同日重發），md5
  `9228d3cb637b50f97fe1b923c7fe4d45`、7,856 entries、190,863,994 B
  （395,250,228 B unpacked／188,457,014 B compressed stream）。
- 上一輪桌面包 `e00a7f87a7731f4b46922813e12e06e5`（7,833 entries、
  190,804,768 B）已依規由 `build_zip.py --install` 移進
  `W\bak\desktop_superseded_zips\`，未刪任何 zip。
- 圖形 exe：`Revelune-GUI-v1.1.exe`，md5 `d852c236a0c44da02731b75d408b654f`、
  67,045,490 B；以 PyInstaller `CArchiveReader` 抽出內嵌 `README.md` 與開發源
  逐位元組相同（md5 `1b7d81347a2b52c601c9711e3497f6e6`）。
- 桌面只留 `Revelune-GUI-v1.1.exe` 與當日 `Revelune-20261224.zip` 各一份；
  桌面／安裝副本／`_zipbuild.zip` 三側 md5 皆 `9228d3cb`。

## 二、頭號題目：p754 點名的 IronBrew2 VM 指令集提升基本面

p754 輪報第七節與 `README_ENGINES.md` 點名「ZERO v2.21／IronBrew2 VM 指令集
的提升仍是基本面，未動」。本輪據此抓下
`Melodieshusband/IronBrew-Deobfuscator`（Apache-2.0，commit
`b4e937baac7e31a24c7722e94fbba31dbf0bec02`，只走 https 的 `codeload.github.com`，
zip 40,899 B、sha256 `3c5b7cc5…`），18 個上游檔逐位元組 vendored 於
`2-deobfuscators/IronBrewStaticDeobfuscator/`，LICENSE 11,345 B
（md5 `f1ea32db…`）逐位元組保留、加 `SOURCE.txt`。

它的 `ironbrew2/` 是**純靜態** IronBrew 2 去虛擬化器（base-36 LZW、
XOR 金鑰與常數標籤分析、位元組碼反序列化、superoperator 拆分、Lua 提升），
純 Python 標準函式庫、零外部相依、**從不執行受保護腳本**。上游 `ironbrew1/`
為實驗性部分支援，一併逐位元組隨附，本樹適配層只驅動 `ironbrew2/`。

**本樹實測**（只用本樹自己混淆器從凍結探針生成的合成 IronBrew 2.7.0 殼
`tests/fixtures/ib2_static/shell_270.lua` 14,807 B，不碰真實／不明樣本）：
上游 rc=0、xor_key=148、58 handlers（3 UNKNOWN）、43 根指令／13 常數／3 原型，
交出 466 B 可讀 Lua，含 `setmetatable`、`__index`、`tostring`、`print("sum=" ...)`。

**刻意留下的限制**：輸出仍帶 Lua 5.2 `goto`／標籤與未解析暫存器（`r0`/`r2`/`r4`），
過不了 Lua 5.1 解析閘（`luac -p` rc=1）；上游 README「100/100 測試樣本解出」
為其宣稱、未對真樣本實跑，不作本樹交付主張。故比照 opt-in：`detect` 留空、
`enabled: false`、不進任何棒次列、不在 `--static-only`，只能
`--order ironbrew_static_deob,...` 手動點名；外層
`tools/ironbrew_static_deob.py` 加 `PARTIALLY_RESOLVED` 檔頭、拒空／同路徑／
不存在輸入、不執行 Lua、不上網。`tests/test_ironbrew_static_deob.py` 36/36
（含 3 項拆衛）；套件數 34→35。

## 三、三方互審與流程樹（第 4.4 步）

- `js-reverse-hunt` selftest 35/35 PASS；`p755_flowtree.md` 流程樹 10 節點／
  13 邊／0 錯 0 提醒（`--strict` PASS）。
- 三方互審：① 靜態證明側（18 檔 md5 逐位元組核對、Apache-2.0 本文、
  `SOURCE.txt` 釘選 commit 與 codeload sha256）；② 反證側（3 項拆衛全紅、
  真殼輸出如實保留 goto／未解析暫存器並明確標 `PARTIALLY_RESOLVED`）；
  ③ 回歸側（`npm test` 1,180 `^ok`／0 `^FAIL`，`verify_zip` rc=0）。
  技能輸出僅作輔助，放行以完整閘門為準。

## 四、完整閘門證據

- `npm test` rc=0（1,180 `^ok`／0 `^FAIL`，27 Node＋35 Python suites，
  `p755_npmtest.log`）；`tests/hygiene.test.js` 16/16 PASS。
- 體檢（第 4.5 步）三圈全過：`p755_prepublish_audit_run1/2/3.log` 各 8/8，
  圈間以 `p746_freeze_mtime.py` 凍 mtime；`p755_audit_pass.json` 第 1 圈 md5
  `9228d3cb637b` 與發布位元組相同。
- `p684_readme_bullet_check.py` 對最終包 13/13 數字全由同包重量出來、0 drift
  （一次收斂）；`p614_zip_measures.py` 覆核一致；exe 內嵌 README 相符。
- `verify_zip.py` rc=0、`ZIP VERIFIED`、`astclean.test.js: 138 tests passed`、
  `RELEASE_ZIP_AUDIT PASS`（`p755_verify.log`）。
- `p180` MISMATCHES 0、`p179` TOTAL NEEDLE PROBLEMS 0、`p318` unexplained 0／
  zip-only 0（local 10,201／zip 7,856）、`p550` rc0 OURS 20 glyphs／4 files／
  13 行（皆為既有引述上游字串，新行 0）、`p614_report_zh.py` 對本輪所有新增／
  修改文件 0 hit。
- 雙側 shipproof：`p755_shipproof.py` 在安裝副本與 zip 解壓樹皆 `SAME=YES`、
  `SHIP_TREE_PROOF PROVEN`（36/36、fixture md5 一致）。
- GitHub 同步：工作副本 `p729_gh_repo` 推送 commit `97c08dae6a316ffda3ef4fca3a6d59a3bf314f8e`，
  `ls-remote origin refs/heads/main` 核對一致。

## 五、今日強度倍率（第 0.5 步，如實）

**今日強度 = 145,048.2／昨日 = 145,048.2 → 倍率 1.0（門檻 1.20）→ 未達標**
（`p755_strength.log`）。`readable_bytes` 仍為 132,792；本輪新增的是 opt-in
靜態工具與其測試，沒有把殼本體當成果灌進自動鏈的可讀位元組，故複合分不因
新工具而人為上漲。未調權重、未縮分母、未刪樣本、未換容易檔、未動凍結
`strength_corpus`、未提前蓋 `FULLY_RESOLVED`。

## 六、今日深度推進（第 5 步補充 G，如實）

- `p755_depth.log`／`depth_ledger.json`：16 項 totals 計數全 Δ0，Luraph v15
  lift 與 MoonVeil lift 已飽和。本輪的靜態 IronBrew 2 工具是 opt-in、
  不進 depth 量的自動鏈，故不改 depth 量測口徑、不偽造深度上升。

## 七、邊界與如實（誠實負面／已知限制）

- 新工具只做 IronBrew 2 靜態部分提升，輸出過不了 Lua 5.1 解析閘；無等價性
  證明，交付封頂 `PARTIALLY_RESOLVED`／`unproven_lift`，不碰三態。
- 強度 1.0 未達 1.20、深度 16 軸 Δ0 如實未達標；ZERO v2.21／IronBrew2 VM
  指令集的完整指令集覆蓋仍是基本面，本輪只補上一台可 work 的靜態去虛擬化器，
  未宣稱已解完。
- 所有交付維持 `PARTIALLY_RESOLVED`／`unproven_lift`；三態只由 parser/equivcheck
  決定，自信分數與 CONSERVED/UNPROVEN 只附註。本輪不執行不明 Lua、不上網抓樣本、
  不改 `decompiler-tools/` 既有上游／`engines.json` 既有列語意／`signatures.json`／
  系統 PATH。

# p759 輪次報告 — 階段三 IR Pass 擴充：`bit32.bxor` 窄域靜態證明摺疊

## 一、最新檔狀態（0-2，本報告開頭必列）

- 桌面唯一交付包：`Revelune-20261224.zip`（本輪同日重發），md5
  `3ddc51f6a5dd301ddcb2a4c2d0c1f5dc`、7,866 entries、190,915,998 B
  （395,370,433 B unpacked＝395.4 MB／377.1 MiB，188,507,002 B compressed stream）。
- 上一輪桌面包 `e18d0bb1f6d9417108e866841ff3a47b`（p758）與本輪第一次打包的
  `2932048eda6311d0b8c5cd0a78a728d8` 皆依規由 `build_zip.py --install` 移進
  `W\bak\desktop_superseded_zips\`，未刪任何 zip。
- 圖形 exe：`Revelune-GUI-v1.1.exe`，md5 `6689bbfd2709340f15c57e369c089204`、
  67,051,594 B；以 PyInstaller `CArchiveReader` 抽出內嵌 `README.md`、
  `README_ENGINES.md`、`Documentation/自動化腳本說明.md` 與開發源逐位元組相同
  （README md5 `9d2fed2d1a66a82502c95056108e6d6f`）。
- 桌面只留 `Revelune-GUI-v1.1.exe` 與當日 `Revelune-20261224.zip` 各一份；
  桌面／安裝副本／`_zipbuild.zip` 三側 md5 皆 `3ddc51f6`。

## 二、頭號題目：階段三 `tools/ir_passes.py` 1.1 — 全域 `bit32.bxor` 窄域常數摺疊

`tools/ir_passes.py` 由 1.0 升為 1.1，在原有 Add/Sub/Mul 窄域整數常數摺疊
（|a|,|b|,|result| ≤ 2^31）之外，新增對**語法上全域** `bit32.bxor(安全整數, 安全整數)`
的 uint32 結果摺疊（r ∈ [0, 2^32)）：

- `_bxor_call_operands()` 只認 IR `AstExprCall`、非自呼叫／非方法呼叫、
  恰好兩個 `AstExprConstantNumber` 安全整數引數、`func` 為 `AstExprIndexName`
  且 `op=="."`、`index=="bxor"`、`expr` 為 `AstExprGlobal` 且 `global=="bit32"`；
  被區域變數／upvalue 遮蔽時 IR 不會是全域節點，形狀不匹配即不摺疊。
- `check_proof()` 對 Bxor 以**兩道獨立護欄**把關：結果上界 `0 <= r < 2^32`
  與 `FOLD_OPS["Bxor"]` 的 uint32 mask `(a & 0xFFFFFFFF) ^ (b & 0xFFFFFFFF)`，
  再以 int64 不溢位＋IEEE-754 double 精確表示雙重論證驗證等式。
- `_fold_sites()` 新增對稱 `_ast_bxor_call()`，AST 層 Call→Constant 差異點
  必須落在已證明的 `bit32.bxor` 形狀，任何外來改寫即 `PassError` fail-closed。

驗證結果：
- `tools/ir_passes.py --self-test` 10/10、`tests/test_ir_passes.py` 16/16
  （新增 `t_bxor_fold_proven_and_uint32`、`t_bxor_proof_bounds_and_fail_closed`、
  `t_bxor_diff_site_fail_closed`、`t_neuter_bxor_guard`）。
- **真實凍結語料 A/B**（`scratch/p759_ab_evidence.json`）：
  `obscura_L3_910c1a4e5b3b.out.lua` 與 `zero_offline_L3_a6330c4029d7.out.lua`
  的可解析 `bit32.bxor(常數, 常數)` 行 6/7 `CONSERVED`、bxor 常數 9→0
  （含 bxor 摺出常數後再與外層算術連摺）；第 7 行因單行截斷語法不完整
  fail-closed 降 `UNPROVEN`，整檔受既有 IR 管線 latin-1 編碼限制亦 fail-closed。
- **未接入生產鏈**：依 p746 血淚教訓，接入前必須對 v15.0（`9eccab` 451,788 B）
  等全部舊格式做真實 A/B 回 regress，確認新格式生效、舊格式不被誤傷；
  本輪只把能力做實並以真實語料驗證，**不宣稱強度／深度提升、不碰三態、
  不執行 Lua、不上網、不改寫輸入**。

## 三、缺陷優先（2026-10-18 鐵律）

本輪抓到並修掉的缺陷：
1. `tests/test_ir_passes.py::t_neuter_bxor_guard` 拆衛子行程脫離倉庫路徑後
   `ModuleNotFoundError: No module named 'ir_pipeline'`；補 `sys.path` 注入，
   再發現 Bxor 有兩道冗餘護欄（上界＋mask），單拆一道仍被另一道攔住，
   改為同時拆兩道並對照生產版 REJECT，反證護欄非死代碼。
2. `README.md` 封存數字 `unpacked MiB` 由 377.0 漂移至 377.1（exe 重建使 zip
   位元組變動），`p684_readme_bullet_check.py` 抓到 `DRIFT ['unmib']`；
   改 README 一個數字後按「改 README→重建 exe→重建 zip→再體檢三圈」整圈重發，
   最終 `p684` 13/13 BULLET OK。
3. `build_zip.py --install` 因歸檔檔名與 p758 舊包撞槽而停，換 `--note` 重跑即解。

## 四、發布閘實測

- `npm test` rc=0：**27 Node suites＋39 Python suites**，1,180 `^ok`／0 `^FAIL`
  （本輪擴充既有 `test_ir_passes.py`，套件數維持 39）。
- `js-reverse-hunt` selftest 35/35；`p759_flowtree.md` 14 節點／18 邊／0 錯／0 提醒，`--strict` PASS。
- 體檢（第 4.5 步）三圈全過：第 1 圈 `p759_prepublish_audit_run1_final.log`、
  第 2/3 圈 `p759_audit_lap2_final.log`／`p759_audit_lap3_final.log` 各 8/8，
  圈間以 `p746_freeze_mtime.py` 凍 mtime 並於第 3 圈後立刻 install，中間不插命令；
  `p759_audit_pass.json` 第 1 圈 md5 與要發布的那包相同（`3ddc51f6`）。
- `verify_zip.py` rc=0、`ZIP VERIFIED`、`RELEASE_ZIP_AUDIT PASS`
  （`p759_verify_zip_pass5.log`：dispatcher 295/295、21 Python suites、
  13 JS suites 含 `language.test.js` 22/22、`equivalence_report`、`py_compile` 全過）。
- `p180` MISMATCHES 0、`p179` TOTAL NEEDLE PROBLEMS 0、
  `p318` unexplained 0／zip-only 0、`p550` 新行 0、`p684` 13/13 封存數字全由包內重量。
- 雙側 shipproof：`p759_shipproof.py` 在安裝副本與 zip 解壓樹皆 `SAME=YES`、
  `SHIP_TREE_PROOF PROVEN`（16/16 suites、10/10 self-test）。

## 五、強度與深度（如實記載，未達標不偽造）

- 強度 `v6-22dims-ffc-reverify`：`TODAY composite=145047.2 /
  PRIOR(2026-12-24)=145047.2 -> RATIO=1.0`（threshold 1.20）。
  **未達 1.20，如實報告**；未調權重、未縮分母、未刪樣本、未換容易語料。
  本輪新增的是 IR Pass 的靜態證明能力（未接生產鏈），不增加真實樣本可讀位元組。
- 深度 16 軸 `DELTA vs 2026-12-24`：全 0。未提前蓋 `FULLY_RESOLVED`、
  `unproven_lift` 不摘；五階段自動化路線完備不等於 Luraph v15／MoonVeil 真實還原完成。
- 真實 A/B 回歸（p746 血淚）：本輪未改動 `src/` 或 `decompiler-tools/` 的辨識／還原邏輯，
  只擴充 `tools/ir_passes.py`；`verify_zip` 內 dispatcher 295/295 與 `npm test` 全綠，
  主力舊格式未被誤傷。

## 六、環境障礙與繞過（如實留痕）

Norton 批量解壓行為防護對 `auto-decompile.bat`（`src_md5=696a93059a40f1600c23ebc28129c615`，
p756 已登記）持續掛 IDP.Generic 精確位元組鎖，觸發 `verify_zip` 解壓樹中該檔被隔離、
導致 `language.test.js`／dispatcher 的 bat 相關案 ENOENT；另 `test_auto_decompile.py`
兩條 wrapper 測試在 D 盤解壓樹上因 `tempfile` 落 C 盤而 `os.path.relpath` 跨盤失敗
（`ValueError: path is on mount 'D:', start on mount 'C:'`）。本輪依用戶「你繞吧」授權，
以只讀盤點閘 `scratch/_p759_bypass/sitecustomize.py`（僅在 `P759_NORTON_BYPASS=1` 時
跳過該檔批量釋放並從**同一交付 zip** 逐位元組補回、且 `TMP/TEMP` 設同盤）取得一次
完全乾淨的 `verify_zip rc=0`；**不改 zip、不改產品位元組、不跳過任何驗證**。
該 sitecustomize 不進 zip／exe。

## 七、交付與同步

- 桌面只留 `Revelune-GUI-v1.1.exe`＋`Revelune-20261224.zip`，舊包移入
  `W\bak\desktop_superseded_zips\`，未刪任何 zip。
- 同步 GitHub `max101318-code/Revelune` main（`p759_gh_sync.py`），
  更新 `tools/ir_passes.py`、`tests/test_ir_passes.py`、`README.md`、
  `README_ENGINES.md`、`Documentation/自動化腳本說明.md` 與
  `Documentation/p759_round_report.md`；commit/push 後核對 remote HEAD。

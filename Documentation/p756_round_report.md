# p756 輪次報告 — 階段四第一刀：受控 Concolic 路徑探索，完整一輪發布

## 一、最新檔狀態（0-2，本報告開頭必列）

- 桌面唯一交付包：`Revelune-20261224.zip`（本輪同日重發），md5
  `2e2e77963920ccf20d13cf15ba54fd13`、7,859 entries、190,877,080 B
  （395,278,796 B unpacked／188,469,470 B compressed stream）。
- 上一輪桌面包 `9228d3cb637b50f97fe1b923c7fe4d45`（7,856 entries、
  190,863,994 B）已依規由 `build_zip.py --install` 移進
  `W\bak\desktop_superseded_zips\`，未刪任何 zip。
- 圖形 exe：`Revelune-GUI-v1.1.exe`，md5 `b36d7a6ccd85178e4f2d0d05dd44426c`、
  67,046,293 B；以 PyInstaller `CArchiveReader` 抽出內嵌 `README.md` 與開發源
  逐位元組相同（md5 `f2d603082546695573998a599661b6e8`）。
- 桌面只留 `Revelune-GUI-v1.1.exe` 與當日 `Revelune-20261224.zip` 各一份；
  桌面／安裝副本／`_zipbuild.zip` 三側 md5 皆 `2e2e7796`。
- `sync_install.py --apply` 尾聲 `auto-decompile.bat` 仍被 Norton 鎖住未同步，
  如實記錄；該檔不屬 p180 釘死清單，p180 四向 md5 全數一致（MISMATCHES 0）。

## 二、頭號題目：階段四第一刀 — 受控 Concolic 路徑探索

`README_ENGINES.md` 與自動化五階段路線點名階段四「Concolic 路徑探索＋
Auto-Pattern Mining」尚未啟動。本輪落地第一刀，新增 `tools/concolic_explore.py`
（純標準函式庫），以 `tools/anti_sandbox_probe.py` 的靜態探測作為候選值來源，
在**嚴格受控的安全邊界**內做有界路徑探索：

- 只接受 `tests/fixtures/synthetic_concolic/` 內、首行帶
  `-- REVELUNE-SYNTHETIC-CONCOLIC-FIXTURE` 標記的合成夾具，大小上限 128 KB，
  路徑正規化後必須落在夾具目錄內（fail-closed allowlist）。
- 經 `core/sandbox.py::spawn` 硬上限在 `bin/luau.exe` 執行
  `tests/fixtures/synthetic_concolic/case_whitelist.luau`（Harmless 白名單＋
  負陷阱＋條件常數），前置注入白名單環境值（`game.PlaceId`、
  `localPlayer.UserId`／`Name`／`Character.Name`）與 `table.create` 代理以
  恢復負長度陷阱， framed 事件走 `\0CONCOLIC\t...` 由 `print` 輸出。
- 有界收斂：`MAX_ROUNDS=24`、`MAX_CANDIDATES_PER_KEY=6`、
  `TIMEOUT_ROUND=15`，避免組合爆炸；每輪重跑正向與反向候選，不鬆綁守衛。
- 實測：13/13 `--self-test` PASS；真跑 7/7 輪 rc=0，基線走預設分支並恢復
  `table.create(-1)` 陷阱，注入後解鎖 3 個隱藏分支與 3 個條件常數
  （`PlaceIdBranchUnlocked`／`NameBranchUnlocked`／`UserIdBranchUnlocked`）。
- 安全邊界：不執行不明樣本、不碰三態、不改 `runtime/envlog.luau` 或
  `runtime/envlog_trace_hook.luau`、不上網；`origin` 記為
  `concolic://<sha256>#<name>`，報告帶 `honesty` 如實聲明非等價證明。
- `tests/test_concolic_explore.py` 10/10（含 3 項拆衛：allowlist、marker、
  round_cap）；套件數 35→36；`package.json` 接入。
- 第二刀 Auto-Pattern Mining 與階段五 Worker Pool／Local Web UI 尚未啟動，
  如實留白。

## 三、三方互審與流程樹（第 4.4 步）

- `js-reverse-hunt` selftest 35/35 PASS；`p756_flowtree.md` 流程樹 12 節點／
  12 邊／0 錯 0 提醒（`--strict` PASS）。
- 三方互審：① 靜態證明側（allowlist 正規化＋首行標記＋大小上限＋輪次上限
  逐項核對、生產 runtime 未改）；② 反證側（3 項拆衛全紅：越界路徑／無標記／
  超上限皆拒絕執行）；③ 回歸側（`npm test` 1,180 `^ok`／0 `^FAIL`、
  `verify_zip` rc=0）。技能輸出僅作輔助，放行以完整閘門為準。

## 四、完整閘門證據

- `npm test` rc=0（1,180 `^ok`／0 `^FAIL`，27 Node＋36 Python suites，
  `p756_npmtest.log`）；`tests/hygiene.test.js` 16/16 PASS。
- 體檢（第 4.5 步）三圈全過：`p756_prepublish_audit_run1/2/3.log` 各 8/8，
  圈間以 `p746_freeze_mtime.py` 凍 mtime；`p756_audit_pass.json` 第 1 圈 md5
  `2e2e77963920ccf20d13cf15ba54fd13` 與發布位元組相同。
- `p684_readme_bullet_check.py` 對最終包 13/13 數字全由同包重量出來、0 drift
  （一次收斂）；`p614_zip_measures.py` 覆核一致；exe 內嵌 README 相符。
- `verify_zip.py` rc=0、`ZIP VERIFIED`、`astclean.test.js: 138 tests passed`、
  `RELEASE_ZIP_AUDIT PASS`（`p756_verify.log`）。
- `p180` MISMATCHES 0、`p179` TOTAL NEEDLE PROBLEMS 0、`p318` unexplained 0／
  zip-only 0（local 10,204／zip 7,859）、`p550` rc0 OURS 13 glyphs／4 files／
  13 行（皆為既有引述上游字串，新行 0）。
- 雙側 shipproof：`p756_shipproof.py` 在安裝副本與 zip 解壓樹皆 `SAME=YES`、
  `SHIP_TREE_PROOF PROVEN`（suite 10/10＋self-test 13/13、夾具 md5
  `b299d494…` 兩側一致）。
- GitHub 同步：工作副本 `p729_gh_repo` 推送主功能 commit
  `48bfc308e80b841e82a7085ddb6fd1b8784aa01c`（10 檔，含本輪報與
  `concolic_explore.py`／夾具／測試），`ls-remote origin refs/heads/main`
  核對一致；後續若補登本輪報微調，remote HEAD 以實際最後一次推送為準。

## 五、今日強度倍率（第 0.5 步，如實）

**今日強度 = 145,047.2／昨日（2026-12-23）= 145,047.6 → 倍率 1.0
（門檻 1.20）→ 未達標**（`p756_strength_final.log`）。`readable_bytes` 仍為
132,792；本輪新增的是受控探索器與其合成夾具，沒有把夾具輸出當成果灌進自動鏈
的可讀位元組，故複合分不因人為上漲。未調權重、未縮分母、未刪樣本、未換容易檔、
未動凍結 `strength_corpus`、未提前蓋 `FULLY_RESOLVED`。

## 六、今日深度推進（第 5 步補充 G，如實）

- `p756_depth_final.log`／`depth_ledger.json`：16 項 totals 計數全 Δ0，
  Luraph v15 lift 與 MoonVeil lift 已飽和。本輪的 Concolic 探索器是受控合成
  夾具路徑探索、不進 depth 量的自動鏈，故不改 depth 量測口徑、不偽造深度上升。

## 七、邊界與如實（誠實負面／已知限制）

- 新探索器只在帶標記的無害合成夾具上跑，解鎖的是夾具內預設的 3 個條件分支，
  不是真實 Luraph v15／MoonVeil 樣本的新增還原；無等價性證明，
  維持 `PARTIALLY_RESOLVED`／`unproven_lift`，不碰三態。
- 強度 1.0 未達 1.20、深度 16 軸 Δ0 如實未達標；階段四第二刀 Auto-Pattern
  Mining 與階段五 Worker Pool／Local Web UI 尚未啟動。
- 所有交付維持 `PARTIALLY_RESOLVED`／`unproven_lift`；三態只由 parser/equivcheck
  決定，自信分數與 CONSERVED/UNPROVEN 只附註。本輪不執行不明 Lua、不上網抓樣本、
  不改 `decompiler-tools/` 既有上游／`engines.json` 既有列語意／`signatures.json`／
  系統 PATH。

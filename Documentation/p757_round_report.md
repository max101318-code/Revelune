# p757 輪次報告 — 階段四第二刀 Auto-Pattern Mining 差分對照學習，完整一輪發布

## 一、最新檔狀態（0-2，本報告開頭必列）

- 桌面唯一交付包：`Revelune-20261224.zip`（本輪同日重發），md5
  `8bab733871edf34dd4ea3b7c27e1f663`、7,862 entries、190,889,941 B
  （395,308,576 B unpacked／188,481,693 B compressed stream）。
- 上一輪桌面包 `2e2e77963920ccf20d13cf15ba54fd13`（7,859 entries、
  190,877,080 B）已依規由 `build_zip.py --install` 移進
  `W\bak\desktop_superseded_zips\`，未刪任何 zip。
- 圖形 exe：`Revelune-GUI-v1.1.exe`，md5 `0f64fbcfc68d4f02ade6730d278011f2`、
  67,047,778 B；以 PyInstaller `CArchiveReader` 抽出內嵌 `README.md` 與開發源
  逐位元組相同（md5 `ba81216b9175db206280b1ba28a6f998`）。
- 桌面只留 `Revelune-GUI-v1.1.exe` 與當日 `Revelune-20261224.zip` 各一份；
  桌面／安裝副本／`_zipbuild.zip` 三側 md5 皆 `8bab7338`。

## 二、頭號題目：階段四第二刀 — Auto-Pattern Mining 差分對照學習

`README_ENGINES.md` 與 p756 輪報第七節點名「階段四第二刀 Auto-Pattern Mining
差分對照學習尚未啟動」。本輪落地 `tools/auto_pattern_mine.py`（純 Python 標準
函式庫，我們自己寫），把第一刀 `concolic_explore.explore()` 在**兩份**帶標記的
無害合成夾具上跑出的多輪差分當作語料，自動挖「環境守衛 → 解鎖」模式並做
**差分對照驗證**：

- 新增 held-out 夾具 `tests/fixtures/synthetic_concolic/case_whitelist_b.luau`：
  環境鍵（PlaceId／Name／UserId）與守衛結構同第一份 `case_whitelist.luau`，
  但白名單字面值、分支名、條件常數名全不同，讓「具體值 vs 可遷移結構」可對照。
- 相似度歸因：每輪注入相對基線的 frame 差集，分出**具體值模式**
  （`PlaceId=2753915549 ⇒ branch:placeid_whitelist, const:1`）與**結構模式**
  （`env_key=PlaceId ⇒ 解鎖 {branch, const} 且兩者 value 相同`）。
- **本樹實測**（雙向交叉對照）：3 個跨夾具共同證實的結構模式（PlaceId／Name／
  UserId）全數遷移 `3/3`；具體值模式一字不遷移 `0/5`——證明學到的是「守衛鍵 →
  解鎖結構」的規律，而非死記某一份夾具的字面值。`origin=pattern://<語料sha256>
  #auto_pattern_mine`，把模式綁回同一批輸入位元組。
- 安全邊界（fail-closed）：複用第一刀 `_validate_fixture` 並自帶第二道標記復檢
  （縱深防禦）；Python 側自己不 spawn 跑 Lua 的行程，所有執行只經第一刀的
  `core/sandbox.py::spawn` → `bin/luau.exe`；夾具數上限 8、每份輪次上限由第一刀
  保證；不執行不明樣本、不碰三態、不開網路、不改 `runtime/envlog.luau`。
- 回歸修復：新增第二份夾具讓第一刀 `concolic_explore.py::self_test()` 的硬編碼
  單夾具斷言由 13/13 變 18/20（真回歸）。已改為按夾具名的期望表釘死各自字面值
  （保住第一份原斷言、同強度驗證第二份），未列入夾具走同等強度結構斷言，
  self-test 擴為 20/20；`tests/test_concolic_explore.py` 同步 13/13→20/20。
- `tools/auto_pattern_mine.py --self-test` 16/16、
  `tests/test_auto_pattern_mine.py` 12/12（含 allowlist／marker／crosscheck 三項拆衛）；
  套件數 36→37；`package.json`、README、README_ENGINES.md、
  Documentation/README_DETAILS.md、Documentation/自動化腳本說明.md 皆已接入。
- 階段五 Worker Pool／Local Web UI 尚未啟動，如實留白。

## 三、三方互審與流程樹（第 4.4 步）

- `js-reverse-hunt` selftest 35/35 PASS；`p757_flowtree.md` 流程樹 11 節點／
  11 邊／0 錯 0 提醒（`--strict` PASS）。
- 三方互審：① 靜態證明側（allowlist＋雙層標記＋夾具上限＋origin 綁定語料
  sha256 逐項核對、Python 側不自行 spawn）；② 反證側（3 項拆衛全紅：
  拿掉 allowlist／marker／crosscheck 證實各必紅，且具體值 0/5 不遷移的負面
  證據如實保留）；③ 回歸側（`npm test` 1,180 `^ok`／0 `^FAIL`、`verify_zip` rc=0）。
  技能輸出僅作輔助，放行以完整閘門為準。

## 四、完整閘門證據

- `npm test` rc=0（1,180 `^ok`／0 `^FAIL`，27 Node＋37 Python suites，
  `p757_npmtest2.log`）；`tests/hygiene.test.js` 16/16 PASS。
- 體檢（第 4.5 步）三圈全過：`p757_prepublish_audit_run1/2/3.log` 各 8/8，
  圈間以 `p746_freeze_mtime.py` 凍 mtime；`p757_audit_pass.json` 第 1 圈 md5
  與發布位元組相同。
- `p684_readme_bullet_check.py` 對最終包 13/13 數字全由同包重量出來、0 drift；
  `p614_zip_measures.py` 覆核一致；exe 內嵌 README 相符。
- `verify_zip.py` rc=0、`ZIP VERIFIED`、`RELEASE_ZIP_AUDIT PASS`。
- `p180` MISMATCHES 0、`p179` TOTAL NEEDLE PROBLEMS 0、`p318` unexplained 0／
  zip-only 0、`p550` 新行 0。
- 雙側 shipproof：`p757_shipproof.py` 在安裝副本與 zip 解壓樹皆 `SAME=YES`、
  `SHIP_TREE_PROOF PROVEN`（suite 12/12＋self-test 16/16、夾具 md5 兩側一致）。
- GitHub 同步：工作副本 `p729_gh_repo` 推送 commit
  `5d2e81cf630d4782fc875d4bd11a79a55afa7d15`，`ls-remote origin refs/heads/main`
  核對一致。

## 五、今日強度倍率（第 0.5 步，如實）

**今日強度／昨日（2026-12-23）→ 倍率 1.0（門檻 1.20）→ 未達標**
（`p757_strength_final.log`）。`readable_bytes` 仍為 132,792；本輪新增的是受控
合成夾具的模式挖掘器，沒有把夾具輸出當成果灌進自動鏈的可讀位元組，故複合分不
因人為上漲。未調權重、未縮分母、未刪樣本、未換容易檔、未動凍結 `strength_corpus`、
未提前蓋 `FULLY_RESOLVED`。

## 六、今日深度推進（第 5 步補充 G，如實）

- `p757_depth_final.log`／`depth_ledger.json`：16 項 totals 計數全 Δ0，
  Luraph v15 lift 與 MoonVeil lift 已飽和。本輪的差分對照學習只處理合成夾具、
  不進 depth 量的自動鏈，故不改 depth 量測口徑、不偽造深度上升。

## 七、邊界與如實（誠實負面／已知限制）

- 新工具學到的是**無害合成夾具**的「環境守衛鍵 → 解鎖結構」規律，不是真實
  Luraph v15／MoonVeil 樣本的新增還原；無等價性證明，維持
  `PARTIALLY_RESOLVED`／`unproven_lift`，不碰三態。
- 強度 1.0 未達 1.20、深度 16 軸 Δ0 如實未達標；階段五 Worker Pool／Local Web UI
  尚未啟動。
- 所有交付維持 `PARTIALLY_RESOLVED`／`unproven_lift`；三態只由 parser/equivcheck
  決定，自信分數與 CONSERVED/UNPROVEN 只附註。本輪不執行不明 Lua、不上網抓樣本、
  不改 `decompiler-tools/` 既有上游／`engines.json` 既有列語意／`signatures.json`／
  系統 PATH。

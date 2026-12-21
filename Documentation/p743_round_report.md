# p743 輪次報告 — 階段二補完：可重複雙軌基準語料流程

日期：2026-12-22。上一輪 p742 完成雙軌交叉驗證橋接器。使用者裁決「補完階段二後再進階段三」，
本輪照 `stage2_dualtrack_design.md` 記載的「下一刀」把橋接器接到可重複的基準語料流程，
量出一致比例與未解析區段數。這是階段二第四刀，也是最後一刀（靜態前置 p737 →
離線 snapshot hook p740 → 雙軌橋接 p742 → 可重複基準流程 p743）。

## 一、落地

- `tools/dualtrack_benchmark.py`（純標準函式庫）：
  - manifest 每案是 `synthetic`（用既有 `vm_profile_crosscheck`／`envlog_replay` 夾具
    合成兩軌，scenario 決定如何破壞其中一軌）或 `prerecorded`（把已錄好的
    `static_report.json`／`events.jsonl`／`constants.json` 只當位元組讀回，
    **不重演 Lua**）。
  - 逐案呼叫 `dualtrack_crosscheck.check()`，聚合 `agreement_ratio`／
    `conclusive_ratio`／`unresolved_segments` 與案例指紋 `cases_digest`。
  - `--builtin` 提供內建八案（一案自洽＋static_reject／wrong_binding／
    non_harness_origin／bad_seq／redacted／no_dynamic_evidence／unmatched_literal
    七種 fail-closed 形狀）給 CI 每日重跑；`--manifest` 讀自訂食譜；`--self-test` 13 案。
  - 拒絕未知 scenario／kind／缺 name／預錄缺檔／報告路徑等於 manifest；
    輸出報告一律寫到指定 `--out`，不改寫任何輸入。
- `tests/test_dualtrack_benchmark.py`：11 案（自測、八案聚合比例、區段數、
  指紋穩定與順序敏感、空 manifest、三種拒絕、預錄讀回、誠實宣告與三態不變）。
- 誠實邊界寫死在 `HONESTY`：量的是橋接器在合成／預錄資料上的**自洽比例**，
  不是語意等價證明，也不是真樣本還原率；`AGREE` 只表示兩軌在常數池層面吻合，
  判定只進信心附註，**不改 FULL/PARTIAL/UNRESOLVED 三態**。
  不執行 Lua、不上網、不改寫輸入檔。
- Python 套件 24→25，接入 `package.json`、README、README_DETAILS、
  `Documentation/自動化腳本說明.md`、`verify_zip.py`（CHECK＋PY_SUITES 兩處）。
  `Documentation/stage2_dualtrack_design.md` 的「下一刀」標為已完成，並如實記錄
  動態追蹤 hook 與 `runtime/envlog.luau` 仍未啟動（沙盒加固未完成前禁執行不明樣本）。

## 二、門檢結果

- 工具自測 13/13、單測 11/11、hygiene 16/16（含簡繁守衛——本輪抓到
  三個簡體字（從、準、決的簡體形狀）並逐字改為繁體）。
- `npm test` rc=0（27 Node／25 Python，12 分鐘無孤兒卡住）；`npm run regression` 10/10。
- 圖形 exe 因 README／文件變更要重建：`Revelune-GUI-v1.1.exe` md5
  `ad64e8f5fbad14420f4fdebfaeca3a17`，66,871,788 B；重建前把 `tools/gui/_build` 移入
  `bak/p743_gui_build_old*`，沒有刪檔。
- 候選包 md5 `7a831442b29f2b43debf4d1b4316a55f`，7,453 entries／188,977,686 B
  （390.6 MB unpacked／186.7 MB compressed stream／189.0 MB file）。因新增 2 檔與跨日，
  README 封存數字從 7,451→7,453、日期 2026-12-21→2026-12-22，已先改 README 與
  README_DETAILS 再重建 exe 與 zip，`p684_readme_bullet_check.py` 13 項全 OK。
- 八項體檢三圈全部 **8/8**，三圈放行記號都綁同一 md5 `7a831442…`。
- `verify_zip.py` 用全新解壓目錄 `p743_verify_extract_A1` 跑，`ZIP VERIFIED` rc=0，
  包內 25 支 Python 套件（含新基準 11 案）全綠。
- install 成功。日期跨到 2026-12-22，桌面包檔名為 `Revelune-20261222.zip`。
  第一次 p180 四方比對 5 處不一致，全是安裝副本舊檔（ext=zip 都對），
  `sync_install.py --apply` 後 MISMATCHES 0。
- p318「本地有但沒被排除規則覆蓋」0／「zip 有但本地沒有」0；p550 rc=0；
  shipproof 安裝側與 zip 側 `SAME=YES`。p269 相對 p742 的 7,451-entry 包：
  ADDED 2（基準工具＋測試）、REMOVED 0、CHANGED 8（README／文件／exe／SBOM／
  SHA256SUMS／package.json，皆預期）。p179 針疤 0（八項體檢 item8 內已含）。

## 三、強度與深度（如實）

本輪新增的是量測／基準工具，不增加凍結語料的可計分還原力。
強度 `145,047.6 / 145,047.6 = 1.0`（昨日已被 p742 重算成同值），未達 1.20；
深度 17 軸 Δ0。帳本綁最終 md5 `7a831442…`，note 如實記 `no frozen-corpus lift`。
不灌水、不調權重、不縮分母。

## 四、階段進度

- 階段一：主體完成（336/370，剩 34 處強折改語意，已回退）。
- 階段二：**補完**。靜態前置＋離線 snapshot hook＋雙軌橋接＋可重複基準流程四刀都在。
  動態追蹤 hook 與 `runtime/envlog.luau` 仍未啟動（設計已備，禁執行不明樣本），
  屬下一階段獨立研究，不屬本刀。
- 階段三～五：未啟動。下一輪照使用者裁決進階段三 IR／Pass 管線。

## 五、交付

- 桌面 `Revelune-20261222.zip` md5 `7a831442b29f2b43debf4d1b4316a55f`
  （188,977,686 B／7,453 entries）。因跨日，桌面同時有上一輪 `Revelune-20261221.zip`
  （p742，md5 `32a5e921…`），已移入 `bak/desktop_superseded_zips/` 不刪除；
  桌面只留 `Revelune-GUI-v1.1.exe`＋當日 `Revelune-20261222.zip`。
- 桌面 `Revelune-GUI-v1.1.exe` md5 `ad64e8f5fbad14420f4fdebfaeca3a17`（66,871,788 B）。
- GitHub 同步見 commit 記錄（`p743_round_report.md` 隨源同步到 Documentation/）。

# p742 輪次報告 — 階段二下一刀：雙軌交叉驗證橋接器

日期：2026-12-21。上一輪 p741 完成短版首頁、可驗證的「廣」與逐源授權查證。
本輪照使用者「來階段二 GO」的指示，在五階段鐵律下做階段二下一刀：
把既有的靜態 VM profile 報告與 p740 的離線 snapshot hook 事件流橋接成**雙軌交叉驗證**，
一次一個子任務，不一次改心臟。

## 一、盤點與裁決

詳見 `Documentation/stage2_dualtrack_design.md`。先盤點現有兩軌：

- 靜態軌：`tools/vm_profile_crosscheck.py`（p737）驗證分析報告與原始檔自洽
  （SHA、selector、constants offset）。
- 事件軌：`tools/envlog_replay.py`（p740）驗證／遮蔽／重放 `revelune.snapshot-hook/1` JSONL。

五項裁決：

1. 只做橋接，不做執行——不碰 `runtime/envlog.luau`，不跑任何不明樣本。
2. 輸入綁定靠 hash，不靠檔名——事件 `origin.file` 必須是
   `harness://<sha256>#<name>`，hash 等於靜態報告 `source.sha256`。
3. 只比字面量，不推語意——把事件值與 `constants.json` 的字面量逐位元組比對。
4. 遮蔽事件如實停住——`sha256:` 遮蔽值判 `INCONCLUSIVE`，不裝作比對成功。
5. 判定不碰三態——`AGREE`／`DISAGREE`／`INCONCLUSIVE` 只是信心附註，
   不改 `FULL`／`PARTIAL`／`UNRESOLVED`。

## 二、落地

- `tools/dualtrack_crosscheck.py`（純標準函式庫）：`check(static, events_text, constants)`
  純函式，不執行、不寫檔、不改輸入；CLI 支援 `--self-test`、`--json`、`--text`。
  自測 10 案全過。誠實宣告寫死在工具內：只比對兩軌是否自洽，
  不是語意等價證明，不執行 Lua、不上網。
- `tests/test_dualtrack_crosscheck.py`（10 案）：自洽兩軌 AGREE、靜態 REJECT／hash 綁錯／
  非 harness origin／seq 不連續／字面量不吻合皆 DISAGREE、遮蔽與無動態證據皆 INCONCLUSIVE、
  不碰三態判詞、CLI 寫報告且拒絕覆蓋輸入。10/10 通過。
- `Documentation/envlog_snapshot_hook_spec.md` 補上雙軌交叉驗證的實作指標。
- Python 套件 23→24，接入 `package.json`、`README.md`、`Documentation/README_DETAILS.md`、
  `Documentation/自動化腳本說明.md`、`verify_zip.py`（CHECK 與 PY_SUITES 兩處）。

## 三、門檢結果

- `npm test` rc=0（27 Node／24 Python），完整 12 分鐘無孤兒行程卡住；新套件 envlog 13/13、
  dualtrack 10/10。`npm run regression` 10/10；hygiene 16/16（含簡繁守衛）。
- 圖形 exe 照例重建（因 README／文件變更）：`Revelune-GUI-v1.1.exe` md5
  `34fe20692b34b54adbabc97254435ab9`，66,872,149 B；重建前先把 `tools/gui/_build` 移入
  `bak/p742_gui_build_old*`，沒有刪檔。
- 候選包 md5 `32a5e9215df7d4dcc381607e0e08a384`，7,451 entries／188,970,196 B
  （390.6 MB unpacked／186.7 MB compressed stream／189.0 MB file）。
  README 封存數字因新增 3 檔從 7,448→7,451，390.5→390.6、372.4→372.5，
  已先更新 README 與 README_DETAILS 再重建 exe 與 zip，`p684_readme_bullet_check.py` 13 項全 OK。
- 八項體檢三圈全部 **8/8**，三圈放行記號都綁同一 md5 `32a5e921…`。
- `verify_zip.py` 用全新解壓目錄 `p742_verify_extract_A1` 跑，`ZIP VERIFIED` rc=0，
  包內 24 支 Python 套件（含新雙軌 10 案）全綠。
- install 成功。第一次 p180 四方比對 5 處不一致，全是安裝副本舊檔
  （`Documentation/自動化腳本說明.md`、`README.md`、`package.json`、`SBOM.json`、`SHA256SUMS.txt`；
  ext=zip 都對，只有 inst 舊），跑 `sync_install.py --apply` 後 p180 MISMATCHES 0。
- p318「zip 有但本地沒有」0、「本地有但沒被排除規則覆蓋」0；p550 rc=0；
  shipproof 安裝側與 zip 側 `SAME=YES`；p179 針疤 0。
  p269 相對上一輪 7,448-entry 包：ADDED `tools/dualtrack_crosscheck.py` 等，
  REMOVED 0，CHANGED 8（README／文件／exe／SBOM／SHA256SUMS／package.json，皆是預期）。

## 四、強度與深度（如實）

- 強度 `145,047.6 / 146,241.2 = 0.992`，未達 1.20。本輪新增的是一致性橋接工具，
  不增加凍結語料的可計分還原力，不灌水、不調權重、不縮分母。
  帳本綁最終 md5 `32a5e921…`，note 如實記「no frozen-corpus lift」。
- 深度 17 軸 Δ0（Luraph／MoonVeil／mv2026 各軸全 0）——新工具不作用于凍結深度樣本，如實記 0。

## 五、階段進度

五階段鐵律照舊：漸進一次一個子任務、先盤點再改、不破壞現有功能、不改凍結語料、
無法靜態證明等效就維持 `unproven_lift`。

- 階段一：主體完成（336/370，剩 34 處多為狀態機局部 upvalue，強折改語意，已完整回退）。
- 階段二：靜態前置（p737）＋離線 snapshot hook（p740）＋雙軌交叉驗證橋接（p742）完成；
  動態追蹤 hook 仍未啟動（設計已備，禁執行不明樣本），遞迴解包未啟動。
- 階段三～五：未啟動。

## 六、交付

- 桌面 `Revelune-20261221.zip` md5 `32a5e9215df7d4dcc381607e0e08a384`（188,970,196 B／7,451 entries）。
- 桌面 `Revelune-GUI-v1.1.exe` md5 `34fe20692b34b54adbabc97254435ab9`（66,872,149 B）。
- 上一輪 p741 包已移入 `bak/desktop_superseded_zips/`（不刪）。
- GitHub 同步見 commit 記錄（本報告隨源同步）。

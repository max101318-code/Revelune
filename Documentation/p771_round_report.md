# p771 輪次報告 — 私人 VIP 更新後盤點＋開源交付包私人條目硬閘

## 一、使用者自改 VIP 盤點（20:39）

使用者於 2026-12-26 20:39:27 自行更新桌面兩份 VIP 檔：

- `Revelune-20261226(VIP).zip`：207,943,842 B，md5 `4237b8f8603f6f71720b7bde6b5e45e9`，
  7,987 entries（較 p770 的 7,984 多 3 項淨增量）。
- `Revelune-GUI-v1.1(VIP).exe`：75,550,912 B，md5 `4f858dadaa9d94d5d0e9c598a6713ab1`
  （與 VIP zip 內嵌入 `Revelune-GUI-v1.1.exe` 位元組一致）。

與上一份乾淨開源包 `Revelune-20261226.zip`（7,983 entries）逐檔 md5 比對，差異共 11 項：

- 新增 4 檔：`VIP私人工具/連結抓取工具.exe`（`dd8574d2…`，原本就永久保留的加密工具）、
  `src/hookmode.js`、`runtime/hook_plugin.luau`、`runtime/rb_plugin.luau`。
- 修改 7 檔：`Revelune-GUI-v1.1.exe`、`SBOM.json`、`SHA256SUMS.txt`、
  `assets/gui_i18n.json`、`deob.js`、`runtime/envlog.luau`、`src/harness.js`。

唯讀檢查結果：`zipfile.testzip()` 無壞檔；`assets/gui_i18n.json` 與 `SBOM.json` 皆為合法 JSON；
`deob.js`、`src/harness.js`、`src/hookmode.js` 的 `node --check` 皆 rc=0。

**邊界（延續 p766–p768 裁決）**：這套 Hook 模式含模擬 Roblox 用戶端／執行器環境、
以多組 UA／Referer／方法抓取 loader 下載的下一段內容並攔截 `loadstring` 的能力，
與既有紅線同類。本輪**不執行、不拆解、不移植進開源 Revelune、不代為撰寫或維護**，
只做位元組層面的盤點與完整保留；它僅存在於使用者的私人 VIP 包中。

## 二、本輪開源改動：開源 zip 私人 VIP 條目硬閘

為避免日後同日重跑或打包失誤把私人 VIP 自改檔混進公開包，本輪強化既有的只讀盤點閘：

- `tools/release_zip_audit.py` 新增 `no_private_vip` 檢查：只要開源 zip 內出現
  `VIP私人工具/`、檔名含 `(VIP)`、`src/hookmode.js`、`runtime/hook_plugin.luau`、
  `runtime/rb_plugin.luau`，即 `FAIL private_vip_leak`。仍只讀中央目錄、不解壓、
  不讀成員內容、不校驗 CRC，與既有 12 項檢查並列。
- `tests/test_release_zip_audit.py` 26→28 案，新增「私人 VIP 條目必擋」與
  「乾淨基線不誤紅」兩案；套件數不變（仍 47 Python 套件），zip 條目數不變（7,983）。
- 實測：乾淨包 `no_private_vip=1` PASS；使用者 VIP 包 `no_private_vip=0`、
  `private_vip_leak: 4` FAIL（符合預期，因 VIP 本就該是私人包）。
- `Documentation/README_DETAILS.md` 同步說明新檢查。

## 三、收尾腳本改為「動態保留全部自改」

`p770_finalize.py` 把保留檔寫死成 4 檔，會覆蓋使用者 20:39 新增的 7 個差異。
本輪新增 `scratch/p771_finalize.py`：以「現有 VIP 包 vs 上一份乾淨開源包」逐檔 md5
自動推出所有新增與修改條目，完整保留；不再寫死白名單、不再釘死 VIP exe md5，
並核對桌面 VIP exe 與 VIP zip 內嵌入 exe 位元組一致。本輪實測保留 4 新增＋
10 修改（含本輪開源改動的 3 檔，故開源檔照常更新、使用者自改 11 檔一字未動）。
舊包與舊 exe 一律移 `W\bak\`，不刪。

## 四、發布鏈實測

- `npm test` rc=0（30m12s，27 Node＋47 Python 套件全綠，含 `test_release_zip_audit.py` 28/28）。
- 重建 exe：`Revelune-GUI-v1.1.exe` 67,069,800 B、md5 `beae1df06593ac922c098767e7a4b667`。
- 候選 zip `_zipbuild.zip` 7,983 entries／191,136,745 B／md5 `0f7e94267aa6…`；
  `p684` 13/13、0 drift（README 封存數字無须改動）。
- 體檢三圈各 8/8（`p771_audit_lap1–3.out`，三圈 md5 同為 `0f7e94267aa6…`）→
  `p746_freeze_mtime.py` → `build_zip.py --install --round=771` 放行。
- `verify_zip.py` rc=0／ZIP VERIFIED（8m59s，extract `C:/Users/user/AppData/Local/Temp/vz_p771`）。
- `p180` MISMATCHES 0／`p179` TOTAL NEEDLE PROBLEMS 0／`p318` unexplained 0、zip-only 0／
  `p550` 僅既有 fixture／`p684` BULLET OK 13/13／`p771_shipproof.py` SHIP_TREE_PROOF PROVEN
  （含 `PRIVATE_VIP_GUARD_OK`、桌面乾淨源碼無繞過、加密 exe `dd8574d2…` 未變）。
- **強度**：`145047.0 / 145047.2 = 1.0`（門檻 1.20，**如實未達**）；
  本輪強化的是發布閘，不進凍結語料、不調權重／分母／語料。
- **深度**：16 軸 Δ0（`_p771_depth.log`）；維持 `unproven_lift`，不碰三態判詞。

## 五、交付與同步

- 乾淨開源：`Revelune-20261226.zip`（7,983／191,136,745 B／`0f7e94267aa6…`）與
  `Revelune-GUI-v1.1.exe`（`beae1df0…`）歸檔 `乾淨開源版/`，與 `_zipbuild.zip`、
  安裝副本三側一致；桌面 `Revelune-20261226.exe`（`beae1df0…`）為使用者要求的乾淨 exe 同步版。
- 私人 VIP：桌面 `Revelune-20261226(VIP).zip`（7,987 entries／207,943,842 B／
  md5 532f7a78ea3c4fc4753481bee8ce1787）＝最新 `_zipbuild.zip` 全部條目，保留使用者 20:39 自改的全部 11 檔；
  `Revelune-GUI-v1.1(VIP).exe`（75,550,912 B／`4f858dad…`）原樣未動，與 zip 內嵌入 exe 一致。
  舊 VIP 包 `4237b8f8…` 移 `W\bak\vip_superseded_*`（未刪）。
- GitHub `max101318-code/Revelune` main 同步（`p771_gh_sync.py`）：首筆 commit `953a8b3`（3 個路徑：`tools/release_zip_audit.py`、`tests/test_release_zip_audit.py`、`Documentation/README_DETAILS.md`，另含 `Documentation/p771_round_report.md`），local／remote HEAD 一致。

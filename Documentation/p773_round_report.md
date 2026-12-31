# p773 輪次報告 — VIP 乾淨增量吸收（IronBrew1 columnar／適配層升級）＋完整發布

## 一、本輪目標與邊界

使用者要求「更新反混淆器然後一輪，先把 VIP zip／VIP exe 能加的都加」。
先做唯讀盤點：桌面 VIP 包（12-29 自改，213,745,809 B／md5 `7095223b`）與 VIP exe
（12-31 自改，81,518,075 B／md5 `40cc5d65`）相對於上一份乾淨包 `Revelune-20261227.zip`
共有 26 個新增檔、19 個修改檔。逐檔篩檢後，僅吸收**乾淨、有授權、不觸紅線**的增量；
其餘一律留在私人 VIP，位元組不改：

- **不吸收／不移植**：`src/hookmode.js`、`runtime/hook_plugin.luau`、`runtime/rb_plugin.luau`、
  `runtime/envlog.luau` 與 `deob.js`／`src/harness.js` 的 Hook 接線、`VIP私人工具/連結抓取工具.exe`
  （加密 exe）、`assets/gui_i18n.json` 的 Hook 文案、三份 PLAYBOOK 與 `knowledge/*_evidence.zip`
  （內含真實樣本本體）、`tools/ls3_meyy_deob.py`、`tools/zero_ancient_deob.py`、
  `tools/pig_succubus_deob.py`（含真實樣本路徑／指紋）。
- **不修改既有 `decompiler-tools/` 上游位元組**：初版曾吸收 `ironbrew1/deobfuscator.py` 與
  `ib1_parser.py` 的診斷改動，被體檢 [5] 紅線擋下，已回退到上一輪乾淨包原版；
  只保留**新增**的 `ib1_columnar.py`（不覆蓋任何既有上游檔）。

## 二、實際吸收的開源增量

1. **三支既有適配層升級**（逐位元組吸收）：
   - `tools/goldzik_luraph_deob.py`：日期鎖自動重試（`--date`／`REVELUNE_GOLDZIK_DATE_SCAN`、
     上游 `test/bench/reference.json` 與輸入 mtime）、上游 `rc=1` 真碼收檔。
   - `tools/ironbrew_static_deob.py`：IronBrew1 靜態路徑與受控 Lua 5.4 沙盒後備
     (`REVELUNE_IB1_RUNTIME=0` 可關)。
   - `tools/ironbrew2_run.py`：吸收 `unluac-rs`／`cLuaDecompiler` 位元碼還原後備，但加上
     `REVELUNE_IB2_BYTECODE_FALLBACK=1` opt-in 開關，並保留上游 `fallback` 檔頭的拒收與
     stderr 提示。原因：實測 VIP 版會在缺 Java 時接走凍存語料 `ib_classic_cflow`
     （4,977 B PARTIAL → 1,043 B UNRESOLVED），破壞既有回歸護欄與強度基線；改為 opt-in
     後預設棒次、凍存語料與強度完全不變，能力仍在。
2. **IronBrew1 columnar VM 新增模組**：`ib1_columnar.py`（二元範圍樹 dispatch 解析、
   handler 分類、S 式傾印解析、反組譯報告，封頂 PARTIAL）、`tools/ib1_runtime_deob.py`、
   `tools/ib1_runtime_capture.lua`、`tools/ironbrew1_fork_run.py`。
3. **MIT 第三方**：`tools/lua54/`（LuaBinaries 5.4.8 Windows x64，Lua.org MIT，
   `README.txt` 載明來源與無 `io/os/package/debug/load*/require` 的沙盒邊界），
   已登記 `THIRD_PARTY_LICENSES.md`。
4. **引擎登記**：`engines.json` 增量新增 `ironbrew1_fork`、`ironbrew2_run` 兩筆 opt-in
   引擎（51→53，`enabled:false`、`detect:[]`、`brands:[]`、不進任何棒次列／`--static-only`、
   封頂 `PARTIALLY_RESOLVED`／`unproven_lift`）；既有 51 筆語意未改。
5. **測試與文件**：新增 `tests/test_ib1_absorbed.py`（10 案全合成夾具，不執行 Lua、
   不碰真實樣本），Python 套件 48→49；同步 `package.json`、`README.md`、
   `Documentation/自動化腳本說明.md`、`Documentation/README_DETAILS.md`、
   `THIRD_PARTY_LICENSES.md` 與 `verify_zip.py` 的 `PY_SUITES`。

## 三、發布鏈實測

- `npm test` rc=0（27 Node＋49 Python 全綠，含 `test_ib1_absorbed.py` 10/10、
  `hygiene.test.js` 16/16）。中途抓到並修好兩次真實回歸：
  `t_ironbrew2_deob_never_wins_a_classic_sample_away_from_its_incumbent`（opt-in 開關
  ＋上游 `fallback` 拒收提示），以及體檢 [5] 的既有上游檔改動紅線。
- 封存數字依鐵律「改一個字就整圈重發」：跨日至 2027-01-01，`p684_readme_bullet_check.py`
  的日期正則放寬為四位年份；README 改為 7,993 entries／396.5 MB／188.9 MB／191.4 MB／
  378.1 MiB／182.5 MiB／7,617 entries／2027-01-01，重建圖形 exe
  `4cb85a433d68d9269464d29c49682e73`（67,070,864 B）與 zip 後 `p684` 13/13、0 drift。
- 體檢三圈各 8/8（`p773_audit_lap1–3.out`，三圈 md5 同為
  `778cbb821ce59f2c6e5ab08d78610fc7`）→ `p746_freeze_mtime.py` →
  `build_zip.py --install --round=773` 放行。
- `verify_zip.py` rc=0／ZIP VERIFIED；`p180` MISMATCHES 0（安裝副本 SBOM／SHA256SUMS
  對齊）、`p179` TOTAL NEEDLE PROBLEMS 0、`p318` unexplained 0／zip-only 0、
  `p550` 僅既有 fixture、`p684` BULLET OK 13/13、`p773_shipproof.py` SHIP_TREE_PROOF
  PROVEN（含 `IB1_ABSORBED_OK`、`PRIVATE_VIP_GUARD_OK`、桌面乾淨源碼與加密 exe `dd8574d2…` 未變）。
- **強度**：`145047.0 / 145047.0 = 1.0`（門檻 1.20，**如實未達**）；本輪是吸收既有能力
  與 opt-in 接線，不進凍結語料、不調權重／分母／語料。
- **深度**：16 軸 Δ0（`_p773_depth.log`）；維持 `unproven_lift`，不碰三態判詞，
  不聲稱 Luraph v15／MoonVeil 真實還原完成。

## 四、交付與同步

- 乾淨開源：`Revelune-20270101.zip`（7,993／191,376,174 B／md5
  `778cbb821ce59f2c6e5ab08d78610fc7`）與 `Revelune-GUI-v1.1.exe`（`4cb85a43…`）
  歸檔 `乾淨開源版/`，與 `_zipbuild.zip`、_install_ 副本三側一致。
- 私人 VIP：桌面 `Revelune-20270101(VIP).zip`（8,012 entries／219,711,272 B／md5
  `6334b1a2883ac63f92f8cb75319fa670`）＝最新 `_zipbuild.zip` 全部條目＋由
  `p773_finalize.py` 動態保留使用者 12-29／12-31 自改的全部 26 新增／16 修改條目
  （已吸收的 10 檔由本輪開源新版提供）；桌面 `Revelune-GUI-v1.1(VIP).exe`
  （81,518,075 B／`40cc5d65…`）原樣未動，且已原樣嵌入新 VIP zip，兩側一致；
  舊 VIP 包移 `bak/vip_superseded_*`（未刪）。
- GitHub `max101318-code/Revelune` main 同步（`p773_gh_sync.py`）：首筆 commit
  `1f68bd3`（16 個路徑），local／remote HEAD 一致。

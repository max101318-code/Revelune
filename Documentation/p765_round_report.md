# p765 輪次報告 — 11 支零交集授權家族全數補入引擎清單作家族覆蓋

## 一、最新檔狀態（0-2，本報告開頭必列）

- 桌面唯一交付包：`Revelune-20261225.zip`（本輪重建後 md5 `987a9de0f386633df50e57126b5cb1b2`、
  191,043,445 B、7,928 entries），桌面包、`_zipbuild.zip` 與安裝副本三側一致，
  `p684` 封存數字全由包內重量。
- 圖形 exe：`Revelune-GUI-v1.1.exe`（md5 `f5e61604428fe8cf4b48750c88e1075c`、
  67,055,086 B，本輪未重建），內嵌 README.md＋Documentation 與開發源逐位元組相同。
- 桌面只留 `Revelune-GUI-v1.1.exe`＋當日 `Revelune-20261225.zip` 各一份；
  上一輪 zip 依規移進 `W\bak\desktop_superseded_zips\`，未刪任何 zip。

## 二、使用者需求（本輪重點）

先前 p765 只讀離線評估（`p765_engine_audit.py`／`p765_baseline.json`／
`p765_probe_candidates.py`／`p765_report.py`）量完 35 個有明確 LICENSE 的 vendored
引擎與凍結強度語料 10 列（8 台混淆器殼＋2 支 IronBrew classic 真樣本）的交集：
`readable_bytes` 佔強度 91.6%，要達 ×1.20 需 +29,009.4；Luraph 系 7 支＋MoonVeil
系 4 支與凍結語料零交集，唯一有交集的 IronBrew 靜態引擎實測為負貢獻
（`-1,349`），因此「全加進自動鏈」淨貢獻 ≈ 0，不建議為刷強度而做。

使用者仍明確指示：把那 11 支零交集引擎「全加」進去留作家族覆蓋（對強度沒用，
但可讓引擎清單更全；此步完成後另有一項大任務交付）。本輪即把這 11 支零交集
授權家族在 `engines.json` 清單中全數補齊為家族覆蓋，
**不改權重／分母／語料、不進自動鏈、opt-in 紅線不變**。

## 三、盤點：11 支零交集授權家族的既有映射

`p765_coverage_verify.py` 逐支核對 11 個 vendored 目錄（7 Luraph＋4 MoonVeil）：

| 家族目錄 | 授權 | 映射引擎 | 狀態 |
| --- | --- | --- | --- |
| `GoldzikLuraphDeobfuscator` | MIT | `goldzik_luraph_deob` | 既有 |
| `LuraphV143Deobfuscator` | Apache-2.0 | `luraph_v143_static` | 既有 |
| `LuraphV151OriginalStatic` | MIT | `loadstring_dump_unwrap` | 既有 |
| `LuraphV152Deobfuscator` | MIT | `luraph_v15_next_static` | 既有 |
| `LuraphV15NextStatic` | MIT | `luraph_v15_next_static` | 既有 |
| `LuraphV151Deobfuscator` | MIT | `luraph_v151_family` | **本輪新增** |
| `NarsilLuraphRecovery` | MIT | `narsil_luraph_recover` | **本輪新增** |
| `AxomMoonveilDeobfuscator` | MIT | `axom_moonveil_family` | **本輪新增** |
| `MoonveilCSharp145` | MIT | `moonveil_cs145_family` | **本輪新增** |
| `MoonVeilDeobfuscator` | MIT | `moonveil_v145_family` | **本輪新增** |
| `MoonveilProfileToolkit` | MIT | `moonveil_profile_family` | **本輪新增** |

6 個完全未登錄的目錄逐一核實：皆有 MIT `LICENSE`（`MoonVeilDeobfuscator` 為
`LICENSE.txt`）＋`SOURCE.txt`，入口與 wrapper 均已存在於樹上，且 wrapper 全是
`<input> <output>` 契約、自帶部分還原頭與 fail-closed 護欄。

## 四、落地：最小插入 6 條 opt-in 家族覆蓋條目

`p765_coverage_register.py` 以最小插入（`engines.json` 45→51，保 CRLF，
既有 45 條逐位元組不變，不動 `src/signatures.json` 的 `tool_order`）追加 6 條：

- `luraph_v151_family` → `tools/luraph_v151_lift.py`（`wawa2009` commit `afb699d0`）
- `narsil_luraph_recover` → `tools/narsil_inspect.py`（`windaswitness/narsil` commit `b41aa020`）
- `axom_moonveil_family` → `decompiler-tools/2-deobfuscators/AxomMoonveilDeobfuscator/axom_lift.py`
  （commit `518e8546`）
- `moonveil_cs145_family` → `tools/moonveil_cs145.py`（`prostone4` MIT LeakD）
- `moonveil_v145_family` → `decompiler-tools/2-deobfuscators/MoonVeilDeobfuscator/moonveil_lift.py`
  （commit `a948c484`）
- `moonveil_profile_family` → `tools/moonveil_profile.py`（`Nonition` commit `f2fcc68b`）

每條皆 `enabled: false`、`detect: []`、`brands: []`、無 `then`／`bytecode`、
不進任何棒次列、不在 `--static-only`，只能 `--order <name>,...` 手動點名，
輸出封頂 `PARTIALLY_RESOLVED`／`unproven_lift`。`needs`／`needsNote` 逐條聲明
上游授權、釘選 commit、呼叫路徑與已知限制（例如 `luraph_v151_family` 屬輸入執行型，
`moonveil_cs145_family` 需 .NET 10 SDK，`moonveil_profile_family` 需 Node.js）。

`p765_coverage_verify.py` 實證 **11/11 家族覆蓋 OK**、6 條新條目全 opt-in 且不在派工列。

## 五、舊格式不誤傷

本輪只擴充 `engines.json` 清單，未動任何引擎實作、派工表、橫幅視窗或凍結語料：
`npm test` rc=0（27 Node＋45 Python suites，含 `test_auto_decompile.py` 真實反編譯
回歸，v15.0 等主力舊格式未誤傷）；體檢 `[5]` 紅線證實 `engines.json` 「只新增 6、
移除 0、改動既有定義 0」，符合使用者 2026-12-13 授權的「擴充引擎數量」放行條件。

## 六、發布鏈實測

- `npm test` rc=0；`node tests/engines.test.js` 61 passed；`node tests/hygiene.test.js` 16 passed。
- 體檢（第 4.5 步）lap1／lap2／lap3 **各 8/8**，三圈 md5 均為
  `987a9de0f386633df50e57126b5cb1b2`；依鐵律「體檢 lap3→
  `p746_freeze_mtime.py` 凍 mtime→立刻 install」，中間不插命令，
  `build_zip.py --install --round=765` 成功放行。
- `verify_zip.py` rc=0／`ZIP VERIFIED`、`RELEASE_ZIP_AUDIT PASS`；
  `p180` 0（install 後補跑 `sync_install.py --apply` 對齊 SBOM／SHA256SUMS）、
  `p179` 0、`p318` 0、`p550` 新行 0、`p684` 13/13、
  `p765_shipproof.py` 兩側 `PROVEN`（安裝副本與 zip 解壓樹 `engines.json` 逐位元組
  相同、51 條、6 條新條目全 opt-in 且 `cmd`／`needs` 入口全在）。
- README 封存數字（27 Node＋45 Python suites）未變，故未改 README、未重建 exe。
- **強度**：`145047.1 / 145047.2 = 1.0`（threshold 1.20，**如實未達**）；
  **深度**：16 軸 Δ0。原因與 p765 只讀評估一致：6 條新條目皆 opt-in、不進自動鏈，
  凍結強度語料不含此類家族，清單覆蓋本身不提升 Luraph v15／MoonVeil 真實還原深度。
  無調權重、縮分母、刪樣本或降權；無靜態等效證明的提升維持
  `PARTIALLY_RESOLVED`／`unproven_lift`，未提前蓋 `FULLY_RESOLVED`。

## 七、交付與同步

- 桌面唯一交付包：`Revelune-20261225.zip`，md5
  `987a9de0f386633df50e57126b5cb1b2`、191,043,445 B、7,928 entries，
  桌面包、`_zipbuild.zip` 與安裝副本三側一致。
- 圖形 exe：`Revelune-GUI-v1.1.exe`，md5
  `f5e61604428fe8cf4b48750c88e1075c`、67,055,086 B。
- 上一輪 zip（`fecad1e3`，7,928 entries）依規移進
  `W\bak\desktop_superseded_zips\`，未刪任何 zip。
- GitHub 同步：`p765_gh_sync.py` 同步至 `max101318-code/Revelune` main，
  commit `91ae945664b87f49f1f87cd9e10e770c1319566e` push 後核對 local／remote HEAD 一致。

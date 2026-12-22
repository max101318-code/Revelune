# p749 輪次報告 — 階段二受控動態追蹤 hook 落地

日期：2026-12-23。使用者 2026-12-22 指示「下次 `go` 先回頭補這塊（動態追蹤 hook＋`runtime/envlog.luau`），
再續推階段三；仍守『禁執行不明樣本』安全邊界」。本輪補上階段二最後一塊缺口，把動態追蹤真正接通，
但守住原邊界：**不改生產 `runtime/envlog.luau`、禁執行不明樣本、不碰三態判詞**。

## 一、做了什麼

1. **受控合成 hook shim `runtime/envlog_trace_hook.luau`**：
   - 只作受控合成 shim，不改生產 `runtime/envlog.luau`。
   - 代理 `string.char`（`getfenv(0).string`），包 `loadstring`／暴露 `__revelune_const`／`__revelune_load`
     與 globals 讀寫 proxy（`setfenv` on level 1），印出 `\0SNAP <kind>\t<line>\t<column>\t<value>`
     與 `\0SNAPBUDGET`；事件額度 `MAX_EVENTS`（預設 256）fail-closed。
   - 依 `bin/luau.exe` 實際能力調整：stock Luau 的 `string` 表 readonly、無 `load`、無 `io`，
     故改用 `getfenv(0).string` 代理＋`print("\0SNAP …")`＋`__revelune_load` helper。
2. **受控驅動 `tools/envlog_trace_hook.py`**：
   - fail-closed 白名單：只接受 `tests/fixtures/synthetic_trace/` 內且首行帶
     `-- REVELUNE-SYNTHETIC-TRACE-FIXTURE` 標記的夾具；拒絕 `sample/`、目錄外、穿越路徑與無標記檔。
   - 經 `core/sandbox.py` 的 `sb.spawn()` 硬上限在 `bin/luau.exe` 執行；
     解析 `\0SNAP` 幀→`envlog_replay.make_event`→`revelune.snapshot-hook/1` 事件流，
     綁 `origin.file = harness://<輸入sha256>#<檔名>`。
   - 接地 `envlog_replay.py` 驗證／重放與 `dualtrack_crosscheck.py` 交叉比對
     （常數池項 `{"literal": ...}`，只出 `AGREE`／`DISAGREE`／`INCONCLUSIVE` 信心附註）。
   - CLI：`--self-test`、`--discover`、`--run <fixture.luau> --out <dir>`。
3. **兩份無害合成夾具**：`tests/fixtures/synthetic_trace/case1.luau`（覆蓋全部 6 種事件）、
   `case2_budget.luau`（多事件與事件額度上限）。
4. **正式測試 `tests/test_envlog_trace_hook.py`**（16 案）＋自測 19 案全綠；
   接入 `package.json`（Python suites 28→29）、`verify_zip.py`、README 與文件。
5. **文件如實更新**：`Documentation/envlog_snapshot_hook_spec.md`、
   `Documentation/stage2_dualtrack_design.md`、`Documentation/自動化腳本說明.md`、
   `Documentation/README_DETAILS.md`，均註明「生產 runtime 未改、受控合成落地、禁執行不明樣本」。

## 二、紅線守護

- `npm test` rc=0（27 Node suites＋29 Python suites 全綠）。
- hygiene 16/16 通過（簡繁守衛抓到並修正 `tools/envlog_trace_hook.py` 的 `绝`→`決`）。
- `p684_readme_bullet_check.py` **13/13 數字全 OK**（7,478 entries／391.0 MB／187.0 MB／
  189.3 MB／372.9 MiB／180.6 MiB／包內日期 2026-12-23）。
- 故事三節、ccjvwsod／育成 致謝、作者 ezez.ez／協助者 caomod2077 標示全部保留。
- **A/B 雙格式對照（p746 鐵律）**：本輪新增工具／測試／文件，核心原始碼 77/77 與上輪發布包逐位元組相同；
  真實 v15.0 主力樣本 `9eccab05cff67267.lua` 跑 `auto-decompile.py` 得 451,788 B，
  與 p746 基線逐位元組一致（部分還原，未誤傷舊格式）。

## 三、完整發布鏈（改 README → 重建 exe → 重建 zip）

README／Documentation 變動 → `build_exe.py` 內嵌 README.md／Documentation，照鐵律先重建 exe
（`bebecaadf95e179c8b6a0d676b47f2b7`，67,030,106 B；從 PyInstaller CArchive 抽出確認內嵌
`README.md` 與 `Documentation/README_DETAILS.md` 皆為 29 Python suites＋`test_envlog_trace_hook`）→
bundle → 重建 zip → 封存數字推進到 0 drift → 三圈八項體檢 lap1/2/3 全 8/8 → 凍 mtime 立刻 install。

- 桌面與安裝副本 zip 同 md5 `438a3c355f464c646a65090c7a12f12b`（7,478 entries／189,337,260 B）；
  SHA-256 `2029a3b871d925e44c813455b7c53002b67ded90c35083fa5ae579c220879488`。
- exe SHA-256 `69ec56a0c3eb3b20b63f940592a00f6dbaac7bd56af740a365cd2be47e1ec2ed`。
- verify_zip rc=0 `ZIP VERIFIED`（包內 `test_envlog_trace_hook.py` # 16 passed）；
  p180 MISMATCHES 0（同步 5 檔後）；p318 未覆蓋 0；p550 rc0；shipproof 兩側各 10/10 PROVEN。
- 桌面只留 `Revelune-20261223.zip`＋`Revelune-GUI-v1.1.exe`，上一輪包移 `bak/desktop_superseded_zips/`。

## 四、邊界與如實

- 動態追蹤**只對專案自帶無害合成夾具**跑，拒絕一切不明樣本與 `sample/`；
  事件流只是信心附註，不是語意等價證明，也不改 `FULL`／`PARTIAL`／`UNRESOLVED` 三態判詞。
- 生產 `runtime/envlog.luau` 未改，真實混淆樣本的動態 hook 仍未啟動（沙盒加固前不執行不明樣本）。
- 本輪屬階段二最後一塊工具鏈補完，不增加凍結語料可計分還原力，強度／深度如實不灌水。

## 五、強度／深度（如實）

- 強度 `145,047.6 / 145,047.6 = 1.0`，**未達 1.20**。量測對最終包 `438a3c355f46…`（`p749_strength.log`）。
- 深度對前一日帳本**全軸 Δ0**（16 軸全 0），ledger 同綁 `438a3c355f46…`（`p749_depth.raw.log`）。

# Revelune — Lua / Luraph v15 Deobfuscator

[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Windows- GUI%20%2B%20CLI-green.svg)](https://github.com/max101318-code/Revelune/releases)
[![Target](https://img.shields.io/badge/Target-Luraph%20v15-red.svg)](https://lura.ph/)
[![Tests](https://img.shields.io/badge/tests-27%20Node%20%2B%2028%20Python-brightgreen.svg)](#testing)

> **[⬇ Download Revelune v1.1 — full portable bundle (189 MB)](https://github.com/max101318-code/Revelune/releases/download/v1.1/Revelune-v1.1.zip)**
> Unzip, double-click `Revelune-GUI-v1.1.exe`, drag a `.lua` file into the window. No Python / Node / Java setup.
> [Verify the download (SHA-256 & VirusTotal self-scan)](#verify-the-download) · [中文說明](#繁體中文說明) · [STORY.md](STORY.md)

![Revelune Before vs After — synthetic illustration](assets/before-after.png)

*Before / After (synthetic illustration): Luraph v15 VM dispatcher & encoded constant pool → structured Luau with named locals and restored control flow. No real obfuscated sample is shipped; verdicts are parser/equivcheck-gated, not semantic-equivalence proofs.*

Revelune is a **local, transparent, non-destructive** Lua / Luau deobfuscator. Its core engine targets **Luraph v15** with AST hooking, offline VM simulation, live REPL constant decryption, CFG/SSA lifting, and verifiable three-state outputs. It never modifies your original file, and the GUI runs fully offline after unzip.

## Why Revelune

- **One-click GUI, zero runtime setup** — the bundled `Revelune-GUI-v1.1.exe` embeds Node, a portable Python, and `luau-ast`; it finds the full core next to itself. Drag-and-drop works offline.
- **Honest verdicts** — `FULL` / `PARTIAL` / `UNRESOLVED` are decided only by the parser and the equivalence gate (`src/verify.js`, `src/equivcheck.js`). `AGREE`, `CONSERVED`, and confidence scores are annotations and never upgrade a verdict.
- **Non-destructive & reproducible** — every run writes `<name>_反混淆.lua` (result) and `<name>_原始混淆.lua` (byte-identical backup) beside the input. Every release is checked by 8 audit laps, an independent zip inventory gate, and a real A/B regression on both new and legacy formats.
- **Auditable breadth** — 22 obfuscator families, 5 bytecode formats, 5 Luraph versions, with every number and its source recorded in [`Documentation/coverage_matrix.md`](Documentation/coverage_matrix.md).

## Core pipeline: Luraph v15

| Stage | What it does | Where |
| --- | --- | --- |
| 1. AST hooking | Identify the VM dispatcher and closure makers; normalize v15.2 two-level makers to v15.0 shape | `core/obfuscators/luraph_v15/vmmap.py`, `normalize152.py` |
| 2. Offline VM simulation | Run the VM in an isolated Luau environment, quarantining anti-tamper paths | `runtime/envlog.luau`, `core/harness.py` |
| 3. REPL decryption | Request lazy constants from the runtime string pool; only retrieved values enter the lifted result | `src/devirt_bridge.py`, `core/obfuscators/luraph_v15/devirt.py` |
| 4. CFG / SSA lifting | Track virtual registers, restore control flow and scope, explicitly flag unexplored blocks | `core/obfuscators/luraph_v15/{devirt,structure,loops,backend,names}.py` |
| 5. Verification | Parse gate, token conservation, independent zip inventory, three-state header; confidence annotations do not upgrade verdicts | `src/verify.js`, `src/equivcheck.js`, `tools/release_zip_audit.py` |

Other engines (MoonVeil, Obscura, LuaAST, bytecode, and third-party decompilers) sit in a second-layer **extended routing** table dispatched by `src/signatures.json` (`by_verdict`). They are additive capabilities, not a replacement for the Luraph v15 mainline, and share the same three-state header and verification gate.

## Benchmarks (measured 2026-12-22)

Same bundled samples, same `deob.js`; reproducible with `tools/luraph_perf_table.py` (Node 22.23.4 / Python 3.13.14, Windows):

| Sample | Size | Functions | Revelune time | Verdict | Constant coverage |
| --- | -: | ---: | ---: | ---- | ----: |
| `Blox Fruit.lua` | 646 KB | 520 | 55.5s | PARTIALLY_RESOLVED | 100.0% |
| `+1 Speed Keyboard Escape.lua` | 544 KB | 316 | 32.5s | PARTIALLY_RESOLVED | 100.0% |
| `Grow A Garden 2 (1).lua` | 646 KB | 545 | 1m 53.0s | PARTIALLY_RESOLVED | 100.0% |
| `Grow a Garden.lua` | 804 KB | 1 | 10.6s | TRACE_ONLY | — |
| `9eccab05cff67267.lua` | 222 KB | 1 | 15.7s | TRACE_ONLY | — |
| `5ae248d6527b5c01.lua` | 171 KB | 1 | 4.6s | PARTIALLY_RESOLVED | — |

"Functions" is the number of functions actually visited in the final devirt round; "constant coverage" is **retrieved constants / new constant requests**, not a correctness rate. Verdicts come straight from the delivered header. Full column definitions and raw output: [`Documentation/p745_perf_report.json`](Documentation/p745_perf_report.json).

![Revelune GUI flow — schematic animation](assets/showcase-schematic.gif)

*GUI flow (schematic animation, not a screen capture).*

## Quick Start (CLI)

```bash
git clone https://github.com/max101318-code/Revelune.git
cd Revelune
npm install          # zero runtime dependencies; only verifies the tree, downloads nothing
pip install -r requirements.txt   # optional: pytest / rich; core uses stdlib only
copy config.example.json config.json   # optional: external tool paths, caps, pass switches
```

`npm install` deliberately installs nothing: this is a security tool that opens malicious files, so the supply-chain surface is kept minimal. Lua formatting is done by the bundled `luafmt` / `astclean`; every test is self-running.

```bash
node deob.js input.lua                       # single file, result in ./output/
node deob.js input.lua -o output.lua         # explicit output
node deob.js ./my_scripts_folder/            # batch a folder
node deob.js file1.lua file2.lua file3.lua   # multiple files
node deob.js input.lua --no-devirt           # behavior tracing only, always PARTIAL
node deob.js input.lua --detect              # identify the obfuscator only, no execution
```

When the Python interpreter is not `python`, set `PYTHON_BIN` (`set PYTHON_BIN=py` on Windows, `export PYTHON_BIN=python3` on Unix).
`auto-decompile.bat` 只收檔案或資料夾路徑，不會把字串當成 Lua 原始碼解析。

### Testing

`npm test` runs **27 Node suites and 49 Python suites**:
`config`、`status`、`vmguard`、`review`、`traceout`、`zh`、`engines`、`deobx`、`zero`、`zero_vm`、`luaxen`、`astclean`、`alias`、`remotefold`、`mvcontainer`、`verify`、`console`、`bytecode`、`bcconsts`、`luafmt`、`equivcheck`、`launcher`、`provision`、`shortcut`、`language`、`hygiene`、`banner_window` | `structure_deflatten`、`devirt_driver`、`luraph_lua51_output`、`test_self_running_suites`、`test_portable`、`test_auto_decompile`、`test_signatures`、`test_platform`、`test_sandbox`、`test_luau_inventory`、`test_sbom`、`test_benchmark`、`test_v15_pair_freeze`、`test_lua_threat_audit`、`test_release_zip_audit`、`test_luraph_banner_probe`、`test_opcode_map_infer`、`test_anti_sandbox_probe`、`test_vm_profile_crosscheck`、`test_obscura_lift`、`test_cipher_family_probe`、`test_moonveil_cs145`、`test_envlog_replay`、`test_dualtrack_crosscheck`、`test_dualtrack_benchmark`、`test_ir_pipeline`、`test_normalize152`、`test_dialect_syntax_gate`、`test_envlog_trace_hook`、`test_ir_printer`、`test_gui_i18n`、`test_ir_passes`、`test_goldzik_luraph_deob`、`test_stage1_acceptance`、`test_ironbrew_static_deob`、`test_concolic_explore`、`test_auto_pattern_mine`、`test_worker_pool`、`test_local_dashboard`、`test_luraph_v143_static`、`test_vanta_static`、`test_luraph_v15_next_static`、`test_centurion_static_inventory`、`test_loadstring_dump_unwrap`、`test_luraph_v14_family_probe`、`test_link_fetch`、`test_stage_pipeline`、`test_luraph_v151_static_probe`、`test_ib1_absorbed`。
Each suite prints its own case count; this file does not copy those numbers, because copying them drifted twice as suites grew.
`npm run regression` re-runs every file in `sample/`; `npm run equivalence` re-checks layout equivalence (token conservation, not a semantic proof).

## Verify the download

The SHA-256 of the release archive (and of the GUI exe) is published in the
[v1.1 Release notes](https://github.com/max101318-code/Revelune/releases/tag/v1.1). After
downloading, check it locally in PowerShell:

```powershell
Get-FileHash .\Revelune-v1.1.zip -Algorithm SHA256
```

**Scan the exe itself on [VirusTotal](https://www.virustotal.com/gui/home/upload).** What
matters most is the file you double-click — `Revelune-GUI-v1.1.exe` (66 MB). Upload that single
exe rather than the whole 189 MB archive: a deeply nested zip containing `node.exe`, a portable
`python.exe` and 100+ third-party reverse-engineering tools makes many AV engines skip deep
scanning or raise false positives on the bundled tools, which only makes users more suspicious.
VirusTotal's free web upload allows single files up to 650 MB, so the archive can be scanned too,
but scanning the exe alone is the cleaner signal. No pre-run VirusTotal result is claimed in this
README — a green badge pasted without a real scan would be misleading; run the scan yourself and
compare the SHA-256.

**Prefer zero binaries?** Clone the repo and run the plain-text JS/Python sources directly
([Quick Start](#quick-start-cli)) — no opaque executables, fully auditable under AGPL-3.0.

## Verifiable breadth

"Breadth" is not an adjective. Every count and its source are written in
[`Documentation/coverage_matrix.md`](Documentation/coverage_matrix.md):

- **22** obfuscator families (union of 21 signature keys and the `shell:psu_obfuscator` dispatch key)
- **5** bytecode formats (`by_kind` rows); **3** source-dialect parser rulings, **1** landed in the unified gate
- **5** Luraph versions (v11 / v14 / v15 / v15.1 / v15.2, with v15.2 an opt-in engine)

License provenance for comparison tools and public corpora is in
[`Documentation/tool_research_p741.md`](Documentation/tool_research_p741.md).
disrobe is source-available proprietary and Luactopus has no whole-repo license; both are listed as prior art only, never vendored or redistributed. The Hugging Face Lua Obfuscator Corpus is CC BY-SA 4.0, gated and research-only; nothing is downloaded or redistributed, and real sample bodies never enter the public package.

## Archive contents & limits

The archive's `Revelune-GUI-v1.1.exe` is a real graphical window: unzip and double-click, and it embeds Node, a portable Python and `luau-ast`, then finds the full core in the same folder. Static mode does not execute scripts; deep lifting and the "safety audit" each have their own boundary: the safety audit is a purely static heuristic hint, not a security guarantee, and `PARTIALLY_RESOLVED` / `unproven_lift` are kept honestly.

- The archive is **7,993 entries — 396.5 MB unpacked, 188.9 MB of compressed stream
  (191.4 MB as the file you download)** (measured on the built zip, 2027-01-01; **1 MB here is
  1,000,000 bytes**, so Windows Properties, which counts in MiB, reads the same archive as
  378.1 MiB unpacked / 182.5 MiB for the file — that difference is units, not drift) — and most of
  that is third-party decompilers (`decompiler-tools/`,
  302.2 MB / 7,617 entries; the 108 native .exe/.dll/.jar files inside that folder are
  178.3 MB) and the
  real sample corpus (`sample/`, 14.3 MB / 41 files) that the regression run measures against. It is not
  going to shrink while those stay verifiable. Folders the tool rebuilds on your machine
  (`output/`, `deob_output/`, `inbox/`, `decompiler-tools/_downloaded/`, caches) and the
  sponsor / payment-QR images some upstream tool folders ship for their own authors are
  deliberately not in the archive, so what you unzip is a clean tree.

## Documentation

- Home (this file): Luraph v15 mainline, benchmarks, install, CLI, verifiable breadth, license.
- [`STORY.md`](STORY.md): the developer story and special thanks (also kept below).
- [`Documentation/README_DETAILS.md`](Documentation/README_DETAILS.md): the pre-2026-12-21 full README with updated clone URL, sealed numbers and suite list.
- [`Documentation/coverage_matrix.md`](Documentation/coverage_matrix.md): the three counts and coverage matrix.
- [`Documentation/tool_research_p741.md`](Documentation/tool_research_p741.md): disrobe / Luactopus / Hugging Face license provenance.
- [`Documentation/envlog_snapshot_hook_spec.md`](Documentation/envlog_snapshot_hook_spec.md): offline snapshot hook event format.
- [`Documentation/stage2_dualtrack_design.md`](Documentation/stage2_dualtrack_design.md): stage-2 dual-track cross-validation; repeatable benchmark in `tools/dualtrack_benchmark.py`.
- [`Documentation/stage3_ir_design.md`](Documentation/stage3_ir_design.md): stage-3 IR and Pass pipeline; IR core in `tools/ir_pipeline.py`.
- [`Documentation/自動化腳本說明.md`](Documentation/自動化腳本說明.md): automation and tool scripts.
- [`TECHNICAL.md`](TECHNICAL.md): reverse-engineering methods, SCCP, opcode mapping, SSA renaming.
- [`README_ENGINES.md`](README_ENGINES.md): each engine's origin, license and measured limits.
- [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md): third-party license list.

---

## 繁體中文說明

### 給直接拖檔的使用者（不用懂程式）

- **要做什麼**：解壓縮後雙擊 `Revelune-GUI-v1.1.exe`，把 `.lua` 檔拖進視窗。不用安裝 Python／Node／Java，也不會抓工具。
- **跑完會拿到什麼**：原檔旁邊多出 `你的檔名_反混淆.lua`（還原結果）和 `你的檔名_原始混淆.lua`（逐位元組留底）。**原始檔一個字都不會被改**，每次發布前都當場驗一次。
- **怎麼判斷成功**：看結果檔最前面幾行的狀態。`完全還原` 只表示通過本樹的解析與常數覆蓋閘；`部分還原` 表示只交付已恢復的一部分；`UNRESOLVED`／行為追蹤不是可用的還原結果。未知不是通過。
- **不想讓工具執行腳本**：雙擊 `PUBLIC_MODE.bat`，預設純靜態、不複製到桌面、不下載工具。
- **重複拖同一支檔不會覆蓋舊結果**：會另存 `你的檔名 (2)_反混淆.lua`，舊的一對一個字都不動。

### 核心主線：Luraph v15

**Revelune's core engine targets Luraph v15 with AST hooking, offline VM simulation, live REPL decryption, CFG/SSA lifting, and verifiable outputs.** 其他引擎在第二層「擴充路由」；主線不被多引擎清單分散。五階段對照表見上方 [Core pipeline](#core-pipeline-luraph-v15)。

`FULL`／`PARTIAL`／`UNRESOLVED` 只由解析器與等價閘決定；`AGREE`／`CONSERVED`／信心分數都只是附註。

### 性能對照（2026-12-22 實測）

表格見上方 [Benchmarks](#benchmarks-measured-2026-12-22)。「函數數量」是最後一輪 devirt 實際走訪的函式數；「常數覆蓋率」是**已取回常數／新常數請求**，不是還原正確率。狀態直接讀交付檔頭三態，信心附註不升級判詞。

### 交付與限制

壓縮包內的 `Revelune-GUI-v1.1.exe` 是真正的圖形視窗：解壓後直接雙擊，內嵌 Node、可攜 Python 與 `luau-ast`，並就地找到同資料夾的完整核心。靜態模式不執行腳本；深度還原與「安全體檢」各有自己的界線：`安全體檢` 是純靜態啟發式提示，不是安全保證；`PARTIALLY_RESOLVED`／`unproven_lift` 如實保留。

### 文件導覽

- [`STORY.md`](STORY.md)：開發緣起與故事、特別致謝（亦保留於本檔下方）。
- [`Documentation/README_DETAILS.md`](Documentation/README_DETAILS.md)：2026-12-21 以前的完整 README，clone 網址、封存數字與套件清單已同步更新，查歷史論述用。
- [`Documentation/coverage_matrix.md`](Documentation/coverage_matrix.md)：三項數字與覆蓋矩陣。
- [`Documentation/tool_research_p741.md`](Documentation/tool_research_p741.md)：disrobe／Luactopus／Hugging Face 逐源授權查證。
- [`Documentation/envlog_snapshot_hook_spec.md`](Documentation/envlog_snapshot_hook_spec.md)：離線 snapshot hook 事件格式。
- [`Documentation/stage2_dualtrack_design.md`](Documentation/stage2_dualtrack_design.md)：階段二雙軌交叉驗證的盤點、裁決與邊界。
- [`Documentation/stage3_ir_design.md`](Documentation/stage3_ir_design.md)：階段三 IR 與 Pass 管線的盤點、裁決與邊界。
- [`Documentation/自動化腳本說明.md`](Documentation/自動化腳本說明.md)：自動化與工具腳本說明。
- [`TECHNICAL.md`](TECHNICAL.md)：逆向方法、SCCP、opcode 映射、SSA 重新命名。
- [`README_ENGINES.md`](README_ENGINES.md)：每台引擎的來源、授權與實測邊界。
- [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md)：第三方授權清單。

---

## 開發緣起與故事（Story & Credits）

Revelune 是一個由 14 歲開發者在短短 4 個月內從零打造完成的開源專案。

回顧這段旅程，一切始於 2025 年中。當時我剛接觸 Roblox 腳本，還只是一個連 Lua 語法都不懂的新手。從最初嘗試把「體型放大」與「飛行」功能拼裝改編，到花了一週啃完基礎教學、把數值一點點推向極限；後來又跨足 Python 與網頁 JavaScript 開發，並整合出了三合一載入器「美團腳本」（這也是專案環境路徑 MeituanHappyDog 的由來）。

在見證了腳本圈從開源共好走向封閉加密、大家只能依賴黑箱機器人解碼的現況後，我決定不再只當工具的使用者，而是親手打造一套透明、不改動原檔、人人都能一鍵上手的本地反混淆整合工具。在消化完核心逆向架構後，面對龐大的多引擎串接、嚴苛的位元組防呆與數十套回歸測試工程，我引入了 AI 協作與每日自動化工作流（歷經超過 700 輪自動迭代與驗證），在 4 個月內將 Revelune 一步步打磨成現在這個發布級的樣貌。

### Story Behind Revelune (English)

Revelune was built from scratch in just 4 months by a 14-year-old developer.

My journey started in mid-2025 as a complete beginner who didn't even know basic Lua syntax. From piecing together simple Roblox scripts and pushing game mechanics to their limits, to picking up Python and web JavaScript—which eventually led to creating my all-in-one loader, Meituan Script (the origin behind the MeituanHappyDog environment path in this repo).

After watching the scripting community shift from open-source sharing toward heavy commercial obfuscation and closed black-box bots, I decided to build a transparent, non-destructive, one-click local deobfuscator that anyone could run safely on their own machine. Combining reverse-engineering fundamentals with an AI-assisted daily automation workflow (spanning over 700 automated build and verification rounds), Revelune evolved into the full-featured suite you see today.

### 特別致謝（Special Thanks）

- **ccjvwsod**：感謝在 Discord 上無私開源反虛擬化核心原始碼（Thanks source to ccjvwsod on Discord），成為本專案底層引擎最重要的基石；本版本在此基礎上以 Node.js 重新建構外層驅動，實現了多實例並發與多工具自動級聯。
- **育成**：感謝一路上的技術啟發、核心資源提供與無私分享，沒有當初的推一把就沒有後來的美團腳本與 Revelune。
- **作者／維護者**：ezez.ez（Discord：`ezez.ez`）。本專案採 AGPL-3.0-only；
  重散布、改作或透過網路提供本專案時，請保留作者標示與授權原文（見 `LICENSE` 與 `NOTICE`）。
- **協助者**：caomod2077（舊授權檔保留了這個名字，經確認為協助者，不是作者）。

---

## License

This project is licensed under the [GNU Affero General Public License v3.0](LICENSE)
(`AGPL-3.0-only`). Author and maintainer: **ezez.ez** (Discord: `ezez.ez`).
Contributor: **caomod2077**.

作者／維護者為 **ezez.ez**（Discord：`ezez.ez`），協助者為 **caomod2077**。
重散布、修改或透過網路提供本專案
（或其衍生作品）時，必須保留作者標示與 `LICENSE`／`NOTICE` 原文，並依 AGPL v3 提供
相對應的原始碼。選 AGPL 是刻意的：反對把別人的努力藏在服務後面的黑箱機器人。

本工具內建（並可能自動下載）多個第三方反編譯／去混淆器，各自保留自己的授權
（含 GPL／AGPL 者，重散布條款不同於本專案的 AGPL v3，也不因本專案改採 AGPL 而自動改變）；
逐項明細見 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。

## Credits

Thanks source to **ccjvwsod** on Discord
This version was rebuilt by me using Node so that multiple Deobf instances can run simultaneously

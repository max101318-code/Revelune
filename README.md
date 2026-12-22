# Revelune — Lua / Luraph 反混淆器

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Node.js-18%2B-green.svg)](https://nodejs.org/)
[![Target](https://img.shields.io/badge/Target-Luraph%20v15-red.svg)](https://lura.ph/)

本地、透明、不改原始檔的 Lua／Luau 反混淆整合工具。圖形介面拖檔即可用；命令列可做批次與 watch。

## 核心主線：Luraph v15

**Revelune's core engine targets Luraph v15 with AST hooking, offline VM simulation, live REPL decryption, CFG/SSA lifting, and verifiable outputs.** 其他引擎在第二層「擴充路由」；主線不被多引擎清單分散。

| 階段 | 核心動作 | 本樹落點 |
| --- | --- | --- |
| 1. AST hooking | 認出 VM dispatcher 與 closure maker；v15.2 的兩層 maker 先正規化成 v15.0 形狀 | `core/obfuscators/luraph_v15/vmmap.py`、`normalize152.py` |
| 2. 離線 VM 模擬 | 在隔離的 Luau 執行環境跑 VM、隔離反篡改路徑，不碰外界 | `runtime/envlog.luau`、`core/harness.py` |
| 3. REPL 解密 | 對執行期字串池逐項要求惰性常數，拿回的東西才寫進提升結果 | `src/devirt_bridge.py`、`core/obfuscators/luraph_v15/devirt.py` |
| 4. CFG／SSA lifting | 追蹤虛擬暫存器、還原控制流與作用域，並把未探索區塊明確標出 | `core/obfuscators/luraph_v15/{devirt,structure,loops,backend,names}.py` |
| 5. 結果驗證 | 解析閘、token 守恆、獨立 zip 盤點與三態檔頭；信心附註不升級判詞 | `src/verify.js`、`src/equivcheck.js`、`tools/release_zip_audit.py` |

`FULL`／`PARTIAL`／`UNRESOLVED` 只由解析器與等價閘決定；`AGREE`／`CONSERVED`／信心分數都只是附註。

## 擴充路由（第二層）

MoonVeil、Obscura、LuaAST、位元組碼與其他第三方引擎經 `src/signatures.json` 的 `by_verdict` 分派：
它們是附加能力，不是 Luraph v15 主線的取代品。每一條路由沿用同一套三態檔頭與驗證閘。

## 性能對照（2026-12-22 實測）

同一批隨附樣本、同一個 `deob.js`，可重跑工具 `tools/luraph_perf_table.py`（Node 22.23.4／Python 3.13.14，Windows 本機）：

| 樣本 | 大小 | 函數數量 | Revelune 時間 | 結果狀態 | 常數覆蓋率 |
| --- | -: | ---: | ---: | ---- | ----: |
| `Blox Fruit.lua` | 646 KB | 520 | 55.5s | PARTIALLY_RESOLVED | 100.0% |
| `+1 Speed Keyboard Escape.lua` | 544 KB | 316 | 32.5s | PARTIALLY_RESOLVED | 100.0% |
| `Grow A Garden 2 (1).lua` | 646 KB | 545 | 1m 53.0s | PARTIALLY_RESOLVED | 100.0% |
| `Grow a Garden.lua` | 804 KB | 1 | 10.6s | TRACE_ONLY | — |
| `9eccab05cff67267.lua` | 222 KB | 1 | 15.7s | TRACE_ONLY | — |
| `5ae248d6527b5c01.lua` | 171 KB | 1 | 4.6s | PARTIALLY_RESOLVED | — |

「函數數量」是最後一輪 devirt 實際走訪的函式數；「常數覆蓋率」是**已取回常數／新常數請求**，不是還原正確率。狀態直接讀交付檔頭三態，信心附註不升級判詞。完整逐欄定義與原始輸出見
[`Documentation/p745_perf_report.json`](Documentation/p745_perf_report.json)。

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

## 給直接拖檔的使用者（繁體中文，不用懂程式）

- **要做什麼**：解壓縮後雙擊 `Revelune-GUI-v1.1.exe`，把 `.lua` 檔拖進視窗。不用安裝 Python／Node／Java，也不會抓工具。
- **跑完會拿到什麼**：原檔旁邊多出 `你的檔名_反混淆.lua`（還原結果）和 `你的檔名_原始混淆.lua`（逐位元組留底）。**原始檔一個字都不會被改**，每次發布前都當場驗一次。
- **怎麼判斷成功**：看結果檔最前面幾行的狀態。`完全還原` 只表示通過本樹的解析與常數覆蓋閘；`部分還原` 表示只交付已恢復的一部分；`UNRESOLVED`／行為追蹤不是可用的還原結果。未知不是通過。
- **不想讓工具執行腳本**：雙擊 `PUBLIC_MODE.bat`，預設純靜態、不複製到桌面、不下載工具。
- **重複拖同一支檔不會覆蓋舊結果**：會另存 `你的檔名 (2)_反混淆.lua`，舊的一對一個字都不動。

## Quick Start

### Prerequisites

- **Node.js**：v18.0.0 以上（命令列用；圖形 exe 已內建）
- **Python**：3.10 以上（後端工具用；圖形 exe 已內建可攜 Python）

### Installation

```bash
git clone https://github.com/max101318-code/Revelune.git
cd Revelune
npm install          # 零執行期依賴，只驗證樹；不下載任何套件
pip install -r requirements.txt   # 選用：pytest／rich；核心只用標準函式庫
copy config.example.json config.json   # 選用：外部工具路徑、上限、Pass 開關
```

`npm install` 不裝任何東西，這是刻意的：這是一套會打開惡意檔案的安全工具，供應鏈表面越小越好。
Lua 端的格式化由隨附的 `luafmt`／`astclean` 完成，每個測試都是自跑腳本。
`npm test` 跑 **27 Node suites and 28 Python suites**：
`config`、`status`、`vmguard`、`review`、`traceout`、`zh`、`engines`、`deobx`、`zero`、`zero_vm`、`luaxen`、`astclean`、`alias`、`remotefold`、`mvcontainer`、`verify`、`console`、`bytecode`、`bcconsts`、`luafmt`、`equivcheck`、`launcher`、`provision`、`shortcut`、`language`、`hygiene`、`banner_window` | `structure_deflatten`、`devirt_driver`、`luraph_lua51_output`、`test_self_running_suites`、`test_portable`、`test_auto_decompile`、`test_signatures`、`test_platform`、`test_sandbox`、`test_luau_inventory`、`test_sbom`、`test_benchmark`、`test_v15_pair_freeze`、`test_lua_threat_audit`、`test_release_zip_audit`、`test_luraph_banner_probe`、`test_opcode_map_infer`、`test_anti_sandbox_probe`、`test_vm_profile_crosscheck`、`test_obscura_lift`、`test_cipher_family_probe`、`test_moonveil_cs145`、`test_envlog_replay`、`test_dualtrack_crosscheck`、`test_dualtrack_benchmark`、`test_ir_pipeline`、`test_normalize152`、`test_dialect_syntax_gate`。
每個套件自己印出案數；本檔不抄那些數字，因為套件增加時抄過的數字已經過期兩次。
`npm run regression` 會把 `sample/` 每支檔重跑一遍，`npm run equivalence` 重量配置設定的布局等價（是 token 守恆，不是語意證明）。

### Basic Commands

```bash
node deob.js input.lua                       # 單檔，結果放 ./output/
node deob.js input.lua -o output.lua         # 指定輸出
node deob.js ./my_scripts_folder/            # 批次資料夾
node deob.js file1.lua file2.lua file3.lua   # 多檔
node deob.js input.lua --no-devirt           # 只做行為追蹤，永遠只報部分還原
node deob.js input.lua --detect              # 只認殼，不執行
```

Python 指令不是 `python` 時，設 `PYTHON_BIN`（Windows 用 `set PYTHON_BIN=py`，Unix 用 `export PYTHON_BIN=python3`）。
`auto-decompile.bat` 只收檔案或資料夾路徑，不會把字串當成 Lua 原始碼解析。

## 可驗證的「廣」

「廣」不是形容詞。本樹把可重查的數字與每格出處寫在
[`Documentation/coverage_matrix.md`](Documentation/coverage_matrix.md)：

- 混淆器家族數 **22**（21 個簽名鍵與 `shell:psu_obfuscator` 派工鍵的聯集）
- 位元組碼格式數 **5**（`by_kind` 五列）；源文件方言 parser 裁決 **3**，目前統一閘落地 **1**
- Luraph 版本數 **5**（v11／v14／v15／v15.1／v15.2，其中 v15.2 只有 opt-in 引擎）

對照工具與公開語料的授權查證見
[`Documentation/tool_research_p741.md`](Documentation/tool_research_p741.md)。
disrobe 是 source-available 專有授權、Luactopus 沒有整機授權，兩者都只列 prior art，不 vendored、不散布原始碼；
Hugging Face Lua Obfuscator Corpus 是 CC BY-SA 4.0、gated、研究用途，本輪不下載、不散布內容，真實樣本本體維持不進公開包。

## 交付與限制

壓縮包內的 `Revelune-GUI-v1.1.exe` 是真正的圖形視窗：解壓後直接雙擊，內嵌 Node、可攜 Python 與 `luau-ast`，
並就地找到同資料夾的完整核心。靜態模式不執行腳本；深度還原與「安全體檢」各有自己的界線：
`安全體檢` 是純靜態啟發式提示，不是安全保證；`PARTIALLY_RESOLVED`／`unproven_lift` 如實保留。

- The archive is **7,460 entries — 390.7 MB unpacked, 186.7 MB of compressed stream
  (189.0 MB as the file you download)** (measured on the built zip, 2026-12-22; **1 MB here is
  1,000,000 bytes**, so Windows Properties, which counts in MiB, reads the same archive as
  372.6 MiB unpacked / 180.3 MiB for the file — that difference is units, not drift) — and most of
  that is third-party decompilers (`decompiler-tools/`,
  297.9 MB / 7,158 entries; the 108 native .exe/.dll/.jar files inside that folder are
  178.3 MB) and the
  real sample corpus (`sample/`, 14.3 MB / 41 files) that the regression run measures against. It is not
  going to shrink while those stay verifiable. Folders the tool rebuilds on your machine
  (`output/`, `deob_output/`, `inbox/`, `decompiler-tools/_downloaded/`, caches) and the
  sponsor / payment-QR images some upstream tool folders ship for their own authors are
  deliberately not in the archive, so what you unzip is a clean tree.

## 文件導覽

- 首頁（本檔）：Luraph v15 核心主線、性能對照、安裝、拖檔、可驗證的廣、授權。
- [`Documentation/README_DETAILS.md`](Documentation/README_DETAILS.md)：2026-12-21 以前的完整 README，clone 網址、封存數字與套件清單已同步更新，查歷史論述用。
- [`Documentation/coverage_matrix.md`](Documentation/coverage_matrix.md)：三項數字與覆蓋矩陣。
- [`Documentation/tool_research_p741.md`](Documentation/tool_research_p741.md)：disrobe／Luactopus／Hugging Face 逐源授權查證。
- [`Documentation/envlog_snapshot_hook_spec.md`](Documentation/envlog_snapshot_hook_spec.md)：離線 snapshot hook 事件格式。
- [`Documentation/stage2_dualtrack_design.md`](Documentation/stage2_dualtrack_design.md)：階段二雙軌交叉驗證的盤點、裁決與邊界；可重複基準流程見 `tools/dualtrack_benchmark.py`。
- [`Documentation/stage3_ir_design.md`](Documentation/stage3_ir_design.md)：階段三 IR 與 Pass 管線的盤點、裁決與邊界；IR 核心見 `tools/ir_pipeline.py`。
- [`Documentation/自動化腳本說明.md`](Documentation/自動化腳本說明.md)：自動化與工具腳本說明。
- [`TECHNICAL.md`](TECHNICAL.md)：逆向方法、SCCP、opcode 映射、SSA 重新命名。
- [`README_ENGINES.md`](README_ENGINES.md)：每台引擎的來源、授權與實測邊界。
- [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md)：第三方授權清單。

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

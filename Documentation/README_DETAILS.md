# Revelune 完整文件（首頁的細節版）

> 這份是 2026-12-21 首頁縮版之前的完整 README，逐字保留，方便查閱歷史論述與舊章節。
> **Clone 網址請以根目錄 `README.md` 為準**：`https://github.com/max101318-code/Revelune.git`。
> 本檔除 Quick Start 的 clone 網址、封存數字與套件清單已隨新一輪更新外，其餘逐字封存；現行安裝指令以根目錄 `README.md` 為準。
> 逐源授權與可驗證覆蓋範圍見 `tool_research_p741.md` 與 `coverage_matrix.md`。

# Revelune — Lua / Luraph 反混淆器

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Node.js-18%2B-green.svg)](https://nodejs.org/)
[![Target](https://img.shields.io/badge/Target-Luraph%20v15-red.svg)](https://lura.ph/)

A standalone, high-performance deobfuscator for Roblox Luau scripts protected by **Luraph v15**.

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

- **要做什麼**：雙擊 `START.bat`（或桌面的「Revelune」圖示）開選單；要處理一支檔案，
  直接把 `.lua` 檔**拖到那個桌面圖示上**放開就好，不用選任何選項、不用打指令。
- **跑完會拿到什麼**：桌面上多出兩份檔——`你的檔名_反混淆.lua`（還原結果）和
  `你的檔名_原始混淆.lua`（你那份混淆檔的留底，逐位元組相同）。**你的原始檔一個字都不會被改**，
  這一條每次發布前都當場驗一次（輸入檔跑前跑後相同才算過）。批次資料夾時每支檔各有一對。
- **要等多久**：一般幾十秒內（今天實測：170,950 B 的 Luraph 檔走完全部鏈子 6.2 秒）。
  1.6 MB 那種大檔可能超過 15 分鐘。超過 45 秒沒動靜，視窗會自己印一行 `... 仍在執行，已花 45 秒`
  當心跳（每 45 秒一行）—— 那是它在等外面的反編譯器，不是當掉，先別關。
  位元組碼那幾台讀者另有兩行狀態可看：`[慢]` 只是告訴你這一檔已經比**實測最壞值**（1.6 MB 空載
  181 秒）更久，**該跑的照樣跑**；`[上限]` 才會真的少派一台（預算隨檔案大小給：每 KiB 一秒、
  300 秒打底、1,800 秒封頂）。看到 `[上限]` 時這一次的結果可能比機器空著時小，請等電腦閒下來
  再拖一次，或先設 `DEOB_READER_CEILING_S` 把預算拉高。
- **不想讓工具執行你的腳本？用 `PUBLIC_MODE.bat`**：雙擊它（或把檔案拖到它上面）開的是
  「公開發行模式」——那一個視窗裡**預設不執行任何輸入**（純靜態分析）、**不把結果複製到桌面**、
  **不自動下載任何工具**。它需要系統 PATH 已有 Python；`START.bat` 的 `[8]` 只為當時視窗準備可攜環境，
  不會自動供另一個 `PUBLIC_MODE.bat` 視窗使用。你平常用的 `START.bat` 與桌面圖示完全不受影響。沒有相符專用解碼器時，
  仍會做可證明的靜態清理與格式化；只有零變換才等於格式化原文。未還原不代表位元組不變，
  結果仍誠實標「未還原（純靜態清理, 沒有執行輸入）」；想在那個視窗裡暫時放行執行，指令後面加
  `--allow-execute`（只對那一次生效）。細節在下面「執行模型與公開發行模式」一節。
- **重複拖同一支檔不會覆蓋舊的結果**：桌面上那對名字已經存在時，這一次會另外寫成
  `你的檔名 (2)_反混淆.lua`／`你的檔名 (2)_原始混淆.lua`，舊的一對一個字都不動（這一輪把同一支檔連拖兩次驗過）。所以**改過檔案再拖回來時，請看編號最大的那一個**，不然會以為「怎麼跑完沒變化」。
- **桌上完全沒多出檔案**時：那代表這一次沒有任何工具能還原，視窗最後會印 `[交付] 沒有工具能還原這一檔`
  之類的一行，而你丟進來的那支檔仍然原封不動在那裡；這種情形請把視窗的截圖跟原始檔一起留下來。
  另一種可能是它把結果只放在 `output/`（找不到桌面資料夾時會明說 `結果只在 output/`）。
- **怎麼判斷成功**：打開 `你的檔名_反混淆.lua` 看**最前面幾行**。寫「完全還原」表示它自認為解完了；
  位元組碼輸入的「完全還原」從 2026-11-18 起還要多過一道獨立常數覆蓋複驗（檔頭會多一行
  「位元組碼指令流有引用、而且在本檔裡找得到的常數」當證據）；覆蓋**無法驗證**時——例如
  Lua 5.2–5.4／LuaJIT／Luau v10+ 這些還沒建模的格式——即使解出文字也只簽「部分還原」：
  未知不是通過。寫「部分還原」表示交付只包含已恢復的一部分；未恢復內容可能仍在原始混淆檔裡，
  也可能已被工具省略，不能把交付檔當成完整程式。如果看到「注意: 本檔沒有經過去虛擬化」或
  「注意: 行為追蹤沒有產出」這兩句，那一支只是執行記錄或原檔排版，**不是可用的還原結果**，
  請把檔名和原始檔一起留下來。
- **2026-11-17 起同一檔重拖可能「變小但更完整」**：行為追蹤沙盒補齊了 `load`／`loadfile`／`dofile`
  與 debug 庫的五個名字之後，某些原本**死在自己保鏢檢查**的殼會跑完整個腳本——交付的位元組數可能
  比上一版少（停機說明換成了完整結果），判定的依據永遠是**檔頭那行狀態**與本體內容，不是大小。
- **檔頭寫「缺少讀者: …」的那幾台根本沒有跑過**：這代表這一檔的棒次表還要某台工具（最常見的是需要
  Java 的 `unluac`），而這台電腦找不到它的執行環境。那一步沒有跑，所以狀態是「部分還原」而不是
  「完全還原」——那是收回一句本來就不該給的保證，不是你的腳本被解得比較少。兩件事分開講才對：
  你的**腳本本體一個字都沒被改**（實測：檔頭之後逐字相同，差的 487 B 全在檔頭那幾行說明），而在
  裝齊 Java 的電腦上這一行根本不會出現、交付與前一天逐位元組相同（實測 md5 `cf8d5faf4f5a…`）。
  你要做的事只有一件：把缺的執行環境補齊（選單 `[8]`，抓完別關那個視窗，它只在那個視窗生效；
  或換一台裝好的電腦），再把**原本那支混淆檔**拖進來一次（選單 `[1]`）——不要拿交付檔去跑，那樣只會越跑越差。
- **文件裡的位元組數不是在說你的檔**：像「末端交付 49,323 B／2,128 行」「中途交回 60,064 B／2,049 行」
  是我們固定測試腳本的尺寸，用來每天比有沒有退步；你會拿到的那份大小取決於你自己的腳本。
- **有一種檔案要你自己點名才救得回來**：`.luac` 位元組碼如果被人**把作業碼編號重排過**，預設那幾台讀者
  會讀出滿篇亂碼或直接拒絕，這一種要你在指令後面多打一段 `--order`（那是「自己排工具順序」的意思，
  不打就照預設排）：
  `python auto-decompile.py D:\你的位元組碼資料夾 --order opsleuth,unluac_rs,main_launcher --static-only --no-provision`。
  它先把被重排的編號排回去，再交給後面的讀者讀出可讀源碼；**整包一起丟**比一支一支丟準得多
  （實測：同一專案的 7 支一起 → 38 欄全部排對；只丟 1 支 → 只排對 27 欄，這時它會明確拒絕、
  連半成品都不留）。這條明確靜態、禁止自動補件的整鏈不會執行你的檔案；LuaJIT 的檔它一律拒（實測推不出可信的表）。
  選單 `[1]` 沒有地方能打 `--order`，這一種請用上面的 Python 指令列；`auto-decompile.bat` 只收檔案或資料夾路徑。
- **想另外拿到一份「保留原本變數名字」的文字，就自己點名這一台**（「點名」= 在指令後面多加一段
  `--order`；不打就完全照預設跑，你不需要做任何事）：
  `python auto-decompile.py D:\你的.luac --order tovek_dec,unluau,luau_dec,luadicrous,main_launcher --static-only --no-provision`。
  2026-11-05 進場的 `tovek_dec` 在我們這裡讀得動 v4、v6、v12（上游宣稱 v4～14，v3 它直接拒絕、不交檔），
  它交出的每一份都過我們自己那道「只解析、不執行」的閘門（實測 6/6）。要講清楚的是：它是**旁證不是交付**——
  它的文字會以 `檔名_tovek_dec.lua` 放在輸出資料夾裡，桌上那份 `檔名_反混淆.lua` 不會被換掉，因為我們的
  排名選較大的那份，而它交的是較短的文字（實測 29 支凍結 chunk：點名前後**變多的 0 支、變少的 0 支、
  逐字相同的 29 支**）。差別在名字：同一支 `loop_v12.luac` 它留著 `sum`／`i`／`n`，當選那份把它們改名成
  `v1`／`v2`／`v3`。這條明確靜態、禁止自動補件的整鏈不會執行你的檔案。詳細數字在 `README_ENGINES.md` 的 `tovek_dec` 那一條。
- **Prometheus 預設鏈不夠用時，可另跑靜態第二讀者**：
  `python auto-decompile.py "D:\你的.lua" --order prometheus_fixed,main_launcher --static-only`。
  `--order` 會**取代**預設棒次，不是自動多加一台；`prometheus_fixed` 只處理它認得的 Prometheus／WeAreDevs
  變體，交付可能比預設鏈更短，而且一律最多標「部分還原」。它不執行輸入、不上網；錯誤品牌會拒絕且不寫輸出，
  靜態解釋器的配置與迭代也有預算。詳細邊界見
  `README_ENGINES.md` 的 `prometheus_fixed` 那一條。
- **還原檔裡出現 `proto_s1a2b3c4d5e6f` 這種名字是正常的**：那是「這支函數的內容摺出來的序號」，
  不是原始碼的函數名，也不是本機路徑；同一支檔重跑會得到同一個名字（這一條今天才釘進老舊的
  「同檔兩跑逐字不同」缺陷）。它旁邊一定有一行 `-- devirt:` 說明，看到那行就照那行讀。
- 想看更完整的中文說明：`README_ENGINES.md`（每台工具能做到什麼）與
  `Documentation\自動化腳本說明.md`（每一個選單項目）。

> **This is the merged build.** It ships `decompiler-tools/` (verified third-party
> decompilers/deobfuscators), the auto-enabling launcher (`auto_tool_launcher.js`),
> and the smart dispatcher (`auto-decompile.py`). If you just want to restore a file
> without deciding which tool fits, drop it onto **`auto-decompile.bat`** — or read
> [`README-INTEGRATED.md`](README-INTEGRATED.md) for the whole entry-point map.
> On Linux/macOS the same dispatcher is `./auto-decompile.sh <檔案|資料夾|連結>`: same
> Python file and the same dispatcher contract: `0` means at least one step delivered a file,
> not that the script is fully restored; `1` means no step delivered; `2` is usage/input error;
> `3` means no runnable plan. Automation must read `[總結]` or the delivered header for the
> actual `FULLY_RESOLVED` / `PARTIALLY_RESOLVED` / `TRACE_ONLY` / `UNRESOLVED` state.
> A successful run keeps its per-tool output under `output/` and also drops **two**
> files on your Desktop: `<原檔名>_反混淆.lua` (the restored script, re-indented) and
> `<原檔名>_原始混淆.lua` (a byte-identical copy of the obfuscated input, so the pair
> stays together). `--no-original` keeps only the lift, `--no-desktop` /
> `DEOB_DESKTOP=0` skips the Desktop entirely, `--desktop-dir` points it elsewhere.
> An `http(s)://` link works as the input too (`START.bat` menu `[7]`): it is fetched
> as an ordinary HTTP client into `input_downloads/`, and a link the site only serves
> to approved executors is reported instead of worked around - the report now quotes
> the HTTP code, Content-Type, size, the first bytes and what kind of page it looks
> like (login / bot-check / denied / plain web page), so you can tell a gated link
> from a wrong one.
>
> **More than one file at a time**: drop a whole **folder** (menu `[1]`,
> `auto-decompile.bat`, or `python auto-decompile.py <folder>`) and every script inside
> is restored in turn, each with its own Desktop pair; our own output folders,
> `node_modules/` and already-restored `*_反混淆.lua` files are skipped, and the program
> folder itself is refused. A **GitHub repo or `/tree/` folder page** in `[7]` is listed
> through GitHub's public API and every script in it is plain-downloaded and restored.
> `--watch [DIR]` (menu `[10]`) keeps an inbox folder running: a file is picked up once
> it stops growing, and the drop is then moved to `processed/` - unless you ask for
> `--keep-inbox` (or `DEOB_WATCH_MOVE=0`), which leaves the original exactly where it is
> and remembers the run in `<inbox>/.deob-processed.json` instead. The menu's
> `請輸入選單編號（要貼連結也可以）` box takes a number or a link only - a path belongs
> at the `請給檔案或資料夾路徑` prompt after
> `[1]`, where the quotes Windows "Copy as path" adds are stripped for you. Details in
> [`ONE_CLICK_README.md`](ONE_CLICK_README.md).
>
> **Menu `[11]` is the other direction - it obfuscates.** `python auto-obfuscate.py` wraps
> the eight obfuscators bundled under `decompiler-tools/3-obfuscators/` (Prometheus,
> IronBrew2, Hercules, LUA-Obfuscator, the user's own `ZERO Obfuscator v2.21` offline
> build, Obscura, Clyde, and LuaXen) behind one engine name plus one strength level, and
> each level carries the restore claim this folder's own deobfuscators were measured to
> lift (`--list` prints that table, and `[11]` prints it before asking you for anything).
> The file you name is **copied** into `output/obfuscate/<timestamp>/` first - the script
> you drop is only ever read - the product must parse as Lua 5.1 and print byte-identical
> stdout before it is delivered as `檔名_混淆.lua` (the interpreter for that stdout compare
> is picked per engine: the ZERO offline build targets Luau, so its gate runs
> `bin/luau.exe`), and the run then immediately points the
> deobfuscators back at it, so you get `[同價]` / `[實測] FULL|PARTIAL|UNRESOLVED` rather than
> a bare exit code. `3` means the obfuscated file is sound but only partly restores. An
> engine a machine cannot run is listed as `缺: …` instead of being guessed at.
>
> **The menu speaks either language, and says which it is.** The default is Chinese; the
> first start asks `en or zh`, stores the answer in `%LOCALAPPDATA%\MeituanHappyDog\language.txt`,
> and every later start opens straight in that language. Menu `[12]` (English menu:
> `[12] Menu language`) changes it and re-opens the menu, and an Enter press keeps the current
> choice. `DEOB_LANG=en` in the environment picks it for one run without touching the stored
> file. What the switch covers is the menu, the prompts and the header lines the tool writes
> into the restored file; the Python dispatcher's own progress lines (`[啟動]`, `[執行] [n/N]`,
> `[總結]`) are still Chinese, and the restored script is never reworded. A run prints
> `[啟動] <檔名>` the instant
> you drop a file, then `[執行] [n/N] <工具>` per step, the child tool's own output
> live (no more silently buffered minutes), `這一步花了 X 秒` per step, and a
> `... 仍在執行，已花 X 分 YY 秒` line every 45 seconds so a long devirtualisation on a
> big script cannot be mistaken for a freeze.
>
> **Some scripts finish themselves over the network, and this folder says so.** A file whose
> last statements are `loadstring(game:HttpGet(...))` - or the same shape around a plain
> `https://…` / raw-file URL - keeps the real code outside itself. When that chain is provable
> from the file's own bytes (the fetched text really is what reaches the call), the delivered
> header no longer claims 完全還原: it reports 部分還原, names the addresses the file reads
> (credential parameters such as `key=` / `token=` are masked out), and states that the rest is
> not in this file. We do not fetch a URL found inside a script: only `[7]`, where you paste a
> link yourself, ever makes a request.
>
> `START.bat` menu `[9]` (or `tools/make-shortcut.ps1`) installs the folder to
> `Documents\LuaRestore` and puts the Desktop shortcut with the product icon there -
> the one thing a zip cannot carry by itself. It copies with `robocopy /E` only: it
> never deletes or mirrors, and it leaves an install that already runs alone unless
> you pass `-Refresh`.

---

## Overview

Luraph v15 compiles Luau scripts into an interpreted virtual machine (VM) with flattened dispatch loops, encrypted memory buffers (`LPH_ENCSTR`, `LPH_ENCFUNC`), and anti-tamper crash traps (`LPH_CRASH()`).

This tool acts as a reverse compiler:
- Recovers original control flow structures (`if/else`, `while`, `for`, `repeat/until`) from low-level VM dispatchers.
- Decrypts lazy in-memory constants using a live sandboxed Luau runtime.
- Isolates and bypasses anti-tamper traps to discover hidden code paths.

---

## How It Works

The deobfuscator operates across 5 stages:

```
┌────────────────────────┐
│ Protected Luraph Script│
└───────────┬────────────┘
            │
            ▼
┌────────────────────────┐
│ 1. AST Hooking         │ ➔ Discovers VM dispatchers & hooks closure makers
└───────────┬────────────┘
            │
            ▼
┌────────────────────────┐
│ 2. Sandboxed Simulation│ ➔ Runs in offline Roblox VM; isolates anti-tamper traps
└───────────┬────────────┘
            │
            ▼
┌────────────────────────┐
│ 3. Live REPL Decryption│ ➔ Queries in-memory Luau VM to decrypt lazy constants
└───────────┬────────────┘
            │
            ▼
┌────────────────────────┐
│ 4. CFG & SSA Lifting   │ ➔ Reconstructs control flow graph & loop structures
└───────────┬────────────┘
            │
            ▼
┌────────────────────────┐
│ 5. Polish & Naming     │ ➔ Infers local variable names from Roblox API usage
└───────────┬────────────┘
            │
            ▼
┌────────────────────────┐
│ Clean Luau Source Code │
└────────────────────────┘
```

1. **AST Analysis & Hooking (`vmmap`)**:
   Parses the input script with `luau-ast` to map out the VM interpreter loop and closure constructors. Injects non-destructive telemetry hooks to track proto execution and register states.

2. **Sandboxed Simulation (`harness`)**:
   Executes the script inside an isolated, offline Roblox engine emulator (`envlog.luau`). If execution encounters an anti-tamper trap (`LPH_CRASH()`), the engine identifies the responsible function, disables the trap path, and reruns along stable branches.

3. **Live REPL Memory Decryption (`devirt`)**:
   Luraph's lazy encryption requires dynamic decryption keys. The engine communicates directly with an active Luau REPL process via IPC to decrypt string and numerical constants live in memory.

4. **Control Flow Graph (CFG) Reconstruction (`structure`, `loops`)**:
   Uses Sparse Conditional Constant Propagation (SCCP) to trace virtual register values. Basic blocks are assembled into a control flow graph, restoring nested loops (`while`, `for`, `for-in`) and branching logic (`if/elseif/else`). The acyclic branch structurer only rewrites arms when their join and condition are provable; loops, unsafe sharing and open-ended graphs keep the conservative dispatcher fallback. Readable structure is not by itself proof that the whole program returned.

5. **Polish & Variable Naming (`backend`, `names`)**:
   Virtual registers are analyzed across basic blocks using Static Single Assignment (SSA) web analysis. Variables are assigned context-aware names based on Roblox API usage (e.g. `Players`, `TweenService`, `ReplicatedStorage`), and the output is verified through syntax compilation.

> **When the sandbox records nothing.** Stage 2 gives each trace attempt a wall clock
> (`--timeout`, default 90s). A script that stays inside its own decoder loop before the
> harness can record a single statement never reaches the runtime's own time budget, so it
> is cut off with no trace. That run still delivers: deob.js falls back to the static
> cleanup (`astclean` + the layout pass) over the original input and writes it under a
> header stating plainly that nothing was devirtualized. `npm run regression` checks with
> `luau-ast` that what the cleanup emits is still parseable Lua.

> For compiler theory, opcode mechanics, and detailed analysis passes, see [TECHNICAL.md](TECHNICAL.md).

---

## Features

- **Full Devirtualization**: Recovers high-level control flow, closures, and scoping instead of simple trace logging.
- **Optimized Symbolic Engine**: Shared mode-dispatch cache, iterative AST traversal, and declaration memoization deliver up to 2.1x faster devirtualization.
- **Robust Table Lifting**: Handles `table.pack`-style packed lists (`{n = count}`) in VM registers, plus symbolic indexing, comparison, and boolean coercion on packed values.
- **Fast-Path Engine**: Skips redundant verification passes once all constants are decoded live.
- **Offline Roblox Sandbox**: Includes offline models for Roblox services, `Path2D`, `UDim2`, `Vector3`, `CFrame`, and executor globals. No Roblox client needed.
- **Self-Contained**: Luau binaries, runtime emulators, and analysis modules are bundled directly inside this repository.

---

## Architecture: JS Driver + Python Core

```
deobx.js  (friendly batch front end, drag & drop, logs + exit codes)
   │
deob.js   (CLI: args, config, detect/fingerprint, engine routing, status headers)
   ├─ src/bytecode.js   compiled-input detection by magic header (Lua 5.x / LuaJIT / Luau)
   ├─ src/platform.js   can a bundled binary run here? (exec bit, PE header, dotnet-only)
   ├─ src/engines.js    external engine runner (engines.json: detect → cmd → then-chains)
   ├─ src/static.js     built-in static decoders (`zero_obf`, `luaxen`), no execution
   ├─ src/astclean.js   generic token-aware cleanup: constant folding + dead-code elimination
   ├─ src/luafmt.js     whitespace-only layout pass, gated by src/equivcheck.js: a rewrite
   │                    that moves, adds or drops a token is refused and the pre-layout
   │                    text is what gets delivered
   ├─ src/shebang.js    a `#!` first line stays first: every header is written BELOW it, in
   │                    text (place) and in bytes (order), or the delivered file will not parse
   ├─ src/eol.js        one line rule for the whole pipeline: Lua and Luau end a comment, a
   │                    short string and a physical line at a lone `\r` too, so a file saved that
   │                    way is not one giant comment (shared by luafmt, astclean, exprvm,
   │                    shebang, fingerprint, status and deob.js; `\r\n` stays ONE break)
   ├─ src/harness.js    sandboxed Luau runtime (DEOB_LUAU_EXE / DEOB_LUAU_AST_EXE override)
   └─ src/driver.js ──► src/devirt_bridge.py ──► core/harness.py + core/sandbox.py
                        (Python symbolic execution, CFG/SSA lifting, name inference;
                        sandbox.py caps every traced child - Job Object on Windows,
                        setrlimit on POSIX - and says what the caps are)
```

The Node side owns CLI, detection, sandboxing and text passes; the Python side
(`core/`, stdlib only) owns devirtualization. They communicate through
`devirt_bridge.py` with a hard timeout and graceful degradation.

### Bytecode front end (`.luac` / `.luauc` / `.ljbc` / `.bin`)

Inputs are checked for compiled magic headers before anything else:
`1B "Lua"` (Lua 5.1-5.4), `1B "LJ"` (LuaJIT). Luau carries no magic string at all — its
very first byte **is** the BCVersion, so a `.luac` is recognised by that byte and nothing
else (measured 2026-10-18: official `luau-compile` 0.743 writes `0e 03`, 0.656 `06 03`,
0.623 `05 02`, 0.590 `03 09`; the old `00 "luau"` rule matched no file any compiler ever
wrote). `tools/bytecode_probe.py` prints what the shipped table decides, without executing.
Bytecode is routed to a decompiler engine from `engines.json`:

| Engine | Tool | Covers | Needs |
|---|---|---|---|
| `unluac_java` | [unluac](https://sourceforge.net/projects/unluac/) (MIT) | Lua 5.1-5.4 bytecode → source (stdout captured) | Java 8+, `UNLUAC_JAR` (or `--provision unluac`) |
| `unluau_cli` | [Unluau](https://github.com/atrexus/unluau) | Luau bytecode → source | bundled exe in `decompiler-tools/` |
| `luau_decompiler_rs` | [luau-decompiler](https://github.com/PumbaaDev/luau-decompiler) (MIT, Rust) | Luau bytecode -> source (its own `--help`: `Supports bytecode v3-9`) | native exe bundled under `decompiler-tools/1-bytecode-decompilers/luau-decompiler/bin`; exercised on this machine since 2026-10-18: the bundled v6 chunk comes back as 2,326 B of readable source through the full pipeline, the same source compiled to BCVersion 3 and BCVersion 6 lifts to 585 chars that match each other byte for byte, and BCVersion 14 lifts to 357 chars with both declared functions missing - so the dispatcher caps a BCVersion >= 10 result as a partial restore. It runs after `unluau_cli`. `LUAU_DEC_EXE` points the python dispatcher at your own build |
| `clua_decompiler` | [cLuaDecompiler](https://github.com/Coldzer0/LuaDecompiler) (**AGPL-3.0**) | Lua 5.1-5.5 bytecode → source (not Luau) | native exe bundled under `decompiler-tools/1-bytecode-decompilers/LuaDecompiler/bin` (rebuild: `lazbuild --build-mode=Release_win64 cLuaDecompiler.lpi`) |
| `ljd_luajit` | [LJD](https://github.com/AzurLaneTools/ljd) | LuaJIT 2.x bytecode → source | Python 3, `LJD_DIR` (or `--provision ljd`) via `src/ljd_cli.py` |
| `luadejit` (Rust native, opt-in) | [luadejit](https://github.com/ModifAmorphic/luadejit) (**GPL-3.0**, Rust) | LuaJIT 2.x bytecode → source; static, no execution or network | bundled `decompiler-tools/1-bytecode-decompilers/luadejit/bin/win-x64/luadejit.exe`; not in a default ranking row because LJD reads more of our nine real chunks. Use `--order luadejit,main_launcher --static-only --no-provision`; every successful lift is capped as partial |
| `unluac_rs` | [unluac-rs](https://github.com/x3zvawq/unluac-rs) (MIT, Rust) | Lua 5.1-5.5 / LuaJIT / Luau bytecode → source | native exe bundled under `decompiler-tools/1-bytecode-decompilers/unluac-rs/bin`; it is the engine that reads Ironbrew's 32-bit Lua 5.1 dump, so the bytecode-producing engines chain into it |
| `jte_lua_decompiler` | [jte/lua-decompiler](https://github.com/jte/lua-decompiler) (MIT **or** Apache-2.0, Rust) | Lua 5.1 / 5.4 and LuaJIT bytecode → source; **not** Luau (measured 2026-11-01: on our own v14 probe chunk it clears the parse gate and still returns a file that dies at line 9 with `attempt to perform arithmetic (add) on nil`) | native exe bundled under `decompiler-tools/1-bytecode-decompilers/jte_lua_decompiler/bin` (built here from upstream commit `feef0240`; both licence texts ship next to it, upstream sources stay out of the archive - see that folder's `SOURCE.txt`). Routed *after* `unluac_rs` on the Lua row and *before* `ljd` on the LuaJIT row, not last: placed last its text becomes what the pipeline re-flows, and on the vendored `defense_witches/game.lua` that turned a 176,912 B / 8,453 line delivery into a 697 B / 26 line behaviour trace. It returns machine names (`_f0` / `_v0`) and never devirtualizes; its `--deobfuscate` / `--flatten` modes are not wired because this round never proved them |

Engines ship **disabled** (`"enabled": false`) in `engines.json`, and that file is
never rewritten — `auto_tool_launcher.js` writes a temporary engines file that
enables only the tools actually present. When a run needs a tool that is missing,
the provision step prints the plan and fetches it from that tool's own official
source into `decompiler-tools/_downloaded/` (never into a bundled folder), verifies
signature/size, and skips soft on failure. Turn it off with `--no-provision` or
`DEOB_PROVISION=0`. If a bytecode input arrives with no engine available,
deob.js says so explicitly, keeps the original bytes under an `UNRESOLVED`
header, and never feeds binary into the Lua pipeline.
`python tools/bytecode_probe.py file.luac` inspects headers without executing.
`python tools/luau_inventory.py <folder> --all` (new 2026-10-18) walks a folder and reports every
bytecode file the dispatcher itself would name - Luau by BCVersion, standard Lua, LuaJIT - split
at the range the bundled decompiler declares in its own `--help` (`Supports bytecode v3-9`) from
the versions whose lift the dispatcher caps as partial. It asks `detect_kind`/`pick`, so it cannot
disagree with a real run, and it never executes anything.
`python tools/v15_pair_freeze.py build --pairs-dir <dir> --bench-report <json> --out <frozen.json>`
(new 2026-12-20) locks the sha256 of every Luraph v15.1/v15.2 source↔obfuscated pair alongside
the tier / literal-coverage / IR result that `tools/benchmark_pairs.py` measured, and classifies
each pair's bottleneck as `LITERAL_DECRYPTION` (coverage < 1), `STRUCTURAL` (coverage 1 but IR
differs), `STATUS_CEILING` (IR equal but the header stays `PARTIALLY_RESOLVED` because the lift
is unproven) or `EVIDENCED` (IR equal and `FULLY_RESOLVED`). It is a read-only measuring tool:
it routes nothing, changes no engine and never claims a pair is fully restored just because
its bytes match. `... check` re-runs the same lock and exits non-zero if any pair's hash, tier,
coverage or IR regresses, or if `benchmark_pairs.py` itself changed (a guard against moving the
measuring stick). On the five bundled v15.1 pairs the measured baseline is 4 `STATUS_CEILING`
and 1 `STRUCTURAL` (the 703 KB sample) - content restored token-for-token but never stamped
FULLY, which this tool reports honestly rather than upgrading to a claim.

Three engine capabilities keep hostile third-party tools away from the user's own file
(`src/engines.js`, each covered by its own test):

- **Staged input.** `{input}` is never the file that was dropped on the bundle. Before an
  engine starts, a private copy is written beside its output - always ASCII, always ending
  in `.lua` - and deleted when the run is over. Prometheus's `pol.py` rewrites its input
  when the name it gets has no `.lua` suffix, and chained intermediates
  (`…out.lua.bc.bin`, `…out.lua.hy0`) never have one, so handing over the original could
  destroy the very script the user came to repair.
- **`stdin`** drives console-REPL tools that ignore argv (Ironbrew's beta CLI reads one
  keyboard line and splits it on single spaces). Because of that splitting, an output path
  containing a space or a non-ASCII character is refused with the reason spelled out,
  instead of the tool replying `Invalid command`.
- **`outputBeforeCrash`** is a declared, per-engine exception: Ironbrew writes a complete
  file and *then* calls `Console.ReadKey()`, which throws as soon as stdin is a pipe. Only
  an engine that declares this may count as a success on a bad exit, and the exit code and
  reason stay in the log. Any other engine's non-zero exit is still a failure.

When a `bytecode: true` engine strips its layer successfully but the decompiler chained
after it cannot read the result, the stripped bytecode is no longer deleted with the work
folder - it is delivered as `<output>.<engine>.luac` and named in the log, so the work
already done survives for another decompiler.

`$DEOB_ROOT` / `$DEOB_TOOLS` in `engines.json` paths default to the bundle itself, so a
double-clicked `START.bat` needs no environment variables.

### Static AST cleanup (`src/astclean.js`)

A conservative, proof-gated cleanup inspired by De4Lua's static passes —
re-implemented token-aware (De4Lua's luaparse base cannot read Luau, folds `^`
with JS XOR semantics, and its unused-code pass is an empty shell). Applied
automatically after devirtualization and after built-in static decoding, it runs
to a fixpoint. Each rewrite has a local semantic proof; passing the final Luau
parse gate is necessary but is not, by itself, proof of behavioural equivalence.

- **Constant folding** with Lua semantics: `(7//2)`→`3`, `(7%3)`→`1`, `(2^10)`→`1024.0`,
  `(4/2)`→`2.0` (float-preserving), `("a".."b")`→`"ab"`, comparisons→`true`/`false`.
  Only parenthesised binary expressions are folded, so operator precedence can
  never be broken (`1+2*3` is left alone). Division/modulo by zero, unsafe
  integers, raw non-ASCII source text and unsupported escapes are refused, not folded.
  Lua decimal byte escapes through `\255` are accepted; they are decimal bytes, never octal.
  Negative zero is emitted as `-0.0`, so `1/(0.0/-1)` keeps its sign.
- **Boolean simplification**: `not true`→`false`, `true and x`→`x`, `false and x`→`false`.
  A discarded right operand must be the whole operand: `false and x + 1` and
  `nil and x == y` stay as written rather than losing Lua's short circuit.
- **Bitwise / MBA folding** (Luraph's `LPH_REWRITE` style): integer literals such as
  `(5&3)`→`1`, `(0xFF&0x0F)`→`15`, and `(~5)`→`-6` fold. Luau computes bitwise ops
  on 32-bit integers and Lua 5.3/5.4 on 64-bit ones, so a fold is applied only when
  **both readings give the same number** — `1 << 31` is left exactly as written.
  Identities over an unknown name (`x & ~x`, `x & x`) are refused: Lua 5.3+ bitwise
  operations require an exact integer representation and return the integer subtype,
  so replacing them with `0` or `x` would change an error or `math.type` result.
- **Pure constant calls**: `bit32.*` (`band/bor/bxor/bnot/btest/extract/lshift/rshift/
  arshift/countlz/countsz`) and `string.char/byte/len/sub/rep/upper/lower/reverse` fold
  when *every* argument is a literal, with unsigned 32-bit and Lua `sub` index rules.
  This step only evaluates the written bytes and XOR operations; it does not
  start the script. The default pipeline still executes, so use
  `PUBLIC_MODE.bat` or `--static-only` for the static route. A non-literal
  argument, a multi-return form such as `string.byte(s, 1, 3)`, or a call
  inside the arguments stops the fold. `upper`/`lower` refuse non-ASCII bytes,
  because JavaScript's Unicode case mapping is not Lua's byte-string mapping.
  A local/parameter shadow, mutable table alias, `getfenv`/`setfenv`, any
  environment-table subscript (including `_G["string"]`), or any mention of
  `rawget`/`rawset` (including an alias) disables builtin and identity folds;
  `char` accepts at most 4096 literal arguments, and `rep`
  handles an empty repeated string without entering a count-sized loop. Nested
  identity chains collapse in one pass.
- **MoonVeil v1 pure XOR decoders**: the exact repeated closure that binds
  `string.char`, `string.byte` and `bit32.bxor`, then XORs two literal byte strings,
  is folded to one literal. The alias binding and the complete function body must
  match; a rebound alias, a different builtin or any extra operation refuses the
  fold. The three-name left side must be complete, decoder locals must not
  shadow an alias (including a method's implicit `self`), and an assignment
  must dominate its call in the same goto-free lexical block; a conditional,
  loop or function assignment is not used to prove a later call. Plain, tuple
  and compound writes, including `//=`, are indexed as rebinds. A bare use of
  the mutable `string` or `bit32` table, any `getfenv`/`setfenv`, or a computed
  environment key refuses the pass. Decimal byte output is zero-padded to three digits.
  Token/edit/payload caps and a one-second scan deadline are checked between
  preprocessing phases and during folding.
  The real 117,525 B MoonVeil 1.2.2 sample assigns these aliases inside a
  conditional dispatcher, so this conservative build leaves all 370 decoder
  occurrences and does not claim `game`/`CoreGui` recovery on that sample.
  Only these literals are in scope for this step, never the VM, variable names
  or control flow, and parsing is not proof of behavioural equivalence.
  A Luau interpolated string is opaque to layout, but its `{...}` expressions are
  executable. Until those expressions are modelled by the proof engine, any identifier
  or assignment inside one refuses semantic cleanup for the whole chunk; literal-only
  expressions remain eligible. This prevents hidden identity rebinds and constant-array
  writes from invalidating a proof.
- **Constant arrays (`ConstantArray`-style string/number tables)**: a
  `local K = { <literals only> }` plus its direct reads (`K[1]`) or a getter over it
  (`local g = function(i) return K[i + 3298] end`, called as `g(-3297)`) folds to the values
  and the table plus the getter are deleted. Prometheus' `ConstantArray` step emits exactly
  this shifted-offset form. The proof is refused unless every non-declaration occurrence of
  the name is a read: an assignment target (`K[1] = v`, `K[1],K[2] = a,b`, or a
  compound write such as `K[1] += v`), an alias
  (`local C = K`), a bare use, `#K`, a loop variable as the index, a getter written *above*
  its array, a non-integer/duplicate index, a mixed record/list constructor (`{[1]="a","b"}`),
  a competing same-name local binding, or a nested literal constructor (`{{1,2},{3,4}}`) all stop
  it. Reads before the declaration belong to another binding and are never folded. That last group matters: with its default `Rotate = true` (and with `Encoding` set)
  Prometheus *rewrites* the array at load time, so the literals in the source are not what
  the program reads — those files are left untouched here and go to the runtime-trace engine
  (`prometheus_v2`) instead. Folded text is only emitted where it still parses: `luac -p` of
  5.1 and 5.4 rejects `"a":len()`, `"a".x`, `"a"(1)`, `7{1}` and `nil{1}` (a literal is not a
  `prefixexp`), and `7..x` mis-lexes, so those reads stay unfolded. Keys keep their Lua type,
  so `[1]` and `["1"]` resolve to different entries.
- **Luraph macro wrappers outside the VM**: `LPH_ENCSTR("x")`→`"x"`, `LPH_ENCNUM(7)`→`7`,
  `LPH_REWRITE(e)`→`e`. A name is treated as an identity wrapper only when it is either
  one of Luraph's own macro names *and not shadowed or rebound before the call*, or defined here as
  `function NAME(a, ...) return a end` with no later rebind. Every call spelling
  must resolve to that same lexical declaration; a nested function's parameter or
  nearer local of the same name is not covered by the outer proof. Only one simple,
  single-value argument is folded; extra evaluated arguments are refused because
  dropping them could discard side effects. The definitions inside the attribute prelude (see
  below) are handed to this rule, so a restored script loses the wrapper calls too.
- **v15 marker names**: the marker region Luraph leaves behind
  (`loadstring([[ function LPH_ENCSTR(...) ... NONE, OPAL, ONYX = 0, 1, 2; ... ]])()`)
  is recognised statement by statement — every body line has to be a stub definition or a
  literal constant list. The names it carries are reported in the status header as
  「本檔出現的 Luraph v15 巨集/屬性名稱」 (`-- Luraph v15 macro/attribute names in this file:
  OPAL, INLINE, UNROLL, ...`). Note what that list is and is not: the prelude is the
  *template* Luraph ships, and the author's own call is `LPH_ATTRIBUTES(...)` with plain
  varargs, so the VM already consumed the real per-script choices. The header therefore
  reports which macro vocabulary the build carries, not which protections were enabled -
  claiming the latter would be a guess.
  Bare attribute words (`VM`, `NONE`, `EXTRACT`, …) are only counted when the same file
  also carries an `LPH_` macro. The block itself is dropped **only** when nothing else in
  the file can see it: no reference to any name it defines (table fields such as
  `cfg.level` and `{ level = 3 }` do not count), no name inside another string literal,
  and no `_ENV`/`getfenv`/`setfenv`/`rawget`/`rawset` anywhere. Any outside
  `loadstring`/`load` also keeps the block, because concatenated source can spell
  a prelude name without one string token containing it. This includes field spellings
  such as `_G.loadstring` and aliases reached through them. A computed environment
  read such as `rawget(_G, k)` keeps the block. The loader itself must be an unshadowed,
  unrebound native `loadstring`/`load`; a field lookup through a metatable `__index`
  receiver also keeps the block. Most real Roblox scripts do read those
  globals, so keeping the block is the normal outcome — the name report is the part
  that always applies.
- **what is deliberately *not* reversed**: no de-INLINE and no re-UNROLL. Measured over the
  ten restored sample scripts, a true unroll signature (same statement, one literal stepping
  by a constant) appears once, and that one is a string list. Most "looks repeated" runs are
  the devirtualizer's own numbered locals (`v15 = nil`, `flag24 = false`), and the residue
  that really is unrolled (`fn239(bit32.band(n,255))`, `fn239(bit32.rshift(n,8))`, … at
  StealAnEgg.lua:26886) has a different argument per copy - no mechanical rule maps those back
  to a loop without changing behaviour. Folding them would silently corrupt restored scripts,
  so the cleanup leaves them exactly as they are.
- **nil handling**: `(nil == nil)`→`true`, `(nil ~= nil)`→`false`, `nil` vs any other
  literal→`false`/`true`, `nil or x`→`x`, `nil and x`→`nil`, `not nil`→`true`, and
  `if nil then ... end` / `while nil do ... end` are removed as dead branches.
  Ordering, arithmetic and concatenation with `nil` are runtime errors in Lua, so
  they are refused, never folded.
- **prefixexp guard**: a bare literal is not a valid call/index target in Lua, so
  parens are kept whenever a folded literal would sit before `. .. : ( [` —
  `("a"):len()` and `(1+2)[1]` are left untouched instead of being mis-folded.
- **Dead-code elimination**: `if false then ... end` removed, `if true then ... end`
  and standalone `do ... end` unwrapped (only when the body declares no
  locals/functions, so scoping never changes), `elseif` promoted after a dead
  branch, `while false do ... end` removed, empty `;` statements dropped.
- **Safety**: strings and comments are tokens and are never rewritten; Luau
  if-expressions (`x = if c then a else b`) are parsed as expressions, never as
  statements; if the input does not fully parse, the structural pass aborts with
  zero edits. Disable with `--no-astclean` or `"passes": { "astclean": false }`.
- **Resource refusal**: every pass shares hard limits of 16 MiB input, 1,000,000 tokens,
  100,000 edits, 100,000 nesting levels and the caller's wall deadline. Scans check the deadline while
  they run, nested identity calls collapse in one pass, and edits are appended as
  linear source slices instead of copying the whole string per edit. The annotation-only
  alias fallback uses one lexical scope index and one name-occurrence index, so deeply
  nested functions do not trigger repeated suffix scans. A limit returns
  the original input with `stopped: "budget"`, never a partially cleaned deliverable.

**Library alias report** (`src/alias.js`): protectors rename the standard libraries
(`local P, G, L, Y = math, table, tonumber, string`) and the rest of the script then
reads as noise, so the delivered header states the mapping. Every claim comes from the
parser, not from name matching: the group is only reported when it is literally that
one local statement, each name is only counted as that library inside the scope the
declaration actually covers, and a name used as anything other than a library member
(or a shadowed inner `P`) disqualifies the group. Nothing is rewritten - it is a note
about what can be proven.

Real-output regression: `npm run regression` (or `node tools/astclean_regression.js
[dir]`) runs the cleanup over every script in `sample/output/` and asserts, via
`bin/luau-ast`, that anything which parsed before still parses after, that the
cleanup is idempotent, and that no non-ASCII byte changed on the way (every run of
bytes above 0x7F - Chinese strings, emoji, accented names - has to come out with the
same bytes it went in with, printed as `nonascii=kept` per file).

**Layout pass** (`src/luafmt.js`, the last step before a file is written): the
finished script is re-indented and operators get their spaces back, so what lands
on the Desktop reads like hand-written source rather than engine output. Statements
the engines crammed onto one line (`loadstring(response) assert(chunk, err)`,
`end return v`) are split, and every table constructor gets one field per line with
its own indent. It is a whitespace-only transform - the token stream is compared
before and after, strings, long brackets and comments are never rewritten, Luau
compound assignments (`..=`, `//=`, `+=`, ...) are lexed longest-first so they cannot
split, and two tokens are never glued together when the pair could lex as one
operator. The same regression run re-parses every formatted file and checks
formatting twice is a no-op. It works on a latin1 view of the file's bytes, so one
UTF-8 character is two or three separate code units, and that is a rule of its own: a
run of bytes above 0x7F lexes as a single token (otherwise the layout can put a space
*inside* a Chinese character), the whitespace test is Lua's set of blanks rather than
JavaScript's `\s` (which counts a 0xA0 byte and would delete it), and a line is never
thrown away for looking empty after `trim()` (same byte). None of that is visible to
the token comparison, because it re-lexes with this same lexer - which is why the
regression measures the bytes. Disable with `--no-beautify`.

### A file with nothing to lift

When none of the three detectors finds protection the file is delivered as it is: the
script is never executed and no engine is called. The header then describes which of
three things actually happened to the bytes, because they are three different files -
the layout engaged and stayed, the layout was refused by the parse gate (so what is on
disk is the input, unchanged), or the layout found nothing to change. Only the first
one may say the layout was tidied.

### Hybrid (multi-obfuscator) scripts

Some scripts layer two or more obfuscators, so detection returns a **list**, and a
signature is only believed as far as it is credible:

- a **banner** rule (the protector naming itself - `Luraph Obfuscator v15`,
  `ZERO Obfuscator`, `IronBrew:tm:`, `Prometheus Obfuscator`) is only searched in the
  first 4 KiB. An ordinary game script can mention `Prometheus` in a string five
  thousand lines down; that used to be enough to route it to the wrong tool.
- a **token** rule (something injected throughout the file, e.g. `LPH_ENCSTR`)
  keeps the wide 200 KiB window.
- a banner-less Luraph v15 is still recognised by its VM shape (`return setmetatable({`
  plus a `[33]=buffer.len`-style library table).
- a banner-less Prometheus is recognised by the loop its own `ConstantArray` step leaves in
  the file (`in ipairs({{1,N},…)do while i[1]<i[2]do` swap). The 2026-10-06 measurement behind
  that rule - 55 of 87 watermark-less upstream outputs carry the loop, none of the 2,731 files
  of this tree or the 98 fixtures of the other ten tools do - was made on outputs whose indices
  are plain integers. On 2026-10-13 the rule was measured against files generated here with
  `Numbers To Expressions` on, and it matched none of them: that step rewrites the same loop as
  `in ipairs({{970302+-970301;…)do while w[-316585-(-316586)]<w[23585+-23583]do`. The row was
  widened to accept arithmetic indices (still the generator's own shape, still no keyword), and
  re-scanned the same way: 6,877 files, 59 matches, every one of them a Prometheus output this
  project generated itself - 0 in `decompiler-tools/`, 0 in `sample/`, 0 in the installed copy,
  0 in the user's own extracts (`scratch/p601_prom_token_measure.log`). Files whose ConstantArray
  step is off stay unnamed and stay on the generic pipeline; the rule never claims absence.
- the Prometheus queue now starts with `leakd_prom` (a vendored static devirtualizer, see
  `README_ENGINES.md`): `tool_order.by_verdict.prometheus` is
  `["leakd_prom", "prometheus_v2", "main_launcher", "prometheus"]`. It hands over to the next
  engine instead of delivering anything when its own lift is incomplete.
- nothing matched, but the file says `protected using <name>` / `created by <name>`?
  It is reported as `shell:<name>` - a shell we can name but have no engine for is
  worth saying out loud rather than calling "unknown".
- bytecode is classified by its header. Lua is `\x1bLua` and LuaJIT `\x1bLJ`, but **Luau has no magic string at all: its very first byte is the BCVersion**. The rule lives in `src/signatures.json` (`magic.luau`, read by both the Python dispatcher and Node): a leading byte 3..8 is bytecode outright - no saved Lua source can begin below tab, 0x09 - and 9..16 additionally require a second byte of 1..8, which is where a chunk keeps its proto count (v3) or types-encoding version (v4+), both always >= 1, while a UTF-16 source file that opens with whitespace has 0x00 there. The old rules demanded a literal `luau` after the version byte - a shape no compiler ever wrote - so current `.luauc` dumps were read as source and never reached a decompiler (measured 2026-10-18: official luau-compile 0.743 writes 0e 03, BCVersion 14).

`engines.detectAll` reports **every** enabled engine whose signature matches, and
`--detect` prints that match list with a `HYBRID` column when there is more than one.
At run time the first match runs, then the produced output is re-scanned: if stripping
the outer layer revealed a second signature, that engine runs on the output, up to
three cascade rounds (never re-running an engine already in the chain). The full order
is logged as `[*] engine chain: a -> b`, and the delivered header says
`layers peeled in this run: outer -> luraph_v15`. The `auto-decompile.py` dispatcher
does the same one level up and no longer stops at "first tool that exited 0": after
each step it re-detects on the result and scores it
(`leftover signatures`, then the `Devirtualization status` the pipeline wrote), queues
another tool when signatures survive (`[多層] … 仍帶有 … -> 再接 …`), and delivers the
**best-scoring** output rather than the first one. Bounded at `MAX_LAYERS = 2` extra
passes, and no tool is ever queued twice.

Because a second step is handed **the file the first step wrote**, `auto-decompile.py`
tracks which step produced each path (`producer`) and passes that engine key to the next
child in `DEOB_LIFTED_BY`. A step that finds no shell in what it was handed still passes the
file through, but its header then says the bytes came from an earlier step of the same run
instead of claiming they are your original input (#199; measured on the bundled Ironveil
sample, where 16,768 bytes of someone else's work were being delivered as your 123,142-byte
script). Your own file is never in that map, so a first step still speaks about your input,
and a step whose engine wrote nothing leaves the map empty for the step behind it.

When **no** obfuscator is recognised the tool falls back to PLAN 2: feature
fingerprinting plus the no-execution static pass, then the generic sandbox trace.

A lift that cannot prove itself is marked the same way, one step further. Some attached
engines hand back readable source and their own gate has nothing to check the *amount* of it
against: measured 2026-10-13, the bundled static Prometheus devirtualizer took a 10-statement
input, exited 0 with an empty warning list, and delivered 243 bytes whose own self-report says
`statements=5` - the function definitions, the `pcall` and the last `print` were simply not in
the file. Passed to the next step, that text looked like a script with no shell left in it, so
the chain printed 完全還原 and skipped the remaining engines. `auto-decompile.py` now also
tracks *which* step produced a path through such an unprovable lift (`unproven_lift`) and passes
that key to every child behind it in `DEOB_LIFT_UNPROVEN`; the pipeline then caps those bytes at
部分還原 and adds a `-- 提升來源: …` / `-- lift source: …` line naming the step they came from,
so the file that reaches you says how much of itself is unknown. The flag means exactly one
thing - this engine's gate cannot tell you whether the lift is complete - and it is not a claim
that the lift is wrong. Every registered lift without an equivalence prover carries the cap,
including `leakd_prom`、`prometheus_fixed`、`moonveil_deobf`、`moonveil_profile`、`unpromised`、
`ironveil`、`ironbrew` 與 `ironbrew2_deobf`；`tests/test_auto_decompile.py` pins the marked set so
the next row is added on purpose. Always read the delivered status and `提升來源` line rather
than guessing from an engine name.

### Configuration (`config.example.json`)

Copy `config.example.json` to `config.json` (or pass `--config <file>` / set
`DEOB_CONFIG`). Precedence: **CLI flag > environment variable > config.json >
defaults**. It carries external tool paths (`luauExe`, `luauAstExe`, `pythonBin`,
`enginesFile`), numeric limits (same bounds as the CLI flags) and pass switches
(`astclean`, `staticPass`).

A limit you actually write into `config.json` counts as your decision, so the
driver's size-based auto-tuning (the per-devirt-round timeout on large inputs)
stands down for that key. Only `config.json` is read - `config.example.json` is
a template and is never loaded on its own.

---

## Luraph v14.x Support (EXPERIMENTAL)

Support for older Luraph builds is **experimental** and does not yet recover
full source for every script. Honest status per version:

| Version | Status |
|---|---|
| **v14.7** | Lifts real source for many scripts (verified on multiple samples, e.g. a full hub script recovered statement-for-statement). Some samples still fall back to the behaviour trace or hit parser limits. |
| **v14.8** | Experimental. Detection and bytecode walking work; the lift often stops at runtime-built helper closures and falls back to the behaviour trace. |
| **v14.9** | Experimental. Same as v14.8, plus 1-2 MB blob decodes that are slow in the emulator. Full source recovery is **not** guaranteed. |

The v14 engine shares the v15 core (trace harness, SCCP walk, structuring,
codegen) and layers the v14 quirks on top:

- version detection from the header or the `return({...})` / `local init = (function(...` shapes;
- VM chunk extraction: for bytecode-wrapper samples the VM lives inside a loadstring'd chunk, which is captured and instrumented automatically (the first pass aborts right after the chunk dump instead of executing the raw VM);
- dispatch loops of both shapes (`while true do local op=(ARR[pc]); ...` and v14.8/v14.9's `repeat ... until false`), with parenthesised and type-asserted opcode fetches;
- closure factories whose prototype is maker argument 0, often installed inside an initializer whose locals the VM closes over (recovered from the `__venv` runtime captures where the initializer builds them statically);
- flattened handler state that reads an unresolved table or does arithmetic on a missing value stays symbolic instead of aborting the walk;
- native `LPH_NO_VIRTUALIZE` closures are preserved as Luau source with their upvalue bindings rebuilt.

What is still missing for full v14.8/v14.9 source recovery: the runtime-built
VM-object tables whose methods are re-indexed numerically at run time (e.g.
`obj[54]`) are not yet bound back to their AST definitions, so those lifts
abort and the behaviour trace is written instead.

```bash
node deob.js sample/v14/v14.7/<sample>.lua -o out.lua
```

Large v14.8/v14.9 samples (1-2 MB) need longer budgets because the bytecode
blob decode is slow in the emulator:

```bash
node deob.js sample.lua --timeout 1200 --budget 1200 -o out.lua
```

Batch mode can process a folder with parallel jobs:

```bash
node deob.js sample/v14/v14.7 --jobs 4
```

## Quick Start

### Prerequisites
- **Node.js**: v18.0.0 or higher
- **Python**: 3.10 or higher (powers the backend symbolic execution engine)

### Installation
Clone the repository and install dependencies:
```bash
git clone https://github.com/max101318-code/Revelune.git
cd Revelune
npm install          # zero runtime dependencies: nothing is downloaded, this only validates the tree
pip install -r requirements.txt   # OPTIONAL: pytest/rich for tests and tools; the core is stdlib-only
copy config.example.json config.json   # OPTIONAL: external tool paths, limits, pass switches
```

> **Why `npm install` installs nothing (no Babel / Prettier / Jest):**
> this is a Lua/Luau toolchain. Babel parses JavaScript, Prettier formats
> JavaScript, and Jest would add a dependency tree without being able to lint a
> single line of Luau. The Lua-side formatting is done by the bundled `luafmt`
> and `astclean` modules, and every test is a plain self-running script
> (`node tests/x.test.js` / `python tests/x.py`) wired into `npm test` — zero
> supply-chain surface, which matters for a security tool that opens hostile files.
>
> `npm test` runs 27 Node suites and 32 Python suites, every one of them self-running and
> assert-based: `config`, `status`, `vmguard`, `review`, `traceout`, `zh`,
> `engines`, `deobx`, `zero`, `zero_vm`, `luaxen`, `astclean`, `alias`, `remotefold`, `mvcontainer`, `verify`, `console`,
> `bytecode`, `bcconsts`, `luafmt`, `equivcheck`, `launcher`, `provision`,
> `shortcut`, `language`, `hygiene`, `banner_window` | `structure_deflatten`, `devirt_driver`,
> `luraph_lua51_output`, `test_self_running_suites` (it executes every Python suite once), `test_portable`,
> `test_auto_decompile`, `test_signatures`, `test_platform`,
> `test_sandbox`, `test_luau_inventory`, `test_sbom`, `test_benchmark`, `test_v15_pair_freeze`,
> `test_lua_threat_audit`, `test_release_zip_audit`, `test_luraph_banner_probe`,
> `test_opcode_map_infer`, `test_anti_sandbox_probe`, `test_vm_profile_crosscheck`, `test_obscura_lift`, `test_cipher_family_probe`, `test_moonveil_cs145`, `test_envlog_replay`, `test_dualtrack_crosscheck`, `test_dualtrack_benchmark`, `test_ir_pipeline`, `test_normalize152`, `test_dialect_syntax_gate`, `test_envlog_trace_hook`, `test_ir_printer`, `test_gui_i18n`, `test_ir_passes`. Each suite ends by printing its own case count
> (`N tests passed`, and the
> failing names when it is not all green), and that printed line is the claim - this file
> deliberately does not copy those numbers into prose, because every test added to a suite
> made the copy a stale statement, which happened twice before the list of names above
> became one of the assertions. Two more run on demand: `npm run equivalence` re-measures the layout
> pass over the bundled sample corpus (and prints its own limits: token conservation, not a
> meaning proof), and `npm run regression` re-delivers every `sample/` file through the
> real pipeline.

### Basic Commands
```bash
# Deobfuscate a single script (saves to ./output/<filename>)
node deob.js input.lua

# Save to a specific output path
node deob.js input.lua -o output.lua

# Batch mode: process a whole folder of scripts
node deob.js ./my_scripts_folder/

# Batch mode: process multiple files at once
node deob.js file1.lua file2.lua file3.lua

# Fast trace-only mode (~2 seconds, skips bytecode lifting; the output is a behaviour
# trace and is reported PARTIALLY_RESOLVED, never as a restored script)
node deob.js input.lua --no-devirt

# Detect if a script is protected by Luraph without running it
node deob.js input.lua --detect
```

> **Note:** If your system uses a different Python command (`py`, `python3`, or a virtual environment binary), set the `PYTHON_BIN` environment variable:
> ```bash
> set PYTHON_BIN=py        # Windows
> export PYTHON_BIN=python3   # Linux / macOS
> ```

---

## Performance

The engine has been heavily optimized (symbolic AST caching, iterative tree walks, single-pass state analysis, shared dispatch-loop cache, and a bounded SCCP walk). Measured on the bundled `sample/` scripts, the current build is **1.6x to 1.8x faster** than the previous release, and scripts that previously crashed now lift completely:

| Benchmark | Size | Functions | Before | After | Speedup |
|---|---|---|---|---|---|
| `Blox Fruit.lua` | 646 KB | 520 | 2m 04s | **1m 02s** | **2.0x** |
| `+1 Speed Keyboard Escape.lua` | 543 KB | 316 | 1m 17s | **37s** | **2.1x** |
| `Grow A Garden 2 (1).lua` | 645 KB | 545 | 3m 51s | **2m 25s** | **1.6x** |
| `Grow a Garden.lua` | 804 KB | 767 | 1m 54s | **1m 51s** | **1.0x** |
| `9eccab05cff67267.lua` | 222 KB | 36 | *crashed* | **4m 02s** | fixed |
| `5ae248d6527b5c01.lua` | 170 KB | 1 | 3.7s | **3.7s** | — |

Additional stress tests on fresh scripts (run once with the current build, no baseline):

| Stress Test | Size | Functions | Time | Result |
|---|---|---|---|---|
| `StealAnEgg.lua` | **1.62 MB** | 1,723 | **12m 21s** | 32,435 lines (1.8 MB) |
| `Steal-a-Brainrot.lua` | **1.07 MB** | 1,138 | **6m 59s** | 19,407 lines (463 KB) |
| `JumpForAnimals.lua` | 503 KB | 457 | **1m 38s** | 7,217 lines (160 KB) |
| `RideAPet.lua` | 397 KB | 328 | **55s** | 5,170 lines (113 KB) |

Every input in the table above and its reference deobfuscated output is committed in `sample/` and `sample/output/`. All outputs pass `luau-ast` syntax validation (`COMPILE OK`).
One further file, `sample/YLI-ZERO-9f3k5mkkaz.lua`, is the first sample the tool fetched from a pasted link instead of receiving as an attachment. It is **one-sided** — a live protected download has no clean twin — so it has no entry in `sample/output/` and is never quoted as an expected result; where it came from, what it measures, and the fact that it carries its own phone-home beacon are recorded in [`sample/PROVENANCE.md`](sample/PROVENANCE.md). `StealAnEgg.lua` lifts 99.97% of its 1,723 functions; the remaining 46 blocks (0.03%) are guarded with an explicit `error("devirt: unexplored successor ...")` marker instead of silently emitting wrong code.

**Reproduce it yourself** — every input in the table above ships in [`sample/`](sample/) and the expected deobfuscated result for each one is committed in [`sample/output/`](sample/output), so you can verify both the timings and the output quality on your own machine:

```bash
node deob.js "sample/Blox Fruit.lua" -o "output/Blox Fruit.lua"
node deob.js "sample/9eccab05cff67267.lua" -o "output/9eccab05cff67267.lua"
```

Hardware used for the table: consumer Windows machine, Node.js 24, Python 3.12. Exact times vary with CPU and background load; the relative speedup holds.

---

## What this tool cannot promise (read before trusting an output)

Stated plainly, because a restored-looking file that is subtly wrong is worse than an
honest partial one:

- **No behavioural equivalence proof.** Nothing here runs the original and the restored
  script and compares what they do. The guarantees that *are* mechanical: the result
  parses with `bin/luau-ast` (the delivery gate in `src/verify.js` refuses to ship a
  file that does not parse, and a run with no `bin/luau-ast` on the machine keeps the
  readablest candidate while saying in both the console and the file header that the
  gate did not run). The gate parses **the same bytes that get written**: every call site
  passes the encoding its own writer uses, because UTF-8 text re-encoded as latin1 is a
  different file - a script with Chinese or emoji string literals would be judged on bytes
  nobody receives. The five delivery routes all hold the script as a latin1 view of its
  bytes and write `header as UTF-8 + body as those bytes` through `src/shebang.js`; the
  engine route was the last *delivery* route still producing the user's file with a
  *decoder*, and the cost was measured with it put back in: a Big5 script (still the
  normal encoding for a Chinese Roblox file) whose engine bytes are `c5 ea a8 df` came out
  as three U+FFFD sequences - a file longer than the engine's, with the text gone. A
  `stdout` engine was damaged one step earlier, by decoding its output on the way to its
  file. That fix in turn
  broke every `stdin` engine (the Ironbrew-style console REPLs that ignore argv): Node
  encodes a string `input` with the *same* `encoding` option, and `buffer` is not a legal
  encoding name, so the run threw `ERR_UNKNOWN_ENCODING` before the engine started. None of
  the four byte tests added for this bug could see it - their fake engines have no `stdin` -
  and only `tests/engines.test.js`, which drives a real REPL engine, caught it. Measured on this
  machine with the fix reversed (`scratch/p204_real_stdin_evidence.py`: the real Ironbrew build
  under `decompiler-tools/`, the shipped `engines.json`, the real entry point): the run exits 1
  with `failed on in.lua: Unknown encoding: buffer` and delivers **nothing** - every other
  engine failure still falls back and delivers - while after the fix Ironbrew's own banner
  prints, so the process really started and really read the line it was handed. Recorded
  here because it is the shape of the failure this project keeps hitting: a fix is proven by
  the suite that happens to exercise the changed call, and `npm test` is the only thing that
  runs all of them. The boundary one step further back, the sandbox itself, was doing the
  same damage (#186): `src/harness.js` decoded the trace it captures as UTF-8, so a Big5
  script's restored `print` line arrived as three U+FFFD and the delivered file was longer
  than the bytes it came from (measured with the fix reversed: 886 bytes and 9 replacement
  sequences before, 876 bytes and 3 after - the three left are the header's *quote* of the
  stop reason, which is text rather than the user's file - while the UTF-8 control file is
  byte-identical either way). That route's byte artifacts now all write latin1 (`.rawtrace.txt`
  and the chunk dumps already did, which is the other half of the story: they had been
  truncating every UTF-8 Chinese character to its low byte), and anything that only *quotes*
  the trace - a console line, the delivered header, the JSON the Python lifter reads - converts
  back through `i18n.viewToText()`, byte-for-byte what those paths already produced. The audit
  for this round found a **test** bug before a code bug: with four of the new guards removed,
  nothing went red, because when the tracing route throws, `deob.js` falls back to a static
  cleanup and delivers the *original* bytes - so "the script's own bytes are in the file and no
  replacement character appeared" rates a crashed pipeline as a pass, and a double-encoded body
  still had the Chinese bytes sitting in the header quote. Every byte case now also names which
  file arrived. The sandbox had a second
  shebang-shaped hole (#188): skipping a first line that starts with `#!` is a *file-loader* rule,
  while the sandbox hands the script to `loadstring`, which does not skip it - so every script with
  a shebang failed to compile inside the sandbox and lost its whole behaviour trace, and the
  delivered header honestly said `compile error: ... got '#'` with nothing recovered. Two bytes
  `#!` now become `--` on the way into `__SOURCE`: same byte length, same number of lines, because
  *deleting* that line would also compile and would quietly shift every `Script:N` the trace quotes
  and the lifter points at. `scratch/neuter_audit_188.py` proves it three ways, one of which is
  exactly that substitution (comment-out changed into delete - both let the script run, only one
  keeps the line numbers). The same round corrected two stale entries in
  `scratch/neuter_audit_151.py`, whose engine call site #185 had moved to the byte route: a neuter
  list goes stale the way code does, which is why it is re-run rather than trusted. The next round
  found the other half of that lesson (#189): a file whose lines end at a **lone `\r`** - an old
  Mac save, or a protector that built its text by hand - was read by *every* scanner in this
  pipeline as ONE line comment, because Lua and Luau end a comment, a short string and a physical
  line at that byte and our lexers keyed off `\n` alone. Measured with `bin/luau.exe`: `a\rb` runs
  as three statements, and a raw `\r` inside `"..."` gets the same `Malformed string` a raw `\n`
  gets. The consequence was not one wrong line number but a whole tool that had nothing to look
  at, while still reporting success: the conservation gate compared one comment token with one
  comment token and printed "all 0 significant tokens verified identical", the classifier decided
  `meaningful === 0` and called a script with statements in it UNRESOLVED, `deob.js` compared its
  output against a 1-element input and claimed N lines re-laid-out, and `src/shebang.js` put the
  delivered header *below* the user's first statement. The sandbox was **not** one of the
  casualties, and saying so matters: `src/harness.js` comments out only the `#!` line, and Luau
  ends even that comment at a lone `\r`, so a CR script always ran once it was handed over -
  what CR cost was the *decision* to hand it over and what was read afterwards. (This round's
  audit first claimed the opposite, "the whole script commented out", and the measurement
  below struck it.) The rule now exists in one place, `src/eol.js`
  (`isEol`/`eolAt`/`countLines`/`splitLines`, plus `eolAtBytes` for the buffer route), shared by
  the two lexers, the expression VM rewriter, the shebang module, the fingerprint, the status
  classifier and `deob.js` - rather than seven guess-work sites. `\r\n` deliberately stays ONE
  break with its `\r` inside the token, so a Windows file keeps the byte positions and the
  delivered line endings it always had; the audit's `[1]` exists to prove that exception is real
  rather than unfinished. Measured over `sample/` - 11 real scripts each written out three ways
  (`scratch/p235_probe_190.js`, read-only, comparing token kinds, the conservation signature and
  the brand): before, `PROBE_190_DIVERGENT 10`, ten CR twins at **0** significant tokens where
  their LF twins held 105583 / 102404 / 103677 / 63261 / 1974 / 3469 / 3455 / 3475, and the one
  unprotected file gained a feature it never earned (`minified`); after, every CR column equals
  its LF twin (`scratch/p252_before189_190.log`, `scratch/p253_after189_190.log`). The command
  line was measured the same way, against a whole reverted tree (`scratch/p254_before_full.py`,
  `scratch/p255_probe_189_cli.js`): a 78-byte CR script delivered **514 bytes that were the
  user's own file**, no `print(1)` in it and not even a `run status` line, and now delivers
  **845 bytes** with `run status: script error: Script:1: boom on purpose` and the restored
  `print(1)`; its shebang twin 456 → 845. Two things are stated rather than glossed. `Script:1`
  is *Luau's own* line number, and it is not evidence that a CR break was found: the same
  statement is quoted as `Script:4` by the plain LF shape and `Script:5` by the shebang one, while
  both CR shapes say `:1` (`scratch/p257_after189_cli.log`) - Luau's lexer ends the comment at the
  `\r`, which is why the CR script runs at all, but the counter it prints in an error advances at
  `\n` only. The header quotes that number, and the tests assert that the stop reason is quoted,
  never that `N` has a particular value; and the second point is the one above - the
  *execution* side was never broken here, because Luau lexes `\r`. What this round changed is the
  *reading* side: detection, static passes, the conservation gate, the classifier, header order
  and the layout count. The audit for the round then caught its own project twice over.
  `scratch/p240_audit189.py` runs 22 entries, 21 of which take a named marker away
  (`scratch/p251_audit189.log`, re-run on the final bytes as `scratch/p259_audit189_rerun.log`),
  and the two that had to be deleted from the product instead of
  proven were found by the same rule: `shebangToComment()`'s branch on `eolAt` could not change
  anything (`'--' + slice(2, e) + slice(e)` is `'--' + slice(2)` for every `e`, -1 included) and
  `shebang.split()`'s `if (e < 0)` early return is reproduced by `slice(0, e + 1)` at `e = -1`,
  yet its comment told the next reader it was necessary. Proof runs the other way - the guard is
  put **back** and the suite loses no marker (`scratch/p250_probe_189.py`, byte-exact restore,
  md5 re-checked), which is also how two markers this audit had first attributed to `src/eol.js`
  were re-attributed to the brand terminator class and to the shebang substitution
  (`scratch/p243_attrib_189.py`). `[13]` stays green on purpose and is written up as an invariant,
  not a guard: `scanLiteral` is only reachable from inside `scanInterp`, past the `{` where the two
  line readings already part company, so removing it changes no delivered byte.
  The next probe round found the *reading* side of that same byte again, one layer further down
  (#194): `src/traceout.js` quoted the sandbox's `-- run status:` line and its
  `-- condition: … (assumed …)` lines with an anchored `(.*)$` - and JS `.` refuses `\r`, U+2028
  and U+2029 while `$` without `m` demands the very end of the string. So a script whose **own
  error text** carries a CR (`error("PRE" .. string.char(13) .. "POST")`) made the match fail
  *whole* rather than short: the stop reason vanished from the delivered header and one guessed
  comparison vanished from the count, while the console line - printed by the unanchored
  `statusLine()` right below - kept naming where the run stopped. File and console disagreed about
  the same fact, which is precisely the disclosure #73 exists to guarantee. Measured through the
  shipped dispatcher over nine control bytes (`scratch/p274_probe_roundL.py` before,
  `scratch/p276_probe_roundL2.py` after): only the CR row moved, from
  `header line that holds the reason: NONE` to `-- run status: script error: Script:4: PRE POST`,
  which `restore_reason()` now returns to the user. The capture is now the rest of that trace line
  (`[\s\S]*`, unanchored) and `visible()` still does the flattening; a `\r\n` inside what the
  sandbox wrote stays the trace's own break, so the reason is still its first physical line and
  the traceback tail is still not quoted. `scratch/neuter_194.py` proves both halves (2/2 RED),
  and tells them apart: re-anchoring either capture silences exactly its own named case, and only
  the first one also silences the case that runs the real pipeline and reads the delivered file.
  `src/driver.js` has the same `(.*)$` shape on the envlog call-chain marker and was **left as
  it is**: that payload is the engine's own `pid:name` list, nothing here was measured to put a
  CR into it, and its worst case is one lost ranking sample rather than a lost disclosure - so a
  guard there would be a claim this repo could not prove, the same reason two dead branches were
  deleted from the product earlier in this list instead of being tested.
  Every whitespace-only layout rewrite is checked
  token-for-token by `src/equivcheck.js` before it is allowed to replace the text -
  if a token moves, changes kind (`1` becoming `"1"`), appears or disappears, the
  rewrite is refused and the pre-layout text is delivered instead, with the offending
  token named on stderr. `npm run equivalence` re-measures that claim over the whole
  bundled sample corpus instead of trusting one run. Comments can still be reflowed by
  passes that do not claim conservation, so "the tokens survived" is not "the meaning
  survived". Every guard added in this round was re-checked by removing it and
  confirming the test turns red (those harnesses live outside the shipped tree).
  Anything beyond what is proven is inferred, and the header says which.
- **Your file is never the path a tool is told to write.** Two layers enforce that, and
  they are separate code paths: `src/engines.js` hands every external engine a private
  ASCII `.lua` copy next to the output file, and `auto-decompile.py` declares
  `writes_along_input` on the tools that take *no* output argument at all - Prometheus v1's
  `pol.py` derives its output from its input (`sys.argv[1].replace(".lua", "_deobf.lua")`),
  so a `.txt` or `.bin` dropped on menu `[1]` made the output path identical to your file.
  Measured before the fix: that input's md5 changed in place. Such a tool is now staged as
  `<stem>.<tool>.lua` inside the run's own output folder, a copy that fails is skipped with
  a line saying your file was not touched, and `--dry-run` creates nothing. Every tool the
  dispatcher can discover is required to be either `mode="stdout"`, the built-in pipeline,
  or explicitly flagged, so a future engine that eats its own input path cannot slip through
  unannounced. Your folder also stops collecting `*_deobf.lua` side files.
- **A byte from someone else's file cannot talk to your console.** Diagnostics quote a
  stranger's text: the `[取證]` head bytes of an unrecognised script, the reason the sandbox
  stopped, a tool's echoed last line, the token the layout check disagreed on, the tail of
  an engine's stderr. Raw, those can carry `ESC ]0;` (retitle the window), `ESC [2J` (clear
  the progress being read), or a newline that opens a line which `restore_reason()` later
  parses as one of our own report headers. One display rule, `visible()`, is applied at
  every one of those call sites: escape is spelled as `<ESC>` - not dropped, because
  `\x1bLua` is the real Lua bytecode header and is exactly the evidence to paste back -
  while the other C0 controls, DEL and the C1 block (U+0080–U+009F, which a UTF-8 file can
  genuinely carry) become dots and any run of ASCII whitespace collapses to one space.
  Chinese, emoji and file names pass through. The rule exists in three copies because the
  layers must not depend on each other (`src/i18n.js`, `auto-decompile.py`,
  `auto-obfuscate.py`), and `tests/hygiene.test.js` runs one corpus through both languages
  and compares the results character by character; that is why both spell their whitespace
  class out instead of using each language's `\s` / `strip()` defaults.
  Two things closed the rule rather than leaving it a convention. First, the parse gate's
  own sentence is a quote: Luau names the character it choked on, so a script beginning with
  `0x1b` made `src/verify.js` print `… got '<raw ESC>'` - on the console *and* inside the
  `-- ` header of the delivered file, which `restore_reason()` reads back (found by the
  shipped-run gate on exactly such a file, 2026-10-07). Second, the three Node entry points
  call `installConsoleGuard()`, which wraps `process.stdout/stderr.write` so any message
  printed from now on is neutralised even if its author never heard of this bullet; it keeps
  tabs and newlines, so nothing loses its layout, and it never touches a `Buffer` or a file
  written through `fs` - a script that really contains control bytes is still delivered
  byte-for-byte. The dispatcher's own failure line (`[!] exit=… <tool stderr>`) quotes the
  same way. What is **not** covered: a bundled third-party tool that shares the console for
  live progress writes its own bytes straight to the window, and buffering those to rewrite
  them would turn a long run into what looks like a hang; that one stream is theirs.
  `tests/console.test.js` pins the rule and the wiring.
- **The byte order is decided once per layer, and a lying mark is not repaired.**
  `readSource()` in `deob.js`, `decode_bytes()` / `read_head()` in `auto-decompile.py` and
  `stage_bytes()` in `auto-obfuscate.py` are the only places where encoding is chosen, so
  every stage downstream reads the same text. UTF-16 LE and BE (Notepad's "Unicode") are
  read on both sides, including CRLF and emoji bodies; the `[11]` obfuscator round-trips
  LE / BE / UTF-8 as `[實測] FULL`. A file whose mark does not match its body - a `\xff\xfe`
  prefix that does not decode into paired code units, an unpaired surrogate, a truncated
  final unit - keeps **its own bytes** and is handed on, so the parse gate tells the truth
  about it. Guessing a plausible transcription would present broken content as a success.
- **A `PARTIALLY_RESOLVED` header means literally that.** The lines under it say what
  was lifted, what was only constant-folded, and - when the trace produced nothing -
  that the file was **not** devirtualized at all. Those files are still delivered to
  the Desktop, because a folded, formatted copy of a big Luraph script is useful; they
  are not "restored", and the macro/attribute line in the header only lists what this
  Luraph version's template *can* turn on, never what the author did turn on (that
  information is passed to the VM as varargs and is gone). A run that **never started a
  lifter** - `--no-devirt`, or a brand this build has no lifter for - is the same class,
  and used to be the one exception: `src/status.js` decides by counting the devirt
  guards left in the text, and a behaviour trace has no guards in it *by construction*,
  so a traced file opened with `FULLY_RESOLVED` and no NOTE line at all. `src/driver.js`
  now marks that trace (`traceOnly` plus `devirtNever`) before handing it over, which is
  the only thing this round changed (#239); the bytes, the sandbox and the lifter were
  not touched.
- **The vendored upstream Luraph VM front end is not one of the automatic steps.** The
  `luraph-v14x-v15-deobfuscator` folder shipped in `decompiler-tools/2-deobfuscators/` holds
  two different programs: top-level `deobfuscate.py` is the **LuaObfuscator.com (Ferib)** VM
  restorer, and the real Luraph v14.7-15 front end is `Deobfuscator/deobf/deob.py`. Until
  2026-10-11 both layers published the first file under the second one's name, which is why
  step `[2/2]` of every Luraph run ended in `could not find the VM loader (not a LuaObfuscator
  VM script?)` - measured 0.29 s on all 11 Luraph v15 files in `sample/` and on that repo's own
  bundled Luraph sample. The wiring is corrected (#240): the Python dispatcher calls that tool
  `ferib_deobf`, `src/signatures.json` schedules it only on the `luaobfuscator` / `leakd_luaobf`
  rows, and the Node launcher no longer enables `luraph_v14x_fork` with a script it cannot run.
  `deob.py` itself stays **off** by choice: it executes the input in a real Luau VM outside our
  Job Object (the same line drawn for every file-running vendored engine) and it is the
  upstream this build's own pipeline was ported from, so as a second step it could only redo
  the first. Name it on purpose with `--engine luraph_v14x_fork` to compare against it.
- **Mutated / data-dependent VM dispatch may still defeat the lifter.** The dispatcher
  reader is shape-tolerant (it canonicalises the loop shape it walks) rather than
  matching one hardcoded opcode layout, but a VM that rewrites its own handler table at
  run time can still stop partway. That is reported, not hidden.
- **Lift depth on the bundled big Luraph v15 scripts is measured, and it is saturated
  (2026-10-11 census).** On this build the in-file VM lift finishes: 328 functions and
  0 unlifted blocks for one hub script, 1740 / 0, 1138 / 0, 457 / 0, and four more in
  the 316-767 range all at 0 unlifted. One sample (`9eccab05cff67267`) is proto-starved
  - 18 protos captured, 36 functions, 13 unlifted blocks - because its run halts inside
  the VM's own top-level allocation. Two continuation mechanisms were built as probes
  and measured against it, and each produced a **byte-identical** 395,785-byte trace
  with the same 36 functions and 13 unlifted blocks: they recover nothing, so neither
  is shipped. Deeper recovery needs protos this run never sees, not another pass over
  the protos it does.
- **That halt is not a missing sandbox API.** The script asks `table.create` for a
  **negative** size, and every Luau rejects it the same way - the bundled `bin/luau.exe`
  and Roblox both answer `invalid argument #1 to 'create' (size out of range)`. Wrapping
  `table.create` to watch the call makes the run stop *earlier* (the trace collapses to
  about 1 kB), which is the shape of the script's own tamper check, so the size read
  under that probe is evidence that a negative size reached `create`, not a constant
  lifted calmly from the file. `E.table` cannot be swapped for a proxy to get a cleaner
  measurement either: Luau's global `table` is readonly and this `bin/luau.exe` has no
  `debug.setreadonly`. Nothing was changed in the sandbox for this - matching Roblox
  would be faking the halt, not fixing it.
- **A second reader for the shell, not a second decompiler (2026-10-20).** `tools/luauvmp_analyse.py`
  drives the three static subcommands of the bundled `luau-vmp-deobf` package (`luraph-diagnose`,
  `luraph -o un`, `inspect`) and is scheduled **first** on `luraph_v15` and `moonveil`, so what it
  splits is evidence for the next tool and for you, not a replacement for it. It hands back your file
  with a few `--` comment lines **appended** - every body byte unchanged - and when it cannot split a
  container it exits non-zero and writes **nothing**. It claims no lifted statement, so it carries no
  `unproven_lift` cap; the tools behind it keep theirs. Its own devirtualizer was measured and
  **regresses** on this corpus (MoonVeil: 1 proto / 395 B against our 48 protos / 50,048 B; the v15
  dispatcher it does not recognise), and its bundled `profiles/moonveil-1.4.5.json` disagrees with that
  sample's own per-sample derivation on 172 of 175 slots, so no profile is used as an ISA pin and the
  Lune-dependent and executor-dump subcommands are not wired at all. It runs offline and uploads
  nothing. Numbers: `scratch/p680_after/`, provenance gap of the vendored folder in
  `decompiler-tools/2-deobfuscators/luau-vmp-deobf/SOURCE.txt`.
- **A static recovery engine for the MoonVeil 2.0.26 table-dispatch shape (2026-10-31).**
  `tools/moonveil_profile.py` drives the bundled `MoonveilProfileToolkit` engine
  (`python -m moonveil deobfuscate`, offline, and it does not execute your file - it is a
  bounded static AST interpreter over the shipped `luaparse`) and is scheduled **first** on the
  new `moonveil_2_0_26` brand, with `luauvmp_analyse -> moonveil_deobf -> main_launcher` still
  behind it. Measured on its own shipped 83,078 B sample, re-run in this tree on 2026-10-31:
  the engine alone takes 11.6-11.9 s and writes **58,924 B / 2,044 lines** - three runs here came
  back byte-identical (sha256 `c0d1c499…`), so that half is now **our** measurement and not a
  quote (`scratch/p685_engine_thrice.log`). Our wrapper step adds a 1,140 B / 5-line status
  header and hands the chain **60,064 B / 2,049 lines** (two runs identical, md5
  `da5f69517d234b63…`: `scratch/p685_lift_twice.log`); that header's own byte count is iterated
  until it equals the file on disk. **The end of the chain is a third number**, and until
  2026-11-01 this file only carried the middle one: re-measured in this tree on 2026-11-01, what
  the pipeline actually hands the user
  (`rideafish-input.obfuscated_moonveil_profile.out.lua`) is
  **49,323 B / 2,128 lines**, verdict `PARTIALLY_RESOLVED`, md5 `abcee826a890`
  (`scratch/p686_doc_numbers.log`). 60,064 B is the step that feeds the dispatcher; 49,323 B is
  what lands on the Desktop after the pipeline re-flows it - and the p685 report read the middle
  figure as if it were the delivery, which is why `scratch/p686_doc_numbers.py` now fails the
  round when a document omits the end figure. The engine's own report says 929 constants decoded, 21
  functions structured, 187 dispatch states accounted for. Upstream additionally claims its
  output equals the `auto_recovered.lua` it committed beside the sample - that file is not in
  this tree, so we keep it as **their** claim instead of ours, which still leaves the answer
  machine-computed rather than a hand-written key. Its limits are stated by itself and are not
  negotiable
  here: it recognises **one** analysed profile (anything else, including the 1.4.5 sample this
  folder already serves, comes back `unsupported` with exit 2 and **no file**, so the older route
  is untouched), it has **no equivalence prover** - its status is literally `recovered_unverified`
  and `--require-verified` never emits a file - so the dispatcher marks the row `unproven_lift`,
  the delivered script self-reports PARTIALLY_RESOLVED, and no later step may stamp
  FULLY_RESOLVED. It needs Node.js 18+ for its bundled parser; with no Node on PATH this step
  refuses and writes nothing rather than shipping a half-lift. The new banner rule
  (`generated using MoonVeil 2\.0\.26`) measured **2 hits over 4,144 text files** when this tree
  was re-scanned on 2026-10-31 (`.lua`/`.luau`/`.txt`/`.md`/`.json`/`.js`/`.py`, 2 MB ceiling;
  `scratch/p685_doc_numbers.log`): the real protected sample itself, and our own
  `decompiler-tools/README.md`, which quotes that banner line verbatim. A document that names a
  protection is not a shell - but the hit is on disk, so we list it rather than report 1.
  Re-scanning our delivered lift finds 0 brands. Provenance and
  the exclusion list: `decompiler-tools/2-deobfuscators/MoonveilProfileToolkit/SOURCE.txt`.
- **The daily strength index reads frozen shells, and stops instead of re-rolling them (2026-10-30).**
  Seven of the eight obfuscators in the measurement corpus write a different shell on every run
  (measured: `scratch/p682_determinism.log` - the same input through all eight twice; only
  `prometheus` came back byte-identical), and an engine that cannot be restored hands the shell itself
  back, so the index was moving by whatever the upstream dice rolled: 1,149.0 points (4.6 %) between
  two runs of one unchanged package. The corpus therefore pins the first draw - `scratch/strength_corpus/`
  plus `scratch/strength_corpus.json`, which records `md5`, `bytes`, the probe it came from, `frozen_on`
  and a `deterministic` flag saying whether that engine was ever reproducible by itself. Today's run and
  every retro-recomputed past day read those same bytes, so the day-to-day ratio now only moves when a
  decoder moved. Reproducible here means **the same input bytes**, not the same engine behaviour: a
  machine without that folder cannot regenerate identical shells, because the rolling belongs to the
  upstream generators and this build does not touch them. So a missing corpus is not silently re-rolled:
  a pinned shell that is absent, bytes that do not match the pinned `md5`, a probe other than the pinned
  one, and a manifest that will not parse are each a hard stop rather than a fresh draw - the ruler may
  not pick itself a new dice roll. Each of those four refusals was then proven by taking it out: with
  the missing-file check replaced by the obvious `return None` the run goes quiet and measures a
  different shell, and the same for the `md5`, probe and manifest checks
  (`scratch/p685_neuter_frozen_shell.log` - 6 cases that must stay red-or-clean, 4 neutered cases that
  must go silent, rc 0). This folder is the measurement lab beside the product, not part of it:
  no shipped entry point reads it, and the ledger says which ruler a day was measured with
  (`corpus_mode`).
- **Windows is the tested platform, not the only one that starts.** The Desktop delivery
  reads the shell folder from the registry and the entry points people use are `.bat`,
  so the delivered pair on the Desktop is a Windows behaviour. `auto-decompile.sh` runs
  the same dispatcher on Linux/macOS, and `src/platform.js` - shared with the engine
  registry, the scanner and `compatibility_check.py` through `src/signatures.json` -
  decides per tool whether a bundled binary can run here at all: a Windows-only build is
  named as Windows-only, an .exe without the exec bit is named rather than silently
  ignored, and a dll-only build is reported as needing `dotnet`. Nothing says "no such
  tool" when the real answer is "this build is for Windows". The Luau bytecode front end
  shipped here is `Unluau.CLI.exe`, so bytecode input stays Windows-side.
- **The behaviour trace executes your file, and it bounds time, memory and process
  count.** The tracer writes a harness and runs it under the bundled `bin/luau.exe`
  (or whatever `--executor` points at), killed on a wall-clock limit plus a stall
  detector. Each child is also put under a per-process memory cap and a per-run process
  cap - a Windows Job Object (`core/sandbox.py`), or `setrlimit` plus its own session on
  POSIX - and the run prints what those caps are (`[分析] 腳本沙盒 : 4096 MB per process,
  32 processes per run`) so a limit is never invisible; `DEOB_SANDBOX_MEM_MB=0` turns the
  memory cap off and says so. There is still no instruction-count cap, so it is a sandbox
  in the "our process, our limits" sense, not a security boundary: a script that does
  nothing hostile-but-heavy can be cut off by the cap, and that is reported as a timeout
  rather than a clean run. Bytecode is never fed to it, and `--static-only` /
  `--no-devirt` deliver a purely static result without running anything.
- **Link fetching is limited to public direct links.** If a site only serves a script
  to a specific executor, this tool reports that it could not fetch it and says why
  (HTTP status, content type, the first bytes of the body) - it does not impersonate
  that executor, sign a handshake, or carry someone's session token.
- **Layer stripping is bounded** (`MAX_LAYERS = 2` in the dispatcher, 3 cascade rounds
  inside the pipeline). A script wrapped five layers deep needs to be run again on the
  output; that is by design so one file can never loop the tool forever.
- **`--watch` moves your files** into `<inbox>/processed/` by default, so the same file is
  not re-processed; the copies delivered to the Desktop are byte-identical to what went
  in. `--keep-inbox` (or `DEOB_WATCH_MOVE=0`) is the non-destructive mode: the original
  stays exactly where it is, only the ledger `.deob-processed.json` remembers it, and the
  run says which mode it used.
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

### 解壓後直接用圖形介面（v1.1）

壓縮包裡隨附 `Deobfuscator-Luraph-V15-master/Revelune-GUI-v1.1.exe`：**解壓後直接雙擊它**
就是圖形視窗（真正的桌面視窗，不是 cmd），不需要安裝 Python／Node／Java，也不會抓任何工具。
exe 內嵌 Node、可攜 Python 與 `luau-ast` 解析閘門，並會就地找到同資料夾的完整核心
（含 301 MB `decompiler-tools`），所以靜態清理、深度還原與「安全體檢」三種模式都能用。
・靜態模式（預設）不執行你的腳本；深度還原會在沙盒中執行，只對你信任的檔案使用。
・安全體檢是純靜態掃描，彙整外部網址／可疑後門 API／殘留未解密區塊成 `_體檢.json`，
　它是啟發式提示，不是「安全」保證；`PARTIALLY_RESOLVED` / `unproven_lift` 如實保留。
・原有 `START.bat` / `PUBLIC_MODE.bat` 的 cmd 流程完全沒動；exe 只是多一個圖形入口。
桌面 `Revelune.lnk` 快捷方式自 v1.1 起移除（舊檔留作備份），改以上面的 exe 作為入口。

### 只讀 ZIP 盤點（發布閘）

`tools/release_zip_audit.py` 把壓縮包當成中繼資料來驗：只讀中央目錄，不解壓、不執行、
不讀成員內容、不校驗 CRC。它會擋下多根目錄、加密條目、絕對路徑／`..`、重複名稱、
暫存殘值、包中包、外部 2234 樣本語料痕跡、私人 VIP 自改條目（`VIP私人工具/`、
`src/hookmode.js`、`runtime/hook_plugin.luau`、`runtime/rb_plugin.luau`、檔名含 `(VIP)`）、
體積超限，以及缺入口／清冊／圖形 exe 的包。
這道閘寫在 `build_zip.py`（覆蓋桌面前）、`prepublish_audit.py` 的第 4 項與 `verify_zip.py`
（解包後用包裡那一份再驗一次）；`npm test` 的 `test_release_zip_audit` 用合成包把每條紅線
逐項打紅。**樣本本體不進公開發布包**：2,234 份語料是分析輸入，不是交付物；
但從樣本形狀得出、由我們自己實作的偵測邏輯與工具照常進 GitHub 與 zip —— 兩件事不要混為一談。
逐源授權查證（2026-12-20）：GitHub license API 對 11 個來源都是 404，但 raw README 並非
一致「禁止再散布」——`Zain20m/Samples` 明文規範 copying/sharing/redistributing 時保留原署名，
`broskieking/Obfuscator-Samples` 採署名制並提供移除管道，其餘來源沒有授權檔但也沒有散布禁令。
所以不應把「公開可得」一概當成「無授權」，也不能把開源收藏的保守免責當成權利人的最終結論。

### v15 橫幅視窗（2026-12-20 實測）

`tools/luraph_banner_probe.py` 只讀靜態盤點一份 Lua 語料：只取每個檔前端若干 byte，
不解壓整包、不執行 Lua、不上網，回報橫幅 offset 分布、版本分布與舊視窗會漏掉哪些檔。
`--assert-window` 另用更大的 oracle 視窗重掃，擋住「把視窗改小回去」的退化。

它可以重現這一輪的發現：230 份 v15 裡有 **14 份**自報版本的橫幅落在 byte 690–1170，
被 loader 前導（`_G.SlugID` 設定、`FEMLOADER_CLEANUP`、ASCII 藝術橫幅）
推離第 1 行；舊的 500-byte 掃描窗把它們報成「unknown obfuscator」。
視窗現在是 `src/signatures.json` 的 `node_pipeline.luraph_header_window = 2048`，
`src/detect.js` 的 v15／v14 兩條路徑與 Python v15 plugin 共讀這一個數字。
修後同一批 **230/230 被辨識為 `luraph_v15`**；把 2,234 份語料全部掃過一遍，
500–2048 之間沒有任何非 Luraph 檔出現 Luraph 橫幅（**誤報 0**）。
這是「辨識率」的提升，不是還原能力提升：17 軸深度、FULLY_RESOLVED 標記與
`unproven_lift` 規範都沒有因此放寬。

### 靜態 opcode 區間推導與反沙盒探針（2026-12-21，階段二／四前置）

`tools/opcode_map_infer.py` 補上我們自己從混淆檔推導 opcode 映射的那一層（先前只引用
上游工具自報的 `identified opcodes`）。它讀 text、不執行 Lua、不上網，從 dispatch 迴圈
（`while true do` / `repeat`）裡同一個 selector 的 `if/elseif e<=N then` 比較推出
selector 把整數空間切成哪些區間；邊界全部來自**這個檔自己的比較**，不是內建表。
實測一份 1.6 MB v15 檔推出 0–16 的完整區間，與該檔的二分判定樹吻合。
它**不**辨識 opcode 語義、**不**宣稱還原；證據不夠（單一閾值／selector 沒被反覆指派／
比較方向混用／超出 range）就交 `unproven`／`partial`，不猜。`--assert` 等價的
fail-closed 條件由 `test_opcode_map_infer` 逐項打紅。

`tools/anti_sandbox_probe.py` 是階段四 Concolic 路徑探索的前置層。它靜態列出
`game.PlaceId`、`LocalPlayer.Name/UserId`、`Character.Name` 的讀取與比較值（白名單）、
`table.create(-1,…)` 負數陷阱、`debug.getinfo`／`os.clock`／`getfenv().script` 檢查，
輸出可供注入的環境候選值。實測 `sample/BloxFruit.lua`：抓到 6 個 PlaceId 白名單值、
4 個使用者名稱白名單值。`suggested_fake` 只是 Concolic 注入候選，未經重跑驗證；
這套掃描是啟發式，不是「這支腳本一定有反沙盒」的判定——兩句都寫在每份報告裡，
`test_anti_sandbox_probe` 鎖住它不會被拿掉。兩支工具都不執行輸入、不改寫原件。

### 階段四第一刀：受控 Concolic 路徑探索（2026-12-24，p756）

`tools/concolic_explore.py` 把上面那層靜態候選接成真正的多輪重跑：為每個注入候選
偽造環境回傳值，經 `core/sandbox.py::spawn` 硬上限在 `bin/luau.exe` 跑
`tests/fixtures/synthetic_concolic/` 內帶 `-- REVELUNE-SYNTHETIC-CONCOLIC-FIXTURE`
標記的無害合成夾具，彙總「基線沒走到、注入後才解鎖」的分支與條件常數，並以代理
`table` 對 `table.create(-1,…)` 做錯誤恢復。fail-closed 只跑 allowlist 合成夾具，
拒絕不明樣本、不開網路、不改 `runtime/envlog.luau`、不碰三態；結果只是合成夾具
在受控環境下的行為，不是語意等價證明，也不宣稱真實腳本的反沙盒已被繞過。
合成夾具 `--self-test` 13/13（p757 納入第二份夾具後擴為 20/20）、
`tests/test_concolic_explore.py` 10/10（含 3 項拆衛）。

### 階段四第二刀：Auto-Pattern Mining 差分對照學習（2026-12-24，p757）

`tools/auto_pattern_mine.py` 把第一刀在兩份帶標記的無害合成夾具（`case_whitelist.luau` 與
`case_whitelist_b.luau`，環境鍵結構相同、字面值／分支名／常數名全不同）上跑出的多輪差分
當作語料，自動挖出兩類「環境守衛 → 解鎖」模式：具體值模式（`PlaceId=2753915549 ⇒
branch:placeid_whitelist, const:1`）與結構模式（`env_key=PlaceId ⇒ 解鎖 {branch, const}
且兩者 value 相同`）。再用交叉對照驗證可遷移性：結構模式在兩份夾具上共同證實並全數
遷移（3/3，涵蓋 PlaceId／Name／UserId），具體值模式一字不遷移（0/5），避免把死記字面值
誤當成學會規律。Python 標準函式庫、自己不 spawn 跑 Lua 的行程，任何執行都只經第一刀的
`core/sandbox.py::spawn`；fail-closed 複用第一刀 allowlist＋標記驗證並自帶第二道標記復檢，
`origin=pattern://<語料sha256>#auto_pattern_mine`、報告帶 `honesty`、不碰三態。
`--self-test` 16/16、`tests/test_auto_pattern_mine.py` 12/12（含 allowlist／marker／
crosscheck 三項拆衛）。

### 階段五：受控 Worker Pool＋本地回環 Web UI 儀表板（2026-12-24，p758）

自動化五階段路線最後一階，由兩支純 Python 標準函式庫工具組成：
`tools/worker_pool.py` 把 4 支已落地工具的唯讀 `--self-test` 放進有界工作池並行調度
（執行緒 ≤4、每任務逾時 120s、子行程全經 `core/sandbox.py::run` 硬上限），白名單寫死在
`TASKS`、`_allowed()` fail-closed 拒絕表外任務、`origin=workerpool://<白名單sha256>#auto`；
`tools/local_dashboard.py` 以 `http.server` 在 `127.0.0.1` 回環提供唯讀 Web UI，只接受
GET 且只認 `/`、`/health`、`/report`、`/stages`，其餘方法 405、其餘路徑 404，資料來自
啟動時單次載入的快照、請求期間不碰檔案系統、HTML 值一律跳脫。兩者都不執行不明樣本、
不開網路、不改寫輸入、不改 `runtime/envlog.luau`、不碰 FULL/PARTIAL/UNRESOLVED 三態；
`worker_pool` `--self-test` 14/14、`tests/test_worker_pool.py` 11/11；
`local_dashboard` `--self-test` 15/15、`tests/test_local_dashboard.py` 8/8（均含拆衛）。

**p770 收口**：`worker_pool.py` 白名單由 4 項擴為 8 項（加入 `concolic_explore`、
`envlog_trace_hook`、`ir_passes`、`ir_printer`），覆蓋五階段全部已落地工具的自檢；
新增 `tools/stage_pipeline.py`＋`tests/test_stage_pipeline.py` 把五階段串成一條
端到端統一管線（`origin=pipeline://<報告sha256>`、每階段 DONE/FAIL/SKIPPED 如實回報、
自測 11/11、單測 9/9），`local_dashboard.py` 的 `STAGES` 同步為收口後狀態。
五階段「全部做完」的邊界不變：階段二、四只跑自帶無害合成夾具，階段一、三為唯讀
靜態分析，階段五只調度白名單自檢；不執行不明樣本、不碰三態、不宣稱真實腳本已還原。

**p772（v15.1 靜態結構探針）**：`tools/luraph_v151_static_probe.py`＋
`tests/test_luraph_v151_static_probe`、`test_ib1_absorbed.py` 只讀文字並呼叫 `bin/luau-ast.exe`，量出
派發迴圈、外層 17 參數（含重名）maker 與派發迴圈的巢狀間距、classic／outer VM
模型數、`state_vars` 數與 `rPy[...]` 常數表分布；`verdict` 固定
`STATIC_ONLY_NO_LIFT`（信心附註，不是三態判詞），缺 `state_vars` 時如實標
`trace_required=true`，不執行 Lua、不產出還原腳本。自測 8/8、單測 8/8。
對一筆 v15.1 真實殼的離線量測（只記結構與位元組數，樣本本體不進公開包）：
8,066,447 B／2 行，4 個派發迴圈、227 個 `rPy` 條目（124 函式／6 字面值／97 運算式）、
classic VM 模型 0、outer 模型 4 但 `state_vars` 0、`trace_required=true`；
這正是「行為追蹤沒產出就退回 UNRESOLVED」的靜態成因。開源路線要真正解這類
v15.1 殼，仍須補上純靜態 VM 狀態變數還原，而非靠執行或不明外部服務。

### VM 結構化映射交叉驗證與基準語料（2026-12-21，階段二子任務一）

vendored 的 MoonVeilProfileToolkit `analyze` 會把 2.0.26 的 table-dispatch VM 匯出成
`report.json`（187 個 state、929 個常數、`payload_executed=false`、
`status=recovered_unverified`）、`cfg/*.json`（dispatch selector 與 state 節點）與
`constants.json`（offset/key/method/literal）。那是**純靜態直譯**，不是執行期快照。
`tools/vm_profile_crosscheck.py` 只做一件窄事：證明這些匯出**與原始混淆檔自洽**——
`input_sha256` 必須等於原始檔的 SHA-256；我們自己用 `opcode_map_infer` 推出來的
selector 必須出現在引擎的 CFG `var` 集合裡；常數池每一筆的 offset 必須在檔內，
literal 要能在 offset 附近找到；引擎自報的 `recovered_unverified` 不能被升級成
「已完整還原」。任一項不符就 `REJECT`、非零結束、不寫半份報告。

真實 `rideafish-input.obfuscated.lua` 配上隨包出貨的精簡分析夾具（只帶
`report.json`、`constants.json` 與含 selector 的單一 `cfg/A.json`，**不帶** recovered
原始碼）實測 `ACCEPT`，四道檢查全 `proven`。`tests/test_vm_profile_crosscheck.py` 11 案
逐項打紅：換 SHA、改 selector、offset 越界、缺報告、格式破損、狀態升級都被擋下；
並用 manifest 鎖住 3 份 MoonVeil／3 份 IronBrew2 基準語料與 vendored 原件逐位元組相同。
這是「報告可信度」的提升，不是還原深度的提升：17 軸深度、`unproven_lift` 與
`PARTIALLY_RESOLVED` 沒有放寬。工具不執行 Lua、不上網、不改寫輸入檔。

### Obscura 字串池靜態還原（2026-12-21）

Obscura（vo3pal/obscura，MIT）level 1/2/3 的產物把明文常數放進 base64 + xor 的
字串池，用一支自包含的純函式解密。`tools/obscura_lift.py` 把那支解密函式**當資料
重算**——從殼裡抽種子常數與密文表，用 Python 重算同一套算術，把
`decode(pool[k], n, k)` 呼叫換回明文全程不執行輸入、不上網。凍結語料那支 5,414 B
的 level-3 殼實測解出 15 個常數（`sum=`、` fib10=`、` idx=`、`unreachable`、
`shadow`、`nil` 等），luau-ast 解析閘 rc=0；`tests/test_obscura_lift.py` 27 案逐項
打紅，包含「不執行輸入」的副作用檢查（解密是重算，不是 eval）。

它進了 `tool_order.by_verdict.obscura`，這是**真實還原動作**而不是改判定措辭：
原來 obscura 殼一個字串都沒解，交付檔頭寫 `UNRESOLVED`；現在字串確實回到檔體裡。
但控制流平坦化、不透明謂詞、死碼與 VM 層都還在檔裡，證明不了完整等價，所以交付
一律封頂 `PARTIALLY_RESOLVED` / `unproven_lift`，永不蓋 `FULLY_RESOLVED`。簽名表
認 obscura 的規則一個字都沒動——**偵測器沒有變瞎**。解密器認不出（例如
level 4/paranoid 的 register VM）就不交檔，不假裝還原。

### 解碼家族指紋表與 MoonVeil 1.4.5 第二讀法（2026-12-21, p739）

使用者要「多找一些解碼表，不然有些變種沒見過很難處理」。我們沒有把網路上
號稱能解 v15.1/.2 或 MoonVeil 新版的 repo 照單全收——逐源查授權後，那些要嘛
已經在包裡（`ServerDeadd` v15.1、`yooohubyooodev-serverscript` v15.2、
`axom0022`／`Nonition` MoonVeil 2.x，都是現有工具的同一份上游），要嘛沒有
授權條款（`zxcintelXdjpiska` 自認「完整去虛擬化仍未完成」、`QuantumXternal`
會抓真線上服務），要嘛源碼可讀但**沒有授予再散布權**（Aether Zero 的
README/SECURITY.md 只說「源碼給你看、你自己重建」，沒有 LICENSE）。
「公開可得」不是授權；把無授權源碼塞進這個公開倉是實質的 DMCA 下架風險。

真正落地的是兩件東西：

- `tools/cipher_family_probe.py`（我們自己寫的**解碼表**）：只統計混淆檔裡解密器
  留下的運算形狀（`bit32.bxor`、`buffer.read*`、`string.char/byte`、base64、hex 常數
  等），比對一張從**本樹真實語料量出來**的家族表（Luraph v15 buffer VM、MoonVeil
  1.4.x、Obscura pool、IronBrew2 bytecode）。真樣本實測：170,950 B 的 Luraph v15
  命中 `luraph_v15_buffer_vm`、93,317 B 的 MoonVeil 命中 `moonveil_14x`；沒見過的
  組合如實回 `unrecognized`，不硬套家族名。不執行輸入、不還原常數、`tests/test_cipher_family_probe.py`
  11 案逐項打紅。
- `decompiler-tools/2-deobfuscators/MoonveilCSharp145/`（prostone4 的 C# 工具，
  **MIT / LeakD**，SOURCE.txt 記來源）：真正新的第二讀法，只支援 MoonVeil 1.4.4/1.4.5，
  **不是新版 2.x**。本機裝了 .NET 10 SDK 後實測：93,317 B 真樣本 → 16,053 B 可讀 Lua，
  `bin/luau-ast.exe` 解析 rc=0；`tools/moonveil_cs145.py` 是包裝器，缺 .NET 時如實回
  `unavailable`，輸出封頂 `PARTIALLY_RESOLVED`/`unproven_lift`。它不是派工主鏈的一環，
  是 opt-in 的比較讀法。

### snapshot hook 離線規格與事件重放（2026-12-21, p740）

設計表要求未來的動態追蹤、雙軌交叉驗證與可追溯還原共用一套事件格式。本輪先釘介面，
不執行任何不明樣本，也不改既有判詞：

- `Documentation/envlog_snapshot_hook_spec.md` 定義 `revelune.snapshot-hook/1`：
  六種事件（`load`／`loadstring`／`string_decoded`／`env_read`／`env_write`／
  `const_pool_read`），每筆帶邏輯序號與來源位置；`seq` 就是日後「每行對應 bytecode」的連結。
- `tools/envlog_replay.py` 只讀 JSONL，不 `eval`、不執行事件內容；驗證、遮蔽、重放
  三條路徑都 fail-closed。`--redact` 把值換成雜湊，保留長度與來源，方便安全散布事件檔。
- 語法閘照設計裁決改成方言導向：Luau 用 `luau-ast`，純 Lua 5.1 用 `luac -p`，
  LuaJIT 用 `luajit -bl`；只有主解析器失敗才判紅，其他解析器不同意只記警告。
  這條會在下一刀接進結果層，本輪不改現有解析閘。
- 信心分數只附註，不改 `FULL`／`PARTIAL`／`UNRESOLVED`；分數來源（雙軌一致比例、
  未解析區段數、警告數）寫進狀態欄位，低分只加警告與熱圖標記。

## Frequently Asked Questions (FAQ)


### Q: How long does deobfuscation take?

| Script Size | Function Count | Average Time | Mode |
|---|---|---|---|
| **Small / Micro Script** | 1 – 20 functions | **1 – 5 seconds** | Full Devirtualize |
| **Medium Script (Hubs)** | 50 – 200 functions | **15 – 35 seconds** | Full Devirtualize |
| **Large Script (Full Games / Complex)** | 500 – 750+ functions | **1 – 2 minutes** | Full Devirtualize |
| **Any Script** (Trace Mode) | Any size | **1 – 3 seconds** | `--no-devirt` |

### Q: Why do large scripts take 1 to 2 minutes?
Luraph v15 is a **virtual machine obfuscator**, not simple encryption. The deobfuscator performs full compiler-grade reverse compilation:
1. It symbolically simulates virtual registers across thousands of instruction paths.
2. It sends requests to an in-memory Luau VM to decrypt 2,000–2,600 constants on-the-fly.
3. It performs dominator tree analysis to reconstruct nested control flow loops.
4. It analyzes register lifetimes to assign clean local variables across 10,000+ lines of code.

The current build cuts this cost with a shared dispatch-loop cache (mode resolution is computed once per VM instead of once per function), iterative AST walkers with declaration caching, a single-pass state-variable analysis, and a converged SCCP walk limit that keeps CFG minimization proportional to real code size.

### Q: How can I deobfuscate in just a couple of seconds?
If you only need to see what a script does (URLs fetched, remotes fired, UI setup, webhooks) without needing the full lifted source code, use the `--no-devirt` flag:
```bash
node deob.js input.lua --no-devirt
```
This runs the script in the sandboxed Luau runtime and extracts the complete execution trace in ~2 seconds.

---

## Command Line Options

| Option | Short | Default | Description |
|---|---|---|---|
| `--output <file>` | `-o` | `./output/<name>` | Custom destination path for the deobfuscated file |
| `--no-devirt` | | `false` | Fast execution trace only (skips VM bytecode lifting) |
| `--no-hooks` | | `false` | Disable VM closure entry instrumentation |
| `--no-fold` | | `false` | Disable loop and helper folding in trace mode |
| `--timeout <sec>` | | `90` | Hard timeout per Luau execution pass |
| `--budget <sec>` | | `30` | Soft execution budget for script runtime |
| `--max-runs <n>` | | `12` | Maximum reruns allowed for anti-tamper traps |
| `--devirt-rounds`| | `200` | Maximum constant decryption rounds |
| `--static-only` | | `false` | Never execute the input; format + static decode only |
| `--no-astclean` | | `false` | Disable the static AST cleanup pass (folding / dead code) |
| `--no-beautify` | | `false` | Disable the final whitespace-only re-indent of the output |
| `--no-static` | | `false` | Disable built-in static decoders (e.g. `zero_obf`) |
| `--config <file>` | | `config.json` | Load tool paths / limits / pass switches from a file |
| `--engine <name>` | | auto | Force an external engine from `engines.json` (see README_ENGINES.md) |
| `--key <key>` | | | Key passed to engines that need one (`{key}`) |
| `--detect` | | `false` | Detect and print obfuscator type, then exit |
| `--debug` | | `false` | Keep intermediate disassembly files in output folder |

### Dispatcher switches (`auto-decompile.py`, `.bat`, `.sh`)

The one-click entries are the dispatcher, and it takes its own flags:

| Flag | Effect |
|---|---|
| `--order a,b,c` | Replace the tool sequence for this run (`,` `，` `;` `；` `、` all split; an unknown or duplicated key stops the run before any tool executes). Default sequence is data in `src/signatures.json` -> `tool_order` |
| `--keep-inbox` | `--watch` without moving anything: the original stays in place and the run is remembered in `<inbox>/.deob-processed.json` |
| `--no-desktop` / `--no-original` | Skip the Desktop pair, or skip the "still obfuscated" copy of it |
| `--desktop` | Force the Desktop pair even when `DEOB_DESKTOP=0` (the explicit opt-in; giving it together with `--no-desktop` refuses the run instead of guessing) |
| `--static-only` | Execute nothing from the input this run: the Node pipeline takes its pure-static route, and the three external engines that evaluate input or start Luau (`prometheus`, `prometheus_v2`, `moonveil_deobf`) are not dispatched. Static readers such as `prometheus_fixed` remain available. A file with no matching static decoder is delivered formatted and marked UNRESOLVED |
| `--allow-execute` | The explicit per-run consent that overrides `DEOB_STATIC_ONLY=1` (it never overrides an explicit `--static-only` flag) |
| `--no-provision` | Never reach the network for missing tools |
| `--all` / `--dry-run` / `--list` | Whole-folder batch including files the detector does not recognise / plan only / list the engines this machine can actually run |
| `--watch [folder]` `--interval <s>` `--once` | Inbox mode: process new finished files |

The same knobs as environment variables, so a `.bat` or a scheduled task can set them
without threading arguments through:

| Variable | Meaning |
|---|---|
| `DEOB_ORDER` | same list as `--order` |
| `DEOB_WATCH_MOVE=0` | same as `--keep-inbox` |
| `DEOB_DESKTOP=0` | do not copy results to the Desktop (`--desktop` is the per-run opt-in back) |
| `DEOB_PROVISION=0` | no downloads at all |
| `DEOB_STATIC_ONLY=1` | execute nothing from the input (same as `--static-only`; `--allow-execute` is the per-run opt-in back). `PUBLIC_MODE.bat` sets this for its own window only |
| `DEOB_PUBLIC_MODE=1` | set by `PUBLIC_MODE.bat` together with the three opt-outs above; the dispatcher prints a banner saying the defaults are flipped for this window. It changes no file and no other window |
| `DEOB_SANDBOX_MEM_MB` | per-process memory cap for the traced child (`0` = off, and the run says it is off) |
| `DEOB_SANDBOX_PROCS` | per-run process cap |
| `DEOB_KEEP_OPEN=1` | keep the console window open after a successful run (success otherwise prints the summary and closes; any non-zero code already stays open) |
| `DEOB_NOPAUSE=1` | the Node launcher does not append `--pause` |
| `DEOB_LANG` | message language (`zh` is the default for the bundled filters) |
| `DEOB_LUAU_EXE` / `DEOB_LUAU_AST_EXE` | which Luau runtime / parser binary to use |
| `DEOB_ENGINES` / `DEOB_CONFIG` | alternate `engines.json` / `config.json` |
| `DEOB_LIVE_NET=1` | let `tests/hygiene.test.js` actually call the vendor sites to re-check the pinned runtime digests |

---

## 執行模型與公開發行模式（2026-11-17 起）

這一節把「這個工具會不會跑你的腳本」講清楚，因為兩條路徑的答案不一樣。

**預設（私用軌，`START.bat`／桌面圖示／`auto-decompile.bat`）**：行為追蹤沙盒會**實際執行**
被分析的腳本——這是還原 Luraph 這類 VM 保護的必要手段。沙盒給的是**資源上限**（每程序記憶體、
程序數、逾時，見 `DEOB_SANDBOX_MEM_MB`／`DEOB_SANDBOX_PROCS`），**不是檔案與網路隔離**：
被執行的腳本理論上碰得到這台機器碰得到的東西。另外三台外部引擎（`prometheus` 的 pol.py 用
eval 算輸入推導出的運算式；`prometheus_v2` 的 DynamicTrace.lua 會 loadstring 輸入本身；
`moonveil_deobf` 即使關掉比對仍會啟動 bundled Luau 做追蹤復原）在預設棒次裡也會執行輸入。
**請只對你有權執行、來源可信的檔案用預設模式**；要分析完全陌生的檔案，請用下面的靜態模式，
或整機放進 Windows Sandbox／VM 再跑。

**`--static-only`（任何入口都有效）**：這一次**不執行任何輸入**。主管線走它自己的純靜態路徑
（同一條有測試盯住的路），會 eval/loadstring 輸入或啟動 Luau 的三台外部引擎不派工，沙盒追蹤與
MoonVeil 容器解碼都跳過；`prometheus_fixed` 這類純靜態讀者仍可用。沒有相符專用解碼器時不執行輸入，
但仍做可證明的靜態清理與格式化；只有零變換才等於格式化原文，未還原不代表位元組不變。
檔頭誠實寫「未還原（純靜態清理, 沒有執行輸入）」——不會假裝解開。代價是：靠執行才能剝的殼
（Luraph 的 VM 層）在這一模式下解不動，這是模式的本質，不是故障。

**`PUBLIC_MODE.bat`（公開發行版入口）**：雙擊它開的視窗預設翻轉三件事——
不執行任何輸入（`DEOB_STATIC_ONLY=1`）、不複製到桌面（`DEOB_DESKTOP=0`）、不自動下載工具
（`DEOB_PROVISION=0`）。環境變數只在那個視窗生效，**私用軌的預設一個位元組都沒改**。
視窗開頭會印一行橫幅說明預設已翻轉。三個明確 opt-in 旗標可以逐次放行：

| 想放行什麼 | 旗標 | 效果 |
|---|---|---|
| 執行輸入（換取 VM 層還原能力） | `--allow-execute` | 只對這一次生效，解除靜態限制 |
| 複製結果到桌面 | `--desktop` | 只對這一次生效 |
| 下載缺的工具 | `--provision <ID>` | 只抓你點名的那幾台（HTTPS＋主機白名單＋commit pin＋SHA-256） |

同意是**旗標不是問答**：拖檔進視窗不會停在一個等你按 Y 的提示（那樣拖放就掛死了）。
第一次用公開發行模式的人會在橫幅看到預設翻轉的說明與這三個旗標。
參數由 `public_mode.py` 直接接收 argv 並以 list 派工，不再由 BAT 重組命令列；
`--out` 的實際資料夾會印出來並嘗試開啟，非零退出碼只印 `[X]`，不印 `[OK]`。

驗證：`tests/test_auto_decompile.py` 的 `t_static_only_run_never_executes_the_input` 用一支
「只有真的執行過才會印出見證字串」的探針做端到端證明（靜態跑不見見證、動態負控制必須見到），
`tests/deobx.test.js` 另有三支盯住 `DEOB_STATIC_ONLY` 環境閘與 `--allow-execute` 轉發。

### 出貨清單（SBOM＋SHA-256）

每一包的最外層有兩份清單檔：`SBOM.json`（每一檔的路徑／大小／SHA-256；86 支二進位
——30 個 .exe、52 個 .dll、4 個 .jar——另標 `binary: true` 與來源，來源是往上找最近一份
`SOURCE.txt`，找不到就誠實寫 null）與 `SHA256SUMS.txt`（標準 sha256sum 格式，含 SBOM.json
本身那一條）。拿到包的人可以當場驗：

```
python tools/make_sbom.py --verify-zip=<zip 的絕對路徑>
```

它把 zip 裡**每一檔**的位元組重算 SHA-256 跟包內清單逐條比對；任何一條對不上、清單不在包裡、
或二進位數與宣稱不符，就回非零。發布端同一支工具是硬閘：建包腳本建完當場驗一次，八項體檢的
item4 裡再對「要發布那包」驗一次（[4b]），沒過就發不出去。負控制實測：把包裡一支 luau.exe
的最後一個位元組翻掉，驗證器點名那兩條雜湊不符並回 rc=1。清單由 `tools/make_sbom.py` 產生，
`tests/test_sbom.py` 十支測試盯住它（篡改二進位／篡改文字／夾帶未列條目／缺清單／謊報數量
都要紅）。清單本身是可重現的：沒有時間戳欄位，同一棵樹任何時候產生都逐位元組相同，內容
相同時不重寫（zip 條目帶 mtime，重寫會讓「體檢過的包」與「重建的包」位元組漂移）——這一條
也有測試釘住。**簽章與整包可重現建置還沒做**：那需要金鑰管理與固定建置環境，這包目前給的是
「每一檔可驗證＋清單可重現」而不是「整包可重現」，兩件事不混著講。

### 標準答案 benchmark（解得多強，用有答案的語料量）

`tools/benchmark_pairs.py` 把倉庫裡 vendored 工具自帶的「混淆產物 ↔ 原始碼」成對
fixture（Ironveil、Unluau.Test、luau-decompiler probe、opsleuth 的 luac51、
77fuscator、Hercules，共 37 對）每一對跑一次完整派工鏈，交付跟標準答案分三層比：
T1＝位元組逐字相同、T2＝註解與空白不計的 token 流相同、T3＝答案的字串／數字字面值
覆蓋率。字串比的是「解碼後的值」：同一個值寫成 `"a\r\nb"` 或 `[[a 換行 b]]` 不算缺口，
索引運算子 `[` 不進字面值庫存。**識別符被改名就會落在 T3——這是目前能力的誠實邊界，
這支不假裝做得到改名還原。**
沒有原始碼答案的語料（例如 MoonVeil 單邊樣本）不進清單。opsleuth 的 luajit fixture
（7 支 LuaJIT 2.1）也刻意不進：隨附外層對 2.1 一律拒絕（錯的替換表會交通順卻不是原腳本
的文字，比不交更糟），把設計上保證拒絕的輸入算進分數只會稀釋量測。跑法：

```
python tools/benchmark_pairs.py --work=<全新目錄絕對路徑> --report=<報告.json 絕對路徑>
```

輸入複製進 work 目錄再跑（vendored 樹唯讀），每群組一份 run.log，總結只有層級計數與
平均字面值覆蓋率，不發明「還原率」這種沒有定義的詞。`tests/test_benchmark.py` 盯住
量具本身：改名要掉層、排版不能掉層、檔頭只拆本工具自己的報告、清單裡每一對都要在碟上。

首跑（2026-11-17，p692h run5）量出 Vararg04／Tables02 標 FULLY_RESOLVED 卻漏了語句——
量具把「標籤與答案的落差」直接暴露出來，這正是這份 benchmark 存在的理由。
三態覆蓋閘門換血後重跑（2026-11-18，p693，預設路徑、六群組全 rc=0，
scratch/p693_bench_run.log）：37 對＝T1 1／T2 2／T3 34，平均字面值覆蓋率仍 **0.7862**
（分母未動），但三個釘選反例全部改簽 PARTIALLY_RESOLVED：Vararg04 cov=0.000、
Tables02 cov=0.091、RepeatUntil01 cov=1.000（字面值都在、被引用常數覆蓋閘門仍不足）。
真陽性對照 WhileLoops 維持 FULLY_RESOLVED（cov=1.000）。Hercules 4 樣本 cov=0：
交付是行為追蹤或零還原（TRACE_ONLY／UNRESOLVED，不宣稱還原，原字面值在執行期被消耗）。

---

## Technical Details

For in-depth explanations of the reverse-engineering methodology, SCCP symbolic evaluation, opcode dispatcher mapping, and SSA register renaming, see [TECHNICAL.md](TECHNICAL.md).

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

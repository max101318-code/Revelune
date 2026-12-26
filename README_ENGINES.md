# 外部引擎設定（engines.json）

**這一份合併版多數工具已經放在資料夾裡，不用解壓、不用設環境變數**：拖檔或雙擊 `START.bat`
就會自動探索。下面這些變數只是「你要改用別處的版本」時的覆寫位址。

```
set TOOLS_DIR=C:\tools                # 只給想整包換到別地的情況；引擎表用的是 $DEOB_TOOLS
set MOONSEC_DIR=C:\tools\MoonsecDeobfuscator\bin\Release\net8.0
set IRONBREW_DIR=C:\tools\IronbrewDeobfuscator-main\src
set LURAPH11_JAR=C:\tools\LuraphDevirtualizer.jar
set LURAPH_FORK_DIR=C:\tools\luraph-v15-v14.x-deobfuscator-main\Deobfuscator\deobf
set LURAPH_FORK_ROOT=C:\tools\luraph-v15-v14.x-deobfuscator-main
set UNLUAC_JAR=C:\tools\unluac.jar
set LUAU_DEC_EXE=C:\tools\luau-decompiler.exe
set LJD_DIR=C:\tools\ljd
```

然後把 `engines.json` 裡要用的引擎 `"enabled"` 改成 `true`。

| 引擎 | 對象 | 需要先做 |
|---|---|---|
| `unluac_rs` | Lua／LuaJIT／Luau 位元組碼 → 原始碼 | **合併版已附**編好的 `decompiler-tools\1-bytecode-decompilers\unluac-rs\bin\unluac-cli.exe`（Rust 原生，MIT），有檔就自動啟用；要自己重建：`cargo build --release -p unluac-cli` |
| `luadec` | Lua 5.1 位元組碼 → 原始碼 | 需要 Lua 5.1 原始碼放進 `lua-5.1/`（repo 的 git submodule，zip 裡是空的），再 `make linux`、`make LUAVER=5.1`；**這裡還沒有編，所以保持停用並在 `--tools` 說明** |
| `moonsec_v3` | MoonSec V3 | **合併版已附**編好的 exe；輸出是位元組碼，自動接 `unluac_rs` |
| `ironbrew2` | Ironbrew2 | **合併版已附** build 好的 `decompiler-tools\2-deobfuscators\IronbrewDeobfuscator\bin\Release\net8.0\`，只要有 dotnet 8 就自動啟用；輸出 32 位元 Lua 5.1 位元組碼，再交 `unluac_rs` 反編譯回源碼（實測只有它讀得懂這份 dump：Java unluac 停在 `Register r1 is out of range`、unluau 要 Luau v3-5、cLuaDecompiler 在這份上 Access violation）。它的命令列不吃 argv（會讀一行控制台輸入），所以引擎表用 `"stdin"` 把 `deobf -t ib2 -f {input} -o {output}` 打給它；它寫完檔才卡在 `Console.ReadKey()`，因此宣告了 `"outputBeforeCrash": true`。**這一行本身要 `--engine ironbrew2` 點名才會跑**（表裡每條都是 `enabled: false`）；2026-10-19 起拖放那條路也通了，見本檔最後一段 |
| `luraph_v14x_fork` | Luraph v14.7 / 14.8 / 14.9（也能處理 v15） | 需要 Python 3；第一次執行會自動下載 Luau 執行環境（要有網路）。**這條不會自動啟用**（2026-10-11 查證，#240）：它把用戶的腳本放進真 Luau VM 執行，在我們的沙盒（Job Object）之外，而它正是主管線 lifter 的上游，當成鏈式第二步只能把第一步重跑一次。要用它就自己點名 `--engine luraph_v14x_fork`；`auto_tool_launcher.js` 只在 `Deobfuscator\deobf\deob.py` 真的在碟上時匯出 `LURAPH_FORK_DIR`，讓那條點名解析得到。舊版把頂層的 `deobfuscate.py`（下一行那個 LuaObfuscator 工具）寫進這條的 `cmd`，所以每支 Luraph 檔的第二步都停在 `could not find the VM loader` |
| `luaobfuscator_ferib` | **LuaObfuscator.com** 的 VM 保護（不是 Luraph） | 純 Python，無額外相依；**合併版已附** `decompiler-tools\2-deobfuscators\luraph-v14x-v15-deobfuscator\deobfuscate.py`，有 Python 就有檔就自動啟用。**只排在讀得懂它的牌子上**（`tool_order.by_verdict` 的 `luaobfuscator`／`leakd_luaobf`），Luraph 那三列沒有它：實測它對 `sample/` 的 11 支 Luraph v15 真檔與那倉自己附的 `SON.LUA` 一律 0.29 秒退回 |
| `luraph_v11` | **只有 Luraph v11.5～11.8.1** | 需要 `LuraphDevirtualizer.jar` 與 Java 8+；v15 不適用，v15 用內建引擎 |
| `prometheus_v1` | Prometheus | `pip install networkx colorama`，Python 3.12+。**它的邊界（2026-10-18 實測，#312）**：它把收到的每一行都用 `-- PHASE_BOUNDARY:<階段> ` 重印成註解，所以交出來的檔案**一行可跑的程式語句都沒有**（實測 2,308 bytes、18 條非空行全是註解），而且連我們自己的狀態行都被它黏成 `-- PHASE_BOUNDARY:INIT -Devirtualizatan status: …`。派工的排名現在把「整份只有註解」當做一票否決，所以它不會贏過任何有碼的候選，真被選中時（所有候選都沒留下碼）控制台會多印一行 `[!] 交出的這一份每一行都是註解…`，請把它當成取證而不是還原好的腳本。上游那一台我們**一個字都沒改**（`decompiler-tools/` 是唯讀），這個黏壞的行為仍在，只是不會再被當成還原結果交給你。**2026-11-17 起 `--static-only`／`PUBLIC_MODE.bat` 下不派工**：pol.py 用 eval 算輸入推導出的運算式，而靜態模式不執行任何輸入 |
| `prometheus_v2` | Prometheus | 需要系統有 lua 5.1 或 luajit，**而且**要把 `wcrddn/Prometheus` 解壓到 `decompiler-tools\2-deobfuscators\Prometheus-DeobfuscatorV2\Prometheus`（它自己的 `cli.lua` 從 `src/deob/../../Prometheus/src`取 `prometheus.parser`）。那份原始碼是自訂授權、不在隨附範圍，缺它時引擎停用並在 `--tools` 指出確切位置。**2026-11-17 起 `--static-only`／`PUBLIC_MODE.bat` 下不派工**：它的 DynamicTrace.lua 會 loadstring 輸入本身，而靜態模式不執行任何輸入 |
| `prometheus_fixed` | Prometheus／WeAreDevs 的靜態第二讀者 | **合併版已附** prostone4 的 MIT 版本（commit `dbcc0a2a27b5a6bdd0385d8966b74f55eaf4f313`；53 檔與 upstream 相同，11 檔本地修補及新增預算檔明列於 `PATCHES.md`，出處見 `SOURCE.txt`）；Node.js 18+、零 npm 相依、不執行輸入、不上網。2026-11-29 實測：凍結的 22,686 B level-3 殼交回 435 B 可讀原始碼，新生成的 Medium 殼也可經整條鏈交付。普通 Lua／Luau 會拒絕且不寫輸出；解釋器的配置與迭代有預算。**刻意不在任何預設棒次列**：要 `--order prometheus_fixed,main_launcher` 點名；它沒有等價性證明，交付一律封頂部分還原 |
| `moonveil_deobf` | **MoonVeil 1.4.5** 的 register-VM 提升器 | 隨附 Python 外層與 bundled Luau。它會啟動 Luau 做追蹤復原，即使傳入 `--no-verify` 也不是純靜態；**2026-11-29 起 `--static-only`／`PUBLIC_MODE.bat` 下不派工**。沒有等價性證明，交付封頂部分還原 |
| `moonveil_profile` | **MoonVeil 2.0.26** 的 table-dispatch 靜態結構還原 | Python 3.10+＋Node.js 18+；全程靜態、不執行輸入，只認它分析過的那一個家族。沒有等價性證明，交付封頂部分還原；與上一列會啟動 Luau 的 1.4.5 引擎不可混用 |
| `leakd_prom` | Prometheus（levno-710）那台 VM 的**靜態**去虛擬化 | **合併版已附** `decompiler-tools\2-deobfuscators\LeakDPrometheusDeobf\`（prostone4/Prometheus-Deobfuscator，MIT，commit `df4fe6cc…`，上游 64 檔逐位元組相同），有 `node` 就自動啟用、零 npm 相依。**入口是我們寫的 `restore.js`，不是上游的 `bin/pdeobf.js`**：上游對任何結果都回 0，2026-10-13 實測它在一支 Strong 樣本上寫出 1 byte 仍 rc=0，而每一步吃的都是上一步的檔案，一份空的「成功」會把原檔從後面的引擎面前拿走；`restore.js` 只在上游自己回報的 `warnings` 是空的、而且結果用上游自己的解析器重讀後至少還有一條陳述時才交檔，否則**不寫檔、回 1**，後面的引擎照樣拿到原檔。2026-10-13 實測：Medium 檔 20,971 B → 261 B 可讀原始碼、23,632 B → 691 B（四個函式、`ipairs` 迴圈、`__index` 代理、`pcall` 都在）；兩支 Strong 檔（33,478／48,736 B）**被閘門拒絕、不交付**；`sample/` 的 12 支真檔（Luraph／MoonSec 等）**12/12 回 rc=3 且不輸出**。**它不執行你的腳本**：64 檔沒有 `child_process`、沒有 socket、沒有任何 JS `eval`，VM 的資料在它自己的 tree-walking 直譯器裡算，而那個直譯器的 stdlib 是刻意癱瘓的（`os.time` 固定值、`io.write` 寫進記憶體、`load`／`loadstring` 根本沒提供）。**沒有宣稱**：Strong 這一級它解不了（上面那兩支就是），上游 README 那句「supports wearedevs fork」是它的說法、本機沒有 WeAreDevs 的產物可測；**而且「它自己說 lift 完整」不等於「您的程式完整回來」**——2026-10-13 另拿一支 10 條陳述的 Medium 檔（含 `setmetatable({}, {__index=…})` 與包著閉包的 `pcall`）實測：rc=0、warnings 是空的、交回 243 bytes，它自己的自報寫 `statements=5`，函式定義、那行 `pcall` 與 `print(greet("world"), total)` 都不在裡面（同樣的輸入重跑四次都是這樣）。上游的 `skipped` 計數當不了閘門（完整那一例是 10、這一例是 7，兩個都講不了「少了整條陳述」），而原檔一旦被混淆就沒有答案卡可比，所以這台交付的是**它 lift 得出的部分**，控制台那行 `restored: liftedBlocks=… statements=… bytes=…` 就是要讀的數字（詳細記錄在該目錄的 `SOURCE.txt`）。**2026-10-13（#285）這條邊界現在有產品行為跟著**：`restore.js` 把自己的自報寫進它交付的檔案開頭（`-- engine: leakd_prom …the text below is its lift, not a claim that your whole program came back`＋那一行 `its own report: liftedBlocks=… statements=… bytes=…`），派工也把同一件事記在 `unproven_lift`、用 `DEOB_LIFT_UNPROVEN` 傳給後面每一步——那一步在這份文字裡找不到還存在的殼時**不能寫「完全還原」**，狀態被封頂成**部分還原**，檔頭再加一行 `-- 提升來源: 這一步之前那一步（leakd_prom）…`（英文執行是 `-- lift source: …`）。修之前的實測是：那 243 bytes 交給 `main_launcher`，它找不到殼就蓋 `FULLY_RESOLVED`，計畫最後一步被 `[跳過] … 已宣告完全還原` 跳過，控制台印 `3/3 成功（另有 1 步不必執行）`。守門測試兩側（`tests/deobx.test.js` 那條封頂案＋`tests/test_auto_decompile.py` 那四條：標記跨三步傳遞、**什麼殼都不剝**的中間步也得把標記交下去、註冊表裡只有這一列帶它、端到端被封頂）與 `tests/test_signatures.py` 的 own-header 那條；拆衛 `scratch/p608_audit285.py`（18 條目，`deob.js`／`auto-decompile.py`／`restore.js`／`src/signatures.json`／`src/i18n.js` 五個檔案，全紅才發）。**這一列的封頂沒有順手擴到其他引擎**，理由與實測數字寫在上面 Ironveil 那一列與本輪報告。 |
| `de4lua` | 通用（開發中） | `npm install`，需要 ts-node |
| `luapro_format` | 僅排版（不是反混淆器） | 隨附 `decompiler-tools\2-deobfuscators\LuaPro\`，但它是純 Lua 5.1，需要系統有 `lua` 或 `luajit` 才會啟用；內建的 `bin\luau.exe` 跑不了它（Luau 沒有 `require` 也沒有 `package.path`），沒有直譯器時 `--tools` 會直接這樣說明 |
| `unluac_java` | Lua 5.1～5.4 位元組碼 → 原始碼 | Java 8+；`UNLUAC_JAR` 可指向自己的 unluac.jar，不然 `--provision unluac` 會抓到 `decompiler-tools\_downloaded\unluac\unluac.jar`。結果印在 stdout，由 `"stdout": true` 自動收進輸出檔。注意它在 Ironbrew 那份 32 位元 dump 上會失敗，那份交給 `unluac_rs` |
| `luau_decompiler_rs` | Luau 位元組碼 v3～v9 → 原始碼（它自己 `--help` 第一行寫 `Supports bytecode v3-9`） | **合併版已附** `decompiler-tools\\1-bytecode-decompilers\\luau-decompiler\\bin\\luau-decompiler.exe`（MIT）。2026-10-18 起這條**有實測了**：這一欄以前寫「這台機器上沒有 Luau 位元組碼檔案可以餵它」，那是偵測規則看錯（`\0luau` 那個模式在格式裡根本不存在）。修好之後隨附的 v6 位元組碼 `m02_mirror_branch.luac` 走完整管線交回 2,326 B 可讀源碼；同一支源碼用官方 `luau-compile` 編成 BCVersion 3 和 6 時它解出 585 字元、兩次輸出逐字相同，編成 BCVersion 14 時只解出 357 字元且把 `add`／`fib` 兩個函式整個弄掉，所以派發器對 BCVersion ≥ 10 的成品在上頭封頂成部分還原。第一棒仍是隨附 `unluau_cli`，這條排在它後面當第二意見；想改用別的建置就把 `LUAU_DEC_EXE` 指向那個執行檔（python 派工會優先取它） |
| `unluau_cli` | Luau 位元組碼 → 原始碼（檔頭沒有 magic；判定見下面「自動判斷」那段） | `UNLUAU_EXE` 指向 `Unluau.CLI.exe`；**合併版已附** `decompiler-tools\\1-bytecode-decompilers\\unluau\\win-x64\\Unluau.CLI.exe`，用 `one_click_luraph.bat` 就不用手動設 |
| `clua_decompiler` | Lua 5.1～5.5 位元組碼 → 原始碼（**不是 Luau**） | **合併版已附** Free Pascal/Lazarus 編出來的原生 `decompiler-tools\1-bytecode-decompilers\LuaDecompiler\bin\cLuaDecompiler.exe`（有檔就自動啟用；重建：`lazbuild --build-mode=Release_win64 cLuaDecompiler.lpi`）。授權是 **AGPL-3.0**、來源碼 `src/` 隨附，隨產品散布前請先確認。實測：正常的 `luac5.1` 輸出它可以出源碼，但 Ironbrew 那份 dump 會讓它 Access violation |
| `jte_dec` | Lua 5.1／5.4 與 LuaJIT 位元組碼 → 原始碼（**不是 Luau**，本輪量過之後明確沒進 Luau 那兩列） | **合併版已附**本機建置的原生 `decompiler-tools\1-bytecode-decompilers\jte_lua_decompiler\bin\jte-lua-decompiler.exe`（Rust，上游 commit `feef0240`，**雙授權 MIT／Apache-2.0**、兩份本文隨附；重建：`cargo build --release -p cli`）。2026-11-01 起自動啟用，位置是量出來的：`lua_bytecode` 排在 `unluac_rs` **之後**、`luajit_bytecode` 排在 `ljd` **之前**——把它排在最後會讓主管線改讀它的文字，實測 `defense_witches/game.lua` 的交付由 176,912 B 塌成 697 B 的行為追蹤（`scratch/p686_slot_pipe_ab.log`），依據寫在 `src/signatures.json -> _by_kind_jte_why` 與 `decompiler-tools/README.md`。它交回 `_f0`／`_v0` 那一型機器命名（上游自己聲明的限制），不去虛擬化、不還原被剝掉的識別碼；`--deobfuscate`／`--flatten` 兩個模式本輪沒驗證過，所以沒接進派工 |
| `xlua_dec` | Tencent xLua 自訂框幀（`?@<路徑>.lua`＋`80 80 00`，root proto 從 nupval 開始）→ 標準 Lua 5.4 → 原始碼 | **合併版已附**上游 `GabHST/xlua-decompiler` 整份快照（純 Python 標準函式庫，MIT，HEAD `dde4a9a6fa01a174a7f097a7aef62d5f196cbfaf`，19/19 檔逐位元組相同，出處見該目錄 `SOURCE.txt`）；外層是我們的 `tools\xlua_decompile.py`，轉換後交同一顆隨附 unluac v1.2.3.569（`--provision unluac` 抓 jar，provision.json 列 auto:true；全新解壓樹的第一個 xLua 檔會先抓再派工）＋上游自己的 `xlua_typemap.txt`。**2026-11-18 實測**（`scratch/p693_xlua_works.log`）：4/4 自產真值框幀往返（greet／closure／vararg／numbers，含大整數、浮點、長字串）反編譯後在 lua5.4.exe 下 stdout 逐位元組相同；負向對照 4/4：raw xLua 直餵 unluac 全數拒收；上游 52 支單元測試全綠。**上游 README 的常數交換表方向與官方 lua-5.4.6 相反**（官方 `lobject.h`：integer=0x03、float=0x13），所以外層**不交換任何常數標籤**、只修框幀；真值自產，證的是框幀往返、不是真實 xLua 變體覆蓋。不執行輸入、全程離線。**交付狀態封頂在部分還原（2026-11-18 起）**：主管線交付前的常數覆蓋閘門（`tools/cov_check.js`，與 deob.js 同一個 `src/bcconsts.js`）只建模 Luau v3–v9／Lua 5.1；xLua 改寫後的參照是標準 Lua 5.4，不在建模範圍＝覆蓋未知，而未知不是通過，所以 xLua 交付一律簽 `PARTIALLY_RESOLVED` 並在檔頭照實說明（實測 `scratch/p693_xlua_chain_dev5.log`：2/2 成功、交付與副本檔頭皆部分還原）。外層同時把改寫後的標準 5.4 位元組碼寫在 `<輸出>.ref.luac` 當參照側檔：日後 5.4 解析器進場，同一個閘門直接量得到 |
| `luad_inspect` | Lua 5.1～5.5 位元組碼的**結構**報表（JSON），**不是原始碼**，也**不在任何棒次列裡** | **合併版已附**本機建置的原生 `decompiler-tools\1-bytecode-decompilers\luad\bin\luad.exe`（Rust，上游 dweekly/luad commit `1973cf08`、0.4.1，**雙授權 MIT／Apache-2.0**、兩份本文隨附；重建：`cargo build --release -p luad-cli`，出處與建置記錄見該目錄 `SOURCE.txt`）。外層是我們的 `tools\luad_inspect.py`（純標準函式庫）。它交回的是：方言判定＋上游自己給的實證、檔頭宣告的整數／字長、主原型體的指令數／常數數／上值數／子原型數、上游自己給的判定，加一份同位置的 `.json` 報表。**2026-11-02 實測**：這棵樹裡最大的那支位元組碼 `JX3_BF_Quest_Data.lua`（1,602,043 B）它 **0.46 秒**答完（主原型 168,838 條指令、27,115 個常數、判定 `valid-for-parser`），而四台文字讀者在同一支上合計花 181 秒（`scratch/p687_wait_profile.log`）。**它不參與交付排名的理由是明的**：它不產出任何原始碼，放進棒次列只會把使用者的交付換成一份結構報表；要用請 `--order luad_inspect,unluac_rs,main_launcher` 自己點名。**不交檔的兩種情形**：上游認不出檔頭（不是已知方言）時非零結束、不寫任何檔案——這一條有正向與負向兩側的測試（`tests/test_auto_decompile.py`）。它**不執行輸入**、全程離線 |
| `opsleuth` | **作業碼被重新編號**的 Lua 5.1 位元組碼 → 標準位元組碼（它是**修復**、不是讀者；修好那份交給同一次的 `unluac_rs`／`clua_decompiler`／`unluac` 反編譯），**不在任何棒次列裡** | **合併版已附**上游 `zzoraemon043/opsleuth` 0.2.0 的整份快照（Python 3.10＋、純標準函式庫，MIT，HEAD `b37f39c0c576a1210a310a36a45fa20e5c06b6f5`，逐位元組宣告與出處見 `decompiler-tools\1-bytecode-decompilers\opsleuth\SOURCE.txt`；含它自附的 7 支真 stock 5.1＋7 支真 LuaJIT 語料與產生器 `scramble`）。外層是我們的 `tools\opsleuth_repair.py`（純標準函式庫）。**2026-11-04 實測**：把上游那 7 支同一張表的 5.1 專案整批打亂（`scramble --seed 7`），這棵樹原本的讀者**一份都交不出**（rc=1、0 份、0 B，`scratch/p688_opsleuth_e2e_dev.log` 的 B 側）；走 `--order opsleuth,unluac_rs,main_launcher --static-only --no-provision` 這一側 7/7 支有交付，替換表 **38/38 欄逐欄精確**（真值由上游自己的 `scramble --answer` 寫出）、修好的 7 支與 stock 原件**逐位元組相同**，隨後 `unluac_rs` 那 7 份交付與「直接讀 stock 原件」的基準**逐字相同**（26,422 B 對 26,422 B）。**它為什麼要自己點名、不排進棒次列**：精度來自批次——同一批檔逐縮小就推不齊（逐尺寸實測見 `scratch/p688_opsleuth_batch.log`：1 支推 27 欄、其中 24 欄對；2 支 32 欄、29 對；3 到 6 支都停在 37 欄、36 對；7 支才 38/38 全對），而錯的表修出來的檔案照樣過上游自己的 `verify`、照樣被讀者解成通順卻不是原腳本的文字；這棵樹對「看得懂卻是錯的」的處理一律是不交付，所以外層在表推不齊時**不交檔**並把這幾個數字印在報告裡。**LuaJIT 2.1 一律拒絕**（同一形狀的實測是 62/85 欄、5 欄接到別的指令、7 支只有 1 支修回與 stock 相同，而 `verify` 仍報 7/7 通過）。**它不執行輸入、不上網、自己不多還原任何語句**；本來就是標準表的檔案它不動（修完與原檔逐位元組相同 → 不交檔，結束碼 3）。**真值的來源要講清楚**：上面那些「幾／38 欄」是拿上游自己的產生器 `scramble --answer` 寫出的那張表當關鍵盤，所以它是**上游自產自對**的精度，不是對任何真實保護器的精度；樣本只有 seed 7 這一顆種子、語料是上游隨附的那 7 支。這一棒證明得到的是「同一張表推得回原樣」，證明不了「任何被重排的 `.luac` 都推得對」——它也沒有任何獨立管道能核對正確性，外層交檔時會把這件事寫進 `<輸出>.opsleuth.json` 的 `not_proven` 欄（齊全＋雙射＋套得回去＋過上游 `verify` 都是「自洽」，不是「正確」），控制台與報告那行「推導：38 欄（1 欄靠約束、37 欄靠評分、0 欄外部供給）」講的就是還沒被獨立證明的那部分 |
| `luau_diagnose`（**2026-11-07 進場；它是 `--list` 這輪 31 支可用工具裡的第 29 列**） | Luau 位元組碼 → **語意判定報表**（不是原始碼）；**不在任何棒次列裡**，要它請用 `--order luau_diagnose,<原本那幾棒>` | 這一步吃的就是上面那支**已在樹裡的 MIT exe**（`decompiler-tools\1-bytecode-decompilers\luau-decompiler\bin\luau-decompiler.exe`，釘選 commit 見同夾 `SOURCE.txt`，一個位元組都沒改），叫的是它從未被接過的 `diagnose` 子命令；外加我們自己寫的一層 `tools\luau_diagnose.py`（純標準函式庫）。為什麼要進：本樹的 Luau 閘門只問「交回的文字開不開得起來」（`bin\luau-ast.exe` 只解析），所以「看得懂卻是錯的」這一站一直沒有數字。2026-11-07 實測 29 支 chunk（`scratch\p691_luau_diagnose_works.log`，3.6 秒跑完）：1 支被點名 1 條可證明缺陷 （`Unluau.Test\Binary\BinaryExpressionSimple.luau` 的 `branch_local_discarded`），其餘 28 支兩個計數都是 0；**但那兩個 0 有兩種**，所以這一層對每一支都再問一次上游的 `info`：26 支它認這一版（其中 25 支 `verified_clean=true`），3 支 BCVersion 12 它自己寫 `diverge from upstream at opcode >= 84 … would emit plausible-but-wrong code`，那一欄就老實寫 `verified_clean=false` 並把拒絕句逐字帶進報表，console 那行也跟著講。**那 29 支全部是上游自己附在倉裡頭的測試 chunk**（`probe\fixtures` 與 `Unluau.Test\Binary`，35–12,314 B），不是使用者的檔，所以這 28 個 0 只證「上游在自己的測試檔上自證」，不準讀成「使用者的 Luau 檔大多查過無事」；`branch_local_discarded` 也是**上游 diagnose 判它自己的 decompiler**，不是判到我們這條鏈。上游在「認不出這份檔案」時結束碼仍然是 0（實測：餵一支真 Luraph 源碼，它印 `Error: unsupported bytecode version 45` 然後 rc=0），所以這一步的成敗**不看結束碼、看交回的形狀**：讀不到計數句就由我們這一側非零結束、不寫半份檔案。同一支連跑兩次報表逐位元組相同；不執行輸入、不上網、全程離線。|
| `tovek_dec` | Luau 位元組碼 → 原始碼（上游**宣稱** v4～v14；本樹**實測**讀得動的是 v4／v6／v12 那 6 支，v3 它拒絕）；**不在任何棒次列裡**，因為點名它不會改變你拿到的那份交付，見右欄 | **合併版已附**本機建置的原生 `decompiler-tools\1-bytecode-decompilers\Tovek\bin\luau-lifter.exe`（11,034,112 B，md5 `ed6d4b1cd19c6c9ab5a44acf3a65c11b`，`--version` 答 `luau-lifter V2.7`）。上游 `Kiet1308/Tovek`，**MIT**（`LICENSE.txt` 逐位元組隨附），HEAD `a70720174f61028af9e38e8f6761d18c422c0bc7`（「Films play on Safari and iPhone」，2026-11-02）；codeload zip 6,374,883 B、sha256 `864fa522768722558cb107681a70dd280699dca98a59d5177dad8bba50539bac`；以 `cargo +nightly-2026-06-15 build --release -p luau-lifter` 建置（上游 `rust-toolchain.toml` 自己釘那一版 nightly，因為 `ast`／`cfg` 用了 `box_patterns` 等 nightly 特性），4 m 05 s、結束碼 0；msvc 目標建置，所以需要 `VCRUNTIME140.dll`／UCRT（與 11-02 進場的 `luad.exe` 同一類需求）。**2026-11-05 用同一把尺對打本樹凍結的 29 支 Luau chunk**（`scratch/p689_tovek_ab2.log`：兩側都走這棵樹自己的派工、都讀派工宣告的 `*.out.lua`，比的是一模一樣的東西；前一版拿它裸 stdout 的 15,274 B 去比我們含檔頭的交付 40,138 B，那個比較不成立、已作廢，原 log 留在 `p689_tovek_ab.log` 供核）：**點名它之後變多的 0 支、變少的 0 支、逐字相同的 29 支，兩側合計都是 38,652 B**。它讀得動 v4、v6、v12 那 6 支，交出的每一份都過本樹那道「只解析、不執行」的 Luau 閘門（實測 6/6）；22 支 BCVersion 3 它當場拒絕、stdout 一個字都不給，三支 v12 裡它又拒絕了 `callheavy_v12_fboff`（「deserialize: Parsing requires 1 bytes/chars」）。它與現行鏈不一樣的地方是**名字**：`loop_v12.luac` 它交 144 B 且留著 `sum`、`i`、`n` 這些原來的區域變數名，現行贏的那一份 `luadicrous` 交 1,248 B（md5 `2b60d8de6dd2…`） 卻把它們改名成 `v1`、`v2`、`v3`。**它不在任何棒次列裡**的原因就是上面那組「點名前後逐字相同」的數字：我們的排名選較大的那份，它交的是較短的文字，放進排名列只會多花一趟執行時間。**點名它拿到的是什麼**：它那一歩的文字會以 `檔名_tovek_dec.lua` 留在輸出資料夾裡（與交付同一資料夾、不是取代交付），要拿這份旁證就加 `--order tovek_dec,<你這一版原本那幾棒>`（v10+ 是 `tovek_dec,unluau,luau_dec,luadicrous,main_launcher`）；實測 `scratch/p689_tovek_works.log`：`[執行] [1/3] Tovek luau-lifter` 有印、該步交 144 B／md5 `185849044be4…`、解析閘門 0、整趟 rc=0，而交付仍是 `loop_v12_luau_dec.out.lua` 1,271 B。要把「保留原名」這件事計進排名，得先改 `result_score()`，那是今天沒動的另一條。**它不執行輸入、不上網**；上游隨附的 `release/notes.txt`（我們以 `RELEASE_NOTES.txt` 逐位元組保留）宣稱 1,023／1,023 的 fixture 全對與 658 個審查案例 0 錯，那是**上游對自己語料**的量測，本樹沒有重現過，因此它的成果照樣走 v10+ 那一側「無法證明完整」的封頂 |
| `narsil_inspect` | Lua／Luraph **源碼**的字面值檢視：把字面值正規化、把藏在源碼裡的超大二進位載荷抽成獨立檔案、逐條列出字串常數的位置與詞元數。交回的是 JSON 報表＋一個檔案目錄，**不是**反編譯出來的原始碼；**不在任何棒次列裡**，要用 `--order narsil_inspect,<原本那幾棒>` 自己點名 | **合併版已附**上游 `windaswitness/narsil` 0.3.0 的隨附樹（`decompiler-tools\2-deobfuscators\NarsilLuraphRecovery\`，Python 3.10＋、**零第三方執行期依賴**、**MIT**，HEAD `b41aa02018906717c9b9fe080989ad59b21c9ece`，逐位元組宣告與出處見該夾 `SOURCE.txt`；含上游自附的 58 條單元測試，在隨附樹裡原封跑 `Ran 58 tests ... OK`）。外層是我們的 `tools\narsil_inspect.py`（純標準函式庫）。**2026-11-06 由我們這一棒自己實測**（外層 `tools\narsil_inspect.py`，不是上游裸呼叫；log `scratch/p690_narsil_wrap.log`）：樹內那支真 Luraph v15 樣本 `sample\5ae248d6527b5c01.lua`（170,950 B，md5 `fb4e23e25d40…`、sha256 `91c6950ae3f0220a…`）→ 63,262 個詞元、29 個字串常數、一個 **72,706 B** 的載荷 blob，**0.3 秒**、結束碼 0；另一支 `sample\RideAPet.lua`（397,458 B，sha256 `f9b43641f902afef…`）→ 3,470 詞元、28 個字串常數、兩個 blob 共 391,833 B，**0.2 秒**。為什麼值得進樹：同一輪量到另一支 312,087 B 的 **Luraph v15.1**，我們的主管線對它只交 **785 B** 行為追蹤，提升器自己報「this build uses a VM layout the lifter cannot read (no closure makers / dispatchers found; likely a method-based state-machine VM)」、沙盒停在「aborted: endless loop in the script's own code」（`scratch/p690_moondiety_run.log`）；`inspect`（我們的外層，2026-11-06 重跑）對同一支檔抽出 212,365 B 的載荷、列 16 個字串常數、61,867 個詞元、0.3 秒（外層實測 `elapsed_s: 0.26`，同一份 log）（該樣本屬於本輪**拒絕進樹**的 `uddudh/luaguard-unpack`，sha256 `090b17c9b0803b0782a1dddaa86b5a525de020ecbcf0286112ca227f08959e7c`，所以只在 scratch 量過、不隨包；拿到上游那份的人可以用這個 sha256 核對自己是同一支檔）。**它證明不了任何「還原」**：上游 manifest 那行 `Static literal normalization only; this does not recover the original program or make it safe to run.` 由外層逐字帶進我們的報表（`upstream_status_verbatim` 欄），所以這一步永遠不能被判詞讀成完成。**「它不執行輸入」這句話有兩層**：報表裡 `executed_input: false` 是上游自報、我們只複製並在旁邊標 `executed_input_source` 說明它是抄來的；我們自己的證據有兩層：一層是**靜態查證**（比較硬）—— `narsil/cli.py:104` 的 `inspect` 子命令只 import `.inspection`，整個 `narsil/*.py` 的 import 面裡沒有 subprocess／socket／urllib，也沒有 eval／exec（全樹唯一的『subprocess』字樣是 `pipeline.py:19` 那行說明文字自己），掃描記錄在 `scratch/p690_narsil_import_scan.log`；另一層是 canary（煙霧偵測器，不是防衛）——造一份「被執行就會落檔」的 Lua 源碼走這一棒一次，三個可能的工作目錄事後都沒有那個檔案（`tests/test_auto_decompile.py` 的 `t_the_literal_step_leaves_no_trace_of_having_executed_its_input`；老實講：上游沒有直譯器，所以這一案在構造上不會紅，它的價值在日後有人把執行能力加進來時會紅，本樹沒有做正向對照）。**兩個不同的「抽出多少位元組」以前混成一個**（2026-11-06 三方審查 Q14）：載荷 blob 那一欄現在叫 `payload_blob_bytes`（5ae248 是 72,706 B），這一步留在碟上的全部檔案是另一個數（5ae248 是 396,777 B，含 `normalized.lua` 與 `strings.json`），控制台那行兩個都印、各叫各的名。**不交檔的兩種情形**：上游沒產出 `normalized.lua`，或那份檔案 0 個字串常數＋0 個大 blob（實測：21 B 的明文 → 結束碼 1、不留報表，由 `tests/test_auto_decompile.py` 釘死），後者是刻意接上「rc=0 卻零交付」那條語意。**我們拒絕呼叫** `capture-plan`／`recover`／`demo*`／`unpack`（要人工在沙盒外執行改過的載體，上游自己註明「不是沙盒」），逐條理由在 `NarsilLuraphRecovery\BUNDLED_NOTE.md` |
| `ljd_luajit` | LuaJIT 2.x 位元組碼（`\x1bLJ`）→ 原始碼 | Python 3；`LJD_DIR` 指向 `AzurLaneTools/ljd` 解壓後的 repo 根，或 `--provision ljd` 自動抓。那個 repo 是純函式庫沒有命令列，所以一律透過 `src/ljd_cli.py` 當入口；結果印在 stdout，由 `"stdout": true` 自動收進輸出檔 |
| `psu_deobf` | **PSU Obfuscator 4.0.A** 那台 256 槽 VM → 標準 Lua 5.1 位元組碼，輸出自動接 `unluac_rs` 出源碼（`--check` 那一步不需要 Java） | **不在壓縮檔裡，也不會被自動抓**：上游 `memcpython/PSU-Deobfuscator` 沒有任何授權宣告（2026-10-11 查過整個 repo——沒有 LICENSE 檔，README 與 `package.json` 也沒有宣告），所以不能 vendor、不能進 `provision.json`。要它的話：自己抓官方來源，把整個資料夾放成 `external\PSU-Deobfuscator`（或設 `DEOB_EXTERNAL` 指到它所在處），在裡面跑一次 `npm install`（它用到 `luaparse`），重跑就好。`engines.json` 那一列的 `needs`（`src/cli.js` ＋ `node_modules\luaparse\package.json`）兩個都在才會啟用；缺任何一個時 `--tools` 會說缺的是哪一個，被 `--engine psu_deobf` 點名時也在**暫存任何副本之前**停下並印 `needsNote` 那段話，不會把工具自己的 ENOENT 丟給你。2026-10-11 實測（使用者自己的 93,867 bytes 真檔）：54,620 bytes 位元組碼（上游自己的結算 `handlers=256 unknown=0`、rc=0）→ 本專案隨附的 `unluac_rs` 出 **122,288 bytes 可讀源碼**；同一支檔在沒有這引擎時只有 947 bytes 的行為追蹤。餵它非 PSU 的檔時它自己退出 1 並說 `Input does not contain a PSU payload`，所以不會產出假結果 |

``.luac`／`.luauc`／`.ljbc`／`.bin` 或檔頭帶位元組碼 magic（`\x1bLua`、`\x1bLJ` 加合法版本位元組 1 或 2；Luau 位元組碼**沒有 magic 字串**：第一個位元組就是 BCVersion。判定規則住在 `src/signatures.json` 的 `magic.luau`（Python 與 Node 兩邊都讀同一份）：首個位元組 3～8 直接算數——Lua 源碼不可能以低於 tab（\x09）的位元組開頭；9～16 還要求第二個位元組落在 1～8，因為位元組碼那裡是 proto 數（v3）或型別編碼版本（v4 以上），兩者都 ≥ 1，而「以空白字元開頭的 UTF-16 源碼」那裡剛好是 \x00）的輸入會自動被辨識為位元組碼，依 `detect` 特徵路由到上表其中一個位元組碼引擎；沒有任何引擎啟用時，deob.js 會明確報「未還原」、保留原始位元組，
絕不會把二進位檔丟進 Lua 管線或沙盒執行。

`luac-parser-rs` 隨附在 `decompiler-tools\1-bytecode-decompilers\luac-parser-rs\`，但它是
Rust **函式庫**（只有 `src/lib.rs`，沒有 CLI target），要 cargo 才編得動，所以沒有放進引擎表，
也不宣稱能直接跑（位元組碼反編譯由 `unluac_rs`／`unluac_java`／`unluau_cli` 負責）。
留下來是讓你想自己補一個 CLI 時有原始碼可用。

## 引擎拿到的是暫存副本，不是你的原檔

`{input}` 從來不是你丟進去那個檔案的路徑。執行前 `src/engines.js` 會在輸出檔旁邊複製一份
純 ASCII、一律以 `.lua` 結尾的私用副本（`名稱.engine.lua`），跑完立刻刪除。原因是
好幾個 bundled 工具會沿著「它拿到的路徑」寫檔：Prometheus 的 `pol.py` 會在同目錄產生
`<input>_deobf.lua`，而當它拿到的名字沒有 `.lua` 結尾時，會**直接覆寫輸入檔**；串接的中間檔
（`…out.lua.bc.bin`、`…out.lua.hy0`）也沒有 `.lua` 結尾。所以：

- 你的原檔不可能被外部引擎改到（`tests/engines.test.js` 與 `tests/deobx.test.js` 各有一個
  「會吃掉自己輸入路徑」的假引擎專門驗證這件事）；
- 引擎看到的檔名一律 `.lua`、不含空白與非 ASCII 字（中文檔名會被轉成安全字形）；
- 需要從控制台讀一行命令的引擎（Ironbrew2），若輸出路徑含空白或非 ASCII 會先明確拒絕並說明，
  不會讓它回一句 `Invalid command`。

## 合併版：上面這些環境變數都不用設

`decompiler-tools\` 已經把驗證過的工具放進壓縮檔，`one_click_luraph.bat`（或
`python auto-decompile.py 檔案`）每次執行會掃這個資料夾，**只把真的存在的引擎**寫進
暫存引擎檔（`engines.json` 本檔保持不變）：

| 自動啟用 | 條件 |
|---|---|
| `luaobfuscator_ferib` | Python 3 + `2-deobfuscators\luraph-v14x-v15-deobfuscator\deobfuscate.py`（**只有這條**吃那個檔案；`luraph_v14x_fork` 指向的是同一倉的 `Deobfuscator\deobf\deob.py`，基於上面那欄的理由不自動啟用，#240） |
| `prometheus_v1` | Python 3 + `2-deobfuscators\Prometheus-Deobfuscator\pol.py` |
| `prometheus_v2` | `2-deobfuscators\Prometheus-DeobfuscatorV2\src\deob\cli.lua` **而且**它自己要的 `2-deobfuscators\Prometheus-DeobfuscatorV2\Prometheus\src\prometheus\parser.lua`（wcrddn/Prometheus 解壓到那裡）也在，系統另有 `lua` 或 `luajit`；缺 library 時 `--tools` 會直接點名那個資料夾 |
| `leakd_prom` | `2-deobfuscators\LeakDPrometheusDeobf\restore.js` 在、且找得到 `node`，派工就自己註冊這條（它**不是** `engines.json` 的鍵——那份是使用者自己的註冊表，2026-10-13 這輪沒有動它）。它把 Prometheus 的檔排在 `prometheus_v2` 前面（`tool_order.by_verdict.prometheus`） |
| `prometheus_fixed` | `2-deobfuscators\Prometheus-Deobfuscator-Fixed\bin\pdeobf.js` 在、且找得到 `node` 就註冊；**只供 `--order` 點名，不改預設順序**。`--static-only` 保留這台純靜態讀者 |
| `unluau_cli` | `1-bytecode-decompilers\unluau\win-x64\Unluau.CLI.exe` |
| `moonsec_v3` | `2-deobfuscators\MoonsecDeobfuscator\bin\Release\net9.0\MoonsecDeobfuscator.exe` |
| `ironbrew2` | `2-deobfuscators\IronbrewDeobfuscator\bin\Release\net8.0\IronbrewDeobfuscator.dll` + 系統有 `dotnet`（輸出檔頭會寫它是用控制台那一行驅動的） |
| `luapro_format` | 系統另有 `lua` 或 `luajit`（LuaPro 的原始碼已隨附，缺直譯器時不啟用並說明原因） |
| `unluac_rs` | `1-bytecode-decompilers\unluac-rs\bin\unluac-cli.exe`（本機 cargo 編好隨附） |
| `luau_decompiler_rs` | `1-bytecode-decompilers\\luau-decompiler\\bin\\luau-decompiler.exe`（本機 cargo 編好隨附；2026-10-18 起已實戰：隨附的 v6 位元組碼走完整管線交回 2,326 B 可讀源碼，BCVersion ≥ 10 的成品由派發器封頂） |
| `clua_decompiler` | `1-bytecode-decompilers\LuaDecompiler\bin\cLuaDecompiler.exe`（本機 lazbuild 編好隨附，**AGPL-3.0**） |
| `jte_dec` | `1-bytecode-decompilers\jte_lua_decompiler\bin\jte-lua-decompiler.exe`（本機 cargo 編好隨附，**MIT／Apache-2.0 雙授權**、兩份本文隨附；上游原始碼不進交付，見該目錄 `SOURCE.txt`） |
| `xlua_dec` | `1-bytecode-decompilers\xlua-decompiler\`（上游純 Python 原始碼隨附，MIT；外層 `tools\xlua_decompile.py`）＋`--provision unluac` 的 `unluac.jar`＋系統 `java` |

還需要自行建置／指定的：`luadec`（要把 Lua 5.1 原始碼放進它的 `lua-5.1/` 再 make，這裡還沒編）、
`luraph_v11`（要 devirtualizer jar）、`de4lua`（npm install），以及 `prometheus_v2` 需要的那份 Prometheus 原始碼（授權因素不隨附，請自行解壓到上面點名的資料夾）。

**編譯器這一段是查證過的，不是推測（2026-10-07 實測）**：本機要重建上面那些原生 exe，需要的三套編譯器都已經在這台機器上、而且各自編過一支測試程式跑起來證明可用：
MSVC `cl.exe` 14.51.36231（走 VS Community 18 的 `VC\Auxiliary\Build\vcvars64.bat`，`%ERRORLEVEL%=0`，`cl /W3 t.c` 出來 `t.exe` 執行印 `cl-ok`）、
Free Pascal `fpc.exe` 3.2.2 **x86_64-win64**（`C:\Lazarus\fpc\3.2.2\bin\x86_64-win64`，`fpc -otf.exe t.pas` 編過並印 `fpc-ok`，`fpc -iV` 回報 `3.2.2`）、
w64devkit `gcc` 16.2.0（`%USERPROFILE%\Tools\w64devkit\w64devkit\bin`，不在 PATH 上，要用完整路徑）。
使用者另外核準的兩支安裝程式這次**都真的執行了**，結果如下，不粉飾：`vs_BuildTools.exe`（4,478,032 bytes）與 `fpc-3.2.2.i386-win32.exe`（53,470,080 bytes，版本檔查出來是 Inno Setup 5.5.7）兩者都要寫進 `Program Files`，也就是**需要互動式 UAC 同意**；這個工作階段不是系統管理員（`net session` 失敗），所以靜默參數跑出來的只有退出碼（Inno 那支 `/VERYSILENT` 回 `2`，`/CURRENTUSER` 這種 Inno 6 參數它不認得），**沒有裝成功**。要裝就必須由坐在這台機器前面的人點一次「是」：
`Start-Process "$env:USERPROFILE\Downloads\vs_BuildTools.exe" -Verb RunAs`（FPC 同法）。
同時也要說清楚：**這兩支其實不是現在的阻點**。MSVC 早就在這台機器上（VS Community 18 是 2026-09-09 裝的，比這輪工作早一個月，`vswhere -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64` 找得到它），所以 `vs_BuildTools` 只是多一套重複的 VC 工具；`cLuaDecompiler.exe` 的重建命令是 `lazbuild --build-mode=Release_win64`，用的是 **win64** 那份 FPC，i386-win32 裝了也不會被用到。真正讓 `luadec` 停用的原因不是編譯器，是它的 `lua-5.1/` submodule 原始碼不在 zip 裡。

引擎表裡的路徑寫 `$DEOB_ROOT`／`$DEOB_TOOLS`（指向這個資料夾和 `decompiler-tools\`），
`src/engines.js` 會自動補這兩個預設值，所以雙擊 `START.bat` 不需要先設環境變數。

## 缺工具時自動抓（provision）

上面那幾個「要自己抓」的，現在大部分可以讓主管線代抓。清單在專案根的 `provision.json`，
實作在 `src/provision.js`：

```
node auto_tool_launcher.js --provision              # 抓所有 auto: true 且缺的
node auto_tool_launcher.js --provision ljd unluac   # 只點名這幾項
python auto-decompile.py 檔案.lua                   # 跑檔案時也會自動補齊缺的工具
python auto-decompile.py 檔案.lua --no-provision    # 這一次完全不抓
node auto_tool_launcher.js --tools                  # 只看狀態，不聯網
```

| id | 抓什麼 | 落點 | 需要 |
|---|---|---|---|
| `unluac` | SourceForge 官方專案檔 unluac.jar | `decompiler-tools\_downloaded\unluac\unluac.jar` | Java 8+ |
| `ljd` | `AzurLaneTools/ljd` repo zip（純 Python 函式庫） | `decompiler-tools\_downloaded\ljd\` | Python 3 |
| `prometheus-deps` | `pip install -r` Prometheus 自己的 requirements.txt | 本機 Python 環境 | `auto: false`，要明確點名 |
| `de4lua-deps` | `npm install`（~40MB） | `decompiler-tools\2-deobfuscators\De4Lua\node_modules` | `auto: false`，要明確點名 |

只有「往 `_downloaded\` 放一個檔案」這種事才會 `auto: true`（unluac、ljd）。
會改變電腦環境的 `pip`／`npm` 兩項刻意設成 `auto: false`，只有你明確下
`--provision prometheus-deps` 或 `--provision de4lua-deps` 時才會真的執行。

規則（`tests/provision.test.js` 逐條驗證）：

- 只從**該工具的官方來源**抓，一律 https，host 有白名單；
- 只寫進 `decompiler-tools\_downloaded\`，你原本那套検証過的 bundled 工具**絕不被覆寫**；
- 抓下來先驗 `magic`／`minBytes`／解壓後的 `entryProbe`，不合格就丟掉暫存檔、
  回報 `[!] skipped`，還原照常用本機工具跑完；
- 已存在就不重抓（截斷的會重抓）；需要的執行期（java／python）不在時直接跳過並說明原因；
- 抓完才產生暫存引擎檔，所以**同一輪**就能用上剛抓的工具；
- 整個功能可以關掉：`--no-provision` 或環境變數 `DEOB_PROVISION=0`。

先問「現在這台能用什麼」，不用真的跑檔案：

```
node auto_tool_launcher.js --tools      # 每項 READY / MISSING / will fetch
node auto_tool_launcher.js --preflight  # Node / Python / bundled Luau / 引擎清單
python auto-decompile.py --list         # Python 分派器看到的工具
```

## 自己放的那一格：`external\`（#256）

`--provision` 那一套只抓「往 `decompiler-tools\_downloaded\` 放一個檔案」這種事。有一類工具
不能這樣辦：**上游沒有授權宣告**，所以既不附在壓縮檔裡、也不讓主管線替你抓下來——
目前只有 `psu_deobf`（`memcpython/PSU-Deobfuscator`）是這種。它的規則是：

- 位置：`<本夾>\external\PSU-Deobfuscator`，或把 `DEOB_EXTERNAL` 指到它所在的那一層
  （`src/engines.js`、`auto-decompile.py`、`auto_tool_launcher.js` 三處讀的是**同一個**變數與同一種拼法）；
- 判準：`engines.json` 那一列的 `needs` 清單，不是「資料夾存在」。所以 `--tools` 分得開
  **三種狀態**——沒放／放了但缺 `src/cli.js`／有 cli 但裡面還沒 `npm install`（缺 `luaparse`）；
- 沒齊時：這條**不自動偵測**，被 `--engine` 點名時也在暫存副本之前就停下、印那段
  「要抓哪裡、放成什麼名字、要跑什麼指令」；派工那側照常交付（PSU 的檔仍是行為追蹤 ＋
  `部分還原`），所以放不影響你原本的結果；
- 齊了時：`src/signatures.json::tool_order.by_verdict["shell:psu_obfuscator"]` 自動把它排在
  `unluac_rs`、`main_launcher` 前面，`[引擎]` 那行與 `--list` 讀同一張表；
- 打包那側：`build_zip.py` 對**任何**路徑裡帶 `external` 的檔案一律丟棄，所以這一格就算你放滿
  東西，也不會被混進要交給別人的 zip。

## 用法
```
node deob.js 檔案.lua                      # 依 detect 特徵自動挑引擎（僅限已啟用的）
node deob.js 檔案.lua --engine moonsec_v3   # 強制指定
node deob.js 檔案.lua --engine ironbrew2 --key 你的key   # 需要 key 的引擎，傳入你自己持有的 key
```
`then` 欄位可串接：位元組碼引擎的輸出會自動交給反編譯器，最後產出 `.lua`。
串接裡「剝殼那一步成功、反編譯那一步失敗」時，剝好的位元組碼不會被當垃圾刪掉，會保留成
`輸出.引擎名.luac` 並在記錄裡說明（這樣你換別的反編譯器還能接著用這份成果）。
外部引擎的輸出檔頭會註明「外部引擎，輸出未驗證」。

注意：Luraph **v15** 腳本不會走這張表，仍由內建的 v15 引擎處理（除非你用 `--engine` 強制）。

## 一鍵使用（BAT）
把 `luraph_deob.bat` 放在專案資料夾（和 `deob.js`、`deobx.js` 同一層），然後把檔案或資料夾拖到它上面。
每個檔案會輸出到原檔旁邊的 `deob_output\`：`名稱.out.lua`（結果）和 `名稱.log.txt`（完整記錄）。
結束時顯示總結，並在有問題時印出記錄檔最後 30 行。結束代碼：0 完全還原、3 部分還原、1 失敗、2 輸入或環境錯誤。
常用選項（可加在拖曳的命令後面，或在 cmd 裡執行 `node deobx.js 檔案.lua ...`）：`--debug`（保留中間檔）、`--engine 名稱`、`--key 你的key`、`--lang en`。

Luraph v14 的腳本會先查這張引擎表（`luraph_v14x_fork` 啟用時優先使用），沒有符合的才退回內建的實驗性 v14 流程。

## 兩個方案（自動切換）
- **方案 1：已知混淆器。** 偵測到 Luraph v14/v15、檔頭有明確品牌、或結構符合某個內建靜態解碼器時，使用增強版引擎。目前內建靜態解碼器：`zero_obf`（ZERO Obfuscator v2.0 這一類：RC4 字串池、表達式小型 VM、垃圾條件）。
- **方案 2：沒有對應引擎時。** bat 視窗會分成兩條訊息寫清楚是哪一種：檔頭讀得出品牌（例如 `MoonVeil v2.0.23`）時說「品牌已辨識，但本工具沒有它的專屬引擎或靜態解碼器：改用行為追蹤」，讀不出品牌時才說「未知混淆器」；兩者都會列出自動辨識到的保護特徵（RC4 字串池、位元組表、反除錯計時、垃圾算式、`0b10/0b11` 函式庫重綁階梯、`in ipairs({{1,N}…})do while i[1]<i[2]do` 常數陣洗牌迴圈……）。特徵符合已知解碼器的形狀就直接靜態還原（不執行腳本），否則才退回沙盒行為追蹤。
- 靜態還原的輸出一律標為 **PARTIALLY_RESOLVED**，因為混淆器自己的執行環境仍留在檔案開頭，且輸出沒有被執行驗證。
- 想讓方案 2 認得新的混淆器：品牌名進 `src/signatures.json` 的 `signatures`（派工與 `src/detect.js` 共用這張表），品牌檔頭與特徵進 `src/fingerprint.js`（`BRANDS` / `features()`），對應的解碼器進 `src/static.js`。
- **Prometheus 沒開 Watermark 步驟時沒有檔頭**，所以它曾經在兩邊都是「什麼都沒偵測到」，桌上那批上游輸出全部只跑通用管線。現在 `src/signatures.json` 的 prometheus 多了一條 `token` 規則，認的是它自己印進檔案的常數陣洗牌迴圈（不是任何關鍵字）：實測 2026-10-06，87 份無檔頭的上游真檔有 55 份自帶這個迴圈，一律改成先跑 `prometheus_v2`（**2026-10-13 起第一站是 `leakd_prom`**，見下面兩條）；對照組是本專案 2,731 個腳本／文字檔與另外十個附件的 98 份樣本，0 個自帶，所以不會把別人誤標成 Prometheus。剩下 30 份（關掉常數陣步驟的）仍然不具名、仍走通用管線——規則只說「這個形狀在」，不說「這個形狀不在就不是 Prometheus」。Node 那側沒有啟用的 Prometheus 引擎（`engines.json` 兩條都是 `enabled: false`，那是使用者自己的註冊表，本工具不改它），所以 `偵測:` 仍寫行為追蹤，但特徵清單會把這個迴圈算出來（`shuffled_lookup_tables`），兩條訊息各說各的證據，不互相覆蓋。
- **2026-10-13 把這條 `token` 規則放大，因為實測它在真檔上根本沒作用**：上面那 55 份自帶的形狀是**純整數索引**（`{{1,7}…}do while i[1]<i[2]do`），而 Prometheus 的 `Numbers To Expressions` 步驟會把同一個迴圈的索引改寫成算術——本機用隨附的混淆器生成的 Medium／Strong 檔，碟面上寫的是 `in ipairs({{970302+-970301;…})do while w[-316585-(-316586)]<w[23585+-23583]do`，舊規則要求索引是 `\w+`，在這些檔上 0 命中。那時的派工還把它們標成 prometheus，靠的是我們自己 `auto-obfuscate.py` 寫進去的 `-- Protection: Prometheus` 檔頭，**不是**這條迴圈；換言之 2026-10-06 那個「55/87」是舊規則的覆蓋率，不是這條規則現在還做得到。改後的規則（`in ipairs\(\{\{.{0,400}?\}+\)do while \w+\[[^\]]{1,60}\]<\w+\[[^\]]{1,60}\]do`）兩個引擎都吃同一份字串：`[^\]]` 在 JSON 裡是 `[^\\]]`，而 `[^]]` 只有 Python 認得（JS 把它讀成一個已關閉的空字元集），這是寫錯一次、被 `p601_prom_token_measure.py` 的 JS 那一輪當場量出來的（同一支探測、同一份字串，兩個引擎答案不一樣）。**假陽性掃描（規則 F）**：四個候選寫法在同一批語料上對照，採用的這條掃 **6,877 個檔案、59 比對命中，而 59 比全部是我們自己用隨附混淆器產生的 Prometheus 產物**；`decompiler-tools/` 0、專案的 `sample/` 0、安裝副本 0、使用者自己的解壓夾 0（`scratch/p601_prom_token_measure.py` → `scratch/p601_prom_token_measure.log`）。釘選它的測試是 `tests/test_signatures.py::t_a_banner_less_prometheus_file_is_named_by_its_generator_shape`：除了算術索引要命中，它還反向釘住「同樣的表、把 `do while … do` 拿掉就不算」與「超出 `token_bytes` 窗口就不算」，所以這條不會退化成「看到兩個表格就叫 Prometheus」。
- **2026-10-13 起 Prometheus 的第一站是 `leakd_prom`**：`tool_order.by_verdict.prometheus = ["leakd_prom", "prometheus_v2", "main_launcher", "prometheus"]`（`src/signatures.json`，只動這張表；`engines.json` 一個字都沒改）。它是隨附的**靜態**去虛擬化器（上面引擎表 `leakd_prom` 那列），只在**上游自己回報沒有未解出的區塊**時才交檔，被它拒絕的（實測兩支 Strong：33,478／48,736 bytes）不寫任何檔案，`prometheus_v2` 拿到的仍是原檔——所以下面那條 240 秒的取捨現在排在**第二站**，只有第一站拒掉之後才開始等。派工現在對一支無檔頭 Prometheus 檔印出的計畫行是 `[計畫] 依序嘗試 : leakd_prom -> prometheus_v2 -> main_launcher -> prometheus`，這行由 `tests/test_auto_decompile.py::t_a_generated_prometheus_file_runs_through_the_dispatcher_and_returns_source` 用真實入口（`--dry-run`）釘住，同一案也跑完 `--order leakd_prom` 的實交付並比對位元組數與內容。
- **這條規則的代價（2026-10-06 實測，2026-10-07 把上限收緊）**：拿一支 3,178 bytes 的真檔（無檔頭、帶洗牌迴圈）跑出貨碼，派工從原本的「只跑主管線、5 秒交付」變成 `prometheus_v2 -> main_launcher -> prometheus` 三步。第一站的上游引擎在 22 KB 的真檔上 1 秒就出 28,845 bytes 的結果，但在 3 KB 的檔上會把自己跑進記憶體迴圈（超過 2.9 GB）永遠跑不完——所以這段等待是「砍掉 hang」而不是「等工作」，上限因此從當初登記的 900 秒改成實測出來的 **240 秒**（拖檔的使用者最多等 4 分鐘，不是 15 分鐘；這條上限由 `tests/test_auto_decompile.py::t_prometheus_v2_budget_is_the_measured_one` 釘住）。交付內容沒有變差：比較分數（`result_score`：殘留簽名數 → 我們自己的還原狀態）讓主管線那份 `real27.out.lua`（`PARTIALLY_RESOLVED`、0 條殘留）繼續贏過 `pol.py` 那份 1 MB 的 `PHASE_BOUNDARY` 標記檔（外部工具沒有我們的檔頭，排名較低），放到桌面的還是原來那一份。不想要這段等待就自己指定順序，不用改程式：`--order main_launcher` 或設 `DEOB_ORDER=main_launcher`（要連 v1 的常數陣重建也要就 `main_launcher,prometheus`）；直接改 `src/signatures.json` 的 `tool_order.by_verdict.prometheus` 也一樣有效。
- **MoonVeil 2.0.26（2026-10-31 起這一型有靜態引擎了：`MoonveilProfileToolkit`）**：派工的路由現在是
  `moonveil_profile -> luauvmp_analyse -> moonveil_deobf -> main_launcher`。`src/signatures.json` 為此多一
  條只有 `banner` 的品牌列 `moonveil_2_0_26`（`generated using MoonVeil 2\.0\.26`），排在既有的 `moonveil`
  那一列**前面**——這個引擎的橫幅比上一條那行窄，而偵測器保留全部命中、按表的順序交棒，所以
  一支 2.0.26 的檔同時被認成兩個品牌、拿到的是「新的在前、舊的照樣在後面」那一串棒次。
  實測（它隨附的 83,078 B 真殼 `samples/rideafish-input.obfuscated.lua`，sha256 `f235e384…`；
  2026-10-31 在本樹重跑，下面這些數字都以重跑為準）：引擎那一層自己 11.6–11.9 秒、寫出
  **58,924 B／2,044 行**源碼，**我們自己跑三次逐位元組相同**（sha256 `c0d1c499…`，
  `scratch/p685_engine_thrice.log`）- 這半句不再是抄上游的；外層 `tools/moonveil_profile.py`
  另加 1,140 B／5 行的說明檔頭，交回鏈子的是 **60,064 B／2,049 行**（跑兩次同 md5
  `da5f69517d234b63…`，`scratch/p685_lift_twice.log`；那個位元組數是不動點迭代到「自報＝碟上
  實際寬度」為止的）。**末端另計**：走完整條棒次、真正交到使用者那支
  （`rideafish-input.obfuscated_moonveil_profile.out.lua`）2026-11-01 在本樹重測是
  **49,323 B／2,128 行**、判詞 PARTIALLY_RESOLVED、md5 `abcee826a890`
  （`scratch/p686_doc_numbers.log`）。60,064 B 是外層那一棒交給派工的**中段**，49,323 B 是主管線
  重新排版之後交到桌上的**末端**——p685 那輪三份文檔只寫了中段，報告就把中段讀成交付；這一輪起
  「末端」是必填欄位，由 `scratch/p686_doc_numbers.py` 每輪對交付樹重量，少寫就直接 DRIFT。
  引擎自報 929 個常數離線解出、21 個函式結構化、187 個分派狀態交代到、
  59 個解碼器匯出、4,648,101 步純直譯，`payload_executed=false`（**不執行輸入**：那是一部有步數
  上限的靜態 AST 直譯，解析器是隨附的 `luaparse`，跑在 PATH 上的 Node.js）。上游另外宣稱它與同
  commit 裡那支 `auto_recovered.lua` 逐位元組相同——那支檔不在本樹，所以這半句照實標成**它的**
  記錄、我們沒有重現。兩件事合起來的結論：交的是引擎算的東西、不是人工重建的答案卡。
  **上限講三遍不為過**：① 它只認它分析過的那一型（profile `moonveil-2.0.26-table-dispatch-v1`），以外的檔
  它自己回 `unsupported`、結束碼 2、不寫檔——實測本專案那支 1.4.5 樣本 `raw-3.txt` 0.4 秒被拒，1.4.5 那一棒
  交回的 49,246 B 一個位元組都沒變；② 它的狀態名自己叫 `recovered_unverified`，沒有等價性證明器，
  `--require-verified` 在它手上永遠不交檔，所以派工標 `unproven_lift`、交付檔自報**部分還原**，後面的步驟
  不準蓋「完全還原」（#285/#288/#295 那一型）；③ 需要 Node.js 18+，本機沒有時我們那一層直接拒絕、不交檔，
  不會拿「解一半」冒充成果。
  **位置差異要記一筆**：上游把這支真殼放在 `research/rideafish/input.obfuscated.lua`，我們放成
  `samples/rideafish-input.obfuscated.lua`——**換的是位置，不是位元組**。本專案的偽陽性量測用目錄名辨認
  隨附樣本，`samples/` 在跳過名單裡、`research/` 不在；這一檔是**真的被保護的腳本**，偵測器照理要認得它，
  留在 `research/` 會把「偵測正確」記成一筆偽陽性（理由也寫在該目錄 `SOURCE.txt`）。
  新那條橫幅行的偽陽性量測（2026-10-31 在同一棵樹上重掃，`scratch/p685_doc_numbers.log`）：
  本樹 4,144 支 `.lua`／`.luau`／`.txt`／`.md`／`.json`／`.js`／`.py`（≤2 MB）命中 **2 支**——
  那支真殼本身，加上我們自己的 `decompiler-tools/README.md`（它逐字引用了那條橫幅）。文件裡
  出現保護器的名字不是殼，但這一筆照實列出來、不寫成 1 支；把我們交回的還原檔再掃一次仍是
  **0 命中**。
- **MoonVeil（例：使用者那支 `美團混淆.lua`，2.0.23）能做到哪裡**：品牌與特徵認得、行為追蹤會把 VM 跑過的部分還原成可讀的 Roblox 原始碼（實測 2026-10-06：126,098 bytes 的兩行載體，輸出檔 8,286 bytes／195 行，其中 7 行是我們加的檔頭；內容已經跑到 Key 驗證按鈕那段，執行最後停在一個迴圈、被記錄為 `stopped in an endless loop`，所以迴圈之後的程式碼從未跑到）。完整的 devirt **做不到的真正原因**（2026-10-09 在真實載體上重新量測，並更正此處先前「密鑰由真實 `game` 屬性推導、需要 Roblox 執行環境」的錯誤說法）：① 這個載體的 VM 常數池密鑰是**純檔案內 `bit32`／算術**（`K=b-(c&0x7a0f)`、`J=(b&0x731b)/(c&0x908c)`、`L=b+c`、`I=g(kA,kB)`），原始檔對 `game`／`GetService`／`tick`／`PlaceId`／`UserId` 的引用在密鑰推導區**一個都沒有**，PoC 也已用 `string`／`bit32` 離線解出 24/24 個 slot，**不需要 Roblox**；② 真正的障礙是它是一個**位元組碼 VM**——載體把 payload 存成 13,579 字元的 base-N  blob，解碼後是 13,255 bytes 位元組碼（`loadstring` 出現 0 次，`z` 只做直譯不編譯），而本專案那支 vendored `luau-vmp-deobf` **無法**對 2.0.23 做靜態 devirt（實測 `inspect`→0 個分派迴圈／`UNRESOLVED: bytecode reader loop`；`deobf`±`moonveil-1.4.5.json` profile→`no base64 payload found`；該工具要的是舊版 base64+LZSS 容器與 byte/word/varint 讀取迴圈，2.0.23 兩者皆無）；③ payload 那段行為另外卡在**作者伺服端的授權金鑰**（`HttpGet(…/Key.json)`），那是檔案裡沒有的授權密祕，不造假、不繞過。因此對 MoonVeil 採取「能命名、能離線解常數池、能追蹤跑過的部分，但不能還原整段被 gate 住的 payload」的誠實狀態。上一版曾宣稱的 `moonveilvro` 抓取器錨在 `local de = (function(Xc, wf)` 字串、這版載體沒有那串字所以不能用，依然成立。

## 品牌靜態引擎：樣本查證（2026-10-07）

`src/signatures.json` 認得的品牌，派工時會把該品牌的專屬引擎排在主管線前面
（`tool_order.by_verdict`）。這一段記錄**每一台有沒有樣本檔可實測**，以及實測出來的結果——
沒有樣本就只說沒有樣本，不宣稱能力。

| 品牌 | 樣本檔 | 2026-10-07 實測 |
|---|---|---|
| **Ironveil v1** | 有：上游隨附 `2-deobfuscators\IronveilDeobfuscatorV1\Samples\obf.lua`（123,142 bytes）與它自己的期望輸出 `deobfuscated.lua`（16,768 bytes） | 派工 `[計畫] 依序嘗試 : ironveil -> main_launcher`，第 1 步（引擎自己報 125 ms）出一份與上游期望檔**逐字相同**（同 md5）的源碼，重新偵測 0 條簽名，第 2 步主管線對這份乾淨源碼報「完全還原」，整輪 RC=0。守門測試 `tests/test_auto_decompile.py::t_the_vendored_ironveil_sample_restores_through_our_entry_point`（逐字比對，不是比大小） |
| **Ironveil v1（#285 的未決面 → #288 已接線並審計，2026-10-14）** | 2026-10-13 複測同一條鏈（`scratch/p609_promotion_measure.py` → `scratch/p609_promotion_measure.log`、`scratch/p611_card_check.py` → `scratch/p611_card_check.log`）；2026-10-14 用同一條鏈量封頂**之後**的結果（`scratch/p617_ironveil_cases.py`，由 `scratch/p618_audit288.py` 派工，全輸出在 `scratch/p618_audit288.log`） | **這一列現在自己封頂在「部分還原」**，理由就是左邊那半句：lift 與上游期望檔逐位元組相同（md5 `858e71b6ebc7909e9549c3445ec78375`）是**它那支樣本**的事實，沒有任何閘門能在使用者丟進來的其他 ironveil 檔案上重複「完全還原」，而它跟 `leakd_prom` 吃的是同一條 promotion 路（第 1 步的檔案直接交第 2 步）。接線走的是 `leakd_prom` 那套同一條機制：`auto-decompile.py` 該列的 `unproven_lift` 旗標 → 環境變數 `DEOB_LIFT_UNPROVEN` → `deob.js` 的 `liftCapStatus`，`--list` 的標籤同時寫明「它只能對自己隨附的那支樣本證明結果，證明不了交回的是全部」，讓拖檔的使用者在跑之前就看到這件事。代價照講：**所有** ironveil 交付從此是「部分還原」，包含隨附樣本那一個（實測交付標頭 `-- Devirtualization status: PARTIALLY_RESOLVED`）。四道接線各有拆衛審計（`scratch/p618_audit288.py` → `p618_audit288.log`：**4 RED / 0 BAD**；依序拆表格旗標、呼叫點、`--list` 文案、`deob.js` 那行 pass-through 封頂，每拆一道就有具名守門測試變紅，跑完逐位元組還原並複查 md5） |
| **Clyde** | **沒有**：上游 repo 與附件都沒附樣本，本機也沒有任何 Clyde 產物 | 只驗證到它「拿到不是 Clyde 的檔時正經地回非零、不硬寫輸出」。引擎已隨附、已由 `--list` 與 `brand` 路由接上，但**沒有樣本就不能宣稱解得開 Clyde**。公開處有一個 `sfr-development/Lua-Obfuscator-Clyde-Protection`（自稱 Luau VM 混淆器），但沒人保證它產出的 VM 就是這台號稱支援的 `Clyde V2-V6`，所以**不能拿它的輸出當品牌樣本**；要這條宣告請丟一支真 Clyde 檔進來 |
| **LeakD LuaObfuscator** | **沒有**（上游 README 自己寫 `Whole thing is vibe coded`，也沒附樣本） | 同 Clyde：接線完成，能力未實測 |
| **MoonSec V3** | **沒有**（MoonSec 是加殼方自己的工具，公開處找不到它的產物樣本） | 已在本機 `dotnet build -c Release` **重建成功**（0 errors，`MoonsecDeobfuscator.dll` 198,144 bytes，zip 裡那支 exe 就是這份），使用方式正常；拿純 Lua 5.1 位元組碼餵它，它先噴 ANTLR `token recognition error`、再在 `AstWalker.Visit` 拋 `NullReferenceException` 且不產檔——那是它對「不是 MoonSec 的檔」的行為，不是我們的還原成果。等一支真 MoonSec 樣本才能報數字 |

量這條的時候順手抓到並修掉一個**派工層的路徑 bug**（跟品牌無關；`ferib_deobf`（舊名
`luraph_fork`，#240 才改成讀得懂的名字）、`moonsec`、
`prometheus`、`prometheus_v2`、`hercules_deobf`、`clyde`、`ironveil`、`leakd_luaobf`
這 8 台都在自己的資料夾裡啟動，所以 8 台都受這條影響）：
每個子程序都在**它自己的工具資料夾**裡啟動（`Tool.cwd`），所以使用者打相對路徑的
`--out`（例如手打 `python auto-decompile.py 檔案.lua --out iv`）會被工具拿自己去解——`index.js` 在
`deobfuscator\` 底下開 `iv\obf_ironveil.lua`，回 `ENOENT ... exit=1`，於是第 1 步整個被丟掉，
一個本來 125 ms 就能逐字還原的檔看起來像「這台不會解」。隨附的 BAT 與選單從不傳 `--out`
（一律用絕對的 `output\`），所以雙擊的使用者並不會踩到這一條；會踩到的是手打相對路徑的人，
而這條現在也不會再踩。`Tool.expand()` 一定把
`{input}`／`{output}` 先轉成絕對路徑（用 `os.path.abspath`，不用 `resolve()`，因為那會去動
OneDrive 桌面的接點路徑）。守門：`t_a_tool_with_its_own_cwd_is_given_absolute_paths`
（把 abspath 那行拆掉就會紅，已證過）。
## 2026-10-09 那一輪抓到的三台新引擎

上一節講的是「品牌引擎有沒有樣本可實測」。這一站是 **#195 抓進來、#196 查證**的三台：
`XHiderDeobfuscator`、`GoofyscatorDeobfuscator`（兩台反混淆器）與 `Obscura`（第六台混淆器，
選單 `[11]`）。這一節只記**量得出來的事**，以及每一台**能不能進自動派工**。

三台的來源都是 2026-10-09 以唯讀 `git clone` 取的上游倉庫，授權紀錄在
`THIRD_PARTY_LICENSES.md`（XHider 與 Goofyscator 同屬 `memcpython/lua-deobfuscators`，commit
`d14f8520a8191a71f0049ea6af82da252d8a7c08`，倉庫根 `LICENSE` 是 MIT，md5 `8870270314303cf6ba557f85a612df11`，
兩個目錄各放一份逐位元組副本；Obscura 來自 `vo3pal/obscura`，commit `742770554151d82c6a12ae6e24a0e47471bc467c`，
同樣是 MIT）。三個目錄都自帶 `SOURCE.txt` 寫明出處、commit、以及「我們改了哪些」。

| 引擎 | 隨附的是什麼 | 2026-10-09 實測 | 自動派工 |
|---|---|---|---|
| **XHider**（`2-deobfuscators/XHiderDeobfuscator`） | 上游 `xhider/src/` 的**來源 7 個檔案**（6 個 `.cs` ＋ 1 個 `.csproj`），與該 commit **逐位元組比對 0 處不同**（2026-10-09 拿留存的下載副本重比對過）；我們只加 `LICENSE` 與 `SOURCE.txt`。`bin/Release/net8.0/` 是**本機 `dotnet build -c Release` 的成品**，不是上游提交的 bin/（上游也提交 bin/ 與 obj/，但我們無法稽核自己沒編出來的位元組，所以 `obj/` 與內含本機絕對路徑的 `*.pdb` 一律沒打包） | 全靜態：正則拆 `[[XHD:...]]` 容器＋一張 opcode handler 表，**程式裡沒有任何直譯器**。結束碼是它的輸出契約：`0`＝每個 handler 都分類了、`3`＝檔已寫出但仍有未分類指令、`1`＝不是 XHider 的檔、`2`＝參數不對。非 XHider 輸入實測 rc=1 且不輸出任何檔 | **在** `discover_tools()` 清單裡（`--list` 會列 `[OK] xhider`），而且 `src/signatures.json` 的 `xhider` 列是一條 `token` 形狀規則（`[[XHD:` 那個容器標記），`tool_order.by_verdict.xhider = ["xhider", "main_launcher"]`，所以認得那個形狀的檔會被**先派它**、再退回主管線；同時它也出現在 `unknown_shell` 那一層，所以就算只唸到殼名也會印 `shell:xhider`（測試：`tests/test_auto_decompile.py` 那條 `assert "shell:xhider" in probe(...)`）。Node 那側 `engines.json` 的 xhider 是 `enabled: false`＋`detect: []`，`deobx.js` 不會自己挑它，要 `--engine xhider` 點名。**但這一條派工路徑至今沒有真檔走過**：2026-10-09 自己寫了一條形狀對的假容器（`[[XHD:...]]`）餵進真實入口 `python auto-decompile.py`，量到 `[計畫] 依序嘗試 : xhider -> main_launcher（共 2 步）` → 第 1 步 0 秒 `exit=1 This file hasnt been obfuscated using Xhider`、不在輸入旁邊留任何檔（輸入位元組沒被動過，產出只落在 `--out` 那側）→ 第 2 步主管線照常交付。所以**接線與退回是實測過的**；手上沒有 XHider 產物當答案卡，沒實測的是「它真的解得開 XHider」，這裡就不宣稱 |
| **Goofyscator V10**（`2-deobfuscators/GoofyscatorDeobfuscator`） | Node ESM、**零 npm 相依**（`package.json` 沒列任何套件），113 個檔案逐位元組相同，**本專案沒改任何一個 .js**；只加了 `SOURCE.txt` 與 `LICENSE` 副本 | 上游做的是靜態 data-flow＋結構化還原，**但它會執行你的輸入**：`src/runtime/probe.js` 用 `spawnSync` 找本機 `lua5.4`／`lua5.3`／`lua`／`texlua`（或 `$LUA`），把輸入真的跑起來擷取 VM 狀態（`probe.js:352`）。那**不在本專案的沙盒（Job Object 記憶體上限）裡**。非 Goofyscator 輸入在 parse 階段就 rc=1（`goofy-deobf: [parse] Not a Goofyscator table wrapper`）且不輸出；2026-10-09 拿純 `print(1)` 走真實入口 `node deobx.js 檔 --engine goofy` 重測，看到的正是這一行，然後主管線照常退回內建路徑交付 | **不在** `discover_tools()` 清單裡（`--list` 不會列它），`enabled: false`＋`detect: []`，只能由使用者自己 `--engine goofy` 點名，而且請只用在自己有權執行的檔上。`auto-decompile.py:1084` 那段註解就是這條界線本身：**一台引擎要進自動清單，條件是它不執行輸入**；Goofyscator 沒過這一條，所以它是「選擇性啟用」而不是「已整合」 |
| **Obscura**（`3-obfuscators/Obscura`，選單 `[11]` 第六台） | 上游純標準函式庫的 Python 混淆器（動 Luau 原始碼層），**照原文隨附、一個 .py 都沒改**；加的是我們自己寫的 `driver.py`＋`SOURCE.txt`，因為上游唯一的入口是 `click` 命令列而 `click` 沒安裝 | 四級都跑得動，差疊是上游自己的設定檔（1 minimal＝改名＋字串加密＋數字運算式，2 lightweight＝改名＋字串加密，3 standard＝再加控制流平坦化＋不透明謂詞＋死碼，4 maximum＝再加陣元間接取用＋anti-tamper）。上游還有第五級 `paranoid`（真的把主體塞進它自己的 register VM），**這裡刻意沒開放**：它的產物沒經過我們的解析與同價閘門，而選單 `[11]` 只列實際跑過的等級。它的產物**自己在開頭就寫名字**（`-- Obscura [16 位 hex]`），所以 `auto-obfuscate.py` 給它的 `marker` 是 `None`（不再加我們的辨識行），而 `src/signatures.json` 的 `obscura` 是一條 **`banner`** 規則認那行 | 方向相反：這是**混淆器**，所以它不進還原那側的工具清單。餵回反編譯那側會被簽名表**認得出品牌**，但本資料夾沒有剝得動這一殼的引擎——這條路徑的交付語意正是 **#198**（見 `Documentation/自動化腳本說明.md` 5 節）：以前會被直通路線報成「沒有偵測到任何保護」＋`FULLY_RESOLVED`，現在交回的是**你自己的位元組＋UNRESOLVED 檔頭＋一句「本檔被簽名表列為 obscura」**，派工也不會把這種檔當還原結果放上桌面 |

## 這一輪**沒有**宣稱的事

- 沒有 XHider 真檔、也沒有 Goofyscator 真檔當答案卡，所以這兩台的「解得開自己的品牌」**不宣稱**，
  只宣稱量到的那兩件：來源逐位元組相同（XHider 的 bin/ 是自己編的）、以及拿到不屬於自己的輸入時
  正經地回非零且不輸出。要那條宣告就得丟一支真的 XHider／Goofyscator 檔進來。
- `src/signatures.json` 裡**沒有** `goofyscator` 那列：它的產物形狀我們沒有樣本可讀，寫一條
  「看起來像」的規則就會變成 #167 那一類會在普通碼上開火的規則，所以寧可沒有。
- Goofyscator 的沙盒問題**沒有**被「修掉」：它 spawn 的直譯器在我們的 Job Object 之外，這一版
  的做法是**讓它只能被點名**，而不是假裝它能被管住。真要把那台做到能自動派工，得先讓它的 probe
  走我們自己的沙盒（那代表改上游程式碼，與「一個 .js 都沒動」的隨附宣告二選一）。
- Obscura 四級的 `[實測]` 是**同一台混淆器對上自己**的下限：本資料夾沒有它的引擎，所以還原那側
  只能如實回報「簽名還在」。`--list` 每一級那行前面印的是量到的判定詞（四級都是 `PARTIAL`），
  括號裡是 `[同價]` 的 stdout 位元組數（1、2、3 級：25 bytes 逐字相同），以及 4 級那個 Roblox 專屬
  反監視前奏（`typeof(game)`／`game:GetService("RunService")`）為什麼會讓 `[同價]` 報「檔在同一個執行器下跑不起來」——
  那是上游 4 級的行為，我們只把它講出來，檔案仍照交付、解析閘門仍過。
  **產物大小不在這裡當證據**：Obscura 的改名與金鑰每輪隨機，同一支 119 bytes 樣本兩輪的 1 級分別是
  2,081 與 2,047 bytes（2 級 1,340／1,423、3 級 3,219／3,548、4 級 4,933／4,922），所以 `--list` 與
  這一節都只寫可重現的數字。

## 2026-10-11 那一輪：luau.site 的候選清單，以及為什麼只有一支進產品

使用者指定 `luau.site` 的 Luraph 那一頁「任何連結都可以下載並使用」。這一輪把該站時間線上
**我們還沒帶的候選**逐支量過才決定，三個問題都用腳本回答（唯讀；上游客貨只落在 `scratch\`，
沒有進任何交付）：

| 候選 | 量到的事實 | 結論 |
|---|---|---|
| Luau 位元組碼反編譯器那組（`Kiet1308/Tovek` MIT、`shrimp-nz/medal` MIT 且已 archived、C# 的 unluau） | `scratch/p406_luau_bytecode.py`（2026-10-11 複測 log `scratch/p414_p406_rerun.log`）掃本專案 2,963 支、使用者桌面 141 支、安裝複本 `input_downloads` 94 支、`scratch/p403` 13 支：**Luau 位元組碼 0 支**（只有 `luac-parser-rs` 自附的 2 支 LuaJIT 測試檔與 `luadec\test-compiled` 那 49 支標準 Lua 測試檔；使用者的檔案全是源碼） | 這座語料上**沒有輸入可讀** → 不抓、不進 zip；`provision.json` 這一輪一個字都沒改。**此行前提已在 2026-10-18 推翻**：那個掃描找的是 `\0luau` 字串，而 Luau 的 `.luac` 檔頭只有一個 BCVersion 位元組、格式裡不存在那個字串，所以「0 支」是規則錯，不是語料沒有。改成正確規則後重掃（`p671_user_scan.py`、歸因 `p671_user_scan_attribute.py`）：同一批根目錄 67,194 支裡命中 807 支，但它們全部落在工具自附的測試位元組碼（隨附 58 支）與工作區這一輪自己的樣本，**使用者自己寫的腳本被改名的支數＝ 0、讀起來像可讀文字的命中＝ 0**，所以「使用者的檔案全是源碼」這半句仍然成立。這一輪**不重述「不抓」的結論**：碟上已有的 unluau 與 luau-decompiler 現在都真的拿到輸入並解出可讀源碼，抓第三支有沒有增量還沒有量過，需要重新測量才能決定 |
| `luau-vmp-deobf` #39 那支 5 行的 v15 分類器（`luauvmp/luraph_family.py`） | `scratch/p408_v15_family_parity.py`（複測 log `scratch/p415_p408_rerun.log`）對使用者 155 支源碼**同時問兩邊**：upstream 說 v15 的 12 支，我們的 `src/detect.js` 路由到 Luraph 的 24 支、其中標籤寫 v15 的**也是那 12 支**，`GAP（上游說 v15、我們不派 Luraph）: 0` | 合併它對這位使用者**一支都不會多解** → 不併 |
| 同輪的 `luraph_constant_facts.py`（照外部 `facts.json` 重放常數） | 該模組設計上就要求事實檔帶**這一支**捕獲 IR 的 SHA-256、且原 cell 逐位元組相符（實測三個檢查都在場），所以**跨樣本的事實檔依設計會被拒絕**；而在整個上游 release 裡會**寫出**那種 `facts.json` 的檔案只有 1 支——它自己的測試 fixture `tests\test_luraph_constant_facts.py`（上游 `docs\observed-constants.md` 自己寫：沒有 v15 的捕獲後端、需要 sample-local 的捕獲產出器） | 要餵它就得自己捕，而「自己捕＋記錄運算元」正是內建沙盒**每支檔已經在做**的事 → 不搬 |
| 上游 `caomod2077/Deobfuscator-Luraph-V15`（我們隨附那支的原始 repo，MIT） | `scratch/p419_full_diff.py`（2026-10-11）逐檔比對，**先把行尾假貨排除**：真差異 **20** 支、**32** 支逐位元組相同。上游獨有 **188 行**（碼檔 **148** 行：`deob.js` 45、`core/obfuscators/luraph_v15/vmmap.py` 28、`core/names.py` 15、`src/detect.js` 14、`src/devirt_bridge.py` 12、其餘 ≤11），我們獨有 **2,538 行**；那 148 行**逐行查過**在我們這裡都有一個更寬的版本（`deob.js:30` 多接位元組碼副檔名、`deob.js:478-482` 與 `495-499` 那五個參數多做範圍檢查與 `args._explicit`、`vmmap.py:196` 也認 `AstStatRepeat` 且 `handler_map` 的 `max_op` 不再寫死 256、`core/names.py` 那 15 行正是 #251 移掉的「自己 spawn `luau-ast`」複製品）。上游有而我們**沒有**的檔案只有 **6** 支：5 張捐款圖＋`fetch.js` | 可採用＝0（我們的 fork 是嚴格超集）。`fetch.js` 不接是**決定不是遺漏**：它的 `USER_AGENTS` 輪替表是 `Roblox/WinInet`／`okhttp/3.10.0`／`ExploitExecutor`／`Synapse`／`Krnl`，也就是靠扮執行器抓檔，而我們的抓檔只有一條固定誠實 GET（UA `LuaRestore/1.5 (local script deobfuscation tool)`） |
| `HamieXD/luast-deobfuscator`（MIT，目標 `luast "1.0.1"`） | 它對**自己 repo 的樣本**交回 `entries=21 strings=21`，對本專案語料交回 `entries=1 functions=0 strings=0`（4 支實跑 log `scratch/p419/log_*.txt`、輸出 `scratch/p419/luast_out_*`）；而 `deobfuscate_pipeline()`（`luast_deob.py:862-895`）只寫分析用的 TSV／JSON、**從不寫輸出檔**，`cmd_deobfuscate()` 卻照樣印 `Deobfuscated script successfully written to: <path>` 再 `return 0`（`find` 確認那條路徑不存在）。品牌那側：`Luast` 字首字尾、`Taro Hub`、`WindUI`、`b4_inv` 掃本專案＋使用者桌面＋安裝複本得 **0 支檔**（`grep -i luast` 那 26 比是 LuaXen 內部的 `LuaState`） | 結束碼 0 但**沒有交付物**，與 #141／#143 在我們自己程式裡修掉的缺陷同型 → 不抓、不進 zip |
| MoonVeil 這一牌（使用者指定要查的那支） | 這輪把 luau.site 當成**資料來源**而不是逐頁爬：`src/data/deobfuscators/*.yaml` **22** 支工具＋`src/data/obfuscators/*.yaml` **14** 個保護者，逐支抽出授權／維護狀態／目標版本（成品表 `scratch/p424/p424_site_deob_inventory.txt`、`p424_site_obf_versions.txt`）。22 支裡**只有** `luau-vmp-deobf`（MIT）把 moonveil 寫進目標，而欄位只有 `moonveil "1.4.5"=full`；保護者那側 MoonVeil 也只列 1.4.5 一版。那台上游的 HEAD 自 #259 之後**沒有前進**（`2ef1838`、`498b507`），對使用者那支 **2.0.23** 仍是 `inspect` 回 0 個 dispatchers、`deobf` 回 `no base64 payload found`。`MoonVeil-Docs` 目前不可達（`git ls-remote` 要 `/dev/tty`、API 與 raw 路徑 **404**） | 網站列的那支**就是我們碟上那支**，所以 MoonVeil 這一牌這一輪新增能力＝0；上面那個 13,255 bytes 自訂位元組碼仍是 2.0.23 的上限 |
| `memcpython/PSU-Deobfuscator`（同一頁列出的開源 devirt） | 使用者自己的 `wallyv3.lua`（93,867 bytes）：上游 `src/cli.js --check --bytecode` 出 **54,620 bytes 標準 Lua 5.1 位元組碼**（它自己的結算 `handlers=256`、`unknown=0`、rc=0），再餵本專案隨附的 `unluac_rs` 出 **122,288 bytes 可讀源碼**（`scratch/p403/psu_out`、`scratch/p403/psu_fused`）；同一支檔沒有這引擎時只有 947 bytes 的行為追蹤 | 唯一有**位元組數**加成的一支 → 接線完成（#256），但**授權不允許隨附**，所以走上一節那個 `external\` 規則 |

### 這一輪**沒有**宣稱的事

- PSU 那一支**不在壓縮檔裡**：上游 repo 沒有 LICENSE 檔，README 與 `package.json` 也沒有任何授權
  宣告（2026-10-11 查證，客貨在 `scratch/p403/src-psu-deobfuscator`）。所以它不 vendor、不進
  `--provision`，`build_zip.py` 對任何帶 `external` 的路徑一律丟棄。那個 122,288 bytes 的實測是**在
  scratch 裡用手動放好的那份**跑出來的，不是「裝了 zip 就有」——`--tools`、`--list` 與說明檔都照
  這個差別說話。
- 「54,620 → 122,288」只講這**一檔**。使用者手上的 PSU 真檔就這支（`scratch/p404/psu256.lua` 是拆衛
  用的合成牌子，不是答案卡），所以**不宣稱**「PSU 的檔都解得開」；餵非 PSU 輸入時它自己退出 1 並說
  `Input does not contain a PSU payload`，這條反倒是有測的（不會產出假結果）。
- 那三支位元組碼工具是「在**這座語料**上沒有輸入可讀」，不是「它們壞了」或「永遠用不到」。哪天真的
  丟進一支 Luau 位元組碼，隨附的 `unluau_cli`／`luau_decompiler_rs` 那兩條本來就會被派。
- 上游那 5 行分類器與我們的表**只比對過路由結果**（155 支、GAP 0），沒有比對過「誰的標籤比較正確」。
  我們的表另外認 v14.7／14.8／14.9 與形狀計分，所以 24 支裡有 12 支被那 5 行稱為「不是 v15」——那是
  範圍不同，不是缺口，也不是缺陷。
- 上面那三列（caomod 上游、Luast、MoonVeil）**都是量測、不是成果**：這幾個候選在這一輪沒有讓產品
  多解出一個位元組，也沒有動任何產品碼，`provision.json` 與 `build_zip.py` 的規則一個字都沒改。
  （Luast 那一列在**隔天**變成成果——我們自己寫了進入點去驅動它的分析層，理由與實測見下一節；
  本輪當時的判定「上游結束碼 0 卻不交付」講的是上游那支 `deobfuscate`，到今天仍然成立。）
- 同一張保護者表裡 Luraph 那一行有 `15.1`，而 22 支工具沒有一支把 `15.1` 寫進目標——這是**記錄**，
  不是「我們能解 15.1」；我們自己的表在這一牌上點名的是 `15` 那個家族。

## 2026-10-12 那一輪：Luast 真的進產品了（以及為什麼昨天那輪說「不抓」）

昨天那一輪把 `HamieXD/luast-deobfuscator` 判成「結束碼 0 但**沒有交付物**」，所以不抓、不進 zip。
這個判定到今天還是**對上游那支 `deobfuscate` 成立**（2026-10-12 在同一 commit 又測過一次：印
`successfully written to <路徑>`、回 0、那個路徑不存在）。這一輪改變的是**我們不跑它那個入口**：
把它的分析層（找常數池、找別名、重放開機置換）接我們自己的 `restore.py` 來驅動，缺的那一步
「把 `pool[i]` 換回字面值」由我們寫，寫完再逐位元組稽核上游。

| 項目 | 量到的事實 | 位置 |
|---|---|---|
| 隨附與授權 | 上游 MIT（`Copyright (c) 2026 Taro Hub & Contributors`），commit `4a674d6c…`，**18 個檔案逐位元組比對全相同、0 缺檔**；這個目錄只有 `restore.py` 與 `SOURCE.txt` 兩檔是我們寫的 | `decompiler-tools/2-deobfuscators/LuastDeobfuscator/`、`THIRD_PARTY_LICENSES.md` |
| 全靜態 | 開檔讀文字、寫文字回去，**不執行輸入**、不起行程、不碰沙盒 | `restore.py` |
| 能力（隨附樣本 `samples/Tapping Simulator level 1.lua`，15,027 bytes） | 537 個池讀取摺成字面值 **386** 個、140 槽、36 槽在開機被置換、留 151 個讀取、6 組狀態機原封不動；產物 15,991 bytes，過 `bin/luau-ast.exe`（結束碼 0），`while true do` 前後都是 7（沒有把迴圈複製進去） | `scratch/tmp547/final.lua`、`tests/test_auto_decompile.py` |
| 四條「不摺」的規則 | ①**前綴**（被當成 `au[5](…)`／`au[5][1]`／`au[5]:f()` 用的讀取，摺了編不過）②**開機置換語句本身**（兩側都不動，樣本 98 個讀住在裡面）③**值本身不是字面值**（認它自己的形狀，不信上游 `classify_entry()` 的標籤——該標籤把樣本 35、96 號槽稱為 `number`，實質內容是整個 worker 閉包；不信標籤時量到 386→516 摺、6→18 組狀態機、15,991→25,066 bytes）④**開機後又被檔案自己改寫的槽**（`au[1] = 7`：上游只認兩側等長的置換，所以這種寫入它不理會，而靜態這層無從知道那一刻槽裡是什麼，一律不摺並寫進檔頭） | `restore.py` 的 `is_value_position`／`permutation_spans`／`replacement`／`written_slots` |
| 退回契約 | 找不到池、或池裡沒有任何可摺的讀取 → **回 rc=1 且不輸出任何檔**。我們的 `deobx.js` 會被它判成 2 槽的「池」，這條退回就是不讓派工拿到一份「加了我們標頭的未處理檔」 | `t_the_luast_adapter_refuses_a_file_it_has_nothing_to_fold` |
| 偵測 | 兩條列：檔頭 `-- generated by luast … luast.clv.cloud`，以及**無檔頭**時的形狀 `while true do x = N - x;`（在 workspace 11,046 支散檔上命中 30 支，每一支都是這個樣本或它的切片） | `src/signatures.json` → `signatures.luast` |
| 派工 | `tool_order.by_verdict.luast = ["luast"]`，**只排它自己**。串接時第二步把 **541 bytes** 的行為追蹤殼蓋掉這份 15,991 bytes 的還原檔（一般計分先數「還留著的簽名」，追蹤殼一條也沒有），所以這條不 chaining；2026-10-12 用 `--order luast,main_launcher` 重測過，結論沒變 | `scratch/p547_chain.log` |
| 拆衛 | 14 條守衛逐條拆掉，**14 RED / 0 BAD**（`scratch/p547_audit270.log`），並把「同一個 byte 長度的 neuter 會活在 Python 的位元組碼快取裡」這條也封進工具（跑測試一律 `-B`＋`PYTHONDONTWRITEBYTECODE=1`，開局先清快取） | `scratch/p547_audit270.py` |

### 這一輪**沒有**宣稱的事

- **level 2／3 的字串加密不解**：上游寫了 `b4_inv()`／`decode_stream()` 但沒有任何地方呼叫，所以
  這版不接；`--list` 的標籤與交付檔頭都自己講了這件事。
- 那 386／151 是**這一檔**的數字。隨附的兩支樣本（`Tapping Simulator level 1.lua` 是混淆產物、
  `Tapping Simulator.lua` 是同一檔的**未混淆原版**，就是上游自己給的答案卡）之外，我們手上
  **沒有第二支 Luast 真檔**，所以不宣稱「Luast 的檔都解得開」，只宣稱上面那條退回有測。
- 還原出來的檔**仍帶著它的 Luast 檔頭**，那是刻意留著讓用戶認得品牌，不是殘留未處理。
- `while true do x = N - x;` 那種平坦化分派器**原封不動**留著（它是形狀不是常數池），6 組狀態機
  一組都沒拆。
- Node 那側 `engines.json` 的 `luast` 列是 `enabled: false, detect: []`——這台**只有派工腳本會自動派**，
  `deobx.js` 要 `--engine luast` 點名。兩側不一致是決定，不是漏：偵測表在那一側是逐引擎寫的，
  而這一牌的自動派工走的是 `src/signatures.json`。

## 2026-10-14 那一輪：五支有授權的候選，量過之後一支都沒進產品

這一輪照「抓一個專案裡沒有的工具」的規矩找候選，每支都先問四件事：公開來源、倉裡有明確授權本文、
這台離線跑得起、以及**在我們自己的語料上量得到能力**。前兩項全部通過的有五支；第三、四項把五支
全數擋下來，理由逐條附原文訊息與 log（客貨與量測都只落在 `scratch\`，沒有任何一支進交付）。

| 候選 | 量到的事實 | 結論 |
|---|---|---|
| `HamieXD/luast-deobfuscator`（MIT，`Copyright (c) 2026 Taro Hub & Contributors`） | 本輪重新 `git ls-remote`＋`codeload` 抓 `main` 的 HEAD，拿到 `4a674d6c78b191eebbe652057371761574982a38`、zip 34,810 B、sha256 `0049541c9b7c38edffa574350c97dc2380ba7d30a43e1a0401207b95d869fd13`——與 `decompiler-tools/2-deobfuscators/LuastDeobfuscator/SOURCE.txt` 記的那份**同一個 commit、同一個 sha256**（2026-10-12 已進場）。它自己的 `deobfuscate` 也照樣印 `Deobfuscated script successfully written to: <path>` 而那個資料夾**是空的**（`scratch/p616_luast_selftest.log`） | 碟上已有，不收第二份；「印成功卻不寫檔」正是我們拿 `restore.py` 補掉的那個洞（上一節） |
| `tonybolivar/luraph-deobfuscator-updated`（MIT，HEAD `150772edf1e77576f762d7ecee202f025155ab3b`，Python 3.10+、純標準函式庫、不把輸入交給執行期） | 它只認一個圖章：`--list-profiles` 印出 `buffer-v1` 綁 `vm_sha256 04ecac2c…`／`bootstrap_sha256 9ae85ea2…`／`payload_offset 153060`。拿我們語料裡 5 支真 Luraph 檔（170,950／222,134／397,458／503,353／1,620,173 bytes）逐支問，**0 支支援**，訊息分別是 `Expected two LPH ASCII85 long-string blocks`、`Unsupported VM/bootstrap fingerprint`、`Invalid ASCII85 character`（兩次）、`ASCII85 block length is not a multiple of five`（log `scratch/p616_tonybolivar_measure.log`）。它另一條 `wearedevs-prometheus-v1` 要 `luaparser==4.2.0`（得另外安裝），而我們語料裡 WeAreDevs 那面旗 0 支 | 量不到能力的工具不進交付，也不為它破「不自動安裝」那條紅線 |
| `yennylol/unprom`（MIT，`Copyright (c) 2026 unprom contributors`，HEAD `d37b9d97746160359fb68dbdbb5213317403e669`，zip 90,997 B、sha256 `9ce30baea7743622d6036a50a3a329431af5803260078ea6ab57f05e1136b716`，純標準函式庫） | 它招牌的 VM 提升器要求 `if pos < K` 的形狀（`unprom/vm.py:242-258` 的 `split_if()`：`cond.op == "<"` 而且左側必須是位置變數名），我們隨附的 Prometheus 產生器寫出來的是 `if 8145400 > w then`。拿 4 支真樣本（兩支輸入 × Medium/Strong）跑：**4/4 都沒有 `[vmify]` pass**，而且輸出比輸入**大**（20,971→29,545、33,478→46,999、23,632→33,727、48,736→66,143），分派器原封不動留在檔裡。其中 `unprom_prom_Medium.lua` 讓 `luac -p` 從原檔的 rc=0 變成 **rc=1（解析不過）**（log `scratch/p616_unprom_compare.log`，四支個別 run log 在 `scratch/p616_unprom_out/`；它對**自己手寫的** fixture 確實會印 `[vm_lift] lifted Prometheus VM (3 blocks)`，所以問題在形狀對不上，不是它跑不動） | 會把下一棒送到**更爛、而且解析不過**的檔案 → 不接。理由與 #284 那道「上游自己回報未解完就不交檔」的閘門同型 |
| `binxgtl/luau-vmp-deobf` 較新的 HEAD（MIT，`2ef1838`／`498b507`） | 碟上那份已經有 `profiles/moonveil-1.4.5.json`；它的 README 要求 **Lune 在 PATH**，而且預設要連網跑 `lua.expert` 的可讀性後段（`--no-lua-expert` 才全本地）。#259 那輪量過：對使用者那支 MoonVeil **2.0.23** 仍是 `inspect` 回 0 個 dispatchers、`deobf` 回 `no base64 payload found` | 不是新能力、又不符合「拖檔就能跑」→ 不更新既有目錄（紅線也禁止） |
| `memcpython/lua-deobfuscators`（MIT，316 檔） | 六個子專案 `goofyscator`／`hercules`／`luaobfuscator`／`xhider`／`IronBrew2Deobfuscator`／`obfuscator.io-debofuscator`：前五個對應的牌**碟上都已隨附**（IronBrew2 那條在碟上是端到端走通的——`IronbrewDeobfuscator/BUNDLED_NOTE.md` 記它產 32 位元 Lua 5.1 位元組碼、再交隨附的 unluac-rs 出可讀源碼，所以 `ironbrew2` 不是缺口）；最後一個是 JavaScript 的 obfuscator.io，#265 那輪已因「不是 Lua」拒過 | 全是重複 → 不收 |
| 使用者點名的缺口品牌：Wave／Osmium／PotatoSec／TenVD／Obscura／ZERO／MoonVeil／WeAreDevs 的 deob | 本輪用 GitHub 的倉庫搜尋 API 逐個 query 查證，`total_count` 各別是 0／0／0／0／0／0（log `scratch/p616_brand_gap_search.log`）；WeAreDevs 那 4 筆**全部 `license: None`**，也就是倉裡沒有任何授權宣告 | 過不了授權門檻的直接拒絕並記錄；那些缺口照舊寫在文件裡，沒有偽裝成已解決 |

### 這一輪**沒有**宣稱的事

- 沒有新增引擎、沒有動 `src/signatures.json`、沒有動 `engines.json`、也沒有動任何既有
  `decompiler-tools\` 目錄。這一份交付與前一日在**內容**上的差異只有兩處文字：README 裡那條
  「measured on the built zip」的日期，以及上面這一節。
- 沒有宣稱「裝了會多解幾支」：上面每一行都附了它對我們語料實際回絕的原文。
- 沒有把 tonybolivar 那支的 WeAreDevs 路徑講成「我們支援 WeAreDevs」——它要另外安裝 `luaparser`，
  而且我們手上沒有一支 WeAreDevs 真檔可測。
- MoonVeil 2.0.23、Wave／Osmium／PotatoSec／TenVD 仍是**未解的缺口**。本輪證明的只是「公開來源上
  目前找不到有授權的解法」，不是「這檔永遠解不開」。
  **2026-10-31 更新**：MoonVeil 這三個版本現在是三件事——1.4.5 由 `MoonVeilDeobfuscator` 那台去虛擬化
  （封頂部分還原）、2.0.26 的那一個 table-dispatch 結構家族由 `MoonveilProfileToolkit` 靜態還原
  （見上面那一條，也封頂部分還原）、**2.0.23 那個載具家族仍然沒有一台引擎解得動**；上面這句話對
  2.0.23 依然成立，對 2.0.26 已不成立。
- 歸檔**不是逐位元組可重現的**：`build_zip.py` 會把建置當天的日期寫進條目時間戳，所以同一棵樹在
  不同日子打出來的 zip，檔案 md5 一定不同（本輪實測：內容逐檔相同、entry 數 4,867 與 55,733,671 B
  相同，md5 卻從 `506c6eb7…` 變成 `c387edac…`，log `scratch/p616_build_zip.log`）。判斷「桌面那份是不是
  今天的構建」要逐條目比對內容，不能只看整檔 md5。

## 2026-10-14 那一輪：**跟這些引擎對打**（#294）

使用者問的是「整合版比網上的反編譯強在哪」。這一節只回答量得到的部分：把**品牌自己的引擎**
（上游隨附的那支）與**我們的鏈**（同一台引擎＋主管線，預設路由）餵同一支樣本，比輸出的位元組數、
語句數、能不能過 `bin\luau-ast` 解析閘門，以及交付標頭講的是什麼。量測腳本 `scratch\p622_head_to_head.py`，
原始輸出 `scratch\p622_head_to_head.log`，四支樣本都落在 `scratch\p622_*\`。

| 樣本 | 引擎自己跑 | 我們的鏈交付 | 這條量的到底是什麼 |
|---|---|---|---|
| `IronveilDeobfuscatorV1\Samples\obf.lua`（123,142 B） | 16,768 B／694 語句／過解析閘門／**無狀態行** | 18,834 B／679 語句／過解析閘門／`PARTIALLY_RESOLVED` | 第 1 步的 lift 與上游期望檔**逐位元組相同**（md5 `858e71b6…`），第 2 步只加我們那 6 行檔頭並重排版面（語句數差 15 是版面與計數規則，不是掉了碼——標頭自己寫明「token 序列已逐個比對回這一步收到的檔案」）。**差異在老實**：#288 之後不再蓋「完全還原」 |
| `HerculesDeobfuscator\sample_calculator_maximum.lua`（132,091 B） | 2,727 B／45 語句／過解析閘門／無狀態行；與上游自己的期望輸出 2,624 B **不同**（`4c08b3be…` vs `b125c00d…`） | 572 B／3 語句／過解析閘門／`PARTIALLY_RESOLVED` | 這一列是**代價，不是勝利**：排名規則（#239／#249：沒有狀態行的候選永遠輸給帶狀態的）讓主管線那份 572 B 行為追蹤贏過引擎自己那份 2,727 B 可讀 lift。跟 Luast 那條已記錄的 541 B-over-15,991 B 同一型。**要那份較大的 lift 就點名**：`--order hercules_deobf`（或 `DEOB_ORDER=hercules_deobf`）交的就是它 |
| `LuastDeobfuscator\samples\Tapping Simulator level 1.lua`（15,027 B） | 15,991 B／53 語句／過解析閘門 | 同一份 15,991 B，**md5 逐位元組相同**（`53e9f833…`） | 路由是單步（`luast`），沒有第二名候選來搶排名，所以鏈交出的就是引擎那份折疊，加上我們的常數池宣告（140 槽／386 處折成字面值／151 處仍是池讀取——它自己那份沒有這一段） |
| `sample\5ae248d6527b5c01.lua`（170,950 B，真 Luraph v15；**上面這些引擎都不認得它**） | 無（品牌引擎沒有一台吃它） | 出貨那包跑出來的這一份是 **901 B**（`DEOB_LANG=en` 那一側 **868 B**；md5 `852b1c6f2993…`／`aa55785cd8d2…`，由 `scratch\p691_shipproof_installed.log`、`scratch\p691_shipproof_zipextract.log` 與 `scratch\p691_review_followups.log` M2 三處各自量過，兩棵出貨樹與開發樹同一個 md5；早上 i18n 定稿前的 770 B 那個中間測值不再引用）：`PARTIALLY_RESOLVED` ＋ `print("hello")` | **這一格 2026-11-07 改過口徑，改的是宣稱不是程式**：11-06 之前同一支交付是 411 B 配 `FULLY_RESOLVED`，腳本本體一個字都沒動（11-06 那一筆逐字記在 `scratch\depth_ledger.json`：`bytes=411 / FULLY_RESOLVED`；今天那一筆是 `bytes=901 / PARTIALLY_RESOLVED`，同一份 ledger 的 `luraph_full` 由 1 變成 0）。查證的方式是先掃再改：三棵樹（開發源／安裝副本／scratch）掃出 148 份檔案、11 種 md5 帶著 `Luraph loader VM …, 27 protos: not part of the script, not lifted` 那句，其中 **5 種 md5 簽的是 `FULLY_RESOLVED`**，而被排除的原型體數在真檔裡有 27 與 30 兩種（`scratch\p691_loader_vm_scan.json`）。所以「不是腳本的一部分」是**這一輪對輸入的判斷**、不是已證明的載入器性質；`src\status.js` 現在把那句的數字讀成 `excludedProtos`，大於 0 就不再簽完全還原，檔頭另外加兩行把數字與理由交給讀者（中文 `-- 這一輪從守恆計數裡排除掉的原型體: 27`、`-- 這一行不是錯誤代碼，也不需要另外裝任何東西：上面那個數字是 Luraph 載入器自己的原型體…要再試一次請再拖一次您的原始檔，不要拖這份交付檔`；英文 `-- protos this run left out of the conservation count: 27`、`-- this is not an error code and nothing has to be installed: …drag the ORIGINAL file - never this delivered one`）。守門兩側：`tests\status.test.js` 那兩條（含「沒有這句就不動」的正向對照，防止它變成無條件降級）與 `tests\test_auto_decompile.py::t_a_real_sample_that_skipped_27_loader_protos_is_not_signed_fully_restored`（真檔端到端；正則由 `src\status.js` 現讀，測試裡不複製第二份）。**#295 那一半仍然成立**：判定不比大小、比**結構守恆**，`conservation: 1 protos captured, 1 lifted, 0 never entered` 講的是腳本那一側 1 支 proto 被完整走訪、完整發出；它從來沒有一個字說過「載入器那 27 支也回來了」，這正是 11-06 之前那顆 `FULLY` 讀起來像說了的事。`scratch\p639_guard295.log` 顯示出貨複本與改動版交付逐位元組相同那件事也不變（比的是腳本本體，不是檔頭）。至於 `sample\output\5ae248d6527b5c01.lua` 那張 312,367 B 的 `PARTIALLY_RESOLVED` 卡，它自己的檔頭就寫明「行為追蹤沒有產出，所以這支檔案完全沒有被去虛擬化」，與這一列**不衝突**（那一欄位留著當反面樣本，本輪不動） |

**#295 真正補掉的缺陷**：`FULLY_RESOLVED` 原本的定義只有「沒有守衛文字殘留」，所以**一支被行為追蹤抓到、卻從未進入的 proto 不會留下任何計數**——那一型的失落照樣會蓋上「完全還原」。現在 `devirt.py` 逐支清算腳本那側的 proto，並把沒進入的那支以 `error("devirt: proto #…")` 寫進交付檔尾；那句正是 `src/status.js::classify()` 已經在數的文字，所以**沒有新增狀態管線、i18n 鍵或簽名**。三支真檔的爆炸半徑（同一份 log）：`sample\9eccab05cff67267.lua` 守恆 `24 captured / 18 lifted / 6 never entered` → 交付多 702 B、多出 6 條守衛（它原本就因 unexplored successor 是 `PARTIALLY_RESOLVED`，所以狀態不變）；1.6 MB 的 `sample\RideAPet.lua` 守恆 `3 / 328 / 0` → 交付**逐位元組不變**（md5 `fe9d7197f3…`），一個 proto 都沒失落時這道閘門根本不碰檔案。中那個數是「這一次發出過本體的 proto 集合大小」（含遞迴閉包），所以它可以大於 captured——要看的從來不是它，是第三個數。

**守恆閘門上線之後才做的事（#295 的後半段，2026-10-17）**：那 6 支「被 trace 捕獲、卻沒有任何被追蹤指令進入」的 proto，之前只留下 6 條 `error("devirt: …")` 守衛，本體一個字都不交。現在 `devirt.py::captured_proto_blocks()` 拿**捕獲檔自己攜帶的指令**去提升它們——不需要呼叫位址，因為 dump 裡有那支 proto 的指令、常數與原型。**兩件刻意不繼承的東西**：upvalue 清單從空開始（編出綁定就是對呼叫者的臆測，而呼叫者不在 dump 裡），所以那些槽位保留位置名 `upv1, upv2…`；這幾支本體新增的常數請求一律丟棄（提升結束後把 `prog.requests` 原封放回），因為「多一趟抓取」是每個失功能的檔案都要付的，而沒被任何追蹤指令進入的程式碼不值得讓整輪變慢——真需要那種常數的本體就保留它自己的 `devirt: needs a constant` 守衛。**守衛一條都不拿掉**：檔案仍然不知道這支腳本呼叫過其中哪幾支，`classify()` 數的是守衛不是註解，所以狀態照樣是 `PARTIALLY_RESOLVED`，本檔裡那一行 `-- devirt: 6 of 6 unreached protos lifted from the capture (guards kept; their call sites are still unknown)` 講的就是這個意思。這條走訪有 30 秒的時間預算（`CAPTURED_BUDGET_S`），預算用的是時間不是數量，因為陌生人的檔案可以有幾百支未進入的 proto；這個視窗是**整個 devirt 行程共用**、由第一次呼叫開啟，不是每一輪各給一次。這兩條界線都是被打出來的，不是設計時想到的：本輪第一次配對拆衛（`scratch\p670_capture_neuter.log` 12:52 那一跑）量到接線在的那一次花 621.5 秒、派工側印 `devirtualization produced no output; writing behaviour trace`、交付從 454,366 bytes **崩成 1,597 bytes** 的行為追蹤，而同一台機器把接線拆掉只花 367.4 秒並正常交檔。真正的原因不是「抬升本體很慢」，是**抬升改到了輪次判定**：`FunctionLifter` 就地解密字串時把結果記進 `dump.buf_patch`/`tab_patch`，而 `core/obfuscators/luraph_v15/driver.py` 拿 `buffer_patches()` 和上一輪比（`same_patches`）決定要不要收工，多出來的 patch 讓它**多跑一整輪 full lift**（log 裡那一行 `36 個函式、13 個未還原區塊、0 個非結構化跳轉、0 個新常數請求 (456.8s)` 就是一次 full lift 的價），這一支 222 KB 的 `devirtTimeout` 是 600 秒，第 4 輪就這樣被 SIGTERM。修法是把 `requests` 與那兩個 patch 表在抬升前後原封放回：這些本體是我們加進檔案的文字，不是新的一輪請求。修完重跑同一支審計（13:44 那一跑）：接線在 `509.6s`、拆掉 `495.4s`，**只多 14.2 秒**，而且兩次都留著 6 條降格守衛。判讀準則也一起改正（`scratch\p670_capture_neuter_recheck.py`）：拿守衛**總數**兩邊相等當紅燈條件是錯的，因為抬升出來的本體自己帶著未解點（31 → 35），要比的是那 6 條 `proto #… was captured by the trace but never lifted` 在不在、狀態有沒有被抬高。實測以**同一台機器、前後相隔 15 分鐘的那一對**為準（`scratch\p670_capture_neuter.log` 13:44 那一跑；`scratch\depth_ledger.json` 2026-10-17 那一筆是同一條鏈的第 4 次量測）：拆掉接線 `401,126` bytes / `10,099` 行 / 495.4 秒，接線在 `454,356` bytes / `11,471` 行 / 509.6 秒，也就是 **+53,230 bytes、+1,372 行、+14.2 秒**，`6` 支失落 proto 全都有本體；守衛總數 `31 → 35`（多出來的 4 條在那些本體**內部**，是未解點而不是被藏起來的東西），而 `proto #… was captured by the trace but never lifted` 那 6 條降格守衛**兩邊都在**、狀態兩邊都是 `PARTIALLY_RESOLVED`。另外兩支樣本（守恆 `1/1/0` 與 `3/328/0`）交付**逐位元組不變**。紅燈證明：`p670_capture_neuter.py` 把 `out += captured_proto_blocks(...)` 換成 `out += []` 後本體 6 → 0、行數回落；判讀準則本身也改正過一回（`p670_capture_neuter_recheck.py` 重讀同一對交付），因為最初的條件「兩邊守衛總數相同」在這支樣本上永遠不會成立——那是審計自己寫錯，不是產品錯。測試：`tests/test_auto_decompile.py` 那兩案（`t_a_captured_proto_that_was_never_lifted_says_so_where_the_status_is_read`、`t_an_unreached_proto_is_lifted_from_the_capture_without_losing_its_guard`）與 `lift_program` 那條同分支的接線釘。


**這一節能宣稱的與不能宣稱的**：能宣稱的是「在品牌自己的樣本上，我們把那台引擎的產出原封不動接住，
再疊上我們自己的檔頭宣告、解析閘門與狀態封頂」；不能宣稱的是「我們比這些引擎解得多」——上面四筆裡
有兩筆（ironveil、luast）第 1 步的實際解碼**就是**那台引擎做的，我們的鏈沒有多解出一條它沒解的語句。
真正的差異在另外兩件事，而它們不在這張表裡：① 這些品牌引擎各只吃自己那一牌，主管線吃的是 Luraph／
Prometheus／MoonVeil／ZERO／RJR／IronBrew 等十一牌（見本檔前面的牌桌表）；② 它們的輸出沒有狀態行，
所以「解開了」這件事在我們的管線裡**不被允許**直接當成交付（#239／#249／#285／#288 那四輪就是為了這條）。
`hercules` 那一列證明這條規則同時也會**懲罰好東西**——規則照走，代價寫在這裡，不是藏起來。

## 2026-10-16 那一輪：第七台混淆器 `clyde`，以及 `[實測]` 多讀的那一行檔頭

這一輪有兩件事，一件是**多一台引擎**，一件是**把已有那三道閘門裡第三道的判詞補齊**。
後者改動的地方比前者多，所以先把數字放前面：`--list` 那 28 格（7 組 × 4 級，同一份 35 bytes stdout
的探針樣本）重跑對照，**14 格判詞改變、其中 6 格從 FULL 降成 PARTIAL**（Hercules 1／2、LUA-Obfuscator
1／2／3／4），`[同價]` 那一欄 28 格裡 27 格都是同一個 35 bytes 逐字相同（Obscura 4 級那格照舊報
「檔在同一個執行器下跑不起來」）。對照跑法（同一份候選，閘門開關前後各算一次）在
`scratch/p668_gate_matrix.log`。

### 第三道閘門讀了什麼

`[實測]` 以前只看兩件事：還原檔裡還有沒有保護器的簽名、以及它跑起來的 stdout 有沒有跟原件逐字相同。
**一支「什麼都沒還原」的行為追蹤照樣能過這兩條**：它把 `print(...)` 摺成常數，輸出當然對得上。
這種檔案自己開頭就寫著 `-- Devirtualization status: PARTIALLY_RESOLVED` 或 `UNRESOLVED`，
而以前沒有人讀那一行。現在 `grade_candidate()` 讀了（經 `auto-decompile.py` 的 `restore_status()`，
不是另抄一份正規表示式），報的是：

```
[實測] PARTIAL: 這份候選的檔頭自己寫著狀態是「部分還原 (PARTIALLY_RESOLVED)」, 所以不能報 FULL -
它是主管線交出的追蹤或清理, 不是還原好的腳本 (rt_in.out.lua)
```

**交付與 exit code 完全沒變**：還是 `3`、混淆檔照樣交到桌面。變的只有「我們對使用者承諾了什麼」——
`--list` 那六欄（Hercules 1／2、LUA-Obfuscator 1／2／3／4、ZERO 1）同一天改寫成重測後的樣子，
每一欄都寫明是哪一天、憑哪一次跑出來的。守門測試是
`t_roundtrip_refuses_full_when_the_candidate_calls_itself_partial`（合成一份自報 PARTIALLY_RESOLVED／
UNRESOLVED 的候選，再加一份 FULLY_RESOLVED 當對照，確認這道閘門不是無條件降級）。

**這一改沒有去碰的那件事**：交付側把可讀原始碼換成 382 bytes 常數摺疊追蹤，是**主管線**的選擇，
不在 `[11]` 這一側；今天動的是「不要再把它講成完全還原」，不是修好它。這一條記在已知上限，
沒有偽裝成已解決。

### 第七台：`clyde`

| 項目 | 內容 |
|---|---|
| 來源 | <https://github.com/sfr-development/Lua-Obfuscator-Clyde-Protection> commit `61f86b6c13dc089ea051b0a1511ba1b9b92d9af6`，**MIT**（隨附 `LICENSE` 1,062 bytes，md5 `12b23c2930e8fd4f6646691e84925bd6`）。2026-10-16 以 `git ls-remote` 釘 main、只走 https 的 `codeload.github.com`（zip 197,023 bytes）；上游 **36 檔逐位元組比對 0 處不同**（`scratch/p668_vendor_clyde.log`、逐檔雜湊 `scratch/p668_vendor_manifest.json`） |
| 隨附的是什麼 | 上游 36 檔（一個字都沒改）＋**本機編出來的 `dist/`**：上游沒有提交 dist，CLI 只吃 JS，所以用 typescript 5.9.3 跑 `tsc -p tsconfig.dist.json`（26 支 `.js`、623,575 bytes）。`tsconfig.dist.json` 與上游 `tsconfig.json` 的 compilerOptions 相同、只拿掉 `.d.ts`／source map 與 `src/server.ts`（Express 網頁前端，CLI 不需要、我們也不附 express）。這是**建置**不是修改，所以 dist 每支都對得上同名 `.ts` |
| 四級 | 1 直出（`--no-rename --no-encode`）、2 字串池（`--encode-strings`）、3 stack VM（`--vm`）、4 register VM（**另一個入口** `dist/cli/reg-vm-obfuscate.js`）。`[同價]` 的執行器是 `bin/luau.exe`：它的解密器寫 `bit32`，Lua 5.1 跑不動（與 `zero_offline` 同一條「逐引擎挑執行器」的規則） |
| 刻意不開放 | 上游的 `--vm --max`：它那支 145,818 bytes 的產物在 `bin/luau.exe` 下 `attempt to modify a readonly table`，`[同價]` 會拒絕交付，所以選單不列跑不動的等級（守門：`t_clyde_levels_use_the_upstream_entries_and_flags` 裡 `"max" not in presets`） |
| 偵測 | `marker: None`。3／4 級的產物自己在開頭寫 ASCII 檔頭與 `clydeprotectionde.cloud`，`src/signatures.json` 的 `clyde` 列認這兩樣；**1／2 級產生器不寫名字，所以那兩級的產物走「未辨識」**——這是產生器的行為，不是漏標 |
| 實測（2026-10-16，一份 20 行探針：兩個函式、兩個迴圈、`setmetatable __index` 代理、最後一行 `print`） | 四級 `[實測]` **都拿到 FULL**，`[同價]` 都是 35 bytes 逐字相同。3 級六輪產物 20,854–21,407 bytes，隨附的 `ClydeDeobfuscator` **6/6 拆動**，每次交回同一份 **684 bytes / 34 行可讀原始碼**，跑起來與原件逐字相同、**拆完再偵測回報「未辨識」**（殼清乾淨了），兩個函式、兩個迴圈、`__index` 代理與最後那行 print 都回來了；走完整條鏈那份 1,112 bytes / 36 行。4 級 31 支產物（31,541–33,917 bytes）**29/31 拆動**（18,342–20,238 bytes，有記行數的 6 支是 137–177 行），2 支它自己 rc=1 `Static string-decode got 0 strings`；這一級走完整條鏈 9 輪，8 輪 FULL、1 輪就是那個拒絕。Log：`scratch/p668_clyde_levels.log`、`p668_clyde_regvm_repeat.log`、`p668_clyde_small_lift.log`、`p668_clyde_works.log`、`p668_lv4_chain.log` |

### 這一輪**不宣稱**的事

- **4 級不是「還原成原檔」**：拆開的那 18 KB 是重組後的 handler 表與載入器，可執行、輸出逐字相同，
  但不是原檔那種可讀形態；`--list` 那一欄最後一句就是講這個。
- **比例不是承諾**：Clyde 的改名與金鑰每輪隨機，同一支 20 行樣本的 3 級六輪是 20,854～21,407 bytes，
  所以這裡報的是**範圍與 29/31 這種比例**，不是單一次的大小；同一級下一輪的判詞可能跳，那是產生器的
  變異，不是鏈壞了（`--list` 的欄位也這樣寫）。
- **1／2 級的 FULL 是「本來就沒有殼要拆」**，不是「拆開了」。那兩級交回的檔案裡，字串池仍在檔裡
  （主管線只做排版：前後 260 個 token 逐個比對過相同）。這句話直接寫在 `--list` 那兩欄裡。
- 這一輪**沒有**新增還原那側的引擎，`engines.json` 語意沒動，`decompiler-tools/` 既有目錄內容沒改
  （Clyde 是新目錄）。它需要 `node`，與 `bill`／`zero_offline` 同一個先決條件，缺 node 時 `--list` 那行
  照舊印 `缺: 需要 node，請安裝 Node.js 18+`。

## 2026-10-17 那一輪：第八台混淆器 `luaxen`（純 Lua AST 混淆器）

### 第八台：`luaxen`

| 面向 | 實測 |
|---|---|
| 來源 | <https://github.com/bytexenon/LuaXen> commit `a6e66ac7307a124f876975fae44693c6ba0fc388`（`git ls-remote` 釘 main），**MIT**（`Copyright (c) 2024 Bytexenuwu`）。2026-10-17 只走 https 的 `codeload.github.com`（zip 274,392 bytes，sha256 `8a9d046c…`）。上游那份純 Lua src **早就逐位元組在 `decompiler-tools/1-bytecode-decompilers/LuaXen/`**：本輪比對 `LICENSE`、`src/api.lua`、`src/lua.lua`、`src/Obfuscator/Obfuscator.lua`、`src/Obfuscator/AST/ASTObfuscator.lua` 與新抓的 a6e66ac7，全部 **md5 相同**，所以這次**不重複複製那 174 個上游檔**，只在 `3-obfuscators/LuaXen/` 加一支我們自己寫的 CLI 外殼 `luaxen_cli.lua` 去驅動它（`SOURCE.txt` 記此事） |
| 入口 | `lua luaxen_cli.lua <input.lua> -o <output.lua>`（`[11]` 用隨附的 Lua 5.1 跑它） |
| 開放的能力 | `Obfuscator.ASTObfuscator.ObfuscateScript`：控制流平坦化成 state-machine 迴圈、數字常數拆成 `__add/__mul/__pow/__concat` 的 metatable 代理、字串切段。四級對應同一份 ASTObfuscator（它沒有強度旋鈕，1..4 跑同一件事，跟 `ironbrew2` 一樣） |
| 刻意不開放 | 上游的 register-VM 產生器 `Obfuscator.IronBrikked`：2026-10-17 每支樣本都拋 `IronBrikked.lua:201: attempt to index field '?' (a nil value)`，跑不動的等級不進選單、也不宣稱 |
| 偵測 | `marker: "LuaXen"`（`[11]` 加一行 `-- Protection: LuaXen`，只是文件用途）。**判牌不認那行**：`src/signatures.json` 的 `luaxen` 列只有一條 **token** 形狀，認控制流平坦化寫在每個函式體外圍的 state-machine 迴圈（`local state=<n> while 0.<f> do if state==<n> then`）。它寫成 `\s+` 而不是壓一行，因為主管線會把交回的檔案重新縮排；量測（2026-10-17，同一支探針）：**4/4** 產物命中、被重排的 **8/8** 命中、上游工具原始碼 **0/619**、`sample/` **0/61**。第二條候選（字串切段的 `local str="" local i=1 while a[i]do …`）**被否決**：那段文字是產生器自己的來源碼（`decompiler-tools/1-bytecode-decompilers/LuaXen/src/Obfuscator/AST/ConstantsObfuscator/ConstantsObfuscator.lua` 的 `[[…]]` 模板），放進表等於把品牌扣在工具自己的碼上，而 state-machine 那條已經讀到所有需要讀的檔。路由：`luaxen → ["main_launcher"]`（通用排版清理），外部引擎那張表至今**沒有**任何號稱能拆它的條目；拆殼的是本資料夾自己的靜態層 `src/luaxen.js`（下一行） |
| 實測（2026-10-17，一份 7 行探針：兩個函式、一個計數迴圈、`setmetatable __index` 代理、最後一行 `print`） | `[混淆]` 產物 1,857 bytes、加辨識行後 2,066 bytes（每輪位元組數不同，常數與代理算式是亂數）；`[檢查]` 過 Lua 5.1 解析、`[同價]` **16 bytes stdout 與原件逐字相同**（混淆檔本身能跑、輸出一致）。餵回 `[12]` 反混淆鏈，`luaxen` 這條的派工清單仍是只有通用 `main_launcher` 那一步，但那一步裡面從這一天起先跑 `src/luaxen.js` 的靜態折疊：把 `__add/__mul/__pow/__concat` 那一型一次性 metatable 代理就地改寫成它們算出的字面值（只用檔案裡已有的數字做算術、運算元必須是常數、**不執行輸入**，折疊拒絕時也不退回沙盒）；同一跑的實測是 1,864 bytes 進、**1,383 bytes 交付**、4 個數字代理加 2 個字串代理折平、`refused 0`，原檔與交付檔各用隨附 Lua 5.1 跑一次 stdout **逐位元組相同**（`sum=66 fib10=55`）。**控制流平坦化在同一天後半也拆掉了**：`src/luaxen.js` 把 state-machine 迴圈在**可證明為線性**時就地拆成循序程式碼。同一支探針重跑 `[11]`→`[12]` 的四級量測（`scratch/p300_rt_levels.log`，2026-10-17 晚上最後一次）：四級產物 **2,454 / 1,944 / 2,438 / 2,007 bytes**、四級都交回 **1,109 bytes**，統計分別 `numbers 7、strings 2、consts 2、loops 2、refused 0`（第一級）與 `numbers 4、strings 2、consts 5、loops 2、refused 0`（二至四級；常數與代理算式每輪亂數，所以 numbers/consts 會在兩組之間擺動），交回的檔案裡 `local state =` 與 `while 0.` **一處都不剩**，用隨附 Lua 5.1 跑原件與交付檔 stdout 逐字相同（四級都是 `sum=66 fib10=55`）。四級 `[實測]` 因此不再是「還原後仍帶有 luaxen」，改成 **PARTIAL「這份候選的檔頭自己寫著 PARTIALLY_RESOLVED，所以不能報 FULL」**、RC=3、檔照交付——那是 #285/#288 那道狀態封頂：靜態這一側不執行、也不驗證輸出，殼拆乾淨也不給 FULL。守門測試：`t_the_luaxen_engine_is_a_working_ast_obfuscator_with_stated_limits`、`t_a_luaxen_artifact_is_detected_and_routed_to_cleaning_only`、`t_the_luaxen_driver_obfuscates_and_the_artifact_runs_identically`。Log：`scratch/p669_luaxen_works_l1_console.log`、`p669_luaxen_neuter.log`、`p670_rt_levels.log`（缺陷原本）、`p670_rt_levels2.log`（修後）、`p670_lx_rowsplit.log`、`p670_brand_scan_new.log`、`p670_luaxen_works.log`（折疊那一跑）、`p670_lx_neuter1..4.log`（四條接線各拆一次） |

### 2026-10-17 這輪順手釘掉的三個不實宣稱

1. **交回後仍帶殼的檔被報成 FULL。** 昨天的 luaxen 形狀寫成壓一行（`local state=2180548 while 0.687… do if state==…`），
   而 `[12]` 交回檔案時會重新縮排，於是 `detect()` 在真正還原不好的檔上回空陣列，`[實測]` 就印出
   `FULL: 實測相同輸出`（`scratch/p670_rt_levels.log` 的 L2/L3/L4 三行）。形狀改成 `\s+` 之後同一支探針重跑，
   四級全部改成 `PARTIAL「還原後仍帶有 luaxen」`、RC=3（`scratch/p670_rt_levels2.log`）。
   同一天也測出 level 1 確實有把它剝乾淨的跑次（交回的檔案是探針自己的 `print` 行、`detect()` 回空），
   但那一跑的檔頭自己寫著 `PARTIALLY_RESOLVED`（行為追蹤），第三道閘門照樣不給 FULL，所以沒有放水。
2. **品牌被扣在工具自己的原始碼上。** 同一張表用同一個偵測器掃同一份 619 檔清單（`decompiler-tools/**`，
   扣掉隨附樣本目錄；那些檔永遠不是被保護的腳本，在裡面的命中就是偽陽性）：
   **202 檔 → 30 檔**。差額來自三條被收緊的列：`Prometheus Obfus`（165 檔全是上游檔頭的署名，現在要帶版本號）、
   `LuaXen` 標頭行（我方自己寫的記號）、`unknown_shell` 名詞式（無冒號時把 `api.Obfuscator`、
   `MoonVeil deobfuscator contributors` 這種普通註解變成假品牌，6 檔 → 0）。
   `sample/`＋`tests/` 那 61 檔的命中數 **27 → 27 完全沒變**，也就是沒有任何一個原本認對的品牌被改壞。
   剩下的 30 檔裡 **24** 檔是上游隨附、**真的被保護**的樣本（Luraph v14/v15 dump、Hercules `test_samples/`、
   leakd／luaobfuscator 的捕獲檔），1 檔是 `general`（不宣稱品牌），另有 **5 檔是可讀源碼被誤認成殼**——
   那 5 檔在 2026-10-18 那一輪修掉了，見下方「2026-10-18 那一輪」與 `scratch/p349_fp_final.log`。
3. **「不拆控制流平坦化」這句話在同一天下午變成不實。** 上午那版 `src/luaxen.js` 只折常數，
   鏈的走查只認「同一層一個接著一個的 `if` 兄弟區塊」，而產生器真正寫的是**巢狀在 `else` 臂裡**的鏈
   （`if state==S0 then state=S1 … else if state==S1 then … end end`），所以多狀態的迴圈一律被拒、
   檔也照舊帶著 `local state =` 交出，文件就把它寫成上限。本輪補上 `topElse`（只取深度 0 的**唯一**
   `else`／`elseif` 臂）與 `endsLeft`（證明區塊結束後剩下的只有配對 `end`），讓「一個臂剛好只放下一個
   狀態區塊」這種鏈也能拆；拆不下去的（臂裡是同狀態的另一個分支、`elseif`、區塊後面還有語句、
   計數器在別處被讀、`break`／`goto`、走回去已走過的狀態、非常數迴圈條件）一律原樣保留。
   量測：四級 `[實測]` 從「還原後仍帶有 luaxen」改成「檔頭寫 PARTIALLY_RESOLVED 所以不給 FULL」，
   交回的檔案 `local state =`／`while 0.` 零殘留（`scratch/p300_rt_levels.log`；同一輪 18:03 那一跑，
   四級產物 2,454 / 1,944 / 2,438 / 2,007 bytes，四級都交回 **1,109 bytes**、`loops 2`、`refused 0`，
   交付檔與原件各用隨附 Lua 5.1 跑一次都是 `sum=66 fib10=55`）。產生器每跑一次擲的產物大小不同，
   所以可比的數是**交回的 1,109 bytes**：發布後從解壓出來的交付樹再跑一次（`scratch/p340_shipped_levels.log`，
   18:52）是 1,917 / 2,063 / 1,686 / 2,230 bytes 進，四級**照樣各交回 1,109 bytes／28 行**、殼記號零殘留、
   四級都 `rc=3` 且 `[同價] 16 bytes stdout 逐字相同`。
   拆開之後還多補了一條**作用域守衛**：一個狀態區塊原本是自己 `if … then` 的作用域，區塊裡宣告的
   `local` 在拆成直線以後會逃到下一區塊與迴圈後面的碼（那裡若同名宣告，讀到的就是不一樣的綁定——
   與 #163 同一缺陷型別）。所以現在有宣告 `local` 的區塊拆出來時自帶一層 `do … end`，沒宣告的不加
   （不加就沒有多餘巢狀；200 個 local 的上限也照原本每區塊各算）。
   守門測試加在 `tests/luaxen.test.js`：拆迴圈的正向案 **6 條**（線性鏈、三區塊鏈、區塊內宣告
   `local` 不外逃、if/else 兩臂皆 return 才算出口、一臂鏈、兩臂深鏈），另有四案把交付文字過
   `src/verify` 解析閘門；負向案 **18 條**（其中這輪補的 4 條是 else 臂那一型：臂不是下一個區塊、
   巢狀區塊後還有語句、`else` 鏈從未離開起始狀態、`elseif` 代替 `else`）。整個 `luaxen` 測試檔
   34 案（2026-10-17 晚；同日深夜 #307 那一輪再加一案、變 **35 案**，見下方第 4 條）。
   拆衛審計同輪從 28 條增到 **34 條**（G29 `topElse` 的深度／唯一性、G30 臂體排除、G31 `endsLeft`
   的配對證明、G32 下降位置、G33 `closers` 累計、G34 有 `local` 的區塊保留 `do … end`），
   量測器 `scratch/p300_lx_guards_neuter.py`，結果 **33 條 RED、1 條 DEFENSIVE、0 條 BAD**。
   那唯一一條 DEFENSIVE 是 G29：把 `at.length === 1` 拆掉以後測試仍全綠，用差分探針
   （`scratch/p340_g29_diff.js`，4 個雙 `else` 形＋4 個對照形）量過，**8 形的 ok／stats 完全相同**——
   合法 Lua 在同一個臂裡寫出兩個深度 0 的 else 字時第一個必是 `elseif`，而 `elseif` 之後的文字永遠
   不符合鏈接點的 `if state==N then`，所以拆與不拆只差在拒絕用的那句字串（那個字串本來就不進交付）。
   這條因此當**冗餘條件**記錄、不假造紅燈，來源碼註解也照這個說法寫。
4. **拆完的直線把下一句吞成 `return` 的值（#307，2026-10-17 深夜）。** 這一輪不再用 `stats` 當判官，
   改成拿直譯器對打：探針 `scratch/p343_lx_adversarial.js` 用與產生器相同的形狀**寫**輸入，先過
   `src/verify` 解析閘門確認輸入本身合法，再用隨附的 `bin/luau.exe` 把原件與拆完的輸出各跑一次，
   **stdout 逐字不同就是真缺陷**（這條路不執行輸入，直譯器是唯一誠實的 Oracle）。第一波 23 形
   （`scratch/p343_lx_adversarial.log`）抓到兩案、同一根因：鏈的最後區塊以**裸 `return`** 收尾時，
   那個 `return` 在迴圈裡本來是「從函式內部離開」，拆成直線以後它不再停止區塊，於是
   (a) 把下一句當成自己的值——實測原件沒有輸出、拆後的檔印了 `5`，
   (b) 或把下一句直接接在 `return` 後面，Luau 整份檔拒收（`Expected <eof>, got 'return'`）。
   修法是一條位置守衛：只有當這個迴圈是**它所屬區塊（`enclosingBlock`，chunk 層算整份檔）的最後一句**
   時才準拆——判法是拆出的文字裡深度 0 的最後一個控制字是不是 `return`，是的話再看迴圈 `end` 到區塊結尾
   之間去掉空白與分號還剩不剩東西（只剩配對的 `end` 也算沒有）。不成立就計入 `refused`、原樣保留。
   不過度拒絕也一起釘住：迴圈後面什麼都沒有、只有註解、只有分號三種形照樣拆（同一支測試裡）。
   守門測試 `tests/luaxen.test.js` 新增 1 案（2 負 3 正），整個 `luaxen` 測試檔 **34 → 35 案**。
   這一輪還踩到一個**審計盲點**（與 #172 同型）：改完重跑 34 條的 `scratch/p300_lx_guards_neuter.py`，
   G16「計數器不能在迴圈外還活著」從 RED 變成拆掉仍全綠。差分探針 `scratch/p347_g16_diff.js`
   （8 形，比對「守衛在／只把那一行 `if` 關掉」兩版的 ok／stats／交付文字）量出來的結論是：**守衛本身
   仍然吃重（5 形有差異）**，只是原本釘它的那個測試形剛好被 #307 也拒絕了，所以拆掉不再有人紅。
   拆掉 G16 的實際破壞是：把 `local state=10 while …` 的頭一起消掉之後，迴圈後面那句
   `print(state)` 讀的是已經不存在的名字（探針量到的文字：`local function f(a)if a then return 1
   else return 2 end print(state) end`）。修法是把負向案補成能**單獨**歸因的形狀：出口寫成
   `if a then return 1 else return 2 end`（結尾的控制字是 `end`、不是裸 `return`，#307 不會介入），
   而計數器在迴圈外仍被讀。該測試的負向案因此 **18 → 19 條**，`p300_lx_guards_neuter.py` 重跑回到
   **33 RED、1 DEFENSIVE、0 BAD**（`scratch/p347_lx_guards_neuter.log`）。
   拆衛審計 `scratch/p345_audit307.py` 把這條守衛拆成兩盞（偵測行、位置行）：**基準綠、2 盞全紅**，
   而且紅燈證據是觀測到的破壞，不是 stats 變化——拆掉以後 `swallow` 形的 stdout 從空變成 `5`
   （`same:false`）、`glued` 形 `parses:false`；跑完 `src/luaxen.js` 的 md5 與基準相同。
   第二波再加 11 形（巢狀 `if` 兩臂都 return、`repeat…until` 作用域、回傳值帶到迴圈外、多值 return、
   Luau `continue`、`for` 體內的鏈、`error()` 結尾、代理折疊混在 return 鏈裡）：
   `p343 cases=33 BUGS=0 GAPS=8`（`scratch/p343_lx_adversarial2.log`）。GAPS 全是被安全拒絕的形狀
   （拒絕不動語意，只意味著這一型還沒支持），不是缺陷。
   一件量不到的事：Luau 的解析器**根本不收** `goto` 與 `::label::`（實測 `Expected identifier when
   parsing expression, got '::'`），所以「`break`／`goto`」那一條守衛的 `goto` 那一半無法用這台直譯器取證，
   只有 `break` 一半由既有測試釘住。
   改動沒有把已支持的東西換掉：同一支四級真檔探針重跑（`scratch/p300_rt_levels.log`、殘留量測
   `scratch/p346_rt_residue.log`）四級仍各交回 **1,109～1,111 bytes**、`local state =`／`while 0.`／
   `setmetatable` **零殘留**、`[同價] 16 bytes stdout 逐字相同`、判詞 PARTIAL、RC=3。

### 使用者實測檔的改前／改後對打（2026-10-17 晚）

- **拿使用者自己那天的實測檔對打（`src/luaxen.js`（35,337 B，2026-10-30 對已發布那包實測）——這輪對打時的
  改前是 14,850 B、改後是 34,234 B，那兩個數字講的是**當時那兩棵樹的檔大小**，不是今天碟上這一支）**。
  四支檔各跑各的獨立輸出目錄、一律 `--no-desktop`（`scratch/p300_ab_user_files.log`）：
  `LuaXen_殼_請測這支.lua` 交付從 **1,015 B／27 行**（還帶著 `local state =` ×2、`while 0.` ×1）變成
  **967 B／21 行**、殼記號**零殘留**、統計 `loops 1 / refused 0`；拿使用者附上的對答案（143 B、5 行有意義內容）
  逐行比對，改前只有 **2/5** 行的內容能在交付檔裡逐字找到，改後 **4/5**（缺的那一行是 `print("sum=" .. s)`，
  交付檔把同一句話寫成 `print(("sum=") .. tostring(s) .. (" fib10=") .. ...)`，是排版寫法不同、不是內容遺失）。
  同支檔用 luau 跑：原件、改前交付、改後交付三份 stdout 都是 `sum=66`。
  另外三支講的是**當天交回的交付位元組**，不是隨附輸入檔的大小，所以兩側都寫（檔名後第一個數字＝包內
  實測的輸入大小，逐字證據 `scratch/p300_ab_user_files.log`）：`5ae248d6527b5c01.lua`（170,950 B）交回
  73 B／FULL、`9eccab05cff67267.lua`（222,134 B）交回 449,932 B／PARTIAL、
  `YLI-ZERO-9f3k5mkkaz.lua`（323,086 B）交回 346,933 B／PARTIAL。三支改前改後**判詞與位元組數都相同**——這一輪的改動只碰
  `luaxen` 那一條靜態路，其他品牌的輸出沒有被移動。

### 這一輪**不宣稱**的事

- **`luaxen` 的靜態層拆「值」與「可證明的線性控制流」，其餘不宣稱**：`src/luaxen.js` 把那些一次性 metatable 代理
  （`setmetatable({},{["__mul"]=…})*{x,y,z}` 與字串那一型）就地改寫成它們算出來的字面值——只拿檔案裡
  已經有的數字做算術，**不執行輸入**。量測（一支 7 行探針：兩個函式、一個計數迴圈、`setmetatable __index`
  代理、最後一行 `print`；`scratch\p670_luaxen_works.log`）：`1,864 B` 的產物交回 `1,383 B`，
  `4 個數字代理、2 個字串代理` 全部折疊、`refused 0`，原檔與交付檔用隨附的 Lua 5.1 各跑一次的 stdout
  **逐位元組相同**（`sum=66 fib10=55`，md5 `7dc3fc15…`）。凍結語料那一跑（`scratch\strength_ledger.json`
  2026-10-17 那一筆的 `luaxen` 列）是 `3,137 B` 產物 → `1,505 B` 交付、判詞 `PARTIAL`、過解析閘門。
  上面那一段是**上午**那一跑的數字，它結尾寫的「它不拆壓平的控制流」到下午就不成立了（見上方第 3 條）。
  現在這一層做的是兩件事：折常數代理，以及把**能證明為線性**的 state-machine 迴圈拆成循序程式碼
  （四級量測：2,454 B 以內進、四級都交回 1,109 B、`loops 2 / refused 0`、`local state =` 與 `while 0.` 零殘留、原件與交付檔 Lua 5.1 stdout 逐字相同）。
  **仍然不宣稱的**：它不執行輸入，所以拆完的輸出**沒有被跑過或驗證過**，判詞依 #285/#288 封頂在
  `PARTIALLY_RESOLVED`，四級 `[實測]` 一律 PARTIAL、RC=3、檔照交付；證明不了線性的鏈（同狀態再走一次、
  `elseif`、臂裡是別的分支、區塊後還有語句、`break`／`goto`、計數器在迴圈外還被讀、迴圈條件不是非零常數）
  **一律原樣保留並計入 `refused`**；折疊讀不懂的那一份（運算元是執行期算出來的、或代理本體不是那兩種形狀）
  同理，而且這條路由**不會**退回沙盒執行：
  `deob.js` 在「簽名表把這殼列為 luaxen、而靜態折疊拒絕」時直接原樣交付，印出
  「the script is NOT run」——一次折疊失敗不是執行陌生人腳本的理由。
- **不宣稱 IronBrikked**：那台 register-VM 產生器每支樣本都掛，選單不列、文件不吹。
- **不重複 vendoring**：這次沒有把 174 個上游檔再複製一份進 `3-obfuscators/`，只加外殼；
  `engines.json` 語意沒動，`decompiler-tools/` 既有目錄內容沒改（`3-obfuscators/LuaXen/` 是新目錄）。
  它是**純 Lua、用隨附 Lua 5.1 跑**，所以不依賴 node／dotnet，缺那些也不影響它。

## 2026-10-18 那一輪：昨天那 5 支可讀源碼偽陽性修掉了（#299）

產品側**只改 `src/signatures.json`**，程式碼、路由、`engines.json`、`decompiler-tools/` 內容一律沒動。

- **同一口徑的數字**（量測器 `scratch/p349_fp_measure.py`，分類邏輯就是發布前體檢第 7 項那套；
  改前 `scratch/p349_fp_before.log`、改後 `scratch/p349_fp_final.log`）：`decompiler-tools/**` 619 支裡
  被點名的從 **29 → 24**，其中「**可讀源碼被誤認**」這一桶 **5 → 0**。
  剩下 24 支是「真帶殼（最長行 ≥ 2,000 的壓平產物）20 ＋ 上游隨附、真的被保護的樣本 1 ＋ 說明檔 3」，
  沒有一個是能被讀的原始碼。品牌逐列也確認沒被改壞：`luraph_v15` 11、`luraph_v14` 10、`hercules` 8＋1、
  `leakd_luaobf` 1、`luaobfuscator` 1（其品牌命中數等於桶總和，偽陽性全零）。
- **5 支怎麼變無殼的（三條機制，各釘一個守衛）**：
  1. `hercules` 的 **banner 列改成行首錨定**：保護宣告必須位於該行開頭（前面只允許空白與註解／長字串開頭），
     於是在 `Hercules/src/manifest.lua`、`Hercules/src/modules/VMGenerator.lua` 這種產生器原始碼裡，
     「字串模板中段的 `-- Protection …` 樣板」不再被當成檔頭（原字串本身仍在，只是不再點名品牌）。
  2. `hercules` 的 **token 列加引號回溯斷言** `(?<!["'\[])`：那串 `hercules,v1,alpha,__,_ = 'Protected By Hercules …'`
     寫成**字面值**（被引號或 `[` 包住，例如產生器把它放進 `add("…")`）時不再算形狀命中，脫離字面值的**真水印**照樣命中
     （正面證據：`output/hc_max.out.lua` 新表仍點名 `hercules`，見 `scratch/p349_verdict6_final.log`）。
  3. `luraph_v15` 的 **token 列禁止跨越註解開頭**（`(?:^|[\r\n])(?:(?!--)[^\r\n])*?LPH_(?:ENCSTR|ENCFUNC|CRASH)`）：
     `…/Deobfuscator/deobf/envlog.luau`（兩份）是在**註解文字**裡提到 `LPH_ENCSTR` 那一型的解碼器，
     真正的殼一定在同一行碼裡呼叫巨集，所以註解中的提及不再算命中。另把我們自己 reconstructed 報告行
     放進 `scan.own_header_lines` 遮罩，`…/luraph-v14x-v15-deobfuscator/clean.lua`（LuaObfuscator 的
     還原報告行寫在它自己的源碼註解中）因此也判為無殼。
  4. 通用殼（`unknown_shell`）的動詞形前面那一段改成**單一非捕獲交替**：
     「該行有註解開頭」**或**「整份檔的第一行」。這是上一輪收緊偽品牌時欠的條件——沒有第二支，
     PSU 那種 `local U="This file was obfuscated using PSU Obfuscator 4.0.A …"`（宣告在第一行、沒有註解符號）
     會被放掉。寫成兩份動詞會讓捕捉組翻倍、`m.group(1)` 變成 None（實測過 `AttributeError`），
     所以只準一份動詞、前綴用 `(?:…|…)` 包起來。
- **每一條都有牙**：`scratch/p349_audit299.py` 把 5 個守衛逐個拆掉（改的就是 `src/signatures.json`，
  每次改完把派工的正規式快取 `_DISPATCHER` 清掉，否則量到的是舊表），結果 **基準綠、5 盞全 RED、md5 還原 OK**
  （`scratch/p349_audit299.log`）。
- **兩層同口徑**：Python 派工與 Node `src/detect.js` 對同一批檔的判定一致——5 支偽陽性兩側都無殼
  （Node 端 confidence 0、label 不含品牌字），4 支真受保護的檔兩側都仍點名（`scratch/p349_two_layer_probe.log`）。
- **守門測試**：`tests/test_signatures.py` 新增 `t_readable_upstream_source_is_not_named_as_a_shell`
  （5 支碟上真檔判無殼＋兩層一致，4 支真檔仍點名，再加 4 段自足的文字正反例：字面值水印、脫離字面值的水印、
  註解裡的 `LPH_ENCSTR`、真 `LPH_CRASH()` 呼叫、我們自己的報告行 vs 上游 `luaobfuscator` 檔頭）。
  該檔從 23 → **24 案**，`tests/test_auto_decompile.py` **168 案**全綠（`scratch/p349_suite_autodec.log`）。

### 這一輪刻意留下的限制

- **`luau_dec` 這一棒現在多帶一個 `--opmap-cache` 參數，交付因此變多，但也多了一個「取決於檔序」的風險面，今天是用暫存區把風險關掉的（2026-11-07）。**
  上游那格參數把「同一份檔的多份獨立作業碼洗牌解讀」池化後再解。對本樹看得到的 29 支 Luau chunk 逐支對打
  （`scratch/p691_luau_cli/per_file_pool_ab.json`）：一支 12,314 B 的 v4 chunk 從 16,734 B 變成 30,422 B
  （它自己那行從 `77 opcodes detected` 變成 `80 opcodes detected`），另外 28 支逐字相同、**沒有任何一支變少**；
  走完整條鏈那一側同一支的交付是 15,248 B → 26,372 B（安裝副本對開發源，同一台、同一支、同一條命令）。
  代價與邊界要講明：池化的證據檔如果跨檔共用，同一支檔的結果就會取決於「先跑到了哪一支」，那是「交付不可重現」
  那一格的新變體，所以 `run_store()` 給**每一步一個新的、空的**暫存區檔案（`{runstore}` 佔位符），跑完由 `atexit`
  收回；使用者的輸出目錄裡不會多出任何我們自己的檔案。同一支連跑兩次逐位元組相同這一事在對打腳本裡是
  `pool1 == pool2 for every file: True`，守門測試是
  `tests/test_auto_decompile.py::t_the_luau_reader_gets_more_from_its_own_opcode_evidence`（把 argv 裡那個旗標拆掉，
  這一棒就退回 16,734 B，那條斷言當場紅）。

- **v15.1 那個 212,365 B 的載荷 blob 今天仍然讀不出指令槽，而且現在知道它不是位元組碼（2026-11-07 量到的封頂數字）。**
  p690 §7.3 指定的那一棒是「把 narsil 隔離出來的那個 blob 讀成指令槽清單」。實測它開頭是 `LPH>`、
  212,365 B 全部是可印字元（字母 95 個、範圍 32–126、非印字元 0 個）。今天把假設空間由早上的 24 行
  拓到 **295 組**，而且每一組的結果都逐行留在 log 裡（上一版只印「群組溢出」那一類，另外 16 組解得開、
  但前 64 位元組沒有 magic 的，一份都沒印出來——那是我自己 log 的漏洞，不是這支檔案給的線索）：
  * 三種標準可印編碼 × 四個起點偏移（0／3／4／5）= **12 次，全部被拒**：base64 四種切法各報一次
    （cut 0 是長度不合法、cut 3／4／5 都是 `Incorrect padding`）、ascii85 四次全是 `Ascii85 overflow`、
    base85 四次都是 `bad base85 character`，而且報的位置隨起點位移走（25／22／21／20），看得出來是同一個
    非字母表字元撞在四個位置上，不是只在 cut 0 試過就收工；
  * 用它自己那套 95 元字母做進位假設：群長 4–8 × 每群 3–6 位元組 × 兩個位元組順序 × 起點偏移 0–4 =
    **200 組**，其中 120 組在第一群就溢出、80 組解得開但前 64 位元組放不進任何已知的位元組碼 magic
    （Lua 5.1 的 ESC+`Lua`、Luau 的 ESC+NUL+`Luau`、LuaJIT 的 ESC+`LuaJIT`，再加 ELF、PE、zip 這六種 magic）、
    **命中 0 組**；
  * 「逐字元位移」那一類（把 95 元字母整體平移 k 位，k = 0…94）× 最窄那組配置（4→3 大端）= **95 組**，
    95 組全部溢出、命中 0。
  這棵樹的兩台讀者也照實拒絕：`luau-decompiler` 的 `info`／`disassemble`／`diagnose` 一律
  `Error: unsupported bytecode version 76 (expected 3-9)`（76 是 `L` 那個位元組被當成版本號），
  `validate` 把它當源碼讀、回「missing `end` for `do` opened on line 1」。
  所以指令槽那一路卡的地方和提升器自己喊的是同一層（v15.1 那套 method-based state-machine 佈局），
  **不是容器少解了一步**；這一格照【第5步補充 G】記在已知限制，不準蓋成深度前進。
  還沒試過的兩條留給明天（老實列在這裡，不是已做完）：字母表不是「位移」而是任意排列的那一族、以及把
  `LPH>` 之後的標頭欄位先當整數讀、用它給的長度去反推群長。
  全輸出：`scratch/p691_blob_probe.log`。


- **少了一個執行環境，交付的狀態就會從「完全還原」改成「部分還原」，這是 2026-11-06 起刻意改的（#313）。**
  之前 `unluac`（Java）這一類「要有宿主執行環境才註冊」的引擎，在沒裝的電腦上是**整台消失**，而下游沒有任何
  一層分得出「那台讀者沒跑」與「那台讀者跑過、沒找到東西」。實測同一支 1,602,043 B 的 Lua 5.1 位元組碼：
  有 Java 那一側交 2,081,849 B（md5 `cf8d5faf4f5a…`）寫「部分還原」、無 Java 那一側交 1,753,537 B
  （md5 `19f58dfb94c5…`）卻寫 **`FULLY_RESOLVED (完全還原)`** —— 少 328,312 B 的那一份反而宣稱得更滿
  （`scratch/p689_jar_ab.log`；今天重跑：`scratch/p690_cap_ab.log`、`scratch/p690_neuter_A_*.txt`）。
  現在派工把「棒次表點名、這台電腦卻沒註冊」的引擎鍵經 `DEOB_ENGINES_MISSING` 交給判詞，判詞只準一件事：
  **不再寫完全還原**，並把少了哪幾台寫在交付自己那行 `-- 缺少讀者:`（中英兩側、最多列 8 台、超過就
  `(+N more)`）。代價要講明：同一支檔在**沒裝齊的電腦**上現在會回報「部分還原」，看起來比昨天差 ——
  那是把原本就不該給的保證收回來，不是交付變少。**退步的一側只有兩格**：有 Java 那一側逐字沒動（今天重跑
  的 md5 與 11-05 相同，實證 `scratch/p690_cap_ab3.log` 的 PASS），沒 Java 那一側多出來的只有檔頭那幾行
  （1,806,602 B 對 1,806,115 B，差 487 B；腳本本體逐字相同的實測在 `scratch/p690_neuter_A_diff.log`，
  兩份完整交付留在 `scratch/p690_neuter_A_guarded.lua`／`…_unguarded.lua`）。使用者要做的事寫在那一行裡：
  補齊執行環境、或換一台裝好的電腦，把**原本那支混淆檔**再拖進來一次。`--all` 把本機註冊的全部跑一遍，
  那裡頭沒有「點名卻缺席」這一回事，所以不追加這行；**`--order` 今天起也在封頂範圍內**（2026-11-06 三方審查
  Q9：昨天那個 1,753,537 B 卻寫 FULLY 的形狀，正是用 `--order` 測出來的——使用者自己點名的棒次裡有讀者的
  名字而機器上沒有，那一步照樣根本沒跑）。實測兩側都在今天重跑過（`scratch/p690_order_cap.log`，
  CHECKS PASS）：`--order unluac_rs,jte_dec,clua_decompiler,unluac,main_launcher` 與預設棒次在無 Java
  那一側交回**同一份** 1,806,602 B／md5 `b9796873f5ed…`，兩側都帶 `-- 缺少讀者:` 與 console 那行
  `[缺環境]`。console 現在還多印兩行事實：一是查過了什麼（PATH 裡找不到 `java`；jar 檔在不在由選單
  `[2]` 工具檢查講），二是下一步按哪裡（選單 `[8]` 抓可攜版執行環境、抓完別關那個視窗，再用 `[1]`
  重跑**原本那支混淆檔**）。要驗證這一格有沒有真的送到使用者眼前，看 `scratch/p690_order_cap.log`
  裡 `[缺環境]` 下面那兩行——那是無 Java 那一側重跑出來的 console，不是我推的形狀。
  **這一道的邊界要講明（Q11）**：它只看「棒次表點名過的鍵」。上游存在、但沒進任何棒次列的工具
  （`luadec`、`de4lua`、Luraph v11 那個 Java jar、`luraph_v14x_fork`）不在這裡 —— 它們不是「棒次少了」，
  是本來就要使用者自己點名，名單在 `--list` 與本檔的「只手動點名」那一類。**第二套棒次也照樣封頂**（Q10）：
  剝殼後露出的那一份是另一種 kind 時，派工為它另排一套棒次，那套裡點名而本機沒註冊的鍵會併入同一個清單、
  console 多印一行 `[缺環境]`；但要老實說——今天無 Java 那一側跑了 3 支多層候樣本，`[多層]` 這一支
  **一次都沒有觸發**（`scratch/p690_order_cap.log` 的 Q10 段：`[缺環境]` 全為 0 行），全 scratch 的歷史
  log 也找不到觸發過的輸入，所以這一路的封頂只在函式層（`absent_readers`）有測試釘著，端到端是 unknown。
- **Luraph v15.1 那種 method-based state-machine VM，這一棵樹讀不了。** 2026-11-06 拿一支 312,087 B 的
  v15.1 真樣本實測：偵測正確（`Luraph v15 (1.00)`），但提升器自己報「this build uses a VM layout the lifter
  cannot read (no closure makers / dispatchers found; likely a method-based state-machine VM)」，instrumented
  那條路停在「aborted: endless loop in the script's own code (no environment access)」，交付 785 B 行為追蹤
  （`scratch/p690_moondiety_run.log`）。今天沒騙自己說這被解決了：新進場的 `narsil_inspect` 能把那份源碼裡的
  **載荷 blob 原封抽出**（同一支檔 212,365 B）＋列出全部字串常數，那是下一棒要吃的東西，不是還原後的程式。
  既有那三支 v15 樣本的深度沒有因此改變（`scratch/p690_depth.log`）。

- **`opsleuth` 只修得齊「同一張表一起交進來」的檔案。** 替換表是從觀測到的指令形狀推出來的，逐尺寸實測
  （同一批上游 5.1 語料、seed 7，記錄在 `scratch/p688_opsleuth_batch.log`）：7 支一起 → 38/38 欄全對；
  6、5、4、3 支 → 都只推得 37 欄，其中 36 欄對（那 1 欄是 53 號被推成 `NOT`）；2 支 → 32 欄、29 欄對；
  1 支 → 27 欄、24 欄對。**而錯的那幾張表修出來的檔案照樣通過上游自己
  的 `verify`、照樣被反編譯成通順的文字**，也就是「看得懂卻是錯的」——這一棵樹對那件事的處理一律是不交付，
  所以外層在表推不齊時非零結束、不寫任何檔案，並請使用者把同專案的其他位元組碼放進同一個資料夾再拖一次。
  只拖一支被重新編號的檔案時，今天這一棒幫不上忙，這是實測出來的限制、不是接線漏了。
- **`opsleuth` 不接 LuaJIT 2.1。** 同一形狀實測：62/85 欄、18 個這批語料根本沒用到的作業碼永遠推不出、
  5 欄接到別的指令（MULVN/MULNV、ADDNV/SUBNV、UNM/NOT、DIVVN/MULVN、NOT/ISEQS）、修好的 7 支只有 1 支
  與 stock 相同，而 `verify` 仍報 7/7 通過。這一棒在 LuaJIT 的檔頭前直接拒絕。
- **`tovek_dec` 讀得動 v4／v6／v12 那幾支，讀不了 v3，而且「點名它」在本地看得到的語料上不會改變你拿到的那份
  交付。** 2026-11-05 的對打用**同一種位元組比同一種位元組**（`scratch/p689_tovek_ab2.log`：兩側都走這條樹
  自己的派工、都讀派工宣告的 `*.out.lua`；之前那版拿它裸 stdout 的 15,274 B 去比我們交付裡含檔頭的
  40,138 B，那個比較不成立，已作廢並留在 `p689_tovek_ab.log` 供核）：29 支裡，點名它之後**變多的 0 支、
  變少的 0 支、逐字相同的 29 支**，兩側合計都是 38,652 B。原因在排名規則本身：它交回的是較短的那份文字，
  而現行的 `result_score()` 選較大的那份，所以它永遠當不上交付。它實際留下的是**每一步自己的檔案**
  `檔名_tovek_dec.lua`（跟交付放在同一個輸出資料夾）——`loop_v12.luac` 那一份是 144 B、留著 `sum`／`i`／`n`
  這些原名，而當選的那份把名字換成 `v1`／`v2`／`v3`。**所以「點名它」的正確說法是：多拿到一份保留原名的
  旁證，不是換掉桌面那份交付**；要把名字這件事變成排名的一部分，得先動 `result_score()` 的計分，那是另一件
  事、今天沒做（列在下面仍開著的那類限制）。它讀不到的部分也照實報：29 支裡 22 支是 BCVersion 3，上游的
  lifter 沒有實作這一段，它直接回 nom 解析錯誤、結束碼 1、stdout 一個字都不給；三支 v12 裡它收了
  `callheavy_v12_fboff.luac`（「deserialize: Parsing requires 1 bytes/chars」）。它交得出文字的那 6 支
  每一份都過 `bin\luau-ast.exe` 那道「只解析、不執行」的閘門（實測 6/6，見同一份 log 的 `parse` 欄）。
  另：它也是 msvc 目標建置，需要 `VCRUNTIME140.dll` 與 UCRT（與 `luad.exe` 同一類需求，不是新的依賴類別）。
- **Luraph v15 交付裡的「守恆三元組」那行現在不需要任何開關就會寫進去**（2026-11-05）。它之前只
  在 `DEVIRT_DEBUG` 打開時才落地，於是每日深度尺必須把那個環境變數一起打開才能讀到它，而同一個
  開關也會把除錯用的 `-- VM … root proto #…` 標註一起塞進產出；那些標註那時仍跟 trace 順序走，所以
  同一支 9eccab 在 2026-11-04 那兩份 log 量到 **454,739 B（`scratch/p688_depth.log`）與 454,746 B（`scratch/p688_depth_published.log`）**兩個數。**這兩個數量的其實是同一棵樹**：當時那支深度尺的 `--zip` 只把包的 md5 寫進 ledger，量測照樣跑當下這棵開發樹（2026-11-05 抓到並修好，`--zip` 現在真的解壓、真的量包內那棵，同一包重量的實測是 450,311 B）；那 7 B 的差是開關下那行除錯標註 `-- proto t71` 對 `-- proto t179`（trace 計數器），逐行 diff 兩份交付只差這一個標籤、其餘逐字相同。至於「+380 對 +387」那是**對 11-02 基線的跨日差**、不是兩棵樹之間的差，兩者不要混著講（蘇格拉底 Q3 抓的就是這個）。同一支檔在**同一棵樹**
  跑兩次的逐字相同，是 2026-11-04 用另外三份 log 證的（`scratch/p688_repro2.log`：450,311 B／md5
  `e9dfa356…` 三次相同，其中一次是 4 台讀者併發）。
  現在那一行講的是「這一份交付自己 captured／lifted／never entered 各幾支」的結構事實，跟著交付走，
  而且同一行自己寫清楚**該讀哪個數**（中間那個可以大於第一個，因為它數這輪抬升完成的所有原型體；要讀的是
  最後那個）。同一輪還把第二件事也移出開關：**被排除了哪些載入器原型體**（`-- (Luraph loader VM …, 27 protos:
  not part of the script, not lifted)`）——之前一份自己寫著「完全還原」的使用者檔案看不到這行，讀的人無從知道
  那個 1 是排除了 27 支之後的 1（蘇格拉底 Q7）。深度尺改用與使用者完全相同的那條路量（不帶任何環境變數，
  環境裡若還帶著 `DEVIRT_DEBUG` 它會直接 FATAL），並在 `tests/test_auto_decompile.py` 的
  `t_the_conservation_triple_reaches_the_users_file_with_no_debug_switch` 裡同時釘住五件事：那行在、
  那行自己解釋讀哪個數、載入器排除那行也在、行首的 `-- VM … root proto #` 除錯標註不在、同一支檔跑兩次
  逐字相同。
  後綴不是隨機的——它是那個原型體**自己記錄下來的內容**摺出來的雜湊，所以同一支檔案連跑兩次現在逐位元組相同
  （2026-11-04 實測：449,936 B／449,928 B 兩個 md5 → 三次跑同一份 450,311 B md5 `e9dfa3567ccfc0702041bcb8380e7380`，
  其中第三跑是**另外 4 台讀者同時在跑**的環境下交的，`scratch/p688_repro2.log`）。同一份報告也量到
  「兩支內容摺到同一個名字」時會各佔一個識別符（第二支帶 `2` 後綴），因為交檔每支原型體是一個
  `local function`，同名會讓後面的那支蓋掉前面那支的本體。代價是**跨日的交付 md5 一定會變**，
  所以比對舊日交付時要遮掉識別符再比：遮掉 8 處識別符、再把它今天多出的那一行說明拆開算之後，
  11,336 行的多重集合與 2026-11-02 那兩份**完全相同（差 0 行）**——也就是說除了命名與那行說明，
  本體一個字都沒變。

- **代價：`hercules` 少認兩種寫法。** banner 列行錨定之後，`-- Protection: Hercules` 這種「同一行中段才出現品牌名」
  的註解不再點名；token 列的引號斷言之後，把水印**當成字串常數**存放的殼（而不是作為碼寫出來）也不再點名。
  這是**故意**的：那兩種寫法在碟上唯一的真實來源就是上游產生器自己的源碼，把它收進表等於把品牌扣在工具源碼上。
  真殼只要把宣告寫在行首或把巨集真的呼叫出來就照常命中（4 支真檔量過）。
- **本輪沒動的三桶**：說明檔那 3 支（兩支 `SOURCE.txt` 是我們自己寫的來源記錄、一支 `.NET` 建置清單）
  仍在 `decompiler-tools/` 唯讀紅線內，且只有在把整個工具目錄當成輸入去掃時才看得見；
  `moonsec` 名詞列裡那個裸 `MoonSec` 選項仍偏寬；`scan.own_header_lines` 18 條重新量過是
  **活 3／死 9／無樣本 6**（`scratch/p349_shape_deadness.log`＋`.json`），死條與無樣本條留給下一輪，
  其中 `^-- reconstructed from` 的「無樣本」是**採樣缺口**、不是死證的——那一行的樣本要等下一次真的
  用它作開頭才收得到。

## 2026-10-18 那一輪（晚上）：沙盒補齊 LuaJIT 的 `bit` 與 Lua 5.1 的 `collectgarbage`（#311）

`[11]`→`[12]` 往返量測裡，`ironbrew2` 與 `zero_offline` 交回的可讀位元組一直被**沙盒缺一層函式庫**封頂。
機制不是「那個名字是 nil」：沙盒對**沒建模的全域名**給的是一個 truthy 的函式代理，於是殼裡 `bit.bxor(...)`
取回 **userdata 而不是數字**，`for` 的邊界拿到 userdata 就停在
`Script:37: invalid 'for' limit (number expected, got userdata)`，後面的 `print` 一行都不執行——
交付檔裡只剩四行代理垃圾加一行停止原因。

- **動了什麼**：`runtime/envlog.luau` 補進 `E.bit`（LuaJIT 那一套：`tobit`／`band`／`bor`／`bxor`／`bnot`／`btest`／
  `bswap`／`lshift`／`rshift`／`arshift`／`rol`／`ror`／`tohex`；結果一律折回**有號 32 位元**、負數位移代表反向、
  `tohex(x, 0)` 回空字串），並讓 `E.collectgarbage` 回答 **Lua 5.1 的選項集**而不是 Luau 原生那五個。
  直接把宿主交回去是不夠的：宿主對 `stop`／`restart`／`step`／`setpause`／`setstepmul`／未知選項**一律拋錯**
  （實測六項 `pcall` 都回 `false`，`scratch/p676_hostcg.luau`），那等於把錯誤留給殼。
- **同一份殼位元組的 A/B**（`scratch/p675_ab311.py` → `p675_ab311.log`）：`[11]` 每輪重新洗牌（同一支殼 14,784→14,806 B），
  所以跨輪比位元組數無效；這支量測把**已落碟的同一份殼**分別交給改前的安裝副本與改後的開發樹，兩邊都走完整真實入口。
  `ironbrew2` 924 → 553 B、非空行 4 → 1，改後那份**沒有**停止行，內容是探針自己跑出來的
  `print("sum=66 fib10=55 idx=10")`；`zero_offline` 811 → 719 B、5 → 1；其餘六台 md5 逐位元組相同。
- **代價寫在同一個地方**：`readable_bytes` 口徑的 8 台合計 14,302 → **13,839**（−463 B）。少掉的是代理垃圾，
  留下的是程式自己那一行輸出；在計分表上這是一筆下降，所以指數用 `strength_index.py --replace-today` 補算並如實揭露。
  **沒有**動權重、探針語料或分母——那三者是紅線。
- **下一輪會用到的偵測線索**：把 `bit32` 從沙盒拿掉、餵同一份 ZERO 殼，它不再停在原本那一行，而是**更早**死在
  `invalid argument #3 to 'writeu8' (number expected, got userdata)`（`scratch/_p676_hyp/`）。
  同型缺陷的訊號是**停止位置變早**，不是變壞；而 `X and X.f or 退回值` 那種寫法在沙盒裡永遠不會走退回值那一側。
- **守衛證明**：`scratch/p676_audit311.py` → `p676_audit311b.log` 逐個拆掉這輪新增的 6 道守衛
  （`E.bit` 不註冊、`collectgarbage` 交回宿主、`tobit` 不折有號、`bswap` 變恆等、`arshift` 變邏輯右移、負位移不反向）
  → **6/6 變 RED**，還原後探針 53 案全綠、envlog md5 逐位元組一致。第一版只有 5/6，原因在**審計自己**：
  `scratch/p675_bitcheck.js` 把 `CG_*` 那幾行只印不計分（只有含 `CHECK` 的行進 `CHECKS=`），
  所以 `collectgarbage` 那一維永遠不會紅；補進 Lua 5.1 選項斷言（36 → 53 案）之後才量到真的 RED。
  那是探針的缺陷、不是產品的，兩者要分開記，否則下一輪會以為守衛不存在而把它刪掉。
- **測試**：`tests/traceout.test.js` 26 → **28 案**（新增「殼用 `bit.bxor` 時拿到數字而非代理」與
  「`collectgarbage` 的 Lua 5.1 選項集不會把收集器關掉、腳照樣繼續跑」）。

### `zero_offline` 還剩什麼（#311 查證的結論，不是猜測）

IronBrew 那一半已經閉環。ZERO 仍停在 `[string "local _CyvFXi62=......"]:2: attempt to call a nil value`，
而**「缺函式庫」這條解釋這次是被逐項排除的**，每一項都留碟上證據（彙總在 `scratch/p676_zero_diag.log`）：

| 被排除的假設 | 量測方式 | 結果 |
| --- | --- | --- |
| 殼自帶的 22 個槽位有缺 | `p676_zeroslots.js`：在 `_CyvFXi62` 表構造之後插入型別列印，再用 `setmetatable` 代理盯住 nil 讀取 | 22 槽全非 nil，`NILSLOT`／`NILKEY` 一處都沒出現 |
| 環境偵測分支走錯路 | `p676_zerofp.js`：把殼自己那段指紋檢查在沙盒裡重放 | 22 項只有 `subq`（取子串比對 `"we"`）不符；`game`／`Workspace`／`Instance`／`buffer`／`bit32`／`table.pack`／`getgenv`／`getrenv` 全在場 |
| 變體旗標決定解碼路徑 | `p676_zerosweep.js`：槽 21∈{0,1,2,3} × 槽 22∈{false,true} 共 8 種組合釘死 | 8/8 停在同一行錯誤 |
| 缺 `bit32` 才卡住 | `p676_zerohyp.js`：補上／移除 `E.bit32`、槽 4 設 true 或 false | `bit32` 在場時四種設定停在**完全相同**的那一行 |
| 沙盒是唯一跑不動它的宿主 | `scratch/_p676_plain/`：同一份殼餵 Lua 5.1.5 與 Lua 5.4 | 兩邊都是 60 秒逾時、零輸出 |

所以 ZERO 剩餘的天花板在它自己那台 VM 對這份載荷的行為，屬 devirt 那條線（#96／#280），**不是**補一層函式庫能解的。
這一輪也沒有把沙盒的措辭改成「已支援」：交付檔照舊帶著 `-- run status` 那一行與「只是行為追蹤」的檔頭。

## 2026-10-19 那一輪：IronBrew 從「要點名才跑得動」變成拖放就會跑，而且不再假稱全還原（#313）

今天動的是**接線**，不是新的外部引擎：隨附的 Ironbrew 去虛擬化器一直在碟上，但它在
`engines.json` 那一側是 `enabled: false`，而 Python 那側（拖放走的那條 `auto-decompile.py`）
根本沒有它——所以真檔進來時，它連被問都不被問。

- **動了什麼**：
  1. `auto-decompile.py` 多了一種工具形態：不吃 argv、改讀**控制台一行命令**的工程具
     （`Tool(..., stdin_line="deobf -t ib2 -f {input} -o {output}")`）。`{input}`／`{output}`
     一律先 `os.path.abspath` 再組進那行，因為它自己不做 argv 解析、路徑一鬆就讀錯檔。
  2. 它「寫完檔才在未捕捉例外上死」這件事有了專屬交棒規則（`partial_exit=3762504530` +
     `produces="bytecode"`）：**檔案存在而且非空**才交下一棒，並印 `[~] 交出的是一份 Lua 位元組碼（N 位元組）`；
     沒寫檔就 `[X] … 這一步不交結果`。2.7.0 那一版走的就是後面這條（它在寫檔之前丟
     `ArgumentOutOfRangeException`），量測見 `scratch/p679_zero_ib2.log` 段 3。
  3. `src/signatures.json` 補了一條 `where: "token"` 的形狀行：**classic IronBrew（1.x／TMN 那一支）
     完全不寫橫幅**，它的臉是開機那七個別名重綁（`string.byte`→`string.char`→`string.sub`→
     `table.concat`→`table.insert`→`math.ldexp`→`getfenv`）。間隙僅限**分號與空白**；第一版用
     `[\s\S]{0,60}` 時把 LuaObfuscator(Ferib, Alpha 0.10.9) 的一檔認成 IronBrew（它把 `string.gsub`
     與 `string.rep` 插在鏈中間），收緊後兩側引擎在 33,356 檔語料各命中 139 檔／34 份內容、
     兩側命中**同一批檔案**，而那 34 份沒有一份是 IronBrew 家族之外（`p679_ib_classic_fp4.log`、
     `p679_ib_classic_fp5.log`）。
  4. 棒次 `ironbrew -> unluac_rs -> main_launcher` 進 `tool_order.by_verdict.ironbrew2`。
- **量到的差別**（`scratch/p679_zero_ib2.log`，兩檔都是上游隨附的 classic 真殼）：
  接線前那支 14,114 B 的殼交回 **11,727 B 的同一支殼**、頭上蓋 `完全還原`；接線後交回
  **1,597 B**（非註解 273 B）的真實語句（`print("hello world")`、`WORLD = "WORLD"`、那個陣列與那兩個
  function），殼的 rebind 前奏在交付裡**不見了**，狀態封頂在 `部分還原`。
  另一支 5,017 B 同形：11 → 8,034 B 的殼 vs 1,258 B（非註解 82 B）的真實語句。
- **誠實的那一側**：這份去虛擬化器**證明不了**交回的位元組碼是原來的整個程式（它漏掉的語句和它
  還原的語句長得一模一樣），所以註冊時帶 `unproven_lift=True`，拿到它檔案的那一步不能簽 `完全還原`；
  `tests/test_auto_decompile.py` 現在把「哪些列帶有這個封頂」逐列釘死（四列），多一列少一列都會紅。
- **拆衛證明**：`scratch/p679_neuter.py` → `p679_neuter.log`，把今天這 9 個決定各別拆掉一次
  （stdin 餵線、絕對路徑、沒寫檔不交結果、`produces=="bytecode"` 條件、`unproven_lift`、註冊契約、
  品牌行存在、間隙收緊、棒次順序）→ **9/9 變 RED**，還原後 `auto-decompile.py` 與
  `src/signatures.json` 的 sha256 與拆之前逐字相同。
- **沒有做的事**：沒有把 classic 樣本加進 `strength_index.py` 的凍結語料。加進去會讓 `readable_bytes`
  去數**殼的位元組**（段 2 那兩份 8,034／11,727 B 就是殼），那是把量測改回不誠實；
  今天的進展記在 `false_full_claims`（那兩檔從假全還原變成 0）與 `shell_residue_markers` 兩維。
  另外 `oracle.mshq.dev` 那一類「把檔傳到遠端執行」的路徑一律沒走，隨附引擎全離線。
- **測試**：`tests/test_auto_decompile.py` 172 → **176 案**（控制台那一行帶絕對路徑、寫完檔才死的交棒、
  沒寫檔就不交結果、註冊契約與封頂），`tests/test_signatures.py` 25 → **26 案**（無橫幅的 classic 殼由
  那段前奏命名，並逐別名證明「少一個就不像」、多插一個綁定就不像、Ferib 那一支不算）。
## 2026-10-20 那一輪：luau-vmp-deobf 的靜態容器分析進到拖放那條路，您的本體逐字保留（#314）

今天動的是**接線**：`2-deobfuscators/luau-vmp-deobf/` 一直在碟上，但拖放那條路從來沒有問過它。
量過之後可以接的只有它的**靜態分析**那一側，不是它的去虛擬化那一側——細節在下面「不宣稱的事」。

- **動了什麼**：
  1. 新增外層 `tools/luauvmp_analyse.py`（純標準函式庫，不裝任何東西）。它只用那套件的三個子命令
     （`luraph-diagnose`、`luraph -o un`、`inspect`），`PYTHONPATH` 指向隨附資料夾、在暫存目錄裡跑，
     所以不會在您的資料夾留任何中繼檔。`-o un` 那一棒是**前綴**不是目錄，實檔是 `un.vm.lua`／`un.bytecode.bin`。
  2. 註冊成拖放清單上的一棒（`Tool("luauvmp_analyse", …)`，`produces="source"`）。找它時用的條件是
     「套件資料夾在不在」——原先寫成 `_first()` 那種「檔案在不在」永遠找不到一個目錄，這是接線時踩到的。
  3. 棒次只寫在 `src/signatures.json`：`luraph_v15` 變成 `luauvmp_analyse -> main_launcher`，
     `moonveil` 變成 `luauvmp_analyse -> moonveil_deobf -> main_launcher`。它排在引擎**前面**，
     所以它拆出來的東西是給下一棒和給您的證據，不是取代下一棒。
  4. 交付形態是**附加**：您的程式本體一個位元組都不動，只在檔尾多加幾行 `--` 開頭的 Lua 註解；
     拆不出載體時結束碼 4、**不寫任何檔**（不交一檔只有註解的空殼）。
- **量到的差別**（基線是**已發布的那棵樹**，不是開發樹；`scratch/p680_after/` 對 `scratch/p680_base_inst/`）：
  - Luraph v15 真檔（222,134 B）：多交一份 **222,538 B**（本體逐字保留，附加 2 行／404 B），內容是
    `detected=yes layout=two-stream-legacy 有效 LPH 串流=2`、VM 直譯器原始碼 **152,453 B**、
    承載位元組碼 **139,637 B**。那兩段都是**殼**的一部分，所以寫在註解裡的是這句話，不是「還原了 292 KB」。
  - MoonVeil 樣本（93,317 B）：多交一份 **93,802 B**（附加 3 行／485 B），內容是**分派迴圈 4 個**、
    辨識出 **176/256 個槽、31 種不同作業碼**、字串解密副程式 `wf`（166 個呼叫點、158 個可印出）、
    以及從這檔自己的直譯器推出的**逐樣本密鑰 109、3040917724、997324294**（不是內建表）。
  - 下一棒的交付**沒有變差**：Luraph 最終輸出 449,928 B vs 基線 449,932 B（±4 B 是 Luraph 那一棒
    自己的非決定性，2026-10-19 記過同形前例），MoonVeil 中間檔 50,048 B、最終交付 37,759 B 與基線
    **逐字相同**；兩邊狀態都還是「完全還原 0、部分還原 1、未還原 0」。
- **這一輪不宣稱的事**：
  - 這支工具**不去虛擬化**、**不多還原任何語句**。所以它註冊時 `unproven_lift=False` 不是漏寫——
    它宣稱的東西為零，就不需要封頂；真正該封頂的是它後面那幾棒，那幾棒的封頂沒有動。
  - 它的去虛擬化對我們的語料是**倒退**，不是沒有：MoonVeil 那檔它只還原出 **1 個 prototype／395 B**
    且字串全留加密態，而我們自己的路交 48 個 prototype／50,048 B。它的 `luraph` 那一棒跑完不產出任何還原語句
    （v15 的分派器它認不得）。
  - 它隨附的 `profiles/moonveil-1.4.5.json` **不能**拿來釘我們的檔：同一檔它自報的逐樣本推導與那份
    profile 在 175 個槽裡 **172 個不一致**。今天沒有把任何 profile 當 ISA 依據。
  - 要 Lune、要執行器 dump 的那些子命令**沒有**接；`lua.expert` 那條上傳路徑**沒有**用；全程離線。
  - **沒有**把這兩份容器分析加進 `strength_index.py` 的凍結語料去湊 `readable_bytes`：那些位元組是殼的
    形狀報告，加進去就是把量測改回不誠實。今天的進展記在深度那一側（逐樣密鑰＋176/256 槽）。
- **隨附資料夾的出處缺陷**（今天查出來的，不是今天造成的）：`luauvmp/luraph_constants.py`（19,983 B）與
  `luauvmp/luraph_dumpdevirt.py`（4,548 B）在上游 main、9 個分支與全部 33 個 `refs/pull/*/head`
  （481 個 commit）裡都不存在。同名 178 檔有 170 檔在行尾正規化後逐字相同、8 檔內容不同、上游另有 8 檔
  不在隨附樹。今天**一個位元組都沒改**它們，只把實測差異寫進 `2-deobfuscators/luau-vmp-deobf/SOURCE.txt`
  （那個資料夾之前沒有任何出處檔）。
- **拆衛證明**：`scratch/p680_neuter.py` → `p680_neuter.log`，把今天這 6 個決定各別拆掉一次
  （接線條件、誠實措辭、棒次順序、沒分析到也交檔、本體改成加在檔頭、控制台那行去掉 `[實測]`）→
  **6/6 變 RED**，還原後三個檔案的 bytes 與拆之前**逐字相同**（`restore-identical=True`）。
- **候選查證**（今天過不了閘門、所以沒進來的）：
  - `Luraph-v11-Deobfuscator`：**就是碟上已有的那個資料夾**，再收只是放兩份；而且它沒有 LICENSE 檔
    （授權閘門）、要 Java 8、只吃 v11.5–11.8.1，我們語料裡沒有一支 v11 樣本可以給它跑，
    `src/signatures.json` 的 `luraph_v11` 那一列到今天還是 `["main_launcher"]`。
  - `De4Lua`（ISC，TypeScript）：它自己的 build 腳本會 `git pull` 並且往全域 `npm` 裝東西——
    這同時碰到「不改全域環境」與「下載只走釘死的 https 快照」兩條線，所以只量、不收。
  - `luadec/bin`：裡面只有 `.bat`／`.lua` 小幫手腳本，沒有可編譯的本體（`lua-5.1/` submodule 在 zip 裡是空的）。
- **測試**：`tests/test_auto_decompile.py` 176 → **180 案**（註冊契約與措辭、棒次順序、
  拆不出載體時不交檔、本體與橫幅逐字保留），`tests/hygiene.test.js` 與 `npm test` 全綠見本輪報告。

## 2026-10-21 那一輪：luau-protect 的載體現在拆得開字串與指令清單（#315）

`decompiler-tools/1-bytecode-decompilers/luau-decompiler` 從 2026-10-05 就在碟上，它除了反編譯器
還附一支**保護器** `bin/luau-protect.exe`（上游 crate `luau-compiler`，把源碼編進它自己的
register VM）。這一支在樹裡但從未接線：`src/signatures.json` 沒有一列認得它，所以它的產物被當成
普通 Luau 源碼走到主管線。實測接線前（同一支 25,181 B 的 `--max` 產物）：交回的是
**660 B 的行為追蹤外殼、UNRESOLVED**，裡面一個字都讀不出來。

| 項目 | 隨附與授權 | 今天量到的 | 交付語意 |
|---|---|---|---|
| **luau-protect**（`1-bytecode-decompilers/luau-decompiler/bin`，上游 crate `luau-compiler`） | 上游 MIT、commit `ee07098c31e11601a9ca434bc12932a4ded65f7b`（2026-09-21，2026-10-21 用 `git ls-remote` 重釘與進樹記錄逐字相同）。**上游一個位元組都沒改**；本輪只補了那個資料夾缺的 `SOURCE.txt`（2026-10-05 進樹時慣例還沒開始，這是補的出處檔，不是改工具） | 新工具 `tools/luauprotect_unpack.py`（純標準函式庫）：寫法來自上游自己的四份原始碼（`obfuscate/constants.rs`、`emit/mod.rs`、`emit/runtime.rs`、`vm/opcodes.rs`），不是猜。實測：`--seed` 釘 424242 的 `--max` 產物（25,181 B）**逐字取回種子 424242**；常數池 28 條還原出 11 條可印明文（`"MeiTuan Happy Dog"`、`"welcome to the arena"`、`"X-Secret-AB7C9D"`、`"accepted for "`、`"print"`、`"Name"`、`"Rex"`）＋ 12 條數值（`bit32.bxor(A,B)` 與 `(L+R)` 兩種 7A 寫法都折回原值）；4 個原型、236 節指令、20 種作業碼全部按**這一包自己分派樹**的編號譯成上游正規名稱（`--permute` 那一層被讀回來，不是假設成 identity）。五種等級都跑過：base 22,762 B／125 節、`--max`／236 節、`--no-encrypt` 21,339 B（自己回報「沒有加密層」而不是謊稱解過）、`--permute` 22,818 B、`--flatten --junk` 24,576 B（11/14 可印——那 3 條是 Phase 4 的誘餌常數，它照實標成不可印而不是悄悄丟掉） | **不去虛擬化、不重組語句**：交回的是原檔逐字保留＋檔尾 `--` 註解（本輪探針量到附加 276 行）。它不帶 `unproven_lift`，因為它對自己沒宣稱的事不會蓋章。棒次是 `luau_protect -> luauprotect_unpack` **只有一步**：鏈上主管線的那一版實測會把 36,208 B 的分析檔換成 665 B 的追蹤外殼（`luast` 那一列記過同一種失效——排序偏好的是小外殼而不是真檔），所以不鏈；兩側數字都留在 `scratch/p681_lp/` |
| 完整性（這一條是它的拒交契約） | — | 上游的設計是「改一個位元組 → 摺疊值變 → 取回錯種子 → 解出亂碼」。本工具把同一件事變成**不交檔**：對 `--max` 產物逐字翻動一個跳脫位元組，6/6 次都是結束碼 4、**不寫任何檔**、並說明原因（作業碼位元組不在這一包自己的分派樹裡） | 所以它不會在種子對不上時交出一份「看起來很確定」的指令清單 |
| 偵測規則的偽陽性 | — | 新列那兩條形狀（`banner` 認 `-- Generated by luau-protect v\d`、`token` 認 `_P` 那串的載體形狀）在本樹 **2,971 支 `.lua`／`.luau` 裡 0 命中**，而且 Python 的 `re` 與 JavaScript 的 `RegExp` 對四個輸入（三支真產物命中、一支普通源碼不命中）答案逐字一致（`scratch/p681_sig_check.log`） | Node 那側 `detect()` 對「沒有 JavaScript 外掛的品牌」照舊回 `generic` 並且把品牌寫在 label（`luau-protect v0.2.0 …`），這與 MoonVeil 那一列記錄的分工一致：**名字是 Python 表的工作，路由也是**；`engines.json` 這輪一個字都沒動 |

- **測試**：`tests/test_auto_decompile.py` +5 案（註冊契約與措辭、**棒次只有一步而且這個「一步」是量出來的**、
  離線重建真載體後要求「給它的種子＝它回報的種子」＋源碼每個字串逐條回來＋本體逐字保留＋附加的每一行都是
  `--` 註解、無橫幅時不交檔、翻動一個位元組時不交檔），`tests/test_signatures.py` +1 案
  （真產物在 Python 側點名 `luau_protect`、普通源碼照舊不點名、附加分析後**仍然點名同一個品牌**）。

## 2026-11-07 那一輪：被排除的載入器原型體現在會擋「完全還原」，Luau 那一格把上游自己的證據池接上

p690 交下來的那顆頭號缺陷是**一個 411 B 的交付檔自己簽 `FULLY_RESOLVED`**，而它自己的第 7 行寫著
`27 protos: not part of the script, not lifted`。這一輪改的是判定，不是措辭；下面是今天量到的東西。

### 動了什麼（只有四個檔案，判詞只動一個地方）

| 檔案 | 與 11-06 出貨那包相比 | 內容 |
|---|---|---|
| `src/status.js` | `3240b8ab2f5e` → `286985cbfd67` | 新 `EXCLUDED_PROTOS` 那條正則與 `excludedProtos()` 計數；判定那行多一個拒絕條件；檔頭多兩行（數字＋理由）。**方向只有更嚴**：沒有任何拒絕條件被放寬 |
| `src/i18n.js` | `f600ecf3473d` → `6fb1c67bd042` | `hdrExcluded`／`hdrExcludedWhy` 兩語；中文那句先講「這一行不是錯誤代碼，也不需要另外裝任何東西」 |
| `auto-decompile.py` | `8636598a1d65` → `15bb3acc7c66` | `{runstore}` 佔位符＋`run_store()`（系統暫存、`atexit` 收掉）、`luau_dec` 那棒接 `--opmap-cache`、新工具 `luau_diagnose` 註冊；措辭裡那個 2.9 秒也改成本輪實測的 3.6 秒 |
| `tools/luau_diagnose.py` | 不存在 → `cf1f20c7bc1d` | 上游 `diagnose` 子命令的外層（純標準函式庫），兩種零分開放 |
| `deob.js`／`src/ownreport.js` | **逐位元組相同**（`d08e3e47f632`／`bd0b53a0c2e9`） | 品牌降級、`remoteStatus`、`liftCapStatus` 這一輪一行都沒動——所以「完全還原」的定義今天只在 `src/status.js` 變嚴 |

### 真檔那一格（頭號缺陷）

同一支 `sample\5ae248d6527b5c01.lua`（170,950 B，真 Luraph v15）：

- 411 B `FULLY_RESOLVED` → **901 B `PARTIALLY_RESOLVED`**（`--lang en` 那一側 **868 B**）。
  差的 **+490 B 全在檔頭**；**能還原的內容零成長**——本體仍是 `print("hello")`、
  `conservation: 1 protos captured, 1 lifted, 0 never entered` 一個字都沒變。這一輪買到的不是
  更多的碼，是**一個不再撒謊的簽章**。
- 改之前先掃：三棵樹 148 份交付形狀的檔案裡，**91 份**（5 種 md5）既帶那句又自簽 FULLY。
  改之後把這 91 份**逐份**用今天出貨的判定器重新計分（是 re-score，碟上那些舊檔沒有被改寫）：
  **91/91 判 `PARTIALLY_RESOLVED`、每份 counted=27**；同一個判定器對「沒有那句話的文字」照樣回
  `FULLY_RESOLVED`（負控制，證明這不是無條件降級）。log：`scratch\p691_review_followups.log`。
- 那句話的來源也查過了：它是**這一輪對輸入的判斷**，不是已證明的載入器性質——真檔裡被排除的數有
  27 與 30 兩種，而寫這句話的只有 `core\obfuscators\luraph_v15\devirt.py` 一支（掃描計數見上 log M4）。
- 三條路徑都不會把它靜默歸零：預設／`--no-astclean`／`--no-beautify`／`--lang en` 四份交付**都仍含
  那句話、計數都仍是 27、都不簽 FULLY**（M2，4/4）。
- 開關換了也不洗白：`DEVIRT_DEBUG=1` → 992 B、仍計 27；**`DEVIRT_LOADERS=1` → 交付 1,360,036 B、
  那句話不再出現（計數歸 0）、`conservation` 那行也沒了，狀態照樣 PARTIAL**。那 1.36 MB 是**載入器
  VM 自己的碼**，不是使用者的程式變大了，本輪不把它記成深度前進。

### Luau 那一格（今天的內容成長）

- 引擎那一步（`luau_dec`＋`--opmap-cache`）：一支 12,314 B 的 v4 chunk 由 16,734 B 變成 **30,422 B**；
  29 支對打裡 28 支逐字相同、沒有任何一支變少（`scratch\p691_luau_cli\per_file_pool_ab.json`）。
- 這輪把「變大是不是變好」量到結構層（`scratch\p691_pool_correctness.log`，6/6）：代碼行 604→885、
  `function` 31→47、控制流字 82→153、**上游自報的 protos 兩側都是 32**（沒有憑空多出原型體）、
  兩側都過本樹自己的只解析閘門 `bin\luau-ast.exe`（rc=0），而且同一份 pooled 連跑兩次
  **md5 皆 `455a6b03ab24`**。沒做的那格也寫明：沒有真的執行兩份產物比對 stdout——那要在沙盒外跑
  使用者的碼，本專案不干。
- 交付吸收率（`scratch\p691_pool_survival.log`，6/6）：整條鏈的交付 15,248 B → **26,372 B**＝
  引擎那 13,688 B 裡有 **11,124 B（81.3%）**留到讀者拿到的那一份；代碼行 +283、函式 +16 全數存活。
  中繼檔與交付之間那 4,050 B 的差**是縮排**（前導空白 8,976→4,494），扣掉空白後的內容量反而
  18,153→18,331 B；交付裡「不是引擎自己寫的」註解行兩側都只有 2 行——**沒有靠加註解灌水**。
- 可重現性（含上一輪遺留的那格）：`sample\5ae248d6527b5c01.lua` 同檔兩跑 **md5 相同**
  （`852b1c6f2993`／901 B，`scratch\p691_repro.log` 2/2）；**4 台同時跑同一支也 4 份同一個 md5**
  （`scratch\p691_repro_concurrency.log` 3/3）。早上一支探針回報的「0/2 成功、無交付」不是樹壞了，
  是**拆衛視窗**（`src\status.js` 被刻意改成語法錯誤的那幾秒）；`scratch\p691_broken_window.log`
  在 5 秒內重現同一形狀、6/6 通過，並把這條紀律寫進工具：拆衛時必須拿
  `scratch\.deob_window_lock.json`，視窗未關之前任何鏈跑／閘門用
  `python deob_window_lock.py run -- <命令>` 起跑會被當場拒絕。

### 新工具 `luau_diagnose`（第 4.4/1 步那「一支真的能用」）

見上面引擎表那一列與 `decompiler-tools\README.md` 那一節；數字：29 支 3.6 秒、1 條可證明缺陷、
28 支兩個計數為 0（其中 3 支 BCVersion 12 是**上游沒模型**，`verified_clean=false`）、
真 Luraph 源碼被拒時**不交檔**（上游那種拒絕的結束碼是 0，由我們這一側擋）。
它是報表工具、**不在任何棒次列裡**，要用 `--order luau_diagnose,...` 自己點名。

### 拆衛與閘門

- `scratch\p691_neuter_audit.log`：**CHECKS=8 PROVEN=8 → ALL GUARDS PROVEN**。今天 5 個守衛、
  6 個拆衛格（A/py、A/js、B/js、C/py、D/py、E/py）＋2 格還原檢查；每格都是「拆掉→那一支命名的測試變紅→
  還原後逐位元組一致」。
- **今天抓到的一個自身缺陷（測試根本沒被跑到）**：本輪新寫的兩支 python 案例被加在
  `tests\test_auto_decompile.py` 那行 `raise SystemExit(main())` **之後**。Python 執行到那一行就交給
  派工器，下面那兩個 `def t_` 從來沒有存在過，所以 `npm test` 印的是老老實實的
  `209 tests passed`——**數字是真的，coverage 是假的**；而「點名跑那兩支」（拆衛 Audit 正是這樣跑）
  看起來全綠，剛好把這個洞藏起來。修法不是只把它們搬上去（已搬），而是多一條結構守衛
  `t_no_case_is_defined_after_the_suite_runner`：它把「檔裡寫了幾支 `def t_`」與「模組實際收了幾支」
  逐名比對，並要求 runner 之後不能再有案例。`scratch\p691_pysuite_guard.log`：這棵樹現在
  **212 tests passed**。拆衛格 E 證的就是這條守衛：把一支案例放回 runner 之後，它立刻變紅
  （`這些案例定義在 runner 之後，永遠不會被跑到：['t_neuter_moved_case_...']`）。
- 今天有兩件事不是靠拆衛證的，寫清楚：opmap 的**內容正確性**由 `p691_pool_correctness.py` 與
  `p691_pool_survival.py` 證；v15.1 blob 沒有任何「已解出」的宣稱要守衛，因為今天那一格的結論是
  **天花板**（下面那段）。
- v15.1 那個 212,365 B 的 blob 假設空間由 24 行拓到 **295 組**（12 次標準編碼×4 個起點偏移、
  200 組進位假設、95 種字母整體平移），**命中 0**；本樹兩台讀者一律 `unsupported bytecode version 76`。
  現在 log 逐組都印得出來，不再只印溢位那一類（`scratch\p691_blob_probe.log`）。

### 這一輪不宣稱的事（記在已知限制，照【第5步補充 G】）

- **強度指數那一維 `false_full_claims` 是一把壞尺，今天沒有替它掩護。** 它比的是「交付自報狀態」與
  「交付自報的 conservation 三元組」是否自相矛盾；那 91 份自報的都是 `1/1/0`（自洽），所以它對
  「被排除的載入器原型體」天生看不見——11-06 那筆 `false_full_claims: 0` 就是這個盲點的成品。
  今天的修法是**讓判定器本身會拒**，不是動權重把它藏起來；那個盲點照實留在這裡。
- `28 支 verified_clean` 的語料全部是**上游隨附的測試 chunk**，不是使用者的檔；不能讀成
  「使用者的 Luau 檔大多查過無事」。
- 91 份舊檔在碟上仍是舊的那份（那是 re-score，不是 re-run）；把舊交付重新跑一遍會改變 md5，
  本輪不做這種不可逆的大規模重跑。

## 2026-11-17 那一輪：沙盒補齊 `load`／`loadfile`／`dofile` 與 debug 的五個名字，Luau 那一側進場第五位讀者

### 頭號那格：[11]-heavy Hercules 的殼死在自己的守衛表（沙盒缺陷，非殼缺陷）

實測起點：凍存語料那支 7,840 B 的 Hercules heavy 殼，交付 878 B、`UNRESOLVED`，停止原因逐字是
`Tamper Detected! Reason: Critical function type changed: dofile (was function, now userdata)`。
那一行的意思是殼自己抓 66 個標準庫名字進守衛表、要求每個 `type()` 都是 function，而我們的沙盒
在 2026-11-17 之前把 `load`、`loadfile`、`dofile`（還有 `io`，見下面的不宣稱）留給 unknown-global
代理——代理的 `type()` 是 `userdata`，所以殼在**自己的**檢查上判我們輸，追蹤在第 16 行就斷了。
這是 p676 那一類（`bit`、`collectgarbage`）的同一個缺陷形狀，今天照同一條路修：

- `E.load`：字串轉給已建模的 `loadstring`（含既有那條 ≥4096 B 證據池路徑）；函數轉給就照 Lua 5.1
  把片段串起來再編譯；其他型別回 `nil, "bad argument #1 to 'load' (function or string expected, got …)"`。
- `E.loadfile`／`E.dofile`：沙盒**不會**為受追蹤的腳本開第二個主機檔案，所以它們用 Lua 5.1 對
  「讀不到的檔」的同一套答法——`nil + "cannot open …"`、`error("cannot open …")`。
- `debug.getinfo`／`getlocal`／`getupvalue`／`setupvalue`／`sethook`：殼的下一步檢查是
  `Debug library incomplete`（同一張守衛表的第二段）。這五個名字現在是真的函數，答案只有沙盒說得出來的：
  `getinfo` 回追跡中的運算式代理、`getlocal`／`getupvalue` 回 Lua 自己的「列完」（nil）、
  `setupvalue` 回 Lua 的失敗值（false）、`sethook` 只記錄「有腳本要過鉤」並**不**假裝追蹤跑過鉤子。
- 兩支新案例釘在 `tests/traceout.test.js`（29→31 條），逐條打的是上面每一種答法，外加
  「`load`／`loadfile`／`dofile` 不得再出現在 non-standard globals 那一列」。

改動前後，同一支殼、同一把尺：交付 878 B／`UNRESOLVED`／停在第 16 行 → **553 B／`PARTIALLY_RESOLVED`／
跑完整段**，計算結果 `sum=66 fib10=55 idx=10` 進到交付（此前根本沒跑到）。位元組變少是誠實沙盒的
又一格代價（p678 先例）：斷掉的執行帶的是「停機說明＋半段追蹤」，完整的執行帶的是「短句＋全部結果」。
指數位於 11-17 那筆會老實反映這個 −325 B。

### 新工具 `luaunveil_dec`：Luau 位元組碼的第五位靜態讀者（MIT，單檔 Lua 5.1）

- 上游 Luaunveil/luau-decompiler，commit `45b85ad0480e859a896255e6461d3753dd74e47e`（2026-11-13），
  根目錄 LICENSE 逐字 MIT（`Copyright (c) 2026 LuaUnVeil`）；`decompiler.lua` 一份 130,691 B、零依賴，
  我們逐行**掃來源碼**（grep，不是執行觀察）查過它對主機的存取只有自己輸出檔的 `io/os.rename`（無 http/socket/os.execute/io.popen）。
  出處與 sha256 釘在 `decompiler-tools/1-bytecode-decompilers/LuaunveilDecompiler/SOURCE.txt`；「不執行輸入」是**讀來源碼（grep）查的、不是執行觀察**，而這份來源碼本身由我們的派工在每一步的沙盒裡交給 lua.exe 執行——這條邊界寫在 SOURCE.txt。
- 2026-11-17 對凍結的 29 支 Luau chunk 逐支對打（`scratch/p692_luaunveil/ab.json`，隨附
  `3-obfuscators/Prometheus/bin/lua.exe` 與本機 lua 5.1.5 兩側結果逐字相同）：28 支交回源碼共
  29,170 B、28/28 過 `bin/luau-ast.exe` 那道只解析不執行的閘門；一支（callheavy_v12_fboff）回
  `luau-decompiler: truncated input at byte 337`、結束碼 1、不交檔；連跑兩次逐位元組相同（實測一組：v12 那支，其餘 27 支未逐支兩跑）。
- 它每一份答案都比現行交付小（鏈那側合計 53,826 B，逐支對照表在 `scratch/p692_luaunveil/ab.json`），點名它 0 支交付會變——所以**不在任何棒次列裡**
  （tovek_dec 同一條規則：排一個贏不了的位子只是多花使用者的時間），要那份旁證就照
  `--order luaunveil_dec,luau_dec,main_launcher` 這樣點名，拿到的是每一步自己的檔案 `檔名_luaunveil_dec.lua`。
  **這 29 支的出身**：全部是上游隨附的測試 chunk（同 11-07 節聲明），不是使用者的檔，28/29 不準讀成「使用者的 Luau 檔九成都解得開」。它和 tovek 是本樹唯二保留原變數名的讀者。
- 上游宣稱讀到 v14；本樹今天**沒有** v14 chunk 可餵，所以 `--list` 那一列用引用語氣，測試裡也釘了
  「那一格必須以引用語氣出現」。

### 新工具 `ironbrew2_deob`：IronBrew2 的 `lua_source` 靜態解碼器進場（上月點名的封頂成因）

- 上游 memcpython/lua-deobfuscators 的 `IronBrew2Deobfuscator/`（MIT，釘 commit
  `d14f8520a8191a71f0049ea6af82da252d8a7c08`，與本樹的 Goofyscator、XHider 同一份 pin）；
  17 支 .cs 逐行掃過：唯一的子程序是自己樹旁的 `java -jar tools/unluac.jar`（本地、離線）。
  上游 .csproj 引用了倉庫在該 commit 沒附的 `../IronBrew2` 函式庫專案——bin/ 由本機建置，輸入是
  本樹已隨附的 `3-obfuscators/IronBrew2/IronBrew2/` 位元組級副本（建置在 scratch 完成，
  3-obfuscators 那個目錄**一個位元組都沒動**——這句話由 `scratch/p692_lib_untouched.log` 支撐：
  逐檔 md5 對 11-07 出貨包內同一子路徑比對），這段接線逐字寫在該夾 `SOURCE.txt`。
- 端對端（開發源、2026-11-17）：凍存語料那支 14,742 B／level-3 的 IronBrew2 殼，棒次
  `ironbrew2_deob -> ironbrew -> unluac_rs -> main_launcher` 走完（端對端實測這一支；其餘命中 ironbrew2 判定的既有樣本本輪沒有第二支，影響面在體檢 item1 的判詞格與強度重測裡看），交付
  **2,264 B／`PARTIALLY_RESOLVED`**（完整 md5 與逐檔清單在 `scratch/p692_ib2/works.log`）。
  11-07 那包對同一支交的是 553 B 行為追蹤——多出來的那 1,711 B 讀的是**語句**：凍存探針的
  8 行（add、fib、{10,20,30} 表、迴圈、setmetatable 的 `__index = k*2`、print 串接）逐條能在
  還原文字對上；這是**內容對照，不是執行對打**（外層直接跑 1,269 B；鏈那側加上檔頭 2,264 B）。
  上一台（Asteriva .NET）對同一支在寫檔前就 `ArgumentOutOfRangeException`——那是 2026-10-19
  起就記在案的封頂成因，今天由第二台接住；第一台留在棒次列當後援，兩台的狀態封頂同一條
  （`unproven_lift`：誰都證明不了交回的是整個程式）。
- 外層 `tools/ironbrew2_run.py` 只認形狀不認結束碼：非 IB2 輸入 → 非零結束、`{output}`
  不建立（測試釘死）；它把上游的多檔輸出（來源＋.luac＋disasm＋map）收在**系統暫存目錄**
  的私有資料夾裡，使用者目錄只會看到那一份源碼。
- 測試：`t_ironbrew2_deob_lifts_a_fresh_shell_and_refuses_a_plain_file`（當場用 [11] 產生
  新殼再剝回來，斷言打在呼叫參數 4,5、表常數 7/8/9、字串 `liftme` 與 print——不依賴擲骰後
  的註冊名）；`t_registered_ironbrew_keeps_its_stdin_bytecode_contract` 的棒次斷言同步改成
  釘四步全列＋「ironbrew 仍緊鄰 unluac_rs 之前」；`t_ironbrew2_deob_never_wins_a_classic_sample_away_from_its_incumbent`（下午補，見下一條）。
- 這一格**不宣稱**的：`zero_offline` 那條品牌照 p676 的結論停在 VM 內部，今天沒有為它動工。
- **今天上午這句話「classic IronBrew 那兩行走的是另一台，也沒動」是錯的，由發布位元組的重量閘
  親手抓出來**：上游 unluac 讀不了的檔案會改交 `IronBrew2 recovered source fallback`
  （它自己的檔頭寫著 Prefer unluac output when available），外層當時把這份 1,043 B 的 VM IR
  轉儲當源碼交回，IronBrew 那一棒接到的就不再是原檔的殼、unluac_rs 整棒被跳過，凍存語料
  `ib_classic_cflow` 的交付由 4,977 B PARTIAL 塌成 1,043 B UNRESOLVED（綜合指數
  29,123.4 → 26,581.2，`scratch/p692_strength_published.log` 第一圈）。修法在外層：
  檔頭前六行出現那句 fallback 就非零結束、不寫 `{output}`，棒次照往下走；實測 [11] 的贏路徑
  不受影響（真源碼 `local L0_1…`，rc=0），cflow 端到端回到 4,977 B PARTIAL 且
  `unluac_rs 需要 bytecode` 那行不再出現（A/B 三份輸出在 `scratch/p692_ab_cflow/`，
  log `p692_ab_new.log`／`p692_ab_old.log`／`p692_ab_fixed.log`）。

### v15.1 blob（212,365 B，`LPH>`＋95 可印字元）：p691 點名的兩族掃完，加一族新的，命中 0

- 任意排列那族以「仿射重標＋已知明文」實作：v = (a·(code−32)+b) mod 95，a 與 95 互質（72 個單位元 ×
  95 位移 × k≤6 的 15 組群配置）＝ 12,616 個假設，對 9 個真容器 magic（luac 5.0-5.4、Luau、v3-5 檔頭）
  命中 **0**。第一版腳本自帶一支湊數的 2 位元組探針命中過一次（`bC` at 3→2）——2 位元組的巧合不是證據，
  已把那支湊數探針拿掉重跑，並在 log 裡留這段自白。
- 標頭當整數那族：`LPH>` 之後第一群在每個 (k→bn, 端序) 下讀成整數，拿去對「整除其餘 212,361 B」「接近
  剩餘長度」兩個條件比對，沒有任何一組講得通。
- 新族（交叉常數指紋）：同一檔在 blob 旁還有 12 支 5 字元、4 支 1 字元的字串常數，而外層 VM 是 2^28 的
  LCG、源碼裡就攤開著 52 個 ≥4 位元的整數常數。若某個 (群配置, 仿射, 端序) 能把那些短常數解回源碼
  攤開的整數，它就是這個容器的真好字母表。實測 68,400 個假設、要求 ≥2 支對上的命中 **0**。
- 計數口徑（由 `scratch/p692_blob_probe.log` 的三個 counter 逐族印出）：仿射族原始假設 10 組配置 × 72 單位元 × 95 位移 = 68,400，其中 12,616 個第一群不溢出、真的拿去和 9 個 magic 比位元組；指紋族 5 組配置 × 2 端序 × 72 × 95 = 68,400；標頭整數族 10 組配置 × 2 端序 = 20 次解讀。合計 **136,820 個假設、0 命中**（前一版這裡寫 81,017，是把「不溢出才計數」的 12,616 直接加進總數、又多算 1——蘇格拉底評審 Q13 抓到，已連腳本口徑一起改）。blob 這一輪仍停在容器層；明日仍開著的不是「再掃一族編碼」而是
  「拿到第二支同族 v15.1 樣本做差分」——單一樣本分不出哪些欄位是資料、哪些是長度。

### 這一輪刻意留下的限制（新增的在最上面）

- `io` 在沙盒裡仍是 unknown-global 代理（`type(io)` 是 userdata）。今天這支殼不碰它，所以沒有為它
  動工；要動的那天要連「呼叫 io.open 會不會讀到主機檔案」這條邊界一起想，不是補個名字就收。
- `debug.sethook` 現在會被記錄但**不會被執行**——真的過鉤子要改 Luau 直譯器行為，不在沙盒能誠實宣稱的
  範圍。守衛表只查「它在不在」的殼（今天這種）因此過關；依賴 hook 事件的殼仍會停在老地方，且停止原因
  會照實寫進交付。
- Luaunveil 對 `callheavy_v12_fboff` 的拒絕（truncated input）與本樹現行讀者對同一支的交付不一致：
  那一支現行鏈交 1,458 B（11-07 那包的實測，log：scratch/p691_strength_final.log 的 callheavy_v12_fboff 那列）。這是「上游讀不了 ≠ 我們讀不了」的實例，不是缺陷，但也不能
  拿它反推 Luaunveil 的覆蓋比它自己講的差或好。
- v15.1 blob 的 81,017 個假設全部是「單一檔內自證」；沒有第二支同族樣本之前，任何一族的 0 命中
  都只封頂這一支的假設空間，不證明容器不存在更簡單的編法。


## 2026-11-28 那一輪（p695）：新工具 UnPromised 進場，抓出 Prometheus v1 引擎的宣告依賴缺失

### 新工具 `unpromised`（第 1 步那「一支真的能用」）

- `hutaoshusband/UnPromised`（MIT，commit `332b23be`，49 檔逐位元組副本＋SOURCE.txt）是純 Lua 5.1
  的 WeAreDevs／Prometheus 靜態 deobfuscator／devirtualizer：AST 折疊、常數陣列、控制流、字串解密、
  VM 提升，**不執行輸入**、不上網。它填的是本樹既有 `prometheus`／`prometheus_v2`／`leakd_prom`
  之外的第四種做法。
- **刻意 opt-in**：不在任何 `by_verdict`／`by_kind`／`default` 棒次列。實測理由：凍結語料那支
  Prometheus L3 檔它交回 615 B，比現行鏈交出的最大產物（prometheus v1 的 2,308 B `*_deobf.lua`
  側車檔）小，放進預設列只會讓交付變少。要它請
  `--order unpromised,...`，拿到的是旁邊的 `*_unpromised.lua`。
- **上游副作用，外層修、 upstream 檔沒改**：上游每道 pass 用 `os.execute`／`io.popen` 嗶一聲；
  外層 `tools/unpromised_lift.py` 在呼叫時把這兩個全域設 nil，輸出逐位元組不變。拆衛審計
  （拿掉 guard → 紅、還原 → 綠）在 `t_unpromised_beep_is_disabled_in_the_lua_prelude`。
- **不背書上游「100% coverage」宣稱**：隨附 128,725 B medium 檔交回 671 B，沒有等價性證明，
  交付一律 `-- Devirtualization status: PARTIALLY_RESOLVED`。實證 `scratch/p695_unpromised_works.log`。

### 抓 bug 到做完：Prometheus v1 引擎 (`pol.py`) 的宣告依賴沒裝

- `decompiler-tools/2-deobfuscators/Prometheus-Deobfuscator/requirements.txt` 宣告了 `networkx` 與
  `colorama`，但 auto-decompile.py 實際用的 WorkBuddy Python 3.13.12 兩支都沒有：`pol.py` 每次
  在 import 時拋 `ModuleNotFoundError: No module named 'networkx'`，鏈上 `[4/4] prometheus` 永遠
  `exit=1`，凍結語料那支 Prometheus L3 檔的交付只有 1,961 B（leakd_prom 的結果）。
- 修法：以該直譯器 `python.exe -m pip install --user -r requirements.txt` 裝進使用者層級
  （networkx 3.7／colorama 0.4.6），未動系統 PATH、未覆寫或降級任何既有環境。修後同一支檔
  鏈 4/4 成功、`[4/4] prometheus` rc=0，並交出 2,308 B 的 `*_deobf.lua` 側車檔；但派發器
  **提升為交付**的仍是 leakd_prom 那 1,961 B 的 `.out.lua`，所以**交付位元組 Δ0**
  （strength_index per_engine `delivered_bytes` 1961→1961，`largest_produced_bytes` 1961→2308）。
  如實講：這是「引擎不再拋錯」的環境依賴修復（鏈 3/4→4/4），**不是**交付位元組的增長；
  也不是改指標分母、更不是把較強的結果灌到別人名下。

### 這一輪刻意留下的限制

- ZERO／IronBrew 的 `lua_source` 靜態解碼器仍缺席；今天 GitHub API 再掃一輪的新候選全部
  license-null、GPL-3.0 但不碰 lua_source、Node≥25＋執行輸入、或只認自己的 certified profile
  （逐條見 `decompiler-tools/README.md`）。`readable_bytes` 仍被它封頂，誠實倍率見 p695 報告。
- UnPromised 的靜態提升證明不了它沒漏語句；這是它交付封頂在部分還原的唯一原因，沒有摘掉。
- `js-reverse-hunt` 技能在本環境缺席，33 條 selftest 與 flowtree 今日無法重跑；本輪沒有改任何
  路由或簽名形狀，宿主自帶的全部閘門照做。

## 2026-11-28（p696）ZERO v2.21：內建靜態解碼器補上第二張金鑰表

昨天那份報告把 ZERO 的封頂寫成「`lua_source` 靜態解碼器仍缺席」。今天的量測推翻了這個描述：
樹裡一直有 `src/zero_obf.js`，它認的是 ZERO v2.0 的 RC4 形狀，對凍結語料那支 **v2.21** 殼
回 `RC4 routine shape not recognised`。缺席的不是解碼器，是這一支變體。

真實殼的 RC4 金鑰排程多了一個加數：

```
v2.0  : k[i] = (KEY[i] + s) % 256
v2.21 : k[i] = (KEY[i] + ROUND2[((i - 1) % 8) + 1] + s) % 256
```

`ROUND2` 八格全部由 `bit32.band/bor/bxor/lrotate(常量, 常量) % 256` 逐格賦值，**沒有**依賴
執行時的任何量，所以整條 keystream 靜態可算。今天的改動只有三處：

1. `rc4()` 多一個可選的 `extra` 表；不傳時退化成原本的式子，v2.0 路徑一位元組都沒動。
2. `decode()` 的步驟 2 先跑原本的 v2.0 正則，失敗才試 v2.21 的廣義形狀，並用
   `indexedConstTable()` 把 `ROUND2` 逐格靜態求值。
3. `indexedConstTable()` 遇到任何**不可判定**的格子就整體拒絕，而不是跳過它。

### 第 3 點是今天真正抓到的缺陷

第一版的求值器只檢查「算出來的陣列裡沒有空洞」。實測發現這條不夠：像
`_R[7]=(os.time()%256)` 這種寫法過不了內層形狀檢查，會被正則**直接跳過**，於是第 7 格留空、
後面的格子照樣把陣列長度撐到 8 —— 「沒有 undefined」的判斷看不見這個洞，keystream 會靜默算錯，
最後交出一份看起來像樣、實際全是亂碼的「還原」檔。

改成三重判斷後才安全：算到的格數必須等於陣列長度、原始碼裡被 `name[n]=` 點名的下標總數必須
等於算到的格數、逐格不許空。三條各自都能被拆衛變成紅燈（見 `tests/zero.test.js` 的兩條
`refusal` 用例）。

### 量測結果（凍結語料，同一支 `a6330c4029d7`，67,259 B 殼）

| | 改前 | 改後 |
|---|---|---|
| 交付判定 | TRACE（行為追蹤，不宣稱還原） | PARTIAL |
| 交付位元組 | 618 B | 79,487 B |
| 解出的字串 | 0（只追蹤） | 9 個，替換 8 處，0 處失敗 |
| 解析閘（`luac -p`） | — | 通過 |

其餘 9 支凍結語料的 `artifact_bytes`／`delivered_bytes`／判定**逐支不變**，所以
`readable_bytes` 的 21,448→100,317 全部來自這一支，沒有從別的品牌挪分。

### 如實講清楚這 79 KB 是什麼

它不是完整 devirt。交付檔裡仍然是那台 VM 的 RC4 表、解碼器殼、以及名字查找分派表
（`["_Mp2ul9"] = function() return _Mp2ul9 end` 這種還在），`folded=0, vmInlined=0,
junkRemoved=0` —— 也就是說**只做完了字串層**，常數摺疊、運算式 VM 內聯、垃圾條件移除
在這支變體上一個都沒匹配到。它拿到的可讀收益是 9 個真字串（`game`／`workspace`／
`Players`／`ReplicatedStorage`／`Instance`／`getgenv`／`print` 等）加上一份語法合法的殼。

把狀態記成 PARTIAL 而不是 FULL，就是因為後面那三件事沒做。這一支要繼續推，天花板在
v2.21 的 VM 指令集，不在字串層。

### 同日順手修掉的下載殘檔

`src/provision.js` 在 `download()` 因超出體積上限而拒絕時，只清理了簽章／sha256 失敗那兩條
路徑，沒有清理 `.part` 臨時檔。`tests/provision.test.js` 的 `an oversized response is cut off
by the size cap` 因此一直是紅的（31 支裡 1 支）。改成 `try/catch` 包住 `download()`、在
catch 裡 `rmSync(tmp, {force:true})` 之後 31/31 通過。這一條與 ZERO 無關，是本來就壞的。

## 2026-11-29（p700）：Peel-Lua 進場，唯一一台明確「會執行輸入」的 opt-in 引擎

`peel_lua` 是 ForgeLLC/Peel-Lua（MIT，commit `5f1b6403e4b8e181f22a333608d6dd06d7aab6b1`）
的完整可跑副本，放在 `decompiler-tools\2-deobfuscators\PeelLua\`，出處、sha256、
「上游零改動」與本地外層的分工都在同資料夾 `SOURCE.txt`／`PATCHES.md`。

| 項目 | 內容 |
|---|---|
| 它會做甚麼 | 在 Lua WebAssembly 沙盒裡執行輸入、攔 `load`／`loadstring` 各層並把抓到的層寫回呼叫點；每道 pass 重新解析、比對可觀察行為，變了就回滾。Node `--permission` 擋寫檔／網路／子行程，`os.execute`／`io.popen` 也擋 |
| 它不會做甚麼 | 不是靜態解析器；`verified` 只是行為不變，不是「沒漏語句」的證明；沒有 Luraph／MoonVeil VM 的 devirt 能力 |
| 進場實測 | 604 B 十進位 escape 字串 + `loadstring` 雙層殼 → 262 B 可讀 Lua，`fib()` 與 `{3,1,4,1,5}` 完整可見、`verified=true`、`luau-ast` rc=0；整條鏈 `--order peel_lua` 1/1，交付 1,117 B 自報部分還原（`scratch/p700_peel_works.log`） |
| 不進預設的理由 | 它會執行使用者的輸入。刻意不在 `by_verdict`／`by_kind`／`default`，`--static-only` 與 `PUBLIC_MODE` 下即使點名也被 `INPUT_EXECUTING_EXTERNAL_KEYS` 丟掉並出聲；要自己加 `--order peel_lua` |
| 依賴 | Node 18+（本機 22.22.2 實測可跑，不需要升級）；隨封包只帶 CLI 實際會 require 的五個 npm 套件（MIT／ISC／MPL-2.0，MPL 那筆已記進 `THIRD_PARTY_LICENSES.md`）；上游 `--permission` 一個字都沒拆 |

### 這一輪刻意留下的限制

- 它對凍結的 22,686 B Prometheus L3 只把最外層 `return(function(...))` 改寫成區域變數
  （22,294 B），本體仍是一層殼；那一格**不算還原成功**，也不進強度門的分子。
  上游自帶的 Prometheus medium fixture 則是 Lua 解析失敗、輸出逐位元組相同。
- 沙盒執行意味著它不適合陌生人丟來的檔案；本工具永遠是 opt-in，條款寫在 `--list` 與交付檔頭。
- 它沒有幫 Luraph v15 的 6 個 never-entered proto 或 MoonVeil 的 48 prototypes 多還原任何結構；
  深度那一側本輪照實記 Δ0。

## 2026-11-30（p703）：luadejit 進場與 `.ljbc` 輸入相容性

`luadejit` 是 GPL-3.0 的 Rust LuaJIT 2.x 靜態反編譯器，來源釘在
`ModifAmorphic/luadejit` commit `76eceae57485d16b0e647c33ca70ad1a3cf0e3d0`，
完整來源、fixtures、LICENSE 與本機 MSVC 建置的 Windows executable 都在
`decompiler-tools\1-bytecode-decompilers\luadejit\`。正常路徑只讀位元組碼、印出 Lua 來源，
不執行 chunk、不起 Lua、不連網。

| 項目 | 內容 |
|---|---|
| 進場實測 | 457 項 Rust 測試通過；88 支 fixture 中 85 支非空、3 支合法空程式；85 支非空輸出中 70 支與答案卡兩側都 exit 0 且 stdout 相同，另 15 支兩側都 exit 1，不算成功 |
| 本樹真檔 | 9 支 LuaJIT chunk 交出 2 支非空來源；`string.luac` 行為對打成功，`float.luac` 兩側都 exit 1 不算成功；其餘 7 支明確 `decompile not implemented yet`。同一批 LJD 9/9 非空，所以 luadejit 不取代 LJD |
| 端到端 | 805 B `string.ljbc` → luadejit 直接輸出 775 B → 最終交付 1,499 B、MD5 `1e2461992a1867837e2475852561990b`、`PARTIALLY_RESOLVED`；plain 負例 exit 1、0 B，輸入不變 |
| 路由 | 不在任何 `by_kind`／`by_verdict`／`default`；要 `--order luadejit,main_launcher --static-only --no-provision` 點名。`--order` 會取代預設棒次，不是把 luadejit 加到 LJD 前面；一般拖放仍走原預設鏈。`unproven_lift=True`，成功也不證明整個程式已還原 |
| 新相容性 | Python 下載、資料夾與 repo 清單以及 Node CLI 從本輪起接受 `.ljbc`；判定仍靠 `\x1bLJ` magic，副檔名不會把普通文字誤判成位元組碼 |
| 建置環境 | 既有 w64devkit 缺 `libgcc_eh.a`，沒有改它；為此加入 Rust MSVC target，使用機器已有的 Visual Studio 18／MSVC 14.51。未改系統 PATH |
| 重跑證據 | `python tools/luadejit_verify.py --out <證據目錄> --fuzz 200`；逐 fixture／真檔／負例／fuzz 紀錄在 `luadejit/MEASUREMENTS.json`，LJD 與 Lua 行為對打可用 `--ljd-dir`／`--lua` 重跑 |

進階比較用完整命令（`--order` 取代預設棒次，不會自動把 LJD 留在前面）：

```bash
python auto-decompile.py "你的檔案.ljbc" --order luadejit,main_launcher --static-only --no-provision --no-desktop
```

`luadejit` 本身靜態，但後面的 `main_launcher` 預設不一定靜態，所以整條鏈要明確加
`--static-only`。純文字改名成 `.ljbc` 不會命中 LuaJIT magic，也不會呼叫 luadejit，會當普通
Lua 文字處理；陌生文字請改用 `PUBLIC_MODE.bat`。

### 這一輪刻意留下的限制

- 覆蓋仍早期；unsupported shape 必須明確失敗，不能用「看似合理的 Lua」冒充成功。
- 15 支兩側都 exit 1 的 fixture 與 `float.luac` 都不算行為成功；報告不得把 stdout 相同
  偷換成程式行為正確。
- 它沒有推進 Luraph v15／MoonVeil 的 VM 深度；本工具補的是 LuaJIT 2.x 純位元組碼讀者。
  同一支 117,525 B MoonVeil v1.2.2 在 p700 與 p703 都交回 116,906 B、MD5
  `faae5297f118f2544a1e2a7fb9bdd99f`、370 個 decoder，`game`／`CoreGui` 字面值皆為 0，Δ0。
- MoonVeil v1.2.2 仍是 Δ0；但凍結的 v1.4.5 真樣本有可證的結構清理進展：
  外部靜態提升後只移除能解析到 local／參數／upvalue 的單一自我指定，36 條全部移除，
  交付 37,964→37,275 B（−689 B）、1,308→1,272 行，Luau parse rc=0；全域、欄位與多重指定保留。
- 本節描述 p703 開發樹；桌面捷徑在同步安裝前仍可能指向 p700，測試候選行為請直接從本樹
  `START.bat` 執行，或先完成安裝更新。
- GPL-3.0 的對應來源、LICENSE 與建置記錄已隨包附上，記錄見 `THIRD_PARTY_LICENSES.md`。

## 2026-12-05（p707）刻意留下的限制：luraph_v151

`luraph_v151` 是本樹第一台會**在離線 Luau／Roblox 沙盒裡執行輸入**的 Luraph v15／v15.1
逆向器（上游 README 步驟 2、3）；它沒有靜態開關，所以只在 `--order luraph_v151` 時跑，
`--static-only`／`PUBLIC_MODE` 一律不選它，也不進任何品牌路由。上游五組答案卡有三組
逐位元組相同、一組是上游宣告的候選選擇差異、一組第一次遇到 `luau-ast.exe EPERM`
（重跑成功），所以我們只把可重現的 372 B 那支寫進外層測試；五份答案卡證明不了任意檔
沒有漏語句，交付照舊封頂部分還原。它**沒有**推進凍結語料的 `readable_bytes`：
凍結指數的語料與棒次都沒有變，今日強度倍率如實記載在 `scratch/p707_round_report.md`。

同一輪接手 16:45 中斷的 benchmark 量測工具：`T3_ir` 只把「區域變數依首次宣告順序
重新編號」正規化，控制流、呼叫、常數值、upvalue、副作用仍逐 token 比對；模糊語法
直接放棄升級。`FULLY_EVIDENCED` 現在還要求交付檔頭是 `FULLY_RESOLVED`、結構層級
T1／T2／T3、cov=1 且沒有歧義交付，避免把「字面值都在」講成「完全還原」。

## 2026-12-06（p708）刻意留下的限制：universal_lua 與執行環境白名單

`universal_lua` 是本樹第一台 rolling-XOR 字串表／`string.char` 級聯靜態解碼器
（`ollieegg/luadecompiler`，MIT，釘 `4be076ce`；22 檔上游逐位元組不變、
`SOURCE.txt` 先寫入）。它的 source path 純 Python 標準函式庫、離線、不執行輸入；
位元組碼那兩層要呼叫隨附的 `unluac_rs.exe`／`unluac_patched.jar`，本輪**沒有接進**
派發器，使用者仍可在 vendored 資料夾內自己跑 `python decompile.py`。它沒有等價性
證明，因此 opt-in（`--order universal_lua`）、不進任何品牌路由、`unproven_lift`
封頂部分還原。實測：547 B 的 16-byte rolling-XOR 混淆原始碼解回原明文 3 行，
key table 與 decoder 一併移除；只換行不同的純 Lua 被外層 rc=3 拒絕、不交檔。

同一輪抓到並修掉一個真缺陷：`tools/fetch-runtimes.ps1` 與 `src/provision.js`
的下載白名單缺少 `release-assets.githubusercontent.com`（GitHub 2025 年後 release
asset 的實際 CDN）。新機器首次啟動沒有 PATH 上的 java 時，抓 Adoptium JRE 會在
重新導向後被白名單拒絕、START.bat 落入 interview、語言選單測試卡在 ETIMEDOUT。
補上同一官方子域後（`https` 與每跳檢查不變），隔離環境抓 JRE 成功並通過 sha256
核對；`tests/provision.test.js`／`tests/hygiene.test.js` 各有守門，拆掉任一側
host 都會讓對應測試變紅。另把 `tests/language.test.js` 的 temp 清理改成短重試
（Windows 上 `cmd.exe` 短暫鎖住 `in.txt` 會讓 `fs.rmSync` 拋 EBUSY），
spawn 的 timeout 30→180 s、maxBuffer 1→16 MB：這是測試不穩定性與抓 JRE 的誠實成本，
不是放寬產品判斷。`npm test` 全綠（891 ok／0 not ok／rc=0）。

接手 14:46 中斷的 P1 輸出修復：`core/codegen.py` 不再把 `x = x + y` 摺成 Luau 的
`x += y`——上游答案卡是 Lua 5.1，`+=` 在那裡是語法錯誤。今日深度量測因此有
Luraph 交付位元組 +1,256（9eccab05 +1,172、RideAPet +84，行數／lift／狀態全不變），
與「同行內替換、位元組變多」的預期一致；其餘結構維度 Δ0，沒有提前蓋 FULL。

## 2026-12-08（p710）新增與限制

**新工具 `obfio_deobf`**：`memcpython/lua-deobfuscators` 的
`obfuscator.io-debofuscator/`（MIT，子路徑 commit `e4432c20`，HEAD 釘 `d14f8520`）是本樹
第一台 JavaScript 靜態去混淆器。它對上游隨附 68,590 B 的 `samples/testing.js` 交回
300+ B 可讀 JS，答案卡的 `return known text` 與 `Hello Bill` 都在；對本來就可讀的純 JS
回 rc=3 不交檔。`src/` 經逐檔檢查沒有 `eval`、`new Function`、`child_process` 或網路呼叫，
不執行輸入、不上網；上游原始碼零改動，`SOURCE.txt` 與 MIT `LICENSE` 隨包。它沒有等價性
證明，所以 opt-in、不進任何品牌路由、封頂部分還原。答案卡與本次輸出只有
`async () =>`／`async() =>` 一個空白的字形差異（js-beautify 版本），不宣稱逐位元組相等。

**可攜式執行環境自動探索**：`auto-decompile.py::bootstrap_local_runtimes()` 會從
`deob_paths` 找到工作區，使用那裡既有的可攜式 JRE／.NET，只設定**本行程**的
`JAVA_EXE`／`DOTNET_ROOT` 與行程內 `PATH` 前綴，不改系統 PATH、不覆寫使用者已設的值。
實測：凍結的 14,742 B IronBrew2 殼在沒有探索時只交 454 B 行為追蹤，補上探索後同一支
交 1,510 B 源碼（`ok: 62 instructions`、`source: unluac -> ...`），狀態為部分還原。
此修復只有在那些可攜式執行環境確實存在時生效；沒有時照舊跳過並說清楚原因。

**仍刻意留下的限制**：Hercules／IronBrew／ZERO 的 `lua_source` 靜態解碼仍不完整；
Hercules 凍結語料那支 7,840 B 殼的引擎自己回「watermark detected but no VM or
BytecodeEncoder payload」，這不是路由漏接。MoonVeil 2.0.23 沒有固定 ISA，
Luraph 的 6 個 never-entered proto 仍在；`luau_lifted_bytes` 只量交付大小不量是否文字；
`false_full_claims` 的既有爭議照實留在強度帳，不調權重補平。

**誠實揭露**：今日強度倍率 0.901，未達 1.20。同一殼對打下昨日兩支 IronBrew classic
被標 FULL 但帶 `false_full_claims: brand_residue:ironbrew2`（交付內仍有品牌殘留）；
今日正確封頂 PARTIAL、`false_full_claims` 2→0，可讀位元組少了 13,494 B。
依紅線 (7) 這是正確性的代價，不回退、不動權重或語料補平（見
`scratch/p708_round_report.md`）。

## 2026-12-09（p711）新增與限制

**新工具 `yanto_v3`**：`itscflat/yanto-v3-deobfuscator`（GPL-3.0，commit
`3b08a276`）是本樹第一台 Yanto v3.0 Lua／Luau 保護套件靜態還原器；它不是本專案
第一台 copyleft 工具（較早已有 6 個 GPL／AGPL，連它共 7 個，見
`THIRD_PARTY_LICENSES.md`）。授權本文與 `SOURCE.txt` 在同一 vendored 資料夾，
`THIRD_PARTY_LICENSES.md` 記明 copyleft 義務。上游原始碼逐位元組不變，
`dist/deobfuscator.py` 由上游自己的建置腳本在本機產生。它不執行輸入、不上網，
有界直譯只計算資料解碼。實測：凍結的 22,686 B Prometheus 分派器殼，第一步交回
43,352 B（外層狀態列＋主體 43,173 B；上游 JSON 自報的主體長度 43,111 B 是同一批
內容的較早量法，不是第二次縮水）。內容主要是 `closures.vararg`／`_r1.._r36` 寄存器與
`environment["…"]` 查表，**不是完全可讀的原始碼**：`Tamper Detected!` 字串仍在、
執行期字串解碼器沒有解開；這個殘留代表尚未還原，不是交付檔毀損。
上游自己也回報 `status: partial`，外層封頂 `PARTIALLY_RESOLVED`。
交付通過 `bin/luau-ast.exe` 解析閘門（rc=0）只證明語法成立，不是等價性證明。
**方言提醒（2026-12-10 實測）**：上游重組出的程式碼保留 Luau 的 `continue;`（同一支
35,495 B 交付檔案裡 8 處），Luau 解析器 rc=0，但 Prometheus 隨附的 Lua 5.1 `luac -p`
會在第一行 `continue;` 報 `'=' expected near ';'`（實測 151 行）。所以這份交付要給
Luau／Roblox 執行環境；若用 Lua 5.1 的 `luac` 驗證會被方言擋下，不是檔案毀損。
凍結強度指數的 `parse_pass` 用的是 Lua 5.1 `luac -p`，因此 2026-12-10 那一維
由 10 降為 9；這是量測方言與 Luau 交付不一致，指數權重與語料都沒有改動。
外層強制封頂部分還原。2026-12-10（p712）起它已是 `prometheus` 品牌的預設第一步：
同一支 22,686 B 殼在預設鏈上交回 35,495 B **結構化純文字、狀態仍是部分還原**
（第一步交 43,352 B，後面的排版步驟收成 35,495 B，這是排版帶來的差額），不再是原本 2,016 B 的
旁路交付。也可用 `--order yanto_v3` 或明確要求跑全部本機工具的 `--all` 點名。
它對純 Lua 與只帶位元組碼形字面量的檔一律 rc=3 不交檔，沒有等價性證明。
另一個實測誤判也擋掉了：上游把凍結的 IronBrew2 數值分派器報成
`family=prometheus` 並交回 23,065 B，外層現在再用交付自己的
`src/signatures.json` 比對輸入（IronBrew2 0 命中、Prometheus banner＋token 命中），
不符就 rc=3 不交檔；不是只信上游的家族欄位。
同鏈後面的 Prometheus v1 引擎需要 `networkx`／`colorama`；2026-12-10 已補進可攜式
直譯器的使用者套件區，缺套件時那一棒會跳過、不會把它的失敗冒充成 yanto 的失敗。
對本來就可讀的純 Lua 檔（含帶位元組碼形字面量的案例），外層要求上游自己的靜態
simplification pass、非 `plain` 家族、非 `simplified` 狀態與至少一個**具名分派器**
opaque 特徵同時成立；「字串裡露出位元組碼」那種 `unknown-vm` 特徵不算，
實測 rc=3 不交檔，避免「格式化冒充還原」。外層也拒絕把輸出寫回輸入。

**仍刻意留下的限制**：這台的分派器重組不是 ZERO／IronBrew VM 的靜態解碼；那兩條
`lua_source` 的封頂仍在 VM 內部，本輪沒有把這台工具冒充成去虛擬化。
MoonVeil 2.0.23 沒有固定 ISA，Luraph 的 6 個 never-entered proto 仍在；
`luau_lifted_bytes` 只量交付大小不量是否文字，照實記載、不調權重補平。

## 2026-12-11（p713）刻意留下的限制：luraph_v152

`luraph_v152` 是本樹第二台會**在離線 Luau／Roblox 沙盒裡執行輸入**的 Luraph
v15／v15.1／v15.2 逆向器（`yooohubyooodev-serverscript/Luraph-v15.2-Deobfuscator`，
MIT，commit `194880ce`；與 `luraph_v151` 是兩個不同 repo、不同 VM map）。上游沒有
靜態開關，所以只在 `--order luraph_v152` 時跑，`--static-only`／`PUBLIC_MODE` 會丟掉
它，`--list` 與靜態模式的出聲都寫了這一點（`p713_static_only.log` 正向實證：點名它
之後靜態模式的計畫仍只剩 `main_launcher`）。它會捕捉 inner `loadstring` chunk、把
VM 提升回 Luau；對一支真 646,487 B v15 殼，上游自己報 519 函式／0 未提區塊
（`p713_v152_engine.log`），交付 217,140 B／6,804 行 md5 `f578f7e3663f2aec78876758327cbb1e`
（`p713_v152_works.log`），刨掉狀態頭後過 `bin/luau-ast.exe` 解析閘門 rc=0。
上游只為它自己的一支答案卡負責；對任意檔沒有等價性證明，所以外層封頂部分還原、
`unproven_lift=True`。

**仍刻意留下的限制**：它對兩支較小的凍結殼（170 KB、222 KB 的 VM module，
entry 由外部 loader 用呼叫參數帶進）交回 15 B／147 B，等於「追不出可提升的東西」，
外層因此拒收（`looks_like_source` 與空檔檢查）；它不是 ZERO／IronBrew `lua_source`
的靜態解碼器，那兩條封頂仍在 VM 內部。凍結深度語料的 lift 已飽和，本輪 Δ0
照實記（`p713_depth.log`）；新增的只是一個**獨立第二讀者**對同一支真殼的結構讀取，
不冒充預設鏈變強。opt-in、執行型工具不進凍結語料，因此本輪強度倍率不會因它上升。

## 2026-12-12（p714）刻意留下的限制：multi_layered（分層 VM 常數還原）

`multi_layered` 是本樹第一台**分層 VM 常數／字串重放還原器**
（`broskieking/MULTI-DEOBFUSCATOR`，MIT，commit `9f9127f6`）。它把本機解密函式的呼叫
包進 recorder，在樹內 `bin/luau.exe` 的離線沙盒裡重放載入器，讓 `buffer`／`bit32`／
串流加密按原生語意運作，停在第一個真的 Roblox API 呼叫，再把載入器解出的每個字串、
二進位載荷倒出來。它**會執行輸入**、沒有靜態開關，所以只在 `--order multi_layered`
時跑，`--static-only`／`PUBLIC_MODE` 會丟掉它（`p714_multi_dispatch.log` 有正向
`[執行]` 與 `[靜態]` 丟棄兩側的實測）。上游 35 個 unittest 全過
（`p714_multi_selftest.log`）；對 1,067 B 自建分層 VM 殼，8 次解密呼叫捕回 6 個明文
字串（`p714_multi_layered_works.log`）。上游沒有等價性證明，外層封頂部分還原、
`unproven_lift=True`。

**仍刻意留下的限制**：它只還原**載入器在載入期解出的常數**，不是把 VM 提升回完整
原始程式——交付是一張字串常數表，不是可執行的還原式。它認的是「本機解密函式 +
長字串常數 + 第一個 Roblox API 停止點」這個形狀；對靜態殼、對沒有可插樁解密呼叫的
混淆、對需要真的 Roblox 服務才能走到解密的殼，它會在包裹解密呼叫的那一階段或
空轉檢查拒收（`rc=2/3`，不交檔）。它不是 ZERO／IronBrew `lua_source` 的靜態解碼器，
那兩條封頂仍在 VM 內部；凍結深度語料的 lift 已飽和，本輪 17 軸 Δ0 照實記
（`p714_depth.log`）。opt-in、執行型、只還原常數的工具不進凍結語料、不派任何預設
棒次，因此本輪強度倍率不會因它上升（今日 1.000，未達 1.20，如實記）。

## 2026-12-13（p715）新增：zionqyl_luau_dec（第二台獨立 Luau 讀者）

`zionqyl_luau_dec` 是本樹第二台獨立的 Luau 位元組碼讀者
（`zionqyl/luau-decompiler` v0.4.0-rc.5，MIT，Rust）。與前幾台不同，它**不需要工具鏈**：
官方 release 提供預編譯 Windows x64 二進位，本輪把 `luau-decompiler-0.4.0-rc.5-windows-x64.zip`
（sha256 `41b45bbd…`，逐位元組核對過 release 自帶的 `.sha256`）解壓內容整包 vendored 到
`decompiler-tools/1-bytecode-decompilers/zionqyl-luau-decompiler/`，二進位在 `bin/luau-decompile.exe`。
它純靜態：只讀 Luau 位元組碼 BC 3-14、重建結構化 Luau 源碼，不執行輸入、不上網
（上游的 `serve` 子命令是它自己的選用 HTTP API，本樹從不呼叫）。

**實測（2026-12-13，本樹）**：官方自帶答案卡 `checks/verified.bc`（163 B，luau-v14，
2 prototypes）解出 234 B，去掉註解頭後**函式體與 `checks/verified.luau` 逐字相同**
（`add(40)` / `value + 2`）。真樣本 `m02_mirror_branch.luac`（1,213 B，v6，15 prototypes，
100 指令）交 3,039 B、`m04_mirror_flow.luac`（1,795 B，v6，24 prototypes，160 指令）交
4,198 B，兩支都 `complete=true`／`quality=structured`／`syntax=passed`，且都過
`bin/luau-ast.exe` 解析閘（rc=0）。同一批樣本上它交出的可讀文字明顯多於既有的 `luau_dec`。

**仍刻意留下的限制**：它 JSON 裡的 `complete=true` 只代表「這支程式解完了」，
**不是**原始碼與原程式語意等價的證明——上游自己寫 `complete_for_all_programs: false`、
`reconstruction_support: per_program_with_explicit_rejection`。它預設輸出帶型別 Luau
（`--!strict` + 型別註解），JSON 裡的型別覆蓋率警告講的是註解密度、不是還原語句的對錯。
它對截斷輸入會明確拒絕（`truncated input`、非零結束、不交檔），不會吐出看起來通順的錯碼。
因為沒有等價性證明，外層照樣封頂部分還原、`unproven_lift=True`。它是 opt-in：
不在任何 `tool_order` 棒次列、不在 `default`，只在 `--order zionqyl_luau_dec,...` 時被點名。
它不是 ZERO／IronBrew `lua_source` 的靜態解碼器，那兩條封頂仍在 VM 內部；
凍結深度語料的 lift 已飽和，本輪 Δ0 照實記。opt-in 工具不進凍結語料，強度倍率不因它上升。

## 2026-12-13（p716）新增：fission_dec（第三台獨立 Luau 讀者）

`fission_dec` 是本樹第三台獨立的 Luau 位元組碼讀者
（`SecondNewtonLaw/Fission` v1.0.9-beta 的預編譯 `Fission.Batch` Windows x64 二進位，MIT）。
它是 2026-12-13 那批 9 個 UNBUILT 佔位引擎之一（`fission`；那條佔位定義**原樣保留**，
本輪以新增一條 `fission_dec` 的方式收下，逐引擎比對為「新增 1／移除 0／改既有 0」）。
與 zionqyl 一樣不需要工具鏈：官方 release asset
`fission-batch-windows-x86_64.exe`（8,216,576 B，sha256
`6af7b5c8551ea67fe9c53f16ea073f31b4ac724f19a96ecb63a53e334c8f1eb5`，與 GitHub API 的
官方 digest 逐字相符）直接 vendored 到
`decompiler-tools/1-bytecode-decompilers/FissionDecompiler/bin/fission-batch.exe`，二進位零改動。
它純靜態：`--kind bytecode` 讀 Luau 位元組碼 BC 3-14、重建結構化 Luau（含型別／名稱推論），
不執行輸入、不上網（`--worker`／`serve` 從不被本樹呼叫）。它輸出 JSONL，本樹的薄外層
`tools/fission_decompile.py` 從中取出 `output` 欄位、加封頂狀態頭後交檔。

**實測（2026-12-13，本樹）**：答案卡 `checks/verified.bc`（163 B，luau-v14）經外層解出
863 B，其中 `add(40)`／`value + 2` 兩條關鍵陳述與答案卡逐字相同（函式簽名帶 Fission
自己推斷的型別標註 `add(value: number)`，答案卡是 `local function add(value: number): number`，
所以函式體語意相同、但不是逐字拷貝答案卡），過 `bin/luau-ast.exe`（rc=0）；
`--kind source` 往返一支 fib() 原始碼也交回 589 B 結構化 Luau。真樣本
`m02_mirror_branch.luac`（1,213 B）走真實入口 `--order fission_dec` 交 6,697 B／md5
`84c9aa1f…`，含 14 個函式、13 個 if、15 個 return，過解析閘；日誌 `p716_fission_chain.log`、
`p716_fission_works.log`。純文字輸入被明確拒絕、不交檔（正向／負向對照都有）。

**仍刻意留下的限制**：Fission 對任意檔案不提供等價性證明（上游自己說結果
`not guaranteed`），所以外層一律加 `PARTIALLY_RESOLVED` 狀態頭、`unproven_lift=True`，
永不蓋 `FULLY_RESOLVED`。它 JSONL 的 `output` 內含 Fission 自己的橫幅與函式資訊註解，
外層照原樣保留（那是上游的報告、不是本樹的宣稱）。opt-in：不在任何 `tool_order`
棒次列、不在 `default`，只在 `--order fission_dec,...` 時點名。它是 opt-in 工具，
不進凍結語料，強度倍率結構上不因它上升。提升至關卡：`unresolved_count`／`false_pos`／
`brand_fp_files` 三項不得變差（本輪全部 Δ0）。


## 2026-12-14（p717）新增：bacon_deobf（Bacon Guard／FORGE 離線還原器）

`bacon_deobf` 是本樹第一台 **Bacon Guard / FORGE** 保護的離線還原器
（`Mainery-foxxie/bacon-deobfuscation`，release `v1` 的預編譯 Windows x64
`bgdeobf.exe`，Apache-2.0）。它與其他 opt-in 工具一樣刻意不在任何 `tool_order`
棒次列、不在 `default`，只在 `--order bacon_deobf,...` 時被點名。

**授權與出處**：Apache-2.0 授權本文逐位元組隨附在
`decompiler-tools/2-deobfuscators/BaconGuardDeobfuscator/LICENSE`（11,558 B），
上游捆綁依賴的授權告示在 `THIRD-PARTY-NOTICES.txt`（449,725 B，逐位元組保留）。
release asset `bacon-guard-batch-2026-12-11.zip` 的 sha256
`24773a43d4fc00e057fa2a6e2717d1ae6807c0d5ed1eea4378c7a42264da3b82`、答案卡 asset
`bacon-guard-deobfuscated-samples-2026-12-11.zip` 的 sha256
`668a973a6fd986b8785e9ffa8d870a0a6b3b27a3c41e41ad6d09ae049dcb41f8` 都與 GitHub API
公佈的官方 digest 相符；釘選 commit `147d709418dbfa1b314835a8de55cf3733b564a9`
（2026-12-13）。二進位零改動，來源、hash、逐位元組宣告見該夾 `SOURCE.txt`。

**它做什麼、不做什麼**：`bgdeobf.exe` 的檔案模式靜態重組 Bacon Guard / FORGE v1
保護的 Luau 原始碼。我們逐行稽核過上游 Rust 原始碼：`fetch::`（含 reqwest、URL 抓取）
**只被 `src/bot.rs`（Discord 機器人）呼叫**，`src/cli.rs` 的檔案路徑沒有任何網路呼叫；
本樹的 `tools/bacon_deobf.py` 外層**永不呼叫** `--bot`、`--sandbox`、`--executor`
那些會跑使用者輸入或連網的開關，只呼叫純檔案模式
`bgdeobf.exe <input> --no-clean -o <output>`，並用上游自己文件化的
`BGDEOBF_LUAU_DIR` 指向隨附的 luau 工具（不修改任何上游檔案）。它不執行使用者輸入、
不上網。

**實測（2026-12-14，`p717_bacon_wrapper.log`／`p717_bacon_chain.log`）**：隨附的
178,551 B 答案卡輸入 `checks/stage3.payload.lua`（Bacon Guard v1.0.0 / FORGE，
build `1e43cd2ced2c`）經外層刨掉 3 行狀態頭後交出 41,365 B，與上游 regression
期望原始碼 `checks/stage3.recovered.lua` **逐位元組相同**（md5 `0e6bf625…`）；
從 `auto-decompile.py` 點名走整條鏈時 `[執行] [1/1] bacon_deobf` 出現、rc=0、
交付 42,994 B（含狀態頭）、刨頭後同樣 byte-exact。純文字輸入 rc=3、不交檔。
拆衛 4/4 PROVEN（`p717_neuter_audit.log`：拆註冊／拆 unproven_lift／拆 PARTIAL 頭
三道各自讓新測試變紅、上游二進位 sha256 釘死，還原後 md5 逐位元組相同、測試復綠）。

**仍刻意留下的限制**：一支答案卡的 byte-exact 不是任意檔案的等價性證明（上游自己的
verification 報告也明言 fidelity 有限：13 支樣本多數 identical、少數僅 reordered 或
differing）。因此外層一律加 `PARTIALLY_RESOLVED` 狀態頭、`unproven_lift=True`，
永不蓋 `FULLY_RESOLVED`。opt-in 工具不進凍結語料，強度倍率結構上不因它上升。


## 2026-12-15（p718）新增：luraph_buffer（Luraph buffer v1 靜態讀者）

`luraph_buffer` 是本樹第一台針對 **Luraph buffer v1**（ASCII85/lzma buffer、
8 位元組 XOR key、`ldexp` 雙精度、暫存器提升）的靜態讀者，也處理一條
WeAreDevs／Prometheus 靜態殼路徑。上游是
`tonybolivar/luraph-deobfuscator-updated` v0.2.0（MIT，釘選 commit
`150772edf1e77576f762d7ecee202f025155ab3b`，codeload zip sha256
`303c3ca1ecc37db397f24031018c84b5c710446893b8af8b74f41745ed800813`），
上游檔逐位元組放在 `decompiler-tools/2-deobfuscators/LuraphBufferDeobfuscator/_upstream/`，
Python 依賴收在 `_deps/`，授權與出處見該夾 `SOURCE.txt` 與根目錄
`THIRD_PARTY_LICENSES.md`。

**它做什麼、不做什麼**：外層 `tools/luraph_buffer.py` 呼叫上游 CLI `--emit luau`，
把提升出的 Luau 交回；前面加 PARTIALLY_RESOLVED 狀態頭。它是純靜態工具：
不把輸入交給 Lua 執行環境、不上網（上游 README 提的 Discord webhook 是它分析的
惡意程式行為，不是工具行為），唯一的子行程是 `java -jar unluac.jar` 把本機產生的
Lua 5.1 位元組碼轉回原始碼。Java 解析順序是 `DEOB_JAVA_EXE` → PATH → 由
`deob_paths` 推導的可攜 JRE，不改系統 PATH。p718 三方互審後另補兩道防呆：
① 殼檔／裸 payload 兩種模式**都試**，heuristic 只決定先後，猜錯有備援
（`p718_fallback_probe.log`）；② 先用同目錄暫存檔再 `os.replace` 寫出，
中斷不會留半份或截斷上一輪交付，答案卡交付仍與前測逐位元組相同
（431 B／md5 `daf969dd…`）。

**實測（2026-12-15，`p718_luraph_buffer_works.log`）**：自建答案卡
`checks/greeting.payload.bin`（50 B，程式是 `warn("hello oxygen")`）
`--emit ir` 解出常數 `hello oxygen`、1 函式／4 指令；`--emit luau` 交回
431 B、刨頭後過 `luac -p`，還原出 `L0_1 = warn` 與 `L1_1 = "hello oxygen"`。
整鏈 `[執行] [1/1]` 出現、rc=0；純文字輸入 rc=3 不交檔。上游自測
50 passed／27 skipped／7 subtests。拆衛 4/4 PROVEN（`p718_neuter_audit.log`）。

**仍刻意留下的限制**：一支自建答案卡只證明格式路徑走得通，不是任意 Luraph
腳本的等價性證明；`luac -p` 只證明語法可解析。因此它是一台 opt-in 引擎
（不在 `tool_order` 任何棒次列、只在 `--order luraph_buffer` 時點名）、
標 `unproven_lift=True`、交付封頂部分還原，永不蓋 `FULLY_RESOLVED`。
凍結 6 支 17 軸 Δ0，opt-in 工具不進凍結語料，強度倍率結構上不因它上升。


## 2026-12-16（p720）新增：nexus_deobf（NexusServices 靜態 VM 還原器）

`nexus_deobf` 是本樹第一台針對 **NexusServices**（obfuscating.lol）隨機化
stack-VM 混淆的靜態還原器。上游是 `biggesttard/nexus-deobfuscator`
（MIT，釘選 commit `f6729bfc6ef829cfe60c0ca77d70e9b6a56c1852`，codeload zip
sha256 `1c7c878e255581c428a34415c972883a7fa9e7b647a1ccc344126e365a7c78a6`），
逐位元組放在 `decompiler-tools/2-deobfuscators/NexusDeobfuscator/_upstream/`，
17/17 檔 md5 對照新鮮 codeload 解壓相同；授權與出處見該夾 `SOURCE.txt` 與
根目錄 `THIRD_PARTY_LICENSES.md`。

**它做什麼、不做什麼**：外層 `tools/nexus_deobf.py` 檢查前 4096 bytes 的
NexusServices 產生器橫幅，呼叫上游 `decompile --strict` 把 stack-VM 還原成結構化
Luau（if/while/for、區域變數、方法呼叫、閉包都在）。它是純靜態工具：
不執行輸入、不上網 — 上游另有一個用 lupa 執行還原結果的 `verify` 子命令，
我們**從不呼叫**。帶 `--strict` 是刻意的：上游 structuring 失敗時會靜默降級成
goto 版並只在 stderr 提示，加 `--strict` 讓那種情況直接 rc!=0、不交檔，
所以交付不會是悄悄降級的 goto 版。另擋純文字／同路徑／已存在的輸出檔，
拒絕覆蓋使用者檔案，並遮蔽個人絕對路徑。

**實測（2026-12-16，`p720_answer_cards.log`／`p720_depth.log`）**：上游三支真
答案卡 3/3 逐位元組還原（去除外層 4 行檔頭＋CRLF→LF 正規化後 body md5 與
outputs/ 完全相同：sample 5,146 B、sample_2 5,119 B、sample_3 23,689 B），
rc=0；`sample 3` 的 466,699 B 真殼還原出 583 行、36 函式／45 if／9 while／
7 for／79 區域變數／83 方法呼叫的結構化 Luau。純文字 rc=3、同路徑 rc=1、
已存在輸出 rc=1。拆衛 4/4 PROVEN（`p720_neuter_audit.log`）。

**仍刻意留下的限制**：三支答案卡逐位元組相同只證明它對上游針對的那個家族
有效，不是任意 NexusServices 檔（更不是你的檔）的完整等價性證明；上游是
beta、沒有等價證明器。所以它是 opt-in 引擎（不在 `tool_order` 任何棒次列、
只在 `--order nexus_deobf` 點名）、標 `unproven_lift=True`、交付封頂部分還原，
永不蓋 `FULLY_RESOLVED`。凍結 6 支 Luraph/MoonVeil 仍 17 軸 Δ0，opt-in 工具
不進凍結語料，強度倍率結構上不因它上升。

## 2026-12-17（p721）新增：luaobf_deobf（LuaObfuscator 六階段靜態還原器）

`luaobf_deobf` 是本樹第一台 biggesttard 的**六階段靜態** LuaObfuscator 還原器
（biggesttard/luaobfuscator-deobfuscator，MIT，main HEAD
`201403aa43d9e86b630d1e1f009b59d56ce2a673`，"Update LICENSE"，2026-11-26）。
它針對 lura.ph / luaobfuscator.com 的 Chaotic Good／Chaotic Evil／Obfuscate v1
家族，六階段依序是：偵測→控制流扁平化還原→自訂位元組碼解碼→加密字串表回收→
inline VM 提升→重組。Python 零相依、全程離線、不執行使用者輸入、不上網；
上游 README 自述 "No dependencies"，原始碼無 exec/eval/subprocess/socket 呼叫。

**它與既有 `ferib_deobf`／`leakd_luaobf` 的差別**：同屬 LuaObfuscator.com
（Ferib）品牌家族，**不是新品牌覆蓋**，今日新增的是一台不同的、帶可離線正向
答案卡的獨立讀者——upstream 用六階段管線與自己的 golden fixtures，既有
`ferib_deobf` 走的是另一個倉的 `deobfuscate.py`。誠實講，這是同一品牌的第二
讀者，不是把一個還沒人認得的品牌帶進樹裡。

原始碼逐位元組放在
`decompiler-tools/2-deobfuscators/LuaObfuscatorDeobf/_upstream/`（24/24 檔 md5
與新鮮 codeload 解壓相同，`scratch/p721_vendor_verify.log`；SOURCE.txt 先於
接線寫入）。外層 `tools/luaobf_deobf.py` 檢查前 4096 bytes 的產生器特徵
（LuaObfuscator.com / lura.ph 橫幅、LOL! marker，或 Chaotic-Evil 的
`bit32.bxor`＋`unpack or table.unpack` bootstrap——篇幅較短的答案卡只有
bootstrap 沒有橫幅，所以兩者都要認），呼叫上游 `-m deobf <in> --out <out>`，
拒純文字／同路徑／已存在輸出／個人絕對路徑，暫存後 `os.replace` 原子寫。

**它證明什麼、不證明什麼**：上游自帶的 Chaotic-Evil 答案卡
`tests/fixtures/sample_evil.lua`（1,421 B）經外層還原後逐位元組等於
`sample_evil.golden.json["lua"]`（192 B，md5 `3d02f24a143a5fff6b6811179a7895c8`），
較大的 `sample/sample.lua`（25,077 B）交出 14,363 B 可讀 Lua，上游 29 個測試
全過、純文字 rc=1 不交檔（`scratch/p721_candidate_evidence.log`、
`p721_vendor_verify.log`、`p721_neuter_audit.log`）。那證明它對上游針對的那個
家族真的能 work，**不是**任意 LuaObfuscator 檔、更不是你的檔會完整還原——
上游沒有等價證明器，所以它是 opt-in 引擎（不在 `tool_order` 任何棒次列、只在
`--order luaobf_deobf` 點名）、標 `unproven_lift=True`、交付封頂部分還原，
永不蓋 `FULLY_RESOLVED`。拆衛審計四道防線（註冊／封頂／產生器特徵守衛／
狀態頭拼接）全部「拆掉變紅、還原變綠且 md5 相同」（4/4）。凍結 6 支
Luraph/MoonVeil 仍 17 軸 Δ0，opt-in 工具不進凍結語料，強度倍率結構上不因它上升。

## 2026-12-18（p723）刻意留下的限制：unprom_deobf 與文件改善

`unprom_deobf` 是本樹第二台 Prometheus 家族靜態讀者（`Raikou-glitch/luau-deobf`
的 unprom，MIT，commit `709c0cce`，逐位元組 vendored 62 檔、
`SOURCE.txt` 先寫入）。它是純 Python 3 標準函式庫的 AST 還原器
（WrapInFunction／EncryptStrings／ConstantArray／Vmify），離線、**不執行輸入、
不上傳任何東西**；上游 13 個模組與 CLI 對 subprocess／socket／urllib／
loadstring／exec／eval 全部 0 命中（`p723_unprom_offline_audit.log`）。
外層 `tools/unprom_deobf.py` 只認前 4096 bytes 裡產生器自己寫進碼的形狀，
拒純文字／同路徑／已存在輸出／個人絕對路徑，暫存後原子寫，封頂部分還原。

**它證明什麼、不證明什麼**：上游 **4 張有效答案卡全部**逐位元組相同
（123／25／96／97 B，`p723_unprom_cards.log`；另有一個 `hello.original.lua`
是混淆前手寫來源、不是 deob 期望輸出，所以不是「5 張壞 1 張」），派工器實測
2,109 B 輸入交出 394 B／7 行／md5 `800b71ee3f992562fccd0962f561172f`
（`p723_unprom_deobf_works.log`）。但對凍結語料的 Prometheus 殼（22,686 B）
它只交 30,968 B，**比既有鏈同為 delivered 口徑的 35,495 B 還少**
（既有鏈另報 largest_produced 54,505 B，那是不同的量；
`p723_unprom_frozen_probe.log`）。同一支真實凍結殼的 `-v` 只跑了 `unwrap`
與 `constant_array`（94 常數回收、1,186 表達式摺疊、1 層包裹移除），
**Vmify 的 `vm_lift` 沒有觸發**，所以主力 VM 提升能力在該語料上沒有被觀察到
（`p723_depth.log`）。它不是升級版預設讀者，沒有推高 `readable_bytes`；
opt-in、不進任何棒次列、`unproven_lift=True`、永不蓋 `FULLY_RESOLVED`。
拆衛審計五道防線（註冊／封頂／產生器特徵守衛／狀態頭／**行為型**個人路徑）
全部「拆掉變紅、還原變綠且 md5 相同」（5/5，`p723_neuter_audit_v2.log`）。
完整的離線稽核含上游 25 個模組（含 `passes/`）與 CLI，對
subprocess/socket/urllib/loadstring/exec/eval 全部 0 命中；我們的外層只有
固定呼叫上游 CLI 的一處 `subprocess.run`，沒有 `shell=True`、不執行使用者檔的
內容（`p723_offline_audit_full.log`）。

**給使用者的操作提醒**：`--order unprom_deobf` 是**取代**整條預設鏈，不是
「多加一台」。如果你的目的是「原本的鏈再加這支第二意見」，要把
`unprom_deobf` 加在你原本 `--order` 清單的尾端（例如
`--order <你原本的順序>,unprom_deobf`），不要打成只有 `unprom_deobf`。
成功的時候會看到 `[unprom_deobf] [執行] ... 交付 ...` 那一行；若這台在本機
沒有註冊（例如某種精簡包），派工器只會印「點名的工具本機沒有，跳過」並以
零支工具繼續，這時請先跑 `--list` 確認它是否在清單裡。外層加在交付檔首的
三行 `--` 註記是**狀態契約**（判詞器會讀它來決定部分還原），不是可以手改或
刪除的說明；`DEOB_LANG=en` 會換成英文檔頭，但那是不同的開關，不是命令列的
`--lang`。本專案的 Python 測試是自跑式 `t_*` 函式（由
`tests/test_auto_decompile.py` 自己收集、npm test 呼叫），`pytest -k` 收集不到
那些案例；請以 `p723_npmtest.log` 的 295 tests passed／0 FAIL 為準。

**p722 三方互審三條文件改善的處置**：
1. `luraph_v151` 完全離線：它會在隨附 Luau／Roblox 沙盒裡執行輸入以解 VM
   常數，但**不上傳**、不連線；不想要這種引擎可用 `--static-only` 或
   `PUBLIC_MODE` 禁用（它已在 `INPUT_EXECUTING_EXTERNAL_KEYS`）。
2. 死載荷移除只針對「在整份 body 恰好出現一次、且為上游 emit 固定形狀」的
   `payload_fn_N` 頂層閉包；被參考者保留，其餘位元組不動。
3. **刻意留下的限制**：目前移除死載荷時沒有輸出移除數量註記，也沒有保留
   開關。上游 `_upstream/` 的「零改動」宣告只涵蓋 vendored 原始碼；要保留
   死載荷必須自行修改外層 `tools/luraph_v151_lift.py`，本交付不提供開關。

更正上一輪的措辭：ZERO v2.21 與 IronBrew2 的 `lua_source` 靜態讀者**都已在樹內**
（`src/zero_obf.js` 與 `2-deobfuscators/IronBrew2Deobfuscator/`，見上面兩節），缺席的不是
解碼器，而是這兩台 VM 的指令集提升：凍結 ZERO 殼的 `folded`／`vmInlined`／
`junkRemoved` 三項實測皆為 0，凍結 IronBrew2 殼只交出 2,264 B 可讀來源。
凍結 6 支 Luraph／MoonVeil 17 軸 Δ0、六個 never entered proto 仍在，本輪沒有任何 FULL 宣告。

## 2026-12-18（p724）ZERO v2.21 的第二階段金鑰表：補上三種位元運算

`src/zero_obf.js` 的 `staticBitExpr()` 原本只認得 `band`／`bor`／`bxor`／`lrotate` 四種
編譯期常數。產生器實際還會寫出 `arshift`（算術右移）、`rrotate`（右輪轉）與
`bnot`（單元反）；這些讀值全部是常數，原本卻因為一個運算子不認得而讓**整份殼**
回 `RC4 routine shape not recognised`，連已經可解的字串池都一併放棄。

今日把這三種運算按 Lua 5.1 `bit32` 語意加進同一張表，並保留「表外的運算子一律拒收」
的 fail-closed 行為；新增兩條回歸案例（可解的常數表、不認得的 `bswap`）在
`tests/zero.test.js`。行為型拆衛實測：拿掉新增的三格後新案例變紅
（`45 tests passed／1 FAILED`），還原後 `46 tests passed`。同一支探針
`scratch/p724_bit32_probe.cjs` 對同一份 1,073 B 合成殼，改前 `ok=false`、改後
`ok=true` 且兩條字串都解出。

**刻意留下的限制**：這一格只補了金鑰排程的靜態求值，沒有碰 ZERO 的 VM 指令集；
凍結 ZERO 殼的 `folded`／`vmInlined`／`junkRemoved` 仍是 0，交付照樣封頂在部分還原。

## 2026-12-20（p732）MoonVeil 1.2.2 的 dispatcher 別名常量傳播

`src/astclean.js` 現在能把狀態機 `elseif` 分支裡指派的
`string.char`／`string.byte`／`bit32.bxor` 別名，帶到狀態機退出之後的解密閉包。
證明是有界的：字面表與算術常數在離線 token 上求值，最多模擬 64 步，必須證明
別名分支在退出前被走到、其他分支沒有重綁，且沒有環境寫入或動態載入。
117,525 B 的真實 v1.2.2 樣本實測：370 個解密閉包中 336 個折成字面值，
剩下 34 個的呼叫參數是變數或巢狀函式，不是字面值，這一支不做全域常數傳播，
所以保留原樣。

**刻意留下的限制**：這是有界的狀態機證明，不是完整語意等價證明；
靠這條路徑折出的字串會在交付檔頭的 `還原統計` 以 `dispatcher_folds` 如實揭露，
交付狀態仍是 `PARTIALLY_RESOLVED`，`unproven_lift` 不摘，不宣稱 `FULLY_RESOLVED`。

## 2026-12-23（p753）偏求值去虛擬化器 goldzik_luraph_deob（opt-in）

本輪新增 `goldzik1/luraph-deobfuscator` v0.1.0（MIT commit `0aba9f72…`，344 檔逐位元組
vendored 於 `2-deobfuscators/GoldzikLuraphDeobfuscator/`，見該夾 `SOURCE.txt` 與
`THIRD_PARTY_LICENSES.md`）。它是本樹第一台真正以**偏求值（partial evaluation，
第一 Futamura 投影）**還原 Luraph v14.0–v15.2 的引擎：把受保護腳本自帶的解譯器
當成已知程式、VM 字節碼當已知資料，在它自己實作的 JS Lua 執行環境中逐函式求值，
把只依賴已知值的步驟算掉，剩下的寫成普通控制流。上游 README 對 447 支公開樣本
回報 433 支完整還原、v15.0 38 支中 31 支完整；與本樹上游 `caomod2077`
commit `d941f25` 對打，`9eccab05` 從 10,770 行／25 gaps／242 s 降到 2,759 行／
3 gaps／9.8 s（上游數字，本輪未對真樣本實跑，見下）。

**安全定位（比照 goofy，不靠自律）**：`lib/vm/bootstrap.js` 會在它自己的隔離
JavaScript mock host 裡**執行**受保護腳本的啟動階段以取得解密金鑰；它不是純靜態
「把位元組當資料讀」的還原器，所以不進 `auto-decompile.py` 自動工具清單、
`detect` 留空、不進任何 `tool_order` 棒次列、不在 `--static-only`，只能由使用者
手動 `--order goldzik_luraph_deob,...` 點名，且請只用在自己有權執行的檔案上。
外層 `tools/goldzik_luraph_deob.py` 永不帶上游的 `--verify`、加 `PARTIALLY_RESOLVED`
頭、拒空／同路徑／非 Luraph 輸入，並標 `unproven_lift=True`。

**本樹實測（只用合成夾具，不碰真實／不明樣本）**：上游 `node test/run.js` 46/46
測試檔全過；以 `test/vmgen` 現場生成的合成 Luraph v15 夾具（24,526 B，帶
`REVELUNE-SYNTHETIC-DEOBF-FIXTURE` 標記）經適配層還原出 484 B 可讀 Lua
（`add`／`fib`／表／迴圈／`setmetatable`／字串常數），過 `luau-ast` 語法閘；
`tests/test_goldzik_luraph_deob.py` 22/22 通過（含 4 項 fail-closed 負例）。
**刻意留下的限制**：本輪未在真實 Luraph 樣本上實跑（避免在上游 mock host 內執行
不明輸入），上游公開對打數字僅作 prior art 引用，不作本樹交付主張；無等價性證明，
交付封頂 `PARTIALLY_RESOLVED`／`unproven_lift`，不碰三態、不蓋 `FULLY_RESOLVED`。
ZERO v2.21 VM 指令集與 IronBrew2 的提升空間仍如 p724/p726 所記，未動。

## 2026-12-24（p754）階段一收口：有界收斂至 341/370 與驗收閘

p732 記的「336/370、剩 34」是**單次** `xorDecoderPass` 的數字，不是 `clean()`
的實際能力。逐 token 取證顯示那 34 並非全是「索引位置的字面量」：其中 5 處是
**巢狀 decoder 實參**——外層解密閉包的第二個實參本身又是內層解密閉包，內層折出
字面串後，外層才具備兩個字面實參。為此 `src/astclean.js` 把單輪本體抽成
`xorDecoderPassOnce`，外層 `xorDecoderPass` 做最多 4 輪的有界收斂：每輪對已證
輸出重跑完全相同的守衛，不鬆綁任何一格；遇到預算／deadline 如實回報 `stopped`
並保留先前已證的折疊；收斂是冪等的。

117,525 B 真實 MoonVeil 1.2.2 樣本：`xorDecoderPass` 單次呼叫即折 341／370，
與 `clean()` 的多輪結果一致；`clean()` 輸出 md5
`9bdedebd44447453ba7ce27695b88647` 與改前逐位元組相同（不傷現有成果）。
剩 29 個閉包的兩實參皆為識別字，且至少一個在它所在的 `if/elseif` 狀態機分支內
沒有任何字面量指派，其值必來自分支外的執行期狀態；只數「呼叫點前全文指派」會誤判
（別的分支裡的單一字面量指派不代表本分支到達呼叫點時的值）。因此 341/370 是
現有靜態證明下的安全上限，不是偷懶沒做完，也不得硬折那 29 處。

新增 `tools/stage1_acceptance.py` 作為可重複驗收閘（檢查 341/370、冪等、解析閘、
`clean()` 輸出 md5 釘選、29 處分支域不可折證據），以及
`tests/test_stage1_acceptance.py` 17/17（含 3 項拆衛）；`tests/astclean.test.js`
真樣本斷言收緊到 341／29，並補巢狀收斂正／反例。本工具不執行 Lua、不上網、
不碰 FULL/PARTIAL/UNRESOLVED 三態；狀態如實維持 `PARTIALLY_RESOLVED`、
`unproven_lift` 不摘，不宣稱 `FULLY_RESOLVED`。

## 2026-12-24（p755）靜態 IronBrew 2 去虛擬化器 ironbrew_static_deob（opt-in）

本輪新增 `Melodieshusband/IronBrew-Deobfuscator`（Apache-2.0，commit
`b4e937baac7e31a24c7722e94fbba31dbf0bec02`，codeload zip 40,899 B、sha256
`3c5b7cc5…`；18 檔逐位元組 vendored 於
`2-deobfuscators/IronBrewStaticDeobfuscator/`，見該夾 `SOURCE.txt` 與
`THIRD_PARTY_LICENSES.md`）。它的 `ironbrew2/` 是**純靜態**的 IronBrew 2 去虛擬化
器（base-36 LZW 解壓、單 bytes XOR 金鑰與常數標籤分析、位元組碼反序列化、
superoperator 拆分與分類、Lua 提升），純 Python 標準函式庫、零外部相依、
**從不執行受保護腳本**，正對 p754 輪報點名「ZERO v2.21／IronBrew2 VM 指令集
提升仍是基本面、未動」的那一格；`ironbrew1/` 為上游實驗性部分支援，一併逐位元組
隨附，但本樹適配層只驅動 `ironbrew2/`。

**本樹實測（只用本樹自己混淆器從凍結探針生成的合成 IronBrew 2.7.0 殼，
`tests/fixtures/ib2_static/shell_270.lua` 14,807 B，不碰真實／不明樣本）**：
上游 `ironbrew2/deobfuscator.py` rc=0，xor_key=148、58 個 op handlers
（3 個 UNKNOWN）、43 根指令／13 常數／3 原型，交出 466 B 可讀 Lua，含
`setmetatable`、`__index`、`tostring`、`print("sum=" ...)`。

**刻意留下的限制**：輸出仍帶 Lua 5.2 `goto`／標籤語法與未解析暫存器
（`r0`/`r2`/`r4`…），過不了 Lua 5.1 解析閘門（`luac -p` rc=1）；上游 README
「100/100 測試樣本解出」是其宣稱、本輪未對真樣本實跑，不作本樹交付主張。
因此比照 opt-in：`detect` 留空、`enabled: false`、不進任何 `tool_order` 棒次列、
不在 `--static-only`，只能 `--order ironbrew_static_deob,...` 手動點名；外層
`tools/ironbrew_static_deob.py` 加 `PARTIALLY_RESOLVED` 檔頭、拒空／同路徑／
不存在輸入、不執行 Lua、不上網。`tests/test_ironbrew_static_deob.py` 36/36
（含 3 項拆衛）。無等價性證明，交付封頂 `PARTIALLY_RESOLVED`／
`unproven_lift`，不碰三態、不蓋 `FULLY_RESOLVED`。

## 2026-12-24（p756）階段四第一刀：受控 Concolic 路徑探索 concolic_explore

五階段路線階段四（Concolic 路徑探索＋自動模式挖礦）的第一刀落地：
`tools/concolic_explore.py`（純標準函式庫，我們自己寫）把 p737 的靜態前置
`tools/anti_sandbox_probe.py` 所列環境依賴／比較值（PlaceId／Name／UserId 白名單、
`table.create(-1,…)` 負數陷阱）接成**多輪重跑**：為每個注入候選值偽造一份環境回傳值，
經 `core/sandbox.py::spawn` 的硬上限在 `bin/luau.exe` 跑
`tests/fixtures/synthetic_concolic/` 內帶 `-- REVELUNE-SYNTHETIC-CONCOLIC-FIXTURE`
標記的無害合成夾具，記錄每輪走到哪些分支、解出哪些條件常數，再彙總「基線沒走到、
注入後才解鎖」的隱藏邏輯；同時以代理 `table` 攔截 `table.create` 負數長度並錯誤恢復。

**本樹實測**（合成夾具 `case_whitelist.luau`）：基線 3 個 frame（兩個 default 分支＋
1 次 `table_create_negative` 陷阱恢復），7 輪注入全部 rc=0，解鎖 3 個隱藏分支與
3 個條件常數（`PlaceIdBranchUnlocked`／`NameBranchUnlocked`／`UserIdBranchUnlocked`）；
`--self-test` 13/13（p757 納入第二份夾具後擴為 20/20）、
`tests/test_concolic_explore.py` 10/10（含 3 項拆衛）。
`tests/fixtures/synthetic_concolic/` 的夾具是本樹自製合成輸入，非真實樣本。

**安全邊界與誠實限制（寫死，fail-closed）**：只接受 allowlist 目錄內帶合成標記的夾具，
拒絕執行不明樣本、不碰 `sample/`、不開網路、不改 `runtime/envlog.luau` 或
`runtime/envlog_trace_hook.luau`；注入輪數硬上限 24。注入值是靜態探針的候選，
不是已驗證的真實環境；結果只是合成夾具在受控環境下的實際行為，不是語意等價證明、
不宣稱任何真實腳本的反沙盒已被繞過，也不改 FULL/PARTIAL/UNRESOLVED 三態判詞。

## 2026-12-24（p757）階段四第二刀：Auto-Pattern Mining 差分對照學習

第一刀把受控 Concolic 探索跑通後，第二刀 `tools/auto_pattern_mine.py`（純 Python 標準
函式庫，我們自己寫）把第一刀在**兩份**帶 `-- REVELUNE-SYNTHETIC-CONCOLIC-FIXTURE`
標記的無害合成夾具上跑出的多輪差分當作語料，自動挖「環境守衛 → 解鎖」模式並做
**差分對照驗證**：

- 新增 held-out 夾具 `tests/fixtures/synthetic_concolic/case_whitelist_b.luau`：與第一份
  `case_whitelist.luau` 環境鍵（PlaceId／Name／UserId）與守衛結構相同，但白名單字面值、
  分支名、條件常數名全不同，讓「具體值 vs 可遷移結構」可對照。
- 兩類模式：具體值模式（`PlaceId=2753915549 ⇒ branch:placeid_whitelist, const:1`）
  與結構模式（`env_key=PlaceId ⇒ 解鎖 {branch, const} 且兩者 value 相同`）。
- **本樹實測**（雙向交叉對照）：3 個跨夾具共同證實的結構模式（PlaceId／Name／UserId）
  全數遷移 `3/3`；具體值模式一字不遷移 `0/5`——證明學到的是「守衛鍵 → 解鎖結構」的
  規律，不是死記某一份夾具的字面值。`--self-test` 16/16、
  `tests/test_auto_pattern_mine.py` 12/12（含 allowlist／marker／crosscheck 三項拆衛）。
- `origin=pattern://<語料sha256>#auto_pattern_mine`，把模式綁回同一批輸入位元組。

**安全邊界與誠實限制（寫死，fail-closed）**：只接受 allowlist 目錄內帶合成標記的夾具，
複用第一刀 `_validate_fixture` 並自帶第二道標記復檢（縱深防禦）；Python 側自己不 spawn
任何跑 Lua 的行程，所有執行只經第一刀 `concolic_explore.explore()` →
`core/sandbox.py::spawn` → `bin/luau.exe`；夾具數上限 8、每份輪次上限由第一刀保證。
組出的模式清單只是信心附註，**不是語意等價證明、不宣稱任何真實腳本的模式已被自動還原、
不改 FULL/PARTIAL/UNRESOLVED 三態判詞**，不開網路、不改寫輸入、不改 `runtime/envlog.luau`。

## 2026-12-24（p758）階段五：受控 Worker Pool＋本地回環 Web UI 儀表板

自動化五階段路線最後一階落地，分調度層與呈現層兩支純 Python 標準函式庫工具：

- `tools/worker_pool.py`：把前面各階段已落地、唯讀、不執行不明 Lua 的 4 支工具自檢
  （`anti_sandbox_probe`、`dialect_syntax_gate`、`ir_pipeline`、`auto_pattern_mine`，
  全部固定 `--self-test` 引數）放進有界工作池並行調度：執行緒上限 `MAX_WORKERS=4`、
  每任務逾時 `TIMEOUT_SEC=120`、所有子行程經 `core/sandbox.py::run` 硬上限、逾時即殺。
  白名單寫死在 `TASKS`，`_allowed()` fail-closed 拒絕任何表外任務；
  `origin=workerpool://<白名單sha256>#auto` 把報告綁回同一批任務位元組。
  `--self-test` 14/14、`tests/test_worker_pool.py` 11/11（含 allowlist／origin 兩項拆衛）。
- `tools/local_dashboard.py`：以 `http.server` 在 `127.0.0.1` 回環位提供唯讀 Web UI，
  只接受 GET 且只認固定端點 `/`、`/health`、`/report`、`/stages`；POST／PUT／DELETE／PATCH／
  HEAD 一律 405，任何其他路徑（含 `../` 遍歷）404。不接受 POST、不讀請求指定的任意路徑、
  不執行命令、不 spawn 子行程；資料來自啟動時一次性載入的快照（經 `--report` 或 `--inline`），
  請求處理期間不碰檔案系統，HTML 值一律跳脫。`--self-test` 15/15（含真實回環 HTTP 往返）、
  `tests/test_local_dashboard.py` 8/8（含 host／get／post 三項拆衛）。

**安全邊界與誠實限制（寫死，fail-closed）**：只調度白名單內工具的唯讀自檢，不執行不明樣本、
不碰 `sample/`、不開網路（儀表板僅綁回環）、不改寫輸入、不改 `runtime/envlog.luau`；
結果只是這些自檢在受控環境下的實際通過與否，**不是語意等價證明、不宣稱任何真實腳本已被還原、
不改 FULL/PARTIAL/UNRESOLVED 三態判詞**。五階段路線至此全數落地。

### 2026-12-24（p759）階段三 IR Pass 擴充：語法上全域 `bit32.bxor` 窄域常數摺疊

`tools/ir_passes.py` 由 1.0 升為 1.1，在原有 Add/Sub/Mul 窄域整數常數摺疊
（|a|,|b|,|result| ≤ 2^31）之外，新增對**語法上全域** `bit32.bxor(安全整數, 安全整數)`
的 uint32 結果摺疊（r ∈ [0, 2^32)）。`bit32` 必須是 `AstExprGlobal`，若被區域變數／
upvalue 遮蔽，IR 形狀即不匹配、不摺疊；自呼叫、方法呼叫、引數個數不對、浮點、
一元負號、非常量引數一律 fail-closed。`check_proof()` 對 Bxor 以**兩道獨立護欄**
（結果上界 `0 <= r < 2^32` 與 `FOLD_OPS["Bxor"]` 的 uint32 mask）把關，
再以 int64 不溢位與 double 精確表示雙重論證驗證等式，並由 `_fold_sites()` 對
AST 層 Call→Constant 差異點做對稱檢查，任何非已證明形狀的改寫即 `PassError`。

- 自檢 `tools/ir_passes.py --self-test` 10/10、`tests/test_ir_passes.py` 16/16
  （含 `t_neuter_bxor_guard` 拆衛：同時拿掉兩道護欄後越界 uint32 證明會被接受、
  生產版拒絕，反證護欄非死代碼）。
- 真實凍結語料 A/B（`scratch/p759_ab_evidence.json`）：
  `obscura_L3_910c1a4e5b3b.out.lua` 與 `zero_offline_L3_a6330c4029d7.out.lua`
  的可解析 `bit32.bxor(常數, 常數)` 行 6/7 `CONSERVED`、bxor 常數 9→0
  （含 bxor 摺出常數後再與外層算術連摺）；第 7 行因單行截斷語法不完整 fail-closed
  降 `UNPROVEN`，整檔受既有 IR 管線 latin-1 編碼限制同樣 fail-closed——
  兩者都是如實擋下、不冒充通過。
- **未接入生產鏈**：依 p746 血淚教訓，接入前必須對 v15.0（`9eccab` 451,788 B）
  等全部舊格式做真實 A/B 回 regress 並確認新格式生效、舊格式不被誤傷；本輪只把
  能力做實並以真實語料驗證，**不宣稱強度／深度提升、不碰三態、不執行 Lua、不上網、不改寫輸入**。

### 2026-12-26（p770）五階段收口：統一管線 `stage_pipeline`＋Worker Pool 擴為 8 項

把 p754～p759 各自落地的五階段從「彼此孤立的自檢」收口成一條可重查的端到端流程：

- 新增 `tools/stage_pipeline.py`＋`tests/test_stage_pipeline.py`（純標準函式庫）：
  依序跑階段一驗收閘（真樣本 341/370、29 處不可安全折）、階段二受控 hook＋雙軌
  （兩份合成夾具、六種事件、AGREE）、階段三 IR 往返閘＋窄域常數摺疊（printer 3/3
  CONSERVED、fold 3/10 CONSERVED 其餘 fail-closed UNPROVEN）、階段四 Concolic＋
  模式挖掘（結構模式 3/3 遷移、具體值 0/5 遷移）、階段五 Worker Pool 全數通過；
  報告 `schema=revelune.stage-pipeline/1`、`origin=pipeline://<報告sha256>`、
  每階段 `DONE/FAIL/SKIPPED` 如實回報（缺 node 或 luau-ast 時 SKIPPED 不冒充通過）。
  自測 11/11、單測 9/9（含 origin／階段失敗兩項拆衛）。
- `tools/worker_pool.py` 白名單 4→8：加入 `concolic_explore`、`envlog_trace_hook`、
  `ir_passes`、`ir_printer`，覆蓋五階段全部已落地工具的 `--self-test`；
  `tools/local_dashboard.py` 的 `STAGES` 同步為收口後狀態（階段一如實維持
  `PARTIALLY_RESOLVED`）。
- 邊界不變：階段二、四只跑自帶無害合成夾具；階段一、三為唯讀靜態分析；
  階段五只調度白名單自檢；不執行不明樣本、不碰 `sample/`、不開網路、不改寫輸入、
  不改 `runtime/envlog.luau`。CONSERVED/UNPROVEN、事件流與模式清單只是信心附註，
  **不是語意等價證明、不宣稱真實腳本已被還原、不改 FULL/PARTIAL/UNRESOLVED 三態判詞**；
  強度／深度如實不因人為灌水而上升。

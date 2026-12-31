# 第三方工具授權明細（Third-Party Licences）

本專案（Revelune / LuaRestore）本身以 [GNU AGPL v3](LICENSE) 發布，作者／維護者為
ezez.ez（Discord：`ezez.ez`），協助者為 caomod2077；重散布或改作請保留作者標示與授權原文。
但**內建**了一批第三方的反編譯器與去混淆器，放在 `decompiler-tools/` 底下，另有
`--provision` 執行期自動抓到 `decompiler-tools/_downloaded/` 的工具。這些第三方工具
**各自保留自己的授權**，與本專案的 AGPL v3 無關；其中有多個是 **copyleft（GPL／AGPL）**，
還有幾個**上游根本沒有發布授權條款**，重散布（例如把整個 zip 再散佈出去）時務必先讀下面的說明。

> 本文件每一項都是**逐項查證**過的：先看 `decompiler-tools/` 實際有沒有授權檔，再連到該工具
> 自己的上游倉庫核對。**查證日期：2026-10-04**。與外部審查說法不符之處在文末「核對結果」
> 一節標出；查不到授權的項目一律寫「查無」，不會套一個看起來合理的條款上去。

## 為什麼要列這個

- 有 copyleft 的工具（GPL／AGPL）若被再散布，通常要求一併提供來源碼、保留授權聲明，
  且衍生作品得用同條款釋出。
- **沒有授權條款的工具預設是「保留所有權利」**（all rights reserved）。再散布的權利不明，
  要散布前得先向上游取得書面同意，不是「找不到授權檔就當它是 MIT」。
- Apache-2.0 雖然寬鬆，但要求再散布二進位檔時**附上授權原文**，所以已隨附（見下方 unluau）。

## 0. 核心 Luraph v15 外部貢獻（2026-12-22 納入）

| 檔案 | 用途 | 授權（查證結果） | 依據 |
|---|---|---|---|
| `core/obfuscators/luraph_v15/normalize152.py` | 把 Luraph v15.2 的兩層 closure maker 正規化成 v15.0 maker 形狀；只在 `deob.js` 判定為 `luraph_v15` 時執行，沒有這種形狀就 exit 3 不改檔 | **MIT** | 上游 <https://github.com/caomod2077/Deobfuscator-Luraph-V15> 根目錄 `LICENSE` 為 MIT，`Copyright (c) 2026 caomod2077`；納入 commit `d941f25ccc8c6d0cd519aeaf00433dbba96c554b`（PR #10，作者 TurGangS） |
| `core/obfuscators/luraph_v15/devirt.py`、`core/obfuscators/luraph_v15/driver.py`、`core/harness.py`、`deob.js`、`runtime/envlog.luau`、`src/driver.js` | 同一個 PR 的最小補丁：factory (-> proto) 綁定、harness 退出回報、常數輪失敗仍提升、JSON 路徑轉義、`keep_harness` 傳遞 | **MIT** | 同上；逐段以文字插入，完整的 MIT 授權與著作權聲明保留在本節 |

完整 MIT 授權原文（逐字）：

```
MIT License

Copyright (c) 2026 caomod2077

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 1-bytecode-decompilers（位元組碼 → 原始碼）

| 工具 | 在本專案的用途 | 授權（查證結果） | 依據 |
|---|---|---|---|
| **unluac-rs** | Lua 5.1–5.5／LuaJIT 2.1／Luau 位元組碼反編譯（Rust） | **MIT** | 隨附 `unluac-rs/LICENSE.txt`：`Copyright (c) 2026 x3zvawq` |
| **jte_lua_decompiler**（上游 jte/lua-decompiler） | Lua 5.1／5.4 與 LuaJIT 位元組碼 → 原始碼（Rust 原生，`--decompile`）。2026-11-01 起接進派工的 `lua_bytecode`（排在 `unluac_rs` 之後）與 `luajit_bytecode`（排在 `ljd` 之前）；**Luau 那兩列沒有用它**（實測看得懂但交回的檔跑起來是錯的）。交付的是本機從上游 commit `feef0240` 建置的單一 exe，上游原始碼不進交付 | **雙授權 MIT OR Apache-2.0**，兩份本文都隨附、逐字未改 | 隨附 `jte_lua_decompiler/LICENSE-MIT`（1,060 B，md5 `3e6d4329cd18321c23044b76711c148f`，`Copyright (c) 2026 jte`）與 `LICENSE-APACHE`（11,358 B，md5 `3b83ef96387f14655fc854ddc3c6bd57`，Apache 2.0 全文）。上游 <https://github.com/jte/lua-decompiler>，`git ls-remote` 釘選、zip sha256 與建置記錄見該目錄 `SOURCE.txt`。**它的間接依賴要分開看**：上游 `Cargo.toml` 以 git 相依那顆 `luac-parser`（`Cargo.lock` 釘在 `00b3544e`）**查無授權文本**——倉庫根目錄沒有 LICENSE 檔、`Cargo.toml` 只有 `license = "MIT"` 一句宣告，與下面 `luac-parser-rs` 那一筆同一型；我們交付的是把它靜態鏈進去的單一 exe，所以散布前先讀下面「只有宣告、查無文本」那一節 |
| **luad**（上游 dweekly/luad） | 讀 Lua 5.1–5.5 位元組碼的**結構**並交回一份 JSON 報表：方言判定與其實證、檔頭宣告的整數／字長、主原型體的指令數／常數數／上值數／子原型數、上游自己給的判定。**它不反編譯、不去虛擬化、不執行輸入**，交回的不是原始碼，因此不在任何棒次列裡（要使用者自己 `--order luad_inspect` 點名） | **雙授權 MIT OR Apache-2.0**，兩份本文都隨附、逐字未改 | 隨附 `luad/LICENSE`（1,074 B，md5 `48fcb78e4bb3a3642632dd16cf40d9f4`，`MIT License / Copyright (c) 2026 luad contributors`）與 `luad/LICENSE-APACHE`（11,357 B，md5 `86d3f3a95c324c9479bd8986968f4327`，Apache 2.0 全文）。來源 <https://github.com/dweekly/luad>，預設分支 `main` 的 HEAD `1973cf08570f0a3fb6f7e93a6ae70c21937d6635`（2026-10-28T20:23:29Z）；2026-11-02 由 codeload 原始碼 zip 取（1,738,269 B，sha256 `918a79a601afa40a5dab237b4cee7b324e44b02a080fc205dba0c71a9a51b0aa`），交付的是本機 `cargo build --release -p luad-cli` 的產物 `bin/luad.exe`（5,907,456 B，md5 `1ac0dee514aa5fb10d5df54abc0a51fa`，`--version` → `luad 0.4.1`）與上游 `README.md`（22,680 B，md5 `d1a13db9c7e6375e610f692ed2280d49`）；上游原始碼不進交付。**這是我樹第 2 個雙授權 MIT／Apache-2.0 的內建**（第一個是 2026-11-01 的 `jte_lua_decompiler`）。建置這一側要老實講一句：w64devkit 的 `ld` 沒有 `libgcc_eh.a`，而 Rust 的 mingw 鏈接配方會要它，所以建置時用 `LIBRARY_PATH` 指到專案內一個暫存目錄，裡面放的是 `libgcc.a` 改名的一份副本——**使用者自己那套 w64devkit 一個位元組都沒動**，這一條只影響二進位怎麼編出來，不影響它讀什麼、寫什麼 |
| **luadejit**（上游 ModifAmorphic/luadejit） | LuaJIT 2.x 位元組碼 → 原始碼（Rust）；純靜態、不執行輸入、不上網；opt-in `--order luadejit,main_launcher --static-only --no-provision`，成功也不證明完整，交付封頂部分還原 | **GNU GPL v3** | 隨附 `luadejit/LICENSE` 全文。來源 <https://github.com/ModifAmorphic/luadejit>，釘選 `main` HEAD `76eceae57485d16b0e647c33ca70ad1a3cf0e3d0`（2026-06-23T16:45:44Z）；codeload zip 377,569 B、SHA-256 `baaa204b27a4883f27ff8576e8225668839347e244bfed3c02e8b45ea82c7a62`。上游來源、tests、fixtures、文件與 LICENSE 逐位元組保留；另加本機 Rust 1.99.0／MSVC 14.51 建置的 `bin/win-x64/luadejit.exe`（450,560 B、SHA-256 `b6a60d1443711fce25ff7fc5cebcd0adfaae4f828dd84d4e1cb82e8abb78d05c`）。457 測試通過；85 支非空 fixture 中 70 支與答案卡兩側都 exit 0 且 stdout 相同，15 支兩側都 exit 1 不算成功；本樹 9 支真 LuaJIT chunk 只解出 2 支，其中 1 支行為成功，LJD 則 9/9，所以不進預設排名。完整限制與建置記錄見 `luadejit/SOURCE.txt` |
| **unluac** | Lua 5.0–5.4 位元組碼反編譯（Java） | **MIT**（permissive） | 隨附 `unluac/license.txt`：`Copyright (c) 2011-2020 tehtmi` / `With Portions Copyright (c) 2014 Thomas Klaeger`。上游位置是 SourceForge：<https://sourceforge.net/projects/unluac/>（`tehtmi` 在 GitHub 上沒有這個倉庫，別照 GitHub 找） |
| **opsleuth**（上游 zzoraemon043/opsleuth） | 把「作業碼被重新編號」的 Lua 5.1 位元組碼推回標準表、改寫成 stock 位元組碼，交給同一次的讀者反編譯。**它不執行輸入、不上網、自己不多還原任何語句**，而且不在任何棒次列裡（要使用者 `--order opsleuth,unluac_rs --static-only --no-provision` 自己點名） | **MIT** | 隨附 `opsleuth/LICENSE`（1,065 B，md5 `3ea790602251c16b438b2ad9d05ba7bd`，sha256 `cb57112c7f979e2be160f188bf18dad35363cb431a112019cc3824a7bb033062`，首行 `MIT License`）。來源 <https://github.com/zzoraemon043/opsleuth>，2026-11-04 以 `git ls-remote` 釘 `main` 的 HEAD `b37f39c0c576a1210a310a36a45fa20e5c06b6f5`（commit 標題「新增：GitHub Pages 線上試用」，2026-10-21T11:39:46Z）；由 codeload 原始碼 zip 取（187,751 B，sha256 `dfe3e87ce58e6129eb3a9cd2b40e4ee12ed76cdc0278975ac4027c2935b2907f`）。**這一份交付的是上游原始碼本身**（105 檔、754,631 B，逐位元組未改，另加我們寫的 `SOURCE.txt` 共 106 檔／759,526 B；扣掉 `.gitattributes` 與 `.github/workflows/` 那 4 檔上游自己的 CI 管線），與 `luad`／`luadicrous`／`jte_lua_decompiler` 那幾列「只放本機建置的 exe」不同——它是純 Python 標準函式庫的套件，沒有任何需要建置的執行檔。隨附的 `tests/data/`（7 支 stock Lua 5.1＋7 支 stock LuaJIT 2.1＋它們的原始源碼）是它自己的真值語料，也是 2026-11-04 那些數字的測量依據，照第六節那條既定決策留在交付裡。實測、精度隨批次的限制、以及 LuaJIT 那一側為什麼拒絕，逐條寫在 `opsleuth/SOURCE.txt` 與 `README_ENGINES.md` |
| **Tovek / luau-lifter**（上游 Kiet1308/Tovek） | Luau 位元組碼 v4～v14 → 原始碼的第四位讀者；**不在任何棒次列裡**（要使用者 `--order tovek_dec,luau_dec,main_launcher --static-only --no-provision` 自己點名），也不執行輸入、不上網 | **MIT**（`Copyright (c) 2024 Jujhar Singh, Mathias Pedersen`） | 隨附 `Tovek/LICENSE.txt`（1,106 B，md5 `02a698beb9f5ffe7d562168c82810948`，sha256 `d4b5fdbba82c029a6a843484061bda8eece52c67e57489bf83be0cc1286edf5f`，首行 `MIT License`）。來源 <https://github.com/Kiet1308/Tovek>，2026-11-05 以 `git ls-remote` 釘 `main` 的 HEAD `a70720174f61028af9e38e8f6761d18c422c0bc7`（commit 標題「Films play on Safari and iPhone」，2026-11-02T08:57:49+07:00）；由 codeload 原始碼 zip 取（6,374,883 B、1,417 條、sha256 `864fa522768722558cb107681a70dd280699dca98a59d5177dad8bba50539bac`）。交付的是本機建置的 `bin/luau-lifter.exe`（11,034,112 B，md5 `ed6d4b1cd19c6c9ab5a44acf3a65c11b`，`--version` 回 `luau-lifter V2.7`）＋上游 `README.md`（37,977 B，md5 `06a0a8aa7023f03206eba6ea3a9efabe`）與 `release/notes.txt`（以 `RELEASE_NOTES.txt` 隨附，2,423 B，md5 `c269728960c82069cbf629187ce87181`）的逐位元組副本。**上游那 1,417 條沒有全部進樹**：`docs/`、`web-server/`、`luau-worker/`、`scripts/`、`_harness/`、`.github/`、`run-server.ps1` 與兩支 `*.client.luau`（Roblox 執行器客戶端腳本）刻意留在樹外，理由與「Rust 原始碼沒有全部進樹、進的是本機建置的二進位」都逐字寫在 `Tovek/SOURCE.txt`；Rust 來源未改一字，建置用的是上游 `rust-toolchain.toml` 自己釘的 `nightly-2026-06-15` |
| **LuaunveilDecompiler**（上游 Luaunveil/luau-decompiler） | Luau 位元組碼的第五位**靜態**讀者：單檔 Lua 5.1、零依賴，上游宣稱 v3-v14 與 Roblox 作業碼洗牌；**不在任何棒次列裡**（`--order luaunveil_dec` 點名），不執行輸入、不上網 | **MIT**（`Copyright (c) 2026 LuaUnVeil`） | 隨附 `LuaunveilDecompiler/LICENSE`（1,066 B）與上游 `README.md`（6,297 B，簡中原文逐位元組保留，屬「上游帶過來」那一類）；來源 <https://github.com/Luaunveil/luau-decompiler>，2026-11-17 以 GitHub API 釘 `main` HEAD `45b85ad0480e859a896255e6461d3753dd74e47e`（commit 標題「Accept unused AUX bits in import and constant comparison instructions」，2026-11-13）；codeload zip 71,141 B、sha256 `a160b6c33729fc897f9208b7c165c61959a38d41c2daedd047b24f96d0278734`；`decompiler.lua` 130,691 B、sha256 `0caf767a8b9a08da9913f8713df388906efb284bba859e502fc25cd133706333`（md5 `24f385c0969da5d94fb94724ee8f41b2`），一字未改。**2026-11-17 對凍結的 29 支 chunk 逐支實測**：28 支交回源碼共 29,170 B、28/28 過 `bin/luau-ast.exe`；callheavy_v12_fboff 被拒（`truncated input at byte 337`、rc=1、不交檔）；同檔兩跑逐字相同。現行鏈每一支都交得比它多（53,826 B），故點名它 0 支交付會變——這正是它不進排名列的實測依據（v14 那一格未測，描述用引用語氣） |
| **NARSIL**（上游 windaswitness/narsil） | Luraph／Lua-Luau 的字面值檢視：正規化字面值、抽出源碼裡的超大二進位載荷、逐條列字串常數位置；**不在任何棒次列裡**（要使用者 `--order narsil_inspect,<原本那幾棒>` 自己點名），不反編譯、不去虛擬化、不執行輸入、不上網 | **MIT**（`Copyright (c) 2026 NARSIL contributors`） | 隨附 `NarsilLuraphRecovery/LICENSE`（1,076 B，md5 `cd46bd37ba81d7c8c2095b25cae689b7`，首行 `MIT License`）。來源 <https://github.com/windaswitness/narsil>，2026-11-06 以 API `git/refs/heads/main` 釘 HEAD `b41aa02018906717c9b9fe080989ad59b21c9ece`（commit 標題「Add NARSIL v0.3.0 offline VM unpacking and Luau bytecode inventory」，2026-10-26T14:14:52Z）；由 codeload 原始碼 zip 取（88,484 B、sha256 `bf9422ab92d0c1a1f169eb62c99ce3ac0e0f8bfc25997d4b1c247f4a7e7f90f0`）。隨附 64／69 檔（66 個檔案、453,774 B，含我們自己寫的 `SOURCE.txt` 2,560 B 與 `BUNDLED_NOTE.md`），排除的 5 檔與理由逐字寫在 `NarsilLuraphRecovery/BUNDLED_NOTE.md`；上游來源未改一字，證據是它那 58 條單元測試在隨附樹裡原封跑過（`Ran 58 tests ... OK`）。**我們只呼叫它的 `inspect`**；`capture-plan`／`recover`／`demo*`／`unpack` 那幾條要人工在沙盒外執行改過的載體，上游自己註明「不是沙盒」，因此刻意不接線 |
| **luadec** | Lua 5.1（5.2/5.3 實驗性）位元組碼反編譯（C） | **上游未發布任何授權條款** | <https://github.com/viruscamp/luadec> 全倉 475 個檔案，沒有任何 LICENSE／COPYING 檔；`ReadMe.md` 只寫 `LuaDec is free software and uses the same license as the original LuaDec`，這是指向別處、不是授權本文。**照原文判定為「未授權」** |
| **LuaDecompiler** | Lua 5.1–5.5 位元組碼反編譯（Free Pascal） | **GNU AGPL v3**（網路 copyleft，最嚴格） | 隨附 `LuaDecompiler/LICENSE.txt`：`GNU AFFERO GENERAL PUBLIC LICENSE Version 3` |
| **luau-decompiler** | Luau 位元組碼 v3–v9 反編譯（Rust） | **MIT** | 隨附 `luau-decompiler/LICENSE`：`Copyright (c) 2026 PumbaaDev` |
| **luadicrous** | Luau 位元組碼（上游自己宣告支援到 BCVersion 14）與 Lua 5.1 反編譯（Rust）。2026-10-30 起是 v10+ 那一側的第二位讀者，排在 `luau_dec` 之後，不取代任何一台 | **MIT** | 隨附 `luadicrous/LICENSE.txt`：`Copyright (c) 2024 Jujhar Singh, Mathias Pedersen`（1,065 bytes，md5 `02a698beb9f5ffe7d562168c82810948`）。上游 <https://github.com/JonathanSigmund/luadicrous> commit `82bee8fd498e4903cb127853ccb91f7d0f3ec1b4`（2026-10-30 以 `git ls-remote` 釘 main 的 HEAD；原始碼 zip 252,243 B、sha256 `1d5169865bb30a923119292376c2d71aede2cee2ad63214c7575b7e1aa9cd54c`）。出處、建置過程與對打數字見 `luadicrous/SOURCE.txt` |
| **unluau** | Luau 反編譯（C#），內含已編譯 `win-x64/Unluau.CLI.exe` | **Apache-2.0** | 上游 <https://github.com/atrexus/unluau>（倉庫里有 `src/Unluau.CLI` 與 `Unluau.sln`，正是產生 `Unluau.CLI.exe` 的那個專案），根目錄 `LICENSE` 為 Apache-2.0 全文。Apache-2.0 要求散布二進位時附授權原文，**所以 2026-10-04 起本目錄已隨附 `unluau/LICENSE`**（自 <https://www.apache.org/licenses/LICENSE-2.0.txt> 取得，與上游 11,357 bytes 同字節數）；上游沒有 `NOTICE` 檔，故未另附 |
| **luac-parser-rs** | **僅原始碼隨附**：Lua 5.1–5.4 位元組碼解析**函式庫**（Rust／nom）。沒有 `[[bin]]`、沒有 CLI 入口，需要 cargo 才編得動，因此**沒有**接進 `engines.json`，也不對外宣稱支援位元組碼反編譯 | **只有宣告：`Cargo.toml` 寫 `license = "MIT"`，附件與上游 zip 裡都沒有 LICENSE／COPYING 本文** | 實查 `decompiler-tools/1-bytecode-decompilers/luac-parser-rs/`：根目錄只有 `Cargo.toml`、`README.md`、`src`、`tests`。與 De4Lua 一樣屬「宣告而非文本」，散布前應向上游確認 |
| **LuaXen** | Lua 位元組碼編譯器／虛擬機（純 Lua） | **MIT** | 隨附 `LuaXen/LICENSE`：`Copyright (c) 2024 Bytexenuwu` |

## 2-deobfuscators（針對特定混淆器）

| 工具 | 在本專案的用途 | 授權（查證結果） | 依據 |
|---|---|---|---|
| **luraph-v14x-v15-deobfuscator** | Luraph v14.7／14.8／14.9／v15 去混淆（Python+Node，為上游 fork） | **上游未發布授權條款** | <https://github.com/KryptIT/luraph-v15-v14.x-deobfuscator> 沒有授權檔，README 亦無授權段落；最接近的一句是使用範圍聲明：`intended for research, interoperability, reverse engineering, and analysis of code you own or are authorized to inspect` |
| **UnPromisedDeobfuscator**（上游 hutaoshusband/UnPromised） | WeAreDevs／Prometheus（levno-710） 混淆過的 Lua 5.1／Luau 靜態 deobfuscator／devirtualizer：AST 折疊、常數陣列、控制流、字串解密與 VM 提升，**不執行輸入**、不上網；**opt-in**（不在任何 by_verdict/by_kind/default 棒次列，要 `--order unpromised` 自己點名；點名後的交付自報部分還原，因為靜態提升沒有等價性證明） | **MIT** | 隨附 `UnPromisedDeobfuscator/LICENSE`（1,070 B，md5 `d33da571e3bb1e3ec7ab83501e33c71d`，sha256 `8c3ff8697f807175baad7f83be6fea02f3140a6d2fdecd6d0b964e46c0aa2481`，`MIT License / Copyright (c) 2026 HUTAOSHUSBAND`）。來源 <https://github.com/hutaoshusband/UnPromised>，2026-11-28 以 GitHub API 釘 `main` HEAD `332b23be973c3528bac122401268ce7815e36b50`（commit 「Fix EncryptScripts Resolve for WAD」，2026-11-27T00:16:58Z）；codeload 原始碼 zip 3,380,989 B、sha256 `b2532eef864bd60d416aad71d50ec3173c47cce6023c4c2eec119f42e6dd8498`。**49 檔逐位元組副本**（src/、tests/、assets/、LICENSE、README.md、CONTRIBUTING.md、.gitignore、.gitattributes，md5 全數與上游相同，見 `decompiler-tools/2-deobfuscators/UnPromisedDeobfuscator/SOURCE.txt`），另加我們寫的 `SOURCE.txt` 與 `tools/unpromised_lift.py`（Python 標準函式庫外層）。上游的 `src/pipeline/deobf.lua` 每道 pass 會 `pcall(os.execute,...)`／`pcall(io.popen,...)` 讓機器嗶一聲，那是對主機的副作用；外層在呼叫時把這兩個全域設 nil，輸出逐位元組不變，上游檔一個字沒動。上游 README 自稱「100% deobfuscation coverage」——**本專案不背書**（見 SOURCE.txt：隨附 128,725 B medium 檔只交回 671 B，且沒有等價性證明）。|
| **luau-vmp-deobf** | Luau/Lua 自訂 VM、Luraph v14.x 去混淆（Python） | **MIT** | 隨附 `luau-vmp-deobf/LICENSE`：`Copyright (c) 2026 luau-vmp-deobf contributors` |
| **Luraph-v11-Deobfuscator** | 僅 Luraph v11.5–11.8.1 去混淆（Java），內含 `lib/*.jar` | **無法查證——上游倉庫已消失** | 原始位置 <https://github.com/TheGreatSageEqualToHeaven/LuraphDeobfuscator> 現在是 404（該帳號仍在，公開倉庫清單裡也沒有它）。找得到的轉貼版 <https://github.com/PhoenixZeng/LuraphDeobfuscator> 同樣**沒有授權檔**。**這一個不要寫成任何已授權條款** |
| **MoonsecDeobfuscator** | MoonSec V3 去混淆（dotnet），內含已編譯 `.exe` | **GNU GPL v3** | 隨附 `MoonsecDeobfuscator/LICENSE`：`GNU GENERAL PUBLIC LICENSE Version 3` |
| **IronbrewDeobfuscator** | Ironbrew2 去混淆（dotnet 8）。2026-10-04 起**已附編譯好的** `bin/Release/net8.0/`（4.6 MB，實測可跑），`ironbrew2` 引擎在有 `dotnet` 的機器上自動啟用。注意它的 CLI 是控制台 REPL：不吃 argv、讀一行 `deobf -t ib2 -f … -o …`，寫完輸出檔之後才呼叫 `Console.ReadKey()`，stdin 被導管時會拋例外、非零結束——所以引擎表用 `"stdin"` 餵那一行、並宣告 `"outputBeforeCrash": true` 明確承認這件事（只有宣告的引擎適用，一般引擎非零結束仍算失敗）。它吐出的是 **32 位元 Lua 5.1 位元組碼**，會自動串 `unluac_rs`（隨附的原生 `unluac-cli.exe`），端到端還原原始碼在這台機器上**已實測通過**；同一份 dump 上 unluac(Java) 停在 `Register r1 is out of range`、unluau 要 Luau v3-5、cLuaDecompiler 直接 Access violation，所以那三者不是它下一棒 | **GNU GPL v3** | 隨附 `IronbrewDeobfuscator/LICENSE`：`GNU GENERAL PUBLIC LICENSE Version 3`。隨附的 build 是**精簡版**：刪掉 `Discord.Net`、`System.Reactive` 與行動端 runtimes 等這台用不到的多餘 DLL（4.6 MB vs 原始輸出），實測核心剝殼功能不受影響。GPL 義務：散布這份二進位時得連同 `LICENSE` 原文與來源碼（`src/` 已隨附） |
| **LuaPro** | **僅排版／美化**，不是反混淆器，也不處理任何混淆器的 VM。原始碼已隨附；`luapro_format` 引擎**只有在系統有 `lua` 或 `luajit` 時**才啟用——它是純 Lua 5.1，內建的 `bin/luau.exe` 跑不動它（Luau 沒有 `require`、沒有 `package.path`，實測報 `attempt to index nil with 'path'`）。這台機器上沒有 lua／luajit，所以目前是不啟用、`--tools` 會照實說明 | **GNU GPL v3** | 隨附 `LuaPro/LICENSE.md`：`GNU GENERAL PUBLIC LICENSE Version 3, 29 June 2007` |
| **Prometheus-Deobfuscator**（v1） | Prometheus／MoonSec V2/V3 去混淆（Python 3.12） | **只有徽章，沒有授權本文** | `readme.md` 頂端掛了 `![License: MIT]` 的 shields 徽章，但**沒有 LICENSE 檔**，且該 README 指向上面的 `0x251/Prometheus-DeobfuscatorV2`。徽章不是授權文本 |
| **Prometheus-Deobfuscator-Fixed** | Prometheus／WeAreDevs 的靜態第二讀者；Node.js 18+、零 npm 相依、不執行輸入、不上網；opt-in，交付封頂部分還原 | **MIT** | 隨附 `Prometheus-Deobfuscator-Fixed/LICENSE`（1,062 B，md5 `dce632eadb300c00a98026aa0767f568`，sha256 `0a621878b989a638051706bc4820864f6b776ce3199d8a6f6ade67e03e252600`）：`Copyright (c) 2026 LeakD`。來源 <https://github.com/prostone4/Prometheus-Deobfuscator> commit `dbcc0a2a27b5a6bdd0385d8966b74f55eaf4f313`；codeload zip 533,810 B、sha256 `a33c07ae1002a4db33d0afa583db72779f00499918e6e5dd8906937ca325fec6`。**64 檔逐位元組副本**，本專案只加 `SOURCE.txt`。2026-11-29 實測凍結的 22,686 B level-3 殼交回 435 B 可讀原始碼；能力與限制逐項寫在 `SOURCE.txt` |
| **Prometheus-DeobfuscatorV2** | Prometheus 去混淆（研究用） | **上游未發布授權條款，而且不是 MIT** | <https://github.com/0x251/Prometheus-DeobfuscatorV2> 根目錄只有 `README.md` 與 `src`，遞迴清單裡沒有任何授權檔，README 全文也沒有 `MIT`/`license`/徽章字樣（外部審查稱「有 MIT 徽章」，實查**不存在**） |
| **De4Lua** | 通用去混淆：移除垃圾碼、算靜態算式、改名（Node+ts-node，開發中） | **只有 metadata：ISC 宣告，無授權本文** | 本地與上游 <https://github.com/ShufflePerson/De4Lua> `package.json` 都寫 `"license": "ISC"`，但兩邊都**沒有 LICENSE 檔**。ISC 是宣告，不是已隨附的條款文本 |
| **HerculesDeobfuscator** | **Hercules 的去混淆器**（與下方 `3-obfuscators/Hercules` 是兩回事：那個是混淆端）。Python 3 純標準函式庫，靜態拆 `deobfhercules` 的 VM／BytecodeEncoder | **Apache-2.0 模板，版權人欄位還是佔位符** | 隨附 `HerculesDeobfuscator/LICENSE` 是 Apache-2.0 全文，結尾附錄寫 `Copyright [yyyy] [name of copyright owner]`，**沒有填上任何年份或人名**；上游 `README.md` 也只寫 `support versions from 1.6.X up to 2.0.0` 並自述 `ai used: glm 5.2`。所以「Apache-2.0」是本專案照文本的讀法，**不是上游的明確授權宣告**；對外散布前得先向上游確認 |
| **ClydeDeobfuscator** | Clyde（clydeprotection）去混淆，Node，零依賴，全靜態符號執行 | **MIT** | 隨附 `ClydeDeobfuscator/LICENSE`：`MIT License / Copyright (c) 2026 JamiesNolandGiggleShi1er`。上游附檔**沒有樣本輸入**，所以 2026-10-16 之前只能實測它對非 Clyde 檔正經地回非零（不硬寫輸出）。**這個空格今天補上了**：用下方 `3-obfuscators/Clyde` 隨附的產生器在本機做出真 Clyde 產物餵它，stack VM 六支**拆動 6/6**（每次都交回同一份 684 bytes / 34 行可讀原始碼，跑起來與原件逐字相同、拆完再偵測回報「未辨識」），register VM 31 支拆動 **29/31**（18,342–20,238 bytes；2 支它自己回 rc=1 `Static string-decode got 0 strings`）。Log：`scratch/p668_clyde_regvm_repeat.log`、`scratch/p668_clyde_small_lift.log`。它拆開的那份是重組後的 handler 表與載入器，不是原檔的可讀形態，所以這算「殼剝掉了」而不是「還原成原碼」 |

| **IronveilDeobfuscatorV1** | Ironveil v1 去混淆，Node，零依賴（base64＋xorshift＋LZW 全靜態） | **MIT**；但它 `deobfuscator/Beautiful/beautifier.js` 是 **Luamin.js 的副本，裡面沒有授權文本** | 隨附 `IronveilDeobfuscatorV1/LICENSE`：`MIT License / Copyright (c) 2026 prostone_`。那個 beautifier 的上游條款要另外補，見下方「尚未隨附」一節。**本專案另外改了這個副本**：上游 utils/parse.js 有兩處把輸入裡抓出來的文字交給 JS 的 `eval`，已換成只讀 `+ - * / % ( )` 的算術解析器；實測輸出與上游 `Samples/deobfuscated.lua` 逐字相同 |
| **LeakDLuaObfuscatorDeobf** | luaobfuscator.com 那套（Chaotic Good／Evil）的靜態去混淆，Node，零依賴 | **MIT** | 隨附 `LeakDLuaObfuscatorDeobf/LICENSE`：`MIT License / Copyright (c) 2026 Prostone`。上游 README 自述 `Whole thing is vibe coded`，且**沒有附樣本輸入**；它的 CLI 不給 `--out` 時會把結果寫進自己樹裡的 `output/`，所以引擎表一律帶 `--out` |
| **77fuscatorDeobfuscator** | 77fuscator 去混淆（.NET 8，Loretta）；產出**標準 Lua 5.1 二元 chunk**，再串 `unluac_rs` 才變原始碼 | **MIT** | 隨附 `77fuscatorDeobfuscator/LICENSE`：`MIT License / Copyright (c) 2026 Bytecode1337`。`bin/Debug/net8.0/` 是上游附的**已編譯成品**（`deobfuscator.exe` 加 `Loretta.*.dll`、`Tsu.dll`），來源碼 `src/` 同目錄隨附；`obj/` 與 `*.pdb` 沒有打包。上游 `tests/run-e2e.sh` 寫死別人電腦的路徑，**沒有隨附**（它也不經 `--provision` 執行）。這個目錄有 `.exe`，所以 `tests/hygiene.test.js` 會盯著名單 |
| **XHiderDeobfuscator** | XHider（`[[XHD:…]]` 容器＋opcode handler）全靜態去混淆，.NET 8/C#，無 NuGet 相依 | **MIT** | 隨附 `XHiderDeobfuscator/LICENSE`（1,081 bytes，md5 `8870270314303cf6ba557f85a612df11`）與上游 <https://github.com/memcpython/lua-deobfuscators> 根目錄 `LICENSE` **逐位元組相同**；來源 commit `d14f8520a8191a71f0049ea6af82da252d8a7c08`（2026-10-09 以 git clone 取）。C# 來源 **7 個檔案**（`Program.cs`、`XHiderDeobfuscator.csproj`、`Core/` 3 檔、`Emit/LuaSourceEmitter.cs`、`Model/XHiderModels.cs`）與該 commit **逐位元組比對全通過（0 處不同）**；2026-10-09 用留存的下載副本把這 7 檔重比對過一次（原寫「11 檔」是數到上游 `bin/`＋`obj/` 那些我們沒隨附的產物，已改成只數隨附的來源檔）。**隨附的 `bin/Release/net8.0/` 是本專案 2026-10-09 `dotnet build -c Release` 的成品，不是上游提交的 bin/**：上游倉庫也提交 `bin/` 與 `obj/`（我們 build 完 `git status` 就顯示那三個檔 `M`），我們無法稽核自己沒編出來的位元組，所以 `obj/` 與 `*.pdb`（內含本機絕對路徑）一律沒有打包。結束碼是它的輸出契約：0=全部 handler 已分類、3=檔已寫出但仍有未分類指令（引擎表用 `partialExit` 承認部分成果）、1=不是 XHider 的檔、2=參數不對。2026-10-09 實測：非 XHider 輸入回 rc=1 且不輸出任何檔；**沒有 XHider 真實樣本可當答案卡**，所以 Node 那側 `engines.json` 的 `detect` 是空的、`enabled: false`（`deobx.js` 不會自己挑它，要 `--engine xhider` 點名）。派工那側則**有**一條按形狀自動派的列（`src/signatures.json` → `tool_order.by_verdict.xhider = ["xhider", "main_launcher"]`，認的是 `[[XHD:` 那個容器標記），而**這條路徑只有合成形狀走過**（2026-10-09：假的 `[[XHD:...]]` 容器進真實入口 → `xhider -> main_launcher` 兩步、第 1 步 rc=1 不輸出、第 2 步照常交付），**沒有 XHider 真檔走過**，所以隨附它等於「接線與退回已實測、能力未實測」，與上方 LeakD 同一格，不是「解得開 XHider」的宣稱（Clyde 那一格 2026-10-16 已經用本機產物補上了，見上面那列）。
| **IronBrew2Deobfuscator** | IronBrew2（`lua_source` 殼）的第二台**全靜態**去虛擬化器：在檔內分派碼上分類作業碼、提回標準 Lua 5.1 位元組碼，再用隨附的 `tools/unluac.jar` 就地反編譯成源碼；.NET 8/C#，本機另有 `tools/ironbrew2_run.py` 外層收狀 | **MIT** | 隨附 `IronBrew2Deobfuscator/LICENSE`（1060 B，md5 `cb59e33d64d2b7574614d243d6cdb2d4`，與上游 <https://github.com/memcpython/lua-deobfuscators> 根目錄 `LICENSE` 逐位元組相同，也是本夾 Goofyscator/XHider 引的同一份）；來源 commit `d14f8520a8191a71f0049ea6af82da252d8a7c08`（與那兩台同一個 pin，2026-11-17 由 codeload zip 取）。隨附來源 **17 支 .cs＋csproj＋tools/unluac.jar（796256 B，md5 `d899ca3cd4cdf32005dfd638d7d447d3`）**，obj/ 與上游 bin/ 未進樹；上游 .csproj 引用該 commit 倉庫沒附的 `../IronBrew2` 函式庫專案，`bin/Release/net8.0/`（apphost 151552 B）是**本專案 2026-11-17 在 scratch 對本樹既有的 `3-obfuscators/IronBrew2/IronBrew2/` 來源副本**（位元組級複製，該目錄一個位元組都沒動）建置的，這段接線逐字寫在 `IronBrew2Deobfuscator/SOURCE.txt`。輸出契約：非 IB2 形狀 → 結束碼非零、印 `[FAIL] No IronBrew bytecode payload candidate was found.`、不交檔；成功時寫 `<stem>_deobfuscated.lua` 與三個旁證檔（.luac/.disasm.txt/.map.txt），旁證一律收在系統暫存目錄的私有資料夾、不進使用者輸出目錄。**2026-11-17 端對端實測**：凍存語料 14,742 B 的 level-3 殼提出 62 條指令、交付 2,264 B／`PARTIALLY_RESOLVED`（11-07 對同一支只有 553 B 行為追蹤）；同一支讓 Asteriva 那台在寫檔前丟 `ArgumentOutOfRangeException`，所以那台留在棒次列當後援。它與那台一樣標 `unproven_lift`：證明不了交回的是整個程式，狀態封頂部分還原。派工棒次：`tool_order.by_verdict.ironbrew2 = ironbrew2_deob -> ironbrew -> unluac_rs -> main_launcher` |
| **LeakDPrometheusDeobf** | **Prometheus（levno-710）輸出的靜態去虛擬化器**：自帶 Lua 5.1 詞法／解析器、常數摺疊、opcode 表重建與 CFG 提升器，11 個編號步驟；純 Node（>=18）、`package.json` 沒有任何 `dependencies`，除 `fs`／`path` 之外全部是上游手寫 | **MIT** | 隨附 `LeakDPrometheusDeobf/LICENSE`（1,062 bytes，md5 `dce632eadb300c00a98026aa0767f568`）：`Copyright (c) 2026 LeakD`。來源 <https://github.com/prostone4/Prometheus-Deobfuscator> commit `df4fe6cce109f1f660414021a463632562b8ac82`（2026-10-13 以 `git ls-remote` 釘 main 的 HEAD，只走 https 的 `codeload.github.com`；zip 154,294 bytes、sha256 `00fa4966cb9f33df89655aaca0ff5874dcafe095d4b2e30d515d35b6f23baf85`）；**上游 64 個檔案逐位元組比對全相同（0 處不同、0 個缺檔，也沒有碟上多出來、zip 裡沒有的檔案）**，比對的 Log 在 `scratch/p601_verify_vendor.log`；這個目錄只有 `restore.js` 與 `SOURCE.txt` 兩檔是我們寫的（共 66 檔）。**為什麼要自己寫進入點**：上游 `bin/pdeobf.js` 對任何結果都回結束碼 0，包括**它什麼都沒剝掉**的那種——2026-10-13 在一支 Prometheus「Strong」樣本上它寫出 1 byte（一個換行）仍回 rc=0，而派工的每一步吃的都是上一步產出的檔案，一份空的「成功」會把使用者的原檔從後面的引擎面前拿走。`restore.js` 因此把**上游自己的回報**當閘門：它回傳的 `warnings` 非空（實測是 `lift: missing-target`、`lift: unknown-exit`、`devirtualize.rejected`）→ 不寫檔、回 1；結果再用上游自己的解析器重新 parse、至少要有一條頂層陳述；上游的 `NotPrometheusError`（它自己說這不是 Prometheus 的檔）保持 3。**能力與限制（2026-10-13 在本機用隨附的混淆器 `3-obfuscators/Prometheus` 產生的樣本上實測）**：Medium 檔 20,971 bytes → **261 bytes** 可讀原始碼、Medium 檔 23,632 bytes → 691 bytes（四個函式、`ipairs` 迴圈、`__index` 代理、`pcall` 都回來了）；兩支 Strong 檔（33,478／48,736 bytes）**被這道閘門拒絕、不交付任何檔案**，原封不動交給後面的引擎；拿 `sample/` 的 12 支真檔（Luraph／MoonSec 等）餵它，**12/12 全是 rc=3 且不輸出**（Log `scratch/p601_corpus_scan.log`）。**它會執行腳本嗎**：不會把輸入交給任何宿主行程——64 檔裡沒有 `child_process`、沒有 socket、沒有任何 JS `eval`，VM 的資料是在它**自己的 tree-walking 直譯器**（`src/interp/interpreter.js`）裡算的，而那個直譯器的標準函式庫是刻意癱瘓的（`os.time` 回固定 1600000000、`os.getenv` 回 nil、`io.write` 寫進記憶體緩衝、`load`／`loadstring` 根本沒提供），每次執行另有上游自己設的步數上限（2e7／4e7），派工再壓 300 秒。上游 README 那句「supports wearedevs fork + latest version」是**它的宣稱、不是我們的**：64 檔裡沒有任何地方提到 WeAreDevs，這台機器也沒有 WeAreDevs 的產物可測，所以沒有為它新增品牌列 |
| **GoofyscatorDeobfuscator** | Goofyscator V10 的 devirtualizer（Node ESM，零 npm 相依） | **MIT** | 隨附 `GoofyscatorDeobfuscator/LICENSE`（同一份 1,081 bytes，md5 `8870270314303cf6ba557f85a612df11`，取自上游倉庫根）；來源 <https://github.com/memcpython/lua-deobfuscators> commit `d14f8520a8191a71f0049ea6af82da252d8a7c08`，113 個檔案逐位元組比對**全相同，本專案沒改任何一個 .js**。**它會執行你的輸入**：`src/runtime/probe.js` 用 `spawnSync` 找本機 `lua5.4/lua5.3/lua/texlua`（或 `$LUA`）把輸入跑起來擷取 VM 狀態，那**在本專案的沙盒（Job Object 記憶體上限）之外**，所以這台預設停用、`detect` 一律留空，只能由使用者自己 `--engine goofy` 點名，也請只用在自己有權執行的檔上。2026-10-09 實測：非 Goofyscator 輸入在 parse 階段就回 rc=1（`Not a Goofyscator table wrapper`）且不輸出 |
| **MoonVeilDeobfuscator** | **MoonVeil v1.4.5 的去虛擬化器**（Python 3.10+，純標準函式庫；認產生器自己寫的版本橫幅，把它的 register VM 提回 Luau 源碼） | **MIT** | 隨附 `MoonVeilDeobfuscator/LICENSE.txt`（1,112 bytes，md5 `83dee2521e951ae9b18d3111507315cb`）：`Copyright (c) 2026 MoonVeil deobfuscator contributors`。同目錄另有上游自己為官方 Luau 執行期準備的 `LUAU_LICENSE.txt`（1,132 bytes）與 `THIRD_PARTY_NOTICES.md`，一併照樣隨附、沒有改動。來源 <https://github.com/edwindev-spec/MoonVeil> commit `a948c4849a692f0af40d554708cac28b610c5115`（2026-10-15 只走 https 的 `codeload.github.com` 取整棵根目錄 zip，221,361 bytes、sha256 `8593d816d831446bc0f099ac79820711372bb7363977623a9dd967de84f6babc`）；**上游 60 個檔案逐位元組比對全相同（0 處不同、0 個缺檔）**，這個目錄只有 `moonveil_lift.py` 與 `SOURCE.txt` 兩檔是我們寫的——派工叫的是前者：它把 `python -m moonveil decompile` 的結果加上本專案每一步都會讀的 `-- Devirtualization status:` 那行，並把引擎自報裡的本機路徑改寫掉，讓交出去的檔案不會帶著某一台電腦的絕對路徑。上游 `UPSTREAM.md` 說這個 build 衍生自 <https://github.com/UnstableGrape/Moonveil-1.4.5-Deobfuscator> commit `93c2d8169bf1fe0959c00b34fffd7889dd1ce2cf`（他們的 0.11.0），照該專案的 MIT 條款收錄；這裡裝的版本自報 0.13.0。**能力與限制（2026-10-15 在它隨附的真樣本 `samples/raw-3.txt` 上實測）**：93,317 bytes → 15 秒交 49,246 bytes 重組 Luau（48 個原型、2,650 個指令槽），過 `bin/luau-ast.exe`（結束碼 0）；上游自己的 60 案 unittest 在這裡照樣跑得出 `OK (skipped=3)`。**只吃 v1.4.5**：橫幅不是 1.4.5 的檔它在 0.2 秒內自己拒絕、結束碼 2、**且不輸出任何檔**（`this public build supports only MoonVeil v1.4.5`），所以 2.0.23 那個載具家族（#279/#280）在這裡仍然沒有引擎解得動；正因為這個退回契約可靠，派工才把 `main_launcher` 留在它後面——實測被拒絕的輸入會原樣交給主管線，結果與這一列存在之前完全相同（`scratch/p633_run_fallthrough.log`）。**它會執行你的輸入**：`moonveil/v145.py` 把輸入的插裝複本交給官方 `luau.exe` 跑，那是它自己的行為追蹤驗證；而派工啟動外部工具時只給時間上限，那支 Luau 子行程**不在 `core/sandbox.py` 的 Job Object 記憶體上限之內**。加上本機的 `bin/luau.exe` 讓那道比對在第 13 個事件對不上（原檔要全域 `print`、還原檔要 `loadstring`）並因此拒絕交檔，所以我們用 `--no-verify` 執行它，並把這一列標成 `unproven_lift`（#285/#288）：交付的檔案自報「部分還原」，後面的步驟不準蓋上「完全還原」。請只在自己有權執行的程式上使用 |
| **MoonveilProfileToolkit** | **MoonVeil 2.0.26 那一個 table-dispatch 結構家族的純靜態還原器**（Python 3.10+ ＋ Node.js 18+；把 929 個常數離線解出、21 個函式結構化重建，全程不執行輸入） | **MIT** | 隨附 `MoonveilProfileToolkit/LICENSE`（1,331 B，md5 `8650db2b951f8bf43c79080fa6989bb6`）：`Copyright (c) 2026 Moonveil Profile Toolkit contributors`。授權本文自己寫明一個範圍條款——它涵蓋原創工具與文件，**不含**第三方遊戲樣本與另行授權的 vendored parser（`luaparse` 0.3.1，MIT，原文隨附在 `moonveil/vendor/LUAPARSE_LICENSE.txt`，1,068 B）；那段第三方聲明逐字保留在 `MoonveilProfileToolkit/THIRD_PARTY_NOTICES.md`。來源 <https://github.com/Nonition/MoonveilDeobfuscator> commit `f2fcc68bae5b9cfbab92cd58a722db3eabccdf50`（2026-10-31 以 GitHub API 釘 `main` 的 HEAD；同一 commit 的 codeload 原始碼 zip 460,180 B、sha256 `7ccc6a40e2bfdfd7112c1b568810a3841f47be4a10ca8894d38be7f84860552d`）。**我們放進交付的 20 支檔（271,996 B）與上游逐位元組相同（20/20 IDENTICAL，比對記錄 `scratch/p685_vendor_manifest.json`）**；這個目錄沒有我們寫的檔，接線外層 `tools/moonveil_profile.py`（純標準函式庫）在 repo 根的 `tools/` 下，出處、排除清單與實測數字見 `MoonveilProfileToolkit/SOURCE.txt`。**能力與限制（2026-10-31 在它隨附的 83,078 B 真殼上實測，本樹重跑）**：引擎那一層 11.6–11.9 秒交回 **58,924 B／2,044 行**源碼，**我們自己**跑三次逐位元組相同（sha256 `c0d1c499…`，`scratch/p685_engine_thrice.log`）；外層 `tools/moonveil_profile.py` 另加 1,140 B／5 行說明檔頭，交回鏈子的是 **60,064 B／2,049 行**（兩次同 md5 `da5f69517d234b63…`，`scratch/p685_lift_twice.log`）。上游另宣稱它與一起 commit 的 `auto_recovered.lua` 逐位元組相同，那支檔不在本樹、我們沒有重現，所以該半句標成它的記錄；兩件合起來的結論是那是引擎自己算的，不是旁邊放的手寫答案卡；輸出過我們的 Lua 5.1 解析閘門與 `bin/luac.exe -p`。**只認它分析過的那一型**：以外的檔（含本專案那支 1.4.5 樣本 `raw-3.txt`）它回 `unsupported`、結束碼 2、**不寫任何檔**，所以 1.4.5 那一棒（上一列）與 2.0.23 那個載具家族（#279/#280）都不受這一新列影響。**它沒有等價性證明器**：狀態名自己就叫 `recovered_unverified`，`--require-verified` 在它手上永遠不交檔，所以派工把 `moonveil_profile` 這一行標成 `unproven_lift`（#285/#288/#295 那一型的既有修法）——交付的檔案自報「部分還原」，後面的步驟不準蓋「完全還原」。它**不執行輸入**（上游自報 `payload_executed=false`，是有上限的靜態 AST 直譯），這一條與上一列那台會跑 `luau.exe` 的引擎是兩件事 |
| **AxomMoonveilDeobfuscator**（上游 axom0022/moonveil-deobfuscator-byaxom） | **MoonVeil v1.x／2.x 家族的有界靜態還原器**（Python 3.10+；解析載具、在受限子集內直譯初始化與解碼 helper，只在候選通過它自己的可讀性閘門時才交回正規化源碼；**不執行輸入**，唯一的子行程是把自己當隔離 worker 跑以套每檔逾時） | **MIT** | 隨附 `AxomMoonveilDeobfuscator/LICENSE`（1,061 B）：`Copyright (c) 2026 Axom`。來源 <https://github.com/axom0022/moonveil-deobfuscator-byaxom>，釘 `main` HEAD `518e8546d341d26e42e423e8ea4f64a46dc4405a`（「Create README.md」，2026-11-29T23:40:04Z）；codeload 原始碼 zip 763,595 B、sha256 `2d7eafd4411e6e527784627788100e34e0ce8078c8ee23a0d7bb3d9d02c8a647`。**上游 `moonveil/` 套件與 `pyproject.toml`、`LICENSE` 逐位元組保留**；另加我們寫的 `axom_lift.py`（純標準函式庫外層，加 `-- Devirtualization status:` 檔頭並把引擎自報的本機路徑改寫掉）與 `SOURCE.txt`，以及把三個第三方依賴（`luaparser==4.2.0`、`tree-sitter==0.27.0`、`tree-sitter-luau==1.2.0`）以 `pip install --target` 收進 `_deps/`，讓工具自帶、執行期不裝任何東西。**能力與限制（2026-12-01 在本樹實測，`scratch/p704_axom_works.log`）**：它隨附的 117,525 B MoonVeil v1.2.2 真樣本交回 **9,265 B 可讀 Lua**（加我們的檔頭 9,327 B），過 `bin/luau-ast.exe` 結束碼 0，帶真實字串 `CoreGui`／`GetService`／`Stellarium_Image_Library.json`——同一支樣本本樹既有鏈（`moonveil_deobf`）只由 117,525 B 降到 116,906 B，這一台是真的把它拆開；對較難建的 v1.4.5（`sample/raw-3.txt`）與 2.0.26（`rideafish`）樣本，它認得版本但在可讀性閘門找不到候選、**不交檔、結束碼 2**。**它沒有等價性證明**（自報 `equivalence_proven=false`），所以標成 `unproven_lift`、維持 **opt-in**（不進任何 by_verdict/by_kind/default 棒次列，要 `--order moonveil_axom` 自己點名），交付自報部分還原。樣本 `samples/moonveil-v1.2.2-sample.lua`（117,525 B）與 `moonveil-v1.4.5-sample.lua`（69,155 B）是上游自帶的第三方測試輸入，非本專案所有，照其他 MoonVeil 工具同樣的既定做法隨附。 |
| **LuastDeobfuscator** | **Luast（`-- generated by luast … luast.clv.cloud`）的常數池就地還原**：上游 `luast_deob.py` 的分析層（找常數池、別名、開機置換）＋**我們自己寫的 `restore.py`** 把讀取摺成字面值。純 Python 標準函式庫，**開檔讀文字、寫文字回去，完全不執行輸入** | **MIT** | 隨附 `LuastDeobfuscator/LICENSE`（1,080 bytes，md5 `03f2c170428678e9e0c6b80c26f2c02e`）：`MIT License / Copyright (c) 2026 Taro Hub & Contributors`。來源 <https://github.com/HamieXD/luast-deobfuscator> commit `4a674d6c78b191eebbe652057371761574982a38`（2026-10-12 以 tarball 取，zip sha256 `0049541c9b7c38edffa574350c97dc2380ba7d30a43e1a0401207b95d869fd13`）；上游 **18 個檔案逐位元組比對全相同（0 處不同、0 個缺檔）**，這個目錄裡只有 `restore.py` 與 `SOURCE.txt` 兩檔是我們寫的。**為什麼要自己寫進入點**：上游那支 `deobfuscate` 子命令會印 `successfully written to <路徑>`、結束碼 0，但**那個檔根本沒被寫出來**（2026-10-12 於同一 commit 實測兩次，帶 `-o` 與用它的預設資料夾都一樣），它真正實作完的是分析層，`restore.py` 就是去驅動分析層。**能力與限制（2026-10-12 在它隨附的 `samples/Tapping Simulator level 1.lua` 上實測）**：537 個 `pool[i]` 讀取裡 386 個摺成字面值、36 槽在開機被置換過，產物 15,991 bytes 且過 `bin/luau-ast.exe`（結束碼 0）；剩下 151 個讀取**刻意不動**，因為它們是函式槽（30 個）、被當成呼叫/索引/方法**前綴**使用（7＋7＋9 個）、或是開機置換語句本身（98 個）——把那些也摺進去會寫出 `"WalkSpeed", 2, … = …` 這種編不過的文字（這是我們先寫壞、再用 `is_value_position()` 修好並量出來的）。第四條守衛管的是**開機置換之外被檔案自己改寫的槽**（`au[1] = 7` 這種；上游 `extract_permutations()` 只認兩側等長的置換，所以這種寫入它從不理會，槽在執行時是什麼值，靜態這層無從得知）：這一類槽的讀取一律不摺，檔頭也會多一行「有 N 個槽在開機置換之外被檔案自己改寫過」。這一條在隨附樣本上**沒有 firing 的槽**（樣本 0 個），是 2026-10-12 為它寫的合成測試檔量出來的（`au[1] = 7` + `print(au[1], au[2], au[3], av[1])` → 沒有守衛時還原成 `"WalkSpeed" = 7`，Luau 直接拒；有守衛時 `print(au[1], 42, "Players", av[1])`）。level 2/3 的字串加密**這版不解**（上游寫了 `b4_inv`/`decode_stream` 但沒有任何地方呼叫）。不是 Luast 形狀的檔回 rc=1 **且不輸出任何檔**（我們的 `deobx.js` 自己會被它判成 2 槽的假池，所以這條退回很重要）。Node 那側 `engines.json` 是 `enabled: false, detect: []`（要 `--engine luast` 點名）；派工那側由 `src/signatures.json` 的 `luast` 品牌列自動派，且 `by_verdict.luast` **只排它自己**（實測串接主管線時，第二步會用 541 bytes 的行為追蹤殼蓋掉這份 15,991 bytes 的還原檔）。**上游隨附的 `AGENTS.md`（173 行）是它自己給 AI 代理的指示檔，不是本專案的規則**，我們只把它當成上游內容照樣附在 zip 裡（另一例：`1-bytecode-decompilers/unluac-rs/AGENTS.md`）；在這個樹裡工作的代理不應照它行事 |

## 3-obfuscators（混淆器本體，選單 `[11]` 用）

這八個是**混淆端**，跟上面兩類（反編譯／去混淆）方向相反。前四個照上游原文隨附，
本專案只加了驅動它們的入口（`auto-obfuscate.py` 的引擎表；LUA-Obfuscator 另加 `cli.mjs`）；
第五個 `ZERO-Offline` 隨附的是**使用者附件裡 build 好的產物**（附件沒有引擎原始碼，見該列）；
第六個 `Obscura` 照上游原文隨附，本專案加了 `driver.py`（上游唯一的入口 `main.py` 是 `click`
命令，`click` 沒有安裝，見該列）；第七個 `Clyde` 照上游原文隨附，本專案加的是**編譯好的
`dist/`**（上游是 TypeScript，倉庫裡沒有 dist，見該列）；第八個 `LuaXen` 是 2026-10-17 加的，
目錄裡**只有我們寫的一支驅動腳本**，上游原始碼早已逐位元組存在於
`1-bytecode-decompilers/LuaXen/src`，所以這一列的授權依據就是那一側的 MIT 本文（見該列）。

| 工具 | 在本專案的用途 | 授權（查證結果） | 依據 |
|---|---|---|---|
| **Hercules** | `[11]` 混淆器（Lua， preset light／balanced／heavy／maximum） | **Apache-2.0** | 隨附 `Hercules/LICENSE`：全文是 `Apache License Version 2.0, January 2004`。上游 <https://github.com/zeusssz/hercules-obfuscator.git>（README 另列 `hercules-obfuscator.xyz`）。它自己的產物浮標是 `--[Obfuscated by Hercules v2.0.0 \| …]`，Apache-2.0 §4 要求保留聲明，所以**不要拿掉那段浮標**。**本專案改過上游檔案**（Apache-2.0 §4b 要求註明修改）：`src/modules/StringToExpressions.lua` 與 `src/modules/string_encoder.lua` 對跳脫字元的處理，共四處，見下方「本機修改」一節 |
| **IronBrew2** | `[11]` 混淆器（.NET 8，VM 型 Lua 5.1） | **MIT** | 隨附 `IronBrew2/LICENSE`：`MIT License / Copyright (c) 2019 DefCon42`。`bin/Release/net8.0/` 是本機 `dotnet build` 的成品（同目錄留有 `obj/`），來源碼 `IronBrew2/`、`IronBrew2 CLI/` 都在。**上游公開倉庫（2026-10-07 查證）：<https://github.com/Trollicus/ironbrew-2>**，GitHub API 回報 `license.spdx_id = MIT`、`default_branch = master`（所以直連是 `…/master/LICENSE`，`…/main/LICENSE` 實測 404）。逐字比對：上游 `master/LICENSE` 1,065 bytes 與隨附副本**逐位元組相同**（md5 `fa34b8e9b4224122d2b6702cf6bc1306`），上游 `master/README.md` 41 bytes（`#IronBrew 2` + `VM-based Lua 5.1 obfuscation.`）也與隨附副本相同 |
| **LUA-Obfuscator** | `[11]` 混淆器（Node＋TypeScript，`luaobfuscator.com` 那套） | **MIT** | 隨附 `LUA-Obfuscator/LICENSE`：`MIT License / Copyright (c) 2025 Bill Chirico`。上游只發布 Next.js 網頁 UI（`UPSTREAM_README.md`），**`cli.mjs` 與 `package.json` 是本專案加的 headless 入口**，`lib/*.ts` 是上游函式庫 |
| **Prometheus** | `[11]` 混淆器（Lua 5.1／5.2+，Weak／Medium／Strong） | **自訂 `PROMETHEUS LICENSE`，不得標示為 MIT** | 隨附 `Prometheus/LICENSE` 開頭是 `PROMETHEUS LICENSE / Copyright (c) 2025 Elias Oelschner`：MIT 那一段之外另加「保留聲明」與「顯著署名」兩款條件，沒有 SPDX 編號。詳見下方「名稱相近」一節 |
| **ZERO-Offline**（`ZERO Obfuscator 離線版 v2.21`） | `[11]` 第五台混淆器（Node 跑 bundle；preset light／weak／ours／prom／prom-vm） | **引擎本體授權未查明； bundle 內含的 fengari 帶 MIT 聲明、內含的 Prometheus 沒有** | 隨附的是使用者自己附件 `offline/offline/obfuscator.bundle.js` 的**逐元組複製**（md5 `a045eea7390f56d5c22f7c672b7ae78e`，1,233,740 bytes）與同附件的單檔 `obfuscator.html`；**引擎原始碼不在附件裡**（它的 `build.js` 前註解寫來源是 `obfuscator/index.js` 與 `obfuscator/VERSION`，那個資料夾這次沒給），所以本專案既無法從來源重建、也查不到 ZERO 這台的作者與條款 - 附件裡**沒有任何 LICENSE／README**。bundle 內容查證（2026-10-07）：結尾有 esbuild 的 `/*! Bundled license information: fengari/src/fengari.js: (** @license MIT / Copyright © 2017-2019 Benoit Giannangeli / Copyright © 2017-2019 Daurnimator / Copyright © 1994–2017 Lua.org, PUC-Rio *) */`，也就是 **fengari 的 MIT 聲明是隨附的**（`fengari` 字樣 140 處）；另外有 `This Script is Part of the Prometheus Obfuscator by Levno_710／levno-710` 83 處，即這台把 Prometheus（Levno_710 那支，**不是**上方 wcrddn／Oelschner 的 fork）的 Lua 原始碼當字串包在裡面，而那段**沒有附任何授權本文** - 要對外散布整包之前，ZERO 本體與內嵌 Prometheus 兩邊的條款都得先向上游確認，不得推定為 MIT。`driver.js` 與同目錄 `README.md` 是本專案加的（附件的 bundle 沒有命令列）。附件的 `offline/dev/revert-deploy-doc.js` 是它自己的部署腳本，**沒有**複製進來 |
| **Obscura** | `[11]` 第六台混淆器（Python 3 純標準函式庫，Luau／Lua；level 1 minimal／2 lightweight／3 standard／4 maximum） | **MIT** | 隨附 `Obscura/LICENSE`：`MIT License / Copyright (c) 2026 Obscura Contributors`。上游 <https://github.com/vo3pal/obscura>，commit `742770554151d82c6a12ae6e24a0e47471bc467c`（2026-10-08），2026-10-09 以 `git clone` 取得。逐字比對：上游 `LICENSE` 1,098 bytes 與隨附副本**逐位元組相同**（md5 `6ce519d32f7753ce41e581451854c27b`）；上游 40 個檔案（`config.py`、`obfuscator.py`、`main.py`、`layers/`、`parser/`、`utils/`、`tests/`、`examples/`、`README.md`、`requirements.txt`、`.gitignore`）也**逐位元組相同**，比對差異 0。**本專案加了**：`driver.py`（上游唯一的入口 `main.py` 是 `click` 命令，`click` 沒有安裝，而隨附樹必須能在 START.bat 已有的純 Python 3 上跑；`driver.py` 直接叫函式庫 API `Obfuscator(config).obfuscate(src)`，跟 `ZERO-Offline` 用 `driver.js` 接進去是同一做法）與 `SOURCE.txt`（記錄來源、commit、授權與改動）。上游另有 `paranoid` 設定，**沒有放進選單**：沒有任何實測證明它的產物過我們的解析閘門，選單只列實際跑過的等級。`tests/`（上游自己的 pytest 組，會 import `click`）與 `main.py`、`requirements.txt` 有隨附但在本專案的管線裡不會被執行。不打包：`.git/`、`__pycache__/`、`*.pyc` |
| **Clyde** | `[11]` 第七台混淆器（TypeScript／Node；level 1 直出／2 字串池／3 stack VM／4 register VM） | **MIT** | 隨附 `Clyde/LICENSE`：`MIT License / Copyright (c) 2025 Clyde`（1,062 bytes，md5 `12b23c2930e8fd4f6646691e84925bd6`）。來源 <https://github.com/sfr-development/Lua-Obfuscator-Clyde-Protection> commit `61f86b6c13dc089ea051b0a1511ba1b9b92d9af6`（2026-10-16 以 `git ls-remote` 釘 main 的 HEAD，只走 https 的 `codeload.github.com`；zip 197,023 bytes、sha256 `9ce077df7cff4a4eeeb22cb7cb204b03a795c64590ae3e6513aa2fdd47058ebf`）；**上游 36 個檔案逐位元組比對全相同（0 處不同、0 個缺檔，也沒有碟上多出來、zip 裡沒有的檔案）**，比對 Log 在 `scratch/p668_vendor_clyde.log`、逐檔雜湊在 `scratch/p668_vendor_manifest.json`。**本專案加了**：`SOURCE.txt`、`tsconfig.dist.json`，以及在**本機**用 typescript 5.9.3 編出來的 `dist/`（26 支 `.js`、623,575 bytes）——上游倉庫**沒有**提交 dist，CLI 又只吃 JS，所以這一層是建置產物而不是修改：`node node_modules/typescript/bin/tsc -p tsconfig.dist.json`，compilerOptions 與上游 `tsconfig.json` 相同、只拿掉 `.d.ts`/source map 的輸出與 `src/server.ts`（那台 Express 網頁前端，CLI 不需要、我們也不附 express）。`dist/*.js` 每一支都是它同名 `.ts` 的直接輸出，**上游 36 檔一個字都沒改**。不打包：`.git/`、`node_modules/`。`public/`（Express 前端的靜態檔）在 zip 裡逐位元組保留，但本專案沒有任何路徑讀它。選單**刻意不開放**上游的 `--vm --max`：2026-10-16 實測它那支 145,818 bytes 的產物在 `bin/luau.exe` 下跑不起來（`attempt to modify a readonly table`），`[同價]` 閘門會拒絕交付，所以選單不列跑不動的等級 |
| **LuaXen**（`3-obfuscators`） | `[11]` 第八台混淆器（純 Lua 5.1，控制流扁平化＋metatable 代理常數） | **MIT** | 上游 <https://github.com/bytexenon/LuaXen> commit `a6e66ac7307a124f876975fae44693c6ba0fc388`（2026-10-17 以 `git ls-remote` 釘 main 的 HEAD，只走 https 的 `codeload.github.com`；zip 274,392 bytes、sha256 `8a9d046c4106d537d641adae41c988b9fc28e361ca22559728488c2863af08d9`）。授權本文在上游倉庫根目錄的 `LICENSE`：`MIT License / Copyright (c) 2024 Bytexenuwu`，1,066 bytes，md5 `fd9b51bc5334230acd505c18c6154bf1`——**這個目錄放的 LICENSE 與上方 `1-bytecode-decompilers/LuaXen/LICENSE` 逐位元組相同**，兩處都是上游原文。**本目錄刻意不放上游原始碼**：那 174 個上游檔早已逐位元組存在於 `1-bytecode-decompilers/LuaXen/src`（2026-10-17 對同一 commit 比過：LICENSE、`src/api.lua`、`src/lua.lua`、`Obfuscator/Obfuscator.lua`、`Obfuscator/AST/ASTObfuscator.lua` 與新抓的那份 md5 全同），所以這裡只加**我們自己的** `luaxen_cli.lua`（`auto-obfuscate.py` 用它驅動那一側的 src）與 `SOURCE.txt` 兩檔。**能力與限制**：接的是上游 `Obfuscator.ASTObfuscator.ObfuscateScript`；上游另有一支 register-VM 產生器 `Obfuscator.IronBrikked`，2026-10-17 實測在每支樣本上都拋 `IronBrikked.lua:201: attempt to index field '?' (a nil value)`，所以**沒有放進 `[11]`、也不宣稱它能用**。`luaxen_cli.lua` 必須先把路徑裡的 `..` 折掉再建 `package.path`，量測與原因逐字寫在該目錄 `SOURCE.txt`（log `scratch/p670_lx_extract_ab.log`） |

授權本文**尚未隨附**的東西（如實記錄，不宣稱已補齊）：`Hercules/bin/` 與
`Prometheus/bin/`、`IronBrew2/bin/` 裡的 Lua 直譯器／編譯器二進位屬於 **Lua 本身的授權**
（lua.org 的 MIT 相容條款），目錄裡目前只有執行檔、沒有那段本文；要正式重散布整包之前，
得把 Lua 的授權原文放進這三個 `bin/`，或改成不附二進位、由 `--provision` 於執行期抓官方版。

## _downloaded（`--provision` 執行期自動抓，非隨 zip 內建）

| 工具 | 在本專案的用途 | 授權（查證結果） | 依據 |
|---|---|---|---|
| **ljd** | LuaJIT 位元組碼反編譯（Python） | **GNU GPL v3**；上游客體部分另為 MIT | 隨附 `ljd/LICENSE`（GPL v3）與 `ljd/LICENSE-upstream`（`The MIT License (MIT) / Copyright (c) 2013 Andrian Nord`） |
| **unluac** | 供 `unluac_java` 引擎用的 `unluac.jar`（Java） | **MIT**（與上方 `1-bytecode-decompilers/unluac` 同一上游、同一份 `license.txt`） | 這個目錄由 `--provision` 於執行期建立，內容只有 `unluac.jar`，所以**授權檔不在這裡**；要散布抓下來的那份時，依 SourceForge 上的 MIT `license.txt` 辦理（同 `tehtmi`） |

## 名稱相近、但**不是**本專案內建的工具（避免誤標授權）

`Prometheus` 這個名字至少有兩個不一樣的專案：混淆器本體
<https://github.com/wcrddn/Prometheus>（`Elias Oelschner`）用的是自訂的
`PROMETHEUS LICENSE` —— 開頭是 MIT 那一段，但另外加了「保留聲明」與「顯著署名」兩款條件，
**不得標示為 MIT**、也沒有 SPDX 編號。本專案內建的兩個 `Prometheus-Deobfuscator*` 目錄都屬於
去混淆端（`0x251`），與它不是同一份程式碼，授權也不共用。

`ib2-deobf.zip`（使用者 2026-10-06 又給過一次的同一份）同樣**沒有融合**，記錄如下：

- 附件內容是 `ib2bot-main/`：`bot.js`（Discord bot）、`OracleClient.js`、`ib2deobf/`（編好的
  `LuaAnalysis.Ironbrew2.exe` 與 dll）、`README.md` 只有一行 `# ib2bot`，**整個附件沒有任何授權文本**。
- 找不到可對照的上游：GitHub 使用者 `hshsn`（例外訊息裡的組建路徑 `〈第三方建置者本機路徑〉`
  報出來的作者）**不存在**；`lua-analysis` 名稱搜出來的都不相關；自稱 MIT 的 `IsEmil/ironbrew-bot` 檔案是
  `ib2.js`／`index.js`／`interactions/`，與這份的 `bot.js`／`OracleClient.js`／`ib2deobf/` 不是同一份程式碼。
  所以「它是開源項目」這句話我查不到證據，不能替它標授權。
- 2026-10-06 再查一次（用只讀的方式）：壓縮檔根目錄叫 `ib2bot-main`（GitHub 下載才會出現的命名），
  但倉庫搜尋 `ib2bot` 回傳 0 筆；把整個壓縮檔（70 項）裡所有 `.js`／`.lua`／`.py`／`.json`／`.md`／`.txt`
  掃一遍，出現過的唯一對外網址就是上面那條 oracle endpoint —— 沒有倉庫網址、沒有授權檔、沒有 `package.json`
  的 `repository` 欄位可以照對。使用者提到的 `Downloads\ib2-deobf(1)` 在這台並不存在，`Downloads` 裡只有
  一個 `ib2-deobf.zip`（7,936,776 bytes，md5 前綴 `8d9c299e257f`），也就是同一份。
- 就算授權補上了，這份也不能原樣進壓縮檔：它帶 `.env`（`TOKEN` 72 字元、`ORACLE` 36 字元，兩份解壓內容相同，
  是能用來登入的實際憑證）、`pub_bot.db`（20,197,376 bytes 的別人使用者資料庫）、`runtimes/NewBot.lnk`，
  而且 `OracleClient.js` 的設計是把要解的腳本 base64 後 POST 到 `https://oracle.mshq.dev/decompile?key=…`，
  等於把使用者的檔案送到第三方主機。
- 功能上也沒有必要：它附的本機元件 `LuaAnalysis.Ironbrew2.exe` 在這台對一般 Lua 5.1 位元組碼直接拋
  `Could not locate interpreter opcode switch block`（它要的是真正的 ib2 VM 碼）；而 2026-10-06 對
  `auto-obfuscate.py --engine ironbrew2` 的實測顯示，本資料夾自己的鏈（IronbrewDeobfuscator → unluac-rs
  與內建行為追蹤）已經能對 44 bytes 的 ASCII 樣本達到 `[實測] FULL`。細節與限制見
  `Documentation/自動化腳本說明.md` 第 3d 節。
- 如果哪天拿得到這個 `lua-analysis` 的公開倉庫與授權文本，融合方式會跟其他工具一樣：只取原始碼＋授權＋
  一支 `BUNDLED_NOTE.md`，`.env`／db／`.lnk`／`*.pdb` 一律不進，遠端 oracle 那條最多做成預設關閉、
  需要使用者自己貼 key 的引擎槽。

`PSU-Deobfuscator`（`memcpython`，<https://github.com/memcpython/PSU-Deobfuscator>）是**第一個
「我們的表點得出名字、但它不能進壓縮檔」**的品牌引擎，記錄如下（2026-10-11 四個來源都查過）：

- 它對使用者那支 PSU 4.0.A 檔案的效果是量出來的，不是推測的：93,867 bytes 外殼 → 54,620 bytes
  標準 Lua 5.1 位元碼（`handlers=256 unknown=0`）→ 本專案自己的 `unluac-rs` 印出 122,288 bytes
  可讀原始碼；同一支檔在沒有它的情況下交回的是 947 bytes 的行為追蹤。
- 但**它沒有任何授權**：GitHub 倉庫 API 的 `license` 欄位是 `null`；`main` 分支的遞迴檔案清單
  （27 項，`truncated=false`）裡 `LICENSE`／`COPYING`／`COPYRIGHT` 一個都沒有；`package.json`
  連 `license` 這個 key 都不存在（只有 `bin`、`dependencies`、`description`、`engines`、`keywords`、
  `name`、`private`、`scripts`、`type`、`version`，而且 `private` 是 `true`）；README（3,793 bytes）
  沒有授權段落。所以它跟 De4Lua／luac-parser-rs 那種「有欄位、無本文」還不一樣，是**連宣告都沒有**。
- 因此本專案的處置是「**不內建、不抓取、只接使用者自己放的那一份**」：它不進 `decompiler-tools/`，
  `--provision` 永遠不會抓它（`src/signatures.json` 的 `tool_order.absent_notes` 是唯一來源，
  派工的 `[引擎]` 那一列與 `--list` 的「需要自己放的引擎」那段都讀它，兩邊不可能各說各話），
  打包器 `excluded()` 把路徑含 `external` 的檔案一律丟掉，所以即使這台機器為了量測留了一份副本，
  它也進不了出貨的那個 zip。
- 使用者自己放好之後才有的效果也是釘住的：`engines.json` 那一列預設 `enabled: false`，
  `auto_tool_launcher.js` 只有在 `src/cli.js` **與** `node_modules/luaparse/package.json` 都在時才把
  `enabled` 翻成 `true`，而且**只翻這一個欄位**，`cmd`／`needs`／`then` 逐字不動；缺其中一樣時
  `--tools` 會分開講「沒放」「半個（缺 luaparse，要在裡面跑一次 `npm install`）」「就位」三種狀態。
- 界線與 #249／#250 同一套：放進去之前，終端機講的是「已偵測到 PSU Obfuscator v4.0.A，
  這台機器上沒有能剝它的引擎，交回的是行為追蹤」，交付檔是 `部分還原`；放進去之後才由引擎真的
  交出檔案時才記名（`-- engine:`）。**「點名」在任何一側都不等於「解開了」**。

## 這台機器上自己編出來、現在隨附的二進位

這一節原本（2026-10-05）只有三支：unluac-rs、LuaDecompiler、luau-decompiler，那三個上游倉庫
都沒有 release 檔，所以 `bin/` 裡的執行檔是**本機 build 出來的**，不是從網路抓的成品。來源碼都
隨附在同一目錄，授權照上游。**2026-10-30 多了 luadicrous、2026-11-01 多了 jte_lua_decompiler，
這兩支的來源碼不進交付**（逐檔原因寫在各自那列與該目錄 `SOURCE.txt`），所以「來源碼都隨附」
這句話只適用於前三列。

| 二進位 | 上游 / 授權 | 建置命令 | 來源碼是否隨附 | 實測 |
|---|---|---|---|---|
| `1-bytecode-decompilers/unluac-rs/bin/unluac-cli.exe`（25 MB） | x3zvawq/unluac-rs，**MIT**（`unluac-rs/LICENSE.txt`） | `cargo build --release --target x86_64-pc-windows-gnu -p unluac-cli` | 是（整個 repo 在 `unluac-rs/`） | 有：Ironbrew 的 32 位元 5.1 dump 與本機 `luac5.1` 輸出都能還原成可執行原始碼 |
| `1-bytecode-decompilers/LuaDecompiler/bin/cLuaDecompiler.exe`（565 KB） | Coldzer0/LuaDecompiler，**AGPL-3.0**（`LICENSE.txt`） | `lazbuild --build-mode=Release_win64 cLuaDecompiler.lpi`（FPC 3.2.2 / Lazarus 4.8） | 是（`.lpr`/`.pas`/`src/`） | 有：本機 `luac5.1` 輸出可還原；Ironbrew 那份 dump 會 Access violation（所以不當作它的下一棒） |
| `1-bytecode-decompilers/luau-decompiler/bin/luau-decompiler.exe`＋`luau-protect.exe`（4.6 MB） | PumbaaDev/luau-decompiler，**MIT**（`LICENSE`） | `cargo build --release --target x86_64-pc-windows-gnu` | 是（`crates/`） | **有（2026-10-18 起）**：這格原本寫「找不到任何 Luau 位元組碼檔案可餵它」，那是**偵測規則的錯、不是語料的錯**：Luau 的 `.luac` 檔頭只有一個 BCVersion 位元組，格式裡根本不存在 `\0luau` 這個字串，拿它去掃必然零命中。規則修好後（`src/signatures.json` 的 `magic.luau`），本機碟上那 58 支隨附位元組碼（`Unluau.Test/Binary` 46 支＋`crates/luau-core` 12 支）會真的派給這支工具：`m02_mirror_branch.luac` 走完整管線交回 2,326 B 可讀源碼。同一支源碼用官方 `luau-compile` 編成 BCVersion 3 與 6 時它解出 585 字元、兩次輸出逐字相同；同一支源碼編成 BCVersion 14（官方 0.743）只解出 357 字元，`add`／`fib` 兩個函式整個不見、呼叫塌成 `(...)`，也就是「看得懂但是錯的」。它自己 `--help` 第一行就寫 `Supports bytecode v3-9`，所以 BCVersion 10 以上的成果由派發器在上頭封頂成部分還原，不宣稱還原完成（量法 `p671_ceiling.py`、`p671_rule_gate.py`） |
| `1-bytecode-decompilers/luadicrous/bin/luadicrous-rs.exe`（2,822,656 B，md5 `7851d7dec15f02389e19af20df81ef73`） | JonathanSigmund/luadicrous，**MIT**（`LICENSE.txt`） | `cargo build --release -p luadicrous-cli`（rustc 1.99.0；本機 w64devkit 缺 `libgcc_eh.a` 與 target/ 不能落在同步資料夾這兩個必要條件，逐條寫在 `SOURCE.txt`，建置 log `scratch/p682_fetch/p682_cargo_build2.log`） | 否：上游那 124 支原始碼只留作取證，不進交付 | **有（2026-10-30）**：29 支 Luau chunk 逐支直接叫兩台的 exe 對打（`scratch/p682_luau_corpus_ab.log`）。v3-v9 它交得比 `luau_dec` 少（27/29 支共 19,604 B 對 29/29 支共 23,557 B），所以那一側的路由一個字沒動、它也不會被派到那些檔；v10+ 相反：同一支源碼用官方 `luau-compile` 編成 BCVersion 14，它交回 582 B，用樹裡的官方 luau 跑出 `sum=66 fib10=55 idx=10`，與源碼直跑的 stdout 逐字相同，而 `luau_dec` 的 277 B 答案過得了我們的解析閘門、執行時卻在第 13 行報錯。它拒絕交檔的兩支（`Vararg03.luau` 與 feedback 關掉的 `callheavy_v12_fboff.luac`）由前一步的檔案照舊交付，行為與沒有這台之前完全相同。BCVersion 10 以上的交付照舊封頂在部分還原，並帶 `luadicrous-BC<version>` 這個「無法證明完整」標記 |
| `1-bytecode-decompilers/jte_lua_decompiler/bin/jte-lua-decompiler.exe`（5,479,619 B，md5 `8fbb89350d43ba6ab51c693f6008414c`） | jte/lua-decompiler，**雙授權 MIT OR Apache-2.0**（兩份本文都隨附、逐字未改，見上方 `1-bytecode-decompilers` 那一列） | `cargo build --release -p cli`（rustc 1.99.0，host x86_64-pc-windows-gnu；上游 commit `feef0240126d8b0e34db0dff4c63608ccb2aa265`，分支 `ast`。與 luadicrous 那一列同一個必要條件：`target-dir` 指到本機 temp，否則寫進同步資料夾會被佔檔；建置 log 與 sha256 記在該目錄 `SOURCE.txt`、`scratch/p686_fetch/`） | **否**：交付只放這支 exe 加兩份授權本文與 `SOURCE.txt`，上游原始碼留作取證、不進壓縮檔 | **有（2026-11-01）**：對這棵樹看得到的全部位元組碼逐支對打，49 支 Lua 位元組碼裡它交得比所有既有引擎都多的有 **3** 支、較少的 45 支（可讀總量 4,547,731 B 對 unluac-rs 的 5,545,864 B），過解析閘門 47 支、那一輪最高的 unluac-rs 是 46 支；兩份 log 的差在那支 1.6 MB 的檔——對打腳本第一版每支限 150 秒、它一次準時交回一次記成逾時，當場重量實際需要 161.5 秒，派工給這一行的上限是 600 秒（`scratch/p686_jte_ab.log`、`p686_jte_ab2.log`、`p686_jte_scale.log`）。**Luau 那兩列刻意不接它**：對自帶的 v14 探針 chunk，它過了解析閘門卻交出一份在第 9 行報 `attempt to perform arithmetic (add) on nil` 的檔（「看得懂卻是錯的」不當作推進），而 26 支 v3–v9 的彙總也是它交得比 `luau_dec` 少（17,993 B 對 22,938 B；v10+ 333 B 對 619 B）。**路由位置是實測量出來的，不是試出來的**：把它排在 `lua_bytecode` 最後那一棒時，同一支 `defense_witches/game.lua` 交回的只有 697 B／26 行的行為追蹤，排在 `unluac_rs` 之後才保住 176,912 B／8,453 行（`scratch/p686_slot_ab.log`、`p686_slot_pipe_ab.log`、`p686_slot_final_ab.log`） |
| `3-obfuscators/Hercules/bin/lua5.4.exe`＋`luac5.4.exe`（0.8 MB） | Lua 5.4.6（執行檔內部字串自己報 `Lua 5.4.6`），lua.org 的 **MIT 相容條款**，**本文未隨附**（見上一節末尾） | 本機準備，不是從網路抓的成品；Hercules 需要 Lua ≥ 5.2，README 也寫「建議用 Lua 5.4 編譯器執行」 | **否**：只放了兩支 exe，原始碼樹不進壓縮檔 | 有：`auto-obfuscate.py` 的 `hercules` 引擎就是用它跑 preset。2026-10-06 之前 `balanced`／`heavy`／`maximum` 會把 `\65`、`\x41`、`\u{}`、`\t`、日本語之類的字串改壞（閘門擋掉、不交付）；修好之後同一個 44 bytes stdout 樣本五個 preset 的 `[同價]` 都逐字相同，見下方「本專案對上游檔案的修改」 |

## 本專案對上游檔案的修改（Apache-2.0 §4b）

`decompiler-tools/3-obfuscators/Hercules/src/modules/StringToExpressions.lua` 與同目錄的
`string_encoder.lua` —— **兩個檔、四處修改，全部在 2026-10-06**：

1. `StringToExpressions.formatChar()` 原本把跳脫序列**當成文字**建進字元表（`"\\009"` 再包一層引號），反斜線被轉義了
   第二次，表裡就成了 `\`、`0`、`0`、`9` 四個字元而不是一個 TAB；改成讓 `string.format("%q", string.char(c))`
   直接處理那個位元組。
2. 同檔字串掃描裡的十進位跳脫讀取原本固定讀三位（`^%d%d%d$`），所以 `\65\66`、`\0` 這種合法但不到三位的寫法
   會整串留著變成文字；改成 Lua 的實際規則（讀 1–3 位、值 ≤ 255）。
3. 同檔再補上 `\xHH`、`\u{...}`、`\z` 三種讀法：`\z` 要把它後面的空白**全部**吞掉（來源裡吞、值裡也要吞），
   `\u{...}` 要先算成 1–4 個 UTF-8 位元組，所以多了一個自己拼位元組的 `utf8Bytes()`（不依賴 `utf8` 庫，
   5.1 也能讀那段產物）。在那之前這三種跳脫進字元表時變成「它自己的來源文字」。
4. `string_encoder.lua`（random-Caesar 那層）新增 `hasMultiCharEscape()` 與它的跳過判斷：`caesarCipher` 只複製
   「反斜線加下一個字元」，對 `\t`、`\\` 剛好，但對 `\65`、`\x41`、`\u{...}` 會把跳脫剩下的字元當成普通文字位移，
   詞法階段解出來的就已經是別的位元組，生成的 `decode()` 出門時再位移一次。現在含這類跳脫的字串**原樣保留**，
   一般字串照舊編碼。

影響與查證：前後都用同一份會印 TAB／`\\`／`\65\66`／`\0`／日本語 的樣本實跑，另加一份含 `\x41\x42`、`\126\127\128`、
`\u{1F600}`、`\z` 的樣本。修之前 `heavy`／`maximum` 產物跑起來是 `row\7762\776 tabbed`、`\129\040\054…`，
`[同價]` 判定不合格、RC=1、不交付；`balanced` 在含第二種樣本時也是 RC=1（位移後的跳脫讓檔案根本無法解析）。
修之後同一個 44 bytes stdout 樣本：light／balanced 判 FULL、heavy／maximum 照常交付但還原只到 PARTIAL，
四個 preset 的 `[同價]` 都逐字相同；`--preset virtual_machine` 也在 2026-10-06 用同一個閘門實跑過（樣本
`scratch/hc91/esc.lua`，143 bytes stdout 逐字相同，回頭解那次判 FULL）。
鎖住這個行為的是 `tests/test_auto_decompile.py` 裡的三條：`t_hercules_heavy_keeps_escape_sequences_intact`、
`t_hercules_balanced_leaves_multi_character_escapes_alone`、`t_hercules_heavy_reaches_the_chars_table_with_every_escape`，
全部用**實際交付的輸出**判定，不是比對原始碼文字。2026-10-06 的 neuter 審計（`scratch/p93/neuter98.py`）逐條核對：

- 拿掉第 4 條的跳過判斷 → level 2 與 level 3 兩條守衛**都變紅**（前者 `[同價]` 變成「檔在同一個執行器下跑不起來」，
  後者 RC=1），而原本那條只測 `\65\66` 的 heavy 守衛**照樣綠**——offset 剛好是 1 時「位移一個十進位數字」與
  「位移一個字母」互相抵銷，這條解釋了為什麼第 4 條的 bug 能活過既有測試。
- 只拿掉第 3 條的 `\z`/`\x`/`\u` 三個分支 → 只有 level 3 那條變紅，level 2 那條保持綠（`string_encoding` 排在
  `string_to_expressions` 前面，level 2 根本不會進到第 3 條的程式碼），所以兩條守衛各自盯住不同的修改。
- 每次實驗完都把檔案按原位元組還原並比 md5：`string_encoder.lua` `7847445bb43b9e55d7a873f33d2523f6`、
  `StringToExpressions.lua` `3a848d62e0bfee4f0b652f43076d5ee0`。

查證方式是把隨附的整個 `Hercules/` 與上游解壓檔（`Downloads/hercules-obfuscator-main.zip`）**逐檔比對（忽略行尾）**：
內容不同的是上面**兩個檔**（上一版這裡寫「只有 `StringToExpressions.lua` 一個檔」，是第 4 條修改之前的狀態）。
上游 50 個檔裡有 9 個沒有放進隨附目錄（`.github/` 的 issue/PR 範本與兩個 workflow、`Makefile`、
`Dockerfile.test`、`Dockerfile.test-base`、`.gitignore`），隨附目錄另外多了本機準備的 `bin/lua5.4.exe` 與
`bin/luac5.4.exe` 兩支執行檔。

AGPL-3.0 的義務最重（網路服務也算散布）：要散布整包前先確認 `LuaDecompiler` 的來源碼
一併附帶，並且不要把它的輸出當成自己可單獨授權的東西。build 用的 `target/`、
`LuaDecompiler/lib/` 與編譯中期產物都不進壓縮檔。

## 體積

2026-10-05 直接從**建好的壓縮檔**內容統計（不是磁碟目錄，磁碟上還含 `target/`、`lib/` 這些被排除的
建置產物）：`decompiler-tools/` 共 **92.2 MB、3,761 個檔案**，其中 `1-bytecode-decompilers/` 57.3 MB
（`unluac-rs` 36.8 MB、`luau-decompiler` 8.0 MB、`luadec` 6.8 MB、`LuaDecompiler` 1.0 MB）、
`2-deobfuscators/` 34.9 MB。整包是 **109.9 MB 解壓、45.3 MB 壓縮、3,934 個檔案**；`sample/` 佔 13.0 MB。
體積主要是三支本機編譯的原生執行檔（`unluac-cli.exe` 25 MB、`luau-decompiler.exe`＋`luau-protect.exe`
4.6 MB、`cLuaDecompiler.exe` 0.6 MB）加上隨附的上游來源碼，`_downloaded/` 這種執行期才產生的目錄不在檔內。

**2026-11-01 補充**：上面那一段是**2026-10-05 那次建包**的快照，之後沒有跟著重量，所以它 today
已經偏低。從那天起進樹、且會變大的是：`1-bytecode-decompilers/luadicrous/bin/luadicrous-rs.exe`
2,822,656 B（2026-10-30，來源碼不進交付）、`2-deobfuscators/MoonveilProfileToolkit`（2026-10-31，純
Lua＋Node，無原生檔），以及今天的 `1-bytecode-decompilers/jte_lua_decompiler/` 目錄——碟上逐檔加總
**5,504,271 B**，其中 `bin/jte-lua-decompiler.exe` 5,479,619 B，另兩份授權本文（1,060＋11,358 B）
與 `SOURCE.txt`（12,234 B），上游原始碼一律不進壓縮檔。整包的最後一個數字不靠推算：每輪發布前
都從**建好的壓縮檔**重量一次，寫進 `README.md` 的歸檔條目（量法見 `scratch/` 當輪的
`pNNN_*` log），這一節只解釋「為什麼會變」。

## 統計與核對結果

- `decompiler-tools/` 下共 **49 個工具目錄**（2026-11-29 重數：`1-bytecode-decompilers` 15 個
  ＋`2-deobfuscators` 24 個＋`3-obfuscators` 8 個＝47 個內建，再加 2 個執行期抓的
  `_downloaded/ljd`、`_downloaded/unluac`）。今天新增的是 `2-deobfuscators/Prometheus-Deobfuscator-Fixed`；
  它的 64 個上游檔與 MIT 文本都有逐位元組出處。**這一條原本是「40 個工具目錄／38 個內建」**，
  那是 2026-11-01 的快照；後來新增的目錄已逐輪寫進授權表，但總數到這一輪才重新用磁碟逐目錄點名。
- **2026-11-30 授權文本存在量測**：49 個內建目錄中，**41 個在根目錄有 LICENSE／COPYING 文本、8 個沒有**；
  8 個沒有的是 `luac-parser-rs`、`luadec`、`De4Lua`、`Luraph-v11-Deobfuscator`、
  `luraph-v14x-v15-deobfuscator`、`Prometheus-Deobfuscator`、`Prometheus-DeobfuscatorV2`、`ZERO-Offline`。
  這是**文本存在與否**的量測，不是「41 個都有明確授權」：例如 Hercules 的版權人仍是佔位符，
  `Prometheus-DeobfuscatorV2/Prometheus/LICENSE` 屬於它內嵌的混淆器、不是該去混淆器自己的授權。
- **2026-11-02 當時有授權本文可引：31 個內建** —— MIT 21 個（unluac-rs、unluac、luau-decompiler、LuaXen、
  luau-vmp-deobf、**ClydeDeobfuscator**、**IronveilDeobfuscatorV1**、**LeakDLuaObfuscatorDeobf**、
  **77fuscatorDeobfuscator**、**IronBrew2**、**LUA-Obfuscator**、**GoofyscatorDeobfuscator**、
  **XHiderDeobfuscator**、**Obscura**、**LuastDeobfuscator**、**LeakDPrometheusDeobf**、
  **MoonVeilDeobfuscator**、**Clyde**、**MoonveilProfileToolkit**、**luadicrous**、
  **`3-obfuscators/LuaXen`**）、AGPL v3 1 個（LuaDecompiler）、GPL v3 3 個
  （MoonsecDeobfuscator、IronbrewDeobfuscator、**LuaPro**）、Apache-2.0 3 個（unluau、**Hercules**、
  HerculesDeobfuscator，後者本文的版權人欄位還是佔位符）、**雙授權 MIT OR Apache-2.0 2 個
  （2026-11-01 的 `jte_lua_decompiler`、2026-11-02 的 `luad`，兩台的兩份本文都隨附、逐字未改）**、自訂條款 1 個（**Prometheus** 的 `PROMETHEUS LICENSE`，有本文但不是 MIT）。
  執行期抓的 `_downloaded/ljd` 另附 GPL v3 本文與上游 MIT 本文。
  註：`GoofyscatorDeobfuscator` 與 `XHiderDeobfuscator` 的 MIT 本文取自上游倉庫**根目錄**的 `LICENSE`
  （同一倉庫 `memcpython/lua-deobfuscators`，md5 `8870270314303cf6ba557f85a612df11`），兩個目錄各放一份逐位元組副本。
  上數由 27 → 30 的那三筆（luadicrous、jte_lua_decompiler、`3-obfuscators/LuaXen`）是 10-30／11-01／10-17
  進樹時就各自寫了授權列，只有這一行的總數一直沒人重量——今天由 `rglob` 逐目錄點出來再對回來。
  **2026-11-02 由 30 → 31**：今天進樹的 `1-bytecode-decompilers/luad`（雙授權那一組 +1）。這一句要講清楚
  口徑：上面那個總數是**按上面逐列點名的條款數出來的**（21＋1＋3＋3＋2＋1＝31），不是碟上目錄數；
  今天另外用 `rglob` 逐目錄查「有沒有 LICENSE／LICENSE-*／license.txt／COPYING 任何一個檔案」，量到的是
  **33 個目錄有、8 個目錄沒有**（`luac-parser-rs`、`luadec`、`De4Lua`、`Luraph-v11-Deobfuscator`、
  `luraph-v14x-v15-deobfuscator`、`Prometheus-Deobfuscator`、`ZERO-Offline`、`_downloaded/unluac`）——
  兩個口徑不同源，差在 `_downloaded` 這一筆與「自訂條款」那一筆怎麼歸類，所以這裡兩個數字都留著，
  不拿其中一個去蓋另一個。
- **查無授權本文：8 個** —— luadec（上游只有一句指向別處的話）、Luraph-v11-Deobfuscator
  （上游倉庫已 404）、luraph-v14x-v15-deobfuscator（上游無授權檔）、Prometheus-Deobfuscator v1
  （只有徽章）、Prometheus-DeobfuscatorV2（上游無授權檔、無徽章）、De4Lua（只有 package.json
  的 ISC 欄位）、**luac-parser-rs（只有 Cargo.toml 的 `"license": "MIT"` 欄位）**、
  **ZERO-Offline／ZERO Obfuscator v2.21（附件只有 build 好的 bundle 與網頁版，整個附件沒有任何授權檔；
  bundle 內嵌的 fengari 自帶 MIT 聲明，內嵌的 Prometheus／Levno_710 那段沒有）**。
  `_downloaded/unluac`（該目錄只放執行期抓來的 jar）不算在內。

- **2026-11-17 由 31 → 33**：今天進樹的 `2-deobfuscators/IronBrew2Deobfuscator` 與  `1-bytecode-decompilers/LuaunveilDecompiler`（MIT 21 → 23）。附執行檔的目錄那一行同時從 15 → 16：  新增的是 `2-deobfuscators/IronBrew2Deobfuscator`（本機建置，非上游提交的 bin）。
- **copyleft 工具：7 個**（2026-12-09 加進 YantoV3Deobfuscator 後重數；上面 6 個是 2026-11-17 的快照）——
  MoonsecDeobfuscator（GPL v3）、IronbrewDeobfuscator（GPL v3）、
  **LuaPro（GPL v3）**、LuaDecompiler（**AGPL v3**）、ljd（GPL v3）、**luadejit（GPL v3）**、
  **YantoV3Deobfuscator（GPL-3.0）**。
- 其中**附了編譯好二進位的**：2026-11-01 逐目錄 `rglob("*.exe")` 點出來是 **15 個目錄**——
  `1-bytecode-decompilers` 的 unluac-rs、LuaDecompiler、luau-decompiler、unluau、luadicrous、
  **jte_lua_decompiler**；`2-deobfuscators` 的 IronbrewDeobfuscator、MoonsecDeobfuscator、
  77fuscatorDeobfuscator、XHiderDeobfuscator、luraph-v14x-v15-deobfuscator、Prometheus-DeobfuscatorV2；
  `3-obfuscators` 的 Hercules、IronBrew2、Prometheus。這一行原本只列了 6 個目錄，漏的是上面
  加粗那筆（2026-10-30／11-01 進樹的 luadicrous、jte_lua_decompiler）與四支既有目錄裡的 exe；
  每一支的出處與是否本機建置，仍以上面各列為準，這一條只回答「哪些目錄帶執行檔」。
  本機 build 的現況是 unluac-rs、LuaDecompiler(cLuaDecompiler)、luau-decompiler（2026-10-05）、
  luadicrous（2026-10-30）、jte_lua_decompiler（2026-11-01），見上方「自己編出來、現在隨附的二進位」；
  LuaPro 與 luac-parser-rs 只隨附原始碼（LuaPro 現在能跑，因為這台裝了系統 lua 5.1.5；
  luac-parser-rs 本來就沒有 CLI）。

外部審查的說法與實測的差異，逐項記如下：

1. 「Moonsec 與 Ironbrew 是 GPL」——**已核實**，兩者的 `LICENSE` 都是 GNU GPL v3。
2. 「unluau 未附授權、重散布權利不明」——**已補齊**：上游 `atrexus/unluau` 是 **Apache-2.0**，
   2026-10-04 起已把 Apache-2.0 原文放進 `unluau/LICENSE`。
3. 「`_downloaded/unluac` 未附授權、權利不明」——**已查證**：與內建那份同一上游，
   SourceForge 上的 MIT `license.txt`（`Copyright (c) 2011-2020 tehtmi`）。
4. 「Prometheus V2 有 MIT 徽章」——**不成立**：該倉根目錄只有 `README.md` 與 `src`，
   沒有授權檔，README 裡也沒有 MIT 徽章或授權段落。徽章只出現在 `Prometheus-Deobfuscator`（v1）
   目錄的 README 上，而且那也**只是徽章**，沒有本文。
5. 「De4Lua 是 ISC」——**只能算宣告**：`package.json` 寫 `"license": "ISC"`，本地與上游都
   沒有 LICENSE 本文。
6. 審查說「約 8 個／共約 15 個內建工具沒附授權檔」——**當時實測 6 個內建／15 個內建**，把執行期抓的
   `_downloaded/unluac` 計入才是 7 個／17 個；且審查漏列 `LuaDecompiler` 其實是 **AGPL v3**
   （比 GPL 更嚴）、`ljd` 為 GPL v3。本文件以實際目錄清單為準。
   **2026-10-07 更新**：之後又收進 Clyde／Ironveil／LeakD／77fuscator／Hercules 去混淆端／
   ZERO-Offline 等，現在是**查無本文 8 個／內建 27 個**（逐個點的清單見上方「統計與核對結果」），
   這兩個數字會跟著清單走，不要拿舊輪的 6／15 去對現在的資料夾。
   **2026-10-13 更新**：其後又收進 LuastDeobfuscator（2026-10-12，MIT 本文在上游倉庫根）與
   **LeakDPrometheusDeobf**（2026-10-13，MIT，`Copyright (c) 2026 LeakD`），現在是
   **查無本文 8 個／內建 32 個**（同一份逐個點的清單就在上方「統計與核對結果」，2026-10-13 重新點過）。
7. 2026-10-05 這輪收進來三個附件，逐個查證後的**實際**狀態（不誇大）：
   `IronbrewDeobfuscator-main.zip` 與本專案已隨附的那份**逐位元組相同**，新增的是**編譯好的
   `bin/Release/net8.0/`**（精簡版 4.6 MB）與讓 `ironbrew2` 真的能跑起來的接線；
   `LuaPro-master.zip` 是 GPL v3 排版器，隨附後要有系統 `lua`／`luajit` 才跑得動；這台已裝
   Lua 5.1.5（`%USERPROFILE%\Tools\lua-5.1.5` 放進 PATH），所以 `luapro_format` 現在會自動啟用，
   換一台沒裝 lua 的機器就回到「裝了但不啟用」並在 `--tools` 說明原因；
   `luac-parser-rs-master.zip` 是**只有 `license = "MIT"` 宣告、沒有授權本文**的 Rust 函式庫，
   只有 `src/lib.rs`、沒有 CLI target，所以即使這台現在有 cargo，它也只作為原始碼隨附、
   不進引擎表（位元組碼反編譯由 `unluac_rs`／`unluac_java`／`unluau_cli` 負責）。
8. 2026-10-05 的另一件事：`unluac-rs`、`LuaDecompiler`、`luau-decompiler` 的 `bin/` 執行檔是
   **本機編譯**的成品（上游沒有 release），授權各自照上游（MIT／AGPL-3.0／MIT），來源碼都隨附。
   編譯器本身（Rust GNU toolchain、w64devkit、Lazarus/FPC）只裝在這台機器上，不進壓縮檔。
9. 2026-10-07：IronBrew2 之前只記錄「隨附 `LICENSE` 是 MIT」，**沒有公開出處**。現在補上
   <https://github.com/Trollicus/ironbrew-2>（API：`spdx_id = MIT`、`default_branch = master`），
   且隨附的 `LICENSE`（1,065 bytes）與 `README.md`（41 bytes）都與上游 `master` 那份**逐位元組相同**，
   所以這一項不是「照宣告推定」，是比對過原文。仍是「查無本文」的只有上面列出的 8 項，IronBrew2 不在內。

## 2026-11-29（p700）新增：Peel-Lua 與它的 npm 相依

`decompiler-tools/2-deobfuscators/PeelLua/` 的上授權是 MIT（上游 LICENSE 逐位元組保留，
1,074 B）。我們只隨封包帶 CLI 實際會 require 的五個套件，版本與授權如下，
每一個的 LICENSE／README 都留在自己的資料夾裡：

| 套件 | 版本 | 授權 | 用途 |
|---|---|---|---|
| `luaparse` | 0.3.1 | MIT | Lua／Luau 解析 |
| `lua-wasm-bindings` | 0.5.3 | MIT | Lua 5.1–5.4 的 WebAssembly 沙盒（會 require `semver`） |
| `luau-web` | 1.5.1 | MIT | Luau 的 WebAssembly 綁定 |
| `semver` | 由 `npm install` 解析 | ISC | `lua-wasm-bindings` 的版本比對 |
| `@johnnymorganz/stylua` | 2.6.0 | **MPL-2.0** | 交回原始碼的排版（copyleft，檔案層級） |

MPL-2.0 是檔案層級的弱 copyleft：修改過的 MPL 檔案要以 MPL 提供原始碼；
我們沒有修改它，整個資料夾逐位元組隨附，上游原始碼與授權都在套件目錄裡。
Peel-Lua 本身是 MIT，會執行輸入，本樹只收為 opt-in（見 `README_ENGINES.md`）。

## 2026-11-30（p703）新增：luadejit

`decompiler-tools/1-bytecode-decompilers/luadejit/` 是 GPL-3.0 的 Rust LuaJIT 2.x
靜態反編譯器。上游來源、fixtures、文件與 LICENSE 逐位元組保留；新增的 Windows executable
由同一釘選來源在本機 MSVC 環境建置，建置命令、雜湊、457 項測試與能力限制都寫在
`luadejit/SOURCE.txt`。它不進預設排名，只接受 `--order luadejit,main_launcher --static-only --no-provision` 點名，
且所有成功交付都標 `unproven_lift`、封頂部分還原。GPL 的對應來源與 LICENSE 已隨包附上。

## 2026-12-03（p705）新增：PythonLuaJITDecompiler

`decompiler-tools/1-bytecode-decompilers/PythonLuaJITDecompiler/` 是 MIT 授權的
Python 單檔 LuaJIT 2.x 靜態反編譯器（`0o120/python-luajit-decompiler`，commit
`dbbad388d841e9cc2ff9fba8cff7507277b555f0`）。MIT 授權本文從上游根目錄逐位元組
隨附在該資料夾的 `LICENSE`；來源網址、commit、Archive sha256 與「上游零改動」都記在同一
資料夾的 `SOURCE.txt`。它不進任何預設棒次，只在 `--order pyluajit` 時使用，沒有
等價性證明，交付封頂部分還原。沒有 copyleft 義務。

## 2026-12-04（p706）新增：VoltFuscator Deobfuscator

`decompiler-tools/2-deobfuscators/VoltFuscatorDeobfuscator/` 是 MIT 授權的
Python 純標準函式庫靜態還原器（`axom0022/voltfuscator-deobfuscator-byaxom`，commit
`b4ce9cac7131587db126eddf753f48f0628d64f0`），讀 VoltFuscator v8／v8.1 的 Lua／Luau
混淆輸出。MIT 授權本文從上游根目錄逐位元組隨附在該資料夾的 `LICENSE`；來源網址、
commit、Archive sha256 與「上游零改動」都記在同一資料夾的 `SOURCE.txt`。它不進任何
預設棒次，只在 `--order voltfuscator` 時使用，沒有等價性證明，交付封頂部分還原。
沒有 copyleft 義務。上游是「只還原全部或明確拒絕」：兩支大型樣本回 rc=2 不交檔，
四支小樣本逐位元組等於上游 `outputs/` 的答案卡。

## 2026-12-06（p708）新增：Universal Lua Decompiler

`decompiler-tools/2-deobfuscators/UniversalLuaDeobfuscator/` 是 MIT 授權的
Python 原始碼去混淆工具（`ollieegg/luadecompiler`，commit
`4be076ce247749756c319c0856d05fa5cbd3b30b`），隨附 `bin/unluac_rs.exe`、
`bin/unluac_patched.jar`、`bin/lua53/` 等可執行檔（本輪只使用它的 source path，
位元組碼層未接進派發器）。MIT 授權本文從上游根目錄逐位元組隨附在該資料夾的
`LICENSE`；來源網址、commit、codeload zip 的 sha256 與「上游零改動」都記在同一
資料夾的 `SOURCE.txt`。它不進任何預設棒次，只在 `--order universal_lua` 時使用，
沒有等價性證明，交付封頂部分還原。沒有 copyleft 義務。

## 2026-12-08（p710）新增：obfuscator.io deobfuscator

`decompiler-tools/2-deobfuscators/ObfioDeobfuscator/` 是 MIT 授權的 JavaScript
靜態去混淆工具（`memcpython/lua-deobfuscators` 的 `obfuscator.io-debofuscator/`
子路徑，commit `e4432c201a578489843f5c70af49c5d0cdc788b4`）。MIT 授權本文從上游
根目錄逐位元組隨附在該資料夾的 `LICENSE`；來源、子路徑、commit、codeload zip 的
sha256 與「上游零改動」都記在同一資料夾的 `SOURCE.txt`。它的執行期相依套件
（`node_modules/` 內的 acorn、js-beautify 及其傳遞套件）依各自 `package.json` 宣告
為 MIT／ISC／BlueOak-1.0.0，授權本文隨各套件保留；本輪沒有改動任何相依的原始碼。
它不進任何預設棒次，只在 `--order obfio_deobf` 時使用；上游原始碼沒有
`eval`／`child_process`／網路呼叫，不執行輸入；沒有等價性證明，交付封頂部分還原。
沒有 copyleft 義務。

> 本專案為 MIT，不代表得把上述 copyleft／未授權工具依 MIT 再散布。要重散布整個套件前，
> 請逐項向上游確認授權與來源碼提供義務；「查無授權」那 8 項在取得書面同意之前，
> 建議改採「不內建、請使用者自行 `--provision` 或自行向下上游抓取」的方式散布。

## 2026-12-05（p707）新增：Luraph v15 / v15.1 Deobfuscator

`decompiler-tools/2-deobfuscators/LuraphV151Deobfuscator/` 是 MIT 授權的
Luraph v15／v15.1 逆向器（`wawa2009/Luraph-v15.1-Deobfuscator`，commit
`afb699d0e320d195b6d80960dd3e7b6378d65270`），連同隨附的 Luau 0.739 執行檔、
五組答案卡與上游文件逐位元組隨包。MIT 授權本文從上游根目錄逐位元組隨附在該資料夾的
`LICENSE`；來源網址、commit、Archive sha256 與「上游零改動」都記在同一資料夾的
`SOURCE.txt`。它**會在離線 Luau 沙盒裡執行輸入**，所以不進任何預設棒次、只在
`--order luraph_v151` 時使用，`--static-only`／`PUBLIC_MODE` 會丟掉它；沒有等價性
證明，交付封頂部分還原。沒有 copyleft 義務。

## 2026-12-09（p711）新增：Yanto v3 Deobfuscator（GPL-3.0）

`decompiler-tools/2-deobfuscators/YantoV3Deobfuscator/` 是 **GPL-3.0** 授權的
Yanto v3.0 Lua／Luau 保護套件靜態還原器（`itscflat/yanto-v3-deobfuscator`，
commit `3b08a2760307735f8cd733b9c551c1ca5d3cb1c25dec6d875d23acd3691db627`）。
GPL-3.0 授權本文（35,149 B）從上游根目錄逐位元組隨附在該資料夾的 `LICENSE`；
GitHub API 的 `spdx_id` 也是 `gpl-3.0`。來源、倉內子路徑、commit、codeload zip 的
sha256 `139131e3b2f0317225cb4a197f6efb302a0412a381b5d24221575d9cd1729a73`
與「上游原始碼零改動」都記在同一資料夾的 `SOURCE.txt`。本輪只另外附上由上游自己的
`src/build.py` 在本機產生的 `dist/deobfuscator.py`（上游刻意不提交 dist/），
以及資料夾外的 `tools/yanto_lift.py` 外層。

**copyleft 義務**：這是 2026-12-09 新進場的 Yanto 系 GPL-3.0 工具；本交付較早已有
其他 GPL／AGPL 工具（見上方 copyleft 清冊，現在共 7 個），所以它不是本交付第一台
copyleft 工具。該工具以原始碼形式隨包散布，
`LICENSE` 與 `SOURCE.txt` 都在同一資料夾，上游原始碼逐位元組保留、沒有改動；
依 GPL-3.0 第 5／6 條提供對應原始碼與授權 notices。日後若要把整包重新散布或與
其他授權合併，必須另外確認 GPL-3.0 的相容性；本專案本身的 MIT 授權**不**覆蓋
這一支工具。2026-12-10（p712）起它是 `prometheus` 品牌的預設第一步，
仍可用 `--order yanto_v3` 或明確跑全部本機工具的 `--all` 點名；外層從頭到尾
沒有等價性證明，交付一律封頂部分還原。

## 2026-12-11（p713）新增：Luraph v15.2 Deobfuscator（MIT）

`decompiler-tools/2-deobfuscators/LuraphV152Deobfuscator/` 是 **MIT** 授權的
Luraph v15／v15.1／v15.2 防禦性逆向器（`yooohubyooodev-serverscript/Luraph-v15.2-Deobfuscator`，
commit `194880ce6c4cfa85ee45781d5541907c0434bf1c`，default `main` HEAD，
2026-12-07T09:36:11Z，commit 標題「Update README.md」；GitHub API 報告
`fork=false`，不是任何既有工具的分叉）。MIT 授權本文（1,084 B，
`Copyright (c) 2026 yooohubyooodev-serverscript`）從上游根目錄逐位元組隨附在
該資料夾的 `LICENSE`。來源、codeload zip 的 sha256
`1938eb4f61010080088a158a2c45de8b1b19d68cfce37beb20f9d879aafc8fae`、
58 檔逐位元組副本的驗證，以及「上游原始碼零改動」都記在同一資料夾的 `SOURCE.txt`。

**它會在離線 Luau 沙盒裡執行輸入**：不進任何預設棒次、只在 `--order luraph_v152`
時使用，`--static-only`／`PUBLIC_MODE` 會丟掉它；沒有等價性證明，交付封頂部分還原。
此工具與已隨附的 `LuraphV151Deobfuscator`（wawa2009，MIT）是兩個不同 repo、
不同 commit、不同 v15.2 VM map 的引擎，後果是它在真 646,487 B v15 殼上提升
519 函式、0 未提區塊，交回約 190 KB 可讀原始碼（見 `scratch/p713_v152_works.log`）。
沒有 copyleft 義務。

分層 VM 常數還原器（`broskieking/MULTI-DEOBFUSCATOR`，commit
`9f9127f6c8683a94ea981825388e27b688a58cf3`，default `main` HEAD，
2026-12-11T23:42:19Z，commit 標題「README: restore CRLF line endings」）。MIT 授權本文
（`Copyright (c) 2026 MULTI-DEOBFUSCATOR contributors`）從上游根目錄逐位元組隨附在
`decompiler-tools/2-deobfuscators/MultiDeobfuscator/LICENSE`。來源、codeload zip 的
sha256 `e1dd89b749281c9db4a74ebe33ebcbf762cd88805903688c93e0f2691ec066c4`、
21 檔逐位元組副本驗證與「上游原始碼零改動」都記在該資料夾的 `SOURCE.txt`。

**它會在離線 Luau 沙盒裡執行輸入**（重放載入器以捕獲解密常數）：不進任何預設棒次、
只在 `--order multi_layered` 時使用，`--static-only`／`PUBLIC_MODE` 會丟掉它；
沒有等價性證明，交付封頂部分還原。它只還原字串／常數池，不是完整程式。沒有 copyleft 義務。

第二台獨立 Luau 讀者（`zionqyl/luau-decompiler`，release v0.4.0-rc.5）。MIT 授權本文
（`Copyright (c) 2026 luau-decompiler contributors`）從 release 包逐位元組隨附在
`decompiler-tools/1-bytecode-decompilers/zionqyl-luau-decompiler/LICENSE`；該包另附
`licenses/` 目錄，逐一套件保留它捆綁的每個 Rust crate 的 Apache/MIT 授權本文，也逐位元組隨附。
來源、release zip 的 sha256 `41b45bbdd4e13fc6e2f46e0a682a772efe218d592bc227e26c412c1da3bc2371`、
30 檔逐位元組解壓副本與「二進位零改動」都記在該資料夾的 `SOURCE.txt`。

**它是純靜態**：只讀 Luau 位元組碼、重建源碼，不執行輸入、不上網（`serve` 子命令從不被本樹呼叫）。
不進任何預設棒次、只在 `--order zionqyl_luau_dec` 時使用；沒有等價性證明，交付封頂部分還原。
沒有 copyleft 義務。

第三台獨立 Luau 讀者（`SecondNewtonLaw/Fission`，release `1.0.9-beta` 的預編譯
`Fission.Batch` Windows x64 二進位）。MIT 授權本文（`Copyright 2026 SecondNewtonLaw`）從
釘選的 source zip（`dev` HEAD `518b9b24bb4340370d56e6452e72f1e7d02be2f0`）逐位元組隨附在
`decompiler-tools/1-bytecode-decompilers/FissionDecompiler/LICENSE`。來源、release asset
`fission-batch-windows-x86_64.exe` 的 sha256
`6af7b5c8551ea67fe9c53f16ea073f31b4ac724f19a96ecb63a53e334c8f1eb5`（與 GitHub API 的
官方 digest 相符）、二進位零改動都記在該資料夾的 `SOURCE.txt`。

**它是純靜態**：`--kind bytecode` 讀 Luau 位元組碼（BC 3-14）、重建結構化 Luau，不執行
輸入、不上網（`--worker`／`serve` 從不被本樹呼叫）；上游的 JSONL `output` 由我們寫的
`tools/fission_decompile.py` 抽出並加封頂狀態頭。不進任何預設棒次、只在
`--order fission_dec` 時使用；沒有等價性證明，交付封頂部分還原。沒有 copyleft 義務。


**Bacon Guard／FORGE 離線還原器**（`Mainery-foxxie/bacon-deobfuscation`，release `v1`
的預編譯 Windows x64 `bgdeobf.exe`）。**Apache-2.0** 授權本文逐位元組隨附在
`decompiler-tools/2-deobfuscators/BaconGuardDeobfuscator/LICENSE`
（`Copyright 2026 Mainery-foxxie` 等上游原文照錄）；上游捆綁依賴的授權告示在
`THIRD-PARTY-NOTICES.txt`（449,725 B，逐位元組保留，內含所有 Rust crate 的
Apache/MIT 授權本文）。release asset 的 sha256
`24773a43d4fc00e057fa2a6e2717d1ae6807c0d5ed1eea4378c7a42264da3b82` 與 GitHub API
官方 digest 相符；二進位零改動、來源與 hash 見該夾 `SOURCE.txt`。

**它是純檔案模式離線工具**：`bgdeobf.exe <input> --no-clean -o <output>` 靜態重組
Bacon Guard / FORGE 保護，不執行使用者輸入、不上網（原始碼稽核確認 `fetch::`
只被 Discord bot 呼叫，CLI 檔案路徑無網路）。外層 `tools/bacon_deobf.py` 永不呼叫
`--bot`／`--sandbox`／`--executor`。不進任何預設棒次、只在 `--order bacon_deobf`
時使用；沒有等價性證明（單一答案卡 byte-exact 不足以證明任意檔完整），交付封頂
部分還原。Apache-2.0 非 copyleft，無額外散播義務；但 `THIRD-PARTY-NOTICES.txt`
裡上游捆綁的依賴授權本文照原文隨附。

## 2026-12-15（p718）新增：Luraph buffer v1 靜態讀者

`decompiler-tools/2-deobfuscators/LuraphBufferDeobfuscator/` 收錄
`tonybolivar/luraph-deobfuscator-updated`（**MIT**，授權本文 1,069 B，
逐位元組隨附在 `_upstream/LICENSE`），來源釘選 commit
`150772edf1e77576f762d7ecee202f025155ab3b`（tag v0.2.0），只走 https 的
`codeload.github.com`，原始碼 zip 340,275 B、sha256
`303c3ca1ecc37db397f24031018c84b5c710446893b8af8b74f41745ed800813`。
上游檔全數放在 `_upstream/`，**逐位元組未改**；出處、sha256 與實測數字寫在
該夾 `SOURCE.txt`（先於程式寫入）。

這個資料夾隨附可執行檔，因此特別列出其第三方授權：

- `vendor/unluac.jar`（796,256 B，sha256
  `98be0fa84ac73ca66dce2842a2e4512226f4c611b6500dc96415571fc5538fcc`）來自
  SourceForge 的 unluac 1.2.3.569，**MIT**，授權本文逐位元組隨附在
  `_upstream/vendor/UNLUAC-LICENSE.txt`；上游的 `THIRD_PARTY.md` 一併保留。
  wrapper 只在把本機產生的 Lua 5.1 位元組碼轉回原始碼時呼叫
  `java -jar unluac.jar`，從不拿它執行使用者輸入。
- `_deps/` 收錄純 Python 依賴，讓交付包不需執行期 pip：`luaparser` 4.2.0
  （MIT）、`antlr4` Python runtime 4.13.x（BSD-3-Clause）、`multimethod`（MIT）。
  各自授權見 `_deps/LICENSES.txt` 與套件內的授權檔；只對本引擎的行程
  加到 `sys.path`，不改系統 PATH、不改 site-packages。
- 上游 README 提到的 Discord／webhook 網址是它分析的那類惡意程式行為，
  本樹從不連線；`wcrddn/Prometheus` 與 `PhoenixZeng/LuraphDeobfuscator`
  只作格式參考，原始碼未隨附（上游 `THIRD_PARTY.md` 已聲明）。

它是**離線靜態** reader：第一台認得 Luraph **buffer v1**（ASCII85/lzma
buffer、8 位元組 XOR key、`ldexp` 雙精度、暫存器提升成 Luau／Lua 5.1）的
工具，也涵蓋 WeAreDevs／Prometheus 的靜態殼。外層 `tools/luraph_buffer.py`
是我們寫的，會加 PARTIALLY_RESOLVED 檔頭、拒絕純文字與危險輸入；工具只在
`--order luraph_buffer` 時使用，標 `unproven_lift=True`。單一自建答案卡
（`warn("hello oxygen")`）證明格式路徑真的走得通，不是任意 Luraph 腳本的
等價性證明，所以交付封頂部分還原。MIT 非 copyleft，無額外散播義務。

## RustyLuaDec（1-bytecode-decompilers/RustyLuaDec）

本資料夾隨附 `#bin/rusty_lua_dec_cli.exe`（release 二進位，sha256
`4eb8dae883d47853404fc338076a613df710ee63d8738191fc461cb0e055281f`），因此特別列出授權：

- 上游是 `dondish/RustyLuaDec`（Rust，HEAD `cf47558de562f6d9e9ccf51416164f199d212886`，
  codeload zip sha256 `84df6bea4d665299f0ec10c5879cbbb3013fc7dfe4f8807353ba70edbe476bb4`），
  **MIT**（`Copyright (c) 2023 Oded Shapira`），授權本文逐位元組隨附在
  `_upstream/LICENSE`。上游原始碼（Cargo.toml／Cargo.lock／src／tests／README.md）逐位元組
  放在 `_upstream/`，出處與「上游零改動」宣告見該夾 `SOURCE.txt`。
- `wrapper/` 是我們自己寫的 Rust CLI（上游的 `main.rs` 只印內建答案卡檔頭、不能處理任意檔），
  它透過 Cargo path 依賴上游函式庫，讀任意 Lua 5.4 位元組碼並瀉出結構報表；`bin/` 的
  二進位是它在 MSVC toolchain 上的 release 組建，讓執行期不需要 Rust 工具鏈。
- 工具只做靜態解析：不執行輸入、不上網，交出的是結構／反組譯報表而非可執行原始碼，
  封頂部分還原、opt-in，只有 `--order rusty_lua_dec` 才會用到。MIT 非 copyleft，無額外散播義務。

## NexusDeobfuscator（2-deobfuscators/NexusDeobfuscator）

- 上游是 `biggesttard/nexus-deobfuscator`（Python，HEAD
  `f6729bfc6ef829cfe60c0ca77d70e9b6a56c1852`，codeload zip sha256
  `1c7c878e255581c428a34415c972883a7fa9e7b647a1ccc344126e365a7c78a6`），
  **MIT**（`Copyright (c) 2025 nexus-deobfuscator contributors`），授權本文逐位元組
  放在 `_upstream/LICENSE`。上游原始碼（nexus_deobfuscator/ 套件、README、
  pyproject.toml、samples/、outputs/、tests/）逐位元組放在 `_upstream/`，17/17 檔
  md5 對照新鮮 codeload 解壓全相同（見 `scratch/p720_answer_cards.log`），
  出處與「上游零改動」宣告見該夾 `SOURCE.txt`。
- 執行期依賴 `luaparser==4.2.0`（BSD-3-Clause）與 `zstandard>=0.23,<1`
  （BSD-3-Clause），本機已裝（zstandard 0.26.0），不改系統 PATH 或 site-packages。
- 工具是**離線靜態**的 NexusServices VM 還原器：外層 `tools/nexus_deobf.py`
  只呼叫上游 `decompile --strict`，從不呼叫上游用 lupa 執行輸入的 `verify`
  子命令；不執行使用者輸入、不上網。交付封頂部分還原、opt-in，只有
  `--order nexus_deobf` 才會用到。MIT 非 copyleft，無額外散播義務。

## LuaObfuscatorDeobf（2-deobfuscators/LuaObfuscatorDeobf）

- 上游：`biggesttard/luaobfuscator-deobfuscator`，MIT，main HEAD
  `201403aa43d9e86b630d1e1f009b59d56ce2a673`（"Update LICENSE"，2026-11-26），
  2026-12-17 透過 HTTPS codeload 抓取（zip sha256
  `47f2139c6ed6190b4d2b186039d551fafcc59773490851b655f2d36b3b2b560b`，75,459 B），
  逐位元組放在 `_upstream/`（24/24 檔 md5 與新鮮 codeload 解壓相同，
  `scratch/p721_vendor_verify.log`）。MIT LICENSE（1,068 B，md5
  `44f3cd78ce09c4f6a73350161790ab2d`）逐位元組保留在 `_upstream/LICENSE`。
- 上游原始碼（deobf/ 套件、sample/、tests/ 及其 golden fixtures、README、
  pyproject.toml）原樣保留；`SOURCE.txt` 記錄出處與「上游零改動」宣告。
- 無第三方執行期依賴（上游自述 "No dependencies"，純 Python 標準函式庫）。
- 工具是**離線靜態**的 LuaObfuscator 六階段還原器：外層 `tools/luaobf_deobf.py`
  呼叫上游 `-m deobf <in> --out <out>`，不執行使用者輸入、不上網。
  上游單一答案卡逐位元組相同證明不了任意檔的完整等價性，交付封頂部分還原、
  opt-in，只有 `--order luaobf_deobf` 才會用到。MIT 非 copyleft，無額外散播義務。

## PrometheusUnpromDeobf（2-deobfuscators/PrometheusUnpromDeobf）

- 上游：`Raikou-glitch/luau-deobf`，MIT，main HEAD
  `709c0cce01ea7cf73cd56458d04f6fe810004bd3`（"Add one-off static Lua analysis
  workflow"，2026-12-14），2026-12-18 透過 HTTPS codeload 抓取（zip sha256
  `5c89887c58032e588928d6ee3bb38b801c1b1077b147a799f3019a058ddb1259`，
  92,330 B／71 entries）。62 個 regular files 逐位元組放在 `_upstream/`
  （62/62 檔 md5 與新鮮 codeload 解壓相同，`scratch/p723_vendor_verify.log`），
  包含 `.github/` 中繼資料，未刪任何檔。MIT LICENSE（1,076 B，md5
  `304ade14d9455a7da867e82813e3cfa6`）逐位元組保留在 `_upstream/LICENSE`。
- `SOURCE.txt` 記錄出處、commit、sha256 與「上游零改動」宣告；外層
  `tools/unprom_deobf.py` 是我們自己寫的，不屬於上游。
- 無第三方執行期依賴（純 Python 3 標準函式庫）。
- 工具是**離線靜態**的 Prometheus AST 還原器：不執行使用者輸入、不上網；
  上游答案卡與凍結語料的實測限制見 `README_ENGINES.md` 的 2026-12-18 段。
  沒有等價證明器，交付封頂部分還原、opt-in，只有 `--order unprom_deobf`
  才會用到。MIT 非 copyleft，無額外散播義務。


## 2026-12-21（p739）新增：MoonveilCSharp145（prostone4 C# 工具）

- 上游：`prostone4/Moonveil-1.4.5-Deobfuscator`，**MIT** —
  `Copyright (c) 2026 LeakD`（https://leakd.fr）。2026-12-21 以 `git clone --depth 1`
  抓取，LICENSE（1,062 B）逐位元組保留在 `MoonveilCSharp145/LICENSE`。
- 只收原始碼（`MoonVeil/` 下 60 餘個 `.cs`、`*.csproj`、`LICENSE`、`README.md`）；
  上游 `bin/`、`obj/` 編譯產物已移出到 `scratch/bak/p739_moonveil_build/`，
  **dll 不進 GitHub/zip**，每次用 `dotnet build -c Release` 從源重建。
- `SOURCE.txt` 記來源、授權、建置方式與能力邊界；我們自己寫的外層包裝器
  `tools/moonveil_cs145.py` 在 repo 根 `tools/`，不屬於上游。
- 執行期依賴：`.NET 10 SDK`（本機 2026-12-21 以 winget 安裝
  `Microsoft.DotNet.SDK.10` 10.0.405）+ `bin/luau.exe`（交付包自帶）。
  缺任一個時包裝器如實回 `unavailable`，不假裝成功。
- 能力與限制（如實）：只支援 MoonVeil **1.4.4/1.4.5**，不是新版 2.x。
  本機實測 93,317 B 真樣本 → 16,053 B 可讀 Lua、`bin/luau-ast.exe` 解析 rc=0；
  `roundtrip` 自檢 bad=0。luau-ast 解析通過只證明語法合法，不證明語義等價，
  交付封頂 `PARTIALLY_RESOLVED` / `unproven_lift`，**opt-in**，不進派工主鏈。
- MIT 非 copyleft，無額外散播義務；本工具只讀取使用者提供的 Lua，
  解密走它自己的 Luau AST/求值，不執行使用者輸入 Lua 本身。

## 2026-12-21（p739）新增：cipher_family_probe（我們自己寫，非第三方）

- `tools/cipher_family_probe.py` 與 `tests/test_cipher_family_probe.py` 是我們自己在
  p739 寫的純標準函式庫工具，不是 vendored 上游，無第三方授權義務。
  它只統計解密器運算形狀 Token 並比對從本樹真實語料量出的家族表，
  不執行輸入、不還原常數、不散布任何樣本本體。

## 2026-12-23（p753）新增：GoldzikLuraphDeobfuscator（goldzik1/luraph-deobfuscator）

- 上游：`goldzik1/luraph-deobfuscator` v0.1.0，**MIT** —
  `Copyright (c) 2026 goldzik1`。釘選 commit
  `0aba9f728d4f8022806da78bbf2fd5378b7d5880`（HEAD，2026-12-23T12:34:31Z），
  2026-12-23 以 codeload.zip 抓取（1,367,919 B，sha256
  `6ae93fe573fa4294f270d7afa382e26f74493cd103d5fa2dad9c330d5c7f4944`）。
- 344 個 regular files、3,775,229 B 逐位元組放在
  `2-deobfuscators/GoldzikLuraphDeobfuscator/`（344/344 檔 md5 與新鮮 codeload
  解壓相同，見 `scratch/p753_vendor_verify.log`），未刪任何檔。MIT LICENSE
  （1,065 B，md5 `8441e941969f67ef2953c40059325bd7`，git blob sha1
  `59eae16e37e308803d6022ddf5064660efba2a5f`）逐位元組保留在
  根目錄 `GoldzikLuraphDeobfuscator/LICENSE`；`SOURCE.txt` 記出處、commit、
  sha256 與「上游零改動」宣告。外層 `tools/goldzik_luraph_deob.py` 是我們自己寫的，
  不屬於上游。
- 零第三方執行期依賴（純 JavaScript，Node.js >= 20）。
- 方法與安全邊界（如實）：偏求值（partial evaluation，第一 Futamura 投影）去虛擬化
  Luraph v14.0–v15.2；`lib/vm/bootstrap.js` 會在它自己實作的隔離 JavaScript
  mock host 內**執行**受保護腳本的啟動階段以取得解密金鑰，不是「純靜態把位元組
  當資料讀」。因此比照 `goofy`：不進 `auto-decompile.py` 自動工具清單、`detect`
  留空、不進任何棒次列、不在 `--static-only`，只能 `--order goldzik_luraph_deob,...`
  手動點名，且只用在自己有權執行的檔案上；外層適配層永不帶上游的 `--verify`。
- 本樹 2026-12-23 實測：上游 `node test/run.js` 46/46 測試檔通過；自製合成
  Luraph v15 夾具（24,526 B，帶 `REVELUNE-SYNTHETIC-DEOBF-FIXTURE` 標記）還原出
  完整可讀 Lua 並過 `luau-ast` 語法閘；`tests/test_goldzik_luraph_deob.py` 22/22
  通過（含 fail-closed 負例）。無等價性證明，交付封頂 `PARTIALLY_RESOLVED` /
  `unproven_lift`，不碰三態。MIT 非 copyleft，無額外散播義務。

## 2026-12-24（p755）新增：IronBrewStaticDeobfuscator（Melodieshusband/IronBrew-Deobfuscator）

- **授權**：Apache-2.0（`Copyright 2026 Melodieshusband`）。Apache License
  Version 2.0 全文逐位元組隨附在 `2-deobfuscators/IronBrewStaticDeobfuscator/LICENSE`
  （11,345 B，md5 `f1ea32dbf34dd6dcfe9fe2003817eb23`）；Apache-2.0 §4 要求保留
  授權本文與歸屬聲明，本樹零改動上游檔案。
- **來源**：<https://github.com/Melodieshusband/IronBrew-Deobfuscator>，釘選
  `main` HEAD `b4e937baac7e31a24c7722e94fbba31dbf0bec02`
  （「Update LICENSE」，2026-12-20T17:57:48Z）；只走 https 的
  `codeload.github.com` 下載原始碼 zip（40,899 B，sha256
  `3c5b7cc5cf19f3faffc3a502c79a93b4e6d04a551ad8541fbabc9badc27734e2`）。
- **逐位元組 vendor**：18 個上游 regular files 全數逐位元組一致（0 處改動、0 缺檔、
  0 多檔），本樹只在該夾新增 `SOURCE.txt`；外層 `tools/ironbrew_static_deob.py`
  是我們自己寫的，不屬於上游。
- **零第三方執行期依賴**：純 Python 標準函式庫。上游 `ironbrew1/` 與
  `ironbrew2/download_samples.py` 隨附但本樹適配層不呼叫（不執行輸入、不上網抓樣本）。
- **方法與安全邊界（如實）**：`ironbrew2/` 為純靜態 IronBrew 2 去虛擬化器，
  永不執行受保護腳本。本樹 2026-12-24 以自己混淆器生成的合成 IronBrew 2.7.0 殼
  （`tests/fixtures/ib2_static/shell_270.lua`，14,807 B）實測：上游 rc=0、
  466 B 部分還原（含 `setmetatable`/`__index`/`print("sum=" ...)`），但仍帶
  Lua 5.2 goto 標籤與未解析暫存器、過不了 Lua 5.1 解析閘；上游 README
  「100/100 測試樣本解出」是其宣稱、未對真樣本實跑，不作本樹主張。故比照 opt-in：
  `detect` 留空、`enabled: false`、不進任何棒次列、不在 `--static-only`，
  只能 `--order ironbrew_static_deob,...` 手動點名，交付封頂
  `PARTIALLY_RESOLVED`／`unproven_lift`。`tests/test_ironbrew_static_deob.py`
  36/36（含 3 項拆衛）。Apache-2.0 非 copyleft，無額外散播義務。

## 2026-12-25（p760）新增：Luraph V14.3 Deobfuscator（Luraph-v14.3-deobfuscator-main）

- **授權**：Apache-2.0（`Luraph-v14.3-deobfuscator-main/README.md` 署名
  "Created by: Melodie's husband (Meloten)"）。Apache License Version 2.0
  全文逐位元組隨附在 `2-deobfuscators/LuraphV143Deobfuscator/LICENSE`
  （11,345 B，md5 `f1ea32dbf34dd6dcfe9fe2003817eb23`，與 p755 上游同一份
  標準 Apache-2.0 本文）；Apache-2.0 §4 要求保留授權本文與歸屬聲明，
  本樹零改動上游檔案。
- **來源**：使用者提供的 `Luraph V14.3 Deobfuscator.zip`（340,971 B，
  29 entries）；逐位元組 vendor 27 個上游原始碼檔。
- **排除真實樣本**：上游 `sunjingwoo.lua`（514,503 B）為真實混淆樣本，
  依本樹紅線**不進公開包**，未 vendor；該夾只另加 `SOURCE.txt`（共 28 檔）。
- **零第三方執行期依賴**：純 Python 標準函式庫。`luraph_decoder.py` 抽
  LPH blob 並 base85 解碼 → `proto_deserializer.py` 反序列化常數池／protos →
  `structure_cfg.py`／`batch_structure.py` 基本區塊、支配節點、節點分裂、
  goto／nested 結構化偽碼輸出，全程把輸入當資料讀、從不執行。
- **方法與安全邊界（如實）**：`tools/luraph_v143_static.py` 是我們自己寫的
  薄適配層，加 `PARTIALLY_RESOLVED`／`unproven_lift` 頭、拒空／同路徑／
  不存在輸入。自造最小合法 v14.3 合成殼（`tests/fixtures/v143_static/
  shell_143.lua`，81 B）實測：上游原版 `luraph_decoder`＋`batch_structure`
  產 111 B 結構化偽碼，Revelune 適配層產 518 B（含封頂頭），expr_coverage
  100%；`tests/test_luraph_v143_static.py` 35/35（含 3 項拆衛）。
  真實 v14.7+ 樣本（lur147/148/149/150/lur1442）兩邊皆 fail-closed 拒絕，
  如實不宣稱強度超越。opt-in：`detect` 留空、`enabled: false`、不進任何棒次列、
  不在 `--static-only`，只能 `--order luraph_v143_static,...` 手動點名，
  交付封頂 `PARTIALLY_RESOLVED`／`unproven_lift`。Apache-2.0 非 copyleft，
  無額外散播義務。


## 2026-12-26（p762）新增：Luraph v15-next 純靜態能力增量（選擇性 vendored）

- **授權**：MIT（`Copyright (c) 2026 caomod2077`），授權本文逐位元組隨附在
  `2-deobfuscators/LuraphV15NextStatic/LICENSE`（1,067 B，md5
  `4233f940f0218855e2c37b0b4127595c`）。MIT 要求保留授權
  本文與歸屬聲明，本樹零改動上游檔案。
- **來源**：使用者提供的 `lua-deobfuscator-bot (1).zip` →
  `lua-deobfuscator-bot/vendor/luraph-v15-next/`；上游 `MERGE_NOTES.md`
  記載 readable-fork SHA-256 `5a7162d3e110ed4d8748159df55d6f2221d680070ab3a8d30081347fc2137b0f`。
- **同源但不完全一樣（選擇性增量）**：Revelune 已 vendored 同家族的
  `LuraphV151Deobfuscator` / `LuraphV152Deobfuscator`；p762 逐檔 md5 比對
  證實 `luraph-v15-next` 雖同源但並非逐位元組一致，含 16 個既有樹無此檔的
  有效原始碼能力。本樹只收其中 6 個純 Python 標準函式庫零相依靜態檔：
  `core/binary_strings.py`（有界 `string.unpack` 解碼）、`core/dispatch.py`
  （純 opcode 測試特化＋活變數分析）、`core/capture_roots.py`、`core/process_limits.py`、
  `core/lift_quality.py`，以及 `TECHNICAL.md`／`MERGE_NOTES.md`, 加 `LICENSE`＋
  `SOURCE.txt` 共 9 檔，全部逐位元組一致（0 改動）。
- **排除（紅線）**：`golden/*.lua` 真實樣本、`bin/*.exe`、`runtime/host_bridge.hpp`、
  `runtime/lua_closure_hooks.inc`、`patch_lua_hooks.py`（native tracing／host
  執行引擎）、`__pycache__/*.pyc`，以及 bot 包所有無授權檔案，一概不 vendored。
- **方法與安全邊界（如實）**：`tools/luraph_v15_next_static.py` 是我們自己寫的
  薄適配層（純標準函式庫、零執行輸入），驅動 `binary_strings.unpack_values`
  對字面值 `string.unpack` 做有界解碼，並以 `dispatch.plan` 做靜態特化可行性
  探測（不重寫、不執行 handler）。合成夾具與 bot 原版離線 A/B 請見
  `p762_ab_evidence.json`（不進包）。opt-in：`detect` 留空、`enabled: false`、
  不進任何棒次列、不在 `--static-only`，只能 `--order luraph_v15_next_static,...`
  手動點名，交付封頂 `PARTIALLY_RESOLVED`／`unproven_lift`。MIT 非 copyleft，
  無額外散播義務。

## 2026-12-26（p762）新增：Centurion 靜態盤點器（clean-room 獨立重寫，無第三方授權）

- **授權**：本工具 `tools/centurion_static_inventory.py` 由 Revelune 獨立重寫，
  屬 AGPL-3.0-only；無授權 bot 包原始碼未逐位元組複製、未引入其 `vendor/luraph-multi`
  詞法器、未搬動態執行引擎。算法思路（SHA-256 去重、版本橫幅、詞法 marker 統計、
  可讀清單）吸收自方法，實作／命名／詞法器／護欄／報告格式全自撰。
- **安全邊界（如實）**：純標準函式庫、零執行輸入、zip 路徑越界與大小上限 fail-closed；
  輸出 `manifest.json`＋`listings/`（長字串縮短，非可執行原始碼）。自造合成夾具
  與 bot 原版 `centurion_static.py` 離線 A/B 語義一致（見 `p762_ab_evidence.json`，
  不進包）。opt-in、封頂 `PARTIALLY_RESOLVED`／`unproven_lift`。


## 2026-12-25（p763）新增：Luraph v15.1 original 靜態增量（選擇性 vendored）

- **授權**：MIT（`Copyright (c) 2026 caomod2077`），授權本文逐位元組隨附在
  `2-deobfuscators/LuraphV151OriginalStatic/LICENSE`（1,067 B，md5
  `4233f940f0218855e2c37b0b4127595c`）。MIT 要求保留授權本文與歸屬聲明，本樹零改動上游檔案。
- **來源**：使用者提供的 `lua-deobfuscator-bot (1).zip` →
  `lua-deobfuscator-bot/vendor/luraph-v15-1-original/`；上游
  `UPSTREAM_IMPORT.json` 記載 archive SHA-256
  `1727d3b2f72e3c6a2952ecda1171c0e7da6741f2f16b39aa1a5b2f17eb4b3fb2`。
- **同源但不完全一樣（選擇性增量）**：p762 逐檔 md5 比對（`p762_mit_diff.py`）
  證實 `luraph-v15-1-original` 與既有 `LuraphV151Deobfuscator` 同源但並非逐位元組
  一致，30 檔完全一致、15 檔同名不同、**恰好 3 檔 Revelune 無此檔**。本樹只收
  該 3 檔＋上游 `LICENSE`＋自撰 `SOURCE.txt` 共 5 檔，全部逐位元組一致（0 改動）：
  `UPSTREAM_IMPORT.json`（溯源清單）、`src/unwrap.js`（loadstring-logger dump
  靜態解包）、`test/run.js`（上游單元測試）。
- **排除（紅線）**：`golden/*.lua`、`bin/*.exe`、`runtime/*.luau`、
  `__pycache__/*.pyc` 及 bot 包所有無授權檔案，一概不 vendored。
- **方法與安全邊界（如實）**：`tools/loadstring_dump_unwrap.py` 是我們自己寫的
  clean-room 獨立重寫（純標準函式庫、零執行輸入），吸收 loadstring dump 靜態
  解包方法，實作／命名／詞法解碼器／護欄／報告格式全自撰；與 vendored MIT
  `src/unwrap.js` 在兩個合成夾具上離線 A/B 解碼位元組完全一致
  （`p763_ab_evidence.json`，不進包）。opt-in：`detect` 留空、`enabled: false`、
  不進任何棒次列、不在 `--static-only`，只能 `--order loadstring_dump_unwrap,...`
  手動點名，交付封頂 `PARTIALLY_RESOLVED`／`unproven_lift`。MIT 非 copyleft，
  無額外散播義務。


## 2026-12-25（p764）新增：luraph-multi v14 家族探測 clean-room 獨立重寫（無授權模仿）

- **授權狀態**：`lua-deobfuscator-bot (1).zip` 內 `vendor/luraph-multi/` 無整體
  LICENSE（無授權），本樹**不 vendored 任何檔案**，亦不逐位元組複製其原始碼。
- **方法與邊界（如實）**：`tools/luraph_v14_family_probe.py` 吸收「橫幅版本→
  14.7／14.8／14.9 發行家族比對」與「無橫幅 VM 物件表／init wrapper 形狀啟發式」
  兩類方法思路，實作／正規式／命名／護欄／報告格式全自撰，純 Python 標準函式庫、
  零執行輸入。橫幅掃描視窗共讀 `src/signatures.json` 的
  `node_pipeline.luraph_header_window`（單一來源，不回到字面 500）。
  14.8 與 14.9 無橫幅形狀相同、不可靜態區分時如實並列，`family` 留 None。
- **離線 A/B**：與 bot 原版 `version.py`＋三版本 `detect()` 在 8 個合成夾具上
  家族置信度逐值一致（`p764_ab_evidence.json`，只讀對照、不落地、不進包）。
- **opt-in**：`detect` 留空、`enabled: false`、不進任何棒次列、不在
  `--static-only`，只能 `--order luraph_v14_family_probe,...` 手動點名，
  交付封頂 `PARTIALLY_RESOLVED`／`unproven_lift`。


## 2026-12-25（p766）新增：LunauxDecompiler 純源碼收編（Apache-2.0）

- **來源與授權**：`6Vms_v1.zip` 內 `tools/lunaux-decompiler/` 的 `.git/config`
  指向 `boydev-1444/lunaux-decompiler`，`refs/heads/main` 釘選
  `ca0144491eafa906d75a2cc931ba7c25b47ca0f7`。逐位元組從同一 commit 的
  codeload HTTPS 下載（5,492,230 B，sha256
  `b280c382e881cdcfb636e48e2e27b5407dc1cd87e9f9fa3cb31bd32cb438b096`），
  根 `LICENSE` 為 Apache-2.0（11,356 B，md5 `2b42edef8fa55315f34f2370b4715ca9`），
  收編於 `decompiler-tools/2-deobfuscators/LunauxDecompiler/`（見該夾 `SOURCE.txt`）。
- **排除（如實）**：`installer.py`（聯網抓二進位）、`luna.pyd`（編譯核心、不在
  上游 commit、無法用 commit SHA 逐位元組釘選）、`Assets/`（大型媒體）、
  `.luauc/.idx/.pack/.rev`（位元組碼夾具）與 `.git/` 一律不收。
- **能力邊界**：本目錄只是 Apache-2.0 授權純文字源碼與上游自帶 `.luau` 測試夾具的
  逐位元組副本（51 檔），缺少 `luna.pyd` 故**不是可執行引擎**；不進 `tool_order`、
  不進 `--static-only`、不自動派工、不執行輸入、不上網，只作家族覆蓋與 prior art
  對照，無等價性證明。Apache-2.0 非 copyleft，需保留 LICENSE 與 NOTICE 歸屬。
- **其餘 6 支逐源核對結論（不收，詳 `p766_audit.json`）**：`77fuscatorDeobfuscator`
  （MIT `57042ff`）與本樹現有副本逐位元組相同、`luau-vmp-deobf`（MIT）本樹釘選
  `2ef18387` 反而比包內 `5313d531` 更新、`MoonsecDeobfuscator`（GPL-3.0）與
  `prometheus`（自訂 PROMETHEUS LICENSE）非 MIT/Apache 且無實質源碼增量、
  `the-big-unveilr-v1-main` 與 `zala-src-main` 無上游 URL／commit 可釘選。

## Lua 5.4.8 Windows x64 binaries (p773)

- `tools/lua54/lua54.exe`、`tools/lua54/lua54.dll`：LuaBinaries 官方預編譯
  （Lua.org 原始碼，MIT License，https://www.lua.org/license.html），
  來源見 `tools/lua54/README.txt`；供受控沙盒後備使用，不執行不明樣本。

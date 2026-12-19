# Revelune - One-Click Auto Launcher

這個新增入口不會刪除或覆寫原本的任何工具。原有的 `luraph_deob.bat`、`compatibility_check.bat`、`engines.json` 以及所有被融合進來的工具都保留原樣。

## 先看安全與結果狀態

**預設入口會執行你的腳本。** `START.bat`、桌面圖示、`auto-decompile.bat`、`one_click_luraph.bat` 與 `luraph_deob.bat` 預設會把輸入交給沙盒或會執行輸入的外部引擎；沙盒有資源上限，但不是檔案與網路隔離。請只用於你有權執行、來源可信的檔案。陌生檔請改用 `PUBLIC_MODE.bat`：純靜態、不複製到桌面、不下載工具。它需要系統 PATH 已有 Python；`START.bat` 的 `[8]` 只為當時視窗準備可攜環境，不會自動供另一個公開模式視窗使用。

視窗只有在代碼為 0 時才印 `[OK]`；非零會印 `[X]`。兩者都不代表完整還原。請開啟結果檔，看最前面的「完全還原／部分還原／未還原／僅行為追蹤」；部分還原不能當成完整程式。公開模式預設不複製到桌面，結果在 `output/`（或你指定的 `--out`），視窗結束時會嘗試開啟實際使用的結果資料夾。參數由 `public_mode.py` 以 argv list 派工，不經 cmd 重組，含 `&` 等字元的路徑不會被當成指令。

## 使用方法

### 方法 1：雙擊

雙擊：

`one_click_luraph.bat`

它會依序：

1. 確認 Node.js 18+。
2. 自動找 Python 3。
3. 綁定 ZIP 內已存在的 `bin\luau.exe`、`bin\luau-ast.exe`。
4. 掃描融合後的本地工具（`decompiler-tools\`），把**真的存在**的引擎啟用：
   Luraph v14/v15 fork、LuaObfuscator/Ferib、Prometheus v1、
   Unluau（Luau 位元組碼）、MoonSec V3（.NET 建置檔）。
5. 檢查 `provision.json` 裡需要的工具（unluac、LJD、Prometheus 相依），缺的先印
   清單，再從**該工具的官方來源**抓進 `decompiler-tools\_downloaded\`，抓完立刻
   綁進同一次還原。不想抓：加 `--no-provision`，或設 `DEOB_PROVISION=0`。
6. 在**暫存目錄**建立自動化引擎設定，不會修改原本的 `engines.json`。
7. 執行既有的 `compatibility_check.py`。
8. 把工作交給既有的 `deobx.js`，由原本的偵測器判斷輸入屬於哪一類。

想知道目前哪些工具就緒、哪些會自動抓，不必跑檔案也不會聯網：

```bash
node auto_tool_launcher.js --tools      # 每個工具 READY / MISSING / will fetch
node auto_tool_launcher.js --preflight  # 只做環境檢查
node auto_tool_launcher.js --provision  # 只做抓取這一步，抓完就結束
```

檔案類型不完全確定時，改用 `auto-decompile.bat`（拖放）或
`python auto-decompile.py <檔>`；它會先看 magic bytes 與混淆器簽名，
再決定要不要先叫位元組碼反編譯器。細節見 `README-INTEGRATED.md`。

**還原好的檔案會出現在哪裡**：`auto-decompile` 這條路（拖放或指令）除了把結果留在
專案的 `output\`，還會**複製兩份到你的桌面**：`<原檔名>_反混淆.lua`（還原結果，輸出前
會先做純空白重排，讀起來比較接近手寫原碼）與 `<原檔名>_原始混淆.lua`（你丟進來的混淆
檔本身，逐位元組相同、完全不改），方便你留一份原始檔對照。同名的時候不會覆蓋，兩份
會一起變成 `<原檔名> (2)_...`。只要還原檔就加 `--no-original`；不想要桌面複製檔就加
`--no-desktop`（或設 `DEOB_DESKTOP=0`），想換目的地用 `--desktop-dir <資料夾>`。
直接跑 `one_click_luraph.bat` / `deobx.js` 這條純主鏈路徑不會碰桌面，結果仍在
`deob_output\`。

**貼連結也能直接解**：把 `http(s)://` 網址當成輸入（`START.bat` 選單 `[7]`，或
`python auto-decompile.py "https://.../x.lua"`），會先抓到 `input_downloads\` 再走同一
條還原鏈，桌面照樣出現那兩份檔。抓的是**一般客戶端抓得到的直連**（GitHub raw、CDN 上
的 `.lua`、貼上去的 raw 檔）；網站若只讓指定執行器載入，正常下載就會回傳網頁，這時
工具會明確告訴你「抓不下來」並請你另存檔再拖進來，**不會**偽裝成執行器去繞過保護。

**被抓擋的時候會先告訴你為什麼**：除了 HTTP 狀態碼，還會列出 Content-Type、內容大小、
**開頭那一段實際字節**，以及從頁面文字判出的類別（登入頁／驗證頁／封鎖頁／一般網頁），
每個類別都會附上它Match到的線索字詞，方便你自己判斷是「這網址本來就要登入」、「網
站開著防機器人」還是「網址貼錯」。這些只是診斷，不會回過頭影響發出的請求。

**整個倉庫／倉庫資料夾一次抓**：`[7]` 也收 GitHub 的**倉庫首頁**
（`https://github.com/ OWNER/REPO`）或**資料夾頁**（`.../tree/main/Scripts`）。工具先向
GitHub 的公開 API 問這個分支裡有哪些 `.lua/.luau/.luac/.luauc/.ljbc`，再把清單印出來，逐檔用
**同樣的一般下載**抓進 `input_downloads\<owner>-<repo>\` 並依序還原，每個檔案都照舊在
桌面留兩份。倉庫太大而 GitHub 清單被截斷、或一次超過 50 個檔，都會明確說明並只處理前
面那些；私有倉庫就是 404/403 回報，**不會**想辦法繞。倉庫首頁以外的那些頁面
（`/blob/` 單一檔案）仍照單一連結處理，不會誤抓整個倉庫。

**要貼路徑，就按 `1` 再貼**。選單那格 `請輸入選單編號（要貼連結也可以）` 只收數字與連結
（路徑貼在那裡只會得到提示，不會開始跑）；按 `1` 之後的 `請給檔案或資料夾路徑` 才是要貼
檔案或資料夾路徑的地方。用
Windows「複製路徑」貼過來的話，前後會附帶引號（`"C:\...\message (6).lua"`），那樣的引號
會被自動剝掉，留著即可。最省事的做法還是直接把檔或資料夾**拖到桌面捷徑上**，完全不用打
路徑。

### 方法 1b：整個資料夾一起丟
把**資料夾**拖到 `auto-decompile.bat`／桌面捷徑上，或 `python auto-decompile.py <資料夾>`
（`START.bat` 選單 `[1]` 也可以直接打資料夾路徑）。它會遞迴找出裡面的
`.lua/.luau/.luac/.luauc/.ljbc/.bin/.txt`，一個一個走完整條還原鏈，**每個檔案都在桌面各留
`<檔名>_反混淆.lua` 與 `<檔名>_原始混淆.lua` 兩份**，最後列「完成 X/Y 個」，中途有檔
失敗也會繼續跑剩下的。

為了不自己咬自己，這些會被跳過：`output\`、`deob_output\`、`input_downloads\`、
`_downloaded\`、`decompiler-tools\`、`node_modules\`、`__pycache__`、`.` 開頭的資料夾，
以及已經是還原結果的 `*_反混淆.lua` / `*_原始混淆.lua`。一次最多 200 個檔（超過會說明
並只跑前 200 個，請分包）。**把工具自己的安裝資料夾丟進去會被直接拒絕**，否則它會把
ZIP 裡附的範例與工具原始碼當成要還原的腳本。

**`.ljbc` 與 luadejit 不是預設升級路徑**：拖放 `.ljbc` 仍走原本的 LuaJIT 預設棒次；
luadejit 只在明確點名時使用，而且會取代預設棒次。要靜態比較時可複製：

```bash
python auto-decompile.py "你的檔案.ljbc" --order luadejit,main_launcher --static-only --no-provision --no-desktop
```

純文字 `.ljbc` 不會被當成位元組碼，也不會呼叫 luadejit。一般使用者應先直接拖檔；
只有需要比較這台新讀者時才用上面的進階命令。

### 方法 1c：收件資料夾（丟進去就自己排檔）

`START.bat` 選單 **`[10]`**，或：

```bash
python auto-decompile.py --watch            # 用專案裡的 inbox\
python auto-decompile.py --watch D:\收件夾 --interval 5
python auto-decompile.py --watch D:\收件夾 --once   # 掃一次就結束（排程用）
```

它會盯著那個資料夾，新的腳本檔**寫完了**才處理（連續兩次尺寸相同才算好， browser 抓到
一半的檔不會被咬到），處理完照舊在桌面留兩份，然後把你的原件搬到該資料夾的
`processed\` 留底，所以同一檔不會重複跑。同一檔名被你改內容重存會再排一次。各工具的
中間產物集中在 `_working\`，整個刪掉沒關係。Ctrl+C 停止，不會動那個資料夾以外的東西。

### 方法 1c-2：有一種檔案要你自己點名才救得回來（作業碼被重排的 `.luac`）

有些保護器不加密內容，而是把 Lua 5.1 編譯檔的「作業碼編號」整套換掉，讓反編譯器把每一條指令
都讀成別的指令。這種檔今天的預設棒次**一份可讀源碼都交不出來**（它照舊幫你留一份原始檔並說明
沒有工具能還原）。這棵樹今天起多了一個能把它修回標準表的元件 `opsleuth`，但它**刻意不在預設
棒次裡**，要你自己點名：

```bash
python auto-decompile.py D:\同一專案的位元組碼資料夾 --order opsleuth,unluac_rs,main_launcher --static-only --no-provision
```

兩條規則都是量出來的，不是這支工具的性格：

- **要整批、放同一個資料夾。** 它要從「共用同一張表的幾個檔案」反推那張表。實測同一批 7 支一起
  解：38 欄全對、修好的檔案與原件逐位元組相同、隨後反編譯出的源碼與「直接讀沒打亂的原件」逐字
  相同。只拖 1 支時它只能推出 27 欄、其中 24 欄是對的（實測記錄 `scratch/p688_opsleuth_batch.log`），
  那種表修出來的檔案照樣過檢查、照樣被解成
  通順卻不是原腳本的文字，所以它**拒絕交檔**——連半成品都不留，並把「這批推出幾欄／這個方言總共
  幾欄」印給你看。遇到拒絕就把同專案的其他位元組碼放進同一個資料夾再拖一次。
- **只修 Lua 5.1，不修 LuaJIT。** LuaJIT 那一側實測會把 5 個作業碼接到別的指令上，同理直接拒絕。

這條明確靜態、禁止自動補件的整鏈全程離線、不執行你的檔案，也不自己增加任何語句。你看到的可讀源碼來自 `unluac_rs`；`main_launcher` 只做交付與狀態檢查。

### 方法 1d：反過來把腳本交給混淆器（選單 `[11]`）

`START.bat` 選單 **`[11]`**，或：

```bash
python auto-obfuscate.py --list                                  # 有哪些引擎、每級實測能還原到哪裡
python auto-obfuscate.py my.lua                                  # 預設 prometheus、強度 2
python auto-obfuscate.py D:\我的腳本 --engine hercules --level 3
python auto-obfuscate.py my.lua --engine hercules --preset virtual_machine
```

它把腳本**複製**到 `output\obfuscate\<時間戳>\` 再交給混淆器，你指定的檔案或資料夾只讀不改。
產物要過三道：Lua 5.1 解析得過、跑起來的 stdout 與原件**逐字相同**、然後立刻用本資料夾的
反混淆器回頭解一次並把還原檔**再跑一次**。三道全過才交付 `<檔名>_混淆.lua` 到桌面；
第二道不過就回報 `產物不合格`、不交付（舊版 Hercules 的 `balanced`／`heavy`／`maximum` 就是這樣被擋下的，
根因是它把 `\65`、`\x41` 這種跳脫剩下來的字元當成普通文字位移，已修，見 `THIRD_PARTY_LICENSES.md`）。
第三道只解一半時檔照樣交付，但最後一行的
`[實測] PARTIAL: …` 會說清楚差在哪，離開碼是 `3`。
第三道**不把我們自己寫的還原報告當成殼名**：還原檔開頭那幾行 `-- engine: …`、`-- 混淆器: …` 是我們的
工具自己加的註解，以前掃殘留簽名會掃到它們、於是永遠報 PARTIAL；保護器自己寫的 `-- Protection: X`
照樣認得出來，同樣的字出現在程式碼之後也照樣算。
缺環境的引擎（例如沒有 `dotnet` 時的 IronBrew2）在 `--list` 裡直接列 `缺: …`，不會假裝能跑。
2026-11-17 起 IronBrew2 那條棒次的第一棒 `ironbrew2_deob` 還需要 Java（它用自己隨附的 unluac.jar 讀回原始碼）；缺 Java 時那一步會直接提示走選單 `[8]`，並自動把這一檔交給後面的棒次，不會卡住也不會交半成品。

### 方法 3：從桌面使用（捷徑，不要複製 BAT）

`START.bat` 和 `auto-decompile.bat` 一定得和 `deob.js`、`engines.json`、
`decompiler-tools\` 在同一個資料夾，它們一律用 `%~dp0` 找自己旁邊的檔案；把 BAT
本身搬到桌面只會出現「找不到 auto-decompile.py」。要在桌面使用請建**捷徑**，最省事的
方式是跑 `START.bat` 選單 **`[9] Desktop shortcut`**（等同
`powershell -File tools\make-shortcut.ps1`）：它把整個資料夾用 `robocopy /E` 寫到
`%USERPROFILE%\Documents\LuaRestore\`（也就是你這台電腦的「文件\LuaRestore」，由指令碼在
執行期算出，只新增/覆蓋檔案，**不刪除**該資料夾裡原有的東西，
`__pycache__`、`output`、`deob_output`、`input_downloads` 一律排除），再於桌面建
`Revelune.lnk`，圖示用 `assets\icon.ico`，工作目錄指向安裝資料夾。
已存在又能用的安裝目錄不會被自動更新；選單 `[9]` 會明確問你是否更新，預設回答 `n`。回答 `y` 使用 `-Refresh`：先把舊版程式碼備份到 `Documents\LuaRestore\Deobfuscator-Luraph-V15-master-backup-<時間>`，再覆蓋更新；使用者的 `output`、`deob_output`、`inbox` 等結果不進備份，也不會被刪除。若不安裝更新，只重建捷徑加 `-NoCopy`；想先看會做什麼加 `-DryRun`。手動建也一樣可行（右鍵 BAT → 傳送到 → 桌面（建立捷徑）），拖到捷徑上的檔案同樣會傳給裡面的 BAT。

這支程式裝在 `%USERPROFILE%\Documents\LuaRestore\Deobfuscator-Luraph-V15-master\`，
桌面上只需要**一個**捷徑：

- `Revelune`（圖示是那隻黃色小狗，`assets\icon.ico`）— 雙擊 = 開選單
  （1 一鍵還原、2 工具、3 檢查、4 主鏈、5 抓工具、6 README、7 貼連結或倉庫批次抓、
  8 抓執行環境、9 建桌面捷徑＋安裝到 Documents\LuaRestore、10 收件資料夾自動排檔）；
  把**檔案或整個資料夾**拖到這個圖示上 = 直接跳 [1] 還原，跑完結果出現在桌面。
  拖進來的路徑一律當檔案或資料夾處理，不會再被誤判成選單選項；檔名有空白也正常。

（`auto-decompile.bat` 那個捷徑同樣可用，兩者走的是同一條派工鏈，只是少了選單。）

### 方法 2：拖曳

直接把 `.lua`、`.luau`、`.txt`、`.luac`、`.luauc` 或 `.bin` 拖到 `one_click_luraph.bat` 上。

### 重要

`START.bat` 一開會先檢查 **Node.js / Python / Java** 在不在（選單 `[8]` 隨時可再跑一次
同樣的檢查）。缺了才會問你要不要抓，點頭之後才從各專案**官方網站**抓最新可攜版 ZIP
（nodejs.org / python.org / Eclipse Adoptium）到 `%LOCALAPPDATA%\MeituanHappyDog\runtimes\`，
只在那個 DOS 視窗裡 temporarily 加進 PATH：**不跑安裝程式、不改系統 PATH、不寫註冊、
不動你原本已裝的環境**，整個資料夾刪掉就等於沒做過。你回答 `n` 就直接進選單，什麼都不動。

拿到 `-- 缺少讀者: …unluac…` 就是這一次視窗裡沒有 Java：選 `[8]` 抓完**別關那個視窗**（它只在
那個視窗生效），立刻在同一個視窗用 `[1]` 把你原本那支混淆檔再跑一次；視窗關掉就失效，要重新抓。
想知道這台現在跑得動哪些讀者，選 `[2]` 工具檢查。

工具本身（`unluac.jar`、LJD 這類）仍是另一回事：它只會
使用電腦已存在的環境，以及 ZIP 裡已經帶進來的工具；只有在「反編譯某個檔案真的需要
那個工具」時，才會從該工具的官方來源把**工具本身**（unluac.jar、LJD 這類）抓到
`decompiler-tools\_downloaded\`，抓之前先印清單，抓不到就跳過，絕不改動或取代你
原本那套検証過的工具。完全不抓請用 `--no-provision` 或 `DEOB_PROVISION=0`。

有些檔（例如整支塞在一行、先跑自己解碼迴圈的 XHider 輸出）在沙盒記錄到第一句
程式碼之前就卡住，90 秒到點被切掉。這種情況**不再空手結束**：會改用「不去執行它」的
靜態清理（把 `(2+519)` 那一類垃圾常數摺掉、重新排版），桌面照樣拿到
`<檔名>_反混淆.lua`，檔頭會明講「這支檔案完全沒有被去虛擬化，下面只有常數摺疊與
排版，混淆仍原封不動」，所以你不會把半成品誤當成還原成功。這種檔把秒數調大也不會
有輸出（沙盒自己的時間上限只在已經記錄到語句時才會動作），要手動改請用
`node deobx.js <檔> --timeout 300`。

## 原始入口仍可使用

如果你不想用一鍵入口，原本的 `luraph_deob.bat` 完整保留，可以照以前的方式繼續使用。

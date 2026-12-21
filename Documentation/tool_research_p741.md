# p741 工具與語料授權查證（2026-12-21）

本輪只做**唯讀查證**：GitHub API、raw 檔與 Hugging Face 資料集頁面；沒有 clone 任何候選工具進發布樹、
沒有執行任何不明腳本、沒有下載語料內容。結論分為「可出貨的事實」與「不可散布的原始碼／內容」兩類。

## 一、disrobe（`1-3-7/disrobe`）

- 查證時間：2026-12-21。HEAD `96197b022e3e38f7ac28a3a1a29a51ca5d23b6a4`（2026-11-23T22:29:27Z）。
- 授權原文：`main/LICENSE`，63,132 B，本機留存 `scratch/p741_disrobe_LICENSE.txt`，
  sha256 `b0cabb94c5352fdb44add04b9e172b66867a0033a1d95062f37ba73f9c417c90`。
- 授權名：`DISROBE SOURCE-AVAILABLE LICENSE Version 1.1`，
  SPDX 自報 `LicenseRef-Disrobe-Source-Available-1.1`。原文第一段即寫明
  「IT IS A PROPRIETARY, SOURCE-AVAILABLE LICENSE, NOT AN OPEN-SOURCE LICENSE」。
- 條文重點：公司／營利組織使用要另外付費；禁止 sell／resell／rent／sublicense／host／repost／
  redistribute／rebrand；除回饋上游外禁止 fork；禁止拿它建置競爭產品；使用要署名。
  本樹早在 2026-10-16 已因同一理由拒絕，2026-10-17 它又撤銷先前授予過的 ELv2 條文。
- README 的**宣稱**（不是實測）：Lua 5.1–5.4、LuaJIT 2.1、Luau、GLua；Lua 家族欄列 IronBrew2
  為 full，Prometheus／WeAreDevs／luaobfuscator.com／Hercules／MoonSec V1–V3／PSU／AztupBrew／
  Boronide／DarkSec／SLua 為 partial，Luraph 為 detect only；全目錄自報 169 families／15 ecosystems。
- **裁決**：能力確實是本樹缺的通用靜態拆殼器型，但授權不是可隨包散布的開源授權。
  不 vendored、不進 zip、不進 GitHub；只作為覆蓋矩陣的 prior art 與宣稱來源。
  本樹 `decompiler-tools/README.md` 早在 2026-10-16／10-17／12-03 逐輪記過同一拒因，本輪重讀原文結論相同。

## 二、Luactopus MCP Server（`Panda-Repositories/Luactopus-MCP-Server`）

- 查證時間：2026-12-21。HEAD `a164594997527f810a4fb36d29e2feabdbd004c9`
  （2026-11-29T11:33:28Z），6 stars，Python，最後 push 2026-11-29T11:33:33Z。
- README 留存 `scratch/p741_luactopus_README.md`，22,437 B，
  sha256 `0e2ff393f2b8ba6aee4a11824012c177c5f6781dc1af1da8f99c93a87435d407`。
- 授權：GitHub API 的 `license` 欄是 `null`；root contents 沒有 LICENSE／COPYING／NOTICE；
  遞迴 tree 共 1,064 個路徑，其中 10 個 LICENSE 都在 `Tools/` 底下的第三方子目錄
  （`clyde`、`luaobfuscator`、`luau_vmp`、`lucid`、`luraph15_node`、`moonveil`、`prometheus`
  等），**沒有整機專案授權**。README 也沒有授權、版權或再散布條款。
- README 的**宣稱**（不是實測）：25 個後端，包括 Prometheus／WeAreDevs、Clyde、Goofyscator V10／V11、
  LuaObfuscator、IronBrew 1／2／3、Luraph v11／v14.7／14.8／14.9／v15／v15.1、
  MoonVeil 1.4.x、通用 VM devirtualizer、多家族管線（MoonSec／Hercules／77fuscator／PSU…
  含 Luraph v11–v15.1）、Luau 行為追蹤與兩種 env logger。
- 它自己警告：動態後端**真的執行**受保護腳本；Roblox trace 會在使用者的遊戲工作階段執行；
  對不可信腳本建議關掉 `ALLOW_DYNAMIC_BACKENDS` 或開 Docker 無網路沙箱。
- **裁決**：沒有整機授權，不 vendored、不進 zip、不進 GitHub；也不在工具鏈中呼叫它。
  覆蓋矩陣的 Luactopus 欄只記 README 的後端 ID 與「宣稱」等級，邊界是每行都附得出出處，不是可重現測試。

## 三、Hugging Face `bartholomort/lua-obfuscator-corpus`

- 資料集頁與 API（2026-12-21）：`gated=auto`，標籤 `license:cc-by-sa-4.0`。
- 資料集自述：26,357 個 Lua／Luau 檔、17 個混淆器列、1,244 個未混淆基準；
  表內 25ms 693、77fuscator 885、AztupBrew 88、Boronide 4,512、Hercules 2,608、
  Ironbrew 1 56、Ironbrew 2 2,333、LuaObfuscator 3,053、Luraph 3,875、MoonSec 1,675、
  MoonVeil 488、Prometheus 4,277、PSU 372、Secrovia:ObscuraLua 70、Synapse Xen 88、
  Unobfuscated 1,244、wYnFuscate 40（17 列含 Unobfuscated 那列）。
- 授權：CC BY-SA 4.0；任何使用要署名、給授權連結、標示變更；衍生作品同授權；僅供研究。
- 未混淆基準是 decompiled Roblox scripts，權利來源沒有在資料集頁交代清楚。
- **裁決**：不下載、不散布資料內容、不把任何真實樣本放進公開包；本輪只引用公開頁面的**數字**，
  不宣稱量過它的偵測準確率或還原分布。日後若要做量測，先取得授權與可追溯授權來源。

## 四、與既有封存訓練的關係

這三項都不是本輪新增的可出貨工具。本輪真正新增的是**可驗證的覆蓋矩陣**
（`Documentation/coverage_matrix.md`）與本查證檔；兩者都是我們自己寫的文件，
只引用上游公開頁面的宣稱與本樹可執行的測試／指令，不帶任何上游原始碼或語料內容。

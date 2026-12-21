# p739 工具調研 — Luraph v15.1/.2 與 MoonVeil 新版「強工具」

日期：2026-12-21。方法：GitHub 倉庫搜尋 + 逐源讀 raw LICENSE/COPYING/README/檔案頭 + 與本樹
`decompiler-tools/2-deobfuscators/*/SOURCE.txt` 比對。鐵律：公開可得 ≠ 可再散布；
無授權、自認未完成、或會抓取真線上服務的，一律不進公開包。

## 一、Luraph v15.1 / v15.2 候選

| 候選 | 結果 | 證據 |
|---|---|---|
| `ServerDeadd/Luraph-v15.1-Deobfuscator` | **已在包內** | 檔案大小逐項等於 `LuraphV151Deobfuscator`（README 10759、LICENSE 1067、build_luau.py 12694、deob.js 8778）；其 SOURCE.txt 記的上游正是它 |
| `yooohubyooodev-serverscript/Luraph-v15.2-Deobfuscator` | **已在包內** | 等同 `LuraphV152Deobfuscator`（README 18231、deob.js 16779、luaclean.py 13084）；SOURCE.txt 上游即它 |
| `larpcorrupt/luraph-v15-v14.x-deobfuscator` | **已在包內** | 等同 `luraph-v14x-v15-deobfuscator`（interp.py 26840、lifter.py 22000、SON.LUA 170950 逐位元組） |
| `zxcintelXdjpiska/Luraph-Deobfuscator-15.1-15.2` | **排除：無授權＋自相矛盾** | 根目錄無 LICENSE/COPYING（只有 DONATE.txt）；README 宣稱「15.1/15.2 完整去虛擬化」，但 HANDOFF.md 原文「Полная девиртуализация по-прежнему не завершена」（完整去虛擬化仍未完成） |
| `QuantumXternal/FlowAuth-Deobfuscator` | **排除：無授權＋抓真線上服務** | 無 LICENSE；工具抓取 flowauth.net 的 loader/challenge/payload 並追蹤 713,630 B 真實 payload，無法離線通用 |
| `windaswitness/narsil` | **已在包內** | `NarsilLuraphRecovery/SOURCE.txt` 記上游即它 |

**結論**：GitHub 上「能解 v15.1/.2」的公開 repo 幾乎都是同一份源碼的反覆張貼，本樹已全部收錄。
沒有找到「新的、授權明確、且能力更強」的第四個 Luraph v15.1/.2 引擎。

## 二、MoonVeil 新版候選

| 候選 | 結果 | 證據 |
|---|---|---|
| `axom0022/moonveil-deobfuscator-byaxom`（描述寫 all versions 1.4.5/2.0.12-beta/2.0.26） | **已在包內** | `AxomMoonveilDeobfuscator/SOURCE.txt` 上游即它 |
| `Nonition/MoonveilDeobfuscator`（含 moonveil-2.1.0/） | **已在包內** | README 8318、LICENSE 1331、MANIFEST 5180 逐項等於 `MoonveilProfileToolkit`；SOURCE.txt 上游即它 |
| `edwindev-spec/MoonVeil` | **已在包內** | `MoonVeilDeobfuscator/SOURCE.txt` 上游即它 |
| `prostone4/Moonveil-1.4.5-Deobfuscator`（C#，MIT，LeakD） | **唯一真新工具，但只到 1.4.5** | LICENSE 1062 = MIT Copyright 2026 LeakD；有 Bytecode/Decode/Eval/Flow/Passes/Vm/Verify 模組；**不是新版 2.x** |
| `binxgtl/luau-vmp-deobf` | **已在包內** | `luau-vmp-deobf`，支援 MoonVeil 1.4.5 / Luraph 14.7 |

**結論**：MoonVeil 2.x 唯一授權明確的「profile toolkit」已收錄；新找到的 C# 工具只到 1.4.5，
不是新版。真正能解 2.0.26 的公開工具在調研範圍內沒有「新的第四個」。

## 三、這對「找 4 個新工具」的意義

使用者要求「Luraph v15.1/.2 兩個 + MoonVeil 新版兩個，能力要強」。如實回報：
- **4 個位置有 3 個已被現有包覆蓋**（v15.1、v15.2、MoonVeil 2.x profile + axom）。
- 第 4 個真正新的只有 prostone4 的 C# 1.4.5（舊版，非新版；能力是完整模組化而非新覆蓋）。
- 其餘候選要嘛無授權、要嘛自認未完成、要嘛抓取真線上服務，按鐵律不能進公開包。

**不做的選項**（會是假進步）：把已 vendored 工具換個名字再報一次「新工具」；
把無授權/zxcintel 那類塞進 zip；把「公開可得」當成授權。

## 四、可行且真實的下一步（待使用者選）

1. **如實路線**：本輪只收 prostone4 C# 1.4.5（MIT，真新），其餘 3 格如實標「已覆蓋/無合格新工具」；
   再把力氣放在「解碼表擴充」（見下）與一個新工具，走完整發布。
2. **重定義路線**：把「找 4 個工具」改成「把現有 4 個工具能力做實測對打提升」——
   用真語料量 v15.1/v15.2/MoonVeil 2.x 各自的可讀位元組，找出弱的那一台並改進。
3. **只做解碼表＋新工具路線**：不硬湊工具數，專注解碼表覆蓋更多變種 + 一個新工具 + 完整發布。

## 五、解碼表擴充（使用者明確要求，可真做）

「有些變種沒見過很難處理」是可落地的能力：從凍結語料與真實殼抽更多解碼表
（常數密文表、S-box、opcode 區間、selector 形狀），做成靜態查表工具，
遇到沒見過的變種先比對表、比不出來如實回「未收錄」而不是亂猜。
這條不碰授權、不碰樣本散布，且能進 GitHub/zip 才算產品提升。

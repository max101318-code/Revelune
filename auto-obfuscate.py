#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Revelune 混淆器 - 上游混淆器的單一入口 (auto-obfuscate.py).

用法:
  python auto-obfuscate.py <檔案|資料夾> [--engine 名稱]    # --list 列出現有的引擎與等級
                           [--level 1|2|3|4] [--preset 名稱]
                           [--out DIR] [--no-desktop] [--no-roundtrip] [--list]

這個腳本只做三件事, 而且都不動到使用者的檔案:

  1. 把輸入**複製**到 output/obfuscate/<時間戳>/ 再用副本跑混淆器;
     使用者拖進來的原檔永遠只讀, 也絕不覆寫。
  2. 檢查產物真的能解析 (bundled luac -p), 解析不過就回報失敗、不放桌面。
  3. 預設立刻用同資料夾的反混淆器回頭解一次 (round trip),
     並按同一份 src/signatures.json 判定 FULL / PARTIAL / UNRESOLVED。
     這是「我方的反編譯能不能解我方的混淆」的實測, 不是保證。

桌面交付: <原檔名>_混淆.lua (不覆寫已存在的名稱, 自動補 (2))。
離開碼: 0 成功; 1 失敗; 2 用法或輸入不對; 3 混淆成功但只部分還原。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

BASE = Path(__file__).resolve().parent
TOOLS = BASE / "decompiler-tools"
OBF = TOOLS / "3-obfuscators"
DEOB = TOOLS / "2-deobfuscators"
DISPATCHER = BASE / "auto-decompile.py"
DESKTOP_SUFFIX = "_混淆.lua"

PY = sys.executable or "python"


def bundled(*parts: str) -> Path:
    return OBF.joinpath(*parts)


def tool_path(*parts: str) -> Path:
    return TOOLS.joinpath(*parts)


def exists(p: Path) -> bool:
    return p.is_file() or p.is_dir()


# ── interpreters shipped inside the bundle ────────────────────────────────────
LUA51 = bundled("Prometheus", "bin", "lua.exe")
LUAC51 = bundled("Prometheus", "bin", "luac.exe")
LUA54 = bundled("Hercules", "bin", "lua5.4.exe")
LUAC54 = bundled("Hercules", "bin", "luac5.4.exe")
IB2_DLL = bundled("IronBrew2", "bin", "Release", "net8.0", "IronBrew2 CLI.dll")
BILL_CLI = bundled("LUA-Obfuscator", "cli.mjs")
PROMETHEUS_CLI = bundled("Prometheus", "src", "cli.lua")
# level 4's step list, kept outside the vendored folder so --provision cannot revert it
PROMETHEUS_L4_CONFIG = BASE / "config" / "prometheus-strong-stable.lua"
HERCULES_CLI = bundled("Hercules", "src", "hercules.lua")
ZERO_OFFLINE_CLI = bundled("ZERO-Offline", "driver.js")
OBSCURA_CLI = bundled("Obscura", "driver.py")
CLYDE_CLI = bundled("Clyde", "dist", "cli", "obfuscate.js")
CLYDE_REGVM_CLI = bundled("Clyde", "dist", "cli", "reg-vm-obfuscate.js")
# LuaXen's upstream src is already vendored at 1-bytecode-decompilers/LuaXen; the only thing
# added here is the CLI wrapper (see decompiler-tools/3-obfuscators/LuaXen/SOURCE.txt).
LUAXEN_CLI = bundled("LuaXen", "luaxen_cli.lua")
# the offline engine writes Luau-targeted code; this is the runner its artifacts are meant for
LUAU = BASE / "bin" / "luau.exe"
V2_DEOBF = tool_path("2-deobfuscators", "Prometheus-DeobfuscatorV2", "src", "deob", "cli.lua")


# ── engine table ──────────────────────────────────────────────────────────────
# `levels` maps the one knob the user gets onto that tool's own preset names.
# `restores` is what this folder's deobfuscators were measured to lift back out
# of that level, so the menu can say it before running instead of after.
ENGINES: list[dict] = [
    {
        "key": "prometheus",
        "label": "Prometheus (wcrddn/Prometheus, Lua 5.1)",
        "cli": PROMETHEUS_CLI,
        "interpreter": LUA51,
        "levels": {1: "Minify", 2: "Weak", 3: "Medium", 4: "Strong"},
        "presets": ("Minify", "Weak", "Vmify", "Medium", "Strong"),
        "restores": {
            1: "FULL (2026-10-06 實測: Minify 只改排版, 44 bytes stdout 與原件逐字相同, 候選 rt_in_prometheus_v2.lua)",
            2: "FULL (同日同一樣本逐字相同; 這級以前誤報 PARTIAL - 評定讀到我們自己寫在還原檔開頭的標頭行, 2026-10-06 修掉)",
            3: "PARTIAL (2026-10-07 重測同一樣本: 混淆檔 [同價] 63 bytes stdout 逐字相同、簽名也清掉了, "
               "但 3 份還原候選跑起來都印不出東西 - Medium 的 Vmify 把整個程式包進 VM, prometheus_v2 那份"
               "一跑就 'Tamper Detected!', 我們那兩份連 print 都不在檔裡(都在執行期才解密的字串池), "
               "而常數陣預設 Rotate=true 會在載入時重排, 靜態那層照規則不碰它)",
            4: "PARTIAL (2026-10-07 重測: 這級的產物以前連自己都跑不起來 - 上游 Strong 設了 "
               "NumbersToExpressions NumberRepresentationMutation=true, 載入即 'attempt to perform arithmetic "
               "on local t (a boolean value)', [同價] 那行會直接報「檔在同一個執行器下跑不起來」; 現在第 4 級"
               "改跑本資料夾的 config/prometheus-strong-stable.lua(與上游 Strong 逐步驟相同, 只拿掉那個設定), "
               "[同價] 已逐字相同、31,503 bytes。還原那側同 3。要上游原封不動的 Strong 就加 --preset Strong)",
        },
        "marker": "Prometheus",
        "note": ("Prometheus 自己不會在檔頭寫名字, 所以我們替它加一行辨識記號; 別家用同一家混淆器產的檔如果沒有這行, 就走行為/結構偵測那條路。"),
    },
    {
        "key": "ironbrew2",
        "label": "IronBrew2 (DefCon42/IronBrew2, .NET 8)",
        "cli": IB2_DLL,
        "interpreter": None,
        "levels": {1: "default", 2: "default", 3: "default", 4: "default"},
        "presets": ("default",),
        "restores": {
            1: "PARTIAL 以上 (看樣本; 2026-10-06 用同一份 default 實測: 44-byte ASCII 樣本 FULL - 10 bytes stdout 逐字相同、"
               "還原檔再跑一次輸出一致; 較大的腳本 PARTIAL - 行為追蹤停在載體第 37 行 invalid 'for' limit "
               "(number expected, got userdata), 還原檔只剩 bit.bxor(...) 那類追蹤行、在沙盒跑不起來)",
            2: "PARTIAL 以上 (同 1 - 這個引擎沒有等級可調, 1..4 跑的都是同一份 ObfuscationSettings)",
            3: "PARTIAL 以上 (同 1 - 等級不影響結果, 差的是樣本大小不是強度)",
            4: "PARTIAL 以上 (同 1)",
        },
        "marker": None,   # IronBrew2 自己會寫 --[[IronBrew:tm: obfuscation; Version 2.7.0, 簽名認得它
        "note": ("只有一份 ObfuscationSettings, 沒有等級可挑; 需要 dotnet 8。"
                 "另外 2026-10-06 實測: 樣本裡有非 ASCII 字串（日本語）時, 它把 UTF-8 逐字元重新編成 Latin-1 "
                 "（那行 56 bytes 變 65 bytes）, 所以 [同價] 閘門會直接判「跑起來跟原件不同」、RC=1 不交付 - "
                 "這是上游的行為, 我們只把它講出來, 沒有放水讓它過。"
                 "2026-10-06 另: 使用者另外給的 ib2bot 附件（把腳本 POST 到 oracle.mshq.dev 的那種）沒有融合進來, "
                 "理由是它找不到授權、而且自帶別人的 token 與 20 MB 使用者 db; 它附的 "
                 "LuaAnalysis.Ironbrew2.exe 在這台對一般 Lua 5.1 位元組碼直接拋 Could not locate interpreter opcode "
                 "switch block。本資料夾自己的鏈已能量到上面寫的程度, 不需要那支。"),
    },
    {
        "key": "hercules",
        "label": "Hercules (hercules-obfuscator, Lua 5.4)",
        "cli": HERCULES_CLI,
        "interpreter": LUA54,
        "levels": {1: "light", 2: "balanced", 3: "heavy", 4: "maximum"},
        "presets": ("light", "balanced", "heavy", "maximum", "virtual_machine"),
        "restores": {
            1: "PARTIAL (2026-10-06 那時這欄寫 FULL, 依據是還原後 44 bytes stdout 與原件逐字相同; "
               "2026-10-16 起重測同一條鏈: 交回的檔案是主管線 behavioral trace 那條路的產物, "
               "它自己的檔頭寫著 PARTIALLY_RESOLVED, 所以判詞改成 PARTIAL。混淆檔本身 [同價] 仍逐字相同)",
            2: "PARTIAL (同日重測: 同 1 - 這級起才有字串 Caesar 編碼, 含 \\65/\\x41/\\u{} 的多字元跳脫"
               "現在原樣保留, 那些修正都還在; 改的是判詞讀了交付檔自己的狀態檔頭)",
            3: "PARTIAL (同日: 混淆檔本身 [同價] 逐字相同, 內建 HerculesDeobfuscator 也把簽名清掉了, 但還原檔 stdout 是空的)",
            4: "PARTIAL (同日: 還原檔在沙盒跑不起來 - rt_in_hercules_deobf.lua:293 unexpected symbol near '0'; "
               "即最大值那級把字串拆成運算式後, 我方還原層吐出的原始碼不是合法 Lua)",
        },
        "marker": "Hercules",
        "note": ("Hercules 用到 goto/::label::, 需要 Lua >= 5.2, 所以隨附 Lua 5.4。"
                 "2026-10-06 修掉兩支上游模組對跳脫字元的處理: StringToExpressions 的雙重轉義與 "
                 "\\ddd/\\xHH/\\u{}/\\z 讀法, 以及 string_encoder 的 Caesar 會連跳脫剩下的字元一起位移。"
                 "heavy/maximum 從「跑起來跟原件不同、被 [同價] 擋下(RC=1 不交付)」變成能交付; "
                 "改的只是「有風險的字串寫法原樣保留」, 一般字串照舊編碼。"),
        "writes_next_to_input": True,
    },
    {
        "key": "bill",
        "label": "LUA-Obfuscator (Bills/OpenLuaObfuscator, node)",
        "cli": BILL_CLI,
        "interpreter": None,
        "levels": {1: "minify", 2: "minify-cf", 3: "minify-cf", 4: "minify-cf"},
        "presets": ("minify", "minify-cf"),
        "restores": {
            1: "PARTIAL (2026-10-16 重測: minify 只改排版, 交付的混淆檔 [同價] 8 bytes stdout 逐字相同; "
               "但 round trip 交回的是主管線的行為追蹤, 那檔開頭自報 PARTIALLY_RESOLVED, 所以判詞是 "
               "PARTIAL。2026-10-06 這欄寫的是 FULL, 那時候評定只看 stdout; 看檔頭是這輪才補上的)",
            2: "PARTIAL (同日同一樣本: 控制流平坦化由內建的狀態機還原層處理掉, 混淆檔 [同價] 逐字相同、RC=0; "
               "這級以前報 PARTIAL 是評定讀到我們自己寫的還原標頭, 2026-10-06 修掉; 現在這行的 PARTIAL 是另一件事 "
               "- 交回的還原檔自己寫著部分還原)",
            3: "PARTIAL (同 2 - 3/4 對應同一個 minify-cf 組合)",
            4: "PARTIAL (同 2)",
        },
        "marker": "LuaObfuscator",
        "note": ("上游只有網頁版, 且 encodeStrings/encodeNumbers/mangleNames 實測會把"
                 "原件跑壞 (escape 被當成兩個字元、table.concat 一併改名), 所以這裡不開放這三個開關。"),
    },
    {
        "key": "zero_offline",
        "label": "ZERO Obfuscator 離線版 v2.21 (offline/, node)",
        "cli": ZERO_OFFLINE_CLI,
        "interpreter": None,
        "artifact_runner": LUAU,
        "levels": {1: "light", 2: "weak", 3: "ours", 4: "prom-vm"},
        "presets": ("light", "weak", "ours", "prom", "prom-vm"),
        "restores": {
            1: "PARTIAL (2026-10-07 實測: light 只做單行化＋局部改名＋輕量 CFF, 63 bytes stdout 與原件逐字相同, RC=0; "
               "2026-10-16 同一條鏈重測: 交回的還原檔自報部分還原（它是主管線的行為追蹤）, 判詞因此從 FULL 改成 "
               "PARTIAL。混淆檔本身 [同價] 仍逐字相同)",
            2: ("PARTIAL (同日實測: [同價] 逐字相同, 但 [實測] 報「還原後仍帶有 zero_obf」——peel 出來的檔案"
                "還留著它自己的保護開頭與執行期外殼; 已上線的 ZERO 靜態解碼層就是這級的上限)"),
            3: ("PARTIAL (同日實測: 去虛擬化走到「行為追蹤」, 追蹤裡多了原件沒寫過的一行 "
                "Instance.new(\"Part\") ——那是它注入的垃圾碼, 沙盒沒有 Roblox API 所以在那行掛掉; "
                "不過程式主體在還原文裡逐字可見)"),
            4: ("PARTIAL (同 3, 加疊 Prometheus 層; 實測掛在 rt_in.out.lua:8 的同一個 "
                "attempt to index nil with 'new', 主體仍逐字還原)"),
        },
        "marker": None,   # 它自己在開頭就寫了 "-- This file was protected using ZERO Obfuscator v2.21"
        "note": ("這台是使用者自己的離線版 ZERO（附件只有 build 好的 bundle 與網頁版, 沒有引擎原始碼, "
                 "所以隨附的是 obfuscator.bundle.js ＋ 我們寫的 CLI driver.js; 要重建 bundle 需要它自己的 "
                 "obfuscator/ 原始碼與 esbuild, 那些不在附件裡）。3、4 級保留了它預設開啟的 "
                 "envLock/sandboxDetect/blobFold: 實測那兩級產物在 Lua 5.1 直譯器下會進入它設計好的 "
                 "__die() 死迴圈（它自己的註解寫的, 我們照抄）, 所以 [同價] 那欄用 bin/luau.exe 當執行器; "
                 "1、2 級把這些鎖關掉, Lua 5.1 也跑得動。"),
    },
    {
        "key": "obscura",
        "label": "Obscura (vo3pal/obscura, Python, Luau)",
        "cli": OBSCURA_CLI,
        "interpreter": None,
        "artifact_runner": LUAU,
        "levels": {1: "minimal", 2: "lightweight", 3: "standard", 4: "maximum"},
        "presets": ("minimal", "lightweight", "standard", "maximum"),
        "restores": {
            1: ("PARTIAL (2026-10-09 實測: 119 bytes 探針樣本走完三道閘門, [同價] 25 bytes stdout 逐字相同; "
                "餵回反編譯那側只被簽名表認出 obscura, 交回的是原檔本身＋UNRESOLVED 檔頭 - "
                "本資料夾沒有剝得動這一殼的引擎, 見下方註記)"),
            2: ("PARTIAL (同日實測: 同一樣本 [同價] 25 bytes stdout 逐字相同; round trip 結果同 1 級)"),
            3: ("PARTIAL (同日實測: 同一樣本 [同價] 25 bytes stdout 逐字相同; "
                "這一級另加控制流平坦化＋不透明謂詞＋死碼, 仍沒有引擎剝得動)"),
            4: ("PARTIAL (同日實測: [同價] 那行報「檔在同一個執行器下跑不起來」——"
                "它在第 4 行插了 Roblox 專屬的反監視前奏 (typeof/game/game:GetService(\"RunService\")), "
                "離開 Roblox 就 error(\"\"), 這一級的輸出對照因此做不了; 解析閘門仍過, 檔案照交付)"),
        },
        "marker": None,   # 它自己在開頭就寫了 "-- Obscura [16 位 hex]", 簽名表認這一行
        "note": ("第六台, 2026-10-09 才放進來。上游唯一的入口是 `click` 命令列 (click 沒安裝), "
                 "所以這邊由我們自己寫的 driver.py, 直接呼叫 Obfuscator(config).obfuscate()。"
                 "四級的差疊是上游自己的設定檔: 1 minimal = 改名＋字串加密＋數字運算式, "
                 "2 lightweight = 改名＋字串加密 (不做數字), 3 standard = 再加控制流平坦化＋不透明謂詞＋死碼, "
                 "4 maximum = 再加陣元間接取用＋anti-tamper (也就是上一欄那個 Roblox 前奏)。"
                 "上游還有第五級 paranoid, 真的把主體塞進它自己的 register VM - 這裡沒有開放: "
                 "它的產物沒經過我們的解析與同價閘門, 選單只列實際跑過的等級。"
                 "四級都拆不動: Obscura 動的是 Luau 原始碼層, 本資料夾的引擎表裡沒有任何一支認得它的 VM, "
                 "所以 [實測] 一律 PARTIAL、交付的還是混淆檔本身 - 這是老實寫出的上限, 不是壞了。"
                 "上面幾欄只報可重現的數字: 產物位元組數每輪都不同 (改名與金鑰是隨機的, 同一支 119 bytes "
                 "樣本同日兩輪的 1 級分別是 2,081 與 2,047 bytes), 所以判詞與 [同價] 的 stdout 位元組數才是這裡的證據。"),
    },
    {
        "key": "clyde",
        "label": "Clyde (sfr-development/Lua-Obfuscator-Clyde-Protection, node, 兩台 VM: stack 與 register)",
        "cli": CLYDE_CLI,
        "interpreter": None,
        "artifact_runner": LUAU,
        "levels": {1: "plain", 2: "strings", 3: "stack-vm", 4: "reg-vm"},
        "presets": ("plain", "strings", "stack-vm", "reg-vm"),
        "restores": {
            1: ("FULL (2026-10-16 實測: 直出只做排版與不改名, 415 bytes 的產物沒有檔頭, 簽名表回報"
                "「未辨識」; 主管線原樣重排交回 746 bytes、前後 128 個 token 逐個比對過完全相同, "
                "[同價] 35 bytes stdout 與原件逐字相同。這一級本來就沒有殼可拆, FULL 是「沒東西要還」)"),
            2: ("FULL (同日實測: 這一級疊它自己的字串池, 也沒有檔頭, 637 bytes → 「未辨識」; 主管線"
                "交回 1,062 bytes、260 個 token 逐個比對過相同, 所以檔裡那段池並沒有被拆開, 這級的 "
                "FULL 同 1 級一樣是「沒東西要還」不是「拆開了」; [同價] 同一個 35 bytes stdout 逐字相同。"
                "它的解密器寫 bit32, Lua 5.1 跑不動, 所以 [同價] 用 bin/luau.exe)"),
            3: ("FULL (同日實測: stack VM 的產物約 20,854–21,407 bytes, 檔頭讓簽名表認成 clyde; "
                "隨附的 ClydeDeobfuscator 六輪全部拆動 6/6, 每次都交回同一份 684 bytes / 34 行可讀原始碼, "
                "在 bin/luau.exe 下跑起來與原件逐字相同、且拆完再偵測回報「未辨識」(殼清乾淨了) — "
                "兩個函式、兩個迴圈、setmetatable 的 __index 代理與最後那行 print 都回來了; "
                "走完整條鏈 (含排版與標頭) 那一份是 1,112 bytes / 36 行)"),
            4: ("FULL 29/31 (同日實測 31 支 register VM 產物 (31,541–33,917 bytes): 29 支交給 "
                "ClydeDeobfuscator 拆開, 交回 18,342–20,238 bytes, 有記行數的那 6 支是 137–177 行; "
                "跑起來 35 bytes stdout 與原件逐字相同、拆完再偵測也是「未辨識」; 2 支它自己拒絕 "
                "(rc=1, \"Static string-decode got 0 strings\"), "
                "那一輪主管線退回普通排版、[實測] 報 PARTIAL「還原後仍帶有 clyde」, 檔照交付。"
                "走完整條鏈這一級跑了 9 輪, 8 輪拿到 FULL、1 輪就是上面那個被拒絕的情形。它改名與金鑰"
                "每輪隨機, 所以判詞會一輪一輪跳, 不是鏈壞了。拆開的那份是重組後的 handler 表與載入器, "
                "不是原檔的可讀形態)"),
        },
        "marker": None,   # 3、4 級的產物自己在開頭寫 ASCII 檔頭與 clydeprotectionde.cloud, 簽名表認這兩樣
        "note": ("第七台, 2026-10-16 才放進來, MIT。上游是 TypeScript, 隨附的是本機用 tsc 5.9.3 編好的 "
                 "dist/ (26 支 .js, 623,575 bytes), 上游 36 檔逐位元組帶過來、一個字都沒改; "
                 "src/server.ts 那台 Express 網頁前端沒有編進 dist, 因為 CLI 不需要它、我們也不附 "
                 "express。四級對應上游自己的開關: 1 直出(不改名)、2 加字串池、3 stack VM、4 register VM "
                 "(它自己的第二個入口 dist/cli/reg-vm-obfuscate.js, 不是同一個入口的旗標)。"
                 "刻意不開放 `--vm --max`: 同日實測它那支 145,818 bytes 的產物在 bin/luau.exe 下跑不起來"
                 "(attempt to modify a readonly table), [同價] 閘門會拒絕交付, 所以選單不列。"
                 "1、2 級沒有檔頭可認, 所以那兩級的產物走「未辨識」那條路——這不是壞了, 是產生器在那些"
                 "等級確實不寫自己的名字; 3、4 級的產物才真的交給隨附的 ClydeDeobfuscator 拆。"
                 "產物位元組數每輪都不同 (改名與金鑰是隨機的, 同一支 20 行探針程式的 3 級六輪是 "
                 "20,854 到 21,407 bytes), 所以上面報的是範圍與比例, 判詞和 [同價] 的 stdout 位元組數"
                 "才是這裡的證據。探針是同一支 20 行的程式, 全部四級都在它上面量過。"),
    },
    {
        "key": "luaxen",
        "label": "LuaXen (bytexenon/LuaXen, 純 Lua 5.1 AST 混淆器)",
        "cli": LUAXEN_CLI,
        "interpreter": LUA51,
        "levels": {1: "ast", 2: "ast", 3: "ast", 4: "ast"},
        "presets": ("ast",),
        "restores": {
            1: ("PARTIAL (2026-10-17 實測: 7 行探針樣本, 混淆產物 1,857 bytes、加辨識行後 2,066 bytes, "
                "[檢查] 過 Lua 5.1 解析、[同價] 16 bytes stdout 與原件逐字相同; 餵回 [12] 反混淆那側, "
                "luaxen 那條路由先走我們自己的靜態折疊 src/luaxen.js (同一天接上: 把 __add/__mul/__concat "
                "那一型一次性 metatable 代理就地改寫成它們算出的字面值, 只用檔案裡已有的數字做算術, 不執行輸入), "
                "再接通用 main_launcher 重排; 那一跑量到 1,864 bytes 進、1,383 bytes 交付、4 個數字代理加 2 個"
                "字串代理折平、refused 0, 而控制流平坦化的 state-machine 迴圈整個還在, 所以 [實測] 報 "
                "PARTIAL「還原後仍帶有 luaxen」(RC=3, 檔照交付)。認的是那個迴圈的形狀, 不是我們加的辨識行 "
                "——同一天測出: 只靠 stdout 逐字相同就報 FULL 會把還帶著殼的檔說成還原好了, 現在四級都會走到這句)。"
                "這是老實寫出的上限, 不是鏈壞了)"),
            2: "PARTIAL (同 1 - 四級跑的是同一份 ASTObfuscator, 判詞與閘門結果一致)",
            3: "PARTIAL (同 1)",
            4: "PARTIAL (同 1 - 2026-10-17 四級都實測 [實測] PARTIAL、rc=3)",
        },
        "marker": "LuaXen",
        "note": ("第八台, 2026-10-17 才放進來, MIT (Copyright (c) 2024 Bytexenuwu), commit a6e66ac7。"
                 "上游是純 Lua 的編譯/混淆/最小化工具組, 隨附的 src 早就逐位元組在 "
                 "decompiler-tools/1-bytecode-decompilers/LuaXen/ (本輪比對 LICENSE、api.lua、"
                 "Obfuscator.lua、ASTObfuscator.lua 與新抓的 a6e66ac7 全部 md5 相同), 所以這裡只加一支 "
                 "我們自己寫的 CLI 外殼 luaxen_cli.lua 去驅動它, 不重複複製那 174 個上游檔。"
                 "開放的是 Obfuscator.ASTObfuscator: 控制流平坦化成 state-machine 迴圈、數字常數拆成 "
                 "__add/__mul/__pow/__concat 的 metatable 代理、字串切段。上游另有一台 register VM 產生器 "
                 "IronBrikked, 2026-10-17 實測每支樣本都拋 IronBrikked.lua:201 attempt to index field '?' "
                 "(a nil value), 所以不開放、也不宣稱。四級對應同一份 ASTObfuscator (它沒有強度旋鈕, "
                 "1..4 跑的是同一件事, 跟 ironbrew2 一樣)。產物每輪位元組數不同 (常數與代理算式是亂數), "
                 "證據看判詞與 [同價] 的 stdout。它把原檔包成還能跑但讀不通的形態, 配套的靜態折疊是這一天"
                 "才接上的 src/luaxen.js (只折那一型一次性 metatable 代理常數, 不拆 state-machine 迴圈, "
                 "也不執行輸入), 所以 round trip 交回的判詞仍由 [11] 實際量到, 不預設會還原成原檔。"),
    },
]

BY_KEY = {e["key"]: e for e in ENGINES}
DEFAULT_ENGINE = "prometheus"


def available_engines() -> list[dict]:
    out = []
    for e in ENGINES:
        if not exists(e["cli"]):
            e = dict(e, missing=str(e["cli"]))
            out.append(e)
            continue
        if e["interpreter"] is not None and not exists(e["interpreter"]):
            out.append(dict(e, missing=str(e["interpreter"])))
        elif e["key"] == "ironbrew2" and shutil.which("dotnet") is None:
            out.append(dict(e, missing="dotnet (dotnet 8 runtime)"))
        elif e["key"] in ("bill", "zero_offline", "clyde") and shutil.which("node") is None:
            out.append(dict(e, missing="node"))
        elif e.get("artifact_runner") is not None and not exists(e["artifact_runner"]):
            out.append(dict(e, missing=str(e["artifact_runner"])))
        else:
            out.append(e)
    return out


def list_engines() -> int:
    print("=" * 62)
    print("可用的混淆器 (隨附在 decompiler-tools/3-obfuscators/)")
    print("=" * 62)
    for e in available_engines():
        miss = e.get("missing")
        flag = "缺: " + miss if miss else "就緒"
        print(f"[{e['key']}] {e['label']}  -> {flag}")
        print(f"    等級: " + ", ".join(f"{k}={v}" for k, v in sorted(e["levels"].items())))
        for lvl in sorted(e["levels"]):
            print(f"    --level {lvl}: 本資料夾的反混淆器實測 {e['restores'].get(lvl, e['restores'].get(1))}")
        print(f"    {e['note']}")
    print("-" * 62)
    print("例子: python auto-obfuscate.py my.lua --engine prometheus --level 2")
    print("      python auto-obfuscate.py my.lua --engine hercules --preset heavy")
    print("=" * 62)
    return 0


# ── desktop delivery (same rules as auto-decompile.py) ────────────────────────
def desktop_dir(override: str | None = None) -> Path | None:
    if override:
        folder = Path(override).expanduser().resolve()
        folder.mkdir(parents=True, exist_ok=True)
        return folder
    try:
        import winreg
        key = r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as h:
            raw, _ = winreg.QueryValueEx(h, "Desktop")
        folder = Path(os.path.expandvars(str(raw)))
        if folder.is_dir():
            return folder
    except (OSError, ImportError):
        pass
    folder = Path.home() / "Desktop"
    return folder if folder.is_dir() else None


def desktop_target(folder: Path, stem: str) -> Path:
    # our own delivered name must not be re-obfuscated on the next drag
    clean = re.sub(r"_(混淆|反混淆|原始混淆)$", "", stem)
    target = folder / f"{clean}{DESKTOP_SUFFIX}"
    i = 2
    while target.exists():
        target = folder / f"{clean} ({i}){DESKTOP_SUFFIX}"
        i += 1
    return target


def show_command(cmd: list) -> str:
    """One line the user can paste into a shell: anything with a space gets quotes.

    The real call is a list so spaces cost nothing there, but an unquoted `x (2)\\input.lua`
    pastes back as two arguments, and this line is what gets copied when a run is reported.
    """
    return " ".join(f'"{c}"' if " " in str(c) else str(c) for c in cmd)


# ── run one engine ────────────────────────────────────────────────────────────
def build_command(engine: dict, src: Path, out: Path, level: int, preset: str | None):
    key = engine["key"]
    name = preset or engine["levels"][level]
    interp = engine["interpreter"]

    if key == "prometheus":
        if name == "Strong" and preset is None:
            # Upstream's Strong sets NumbersToExpressions NumberRepresentationMutation=true,
            # and measured 2026-10-07 that one setting is what makes its own artifact die at
            # load ("attempt to perform arithmetic on local 't' (a boolean value)") once Vmify
            # has renamed the registers. Level 4 therefore feeds Prometheus our copy of the
            # same step list without it, so what [11] delivers actually runs. Typing
            # --preset Strong still asks for upstream's own preset, byte for byte.
            cmd = [str(interp), str(engine["cli"]), str(src),
                   "--config", str(PROMETHEUS_L4_CONFIG), "--out", str(out)]
        else:
            cmd = [str(interp), str(engine["cli"]), str(src), "--preset", name,
                   "--out", str(out)]
        cwd = engine["cli"].parent.parent
        return cmd, cwd

    if key == "ironbrew2":
        cmd = ["dotnet", str(engine["cli"]), "-i", str(src), "-o", str(out)]
        return cmd, engine["cli"].parent

    if key == "hercules":
        cmd = [str(interp), str(engine["cli"]), str(src), "--" + name]
        return cmd, engine["cli"].parent

    if key == "bill":
        flags = ["--minify"] if name == "minify" else ["--minify", "--cf"]
        cmd = ["node", str(engine["cli"]), str(src), "-o", str(out), *flags]
        return cmd, engine["cli"].parent

    if key == "zero_offline":
        # the level names are this folder's own, and driver.js is the CLI the shipped
        # bundle never had; it maps them onto the engine's switches
        cmd = ["node", str(engine["cli"]), str(src), "--out", str(out), "--preset", name]
        return cmd, engine["cli"].parent

    if key == "clyde":
        # 1/2 are switches of upstream's obfuscate CLI; 4 is a different entry point in the
        # same repo (the register VM has its own generator), so the level picks the script.
        if name == "reg-vm":
            cmd = ["node", str(CLYDE_REGVM_CLI), str(src), "-o", str(out)]
            return cmd, CLYDE_REGVM_CLI.parent.parent.parent
        flags = {"plain": ["--no-rename", "--no-encode"],
                 "strings": ["--encode-strings"],
                 "stack-vm": ["--vm"]}.get(name)
        if flags is None:
            raise SystemExit(f"clyde 不認得這一級: {name}")
        cmd = ["node", str(engine["cli"]), str(src), *flags, "-o", str(out)]
        return cmd, engine["cli"].parent.parent.parent

    if key == "obscura":
        # driver.py is ours for the same reason ZERO's driver.js is: upstream's only entry
        # point is a `click` command and click is not installed. It takes the menu's level,
        # so a --preset name is looked up in this engine's own table rather than passed on.
        num = next((k for k, v in engine["levels"].items() if v == name), name)
        cmd = [PY, str(engine["cli"]), "--input", str(src), "--output", str(out),
               "--level", str(num)]
        return cmd, engine["cli"].parent

    if key == "luaxen":
        # luaxen_cli.lua is our thin driver over the vendored pure-Lua ASTObfuscator; it
        # resolves the upstream src by relative path, so cwd only needs to be writable.
        cmd = [str(interp), str(engine["cli"]), str(src), "-o", str(out)]
        return cmd, engine["cli"].parent

    raise SystemExit(f"unknown engine {key}")


def run(cmd: list[str], cwd: Path, timeout: int) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env.setdefault("PYTHONIOENCODING", "utf-8")
    return subprocess.run(cmd, cwd=str(cwd), timeout=timeout,
                          capture_output=True, text=True,
                          errors="replace", env=env)


UNSAFE_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")
ASCII_WS_RE = re.compile(r"[\t\n\v\f\r ]+")


def visible(text: str) -> str:
    """Quote text this program did not write without letting it speak to the console: the
    engines are handed a stranger's script, and what they print back (a Lua error quoting a
    line of it, or a string the script itself printed) ends up in `[混淆] 失敗 …`. ESC is
    spelled out, the other C0 controls, DEL and the C1 block become dots, and a run of ASCII
    whitespace collapses to one space. auto-decompile.py visible() and src/i18n.js visible()
    are the same rule and use the same explicit classes on purpose (Python's \\s and strip()
    would also swallow U+0085 / U+00A0, which JavaScript leaves alone; tests/hygiene.test.js
    compares the copies); the copy here is deliberate, because this entry point cannot depend
    on that module being importable."""
    flat = UNSAFE_RE.sub(".", (text or "").replace("\x1b", "<ESC>"))
    return ASCII_WS_RE.sub(" ", flat).strip(" \t\n\v\f\r")


def tail(text: str, n: int = 6) -> str:
    lines = [l for l in (text or "").splitlines() if l.strip()]
    return visible(" / ".join(lines[-n:]))


def _sandbox():
    if "_sb" in _sandbox.__dict__:
        return _sandbox.__dict__["_sb"]
    import importlib.util
    sb = None
    try:
        spec = importlib.util.spec_from_file_location("deob_sandbox", BASE / "core" / "sandbox.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        sb = module
    except Exception:
        sb = None
    _sandbox.__dict__["_sb"] = sb
    return sb


def run_lua(interpreter: Path, script: Path, timeout: int) -> tuple[str | None, str]:
    """Print what a file prints, inside the same job-object caps the restore pipeline uses.
    Returns (stdout, None) only when the child ran to completion."""
    sb = _sandbox()
    kwargs = dict(sb.popen_kwargs()) if sb is not None else {}
    proc = None
    try:
        if sb is None:
            proc = subprocess.Popen([str(interpreter), str(script)], stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, text=True, errors="replace",
                                    stdin=subprocess.DEVNULL, cwd=str(script.parent), **kwargs)
        else:
            proc = sb.spawn([str(interpreter), str(script)], stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True, errors="replace",
                            stdin=subprocess.DEVNULL, cwd=str(script.parent), **kwargs)
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        if proc is not None:
            if sb is not None:
                sb.terminate(proc)
            else:
                proc.kill()
            proc.wait(timeout=15)
        return None, f"執行超過 {timeout} 秒"
    except OSError as e:
        return None, f"執行器起不來: {e}"
    finally:
        if proc is not None and sb is not None:
            sb.finish(proc)
    if proc.returncode != 0:
        return None, tail(err or out) or f"離開碼 {proc.returncode}"
    return out, ""


def parse_ok(path: Path) -> tuple[bool, str]:
    """Prove the artifact is Lua the target machine can load, before promising it."""
    for label, luac in (("Lua 5.1", LUAC51), ("Lua 5.4", LUAC54)):
        if not exists(luac):
            continue
        try:
            r = subprocess.run([str(luac), "-p", str(path)], capture_output=True,
                               text=True, errors="replace", timeout=60)
        except (OSError, subprocess.TimeoutExpired):
            continue
        if r.returncode == 0:
            return True, label
    return False, ""


# ── detection table shared with the deobfuscation side ────────────────────────
SIGNATURES = BASE / "src" / "signatures.json"


def _dispatcher():
    """Import auto-decompile.py so the round trip is graded by the *same* detector the
    user's restore path runs, not by a second copy of the rules that can drift."""
    if "_dc" in _dispatcher.__dict__:
        return _dispatcher.__dict__["_dc"]
    import importlib.util
    dc = None
    try:
        spec = importlib.util.spec_from_file_location("deob_dispatcher", DISPATCHER)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        dc = module
    except Exception:
        dc = None
    _dispatcher.__dict__["_dc"] = dc
    return dc


def stage_bytes(data: bytes) -> tuple[bytes, str | None]:
    """Return the bytes an engine should be handed, plus a note about anything that had to
    change on the way in.

    Every obfuscator in this bundle reads Lua *text*, and none of them reads the encoding
    Notepad saves as "Unicode": a UTF-16 script came back as `Unexpected character (1:1)`,
    which reads to an end user as a broken script rather than as a broken byte order. This
    is the one place the input's bytes are copied, so it is the one place the mark is
    honoured - the same single-reader rule the restore side follows.

    A mark that lies is left alone, and so is compiled bytecode: inventing text for a file
    whose bytes disagree with its own header would replace the engine's honest error with a
    mangled script. What the user reads instead is the one line saying what the file is.
    """
    if data[:4] == b"\x1bLua":
        return data, "這是 Lua 位元組碼（編譯後的指令），不是文字原始碼：原樣交給工具"
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        width = "LE" if data[:2] == b"\xff\xfe" else "BE"
        body = data[2:]
        if len(body) % 2:
            return data, None               # a UTF-16 file has whole code units
        try:
            text = body.decode(f"utf-16-{width.lower()}")
            utf8 = text.encode("utf-8")
        except (UnicodeDecodeError, UnicodeEncodeError):
            return data, None
        if "\x00" in text or "\ufffd" in text:
            return data, None               # the mark was lying about what follows it
        return utf8, f"UTF-16 {width} 已轉成 UTF-8"
    if data[:3] == b"\xef\xbb\xbf":
        return data[3:], "UTF-8 位元組序記號 (BOM) 已去掉"
    return data, None


def detect_labels(path: Path) -> list[str]:
    dc = _dispatcher()
    if dc is not None:
        return dc.detect_obfuscators(path)
    try:
        table = json.loads(SIGNATURES.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    try:
        # through the same one reader the engines get, or this fallback would disagree with
        # the pipeline about a file Notepad saved as "Unicode"
        blob, _ = stage_bytes(path.read_bytes())
        head = blob.decode("utf-8", errors="ignore")[:400_000]
    except OSError:
        return []
    hits = []
    for name, rules in (table.get("signatures") or {}).items():
        for rule in rules or []:
            try:
                if re.search(rule["re"], head, re.IGNORECASE):
                    hits.append(name)
                    break
            except (re.error, KeyError, TypeError):
                continue
    return hits


def runners_for(engine: dict) -> list[Path]:
    """Which shipped interpreters could execute that engine's output. Hercules writes Lua
    5.4 (goto/::label::), the Lua-based ones target Lua 5.1, and the offline ZERO engine
    declares its own runner (bin/luau.exe) because its 3rd/4th level locks poison anything
    else; a control-flow transform can add 5.2-only syntax, so the rest are offered after
    it and the first one the original runs under wins."""
    head = [engine.get("artifact_runner"), engine["interpreter"]]
    rest = [LUA54, LUA51] if engine["interpreter"] is not None else [LUA51, LUA54]
    seen, order = set(), []
    for p in head + rest:
        if p is not None and exists(p) and p not in seen:
            seen.add(p)
            order.append(p)
    return order


def with_marker(engine: dict, blob: bytes, name: str) -> bytes:
    """A line of our own making, so the restore side has something provable to route on.

    Prometheus, Hercules and the Bill obfuscator write nothing about themselves, and Iron
    Brew2 is the only one of the four whose banner our signature table already knows. A
    guessed structure would fire on ordinary code, so this bundle marks its own output
    instead - and the marker is dropped again if it turns out to break the script.

    The line is a fallback, not a licence to be lazy about detection: 2026-10-17 measured the
    marker-based luaxen row and found it named our own SOURCE.txt, so luaxen is now named by a
    shape its generator really writes, and this line is only documentation on those files."""
    tool = engine.get("marker")
    if not tool or blob.startswith(b"-- Protection:"):
        return blob
    line = (f"-- Protection: {tool}\n"
            f"-- 本檔由 Revelune [11] 混淆器產生: {tool} ({name}) {time.strftime('%Y-%m-%d %H:%M')}\n"
            f"-- 這一行是我們加的辨識記號, 不是混淆器自己寫的;"
            f" 偵測那側以 src/signatures.json 為準, 多數品牌認這行, LuaXen 只認它自己生成的結構\n").encode("utf-8")
    return line + blob


def outputs_match(a: Path, b: Path, runners: list[Path]) -> tuple[bool | None, str]:
    """Do two Lua files print the same thing? None means 'could not be decided here'."""
    for rt in runners:
        oa, _ = run_lua(rt, a, 60)
        if oa is None:
            continue
        ob, eb = run_lua(rt, b, 60)
        if ob is None:
            return None, f"檔在同一個執行器下跑不起來: {eb}"
        if oa == ob:
            return True, f"{len(oa)} bytes stdout 逐字相同"
        return False, f"輸出不同: 原件「{tail(oa, 3) or '(空)'}」/ 對比「{tail(ob, 3) or '(空)'}」"
    return None, "沒有能跑起原件的執行器 (這檔大概要遊戲環境)"


def runner_baseline(runners: list[Path], original: Path) -> tuple[Path | None, str | None]:
    """First interpreter that can actually run the *unobfuscated* script, with its stdout."""
    for candidate in runners:
        base_out, _ = run_lua(candidate, original, 60)
        if base_out is not None:
            return candidate, base_out
    return None, None


def self_status(cand: Path) -> str:
    """The status token our own restore pipeline wrote in this file's header, or ''.

    Read through auto-decompile.py's `restore_status()` - that is the one reader of the
    `-- Devirtualization status:` line, and a second copy of the pattern here is what
    tests/test_signatures.py exists to catch.

    A candidate whose header says PARTIALLY_RESOLVED is the pipeline's own admission that it
    is not a restore, whatever it prints: the level-4 Clyde artifact measured 2026-10-16 came
    back as a 382-byte constant-folded behaviour trace that prints the same 35 bytes as the
    original, and stdout equality alone called that FULL (the #295 family - a verdict that
    reads only the run's shape, not what the delivered file says it is).
    """
    dc = _dispatcher()
    if dc is None or cand.suffix != ".lua":
        return ""
    try:
        return dc.restore_status(cand) or ""
    except Exception:
        return ""


def grade_candidate(cand: Path, obf: Path, runner: Path | None, base_out: str | None,
                    runners: list[Path]) -> tuple[str, str]:
    left = detect_labels(cand)
    if left:
        return ("PARTIAL",
                f"還原後仍帶有 {', '.join(left)}; 這是已知的上限, 見 --list")
    status = self_status(cand)
    if status in ("PARTIALLY_RESOLVED", "TRACE_ONLY", "UNRESOLVED"):
        word = ({"PARTIALLY_RESOLVED": "部分還原", "TRACE_ONLY": "僅行為追蹤",
                 "UNRESOLVED": "沒有還原"}[status]) + f" ({status})"
        return ("PARTIAL",
                f"這份候選的檔頭自己寫著狀態是「{word}」, 所以不能報 FULL - "
                f"它是主管線交出的追蹤或清理, 不是還原好的腳本 ({cand.name})")
    if cand.read_bytes() == obf.read_bytes():
        return ("UNRESOLVED",
                "偵測不到簽名只是因為這份產出跟混淆檔一模一樣 - 反混淆器沒改動內容")
    if runner is None:
        if not runners:
            return ("FULL",
                    f"還原後已偵測不到任何混淆器簽名 ({cand.name}), 但這組引擎沒有可用的執行器")
        return ("FULL",
                f"還原後已偵測不到任何混淆器簽名 ({cand.name}); 原件在沙盒裡跑不起來, 無法對照輸出")
    got_out, got_err = run_lua(runner, cand, 60)
    if got_out is None:
        return ("PARTIAL", f"還原後的檔案在沙盒裡跑不起來: {got_err}")
    if base_out == got_out:
        return ("FULL",
                f"實測相同輸出 ({len(base_out)} bytes stdout 一致, {cand.name})")
    return ("PARTIAL",
            f"簽名已清除但輸出不同: 原件 {tail(base_out, 3) or '(空)'} / 還原 {tail(got_out, 3) or '(空)'}")


def roundtrip(obf: Path, workdir: Path, timeout: int,
              runners: list[Path], original: Path) -> tuple[str, str, Path | None]:
    """Feed our own artifact back through auto-decompile.py and grade the result.

    Grading is not just 'the detector no longer fires': a Prometheus artifact carries no
    banner, so an untouched copy also passes that test. The claim the user asked for is
    'my deobfuscator undoes my obfuscator', so the restored file is run through the same
    sandbox the restore pipeline uses and its printed output compared with the original's.
    """
    out_dir = workdir / "roundtrip"
    out_dir.mkdir(parents=True, exist_ok=True)
    staged = workdir / "rt_in.lua"
    try:
        shutil.copyfile(obf, staged)
    except OSError as e:
        return "UNRESOLVED", f"無法暫存 round trip 副本: {e}", None
    cmd = [PY, str(DISPATCHER), str(staged), "--out", str(out_dir), "--no-desktop"]
    try:
        r = subprocess.run(cmd, cwd=str(BASE), timeout=timeout, capture_output=True,
                           text=True, errors="replace")
    except (OSError, subprocess.TimeoutExpired) as e:
        return "UNRESOLVED", f"反混淆器沒跑完: {e}", None
    if r.returncode not in (0, 3):
        return "UNRESOLVED", tail(r.stdout) or f"反混淆器離開碼 {r.returncode}", None
    produced = [p for p in sorted(out_dir.rglob("*.lua")) if p.resolve() != staged.resolve()]
    produced = [p for p in produced if p.stat().st_size]
    if not produced:
        return "UNRESOLVED", "反混淆器沒有產出檔案", None
    # the dispatcher keeps its own favourite by result_score, so the grade has to be
    # computed on that same candidate - picking the biggest file used to grade the
    # mangled leftovers a failed tool wrote instead of the restore that was delivered.
    # Several tools can write equally-scored files for one run (a Prometheus chain leaves
    # a mangled *_out_deobf.lua next to the working *_prometheus_v2.lua), so the whole
    # shortlist is graded and the best real verdict wins.
    dc = _dispatcher()
    ranked = sorted(produced, key=(dc.result_score if dc else lambda p: -p.stat().st_size))
    runner, base_out = runner_baseline(runners, original)
    order = {"FULL": 0, "PARTIAL": 1, "UNRESOLVED": 2}
    verdict: str | None = None
    note = ""
    graded = 0
    for cand in ranked[:4]:
        graded += 1
        v, n = grade_candidate(cand, obf, runner, base_out, runners)
        if v == "FULL":
            return v, n, cand
        if verdict is None or order[v] < order[verdict]:
            verdict, note = v, n
    if verdict is None:
        return "UNRESOLVED", "反混淆器沒有產出可評分的檔案", None
    if graded > 1:
        note += f" (這輪 {graded} 份候選都沒到 FULL)"
    return verdict, note, None


# ── one file ──────────────────────────────────────────────────────────────────
def obfuscate_file(src: Path, engine_key: str, level: int, preset: str | None,
                   out_dir: Path, args) -> int:
    engine = next((e for e in available_engines() if e["key"] == engine_key), BY_KEY[engine_key])
    missing = engine.get("missing")
    if missing:
        print(f"[混淆] {engine_key} 還不能用: 缺少 {missing}")
        return 2

    stamp = time.strftime("%Y%m%d-%H%M%S")
    stamp_dir = out_dir / stamp
    workdir = free_workdir(stamp_dir, src.stem)
    if workdir != stamp_dir / src.stem:
        print(f"[*] {src.stem} 這個工作目錄已被這一批裡另一個同名檔案用過 "
              f"(那一份的結果留在 {stamp_dir / src.stem}\\) - 這一份 ({src.name}, 來自 "
              f"{src.parent}) 改用 {workdir.name}\\")
        # A single input can only be one file, so this only ever happens inside a batch; the
        # sentence names both files because otherwise two identical-looking [輸出] paths are
        # indistinguishable, which is exactly what the user has to untangle afterwards.

    # stage an ASCII-named, .lua-suffixed copy: several of these tools write beside the
    # path they are handed, and one refuses a name without a .lua ending. The copy is also
    # where the encoding is settled, because the engines, the parse gate and the equivalence
    # baseline all read this one file.
    staged = workdir / "input.lua"
    body, note = stage_bytes(src.read_bytes())
    staged.write_bytes(body)
    if note:
        print(f"[輸入] {note} - 原檔沒有被改動，引擎讀的是這份暫存副本")
    produced = workdir / "output.lua"

    cmd, cwd = build_command(engine, staged, produced, level, preset)
    print(f"[混淆] {engine['label']}  (level {level}"
          + (f", preset {preset}" if preset else "") + ")")
    # The real call is a list, so spaces cost nothing here - but this line is what gets copied
    # into a shell to reproduce a run, and an unquoted `x (2)\input.lua` reproduces two arguments.
    print(f"[指令] {show_command(cmd)}")
    started = time.time()
    try:
        r = run(cmd, cwd, args.timeout)
    except subprocess.TimeoutExpired:
        print(f"[混淆] 超過 {args.timeout} 秒沒結束, 已中止 (輸入沒被動過)")
        return 1
    took = time.time() - started

    artifact = produced
    if engine.get("writes_next_to_input") and not exists(produced):
        side = workdir / (staged.stem + "_obfuscated" + staged.suffix)
        if exists(side):
            artifact = side

    if not exists(artifact):
        print(f"[混淆] 失敗 (離開碼 {r.returncode}): " + (tail(r.stderr or r.stdout) or "沒有輸出"))
        return 1
    if r.returncode not in (0, 3):
        # some upstream CLIs keep going after writing the file; only trust a real write
        print(f"[混淆] 注意: 工具回報離開碼 {r.returncode}, 但檔案有寫出來, 繼續檢查")

    size = artifact.stat().st_size
    name = preset or engine["levels"][level]
    print(f"[混淆] 產出 {artifact.name} ({size:,} bytes, {took:.1f} 秒)")

    # The bytes we check are the bytes we deliver: the marker goes on before both gates,
    # so a file that only passes while unmarked never reaches the user.
    final = workdir / "obfuscated.lua"
    runners = runners_for(engine)
    raw = artifact.read_bytes()

    def deliver(blob: bytes) -> tuple[bool, str, str]:
        final.write_bytes(blob)
        good, dialect = parse_ok(final)
        if not good:
            return False, "", "luac -p 解析不過"
        eq, note = outputs_match(staged, final, runners)
        if eq is False:
            return False, dialect, f"跑起來跟原件不同 ({note})"
        return True, dialect, note

    marked = with_marker(engine, raw, name)
    ok, dialect, why = deliver(marked)
    if not ok and len(marked) != len(raw):
        # an anti-tamper checksum can be sensitive to any byte we add; the obfuscation is
        # worth more than our own label, so the label goes away and the run continues
        print(f"[浮標] 加了辨識行之後不合格: {why} - 改回不加辨識行")
        ok, dialect, why = deliver(raw)
        marked = raw
    if not ok:
        print(f"[混淆] 產物不合格: {why}; 視為失敗, 不放到桌面")
        return 1
    if len(marked) != len(raw):
        print("[浮標] 開頭加了本資料夾自己的辨識行 (混淆器本身不寫這行)")
    print(f"[檢查] {size:,} -> {len(marked):,} bytes, 可被 {dialect} 解析")
    if why:
        print(f"[同價] {why}")

    verdict, why, lifted = ("SKIPPED", "沒有執行 round trip", None)
    if not args.no_roundtrip:
        verdict, why, lifted = roundtrip(final, workdir, args.roundtrip_timeout,
                                         runners_for(engine), staged)
        print(f"[實測] {verdict}: {why}")
        if lifted is not None:
            shutil.copyfile(lifted, workdir / "roundtrip.lua")

    delivered = None
    if not args.no_desktop and os.environ.get("DEOB_DESKTOP") != "0":
        folder = desktop_dir(args.desktop_dir)
        if folder is None:
            print("[桌面] 找不到桌面資料夾, 結果只在 output/")
        else:
            delivered = desktop_target(folder, src.stem)
            shutil.copyfile(final, delivered)
            print(f"[桌面] {delivered}")

    print(f"[輸出] {final}")
    if verdict == "PARTIAL":
        return 3
    return 0 if verdict in ("FULL", "SKIPPED") else 1


def prepare_out_dir(raw: str | Path) -> Path | None:
    """Create the folder `--out` promised, or say in one line why it cannot.

    Same rule as auto-decompile.py: `--out` is the path the user types, and it went straight
    to mkdir(), so naming an existing file raised FileExistsError and a missing drive raised
    FileNotFoundError - a Python traceback where a sentence was owed.
    """
    path = Path(raw)
    try:
        path.mkdir(parents=True, exist_ok=True)
        return path
    except FileExistsError:
        print(f"[X] 輸出目錄不能用: {path} 已經是一個檔案, 不是資料夾")
    except OSError as e:
        print(f"[X] 輸出目錄不能用: {path} ({e.strerror or e})")
    print("    請給一個資料夾路徑, 例: --out output   (這一次沒有寫入任何檔案)")
    return None


def collect_inputs(target: Path) -> list[Path]:
    if target.is_file():
        return [target]
    if target.is_dir():
        files = sorted(p for p in target.rglob("*")
                       if p.is_file() and p.suffix.lower() in (".lua", ".luau")
                       and not re.search(r"_(混淆|反混淆|原始混淆)$", p.stem))
        return files
    return []


def _abspath(p: Path) -> str:
    return os.path.normcase(os.path.abspath(str(p)))


def under(path: Path, folder: Path) -> bool:
    """Whether this file sits inside that folder.

    `--out` is typed by hand (relative, with `..`, drive letter in the other case) while the
    inputs come from walking the dropped folder, so both sides go through the same string
    normalisation here. This stays a string test on purpose: a batch walk can pass thousands of
    paths through it, and asking the filesystem about every one is what makes a network folder
    crawl.
    """
    try:
        return _abspath(path).startswith(_abspath(folder) + os.sep)
    except (OSError, ValueError):
        return False


def results_folder(out_dir: Path, root: Path) -> Path | None:
    """This run's output folder, but only when it sits inside the dropped folder.

    Files in there are the previous run's own work (input.lua, output.lua, obfuscated.lua per
    script), and re-dropping the folder has to leave them out. When `--out` is the dropped folder
    itself or somewhere above it, the same exclusion would throw away the user's own scripts, so
    this says "no folder to exclude" instead.
    """
    if not out_dir.is_dir() or not root.is_dir():
        return None
    return out_dir if under(out_dir, root) else None


def free_workdir(parent: Path, stem: str) -> Path:
    """A work folder for this file that no other file in the batch already claimed.

    The batch nests each run under a per-second stamp plus the input's stem, so
    `dirA\\x.lua` and `dirB\\x.lua` in one drop both ask for the same path - and the second
    engine writes its `obfuscated.lua` over the first one's while the terminal still prints
    two `[輸出]` lines, one of which points at bytes that no longer exist.
    """
    cand, i = parent / stem, 2
    while exists(cand):
        cand = parent / f"{stem} ({i})"
        i += 1
    cand.mkdir(parents=True)
    return cand


def main() -> int:
    ap = argparse.ArgumentParser(description="Revelune 混淆器 (上游混淆器的單一入口；--list 列出現有的引擎)")
    ap.add_argument("input", nargs="?", help="要混淆的檔案或資料夾")
    ap.add_argument("--engine", default=DEFAULT_ENGINE, choices=sorted(BY_KEY),
                    help=f"用哪一組混淆器 (預設 {DEFAULT_ENGINE})")
    ap.add_argument("--level", type=int, default=2, choices=(1, 2, 3, 4),
                    help="強度等級, 各引擎對應到自己的 preset (預設 2)")
    ap.add_argument("--preset", default=None, help="直接指定該引擎自己的 preset 名稱")
    ap.add_argument("--out", default=None, help="工作與輸出目錄 (預設 output/obfuscate)")
    ap.add_argument("--desktop-dir", default=None)
    ap.add_argument("--no-desktop", action="store_true", help="不要複製 <檔名>_混淆.lua 到桌面")
    ap.add_argument("--no-roundtrip", action="store_true",
                    help="不要立刻用本資料夾的反混淆器回頭解一次")
    ap.add_argument("--timeout", type=int, default=300, help="混淆器上限秒數 (預設 300)")
    ap.add_argument("--roundtrip-timeout", type=int, default=600,
                    help="回頭解那次熱氣上限秒數 (預設 600)")
    ap.add_argument("--list", action="store_true", help="列出混淆器、等級與還原實測")
    args = ap.parse_args()

    if args.list:
        return list_engines()
    if not args.input:
        ap.print_help()
        return 2

    target = Path(args.input.replace('"', "")).expanduser()
    if target.is_file() and target.suffix.lower() not in (".lua", ".luau"):
        # A dropped .txt/.py/whatever used to be staged as input.lua and handed to the engine,
        # which answered in its own parser words; the answer is known here, before any tool runs.
        # The count is read from the table, not written here: the sixth engine made the hardcoded
        # 「五個」 a claim about a tool that no longer existed.
        print(f"[輸入] 這一份的副檔名是 {target.suffix or '(沒有)'}, "
              f"{len(ENGINES)} 個混淆器吃的都是 Lua 原始碼 (.lua / .luau)")
        print(f"    如果它本來就是 Lua 腳本, 請把檔名改成 {target.stem}.lua 再丟一次;")
        print("    如果是 .luac 那種編譯好的位元碼, 那是反混淆那一側的工作 (選單 [1])。")
        print("    (這一次沒有啟動任何工具, 也沒有寫入任何檔案)")
        return 2
    inputs = collect_inputs(target)
    if not inputs:
        print(f"[輸入] 找不到可混淆的 .lua: {target}")
        print("[輸入] 只收檔案或資料夾; 連結是反混淆那側的功能")
        return 2

    out_dir = prepare_out_dir(Path(args.out).expanduser().resolve() if args.out
                              else BASE / "output" / "obfuscate")
    if out_dir is None:
        return 2

    # A `--out` that sits inside the dropped folder is where this tool's own results from the
    # previous run live, so feeding that folder back in made the batch grow by itself (2 scripts
    # becoming 8). `--out` equal to or above the folder is left alone on purpose - that is the
    # ordinary way to say "put the results next to my scripts".
    inside = results_folder(out_dir, target)
    if inside is not None:
        kept = [p for p in inputs if not under(p, inside)]
        if len(kept) != len(inputs):
            print(f"[輸入] 略過 {len(inputs) - len(kept)} 個檔案: 它們就在這一輪的輸出目錄 "
                  f"{inside} 裡, 那是本工具自己寫出來的東西, 不是要混淆的腳本")
            inputs = kept
        if not inputs:
            print("[輸入] 這一輪沒有東西可處理 (這一次沒有寫入任何檔案)")
            return 2

    if args.preset and args.engine == "bill":
        print("[用法] bill 沒有 preset 名稱, 請用 --level 1 或 2")
        return 2
    if args.preset and args.preset not in BY_KEY[args.engine]["presets"]:
        # Handing a typo straight to the tool fails deep inside it, in that tool's own
        # words, and a wrong name for hercules becomes an unknown `--name` flag it may
        # just ignore - so the level table is checked here, where the answer is known.
        named = BY_KEY[args.engine]["presets"]
        print(f"[用法] {args.engine} 這組沒有叫 {args.preset} 的 preset")
        print(f"       可選: {', '.join(named)}  (或改用 --level 1 2 3 4)")
        return 2

    codes = []
    for one in inputs:
        try:
            codes.append(obfuscate_file(one, args.engine, args.level, args.preset, out_dir, args))
        except (OSError, subprocess.SubprocessError) as e:
            print(f"[混淆] {one.name} 出錯: {e}")
            codes.append(1)
        if target.is_file():
            break
    if not codes:
        return 2
    worst = max(codes)
    if worst == 0:
        return 0
    if worst == 3 and len(codes) == 1:
        print("[提示] 混淆檔已交付, 但只部分還原 - 見上頭的實測行")
        return 3
    return worst


if __name__ == "__main__":
    sys.exit(main())

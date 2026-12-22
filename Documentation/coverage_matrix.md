# 可驗證的「廣」：覆蓋矩陣（p741，2026-12-21）

這份文件把「廣」從形容詞改成三組可重查的數字，加上一張每格都有出處的矩陣。
規則：**本樹的等級只認可重現的指令或測試；disrobe 與 Luactopus 的等級只認其公開 README 的宣稱**，
沒有把它們跑起來，也沒有把它們的原始碼帶進本專案。

## 一、三項數字

| 項目 | 數字 | 怎樣重查 |
| --- | ---: | --- |
| 混淆器家族數 | **22** | `python -c "import json;d=json.load(open('src/signatures.json',encoding='utf-8'));print(len(set(d['signatures'])|set(d['tool_order']['by_verdict'])))"` → 21 個 `signatures` 鍵 + 1 個 `shell:psu_obfuscator` 派工鍵；`zero_obf` 只有簽名、`shell:psu_obfuscator` 只有派工，聯集 22 |
| 位元組碼格式數 | **5** | `src/signatures.json` 的 `tool_order.by_kind`：`luau_bytecode`、`luau_bytecode_risky`、`lua_bytecode`、`luajit_bytecode`、`xlua_bytecode`；`tests/bytecode.test.js`、`tests/test_auto_decompile.py` 可重跑 |
| 源文件方言 parser 裁決數 | **3（落地 1）** | p740 裁決：Luau→`bin/luau-ast.exe`、Lua 5.1→`luac -p`、LuaJIT→`luajit -bl`；目前只有 Luau 是統一交付閘（`tests/deobx.test.js`、`tests/test_auto_decompile.py`），另兩者仍在個別工具與測試層，不冒稱已接入；p747 另增獨立語法閘 `tools/dialect_syntax_gate.py`（可查三方、主失敗才紅、版如實回報），但**尚未接入統一交付閘**，故「落地 1」不變 |
| Luraph 版本數 | **5** | 4 個 detector 派工行（`luraph_v11`／`luraph_v14`／`luraph_v15`／`luraph_v151`，見 `src/signatures.json`），加 1 個 opt-in 引擎 `luraph_v152`（`auto-decompile.py` 的 `Tool("luraph_v152", ...)`，由 `tests/test_auto_decompile.py` 釘住）；p745 另把上游 MIT 的 v15.2 maker 正規化併入 v15 主線，但仍沒有 detector 行，所以是「部分」不是「支援」 |

對照用的公開數字（不是本輪實測）：disrobe README 自報 Lua 5.1–5.4／LuaJIT 2.1／Luau／GLua
與 169 families／15 ecosystems；Luactopus README 自報 25 backends；
Hugging Face `bartholomort/lua-obfuscator-corpus` 自報 26,357 檔／17 混淆器列／1,244 基準。
逐源授權與拒絕理由見 `Documentation/tool_research_p741.md`。

## 二、圖例

- **支援**：有可重跑的派工行＋引擎／測試，或在對照工具 README 中明確列為完整支援。
- **部分**：可偵測或只做到某一層，或對照 README 標為 partial／detect only。
- **不支援**：本樹沒有該列、或對照 README 沒有宣稱。
- 本樹專欄的出處代號：`S:` = `src/signatures.json`；`T:` = `tests/` 下可跑的測試；`E:` = `engines.json` 或 `auto-decompile.py` 的 Tool 定義。
- 對照專欄的出處代號：`D:` = `1-3-7/disrobe` 的 README（HEAD `96197b02`）；`L:` = `Panda-Repositories/Luactopus-MCP-Server` 的 README（HEAD `a1645949`）。
  「未列」表示該 README 沒有可引用的該列，不代表上游絕對做不到。

## 三、覆蓋矩陣

| 對象 | Revelune | Revelune 出處 | disrobe | Luactopus |
| --- | --- | --- | --- | --- |
| Luraph v11 | 部分 | S:`signatures.luraph_v11`＋`by_verdict.luraph_v11`；T:`test_signatures.py` | 部分（D:Luraph detect only） | 支援（L:`luraph_legacy`，v11.5–11.8.1） |
| Luraph v14.x | 部分 | S:`signatures.luraph_v14`；T:`test_signatures.py`／`luraph_lua51_output.test.py` | 部分（D:Luraph detect only） | 支援（L:`luraph147`／`luraph148`／`luraph149`／`luau_vmp_luraph`） |
| Luraph v15 | 支援 | S:`by_verdict.luraph_v15`；E:`luraph_v151`／`luraph_v152`；T:`test_v15_pair_freeze.py` | 部分（D:Luraph detect only） | 支援（L:`luraph15`／`luraph15_node`） |
| Luraph v15.1 | 支援 | S:`signatures.luraph_v151`＋`by_verdict.luraph_v151`；T:`test_luraph_banner_probe.py` | 部分（D:Luraph detect only） | 支援（L:`luraph151`） |
| Luraph v15.2 | 部分 | E:`Tool("luraph_v152", ...)`，opt-in、會執行輸入；p745 起 `core/obfuscators/luraph_v15/normalize152.py` 在主線把兩層 maker 正規化；T:`test_auto_decompile.py`／`test_normalize152.py` | 不支援（D:未列 v15.2） | 不支援（L:最高 v15.1） |
| MoonVeil 1.4.x | 支援 | S:`by_verdict.moonveil`；T:`test_moonveil_cs145.py`／`devirt_driver.test.py` | 不支援（D:未列） | 支援（L:`moonveil`，1.4.4／1.4.5） |
| MoonVeil 2.x | 部分 | S:`by_verdict.moonveil_2_0_26`＋E:`moonveil_profile`；T:`test_vm_profile_crosscheck.py` | 不支援（D:未列） | 不支援（L:未列 2.x） |
| IronBrew2 | 支援 | S:`by_verdict.ironbrew2`；T:`test_signatures.py` | 支援（D:IronBrew2 full） | 支援（L:`ib2`） |
| IronBrew 1／3 | 不支援 | S:只有 `ironbrew2` 列 | 部分（D:只列 IronBrew2） | 支援（L:`ib1`／`ib3`） |
| Prometheus | 支援 | S:`by_verdict.prometheus`；T:`test_signatures.py` | 部分（D:Prometheus partial） | 支援（L:`prometheus`，含 WeAreDevs） |
| MoonSec V1–V3 | 部分 | S:`by_verdict.moonsec`；T:`test_signatures.py` | 部分（D:MoonSec V1–V3 partial） | 支援（L:`lucid` 多家族管線，宣稱） |
| Hercules | 部分 | S:`by_verdict.hercules`；T:`test_signatures.py` | 部分（D:Hercules partial） | 支援（L:`lucid` 多家族管線，宣稱） |
| PSU | 部分 | S:`by_verdict.shell:psu_obfuscator`；T:`test_signatures.py` | 部分（D:PSU partial） | 支援（L:`lucid` 多家族管線，宣稱） |
| Boronide | 不支援 | S:無此列 | 部分（D:Boronide partial） | 不支援（L:未列） |
| 77fuscator | 部分 | S:`by_verdict.fuscator77`；T:`test_signatures.py` | 不支援（D:未列） | 支援（L:`lucid` 多家族管線，宣稱） |
| AztupBrew | 部分 | S:`by_verdict.ironbrew2` 的既有改良讀法；T:`test_signatures.py` | 部分（D:AztupBrew partial） | 支援（L:`ib2` 的 AztupBrew 列） |
| Xhider／Ironveil | 部分 | S:`by_verdict.xhider`／`by_verdict.ironveil`；T:`test_signatures.py` | 不支援（D:未列） | 支援（L:`lucid` 多家族管線，宣稱） |
| Clyde | 支援 | S:`by_verdict.clyde`；T:`test_signatures.py`／`test_auto_decompile.py` | 不支援（D:未列） | 支援（L:`clyde`） |
| LuaObfuscator.com | 支援 | S:`by_verdict.luaobfuscator`／`leakd_luaobf`；T:`test_signatures.py` | 部分（D:luaobfuscator.com partial） | 支援（L:`luaobfuscator`） |
| Obscura | 部分 | S:`by_verdict.obscura`；T:`test_obscura_lift.py` | 不支援（D:未列） | 不支援（L:未列） |
| Lua 5.1 bytecode | 支援 | S:`by_kind.lua_bytecode`；T:`bytecode.test.js` | 支援（D:Lua 5.1） | 不支援（L:未列一般 Lua bytecode） |
| Lua 5.2–5.4 bytecode | 部分 | S:`by_kind.lua_bytecode`；README 明確只簽部分還原；T:`test_auto_decompile.py` | 支援（D:Lua 5.1–5.4） | 不支援（L:未列） |
| LuaJIT 2.x bytecode | 部分 | S:`by_kind.luajit_bytecode`；T:`bytecode.test.js`／`test_auto_decompile.py` | 支援（D:LuaJIT 2.1） | 不支援（L:未列） |
| Luau bytecode v3–v9 | 支援 | S:`by_kind.luau_bytecode`；T:`bytecode.test.js` | 支援（D:Luau，未分版本） | 部分（L:通用 `luau_vmp`，宣稱） |
| Luau bytecode v10+ | 部分 | S:`by_kind.luau_bytecode_risky`；T:`bytecode.test.js` | 支援（D:Luau，未分版本） | 部分（L:通用 `luau_vmp`，宣稱） |
| xLua bytecode | 支援 | S:`by_kind.xlua_bytecode`；T:`test_auto_decompile.py` | 不支援（D:未列） | 不支援（L:未列） |
| GLua | 不支援 | S:無此列 | 支援（D:GLua） | 不支援（L:未列） |

## 四、公開語料的角色

Hugging Face 那 26,357 份資料**本輪不下載、不散布**；上面的矩陣沒有用它的內容當證據，
只把它當「日後可量測的公開分母」。本樹的 22／5／5 三個數字全部從自己的派工表與測試可重查，
對照欄全部從兩份上游 README 可重查。這樣「廣」才有可被別人推翻的邊界，而不是口號。

## 五、邊界

- disrobe 是 `LicenseRef-Disrobe-Source-Available-1.1`，禁止再散布與用於競爭產品，故只列 prior art。
- Luactopus 沒有整機授權（root 無 LICENSE，僅 Tools/ 底下有分散的第三方 LICENSE），故不 vendored、不呼叫。
- 本矩陣不宣稱 disrobe／Luactopus 的宣稱已在本機重現；要升格為「實測」必須另有可重跑指令。

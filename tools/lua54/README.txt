Lua 5.4.8 (Windows x64) — 內附執行檔來源說明
==========================================
lua54.exe / lua54.dll：LuaBinaries 官方預編譯（Lua.org 原始碼，MIT 授權）
  https://sourceforge.net/projects/luabinaries/files/5.4.8/Tools%20Executables/lua-5.4.8_Win64_bin.zip
  https://www.lua.org/license.html
用途：IronBrew1 columnar VM 變體的執行期輔助反組譯（tools/ib1_runtime_deob.py）在
      受控沙盒中執行樣本、擷取解碼後的 payload 與 VM proto；沙盒不含 io/os/package/debug/load*/require。
可用環境變數 REVELUNE_LUA54 指向其他 Lua 5.3/5.4 執行檔取代內附版本。

@echo off
rem Drag and drop one or more Lua/Luau files (or a folder of them) onto this BAT.
rem Running it without arguments asks for a path instead. ASCII-only on purpose:
rem every message printed by the analysis itself comes from auto-decompile.py.
rem
rem Exit code is the dispatcher's own (0 restored, 1 nothing restored, 2 refused input,
rem 3 no tool available), so START.bat can decide whether to close the window. When this
rem file is double-clicked it applies the same rule: success closes by itself, anything
rem else stays open to be read. DEOB_KEEP_OPEN=1 keeps it open either way.
rem chcp takes <nul on purpose: with a redirected or piped stdin a bare chcp throws that
rem input away, every later prompt then reads nothing, and the menu loops on empty answers.
chcp 65001 <nul >nul
setlocal EnableExtensions DisableDelayedExpansion
set "ROOT=%~dp0"
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
set "AD_RC=0"

set "PY="
where python >nul 2>nul
if not errorlevel 1 set "PY=python"
if not defined PY (
  where py >nul 2>nul
  if not errorlevel 1 set "PY=py -3"
)
if not defined PY (
  echo [X] 找不到 Python 3。請安裝 Python 3.10 或更新版本，再重跑這個檔案。
  echo     Luraph 主管線另外也需要 Node.js 18 或更新版本。
  pause
  exit /b 2
)

if exist "%ROOT%auto-decompile.py" goto havebrain
echo [X] 這個 BAT 旁邊找不到 auto-decompile.py。
echo     請在含有 deob.js / deobx.js / engines.json 的那個資料夾裡執行它。
pause
exit /b 2

:havebrain
echo [!] 預設模式會在沙盒或外部引擎執行輸入；請只用於來源可信的檔案。
echo     陌生檔案請改用 PUBLIC_MODE.bat（純靜態、不碰桌面、不下載）。
if not "%~1"=="" goto many
if defined DEOB_INPUT goto envfile

%PY% "%ROOT%auto-decompile.py" --list
echo.
echo 請拖入 Lua / Luau / 位元組碼檔案、裝滿它們的資料夾，或直接貼上路徑。
set "FILE="
set /p "FILE=請給檔案或資料夾路徑: "
if not defined FILE goto finish
rem Copy-as-path already carries quotes; Windows paths cannot contain them.
set "FILE=%FILE:"=%"
goto runfile

:envfile
set "FILE=%DEOB_INPUT%"

:runfile
%PY% "%ROOT%auto-decompile.py" "%FILE%"
if errorlevel 1 set "AD_RC=%ERRORLEVEL%"
goto finish

:many
set "ARGC=0"
:each
if "%~1"=="" goto aftereach
set /a ARGC+=1
echo.
echo ============================================================
echo [%ARGC%] "%~1"
echo ============================================================
%PY% "%ROOT%auto-decompile.py" "%~1"
if errorlevel 1 set "AD_RC=%ERRORLEVEL%"
shift
goto each

:aftereach
if not exist "%ROOT%output" goto finish
if "%ARGC%"=="1" start "" explorer "%ROOT%output"

:finish
echo.
if defined DEOB_CALLER exit /b %AD_RC%
rem interactive: a run that restored something needs no keypress, a run that did not
rem must stay on screen long enough to be read.
if "%AD_RC%"=="0" if not "%DEOB_KEEP_OPEN%"=="1" (
  echo [OK] 處理結束（代碼 0）不代表完整還原；請開啟結果檔，看最前面的狀態。3 秒後自動關閉。
  ping -n 4 127.0.0.1 >nul
  exit /b 0
)
echo 作業結束（代碼 %AD_RC%）: 按任意鍵關閉這個視窗 . . .
pause >nul
exit /b %AD_RC%

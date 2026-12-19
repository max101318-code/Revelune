@echo off
rem ASCII-only on purpose: all logic and all Chinese text live in deobx.js.
rem Works from ANYWHERE (desktop is fine). Double-click it, or drag files/folders onto it.
rem chcp takes <nul on purpose: with a redirected or piped stdin a bare chcp throws that
rem input away, every later prompt then reads nothing, and the menu loops on empty answers.
chcp 65001 <nul >nul
setlocal
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
set "CFG=%APPDATA%\luraph_deob_path.txt"
set "DEFAULT=%USERPROFILE%\Documents\LuaRestore\Deobfuscator-Luraph-V15-master"
set "PROJECT="

rem 1) bat is inside the project folder: use it
if exist "%~dp0deobx.js" set "PROJECT=%~dp0"
if defined PROJECT goto check

rem 2) a folder remembered from an earlier run
if exist "%CFG%" set /p PROJECT=<"%CFG%"
if defined PROJECT if exist "%PROJECT%\deobx.js" goto havefolder

rem 3) the built-in default path (edit the DEFAULT line above if you move the project)
set "PROJECT=%DEFAULT%"

:check
if exist "%PROJECT%\deobx.js" goto havefolder

:ask
echo.
echo Project folder not found: %PROJECT%
echo Type or paste the folder that contains deob.js and deobx.js.
echo TIP: in this window Ctrl+V may not work. RIGHT-CLICK to paste.
echo Type Q and press Enter to quit.
set "PROJECT="
set /p "PROJECT=Folder: "
if not defined PROJECT goto ask
if /i "%PROJECT%"=="Q" exit /b 2
set "PROJECT=%PROJECT:"=%"
if exist "%PROJECT%\deobx.js" goto save
echo [X] deobx.js was not found in: %PROJECT%
goto ask

:save
>"%CFG%" echo %PROJECT%
echo [OK] Remembered. You will not be asked again.

:havefolder
echo [!] WARNING: the default pipeline may execute your script.
echo     Use only trusted files. For untrusted files, run PUBLIC_MODE.bat instead.
echo     PUBLIC_MODE is static-only, makes no Desktop copies, and downloads nothing.
where node >nul 2>nul
if errorlevel 1 goto nonode

node "%PROJECT%\deobx.js" %* --pause
exit /b %errorlevel%

:nonode
echo [X] Node.js was not found. Install Node.js 18 or newer from https://nodejs.org/ and try again.
pause
exit /b 2

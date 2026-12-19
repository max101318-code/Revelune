@echo off
rem Main menu for the merged build. Double-click it and pick a number;
rem everything else is decided by the detectors.
rem
rem Layout rule for this file: cmd only ever parses ASCII lines. Every long Chinese
rem paragraph lives in Documentation\texts\<name>.txt and is printed with `type`
rem through :showtext, so a code-page or quoting problem can never break the parser
rem (and a missing paragraph prints one visible complaint instead of corrupting the
rem menu). Lines that interpolate %VARS% stay here as Chinese echo, and are few.
rem The English menu is one of those files too: option numbers must match the Chinese
rem block exactly, and tests/language.test.js compares the two lists every run.
rem chcp takes <nul on purpose: with a redirected or piped stdin a bare chcp throws that
rem input away, every later prompt then reads nothing, and the menu loops on empty answers.
chcp 65001 <nul >nul
setlocal EnableExtensions DisableDelayedExpansion
set "ROOT=%~dp0"
cd /d "%ROOT%"

rem ---- menu language, asked once and remembered ----------------------------------------------
rem The first double-click asks English or Chinese; the answer is stored, so the next start opens
rem straight into the same menu and [12] switches it later. Only 'en' and 'zh' are ever written or
rem accepted - a hand-edited or half-written file makes it ask again instead of running with a
rem language nothing recognises. DEOB_LANG is exported here, before any engine starts, because the
rem Node entries read the same value for their own report headers.
set "LANGFILE=%LOCALAPPDATA%\MeituanHappyDog\language.txt"
if not defined LOCALAPPDATA set "LANGFILE=%ROOT%language.txt"
call :langinit

rem ---- runtimes this tool needs, checked once before the menu is shown -------
set "RT=%LOCALAPPDATA%\MeituanHappyDog\runtimes"
set "AD_RC=0"
call :checkruntimes
if not defined NEED goto menu
rem a dropped file should still restore without a setup interview first
if not "%~1"=="" (
  if "%DEOB_LANG%"=="en" echo [!] Missing:%NEED% - tools that need it are skipped, menu [8] fetches them.
  if not "%DEOB_LANG%"=="en" echo [!] 缺少：%NEED% 需要這些元件的工具會自動跳過，選 [8] 可從官方網站抓。
  goto menu
)
echo.
echo [!] 這個工具找不到必要的元件:%NEED%
echo     node 與 python 是主鏈需要的, java 給 unluac / ljd 這類位元組碼反編譯器。
call :showtext runtimes-where
echo         %RT%
call :showtext runtimes-safe
set "ANS="
set /p "ANS=現在抓取嗎？ [Y/n]: "
setlocal EnableDelayedExpansion
set "FETCHNOW="
if /i not "!ANS!"=="n" set "FETCHNOW=1"
endlocal & set "FETCHNOW=%FETCHNOW%"
if defined FETCHNOW call :getruntimes

:menu
cls
if "%DEOB_LANG%"=="en" (
  echo [!] Default mode may execute your script in a sandbox or an external engine.
  echo     Use only trusted files. For an untrusted file, run PUBLIC_MODE.bat instead.
  echo     PUBLIC_MODE is static-only, makes no Desktop copies, and downloads nothing.
  call :showtext menu-en
  goto menuask
)
echo.
call :showtext execute-warning
echo ============================================================
echo    Revelune  ^|  Lua / Luraph 整合自動還原  v1.5.0
echo ============================================================
echo.
echo   [1] 一鍵還原             （不用拖檔：直接問你要還原的檔案或資料夾）
echo   [2] 工具檢查             （這台電腦現在跑得動哪些引擎）
echo   [3] 環境健檢             （Node / Python / 內建 Luau / engines 全部檢查）
echo   [4] 純 Luraph 管線       （deobx.js，不做額外派工）
echo   [5] 抓取缺少的工具       （只從各家官方來源，抓進 _downloaded）
echo   [6] 說明檔 README
echo   [7] 從連結還原           （.lua 直連，或 GitHub 倉庫／資料夾頁面）
echo   [8] 抓取缺少的執行環境   （node / python / java 可攜版，只在這視窗生效）
echo   [9] 桌面捷徑             （安裝到 Documents\LuaRestore 並在桌面放圖示）
echo  [10] 監控收件資料夾       （丟檔進去就自動還原）
echo  [11] 混淆腳本             （把 Lua 交給混淆器，並自動回頭解一次）
echo  [12] 選單語言             （English / 中文，選一次就會記住）
echo   [Q] 離開
echo.
call :showtext drop-tip
echo.

:menuask
if "%~1"=="" goto askmenu
rem a dropped path is a file to restore, not a menu choice
if exist "%~1" goto oneclick
if exist "%~f1" goto oneclick
set "CHOICE=%~1"
goto dispatch

:askmenu
set "CHOICE="
if "%DEOB_LANG%"=="en" set /p "CHOICE=Menu number, or paste a link to fetch: "
if not "%DEOB_LANG%"=="en" set /p "CHOICE=請輸入選單編號（要貼連結也可以）: "

:dispatch
rem Input is data only after set /p. Delayed expansion happens after cmd has parsed
rem metacharacters, so a pasted quote cannot turn this dispatch into another command.
setlocal EnableDelayedExpansion
set "TARGET="
set "LINKFROMCHOICE="
set "LINKSCHEME="
if /i "!CHOICE!"=="1" set "TARGET=oneclick"
if /i "!CHOICE!"=="2" set "TARGET=tools"
if /i "!CHOICE!"=="3" set "TARGET=preflight"
if /i "!CHOICE!"=="4" set "TARGET=plain"
if /i "!CHOICE!"=="5" set "TARGET=fetch"
if /i "!CHOICE!"=="6" set "TARGET=readme"
if /i "!CHOICE!"=="7" set "TARGET=link"
if /i "!CHOICE!"=="8" set "TARGET=runtimes"
if /i "!CHOICE!"=="9" set "TARGET=shortcut"
if /i "!CHOICE!"=="10" set "TARGET=watch"
if /i "!CHOICE!"=="11" set "TARGET=obfuscate"
if /i "!CHOICE!"=="12" set "TARGET=language"
rem a link passed on the command line is fetched, not opened as a path
if /i "!CHOICE:~0,4!"=="http" set "TARGET=linkdirect"
if /i "!CHOICE:~0,4!"=="www." set "TARGET=linkdirect"
if /i "!CHOICE!"=="Q" set "TARGET=quit"
if not defined TARGET set "TARGET=badchoice"
if "!TARGET!"=="linkdirect" set "LINKFROMCHOICE=1"
endlocal & set "TARGET=%TARGET%" & set "LINKFROMCHOICE=%LINKFROMCHOICE%"
goto %TARGET%

:badchoice
if "%DEOB_LANG%"=="en" (
  call :showtext bad-choice-en
  timeout /t 3 >nul
  goto menu
)
echo [!] 這裡只收選單編號或連結，不收路徑。
echo     要還原檔案請按 1，下一個「請給檔案或資料夾路徑」再貼路徑。
echo     Windows 複製路徑帶來的引號留著沒關係，會自動幫你去掉。
timeout /t 3 >nul
goto menu

:readme
start "" "%ROOT%README.md"
goto done

:quit
exit /b 0

:oneclick
set "DEOB_CALLER=START"
set "ONEGOT="
:oneclickloop
if "%~1"=="" goto oneclickend
set "ONEGOT=1"
rem CALL expands percent signs a second time; hand the path over in the environment.
set "DEOB_INPUT=%~f1"
call "%ROOT%auto-decompile.bat"
if errorlevel 1 set "AD_RC=%ERRORLEVEL%"
shift
goto oneclickloop
:oneclickend
if defined ONEGOT goto oneclickrc
rem kept out of a parenthesised block on purpose: %ERRORLEVEL% inside ( ... ) is
rem expanded when cmd parses the block, i.e. before the call has run.
set "DEOB_INPUT="
call "%ROOT%auto-decompile.bat"
if errorlevel 1 set "AD_RC=%ERRORLEVEL%"
:oneclickrc
set "RC=%AD_RC%"
goto done

:tools
echo.
echo --- 本機可用工具（內建／已安裝）--------------------------------
if exist "%ROOT%auto_tool_launcher.js" (
  node "%ROOT%auto_tool_launcher.js" --tools
) else (
  echo [X] 找不到 auto_tool_launcher.js
)
echo.
echo --- python 派工腳本 -------------------------------------------
set "RC=0"
python "%ROOT%auto-decompile.py" --list 2>nul || py -3 "%ROOT%auto-decompile.py" --list
if errorlevel 1 set "RC=%ERRORLEVEL%"
goto done

:preflight
echo.
set "RC=0"
if not exist "%ROOT%auto_tool_launcher.js" (
  echo [X] 找不到 auto_tool_launcher.js，這個資料夾不完整。
  set "RC=2"
  goto done
)
node "%ROOT%auto_tool_launcher.js" --preflight
if errorlevel 1 set "RC=%ERRORLEVEL%"
if exist "%ROOT%compatibility_check.py" python "%ROOT%compatibility_check.py"
if errorlevel 1 set "RC=%ERRORLEVEL%"
goto done

:plain
set "PLAINASK=1"
set "RC=0"
:plainloop
if "%~1"=="" goto plainend
set "PLAINASK="
node "%ROOT%deobx.js" "%~f1" --pause
if errorlevel 1 set "RC=%ERRORLEVEL%"
shift
goto plainloop
:plainend
if defined PLAINASK node "%ROOT%deobx.js" --pause
if errorlevel 1 set "RC=%ERRORLEVEL%"
goto done

:fetch
echo.
call :showtext fetch
echo.
node "%ROOT%auto_tool_launcher.js" --provision
set "RC=%ERRORLEVEL%"
goto done

:link
echo.
call :showtext link
echo.
set "LINKSCHEME="
set "LINKFROMCHOICE="
set "URL="
set /p "URL=請貼上連結: "
if not defined URL goto menu
setlocal EnableDelayedExpansion
set "LINKTARGET="
if /i "!URL:~0,4!"=="http" set "LINKTARGET=linkrun"
if /i "!URL:~0,4!"=="www." set "LINKTARGET=linkwww"
endlocal & set "LINKTARGET=%LINKTARGET%"
if not defined LINKTARGET (
  echo [!] 這看起來不是連結：必須以 http:// 或 https:// 或 www. 開頭。
  goto menu
)
if "%LINKTARGET%"=="linkrun" goto linkrun
goto linkwww

:linkwww
set "LINKSCHEME=https://"
goto linkrun

:linkdirect
goto linkrun

:linkrun
setlocal EnableDelayedExpansion
if defined LINKFROMCHOICE set "URL=!CHOICE:"=!"
if defined LINKSCHEME set "URL=!LINKSCHEME!!URL!"
rem A pasted URL may arrive with Copy-as-path quotes; they are not URL bytes.
set "URL=!URL:"=!"
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
set "RC=2"
set "PYCMD="
where python >nul 2>nul
if not errorlevel 1 set "PYCMD=python"
if not defined PYCMD (
  where py >nul 2>nul
  if not errorlevel 1 set "PYCMD=py -3"
)
if not defined PYCMD (
  echo [X] 找不到 Python 3，無法抓取連結。
  echo     裝好 Python 後選單按 1 就能直接還原本地檔案。
  goto done
)
%PYCMD% "%ROOT%auto-decompile.py" "!URL!"
set "RC=%ERRORLEVEL%"
endlocal & set "RC=%RC%" & set "LINKFROMCHOICE="
goto done

:runtimes
call :checkruntimes
if not defined NEED (
  echo [OK] node / python / java 本機都有, 不需要抓取。
  set "RC=0"
  goto menu
)
echo.
echo 從各家官方網站抓取可攜版 ZIP：需要的是%NEED%，會解到
echo   %RT%
echo 不會安裝到系統、也不改系統 PATH，只有這個視窗用得到；
echo 把那個資料夾刪掉就等於沒裝過。
call :getruntimes
call :checkruntimes
if defined NEED (
  echo [X] 仍缺少:%NEED%
  set "RC=2"
) else (
  echo [OK] node / python / java 現在都可用。
  set "RC=0"
  goto menu
)
goto done

:shortcut
echo.
if "%DEOB_LANG%"=="en" (
  echo This copies the folder to your Documents\LuaRestore folder and puts a
  echo Revelune shortcut on the Desktop. Only that same-name shortcut is replaced.
  echo Use this after extracting a new package. Existing files are backed up first.
) else (
  echo 會把這個資料夾複製到  %USERPROFILE%\Documents\LuaRestore （只寫入檔案，
  echo 不會刪除那裡已有的東西），並在桌面放一個新月商標圖示的
  echo Revelune.lnk，之後拖檔案到捷徑就能還原。
  echo 只有同名捷徑會被取代。剛解壓到新電腦、或想重新整理安裝時用這個。
)
set "REFRESH="
if exist "%USERPROFILE%\Documents\LuaRestore\Deobfuscator-Luraph-V15-master\START.bat" (
  if "%DEOB_LANG%"=="en" echo [!] An install already exists. Without -Refresh it will not be updated.
  if not "%DEOB_LANG%"=="en" echo [!] 已有安裝：不加 -Refresh 就不更新，版本可能不同。
  if "%DEOB_LANG%"=="en" set /p "REFRESH=Update the existing install? A backup is made first. [y/N]: "
  if not "%DEOB_LANG%"=="en" set /p "REFRESH=要更新嗎？先備份舊版。 [y/N]: "
)
set "PSARGS="
setlocal EnableDelayedExpansion
if /i "!REFRESH!"=="y" set "PSARGS=-Refresh"
endlocal & set "PSARGS=%PSARGS%"
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%tools\make-shortcut.ps1" %PSARGS%
set "RC=%ERRORLEVEL%"
goto done

:watch
echo.
call :showtext watch
echo.
set "INBOX="
set /p "INBOX=收件資料夾（直接按 Enter 用 %ROOT%inbox）: "
rem Copy-as-path quotes are syntax, not part of a Windows folder name.
if not defined INBOX set "INBOX=%ROOT%inbox"
setlocal EnableDelayedExpansion
set "INBOX=!INBOX:"=!"
set "KEEP="
set /p "KEEP=原件要留在原位嗎？跑過的檔會記在 processed 清單不去搬檔 [y/N]: "
echo.
echo 開始監控 "!INBOX!" ...
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
rem watch mode must print each pickup the moment it happens, not when the buffer fills
set "PYTHONUNBUFFERED=1"
set "RC=2"
set "PYCMD="
where python >nul 2>nul
if not errorlevel 1 set "PYCMD=python"
if not defined PYCMD (
  where py >nul 2>nul
  if not errorlevel 1 set "PYCMD=py -3"
)
if not defined PYCMD (
  echo [X] 找不到 Python 3，監控模式無法啟動。
  echo     裝好 Python 後選單按 1 就能直接還原本地檔案。
  goto done
)
if /i "!KEEP!"=="y" (
  %PYCMD% "%ROOT%auto-decompile.py" --watch "!INBOX!" --keep-inbox
) else (
  %PYCMD% "%ROOT%auto-decompile.py" --watch "!INBOX!"
)
set "RC=%ERRORLEVEL%"
endlocal & set "RC=%RC%"
goto done

:obfuscate
echo.
call :showtext obfuscate
echo.
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
set "RC=2"
set "PYCMD="
call :findpy
if not defined PYCMD (
  echo [X] 找不到 Python 3，無法啟動混淆器。
  echo     裝好 Python 後選單按 1 還是能直接還原本地檔案。
  goto done
)
rem the engine names and the measured restore level of each one come from the tool
rem itself, so this list can never drift from what [11] actually offers.
%PYCMD% "%ROOT%auto-obfuscate.py" --list
echo.
setlocal EnableDelayedExpansion
set "IN="
set /p "IN=請給要混淆的檔案或資料夾（按 Enter 回選單）: "
if not defined IN (
  endlocal
  goto menu
)
set "IN=!IN:"=!"
set "ENG=prometheus"
set /p "ENG=要用哪一組？按 Enter 就用 prometheus : "
set "ENG=!ENG:"=!"
set "LVL=2"
set /p "LVL=強度 1 2 3 4，按 Enter 就用 2 : "
set "LVL=!LVL:"=!"
echo.
%PYCMD% "%ROOT%auto-obfuscate.py" "!IN!" --engine "!ENG!" --level "!LVL!"
set "RC=%ERRORLEVEL%"
endlocal & set "RC=%RC%"
goto done

rem ---- [12] menu language ---------------------------------------------------------------
rem Switching only changes how this menu and the tool's own report headers are worded. It is not
rem a translation of the engine output: the Python dispatcher still prints Chinese, and saying so
rem here is the whole point of the notice file - a language switch that quietly left half the
rem output untranslated would be a false claim about the feature.
:language
echo.
call :showtext lang-current
echo     %DEOB_LANG%  ^|  %LANGFILE%
echo.
set "LANGANS="
if "%DEOB_LANG%"=="en" set /p "LANGANS=New menu language (en or zh, Enter keeps it): "
if not "%DEOB_LANG%"=="en" set /p "LANGANS=新的選單語言（en 或 zh，按 Enter 維持現在）: "
call :normlang
set "DEOB_LANG=%LANGSET%"
call :writelang
goto menu

:done
rem success closes the window on its own; anything else stays open to be read.
rem DEOB_KEEP_OPEN=1 keeps the window open even on success.
if not defined RC set "RC=0"
echo.
if not "%RC%"=="0" goto donewait
if "%DEOB_KEEP_OPEN%"=="1" goto donewait
echo [OK] 處理結束（代碼 0）不代表完整還原；請開啟結果檔，看最前面的狀態。3 秒後自動關閉。
ping -n 4 127.0.0.1 >nul
exit /b 0

:donewait
echo 作業結束（代碼 %RC%）: 有東西沒成功，先看上面的說明。按任意鍵關閉這個視窗 . . .
pause >nul
exit /b %RC%

rem ---- subroutines ----------------------------------------------------------
:langinit
rem an inherited DEOB_LANG wins over the stored file: a scripted or piped run can pick the
rem language without answering a prompt, and cmd only serves the first set /p from a pipe, so
rem the prompt would otherwise eat the menu choice. The file stays untouched by an inherited
rem value - only the first-run answer and [12] write it.
set "LANGSET=%DEOB_LANG%"
set "DEOB_LANG=zh"
if /i "%LANGSET%"=="en" set "DEOB_LANG=en"
if /i "%LANGSET%"=="en" goto :eof
if /i "%LANGSET%"=="zh" goto :eof
rem below the inherited value: read the stored choice, anything unrecognised asks again
set "LANGSET="
if exist "%LANGFILE%" for /f "usebackq tokens=1 delims= " %%L in ("%LANGFILE%") do set "LANGSET=%%L"
if /i "%LANGSET%"=="en" set "DEOB_LANG=en"
if /i "%LANGSET%"=="en" goto :eof
if /i "%LANGSET%"=="zh" goto :eof
call :asklang
set "DEOB_LANG=%LANGSET%"
call :writelang
goto :eof

:writelang
rem one place writes the setting, so [12] and the first run cannot store it differently, and only
rem ever en or zh: `echo %LANGSET%` with nothing in the variable would store "ECHO is on." instead
if not "%LANGSET%"=="en" if not "%LANGSET%"=="zh" set "LANGSET=zh"
for %%D in ("%LANGFILE%\..") do set "LANGDIR=%%~fD"
if not exist "%LANGDIR%" mkdir "%LANGDIR%"
>"%LANGFILE%" echo %LANGSET%
goto :eof

:asklang
echo.
call :showtext lang-ask
set "LANGANS="
set /p "LANGANS=en or zh  ／  要英文或中文（按 Enter 用中文）: "
call :normlang
goto :eof

:normlang
rem en/zh only; anything else keeps the current choice, so a stray Enter never clears the setting
setlocal EnableDelayedExpansion
set "LANGSET=!LANGANS!"
if /i "!LANGSET:~0,2!"=="en" set "LANGSET=en"
if /i "!LANGSET:~0,2!"=="zh" set "LANGSET=zh"
if not "!LANGSET!"=="en" if not "!LANGSET!"=="zh" set "LANGSET=!DEOB_LANG!"
endlocal & set "LANGSET=%LANGSET%"
goto :eof

:showtext
rem prints Documentation\texts\<name>.txt; the menu's Chinese paragraphs live in
rem those files so cmd never has to parse them as code.
if not exist "%ROOT%Documentation\texts\%~1.txt" (
  echo [!] 說明文字檔缺少: Documentation\texts\%~1.txt
  goto :eof
)
type "%ROOT%Documentation\texts\%~1.txt"
goto :eof

:checkruntimes
set "NEED="
where node >nul 2>nul || set "NEED=%NEED% node"
where python >nul 2>nul || where py >nul 2>nul || set "NEED=%NEED% python"
where java >nul 2>nul || set "NEED=%NEED% java"
goto :eof

:findpy
rem python and py -3 are the same interpreter; only one of them is on PATH.
set "PYCMD="
where python >nul 2>nul
if not errorlevel 1 set "PYCMD=python"
if not defined PYCMD (
  where py >nul 2>nul
  if not errorlevel 1 set "PYCMD=py -3"
)
goto :eof

:getruntimes
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%tools\fetch-runtimes.ps1" -Want "%NEED%"
if exist "%RT%\node" set "PATH=%RT%\node;%PATH%"
if exist "%RT%\python" set "PATH=%RT%\python;%PATH%"
if exist "%RT%\java\bin" set "PATH=%RT%\java\bin;%PATH%"
echo.
echo [檢查] 這個視窗現在可用:
where node >nul 2>nul && echo   node   OK
where python >nul 2>nul && echo   python OK
where java >nul 2>nul && echo   java   OK
echo   (沒列出的仍然缺, 主鏈會自動跳過需要它的工具)
goto :eof

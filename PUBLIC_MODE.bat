@echo off
rem PUBLIC_MODE.bat - conservative public entry: static, no Desktop copies, no downloads.
rem Arguments go straight to Python in one process boundary. Do not rebuild a command
rem line from individual arguments: cmd would reinterpret quoted paths containing
rem &, |, ^ or <>. Python receives argv and dispatches without a shell.
chcp 65001 <nul >nul
setlocal EnableExtensions DisableDelayedExpansion
set "DEOB_PUBLIC_MODE=1"
set "DEOB_STATIC_ONLY=1"
set "DEOB_DESKTOP=0"
set "DEOB_PROVISION=0"
set "ROOT=%~dp0"
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
set "PY="
where python >nul 2>nul
if not errorlevel 1 set "PY=python"
if not defined PY (
  where py >nul 2>nul
  if not errorlevel 1 set "PY=py -3"
)
if not defined PY (
  echo [X] Python 3 not found. Install Python 3.10 or newer, then run this file again.
  exit /b 2
)
if not exist "%ROOT%public_mode.py" (
  echo [X] public_mode.py not found next to this BAT. Keep the package together.
  exit /b 2
)
echo [PUBLIC_MODE] Static-only: input is NOT executed; no Desktop copies; no tool downloads.
echo [PUBLIC_MODE] 純靜態：不執行輸入、不複製到桌面、不下載工具。

if not "%~1"=="" goto run
set "FILE="
set /p "FILE=Enter or drag a Lua file or folder: "
if not defined FILE exit /b 2
rem Windows filenames cannot contain quotes; remove Copy-as-path quotes before
rem adding the one quoting pair used for the Python argument.
set "FILE=%FILE:"=%"
%PY% "%ROOT%public_mode.py" "%FILE%"
endlocal & exit /b %ERRORLEVEL%

:run
%PY% "%ROOT%public_mode.py" %*
endlocal & exit /b %ERRORLEVEL%

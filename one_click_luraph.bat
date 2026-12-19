@echo off
rem One-click launcher. Existing project files are not deleted or replaced.
chcp 65001 >nul
setlocal EnableExtensions DisableDelayedExpansion
set "ROOT=%~dp0"
cd /d "%ROOT%"

echo.
echo ============================================================
echo   REVELUNE - one click auto tool launcher
echo ============================================================
echo.
echo [!] WARNING: the default analysis may execute your script.
echo     Use only trusted files. For untrusted files, run PUBLIC_MODE.bat instead.
echo     PUBLIC_MODE is static-only, makes no Desktop copies, and downloads nothing.
echo.

echo [1/2] Checking environment and bundled tools...
where node >nul 2>nul
if errorlevel 1 (
  echo [X] Node.js was not found. Node.js 18+ is required by the main launcher.
  echo     Install Node.js 18 or newer, then run this BAT again.
  echo.
  pause
  exit /b 2
)

node "%ROOT%auto_tool_launcher.js" %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo [X] Auto launcher stopped with code %RC%.
  pause
  exit /b %RC%
)
exit /b 0

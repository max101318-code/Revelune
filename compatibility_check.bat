@echo off
setlocal
python "%~dp0compatibility_check.py" %*
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" echo Compatibility check finished with code %RC%.
pause
exit /b %RC%

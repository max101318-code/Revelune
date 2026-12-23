@echo off
rem Drag one or more protected scripts (or a folder) onto this file.
node "%~dp0deob.js" %*
rem Started from Explorer: keep the window open so that the result can be read.
echo %cmdcmdline% | find /i "/c" >nul && pause

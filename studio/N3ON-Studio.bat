@echo off
title N3ON Studio v2.0 Desktop Launcher
cd /d "%~dp0"

set "NODE_BIN=%~dp0.tools\node-v22.14.0-win-x64\node.exe"
set "ELECTRON_BIN=%~dp0node_modules\electron\dist\electron.exe"

if exist "%ELECTRON_BIN%" (
  echo [N3ON Studio] Dang mo ung dung Desktop (Electron)...
  start "" "%ELECTRON_BIN%" "%~dp0."
  exit /b 0
)

echo [N3ON Studio] Dang khoi dong backend server...
start /B "" "%NODE_BIN%" "%~dp0server\index.js"
timeout /t 2 /nobreak >nul

where msedge >nul 2>&1
if %ERRORLEVEL%==0 (
  start "" msedge --app=http://127.0.0.1:3847 --window-size=1440,900
  exit /b 0
)
start "" http://127.0.0.1:3847

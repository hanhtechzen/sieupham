@echo off
setlocal
title N3ON Studio v2.0 Desktop Launcher
cd /d "%~dp0"

rem Thu tu: tim Node -> cai thu vien -> build giao dien -> moi mo Electron / trinh duyet.
rem (Mo Electron truoc khi co dist\index.html se ra cua so trang "Cannot GET /".)

rem Node: ban dong goi trong .tools, neu khong co thi dung Node da cai tren may (PATH).
set "NODE_BIN=%~dp0.tools\node-v22.14.0-win-x64\node.exe"
if not exist "%NODE_BIN%" (
  for /f "delims=" %%N in ('where node 2^>nul') do (
    set "NODE_BIN=%%N"
    goto :node_found
  )
  echo [N3ON Studio] Khong tim thay Node.js. Cai Node 20+ tu https://nodejs.org roi chay lai.
  pause
  exit /b 1
)
:node_found

rem npm di kem dung ban Node vua chon (ban Node portable trong .tools co san npm.cmd).
for %%I in ("%NODE_BIN%") do set "NODE_DIR=%%~dpI"
set "PATH=%NODE_DIR%;%PATH%"
set "NPM_CMD=%NODE_DIR%npm.cmd"
if not exist "%NPM_CMD%" set "NPM_CMD=npm"

if not exist "%~dp0node_modules\express" (
  echo [N3ON Studio] Chua cai thu vien. Dang chay "npm install"...
  call "%NPM_CMD%" install --no-audit --no-fund
  if errorlevel 1 (
    echo [N3ON Studio] npm install that bai.
    pause
    exit /b 1
  )
)

if not exist "%~dp0dist\index.html" (
  echo [N3ON Studio] Dang build giao dien lan dau...
  "%NODE_BIN%" "%~dp0scripts\build-web.mjs"
  if errorlevel 1 (
    echo [N3ON Studio] Build giao dien that bai.
    pause
    exit /b 1
  )
)

set "ELECTRON_BIN=%~dp0node_modules\electron\dist\electron.exe"
if exist "%ELECTRON_BIN%" (
  echo [N3ON Studio] Dang mo ung dung Desktop ^(Electron^)...
  start "" "%ELECTRON_BIN%" "%~dp0."
  exit /b 0
)

echo [N3ON Studio] Dang khoi dong backend server...
start "N3ON Studio API" /B "%NODE_BIN%" "%~dp0server\index.js"
timeout /t 2 /nobreak >nul

where msedge >nul 2>&1
if %ERRORLEVEL%==0 (
  start "" msedge --app=http://127.0.0.1:3847 --window-size=1440,900
  exit /b 0
)
start "" http://127.0.0.1:3847

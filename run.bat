@echo off
setlocal
cd /d "%~dp0"
set "LOG=%~dp0bincare-run.log"
set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"

echo ===== BinCare launcher - %date% %time% ===== >> "%LOG%"

where node >nul 2>nul
if errorlevel 1 goto nonode

for /f "delims=" %%v in ('node -v 2^>nul') do echo Node.js version: %%v >> "%LOG%"

if not exist node_modules goto install
if not exist "node_modules\electron\dist\electron.exe" goto repairelectron
goto start

:install
echo Installing libraries with fast mirror, please wait 1-3 minutes...
echo npm install (first time)... >> "%LOG%"
call npm install --registry=https://registry.npmmirror.com >> "%LOG%" 2>&1
if errorlevel 1 goto installfail
if not exist "node_modules\electron\dist\electron.exe" goto repairelectron
goto start

:repairelectron
echo Downloading Electron engine again with fast mirror...
echo npm install electron... >> "%LOG%"
call npm install electron --registry=https://registry.npmmirror.com >> "%LOG%" 2>&1
if errorlevel 1 goto installfail
if not exist "node_modules\electron\dist\electron.exe" goto electronmissing
goto start

:start
echo Starting BinCare... (keep this window open, the app opens in a few seconds)
call npm run dev >> "%LOG%" 2>&1
echo Exit code: %errorlevel%
echo.
echo BinCare closed. All details were saved to: bincare-run.log
echo If the app did not open, send the content of bincare-run.log to the developer.
echo.
pause
exit /b

:electronmissing
echo.
echo [ERROR] Electron engine is still missing after retry.
echo Open the file  bincare-run.log  in this folder and send its content to the developer.
echo.
pause
exit /b

:installfail
echo.
echo [ERROR] Installation failed.
echo Open the file  bincare-run.log  in this folder and send its content to the developer.
echo.
pause
exit /b

:nonode
echo.
echo [ERROR] Node.js is not installed.
echo 1. Download Node.js LTS from:  https://nodejs.org
echo 2. Install it (click Next...).
echo 3. Close this window and run run.bat again.
echo.
pause

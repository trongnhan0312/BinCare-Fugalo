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
echo Installing libraries with fast mirror, please wait 1-5 minutes (large download)...
echo npm install (first time, fast mirror)... >> "%LOG%"
call npm install --registry=https://registry.npmmirror.com --fetch-retries=5 --fetch-timeout=600000 >> "%LOG%" 2>&1
if errorlevel 1 goto installretry
if not exist "node_modules\electron\dist\electron.exe" goto repairelectron
goto start

:installretry
echo Fast mirror install failed. Retrying with the official npm registry...
echo npm install (retry, official registry)... >> "%LOG%"
call npm install --registry=https://registry.npmjs.org --fetch-retries=5 --fetch-timeout=600000 >> "%LOG%" 2>&1
if errorlevel 1 goto installfail
if not exist "node_modules\electron\dist\electron.exe" goto repairelectron
goto start

:repairelectron
echo.
echo Downloading Electron engine again with fast mirror...
echo npm rebuild electron (fast mirror)... >> "%LOG%"
call npm rebuild electron >> "%LOG%" 2>&1
if exist "node_modules\electron\dist\electron.exe" goto start
echo Rebuild failed. Clearing cache and forcing a fresh Electron install...
if exist "%LOCALAPPDATA%\electron\Cache" rmdir /s /q "%LOCALAPPDATA%\electron\Cache"
if exist "node_modules\electron" rmdir /s /q "node_modules\electron"
echo npm install electron (fresh, fast mirror)... >> "%LOG%"
call npm install electron --registry=https://registry.npmmirror.com --fetch-retries=5 --fetch-timeout=600000 >> "%LOG%" 2>&1
if exist "node_modules\electron\dist\electron.exe" goto start
echo Fast mirror failed. Trying the official GitHub download source...
set "ELECTRON_MIRROR="
echo npm install electron (official source)... >> "%LOG%"
call npm install electron --force --registry=https://registry.npmjs.org --fetch-retries=5 --fetch-timeout=600000 >> "%LOG%" 2>&1
if exist "node_modules\electron\dist\electron.exe" goto start
echo.
echo [ERROR] Electron engine is still missing after retry.
echo 1. Make sure this computer has a working internet connection.
echo 2. Allow downloads in firewall / antivirus (electron.exe is ~100 MB).
echo 3. Close this window and run run.bat again.
echo 4. If it still fails, open the file  bincare-run.log  in this folder and send its content to the developer.
echo.
pause
exit /b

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

:installfail
if exist "node_modules\electron" goto repairelectron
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

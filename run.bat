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
goto checkchrome

:install
echo Installing libraries with fast mirror, please wait 1-5 minutes (large download)...
echo npm install (first time, fast mirror)... >> "%LOG%"
call npm install --registry=https://registry.npmmirror.com --fetch-retries=5 --fetch-timeout=600000 >> "%LOG%" 2>&1
if errorlevel 1 goto installretry
REM npm 11+ blocks postinstall scripts by default; approve them so Electron can install
call npm approve-scripts --all >> "%LOG%" 2>&1
if not exist "node_modules\electron\dist\electron.exe" goto repairelectron
goto checkchrome

:installretry
echo Fast mirror install failed. Retrying with the official npm registry...
echo npm install (retry, official registry)... >> "%LOG%"
call npm install --registry=https://registry.npmjs.org --fetch-retries=5 --fetch-timeout=600000 >> "%LOG%" 2>&1
if errorlevel 1 goto installfail
call npm approve-scripts --all >> "%LOG%" 2>&1
if not exist "node_modules\electron\dist\electron.exe" goto repairelectron
goto checkchrome

:repairelectron
echo.
echo Downloading Electron engine again with fast mirror...
REM Make sure postinstall scripts are allowed first
call npm approve-scripts --all >> "%LOG%" 2>&1
echo npm rebuild electron (fast mirror)... >> "%LOG%"
call npm rebuild electron >> "%LOG%" 2>&1
if exist "node_modules\electron\dist\electron.exe" goto checkchrome
echo Rebuild failed. Downloading Electron binary directly (this works on all Node versions)...
if not exist "node_modules\electron" mkdir "node_modules\electron"
if not exist "node_modules\electron\dist" mkdir "node_modules\electron\dist"

REM Read the exact Electron version that is installed (no hardcoding)
for /f "delims=" %%v in ('node -e "process.stdout.write(require('./node_modules/electron/package.json').version)"') do set "EVERSION=%%v"
if not defined EVERSION set "EVERSION=31.7.7"
set "EZIP=%TEMP%\electron-v%EVERSION%-win32-x64.zip"

echo Downloading electron-v%EVERSION%-win32-x64.zip from fast mirror...
echo download zip (fast mirror)... >> "%LOG%"
curl -L --retry 3 --connect-timeout 30 -o "%EZIP%" "https://npmmirror.com/mirrors/electron/%EVERSION%/electron-v%EVERSION%-win32-x64.zip" >> "%LOG%" 2>&1
if errorlevel 1 goto downloadgithub
call :extractzip
if errorlevel 1 goto downloadgithub
goto checkchrome

:downloadgithub
echo Fast mirror failed. Trying the official GitHub download source...
echo download zip (github)... >> "%LOG%"
curl -L --retry 3 --connect-timeout 30 -o "%EZIP%" "https://github.com/electron/electron/releases/download/v%EVERSION%/electron-v%EVERSION%-win32-x64.zip" >> "%LOG%" 2>&1
if errorlevel 1 goto electronfail
call :extractzip
if errorlevel 1 goto electronfail
goto checkchrome

:extractzip
if not exist "%EZIP%" exit /b 1
echo Extracting Electron engine...
echo extract zip... >> "%LOG%"
powershell -NoProfile -Command "Expand-Archive -LiteralPath '%EZIP%' -DestinationPath '%~dp0node_modules\electron\dist' -Force" >> "%LOG%" 2>&1
if not exist "node_modules\electron\dist\electron.exe" exit /b 1
REM Tell the electron npm package where the binary lives
node -e "require('fs').writeFileSync('node_modules/electron/path.txt','electron.exe')" >> "%LOG%" 2>&1
node -e "const fs=require('fs');fs.writeFileSync('node_modules/electron/dist/version','v'+require('./node_modules/electron/package.json').version)" >> "%LOG%" 2>&1
exit /b 0

:electronfail
echo.
echo [ERROR] Electron engine is still missing after retry.
echo 1. Make sure this computer has a working internet connection.
echo 2. Allow downloads in firewall / antivirus (electron.exe is ~100 MB).
echo 3. Close this window and run run.bat again.
echo 4. If it still fails, open the file  bincare-run.log  in this folder and send its content to the developer.
echo.
pause
exit /b

:checkchrome
REM Tu dong kiem tra & cai dat moi truong Python .venv + Camoufox neu chua co
if not exist ".venv\Scripts\python.exe" (
    echo.
    echo [INFO] Dang khoi tao moi truong Python + Camoufox cho lan chay dau tien...
    call "%~dp0setup-camoufox-win.bat" --nopause >> "%LOG%" 2>&1
)
REM Inform early if Google Chrome is missing — the app prefers Chrome, falls back to Edge,
REM and auto-downloads Chromium (toggle in Settings > Trình duyệt) when neither exists.
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" goto start
if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" goto start
REM Chrome cài theo từng người dùng (không cần quyền admin) nằm trong thư mục LocalAppData
if exist "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe" goto start

echo.
echo [INFO] Google Chrome was not found on this PC.
echo BinCare prefers Google Chrome. If this PC has neither Chrome nor Edge,
echo the app will auto-download Chromium (Settings > Trình duyệt) so all features work.
echo.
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

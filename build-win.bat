@echo off
setlocal
cd /d "%~dp0"
set "LOG=%~dp0bincare-build.log"
set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
set "ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/"

echo ===== BinCare build - %date% %time% ===== >> "%LOG%"
echo.
echo Building BinCare installer... (first time downloads Electron ~110 MB)
echo.

echo npm install (ensure libraries)... >> "%LOG%"
call npm install --no-audit --no-fund >> "%LOG%" 2>&1
if errorlevel 1 goto fail

echo building app with electron-vite... >> "%LOG%"
call npm run build >> "%LOG%" 2>&1
if errorlevel 1 goto fail

echo packaging installer with electron-builder... >> "%LOG%"
call npx electron-builder --win nsis >> "%LOG%" 2>&1
if errorlevel 1 goto fail

echo.
echo ============================================================
echo  DONE! Installer created:  dist\BinCare Setup 1.0.0.exe
echo.
echo  Copy that .exe file to any Windows PC (64-bit) and install.
echo  Users do NOT need Node.js - only the .exe.
echo ============================================================
echo.
pause
exit /b 0

:fail
echo.
echo [ERROR] Build failed. See the messages above or the file: bincare-build.log
echo.
pause

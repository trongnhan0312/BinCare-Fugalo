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

echo packaging standalone BinCare.exe with electron-builder... >> "%LOG%"
call npx electron-builder --win portable >> "%LOG%" 2>&1
if errorlevel 1 goto fail

where go >nul 2>nul
if not errorlevel 1 (
  echo building Update.exe with Go... >> "%LOG%"
  pushd updater
  set GOOS=windows
  set GOARCH=amd64
  go build -ldflags="-s -w" -o ..\dist\Update.exe . >> "%LOG%" 2>&1
  popd
)

echo.
echo ============================================================
echo  DONE! Files created:
echo    - dist\BinCare.exe  (bam vao la chay ngay)
echo    - dist\Update.exe   (bam vao de tu dong cap nhat ban moi)
echo ============================================================
echo.
pause
exit /b 0

:fail
echo.
echo [ERROR] Build failed. See the messages above or the file: bincare-build.log
echo.
pause

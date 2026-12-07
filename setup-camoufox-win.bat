@echo off
setlocal
cd /d "%~dp0"
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"

echo ============================================================
echo   BinCare - Cai dat moi truong Python + Camoufox cho Windows
echo ============================================================
echo.

set "PY_CMD="
where py >nul 2>nul
if not errorlevel 1 (
    py -3.12 -c "import sys; assert sys.version_info >= (3,11)" >nul 2>nul && set "PY_CMD=py -3.12"
    if not defined PY_CMD py -3.11 -c "import sys; assert sys.version_info >= (3,11)" >nul 2>nul && set "PY_CMD=py -3.11"
    if not defined PY_CMD py -3.13 -c "import sys; assert sys.version_info >= (3,11)" >nul 2>nul && set "PY_CMD=py -3.13"
)
if not defined PY_CMD (
    where python >nul 2>nul
    if not errorlevel 1 (
        python -c "import sys; assert sys.version_info >= (3,11)" >nul 2>nul && set "PY_CMD=python"
    )
)

if not defined PY_CMD (
    echo [LOI] Khong tim thay Python 3.11+ tren may Windows nay.
    echo Vui long tai va cai Python 3.12 tai: https://www.python.org/downloads/
    echo Luu y: Tich chon "Add python.exe to PATH" khi cai dat!
    echo.
    pause
    exit /b 1
)

echo [1/3] Tao moi truong ao .venv bang %PY_CMD%...
if not exist ".venv\Scripts\python.exe" (
    call %PY_CMD% -m venv .venv
    if errorlevel 1 goto fail
)

echo [2/3] Cai dat thu vien (camoufox[geoip], playwright, pyotp, httpx)...
call ".venv\Scripts\python.exe" -m pip install --upgrade pip
call ".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto fail

echo [3/3] Tai nhan trinh duyet Camoufox + GeoIP + fpgen...
call ".venv\Scripts\python.exe" -m camoufox fetch
if errorlevel 1 goto fail

echo.
echo ============================================================
echo   HOAN TAT! Camoufox da san sang chay tren Windows.
echo   Ban co the mo BinCare bang run.bat hoac file cai dat .exe
echo ============================================================
echo.
if /i not "%~1"=="--nopause" pause
exit /b 0

:fail
echo.
echo [LOI] Cai dat Camoufox that bai. Kiem tra ket noi mang va thu lai.
echo.
if /i not "%~1"=="--nopause" pause
exit /b 1

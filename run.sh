#!/usr/bin/env bash
# ===== BinCare launcher for macOS / Linux =====
set -euo pipefail
cd "$(dirname "$0")"
LOG="$(pwd)/bincare-run.log"
export ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"

log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" >> "$LOG"
}

log "===== BinCare launcher ====="

# Check Node.js
if ! command -v node &>/dev/null; then
  echo ""
  echo "[ERROR] Node.js is not installed."
  echo "  1. Download Node.js LTS from: https://nodejs.org"
  echo "  2. Install it."
  echo "  3. Close this terminal and run ./run.sh again."
  exit 1
fi

log "Node.js version: $(node -v)"

# macOS: Helper — remove quarantine + provenance flags to prevent XProtect from blocking Electron
remove_quarantine() {
  if [ "$(uname)" = "Darwin" ]; then
    xattr -rd com.apple.quarantine node_modules/ 2>/dev/null || true
    xattr -rd com.apple.provenance node_modules/ 2>/dev/null || true
  fi
}

# Install dependencies if needed
if [ ! -d "node_modules" ]; then
  echo "Installing libraries with fast mirror, please wait 1-5 minutes..."
  log "npm install (first time, fast mirror)..."
  npm install --registry=https://registry.npmmirror.com --fetch-retries=5 --fetch-timeout=600000 >> "$LOG" 2>&1 || {
    log "Fast mirror install failed. Retrying with official registry..."
    npm install --registry=https://registry.npmjs.org --fetch-retries=5 --fetch-timeout=600000 >> "$LOG" 2>&1 || {
      echo ""
      echo "[ERROR] Installation failed. See $LOG for details."
      exit 1
    }
  }
  # Remove quarantine IMMEDIATELY after install — before XProtect can delete framework files
  remove_quarantine
fi

# ---------- macOS: XProtect workaround ----------
# On macOS, XProtect silently deletes Electron Frameworks/ immediately after extraction.
# Fix: download zip manually, extract, then codesign ad-hoc BEFORE XProtect can scan.
if [ "$(uname)" = "Darwin" ]; then
  ELECTRON_DIR="node_modules/electron/dist"
  ELECTRON_APP="${ELECTRON_DIR}/Electron.app"
  FRAMEWORKS="${ELECTRON_APP}/Contents/Frameworks"

  # Detect if XProtect already deleted Frameworks or if Electron is missing entirely
  needs_restore=false
  if [ ! -d "$ELECTRON_APP" ]; then
    needs_restore=true
    log "Electron.app missing — will download fresh"
  elif [ ! -d "$FRAMEWORKS" ]; then
    needs_restore=true
    log "XProtect deleted Electron Frameworks — will re-download"
  fi

  if [ "$needs_restore" = true ]; then
    echo "⚠️  XProtect issue detected — downloading Electron binary manually..."

    # Get electron version from package.json
    E_VER=$(node -e "try{console.log(JSON.parse(require('fs').readFileSync('node_modules/electron/package.json','utf8')).version)}catch(e){console.log('31.7.7')}" 2>/dev/null)
    E_ARCH=$(uname -m)  # arm64 or x86_64
    if [ "$E_ARCH" = "arm64" ]; then
      E_ARCH="arm64"
    else
      E_ARCH="x64"
    fi
    log "Electron v${E_VER} for darwin-${E_ARCH}"

    # Download zip from mirror
    ZIP_URL="https://npmmirror.com/mirrors/electron/v${E_VER}/electron-v${E_VER}-darwin-${E_ARCH}.zip"
    ZIP_FILE="/tmp/electron-${E_VER}-darwin-${E_ARCH}.zip"

    if [ ! -f "$ZIP_FILE" ]; then
      echo "  Downloading Electron ${E_VER} (${E_ARCH})..."
      log "Downloading $ZIP_URL"
      curl -L -o "$ZIP_FILE" "$ZIP_URL" >> "$LOG" 2>&1
      if [ $? -ne 0 ]; then
        log "Download failed, trying official mirror..."
        ZIP_URL="https://github.com/electron/electron/releases/download/v${E_VER}/electron-v${E_VER}-darwin-${E_ARCH}.zip"
        curl -L -o "$ZIP_FILE" "$ZIP_URL" >> "$LOG" 2>&1
      fi
    fi

    # Clear old dist and extract
    rm -rf "$ELECTRON_DIR"
    mkdir -p "$ELECTRON_DIR"
    unzip -qo "$ZIP_FILE" -d "$ELECTRON_DIR" >> "$LOG" 2>&1

    # Codesign ad-hoc IMMEDIATELY — prevents XProtect from flagging the binary
    if command -v codesign &>/dev/null; then
      codesign --force --deep --sign - "$ELECTRON_APP" >> "$LOG" 2>&1 || true
      log "Applied ad-hoc codesign to Electron.app"
    fi

    # Remove quarantine + provenance flags
    xattr -rd com.apple.quarantine node_modules/ 2>/dev/null || true
    xattr -rd com.apple.provenance node_modules/ 2>/dev/null || true

    # Verify Frameworks exist after our workaround
    if [ ! -d "$FRAMEWORKS" ]; then
      echo "[ERROR] Electron Frameworks still missing after reinstall. Possible XProtect issue." >&2
      log "FATAL: Frameworks missing after manual install + codesign"
      exit 1
    fi

    echo "  Electron ${E_VER} installed and signed successfully."
  fi
fi

# ---------- Linux / general: Check Electron binary ----------
if [ "$(uname)" != "Darwin" ]; then
  if [ ! -f "node_modules/electron/dist/electron" ]; then
    echo "Electron engine missing — rebuilding..."
    log "npm rebuild electron..."
    npm rebuild electron >> "$LOG" 2>&1 || true
  fi
  if [ ! -f "node_modules/electron/dist/electron" ]; then
    echo "[ERROR] Electron engine still missing after rebuild. Try: npm install" >&2
    exit 1
  fi
fi

# macOS: Create path.txt if missing (required by electron-vite to find the binary)
if [ ! -f "node_modules/electron/path.txt" ]; then
  if [ -d "node_modules/electron/dist/Electron.app" ]; then
    printf 'Electron.app/Contents/MacOS/Electron' > "node_modules/electron/path.txt"
    log "Created node_modules/electron/path.txt for macOS"
  elif [ -f "node_modules/electron/dist/electron" ]; then
    printf 'electron' > "node_modules/electron/path.txt"
    log "Created node_modules/electron/path.txt for Linux"
  fi
fi

# Final quarantine cleanup (safety net)
remove_quarantine

# Check Google Chrome
CHROME_FOUND=false
if [ -d "/Applications/Google Chrome.app" ]; then
  CHROME_FOUND=true
elif command -v google-chrome &>/dev/null || command -v google-chrome-stable &>/dev/null; then
  CHROME_FOUND=true
elif [ -d "$HOME/Applications/Google Chrome.app" ]; then
  CHROME_FOUND=true
fi

if [ "$CHROME_FOUND" = false ]; then
  echo ""
  echo "[INFO] Google Chrome was not found on this machine."
  echo "  BinCare prefers Google Chrome. If this machine has no Chrome,"
  echo "  the app will auto-download Chromium (Settings > Trình duyệt)."
  echo ""
fi

# Start app
echo "Starting BinCare... (keep this terminal open, the app opens in a few seconds)"
npm run dev >> "$LOG" 2>&1
EXIT_CODE=$?

echo ""
echo "BinCare closed. All details were saved to: $LOG"
if [ $EXIT_CODE -ne 0 ]; then
  echo "If the app did not open, send the content of $LOG to the developer."
fi

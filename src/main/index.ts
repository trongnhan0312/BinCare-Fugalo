// ===== Điểm khởi động ứng dụng Electron =====

import { app, BrowserWindow, screen, shell } from 'electron'
import { join } from 'node:path'
import { flushSave, initStore, onStoreChange } from './store'
import { pushSnapshot, registerIpc } from './ipc'
import { stopAllJobs } from './automation/scheduler'
import { closeAllOpenContexts, closeCheckpointBrowser, requestStopAll } from './automation/browser'
import { ensureCamoufoxReady } from './automation/camoufoxAdapter'

function createWindow(): void {
  // Không mở cửa sổ to hơn màn hình làm việc — cửa sổ to hơn màn hình (màn hình nhỏ 1366x768/1280x720
  // hoặc Windows scale DPI) khiến dropdown/menu và nội dung mép phải/dưới nằm ngoài vùng nhìn thấy được.
  // workAreaSize đã trừ thanh tác vụ và tính theo đơn vị DIP khớp với kích thước cửa sổ.
  const wa = screen.getPrimaryDisplay().workAreaSize
  const width = Math.min(1420, wa.width)
  const height = Math.min(900, wa.height)
  const win = new BrowserWindow({
    width,
    height,
    minWidth: Math.min(1080, wa.width),
    minHeight: Math.min(700, wa.height),
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0b0f1a',
    title: 'BinCare',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  win.on('ready-to-show', () => win.show())

  // Mở liên kết ngoài bằng trình duyệt hệ thống, không cho mở cửa sổ mới bên trong app
  win.webContents.setWindowOpenHandler((details) => {
    if (/^https?:\/\//.test(details.url)) shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

const gotLock = app.requestSingleInstanceLock()

if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  app.whenReady().then(() => {
    app.setAppUserModelId('com.bincare.app')
    initStore()
    registerIpc()

    // Bất kỳ thay đổi dữ liệu nào cũng đẩy snapshot mới xuống giao diện
    onStoreChange(() => pushSnapshot())

    createWindow()

    // Tự động kiểm tra và tải sẵn Python 3.12 + Camoufox + GeoIP ở nền (không chặn giao diện)
    void ensureCamoufoxReady().catch(() => undefined)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', () => {
    requestStopAll()
    stopAllJobs()
    flushSave()
    void closeAllOpenContexts().catch(() => undefined)
    void closeCheckpointBrowser().catch(() => undefined)
  })
}

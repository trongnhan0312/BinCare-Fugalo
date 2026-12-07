// ===== Kiểm tra / cài đặt trình duyệt (Google Chrome, Edge, Chromium kèm sẵn của Playwright) =====
// App ưu tiên Google Chrome, rồi Edge, cuối cùng là Chromium kèm sẵn (tự tải khi bật cài đặt).
// Việc tải chạy ngay trong process chính bằng chính registry của playwright-core (không cần Node ngoài,
// không cần cài gói phụ) — tải 1 lần vào thư mục cache của Playwright rồi dùng mãi.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { addLog } from '../store'
import type { BrowserStatus } from '../types'

interface PlaywrightRegistry {
  installBrowsersForNpmInstall: (browsers: string[]) => Promise<void>
}

// Registry nội bộ của playwright-core — require lười trong try/catch để nếu phiên bản tương lai
// đổi chỗ/đổi API hàm này thì app vẫn chạy bình thường (chỉ mất tính năng tự tải, không crash lúc khởi động)
let cachedRegistry: PlaywrightRegistry | null | undefined

function getPlaywrightRegistry(): PlaywrightRegistry | null {
  if (cachedRegistry !== undefined) return cachedRegistry
  try {
    cachedRegistry = (require('playwright-core/lib/coreBundle') as { registry?: PlaywrightRegistry }).registry ?? null
  } catch {
    cachedRegistry = null
  }
  return cachedRegistry
}

type ProgressListener = (phase: 'downloading' | 'done' | 'error', message: string) => void
const progressListeners = new Set<ProgressListener>()

/** Đăng ký lắng nghe tiến trình tải Chromium (ipc dùng để đẩy xuống giao diện); trả về hàm hủy đăng ký. */
export function onBrowserInstallProgress(fn: ProgressListener): () => void {
  progressListeners.add(fn)
  return () => {
    progressListeners.delete(fn)
  }
}

function emit(phase: 'downloading' | 'done' | 'error', message: string): void {
  for (const fn of progressListeners) fn(phase, message)
}

// ---------- Phát hiện Chrome/Edge hệ thống ----------

const IS_WIN = process.platform === 'win32'
const IS_MAC = process.platform === 'darwin'
const IS_LINUX = process.platform === 'linux'

// Windows: dùng env variable để tìm Program Files
const EDGE_CANDIDATES_WIN: ReadonlyArray<readonly [string, string]> = [
  ['ProgramFiles(x86)', 'Microsoft/Edge/Application/msedge.exe'],
  ['ProgramFiles', 'Microsoft/Edge/Application/msedge.exe']
]
// macOS: Edge nằm trong /Applications
const EDGE_CANDIDATES_MAC = ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
// Linux: Edge thường nằm trong /opt 或 /usr/bin
const EDGE_CANDIDATES_LINUX = ['/opt/microsoft/msedge/msedge', '/usr/bin/microsoft-edge-stable', '/usr/bin/microsoft-edge']

function findSystemBrowser(): boolean {
  if (IS_WIN) {
    for (const [env, rel] of EDGE_CANDIDATES_WIN) {
      const base = process.env[env]
      if (!base) continue
      try {
        if (existsSync(join(base, rel))) return true
      } catch {
        // đường dẫn lạ — bỏ qua
      }
    }
  } else if (IS_MAC) {
    return firstExisting(EDGE_CANDIDATES_MAC) !== null
  } else if (IS_LINUX) {
    return firstExisting(EDGE_CANDIDATES_LINUX) !== null
  }
  return false
}

/** Trả về đường dẫn đầu tiên tồn tại trong danh sách (hoặc null). */
function firstExisting(paths: string[]): string | null {
  for (const p of paths) {
    try {
      if (existsSync(p)) return p
    } catch {
      // đường dẫn lạ — bỏ qua
    }
  }
  return null
}

// ---------- Tự phát hiện Google Chrome ở vị trí tùy chỉnh ----------

// Windows: các key registry Chrome đăng ký khi cài đặt
const CHROME_REG_KEYS: string[] = [
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe',
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe',
  'HKLM\\SOFTWARE\\Clients\\StartMenuInternet\\Google Chrome\\shell\\open\\command',
  'HKCU\\Software\\Clients\\StartMenuInternet\\Google Chrome\\shell\\open\\command'
]

// Windows: các vị trí Chrome hay được cài ở ổ đĩa khác
const CHROME_DRIVE_RELATIVES: string[] = [
  'Program Files/Google/Chrome/Application/chrome.exe',
  'Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'Google/Chrome/Application/chrome.exe'
]

/** Đọc giá trị mặc định (Default) của một key registry bằng reg.exe (Windows only). */
function regDefaultValue(key: string): string | null {
  if (!IS_WIN) return null
  try {
    const out = execFileSync('reg', ['query', key, '/ve'], { encoding: 'utf8', windowsHide: true, timeout: 1500 })
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/REG_(?:EXPAND_)?SZ\s+(.+)$/i)
      if (m) return m[1].trim()
    }
  } catch {
    // key không tồn tại — bỏ qua
  }
  return null
}

/** Tách đường dẫn .exe từ chuỗi lệnh mở Chrome (dạng: "C:\...\chrome.exe" -- "%1"). */
function extractExeFromCommand(value: string): string | null {
  const quoted = value.match(/^"([^"]+\.exe)"/i)
  if (quoted) return quoted[1]
  const bare = value.match(/^([^\s]+\.exe)/i)
  return bare ? bare[1] : null
}

// Cache kết quả 30 giây — tránh gọi lại liên tục
let cachedChromePath: string | null | undefined
let cachedChromePathAt = 0

/**
 * Tự tìm file Chrome ở mọi vị trí có thể (Windows/macOS/Linux).
 * Trả về đường dẫn đầu tiên tồn tại hoặc null.
 */
export function findChromeExecutable(): string | null {
  const now = Date.now()
  if (cachedChromePath !== undefined && now - cachedChromePathAt < 30000) {
    return cachedChromePath
  }
  let found: string | null = null

  if (IS_WIN) {
    // 1) Windows: Registry — bắt được cả Chrome cài vào thư mục tùy chỉnh
    for (const key of CHROME_REG_KEYS) {
      const raw = regDefaultValue(key)
      if (!raw) continue
      const p = key.includes('StartMenuInternet') ? extractExeFromCommand(raw) : raw
      if (p && existsSync(p)) {
        found = p
        break
      }
    }
    // 2) Windows: Thư mục mặc định (Program Files / (x86) / LocalAppData) + ổ đĩa khác
    if (!found) {
      for (const env of ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'] as const) {
        const base = process.env[env]
        if (!base) continue
        const p = join(base, 'Google/Chrome/Application/chrome.exe')
        if (existsSync(p)) {
          found = p
          break
        }
      }
    }
    if (!found) {
      const driveCandidates: string[] = []
      for (const drive of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
        const d = `${drive}:\\`
        if (!existsSync(d)) continue
        for (const rel of CHROME_DRIVE_RELATIVES) driveCandidates.push(join(d, rel))
      }
      found = firstExisting(driveCandidates)
    }
    // 3) Windows: PATH
    if (!found) {
      try {
        const out = execFileSync('where', ['chrome.exe'], { encoding: 'utf8', windowsHide: true, timeout: 1500 })
        const first = out.split(/\r?\n/)[0]?.trim()
        if (first && existsSync(first)) found = first
      } catch {
        // không có trong PATH
      }
    }
  } else if (IS_MAC) {
    // macOS: Ưu tiên ~/Applications, rồi /Applications, rồi PATH
    const macCandidates = [
      join(homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    ]
    found = firstExisting(macCandidates)
    // PATH (Chrome Homebrew)
    if (!found) {
      try {
        const out = execFileSync('which', ['google-chrome'], { encoding: 'utf8', timeout: 1500 })
        const first = out.split('\n')[0]?.trim()
        if (first && existsSync(first)) found = first
      } catch {
        // không có trong PATH
      }
    }
  } else if (IS_LINUX) {
    // Linux: các vị trí phổ biến trên Ubuntu/Debian/Fedora/Arch
    const linuxCandidates = [
      '/usr/bin/google-chrome-stable',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium-browser',
      '/usr/bin/chromium',
      '/snap/bin/chromium',
      '/opt/google/chrome/chrome'
    ]
    found = firstExisting(linuxCandidates)
  }

  cachedChromePath = found
  cachedChromePathAt = now
  return found
}

// ---------- Chromium kèm sẵn (Playwright) ----------

/** Revision Chromium mà playwright-core đang dùng (đọc từ browsers.json của package). */
function chromiumRevisions(): { chromium: string; headless: string } {
  try {
    const pkgDir = dirname(require.resolve('playwright-core/package.json'))
    const raw = readFileSync(join(pkgDir, 'browsers.json'), 'utf-8')
    const json = JSON.parse(raw) as { browsers: Array<{ name: string; revision: string }> }
    const rev = (name: string): string => json.browsers.find((b) => b.name === name)?.revision ?? ''
    return { chromium: rev('chromium'), headless: rev('chromium-headless-shell') }
  } catch {
    return { chromium: '', headless: '' }
  }
}

/** Thư mục cache của Playwright (có thể đổi bằng biến môi trường PLAYWRIGHT_BROWSERS_PATH). */
function browsersPath(): string {
  const envPath = process.env['PLAYWRIGHT_BROWSERS_PATH']
  if (envPath === '0') {
    try {
      return join(dirname(require.resolve('playwright-core/package.json')), '.local-browsers')
    } catch {
      // fallback xuống thư mục cache mặc định
    }
  } else if (envPath) {
    return envPath
  }
  if (IS_WIN) return join(process.env['LOCALAPPDATA'] || homedir(), 'ms-playwright')
  if (IS_MAC) return join(homedir(), 'Library/Caches/ms-playwright')
  // Linux: dùng XDG_CACHE_HOME hoặc ~/.cache
  return join(process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'ms-playwright')
}

/** Trạng thái hiện tại của môi trường trình duyệt. */
export function getBrowserStatus(): BrowserStatus {
  const revs = chromiumRevisions()
  const base = browsersPath()
  const chromiumDir = revs.chromium ? join(base, `chromium-${revs.chromium}`) : ''
  const headlessDir = revs.headless ? join(base, `chromium_headless_shell-${revs.headless}`) : ''
  // Playwright ghi file INSTALLATION_COMPLETE sau khi giải nén xong — dấu hiệu đáng tin cậy nhất
  const chromiumOk = Boolean(chromiumDir) && existsSync(join(chromiumDir, 'INSTALLATION_COMPLETE'))
  const headlessOk = !revs.headless || (Boolean(headlessDir) && existsSync(join(headlessDir, 'INSTALLATION_COMPLETE')))
  const bundledReady = chromiumOk && headlessOk
  const chromePath = findChromeExecutable()
  return {
    chrome: Boolean(chromePath),
    chromePath,
    edge: findSystemBrowser(),
    bundledReady,
    bundledRevision: revs.chromium || null
  }
}

// Chỉ thử tải tự động 1 lần mỗi phiên app — nếu thất bại (mạng lỗi...) thì không kẹt app tải lại mãi
let autoDownloadAttempted = false
// Tránh chạy song song nhiều lần tải Chromium đè vào cùng 1 thư mục
let activeInstallPromise: Promise<{ ok: boolean; message: string }> | null = null

/**
 * Đảm bảo Chromium kèm sẵn đã được tải. Nếu `force` = false, chỉ tải khi chưa có.
 * Trả về { ok, message }; tiến trình được đẩy qua onBrowserInstallProgress + log.
 */
export async function ensureBundledBrowser(force = false): Promise<{ ok: boolean; message: string }> {
  if (activeInstallPromise) return activeInstallPromise
  const status = getBrowserStatus()
  if (!force && status.bundledReady) {
    return { ok: true, message: 'Chromium đã sẵn sàng' }
  }

  activeInstallPromise = (async () => {
    const pwRegistry = getPlaywrightRegistry()
    if (!pwRegistry) {
      const msg = 'Phiên bản playwright-core hiện tại không hỗ trợ tự tải Chromium. Hãy cài Google Chrome hoặc Microsoft Edge.'
      emit('error', msg)
      addLog('error', msg)
      return { ok: false, message: msg }
    }

    emit('downloading', 'Đang tải Chromium (~170 MB). Lần đầu có thể mất vài phút tùy đường truyền...')
    addLog('info', 'Không có Chrome/Edge — đang tự tải Chromium kèm sẵn để dùng được mọi chức năng (chỉ mất thời gian 1 lần)...')

    const heartbeat = setInterval(() => {
      emit('downloading', 'Đang tải Chromium... vui lòng đợi. Lần đầu tải khoảng 170 MB.')
    }, 4000)

    try {
      await pwRegistry.installBrowsersForNpmInstall(['chromium', 'chromium-headless-shell', 'ffmpeg'])
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      emit('error', `Tải Chromium thất bại: ${msg}`)
      addLog('error', `Tải Chromium thất bại: ${msg}`)
      return { ok: false, message: msg }
    } finally {
      clearInterval(heartbeat)
    }

    const after = getBrowserStatus()
    if (after.bundledReady) {
      emit('done', 'Đã tải xong Chromium — sẵn sàng dùng mọi chức năng')
      addLog('success', 'Đã tải xong Chromium kèm sẵn — mọi chức năng sẵn sàng dùng.')
      return { ok: true, message: 'Đã tải xong Chromium' }
    }
    emit('error', 'Tải xong nhưng chưa xác nhận được Chromium. Thử lại hoặc cài Google Chrome.')
    addLog('warn', 'Tải Chromium xong nhưng chưa xác nhận được. Vui lòng thử lại hoặc cài Google Chrome.')
    return { ok: false, message: 'Tải xong nhưng chưa xác nhận được Chromium' }
  })().finally(() => {
    activeInstallPromise = null
  })

  return activeInstallPromise
}

/** Tự tải khi cần (gọi từ getBrowser khi không có Chrome/Edge) — chỉ thử 1 lần mỗi phiên. */
export function tryAutoDownloadBundledBrowser(): Promise<{ ok: boolean; message: string }> {
  if (activeInstallPromise) return activeInstallPromise
  if (autoDownloadAttempted) {
    return Promise.resolve({ ok: getBrowserStatus().bundledReady, message: '' })
  }
  autoDownloadAttempted = true
  return ensureBundledBrowser(false)
}

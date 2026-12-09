// ===== BrowserAdapter cho Camoufox (Python 3.11+ Sidecar) =====
// Phát hiện môi trường Python 3.11+ & gói camoufox[geoip], cung cấp hàm chạy phiên Camoufox
// dùng chung cấu trúc profiles/<uid>/{browser_data, fingerprint.json} và chính sách proxy fail-closed.

import { app, screen } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { addLog, getSettings } from '../store'
import type { Account, CamoufoxStatus, CookieItem, ProxyInfo } from '../types'
import {
  computeBrowserGridBounds,
  registerExternalOpenContext,
  resolveAccountProxy,
  unregisterExternalOpenContext
} from './browser'
import { profileKeyFor } from './profileStore'

// Theo dõi slot cột (0, 1, 2...) cho các cửa sổ Camoufox đang mở song song.
// Nếu mở > browserCols (vd > 3 acc) thì xoay vòng đè lên đúng 3 cột trên 1 hàng.
const activeCamoufoxSlots = new Map<number, number>()
let camoufoxOverflowCursor = 0

function acquireCamoufoxSlot(cols: number): number {
  const safeCols = Math.max(1, cols)
  for (let c = 0; c < safeCols; c++) {
    if ((activeCamoufoxSlots.get(c) ?? 0) === 0) {
      activeCamoufoxSlots.set(c, 1)
      return c
    }
  }
  const col = camoufoxOverflowCursor % safeCols
  camoufoxOverflowCursor = (camoufoxOverflowCursor + 1) % safeCols
  activeCamoufoxSlots.set(col, (activeCamoufoxSlots.get(col) ?? 0) + 1)
  return col
}

function releaseCamoufoxSlot(col: number): void {
  const cur = activeCamoufoxSlots.get(col) ?? 0
  if (cur <= 1) activeCamoufoxSlots.delete(col)
  else activeCamoufoxSlots.set(col, cur - 1)
}

const execFileAsync = promisify(execFile)

function getPythonCandidates(): string[] {
  const cwd = process.cwd()
  const appPath = app.getAppPath()
  const resPath = process.resourcesPath || ''
  const userData = app.getPath('userData')

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || ''
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
    const venvBins = [
      join(userData, 'python-runtime', 'python.exe'),
      join(userData, 'venv', 'Scripts', 'python.exe'),
      join(cwd, '.venv', 'Scripts', 'python.exe'),
      join(appPath, '.venv', 'Scripts', 'python.exe'),
      join(resPath, '.venv', 'Scripts', 'python.exe')
    ]
    const knownWinPythons = [
      ...(localAppData
        ? [
            join(localAppData, 'Programs', 'Python', 'Python312', 'python.exe'),
            join(localAppData, 'Programs', 'Python', 'Python313', 'python.exe'),
            join(localAppData, 'Programs', 'Python', 'Python311', 'python.exe')
          ]
        : []),
      join(programFiles, 'Python312', 'python.exe'),
      join(programFiles, 'Python313', 'python.exe'),
      join(programFiles, 'Python311', 'python.exe'),
      'C:\\Python312\\python.exe',
      'C:\\Python311\\python.exe'
    ]
    const existing = [...venvBins, ...knownWinPythons].filter((p) => existsSync(p))
    return [...new Set([...existing, 'python', 'py', 'python3'])]
  }

  const venvBins = [
    join(cwd, '.venv', 'bin', 'python'),
    join(appPath, '.venv', 'bin', 'python'),
    join(resPath, '.venv', 'bin', 'python'),
    join(userData, 'venv', 'bin', 'python')
  ]
  const existingVenvs = venvBins.filter((p) => existsSync(p))
  return [...new Set([...existingVenvs, 'python3', 'python'])]
}

let cachedStatus: CamoufoxStatus | null = null
let cachedStatusAt = 0

function getWorkerScriptPath(): string {
  // Dev: <cwd>/python/camoufox_worker.py; Packaged: <resourcesPath>/python/camoufox_worker.py
  const candidates = [
    join(process.cwd(), 'python', 'camoufox_worker.py'),
    join(app.getAppPath(), 'python', 'camoufox_worker.py'),
    join(process.resourcesPath || '', 'python', 'camoufox_worker.py')
  ]
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return candidates[0]
}

/** Kiểm tra xem máy đã có Python 3.11+ và thư viện `camoufox` hay chưa (cache 30s). */
export async function getCamoufoxStatus(force = false): Promise<CamoufoxStatus> {
  if (!force && cachedStatus && Date.now() - cachedStatusAt < 30_000) {
    return cachedStatus
  }

  for (const bin of getPythonCandidates()) {
    try {
      const { stdout } = await execFileAsync(
        bin,
        [
          '-c',
          'import sys, importlib.util; v=f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"; ok=sys.version_info>=(3,11); has=importlib.util.find_spec("camoufox") is not None; print(f"{v}|{int(ok)}|{int(has)}")'
        ],
        {
          timeout: 4000,
          windowsHide: true,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
        }
      )
      const [pythonVersion = '', pyOk = '0', hasCamoufox = '0'] = stdout.trim().split('|')
      if (pythonVersion) {
        const res: CamoufoxStatus = {
          available: pyOk === '1' && hasCamoufox === '1',
          pythonBin: bin,
          pythonVersion,
          pythonSupported: pyOk === '1',
          installed: hasCamoufox === '1'
        }
        cachedStatus = res
        cachedStatusAt = Date.now()
        return res
      }
    } catch {
      // thử binary python tiếp theo
    }
  }

  cachedStatus = {
    available: false,
    pythonBin: null,
    pythonVersion: null,
    pythonSupported: false,
    installed: false
  }
  cachedStatusAt = Date.now()
  return cachedStatus
}

function getRequirementsPath(): string {
  const candidates = [
    join(process.cwd(), 'requirements.txt'),
    join(app.getAppPath(), 'requirements.txt'),
    join(process.resourcesPath || '', 'requirements.txt')
  ]
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return candidates[0]
}

const WIN_PYTHON_EMBED_URL = 'https://www.python.org/ftp/python/3.12.9/python-3.12.9-embed-amd64.zip'
const GET_PIP_URL = 'https://bootstrap.pypa.io/get-pip.py'

async function downloadToFile(url: string, destPath: string): Promise<void> {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) {
    throw new Error(`Tải ${url} thất bại (HTTP ${res.status})`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  writeFileSync(destPath, buf)
}

/** Tự tải & giải nén Python 3.12 nhúng (không cần quyền Admin, không cần người dùng cài thủ công) vào %APPDATA%/BinCare/python-runtime. */
async function ensureWindowsEmbeddedPython(env: NodeJS.ProcessEnv): Promise<string> {
  const runtimeDir = join(app.getPath('userData'), 'python-runtime')
  const pyExe = join(runtimeDir, 'python.exe')
  const pipExe = join(runtimeDir, 'Scripts', 'pip.exe')

  if (!existsSync(pyExe)) {
    mkdirSync(runtimeDir, { recursive: true })
    const zipPath = join(app.getPath('userData'), 'python-3.12.9-embed-amd64.zip')
    addLog('info', '[Camoufox] Máy chưa có Python 3.11+ — đang tự động tải Python 3.12 (~11 MB)...')
    await downloadToFile(WIN_PYTHON_EMBED_URL, zipPath)
    await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${runtimeDir.replace(/'/g, "''")}' -Force`
      ],
      { timeout: 120_000, windowsHide: true, env }
    )
    try {
      unlinkSync(zipPath)
    } catch {
      // ignore
    }
    // Bật `import site` và `Lib\site-packages` trong python312._pth để pip & các gói hoạt động đầy đủ
    const pthPath = join(runtimeDir, 'python312._pth')
    writeFileSync(pthPath, 'python312.zip\n.\nLib\\site-packages\nimport site\n', 'utf8')
  }

  if (!existsSync(pipExe)) {
    const getPipPath = join(runtimeDir, 'get-pip.py')
    addLog('info', '[Camoufox] Đang tự động cài đặt pip cho Python 3.12...')
    await downloadToFile(GET_PIP_URL, getPipPath)
    await execFileAsync(pyExe, [getPipPath, '--no-warn-script-location'], {
      timeout: 240_000,
      windowsHide: true,
      env
    })
    try {
      unlinkSync(getPipPath)
    } catch {
      // ignore
    }
  }

  return pyExe
}

let bootstrapPromise: Promise<CamoufoxStatus> | null = null

/**
 * Tự động tải và cài đặt ĐẦY ĐỦ mọi thành phần còn thiếu (Python 3.12 nhúng trên Windows, pip,
 * camoufox[geoip], playwright, pyotp, httpx[socks] và nhân trình duyệt Camoufox + GeoIP)
 * mà không cần người dùng tải thủ công bất kỳ thứ gì.
 */
export async function ensureCamoufoxReady(): Promise<CamoufoxStatus> {
  const current = await getCamoufoxStatus()
  if (current.available) return current
  if (process.platform !== 'win32' && (!current.pythonSupported || !current.pythonBin)) {
    return current
  }
  if (bootstrapPromise) return bootstrapPromise

  bootstrapPromise = (async () => {
    const reqPath = getRequirementsPath()
    const env: NodeJS.ProcessEnv = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }

    try {
      let targetPython: string
      if (process.platform === 'win32' && (!current.pythonSupported || !current.pythonBin)) {
        targetPython = await ensureWindowsEmbeddedPython(env)
      } else {
        const venvDir = join(app.getPath('userData'), 'venv')
        const venvPython =
          process.platform === 'win32' ? join(venvDir, 'Scripts', 'python.exe') : join(venvDir, 'bin', 'python')
        addLog('info', '[Camoufox] Lần đầu chạy: đang tự động tạo môi trường Python + cài Camoufox (1–3 phút)...')
        if (!existsSync(venvPython)) {
          await execFileAsync(current.pythonBin!, ['-m', 'venv', venvDir], { timeout: 120_000, windowsHide: true, env })
        }
        targetPython = venvPython
      }

      addLog('info', '[Camoufox] Đang tự động cài thư viện (camoufox[geoip], playwright, pyotp, httpx)...')
      const pipArgs = existsSync(reqPath)
        ? ['-m', 'pip', 'install', '--upgrade', '--no-warn-script-location', '-r', reqPath]
        : ['-m', 'pip', 'install', '--upgrade', '--no-warn-script-location', 'camoufox[geoip]', 'playwright', 'pyotp', 'httpx[socks]']
      await execFileAsync(targetPython, pipArgs, { timeout: 600_000, windowsHide: true, env })

      addLog('info', '[Camoufox] Đang tự động tải nhân trình duyệt Camoufox + GeoIP + fpgen...')
      await execFileAsync(targetPython, ['-m', 'camoufox', 'fetch'], { timeout: 600_000, windowsHide: true, env })

      const refreshed = await getCamoufoxStatus(true)
      if (refreshed.available) {
        addLog('success', `[Camoufox] Đã tự động cài đặt hoàn tất (Python ${refreshed.pythonVersion}) — sẵn sàng chạy!`)
      }
      return refreshed
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      addLog('error', `[Camoufox] Tự động cài đặt thất bại: ${msg.slice(0, 240)}`)
      return getCamoufoxStatus(true)
    } finally {
      bootstrapPromise = null
    }
  })()

  return bootstrapPromise
}

export interface CamoufoxRunResult {
  ok: boolean
  status?: string
  url?: string
  cookies?: CookieItem[]
  newPassword?: string
  debugDir?: string
  message: string
}

/** Chạy một phiên Camoufox cô lập theo UID (dùng proxy fail-closed & fingerprint.json cố định). */
export async function runCamoufoxSession(
  account: Account,
  proxy?: ProxyInfo | null,
  opts?: {
    mode?: 'session' | 'login' | 'actions' | 'scenario' | 'recover_956' | 'recover_282'
    url?: string
    scrollCount?: number
    actions?: Array<Record<string, unknown>>
    mailOtp?: Record<string, unknown>
    portraitDir?: string
    keepOpen?: boolean
    keepOpenOnFail?: boolean
    timeoutMs?: number
  }
): Promise<CamoufoxRunResult> {
  let status = await getCamoufoxStatus()
  if (!status.available) {
    status = await ensureCamoufoxReady()
  }
  if (!status.available || !status.pythonBin) {
    return {
      ok: false,
      message:
        'Chưa cài đặt Python 3.11+ / Camoufox. Hãy cài Python 3.12 (tích "Add python.exe to PATH") rồi chạy lại BinCare hoặc chạy setup-camoufox-win.bat'
    }
  }

  const workerPath = getWorkerScriptPath()
  if (!existsSync(workerPath)) {
    return { ok: false, message: `Không tìm thấy camoufox_worker.py tại ${workerPath}` }
  }

  const resolvedProxy = resolveAccountProxy(account, proxy)
  const settings = getSettings()
  const mode = opts?.mode ?? 'session'
  const headless = settings.manualCaptcha ? false : settings.headless
  const cols = Math.max(1, Math.min(10, settings.browserCols || 3))
  const slotCol = acquireCamoufoxSlot(cols)

  let windowBounds: { x: number; y: number; width: number; height: number } | null = null
  if (!headless) {
    try {
      const { workArea } = screen.getPrimaryDisplay()
      const b = computeBrowserGridBounds(workArea, slotCol, cols, {
        ...settings,
        browserCols: cols,
        browserRows: Math.max(1, settings.browserRows || 1),
        browserFitScreen: settings.browserFitScreen ?? true
      })
      windowBounds = { x: b.left, y: b.top, width: b.width, height: b.height }
    } catch {
      windowBounds = null
    }
  }

  const payload = {
    mode,
    profilesDir: join(app.getPath('userData'), 'profiles'),
    backupsDir: join(app.getPath('userData'), 'backups'),
    debugDir: join(app.getPath('userData'), 'logs', 'debug'),
    uid: profileKeyFor(account),
    email: account.email || undefined,
    fbPassword: account.fbPassword || undefined,
    twoFaSecret: account.twoFaSecret || undefined,
    headless,
    keepOpen: Boolean(opts?.keepOpen && !headless),
    keepOpenOnFail: Boolean(opts?.keepOpenOnFail && !headless),
    windowBounds,
    manualCaptcha: Boolean(settings.manualCaptcha),
    manualCaptchaTimeoutSec: Math.max(30, (settings.manualCaptchaTimeoutMin || 3) * 60),
    requireProxy: Boolean(settings.requireProxy),
    url: opts?.url ?? 'https://www.facebook.com/',
    scrollCount: opts?.scrollCount ?? 3,
    ...(opts?.actions?.length ? { actions: opts.actions } : {}),
    ...(opts?.mailOtp ? { mailOtp: opts.mailOtp } : {}),
    ...(opts?.portraitDir ? { portraitDir: opts.portraitDir } : {}),
    proxy: resolvedProxy
      ? {
          server: `${resolvedProxy.protocol}://${resolvedProxy.host}:${resolvedProxy.port}`,
          ...(resolvedProxy.username ? { username: resolvedProxy.username, password: resolvedProxy.password } : {})
        }
      : null,
    cookies: (account.cookies ?? []).map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain || '.facebook.com',
      path: c.path || '/',
      httpOnly: c.httpOnly,
      secure: c.secure,
      sameSite: c.sameSite
    }))
  }

  const proxyDesc = payload.proxy ? payload.proxy.server : 'Trực tiếp (không proxy)'
  const displayMode = payload.headless ? 'Chạy ẩn (headless)' : `Hiện cửa sổ (Cột ${slotCol + 1}/${cols})`
  addLog(
    'info',
    `[${account.name}] 🦊 Đang dùng: Camoufox (Firefox · Python ${status.pythonVersion}) [${mode}] | ${displayMode} | Profile: Cố định (profiles/${payload.uid}/browser_data + fingerprint.json) | GeoIP: ${payload.proxy ? 'ON' : 'OFF'} | Proxy: ${proxyDesc}`,
    account.id,
    account.name
  )

  return new Promise<CamoufoxRunResult>((resolve) => {
    let settled = false
    let released = false
    const releaseOnce = () => {
      if (!released) {
        released = true
        releaseCamoufoxSlot(slotCol)
        unregisterExternalOpenContext(account.id)
      }
    }
    const resolveOnce = (result: CamoufoxRunResult) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
    }

    const child = spawn(status.pythonBin!, [workerPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      // Tạo process group riêng trên macOS/Linux để kill sạch cả Python + Camoufox/Firefox khi bấm "Đóng browser"
      detached: process.platform !== 'win32'
    })

    const killChildTree = () => {
      if (!child.pid) return
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
        } else {
          process.kill(-child.pid, 'SIGTERM')
          setTimeout(() => {
            try {
              if (child.pid) process.kill(-child.pid, 'SIGKILL')
            } catch {
              // tiến trình đã thoát
            }
          }, 1500)
        }
      } catch {
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore
        }
      }
    }

    // Đăng ký NGAY khi mở tiến trình để nút "Đóng browser" dừng và tắt sạch MỌI tiến trình Camoufox đang chạy
    registerExternalOpenContext(account.id, () => {
      killChildTree()
      releaseOnce()
      resolveOnce({ ok: false, message: 'Đã dừng và đóng trình duyệt theo yêu cầu' })
    })

    const parseJsonLine = (line: string): CamoufoxRunResult | null => {
      try {
        const parsed = JSON.parse(line) as {
          ok?: boolean
          status?: string
          url?: string
          cookies?: CookieItem[]
          newPassword?: string
          debugDir?: string
          message?: string
          error?: string
        }
        if (parsed.ok) {
          return {
            ok: true,
            status: parsed.status,
            url: parsed.url,
            cookies: parsed.cookies,
            newPassword: parsed.newPassword,
            debugDir: parsed.debugDir,
            message: parsed.message || 'Phiên Camoufox hoàn tất'
          }
        }
        return {
          ok: false,
          status: parsed.status,
          url: parsed.url,
          debugDir: parsed.debugDir,
          message: parsed.error || parsed.message || 'Phiên Camoufox thất bại'
        }
      } catch {
        return null
      }
    }

    let stdout = ''
    let stderr = ''
    const timeoutMs = opts?.timeoutMs ?? 120_000
    const timer = setTimeout(() => {
      killChildTree()
      releaseOnce()
      resolveOnce({ ok: false, message: `Quá thời gian chạy phiên Camoufox (${Math.round(timeoutMs / 1000)}s)` })
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      // Khi keepOpen hoặc keepOpenOnFail bật, worker in kết quả JSON ngay rồi giữ cửa sổ mở
      if ((payload.keepOpen || payload.keepOpenOnFail) && !settled && stdout.includes('\n')) {
        const lines = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
        for (let i = lines.length - 1; i >= 0; i--) {
          const parsed = parseJsonLine(lines[i])
          if (parsed) {
            resolveOnce(parsed)
            break
          }
        }
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (err) => {
      releaseOnce()
      resolveOnce({ ok: false, message: `Lỗi khởi chạy Python/Camoufox: ${err.message}` })
    })
    child.on('close', () => {
      releaseOnce()
      if (settled) return
      const lines = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
      const lastLine = lines[lines.length - 1]
      if (!lastLine) {
        resolveOnce({ ok: false, message: `Camoufox thoát không có kết quả: ${stderr.slice(0, 200)}` })
        return
      }
      const parsed = parseJsonLine(lastLine)
      if (parsed) {
        resolveOnce(parsed)
      } else {
        resolveOnce({ ok: false, message: `Phản hồi Camoufox không hợp lệ: ${lastLine.slice(0, 160)}` })
      }
    })

    child.stdin.write(JSON.stringify(payload))
    child.stdin.end()
  })
}

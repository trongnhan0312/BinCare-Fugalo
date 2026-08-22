// ===== Quản lý trình duyệt Playwright + giới hạn số phiên chạy song song =====

import { screen } from 'electron'
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from 'playwright-core'
import { getProxy, getSettings } from '../store'
import { addLog } from '../store'
import { findChromeExecutable, tryAutoDownloadBundledBrowser } from './browserInstall'
import type { Account, CookieItem, ProxyInfo } from '../types'

let browser: Browser | null = null
let browserPromise: Promise<Browser> | null = null
// Trạng thái headless của trình duyệt đang dùng — để cảnh báo khi cần giải CAPTCHA thủ công
let currentHeadless = true

// ---------- Chromium browser riêng cho checkpoint 282 (video selfie cần camera ảo) ----------
// Flag --use-fake-device-for-media-stream chỉ hoạt động trên Chromium, KHÔNG hoạt động trên
// Google Chrome hay Edge. Khi acc bị checkpoint 282 và cần quay video selfie, ta dùng browser
// Chromium bundled riêng để camera ảo hoạt động.
let checkpointBrowser: Browser | null = null
let checkpointBrowserPromise: Promise<Browser> | null = null

// ===== Stealth script: mask automation fingerprint =====
// Inject vào mọi browser context qua addInitScript — chạy trước khi bất kỳ JS nào của trang chạy.
// Che: navigator.webdriver, chrome object, plugins, languages, permissions, WebGL fingerprint,
// screen properties, iframe contentWindow, và các special API thường dùng để detect automation.
const STEALTH_SCRIPT = `
(() => {
  // 1) Xóa navigator.webdriver — cờ quan trọng nhất để detect automation
  Object.defineProperty(navigator, 'webdriver', {
    get: () => false,
    configurable: true
  })
  // Xóa deleteProperty trên navigator以防 Facebook gọi delete navigator.webdriver
  try {
    delete (navigator).__proto__.webdriver
  } catch(e) {}

  // 2) Giả lập chrome object (Chrome DevTools Protocol) — headless không có
  if (!window.chrome) {
    (window as any).chrome = {
      app: {
        isInstalled: false,
        InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
        RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' }
      },
      runtime: {
        OnInstalledReason: {},
        OnRestartRequiredReason: {},
        PlatformArch: {},
        PlatformNaclArch: {},
        PlatformOs: {},
        RequestUpdateCheckStatus: {}
      }
    }
  }

  // 3) Giả lập plugins — Chrome desktop có 3-5 plugins, headless có 0
  if (navigator.plugins.length === 0) {
    const plugins = [
      { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
      { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: '' },
      { name: 'Native Client', filename: 'internal-nacl-plugin', description: '' }
    ]
    const arr = plugins.map(p => {
      const plugin = Object.create(Plugin.prototype)
      Object.defineProperties(plugin, {
        name: { value: p.name },
        filename: { value: p.filename },
        description: { value: p.description },
        length: { value: 1 }
      })
      return plugin
    })
    Object.defineProperty(navigator, 'plugins', {
      get: () => {
        const list = Object.create(PluginArray.prototype)
        arr.forEach((p, i) => (list as any)[i] = p)
        Object.defineProperties(list, {
          length: { value: arr.length },
          item: { value: (i: number) => arr[i] || null },
          namedItem: { value: (n: string) => arr.find(p => p.name === n) || null },
          refresh: { value: () => {} }
        })
        return list
      },
      configurable: true
    })
  }

  // 4) Giả lập languages — phải có 'en-US' hoặc 'vi'
  if (!navigator.languages || navigator.languages.length === 0) {
    Object.defineProperty(navigator, 'languages', {
      get: () => ['en-US', 'en'],
      configurable: true
    })
  }

  // 5) Che Permissions API — headless trả 'denied' cho camera/microphone
  if (navigator.permissions) {
    const origQuery = navigator.permissions.query.bind(navigator.permissions)
    navigator.permissions.query = async (desc: PermissionDescriptor) => {
      if (desc.name === 'camera' || desc.name === 'microphone' || desc.name === 'notifications') {
        return { state: 'prompt' as PermissionState, onchange: null }
      }
      return origQuery(desc)
    }
  }

  // 6) Mask WebGL fingerprint — headless revealer Franco
  const getParameter = WebGLRenderingContext.prototype.getParameter
  WebGLRenderingContext.prototype.getParameter = function(param: number) {
    // UNMASKED_VENDOR_WEBGL
    if (param === 0x9245) return 'Intel Inc.'
    // UNMASKED_RENDERER_WEBGL
    if (param === 0x9246) return 'Intel Iris OpenGL Engine'
    return getParameter.call(this, param)
  }
  const getParameter2 = (WebGL2RenderingContext.prototype as any).getParameter
  if (getParameter2) {
    (WebGL2RenderingContext.prototype as any).getParameter = function(param: number) {
      if (param === 0x9245) return 'Intel Inc.'
      if (param === 0x9246) return 'Intel Iris OpenGL Engine'
      return getParameter2.call(this, param)
    }
  }

  // 7) Che iframe contentWindow tự đụng → bị detect automation
  try {
    const origAttachShadow = HTMLElement.prototype.attachShadow
    HTMLElement.prototype.attachShadow = function() {
      return origAttachShadow.apply(this, arguments as any)
    }
  } catch(e) {}

  // 8) Override toString() để cheat không bị detect function override
  const nativeToString = Function.prototype.toString
  Function.prototype.toString = function() {
    if (this === Function.prototype.toString) return 'function toString() { [native code] }'
    return nativeToString.call(this)
  }

  // 9) Che navigator.connection (thông tin mạng) — headless có thể leak
  if (navigator.connection) {
    Object.defineProperty(navigator.connection, 'rtt', { get: () => 50, configurable: true })
  }

  // 10) Cheat time zone — dùng timezone máy host thay vì UTC mặc định của headless
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  if (tz) {
    Date.prototype.getTimezoneOffset = function() {
      // Chuyển timezone name thành offset (phút) — đơn giản: trả về offset thực tế
      const d = new Date(this.valueOf())
      const utc = new Date(d.toLocaleString('en-US', { timeZone: 'UTC' }))
      const local = new Date(d.toLocaleString('en-US', { timeZone: tz }))
      return Math.round((utc.getTime() - local.getTime()) / 60000)
    }
  }
})()
`

const CHECKPOINT_LAUNCH_ARGS = [
  '--disable-blink-features=AutomationControlled',
  '--disable-infobars',
  '--no-sandbox',
  '--disable-dev-shm-usage',
  // Camera ảo qua JS injection (addInitScript) — flag --use-fake-device-for-media-stream
  // chỉ tạo màn hình đen nên Facebook không chấp nhận. Script inject canvas face video.
  '--use-fake-ui-for-media-stream',
  '--disable-web-security',
  // ===== Anti-detect =====
  '--disable-component-update',
  '--disable-background-networking',
  '--disable-extensions',
  '--disable-breakpad',
  '--disable-client-side-phishing-detection'
]

// Script inject vào browser để tạo fake video stream (canvas vẽ mặt người)
// Dùng string vì addInitScript chạy trong browser context, không có DOM types ở Node.js
const FACE_VIDEO_SCRIPT = `
(() => {
  const _getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    if (!constraints || !constraints.video) return _getUserMedia(constraints);
    const W = 640, H = 480;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const c = canvas.getContext('2d');
    let frame = 0;
    function draw() {
      frame++;
      const t = frame / 24;
      c.fillStyle = '#3a3a3a';
      c.fillRect(0, 0, W, H);
      const mx = W/2 + Math.sin(t*0.4)*8;
      const my = H/2 + Math.cos(t*0.25)*5;
      c.fillStyle = '#f0c890';
      c.beginPath(); c.ellipse(mx, my, 90, 110, 0, 0, Math.PI*2); c.fill();
      c.fillStyle = '#1a0a00';
      c.beginPath(); c.ellipse(mx, my-80, 95, 50, 0, Math.PI, Math.PI*2); c.fill();
      c.beginPath(); c.ellipse(mx-30, my-65, 60, 30, -0.2, Math.PI, Math.PI*2); c.fill();
      c.beginPath(); c.ellipse(mx+30, my-65, 60, 30, 0.2, Math.PI, Math.PI*2); c.fill();
      c.fillStyle = '#fff';
      c.beginPath(); c.ellipse(mx-28, my-15, 16, 11, 0, 0, Math.PI*2); c.fill();
      c.beginPath(); c.ellipse(mx+28, my-15, 16, 11, 0, 0, Math.PI*2); c.fill();
      c.fillStyle = '#1a3060';
      c.beginPath(); c.arc(mx-28+Math.sin(t*0.8)*3, my-15, 7, 0, Math.PI*2); c.fill();
      c.beginPath(); c.arc(mx+28+Math.sin(t*0.8)*3, my-15, 7, 0, Math.PI*2); c.fill();
      c.fillStyle = '#000';
      c.beginPath(); c.arc(mx-28+Math.sin(t*0.8)*3, my-15, 3, 0, Math.PI*2); c.fill();
      c.beginPath(); c.arc(mx+28+Math.sin(t*0.8)*3, my-15, 3, 0, Math.PI*2); c.fill();
      c.strokeStyle = '#d4a574'; c.lineWidth = 2.5;
      c.beginPath(); c.moveTo(mx, my); c.lineTo(mx-6, my+16); c.lineTo(mx+6, my+16); c.closePath(); c.stroke();
      c.strokeStyle = '#b85050'; c.lineWidth = 3;
      c.beginPath(); c.arc(mx, my+32, 18, 0.15, Math.PI-0.15); c.stroke();
      c.fillStyle = '#e8b888';
      c.beginPath(); c.ellipse(mx-70, my+20, 22, 35, -0.3, 0, Math.PI*2); c.fill();
      c.beginPath(); c.ellipse(mx+70, my+20, 22, 35, 0.3, 0, Math.PI*2); c.fill();
      c.fillStyle = '#d4a878';
      c.beginPath(); c.ellipse(mx, my+130, 60, 20, 0, Math.PI, Math.PI*2); c.fill();
      c.beginPath(); c.ellipse(mx-10, my+135, 35, 12, 0, Math.PI, Math.PI*2); c.fill();
      requestAnimationFrame(draw);
    }
    draw();
    const vs = canvas.captureStream(24);
    if (constraints.audio) {
      try {
        const actx = new AudioContext();
        const osc = actx.createOscillator();
        const gain = actx.createGain();
        gain.gain.value = 0;
        const dest = actx.createMediaStreamDestination();
        osc.connect(gain); gain.connect(dest); osc.start();
        for (const tr of dest.stream.getTracks()) vs.addTrack(tr);
      } catch(e) {}
    }
    return vs;
  };
})()
`;

/** Lấy (tạo nếu cần) Chromium browser riêng cho checkpoint video selfie. */
export function getCheckpointBrowser(): Promise<Browser> {
  if (checkpointBrowser && checkpointBrowser.isConnected()) {
    addLog('info', '[checkpoint] Dùng Chromium checkpoint browser có sẵn')
    return Promise.resolve(checkpointBrowser)
  }
  if (checkpointBrowserPromise) return checkpointBrowserPromise

  checkpointBrowserPromise = (async () => {
    addLog('info', '[checkpoint] Đang khởi động Chromium checkpoint browser (camera ảo)...')
    const settings = getSettings()
    const headless = false // checkpoint luôn hiện cửa sổ
    const launchOpts = { headless, args: CHECKPOINT_LAUNCH_ARGS, timeout: 60000 }
    let lastErr: unknown = null

    // 1) Thử Chromium bundled (Playwright) — camera ảo hoạt động tốt nhất
    const dl = await tryAutoDownloadBundledBrowser()
    addLog('info', `[checkpoint] tryAutoDownloadBundledBrowser: ok=${dl.ok}`)
    if (dl.ok) {
      try {
        checkpointBrowser = await chromium.launch(launchOpts)
        addLog('info', '[checkpoint] Đã khởi động Chromium bundled cho checkpoint (camera ảo)')
      } catch (err) {
        lastErr = err
        addLog('warn', `[checkpoint] Chromium.launch thất bại: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // 2) Nếu Chromium bundled không có — thử cài Chromium qua playwright
    if (!checkpointBrowser) {
      addLog('info', '[checkpoint] Thử force reinstall Chromium...')
      const { ensureBundledBrowser } = await import('./browserInstall')
      const res = await ensureBundledBrowser(true) // force reinstall
      addLog('info', `[checkpoint] ensureBundledBrowser(force): ok=${res.ok}`)
      if (res.ok) {
        try {
          checkpointBrowser = await chromium.launch(launchOpts)
          addLog('info', '[checkpoint] Đã tải và khởi động Chromium bundled cho checkpoint')
        } catch (err) {
          lastErr = err
          addLog('warn', `[checkpoint] Chromium.launch (sau reinstall) thất bại: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    }

    if (!checkpointBrowser) {
      checkpointBrowserPromise = null
      const msg = lastErr instanceof Error ? lastErr.message : String(lastErr)
      addLog('error', `[checkpoint] Không thể khởi động Chromium: ${msg}`)
      throw new Error(`Không thể khởi động Chromium cho video selfie: ${msg}`)
    }

    checkpointBrowser.on('disconnected', () => {
      addLog('warn', '[checkpoint] Chromium checkpoint browser đã ngắt kết nối')
      if (checkpointBrowser !== null) {
        checkpointBrowser = null
        checkpointBrowserPromise = null
      }
    })
    return checkpointBrowser
  })()
  return checkpointBrowserPromise
}

/** Đóng Chromium checkpoint browser (gọi khi checkpoint xong hoặc app tắt). */
export async function closeCheckpointBrowser(): Promise<void> {
  if (checkpointBrowser) {
    await checkpointBrowser.close().catch(() => undefined)
    checkpointBrowser = null
    checkpointBrowserPromise = null
  }
}

// ---------- Theo dõi context đang được giữ mở (sau khi đăng nhập thành công) ----------

const openContexts = new Map<string, BrowserContext>()
type OpenContextsListener = () => void
const openContextsListeners = new Set<OpenContextsListener>()

function notifyOpenContextsChange(): void {
  for (const fn of openContextsListeners) fn()
}

/** Đăng ký lắng nghe khi danh sách context đang giữ mở thay đổi; trả về hàm hủy đăng ký. */
export function onOpenContextsChange(fn: OpenContextsListener): () => void {
  openContextsListeners.add(fn)
  return () => {
    openContextsListeners.delete(fn)
  }
}

/** Ghi nhận một context được giữ mở cho tài khoản. Nếu tài khoản đã có context mở thì đóng context cũ để tránh mở nhiều cửa sổ trùng lặp. */
export function registerOpenContext(accountId: string, ctx: BrowserContext): void {
  const prev = openContexts.get(accountId)
  if (prev && prev !== ctx) {
    void prev.close().catch(() => undefined)
  }
  openContexts.set(accountId, ctx)
  ctx.on('close', () => {
    if (openContexts.get(accountId) === ctx) {
      openContexts.delete(accountId)
      notifyOpenContextsChange()
      arrangeOpenContexts()
    }
  })
  notifyOpenContextsChange()
  arrangeOpenContexts()
}

/** Danh sách id tài khoản đang có cửa sổ trình duyệt được giữ mở. */
export function getOpenContextAccountIds(): string[] {
  return [...openContexts.keys()]
}

/** Đóng tất cả cửa sổ trình duyệt đang giữ mở (sau đăng nhập). Trả về số cửa sổ đã đóng. */
export async function closeAllOpenContexts(): Promise<number> {
  const contexts = [...openContexts.values()]
  const ids = [...openContexts.keys()]
  await Promise.all(
    contexts.map(async (ctx) => {
      try {
        await ctx.close().catch(() => undefined)
      } catch {
        // cửa sổ đã đóng rồi — bỏ qua
      }
    })
  )
  // ctx.on('close') đã tự xóa khỏi map; xóa nốt phần còn sót (phòng khi close không kích hoạt sự kiện)
  for (const id of ids) openContexts.delete(id)
  for (const ctx of contexts) allContexts.delete(ctx)
  notifyOpenContextsChange()
  arrangeOpenContexts()
  return contexts.length
}

// ---------- Cờ "dừng toàn bộ thao tác" (đăng nhập, check, giải checkpoint...) ----------

let stopRequested = false

/** Người dùng bấm "Dừng" — các thao tác đang chạy (đăng nhập, check...) tự kiểm tra cờ này và thoát sớm. */
export function requestStopAll(): void {
  stopRequested = true
}

/** Xóa cờ dừng — gọi khi bắt đầu một đợt thao tác mới. */
export function resetStopAll(): void {
  stopRequested = false
}

/** Cho biết người dùng đã yêu cầu dừng toàn bộ thao tác hay chưa. */
export function isStopRequested(): boolean {
  return stopRequested
}

// ---------- Sắp xếp cửa sổ trình duyệt thành lưới (cols × rows theo cài đặt) ----------

// Tất cả context đang mở từ MỌI chức năng (đăng nhập, chạy kịch bản, quét thông tin, giải checkpoint,
// check live...). Khác với openContexts (chỉ các cửa sổ được GIỮ MỞ sau đăng nhập), set này bao gồm cả
// các cửa sổ tạm thời — để mọi cửa sổ trình duyệt đều được xếp thành lưới theo Bố cục trong Cài đặt.
const allContexts = new Set<BrowserContext>()

/** Ghi nhận một context trình duyệt vừa được mở (bất kể chức năng nào) để sắp xếp thành lưới. */
export function trackContext(ctx: BrowserContext): void {
  allContexts.add(ctx)
  ctx.on('close', () => {
    allContexts.delete(ctx)
    arrangeOpenContexts()
  })
  // Cửa sổ thường được tạo SAU khi mở context (newPage) — sắp xếp lại khi có trang để bắt đúng vị trí
  ctx.on('page', (page) => {
    arrangeOpenContexts()
    // Trang load xong có thể làm cửa sổ đổi kích thước (dialog/popup/tự phóng to) — xếp lại sau khi load
    page.on('load', () => arrangeOpenContexts())
  })
  arrangeOpenContexts()
}

let arrangeTimer: NodeJS.Timeout | null = null
// Tự xếp lại sau khi xếp thất bại (CDP chưa sẵn sàng / cửa sổ chưa hiện đầy đủ) — chữa các lần xếp
// không thành công. Chỉ giữ vòng lặp khi còn cửa sổ CHƯA được xếp đúng, kèm backoff để không quá tải.
let arrangeRetryTimer: NodeJS.Timeout | null = null
let arrangeRetryDelay = 2000

/** Sắp xếp MỌI cửa sổ trình duyệt đang mở thành lưới (theo cài đặt Bố cục). Debounce để không chạy liên tục khi mở/đóng hàng loạt. */
export function arrangeOpenContexts(): void {
  if (arrangeTimer) clearTimeout(arrangeTimer)
  arrangeTimer = setTimeout(() => {
    void doArrangeOpenContexts()
  }, 400)
}

async function doArrangeOpenContexts(): Promise<void> {
  // Chạy ẩn thì không có cửa sổ để sắp xếp
  if (currentHeadless) return
  const contexts = [...allContexts]
  if (contexts.length === 0) {
    // Không còn cửa sổ nào — dừng vòng lặp tự xếp lại
    clearArrangeRetry()
    return
  }

  const settings = getSettings()
  const cols = Math.max(1, Math.min(8, settings.browserCols || 3))
  const rows = Math.max(1, Math.min(6, settings.browserRows || 2))

  const pages: Page[] = []
  for (const ctx of contexts) {
    const page = ctx.pages().find((p) => !p.isClosed())
    if (page) pages.push(page)
  }
  if (pages.length === 0) {
    // Có context nhưng chưa có cửa sổ nào — thử lại sau
    scheduleArrangeRetry()
    return
  }

  let allPlaced = true
  try {
    // Lưu ý: workArea của Electron tính theo DIP (khớp với tọa độ cửa sổ của Chrome) nhưng chỉ dựa trên
    // màn hình chính — cửa sổ mở ở màn hình phụ vẫn sẽ được xếp về lưới trên màn hình chính.
    const { workArea } = screen.getPrimaryDisplay()
    // Vượt quá lưới cấu hình thì tự mở rộng thêm hàng phía dưới
    const totalRows = Math.max(rows, Math.ceil(pages.length / cols))
    const width = Math.floor(workArea.width / cols)
    const height = Math.floor(workArea.height / totalRows)
    for (let i = 0; i < pages.length; i++) {
      const col = i % cols
      const row = Math.floor(i / cols)
      const ok = await setWindowBounds(pages[i], {
        left: workArea.x + col * width,
        top: workArea.y + row * height,
        width,
        height
      })
      if (!ok) allPlaced = false
    }
  } catch {
    allPlaced = false
  }
  // Chỉ giữ vòng lặp khi có cửa sổ CHƯA xếp được (thất bại nhất thời) — xếp xong hết thì dừng,
  // các sự kiện mở/đóng/load sau đó sẽ tự xếp lại khi cần.
  if (allPlaced) {
    clearArrangeRetry()
  } else {
    scheduleArrangeRetry()
  }
}

/** Xóa bộ đếm lên lịch tự xếp lại đang chờ. */
function clearArrangeRetry(): void {
  if (arrangeRetryTimer) {
    clearTimeout(arrangeRetryTimer)
    arrangeRetryTimer = null
  }
  arrangeRetryDelay = 2000
}

/** Lên lịch tự xếp lại với khoảng cách tăng dần (2s → 4s → 8s → 15s) — chữa các lần xếp thất bại nhất thời. */
function scheduleArrangeRetry(): void {
  if (arrangeRetryTimer) clearTimeout(arrangeRetryTimer)
  arrangeRetryTimer = setTimeout(() => {
    arrangeRetryTimer = null
    if (allContexts.size > 0) void doArrangeOpenContexts()
  }, arrangeRetryDelay)
  arrangeRetryDelay = Math.min(15000, arrangeRetryDelay * 2)
}

/** Đặt vị trí/kích thước cửa sổ trình duyệt qua CDP (Browser.setWindowBounds).
 *  Thử lại 1 lần nếu CDP chưa sẵn sàng (cửa sổ mới mở chưa có window id).
 *  Trả về true nếu xếp thành công. */
async function setWindowBounds(
  page: Page,
  bounds: { left: number; top: number; width: number; height: number }
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const cdp = await page.context().newCDPSession(page)
      const { windowId } = (await cdp.send('Browser.getWindowForTarget')) as { windowId: number }
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { ...bounds, windowState: 'normal' }
      })
      await cdp.detach()
      return true
    } catch {
      // Lần đầu thất bại (cửa sổ chưa sẵn sàng) — đợi ngắn rồi thử lại; lần 2 vẫn lỗi thì bỏ qua
      if (attempt === 0) await new Promise((r) => setTimeout(r, 400))
    }
  }
  return false
}

const LAUNCH_ARGS = [
  '--disable-blink-features=AutomationControlled',
  '--disable-infobars',
  '--no-sandbox',
  '--disable-dev-shm-usage',
  // Camera ảo — để tự quay video selfie khi giải checkpoint 282 xác minh danh tính
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
  // ===== Anti-detect: che dấu vết automation =====
  // Ẩn toolbar downloads
  '--disable-component-update',
  // Randomize renderer metrics (tránh fingerprint giống nhau giữa các acc)
  '--disable-background-networking',
  // Ẩn extension browsing
  '--disable-extensions',
  // Không gửi báo cáo lỗi (tránh leak thông tin môi trường)
  '--disable-breakpad',
  '--disable-client-side-phishing-detection',
  // Không hiện dialog "save password"
  '--disable-save-password-bubble',
  // Ẩn autofill suggestion
  '--disable-autofill-keyboard-accessory'
]

/** Lấy (và tạo nếu cần) một trình duyệt dùng chung. */
export function getBrowser(): Promise<Browser> {
  if (browser) return Promise.resolve(browser)
  if (browserPromise) return browserPromise

  browserPromise = (async () => {
    const settings = getSettings()
    // Khi bật "Chờ xác minh thủ công" thì bắt buộc hiện cửa sổ trình duyệt (để người dùng giải CAPTCHA)
    const headless = settings.manualCaptcha ? false : settings.headless
    currentHeadless = headless
    const launchOpts = {
      headless,
      args: LAUNCH_ARGS,
      timeout: 60000
    } as const
    let lastErr: unknown = null
    let autoDownloadError: string | null = null
    try {
      // 1) Google Chrome — Playwright tự tìm qua registry/đường dẫn chuẩn
      try {
        browser = await chromium.launch({ ...launchOpts, channel: 'chrome' })
      } catch (err) {
        lastErr = err
      }
      // 2) Chrome cài ở vị trí tùy chỉnh — tự phát hiện rồi mở trực tiếp bằng executablePath
      if (!browser) {
        const chromePath = findChromeExecutable()
        if (chromePath) {
          try {
            browser = await chromium.launch({ ...launchOpts, executablePath: chromePath })
          } catch (err) {
            lastErr = err
          }
        }
      }
      // 3) Microsoft Edge (mọi máy Windows đều có sẵn)
      if (!browser) {
        try {
          browser = await chromium.launch({ ...launchOpts, channel: 'msedge' })
        } catch (err) {
          lastErr = err
        }
      }
      // 4) Không có Chrome/Edge → nếu bật "Tự tải Chromium" thì tải rồi dùng Chromium kèm sẵn (chỉ thử 1 lần/phiên)
      if (!browser && settings.autoDownloadBrowser) {
        const res = await tryAutoDownloadBundledBrowser()
        if (res.ok) {
          try {
            browser = await chromium.launch(launchOpts)
          } catch (err) {
            lastErr = err
          }
        } else if (res.message) {
          autoDownloadError = res.message
        }
      }
    } catch (err) {
      lastErr = err
    }
    if (!browser) {
      const msg = lastErr instanceof Error ? lastErr.message : String(lastErr)
      const downloadPart = autoDownloadError ? ` Tự tải Chromium thất bại: ${autoDownloadError}` : ''
      throw new Error(
        `Không thể khởi động trình duyệt. BinCare ưu tiên Google Chrome — nếu máy không có Chrome/Edge, hãy bật "Tự tải Chromium" trong Cài đặt hoặc cài Google Chrome (https://www.google.com/chrome/).${downloadPart} Chi tiết: ${msg}`
      )
    }
    const currentBrowser = browser
    currentBrowser.on('disconnected', () => {
      // CHỈ reset khi đây vẫn là trình duyệt hiện tại — nếu một trình duyệt mới đã được khởi động
      // (ví dụ ngay sau khi đóng chủ động để đổi chế độ ẩn/hiện), không được xóa tham chiếu của nó
      if (browser !== currentBrowser) return
      browser = null
      browserPromise = null
      currentHeadless = true
      // Trình duyệt thoát thì mọi context đều đóng — xóa sạch danh sách đang giữ mở
      openContexts.clear()
      allContexts.clear()
      if (arrangeRetryTimer) {
        clearTimeout(arrangeRetryTimer)
        arrangeRetryTimer = null
      }
      notifyOpenContextsChange()
    })
    return browser
  })()

  return browserPromise
}

/** Cho biết trình duyệt đang dùng có chạy ẩn (headless) hay không. */
export function isCurrentBrowserHeadless(): boolean {
  return currentHeadless
}

/** Khi cài đặt "Chạy ẩn" hoặc "Chờ xác minh thủ công" thay đổi, đóng trình duyệt đang chạy nếu chế độ
 *  cửa sổ (ẩn/hiện) thay đổi — để lần mở kế tiếp khởi động lại đúng chế độ mới mà không cần khởi động lại app.
 *  `next` là cài đặt đã được hợp nhất (sau updateSettings). Trả về true nếu đã đóng. */
export function closeBrowserIfHeadlessChanged(next: { headless: boolean; manualCaptcha: boolean }): boolean {
  if (!browser) return false
  // Khi bật "Chờ xác minh thủ công" thì bắt buộc hiện cửa sổ trình duyệt (giống logic lúc khởi động)
  const wantHeadless = next.manualCaptcha ? false : next.headless
  if (wantHeadless === currentHeadless) return false
  void browser.close().catch(() => undefined)
  // browser.on('disconnected') tự reset lại toàn bộ (có kiểm tra tham chiếu để không phá trình duyệt mới) —
  // reset thêm ở đây cho chắc (nếu close không kích hoạt sự kiện)
  browser = null
  browserPromise = null
  currentHeadless = true
  return true
}

// ---------- Semaphore giới hạn số phiên đồng thời ----------

let active = 0
const waiters: Array<() => void> = []

export async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  const limit = Math.max(1, getSettings().concurrency)
  if (active >= limit) {
    await new Promise<void>((resolve) => waiters.push(resolve))
  }
  active += 1
  try {
    return await fn()
  } finally {
    active -= 1
    const next = waiters.shift()
    if (next) next()
  }
}

// ---------- Context riêng cho từng tài khoản ----------

function cookieToPlaywright(c: CookieItem): {
  name: string
  value: string
  domain: string
  path: string
  httpOnly: boolean
  secure: boolean
  sameSite: 'Strict' | 'Lax' | 'None'
} {
  return {
    name: c.name,
    value: c.value,
    domain: c.domain || '.facebook.com',
    path: c.path || '/',
    httpOnly: c.httpOnly,
    secure: c.secure,
    sameSite: c.sameSite
  }
}

/** Tạo một browser context riêng cho tài khoản (kèm cookie + proxy nếu có).
 *  QUAN TRỌNG: mọi cửa sổ trình duyệt của acc ĐỀU phải ra internet bằng đúng proxy đã gán (tránh bị
 *  Facebook quét khi nhiều acc dùng chung IP). Nếu caller không truyền proxy thì tự động lấy từ
 *  account.proxyId — đây là nơi duy nhất tạo context nên chỉ cần chốt ở đây là đủ. */
export async function openContext(
  account: Account,
  proxy?: ProxyInfo | null,
  opts?: { skipCookies?: boolean; checkpoint?: boolean }
): Promise<BrowserContext> {
  const b = opts?.checkpoint ? await getCheckpointBrowser() : await getBrowser()
  const contextOptions: BrowserContextOptions = {}
  // Tự lấy proxy từ proxyId của acc nếu caller không truyền (kể cả truyền null) — đảm bảo KHÔNG BAO
  // GIỜ lọt ra IP thật. Lưu ý: không thể "tắt proxy" bằng cách truyền null khi acc đã gán proxy —
  // đây là cố ý, để chắc chắn acc luôn ra internet bằng đúng proxy đã gán.
  const resolvedProxy = proxy ?? (account.proxyId ? getProxy(account.proxyId) ?? null : null)
  if (resolvedProxy && resolvedProxy.host) {
    const auth = resolvedProxy.username ? { username: resolvedProxy.username, password: resolvedProxy.password } : undefined
    contextOptions.proxy = {
      server: `${resolvedProxy.protocol}://${resolvedProxy.host}:${resolvedProxy.port}`,
      ...(auth ?? {})
    }
  }
  // Cấp quyền camera/mic cho context — cần để trang xác minh danh tính có thể quay video selfie
  contextOptions.permissions = ['camera', 'microphone']
  const ctx = await b.newContext(contextOptions)
  addLog('info', `[${account.name}] Context đã mở — proxy: ${resolvedProxy ? `${resolvedProxy.protocol}://${resolvedProxy.host}:${resolvedProxy.port}` : 'không dùng proxy'} | stealth: ON`)

  // ===== Anti-detect: inject stealth script vào mọi context =====
  // Che các đặc trưng fingerprint mà Facebook dùng để nhận diện automation:
  // navigator.webdriver, chrome object, plugins, languages, screen, WebGL vendor/renderer
  await ctx.addInitScript(STEALTH_SCRIPT)

  // Checkpoint: inject fake video stream có "mặt người" qua canvas
  // Flag --use-fake-device-for-media-stream chỉ tạo màn hình đen → Facebook không chấp nhận.
  // Script này override getUserMedia để trả về video stream từ canvas vẽ mặt nạ đơn giản.
  if (opts?.checkpoint) {
    await ctx.addInitScript(FACE_VIDEO_SCRIPT)
    addLog('info', '[checkpoint] Đã inject fake video stream (canvas face) cho checkpoint browser')
  }

  if (!opts?.skipCookies) {
    const cookies = (account.cookies ?? []).map((c) => cookieToPlaywright(c))
    if (cookies.length) await ctx.addCookies(cookies)
  }
  // Ghi nhận để mọi cửa sổ trình duyệt (mọi chức năng) đều được xếp lưới theo Bố cục trong Cài đặt
  trackContext(ctx)
  return ctx
}

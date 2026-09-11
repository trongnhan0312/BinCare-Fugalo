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

// Script inject vào browser để tạo fake video stream (canvas vẽ mặt người REALISTIC)
// Nâng cấp: chớp mắt tự nhiên, quay đầu nhẹ, ánh sáng thay đổi, breathing motion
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
    // Random seed cho mỗi context — mỗi acc có vẻ mặt hơi khác
    const seed = Math.random() * 1000;
    function noise(x) { return Math.sin(x * 127.1 + seed) * 43758.5453 % 1; }
    function lerp(a, b, t) { return a + (b - a) * t; }
    function smoothstep(t) { return t * t * (3 - 2 * t); }
    function draw() {
      frame++;
      const t = frame / 30;
      // === Background ===
      const bgR = 50 + Math.sin(t * 0.05) * 3;
      const bgG = 52 + Math.sin(t * 0.07) * 3;
      const bgB = 55 + Math.sin(t * 0.03) * 3;
      c.fillStyle = 'rgb(' + bgR + ',' + bgG + ',' + bgB + ')';
      c.fillRect(0, 0, W, H);
      // === Ambient light variation (ánh sáng môi trường thay đổi nhẹ) ===
      const lightX = W/2 + Math.sin(t * 0.15) * 40;
      const lightY = H * 0.3 + Math.cos(t * 0.12) * 20;
      const grad = c.createRadialGradient(lightX, lightY, 50, lightX, lightY, 350);
      grad.addColorStop(0, 'rgba(255,240,220,0.08)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = grad;
      c.fillRect(0, 0, W, H);
      // === Head movement (quay đầu nhẹ, không cố định) ===
      const headTilt = Math.sin(t * 0.25) * 0.03; // tilt trái/phải
      const headTurnX = Math.sin(t * 0.18) * 6;   // quay trái/phải
      const headNodY = Math.cos(t * 0.22) * 4;    // gật đầu
      const breathY = Math.sin(t * 1.2) * 2;      // hơi thở
      const mx = W/2 + headTurnX + Math.sin(t * 0.4 + seed) * 4;
      const my = H/2 + headNodY + breathY + Math.cos(t * 0.3) * 3;
      c.save();
      c.translate(mx, my);
      c.rotate(headTilt);
      // === Neck ===
      c.fillStyle = '#e8b888';
      c.beginPath(); c.ellipse(0, 115, 28, 40, 0, 0, Math.PI*2); c.fill();
      // === Shoulders ===
      c.fillStyle = '#556b8a';
      c.beginPath(); c.ellipse(0, 160, 90, 35, 0, 0, Math.PI*2); c.fill();
      c.fillStyle = '#4a5f7d';
      c.beginPath(); c.ellipse(0, 165, 85, 30, 0, 0, Math.PI*2); c.fill();
      // === Hair ===
      c.fillStyle = '#1a0a00';
      c.beginPath(); c.ellipse(0, -80, 95, 52, 0, Math.PI, Math.PI*2); c.fill();
      c.beginPath(); c.ellipse(-35, -65, 55, 32, -0.15, Math.PI, Math.PI*2); c.fill();
      c.beginPath(); c.ellipse(35, -65, 55, 32, 0.15, Math.PI, Math.PI*2); c.fill();
      // Hair strands (sợi tóc)
      c.strokeStyle = '#2a1505'; c.lineWidth = 1.5;
      for (let i = 0; i < 8; i++) {
        const hx = -40 + i * 10;
        const hy = -100 + Math.sin(t * 0.3 + i) * 2;
        c.beginPath();
        c.moveTo(hx, hy);
        c.quadraticCurveTo(hx + Math.sin(t * 0.2 + i) * 3, hy + 30, hx + Math.sin(t * 0.15 + i) * 5, hy + 55);
        c.stroke();
      }
      // === Face shape (hình dạng khuôn mặt tự nhiên hơn) ===
      c.fillStyle = '#f0c890';
      c.beginPath();
      c.moveTo(-82, -20);
      c.quadraticCurveTo(-90, 20, -70, 60);
      c.quadraticCurveTo(-50, 95, 0, 100);
      c.quadraticCurveTo(50, 95, 70, 60);
      c.quadraticCurveTo(90, 20, 82, -20);
      c.quadraticCurveTo(70, -70, 0, -75);
      c.quadraticCurveTo(-70, -70, -82, -20);
      c.fill();
      // === Skin shadow (bóng đổ nhẹ trên mặt) ===
      const shadowGrad = c.createLinearGradient(-80, -70, 80, 100);
      shadowGrad.addColorStop(0, 'rgba(200,150,100,0)');
      shadowGrad.addColorStop(0.5, 'rgba(180,130,80,0.05)');
      shadowGrad.addColorStop(1, 'rgba(150,100,60,0.1)');
      c.fillStyle = shadowGrad;
      c.beginPath();
      c.moveTo(-82, -20);
      c.quadraticCurveTo(-90, 20, -70, 60);
      c.quadraticCurveTo(-50, 95, 0, 100);
      c.quadraticCurveTo(50, 95, 70, 60);
      c.quadraticCurveTo(90, 20, 82, -20);
      c.quadraticCurveTo(70, -70, 0, -75);
      c.quadraticCurveTo(-70, -70, -82, -20);
      c.fill();
      // === Ears ===
      c.fillStyle = '#e8b888';
      c.beginPath(); c.ellipse(-82, -5, 12, 20, -0.1, 0, Math.PI*2); c.fill();
      c.beginPath(); c.ellipse(82, -5, 12, 20, 0.1, 0, Math.PI*2); c.fill();
      // === Eyes (mắt — chớp mắt tự nhiên!) ===
      const blinkCycle = t % 4; // mỗi 4 giây chớp 1 lần
      let eyeOpen = 1;
      if (blinkCycle > 3.7 && blinkCycle < 3.9) {
        // Đang chớp — smooth close/open
        const bt = (blinkCycle - 3.7) / 0.2;
        eyeOpen = bt < 0.5 ? 1 - bt * 2 : (bt - 0.5) * 2;
      }
      // Đôi mắt mở — ellipse bị nén theo eyeOpen
      for (const side of [-1, 1]) {
        const ex = side * 28;
        const ey = -15;
        // whites
        c.fillStyle = '#fff';
        c.beginPath(); c.ellipse(ex, ey, 16, 11 * eyeOpen, 0, 0, Math.PI*2); c.fill();
        // iris
        const irisX = ex + Math.sin(t * 0.8) * 2;
        c.fillStyle = '#1a3060';
        c.beginPath(); c.arc(irisX, ey, 7 * eyeOpen, 0, Math.PI*2); c.fill();
        // pupil
        c.fillStyle = '#000';
        c.beginPath(); c.arc(irisX, ey, 3 * eyeOpen, 0, Math.PI*2); c.fill();
        // Highlight (ánh sáng)
        if (eyeOpen > 0.3) {
          c.fillStyle = 'rgba(255,255,255,0.6)';
          c.beginPath(); c.arc(irisX + 2, ey - 2, 2, 0, Math.PI*2); c.fill();
        }
        // Eyelid shadow khi nhắm
        if (eyeOpen < 0.8) {
          c.fillStyle = '#e0b888';
          c.beginPath(); c.ellipse(ex, ey - 4, 18, 12 * (1 - eyeOpen), 0, 0, Math.PI*2); c.fill();
        }
        // Eyebrows (lông mày — chuyển động nhẹ)
        c.strokeStyle = '#2a1505'; c.lineWidth = 2.5;
        const browY = ey - 22 + Math.sin(t * 0.3 + side) * 1.5;
        c.beginPath();
        c.moveTo(ex - 14, browY + 2);
        c.quadraticCurveTo(ex, browY - 3, ex + 14, browY + 1);
        c.stroke();
      }
      // === Nose (mũi) ===
      c.strokeStyle = '#d4a574'; c.lineWidth = 1.5;
      c.beginPath();
      c.moveTo(0, -8);
      c.quadraticCurveTo(3 + Math.sin(t * 0.1) * 1, 15, 0, 22);
      c.quadraticCurveTo(-8, 28, 0, 30);
      c.stroke();
      // Nostrils
      c.fillStyle = '#c89870';
      c.beginPath(); c.ellipse(-5, 28, 4, 2.5, 0, 0, Math.PI*2); c.fill();
      c.beginPath(); c.ellipse(5, 28, 4, 2.5, 0, 0, Math.PI*2); c.fill();
      // === Mouth (miệng — hơi chuyển động như đang nói) ===
      const mouthOpen = Math.abs(Math.sin(t * 0.6)) * 2;
      c.strokeStyle = '#b85050'; c.lineWidth = 2.5;
      c.beginPath();
      c.moveTo(-18, 48);
      c.quadraticCurveTo(-8, 44 + mouthOpen, 0, 46);
      c.quadraticCurveTo(8, 44 + mouthOpen, 18, 48);
      c.stroke();
      // Lower lip
      c.strokeStyle = '#c86060'; c.lineWidth = 2;
      c.beginPath();
      c.moveTo(-15, 50);
      c.quadraticCurveTo(0, 56 + mouthOpen, 15, 50);
      c.stroke();
      // === Hands (tay — thỉnh thoảng chạm mặt) ===
      if (Math.sin(t * 0.15 + seed) > 0.85) {
        c.fillStyle = '#e8b888';
        const handX = 70 + Math.sin(t * 0.5) * 5;
        const handY = 40 + Math.cos(t * 0.4) * 5;
        c.beginPath(); c.ellipse(handX, handY, 15, 20, 0.3, 0, Math.PI*2); c.fill();
        // Fingers
        for (let f = 0; f < 4; f++) {
          c.beginPath();
          c.ellipse(handX - 5 + f * 4, handY - 15, 3, 8, 0.1 * f, 0, Math.PI*2);
          c.fill();
        }
      }
      c.restore();
      // === Subtle noise grain (nhiễu nhẹ — giống camera thật) ===
      if (frame % 3 === 0) {
        const imageData = c.getImageData(0, 0, W, H);
        const data = imageData.data;
        for (let i = 0; i < data.length; i += 16) {
          const n = (Math.random() - 0.5) * 6;
          data[i] += n; data[i+1] += n; data[i+2] += n;
        }
        c.putImageData(imageData, 0, 0);
      }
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

/** Đóng cửa sổ trình duyệt đang giữ mở của tài khoản (nếu có) — dùng trước khi mở context mới
 *  để tránh 1 account mở 2 Chrome. */
export function closeExistingOpenContext(accountId: string): void {
  const prev = openContexts.get(accountId)
  if (prev) {
    void prev.close().catch(() => undefined)
    openContexts.delete(accountId)
    notifyOpenContextsChange()
  }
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

  // ĐÓNG CẢ main browser + checkpoint browser (không chỉ contexts)
  await closeCheckpointBrowser()
  if (browser) {
    await browser.close().catch(() => undefined)
    browser = null
    browserPromise = null
  }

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

// ---------- Đóng context an toàn (có timeout防止 ctx.close() treo) ----------

const SAFE_CLOSE_TIMEOUT_MS = 8000

/** Đóng browser context nhưng không bao giờ chờ quá SAFE_CLOSE_TIMEOUT_MS.
 *  ctx.close() đôi khi treo vô hạn trên Windows hoặc khi browser bị crash — timeout đảm bảo
 *  cửa sổ sẽ "được coi là đã đóng" sau 8 giây để luồng chính không bị block. */
export async function safeCloseContext(ctx: BrowserContext | null): Promise<void> {
  if (!ctx) return
  await Promise.race([
    ctx.close().catch(() => undefined),
    new Promise<void>((r) => setTimeout(r, SAFE_CLOSE_TIMEOUT_MS))
  ])
}

// ---------- Sắp xếp cửa sổ trình duyệt thành lưới (cols × rows theo cài đặt) ----------

// Tất cả context đang mở từ MỌI chức năng (đăng nhập, chạy kịch bản, quét thông tin, giải checkpoint,
// check live...). Khác với openContexts (chỉ các cửa sổ được GIỮ MỞ sau đăng nhập), set này bao gồm cả
// các cửa sổ tạm thời — để mọi cửa sổ trình duyệt đều được xếp thành lưới theo Bố cục trong Cài đặt.
const allContexts = new Set<BrowserContext>()

/** Ghi nhận một context trình duyệt vừa được mở (bất kể chức năng nào) để sắp xếp thành lưới.
 *  CHỈ auto-arrange khi browserAutoArrange=true. Nếu tắt, user tự di chuyển cửa sổ. */
export function trackContext(ctx: BrowserContext): void {
  allContexts.add(ctx)
  // Cửa sổ mới mở → reset retry delay để xếp ngay (không chờ backoff từ lần trước)
  arrangeRetryDelay = 500
  ctx.on('close', () => {
    allContexts.delete(ctx)
    if (getSettings().browserAutoArrange) arrangeOpenContexts()
  })
  // Cửa sổ mới mở → chỉ arrange nếu đang bật auto-arrange
  // KHÔNG auto-arrange trên page.load để tránh cửa sổ "nhảy" khi user đã di chuyển thủ công
  ctx.on('page', () => {
    if (getSettings().browserAutoArrange) arrangeOpenContexts()
  })
  if (getSettings().browserAutoArrange) arrangeOpenContexts()
}

let arrangeTimer: NodeJS.Timeout | null = null
// Tự xếp lại sau khi xếp thất bại (CDP chưa sẵn sàng / cửa sổ chưa hiện đầy đủ) — chữa các lần xếp
// không thành công. Chỉ giữ vòng lặp khi còn cửa sổ CHƯA được xếp đúng, kèm backoff để không quá tải.
let arrangeRetryTimer: NodeJS.Timeout | null = null
let arrangeRetryDelay = 500 // Bắt đầu retry nhanh (500ms) để xếp cửa sổ mới mở ngay

/** Sắp xếp MỌI cửa sổ trình duyệt đang mở thành lưới (theo cài đặt Bố cục). Debounce để không chạy liên tục khi mở/đóng hàng loạt.
 *  force=true: sắp xếp NGAY LẬP TỨC bất kể browserAutoArrange (dùng cho nút "Sắp xếp ngay"). */
export function arrangeOpenContexts(force = false): void {
  if (force) {
    forceArrange = true
    // Force: xếp ngay, không debounce
    if (arrangeTimer) clearTimeout(arrangeTimer)
    void doArrangeOpenContexts()
    return
  }
  if (arrangeTimer) clearTimeout(arrangeTimer)
  arrangeTimer = setTimeout(() => {
    void doArrangeOpenContexts()
  }, 400)
}

let forceArrange = false // Bật khi user bấm "Sắp xếp ngay" — bypass browserAutoArrange

async function doArrangeOpenContexts(): Promise<void> {
  // Chạy ẩn thì không có cửa sổ để sắp xếp
  if (currentHeadless) return
  const settings = getSettings()
  // Nếu tắt "Tự xếp lại" → không auto arrange (user tự di chuyển)
  // NHƯNG nếu force (user bấm "Sắp xếp ngay") hoặc đang retry thì vẫn xếp
  if (!settings.browserAutoArrange && !forceArrange && !arrangeRetryTimer) {
    clearArrangeRetry()
    return
  }
  forceArrange = false // Reset flag sau khi dùng
  const contexts = [...allContexts]
  if (contexts.length === 0) {
    // Không còn cửa sổ nào — dừng vòng lặp tự xếp lại
    clearArrangeRetry()
    return
  }

  const cols = Math.max(1, Math.min(10, settings.browserCols || 3))
  const rows = Math.max(1, Math.min(10, settings.browserRows || 2))
  const gap = Math.max(2, Math.min(50, settings.browserGap || 4))
  // Chrome window decoration: title bar (~30px) + borders (~2px each side)
  // Dùng offset để bù viền → nội dung Facebook vừa khít ô lưới
  const CHROME_TITLE_BAR = 30
  const CHROME_SIDE_BORDER = 2
  const CHROME_BOTTOM_BORDER = 2
  const chromeOffsetX = CHROME_SIDE_BORDER * 2 // trái + phải
  const chromeOffsetY = CHROME_TITLE_BAR + CHROME_BOTTOM_BORDER // trên + dưới

  const pages: Page[] = []
  for (const ctx of contexts) {
    const page = ctx.pages().find((p) => !p.isClosed())
    if (page) pages.push(page)
  }
  if (pages.length === 0) {
    scheduleArrangeRetry()
    return
  }

  let allPlaced = true
  try {
    const { workArea } = screen.getPrimaryDisplay()
    // rows = số hàng TỐI ĐA hiển thị trên màn hình
    // Nếu nhiều cửa sổ hơn → chồng lên lớp dưới (không đè mép)
    const visibleRows = Math.min(rows, Math.ceil(pages.length / cols))

    // Kích thước THỰC TẾ của vùng nội dung trong 1 ô lưới (trừ viền Chrome)
    const cellW = Math.floor((workArea.width - gap * (cols - 1)) / cols) - chromeOffsetX
    const cellH = Math.floor((workArea.height - gap * (visibleRows - 1)) / visibleRows) - chromeOffsetY

    // Kích thước người dùng muốn (browserWinW × browserWinH) — coi đây là kích thước nội dung mong muốn
    const userW = Math.max(300, Math.min(1920, settings.browserWinW || 480)) - chromeOffsetX
    const userH = Math.max(200, Math.min(1080, settings.browserWinH || 320)) - chromeOffsetY

    // Tính toán kích thước THỰC: lấy MIN(giá trị lưới, giá trị người dùng) để không bị cắt
    // Đồng thời giữ tỷ lệ khung hình của người dùng nếu fits trong ô lưới
    let contentW: number
    let contentH: number
    if (userW <= cellW && userH <= cellH) {
      // Kích thước người dùng vừa trong ô lưới → dùng đúng kích thước đó
      contentW = userW
      contentH = userH
    } else if (userW <= cellW) {
      // Rộng vừa nhưng cao quá → giảm cao theo tỷ lệ, giữ nguyên rộng
      const scale = cellH / userH
      contentW = Math.min(userW, Math.floor(userW * scale))
      contentH = cellH
    } else if (userH <= cellH) {
      // Cao vừa nhưng rộng quá → giảm rộng theo tỷ lệ, giữ nguyên cao
      const scale = cellW / userW
      contentW = cellW
      contentH = Math.min(userH, Math.floor(userH * scale))
    } else {
      // Cả hai đều quá → scale cả hai theo tỷ lệ nhỏ nhất
      const scale = Math.min(cellW / userW, cellH / userH)
      contentW = Math.floor(userW * scale)
      contentH = Math.floor(userH * scale)
    }

    const winW = contentW + chromeOffsetX
    const winH = contentH + chromeOffsetY

    // Căn giữa lưới trên màn hình
    const gridW = contentW * cols + gap * (cols - 1)
    const gridH = contentH * visibleRows + gap * (visibleRows - 1)
    const offsetX = workArea.x + Math.floor((workArea.width - gridW) / 2)
    const offsetY = workArea.y + Math.floor((workArea.height - gridH) / 2)
    // Đặt vị trí TẤT CẢ cửa sổ song song — tránh sequential 14 windows × 400ms = 5.6s
    const results = await Promise.allSettled(
      pages.map((page, i) => {
        const col = i % cols
        const row = Math.floor(i / cols)
        const displayRow = Math.min(row, visibleRows - 1)
        const x = offsetX + col * (contentW + gap) - CHROME_SIDE_BORDER
        const y = offsetY + displayRow * (contentH + gap) - CHROME_TITLE_BAR
        return setWindowBounds(page, {
          left: Math.max(0, x),
          top: Math.max(0, y),
          width: winW,
          height: winH
        })
      })
    )
    allPlaced = results.every((r) => r.status === 'fulfilled' && r.value === true)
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
  arrangeRetryDelay = Math.min(8000, arrangeRetryDelay * 2)
}

/** Đặt vị trí/kích thước cửa sổ trình duyệt qua CDP (Browser.setWindowBounds).
 *  Thử lại 1 lần nếu CDP chưa sẵn sàng (cửa sổ mới mở chưa có window id).
 *  Trả về true nếu xếp thành công. */
async function setWindowBounds(
  page: Page,
  bounds: { left: number; top: number; width: number; height: number }
): Promise<boolean> {
  // Thử tối đa 4 lần với delay tăng dần — windows mới mở cần thời gian để CDP sẵn sàng
  const delays = [300, 600, 1000, 1500]
  for (let attempt = 0; attempt < delays.length; attempt++) {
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
      if (attempt < delays.length - 1) await new Promise((r) => setTimeout(r, delays[attempt]))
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

  // ===== Anti-detect nâng cao: fingerprint ngẫu nhiên mỗi context =====
  // Mỗi account có viewport, screen, timezone, user agent khác nhau → tránh bị Facebook detect
  // cùng 1 fingerprint từ nhiều acc-opening cùng lúc
  const fingerprints = [
    { w: 1366, h: 768, tz: 'Asia/Ho_Chi_Minh', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1920, h: 1080, tz: 'Asia/Ho_Chi_Minh', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1440, h: 900, tz: 'Asia/Ho_Chi_Minh', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1280, h: 720, tz: 'Asia/Ho_Chi_Minh', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1536, h: 864, tz: 'Asia/Ho_Chi_Minh', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1280, h: 800, tz: 'Asia/Ho_Chi_Minh', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15', vendor: 'Apple Computer, Inc.' },
    { w: 1600, h: 900, tz: 'Asia/Ho_Chi_Minh', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1366, h: 768, tz: 'Asia/Ho_Chi_Minh', ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36', vendor: 'Google Inc.' }
  ]
  const fp = fingerprints[Math.floor(Math.random() * fingerprints.length)]
  await ctx.addInitScript(`(() => {
    // Override screen properties
    Object.defineProperty(screen, 'width', { get: () => ${fp.w}, configurable: true })
    Object.defineProperty(screen, 'height', { get: () => ${fp.h}, configurable: true })
    Object.defineProperty(screen, 'availWidth', { get: () => ${fp.w}, configurable: true })
    Object.defineProperty(screen, 'availHeight', { get: () => ${fp.h - 40}, configurable: true })
    Object.defineProperty(screen, 'colorDepth', { get: () => 24, configurable: true })
    Object.defineProperty(screen, 'pixelDepth', { get: () => 24, configurable: true })
    // Override navigator properties
    Object.defineProperty(navigator, 'userAgent', { get: () => '${fp.ua}', configurable: true })
    Object.defineProperty(navigator, 'vendor', { get: () => '${fp.vendor}', configurable: true })
    Object.defineProperty(navigator, 'platform', { get: () => 'Win32', configurable: true })
    // Override devicePixelRatio
    Object.defineProperty(window, 'devicePixelRatio', { get: () => ${Math.random() > 0.5 ? 1.5 : 1}, configurable: true })
    // Override timezone
    const origResolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
    Intl.DateTimeFormat.prototype.resolvedOptions = function() {
      const result = origResolvedOptions.call(this);
      result.timeZone = '${fp.tz}';
      return result;
    };
  })()`)
  addLog('info', `[${account.name}] Fingerprint ngẫu nhiên: ${fp.w}x${fp.h}, ${fp.tz}, ${fp.vendor}`)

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

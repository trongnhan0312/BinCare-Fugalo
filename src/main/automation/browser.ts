// ===== Quản lý trình duyệt Playwright + giới hạn số phiên chạy song song =====

import { app, screen } from 'electron'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from 'playwright-core'
import { getProxy, getSettings } from '../store'
import { addLog } from '../store'
import { findChromeExecutable, getBrowserStatus, tryAutoDownloadBundledBrowser } from './browserInstall'
import { ensureCookieExtension } from './cookieExtension'
import { clearAccountBrowserData, getOrCreateAccountProfile, pickEngineForAccount } from './profileStore'
import type { Account, CookieItem, ProxyInfo } from '../types'

let browser: Browser | null = null
let browserPromise: Promise<Browser> | null = null
// Trạng thái headless và tên nhân trình duyệt đang dùng — ghi vào nhật ký để người dùng dễ theo dõi
let currentHeadless = true
let currentBrowserLabel = 'Chromium'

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
  try {
    delete Object.getPrototypeOf(navigator).webdriver
  } catch (e) {}

  // 2) Giả lập chrome object (Chrome DevTools Protocol) — headless không có
  if (!window.chrome) {
    window.chrome = {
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
    const arr = plugins.map((p) => {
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
        arr.forEach((p, i) => { list[i] = p })
        Object.defineProperties(list, {
          length: { value: arr.length },
          item: { value: (i) => arr[i] || null },
          namedItem: { value: (n) => arr.find((p) => p.name === n) || null },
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
      get: () => ['vi-VN', 'vi', 'en-US', 'en'],
      configurable: true
    })
  }

  // 5) Che Permissions API — headless trả 'denied' cho camera/microphone
  if (navigator.permissions) {
    const origQuery = navigator.permissions.query.bind(navigator.permissions)
    navigator.permissions.query = async (desc) => {
      if (desc && (desc.name === 'camera' || desc.name === 'microphone' || desc.name === 'notifications')) {
        return { state: 'prompt', onchange: null }
      }
      return origQuery(desc)
    }
  }

  // 6) Mask WebGL fingerprint
  if (typeof WebGLRenderingContext !== 'undefined') {
    const getParameter = WebGLRenderingContext.prototype.getParameter
    WebGLRenderingContext.prototype.getParameter = function (param) {
      if (param === 0x9245) return 'Intel Inc.'
      if (param === 0x9246) return 'Intel Iris OpenGL Engine'
      return getParameter.call(this, param)
    }
  }
  if (typeof WebGL2RenderingContext !== 'undefined') {
    const getParameter2 = WebGL2RenderingContext.prototype.getParameter
    if (getParameter2) {
      WebGL2RenderingContext.prototype.getParameter = function (param) {
        if (param === 0x9245) return 'Intel Inc.'
        if (param === 0x9246) return 'Intel Iris OpenGL Engine'
        return getParameter2.call(this, param)
      }
    }
  }

  // 7) Che iframe contentWindow
  try {
    const origAttachShadow = HTMLElement.prototype.attachShadow
    HTMLElement.prototype.attachShadow = function () {
      return origAttachShadow.apply(this, arguments)
    }
  } catch (e) {}

  // 8) Override toString() để tránh detect function override
  const nativeToString = Function.prototype.toString
  Function.prototype.toString = function () {
    if (this === Function.prototype.toString) return 'function toString() { [native code] }'
    return nativeToString.call(this)
  }

  // 9) Che navigator.connection
  if (navigator.connection) {
    Object.defineProperty(navigator.connection, 'rtt', { get: () => 50, configurable: true })
  }
})()
`

const LINUX_SANDBOX_ARGS = process.platform === 'linux' ? ['--no-sandbox'] : []

const CHECKPOINT_LAUNCH_ARGS = [
  '--disable-blink-features=AutomationControlled',
  '--disable-infobars',
  ...LINUX_SANDBOX_ARGS,
  '--disable-dev-shm-usage',
  // Camera ảo qua JS injection (addInitScript) — flag --use-fake-device-for-media-stream
  // chỉ tạo màn hình đen nên Facebook không chấp nhận. Script inject canvas face video.
  '--use-fake-ui-for-media-stream',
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
      if (!stopped) rafId = requestAnimationFrame(draw);
    }
    let stopped = false;
    let rafId = 0;
    let actx = null;
    let osc = null;
    draw();
    const vs = canvas.captureStream(24);
    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      if (rafId) cancelAnimationFrame(rafId);
      try { if (osc) osc.stop(); } catch (e) {}
      try { if (actx && actx.state !== 'closed') actx.close(); } catch (e) {}
    };
    if (constraints.audio) {
      try {
        actx = new AudioContext();
        osc = actx.createOscillator();
        const gain = actx.createGain();
        gain.gain.value = 0;
        const dest = actx.createMediaStreamDestination();
        osc.connect(gain); gain.connect(dest); osc.start();
        for (const tr of dest.stream.getTracks()) vs.addTrack(tr);
      } catch(e) {}
    }
    for (const tr of vs.getTracks()) {
      tr.addEventListener('ended', cleanup);
    }
    window.addEventListener('pagehide', cleanup, { once: true });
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
    try {
      addLog('info', '[checkpoint] Đang khởi động Chromium checkpoint browser (camera ảo)...')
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
    } catch (err) {
      checkpointBrowserPromise = null
      throw err
    }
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

const externalOpenContexts = new Map<string, () => void>()

export function registerExternalOpenContext(accountId: string, closeFn: () => void): void {
  const prev = externalOpenContexts.get(accountId)
  if (prev) {
    try {
      prev()
    } catch {
      // ignore
    }
  }
  externalOpenContexts.set(accountId, closeFn)
  notifyOpenContextsChange()
}

export function unregisterExternalOpenContext(accountId: string): void {
  if (externalOpenContexts.delete(accountId)) {
    notifyOpenContextsChange()
  }
}

/** Danh sách id tài khoản đang có cửa sổ trình duyệt được giữ mở. */
export function getOpenContextAccountIds(): string[] {
  return [...new Set([...openContexts.keys(), ...externalOpenContexts.keys()])]
}

/** Đóng tất cả cửa sổ trình duyệt đang giữ mở (sau đăng nhập). Trả về số cửa sổ đã đóng. */
export async function closeAllOpenContexts(): Promise<number> {
  const contexts = [...openContexts.values()]
  const ids = [...openContexts.keys()]
  const extClosers = [...externalOpenContexts.entries()]
  externalOpenContexts.clear()
  for (const [, closeFn] of extClosers) {
    try {
      closeFn()
    } catch {
      // ignore
    }
  }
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

  return contexts.length + extClosers.length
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
  let timer: NodeJS.Timeout | null = null
  let timedOut = false
  try {
    await Promise.race([
      ctx.close().catch(() => undefined),
      new Promise<void>((r) => {
        timer = setTimeout(() => {
          timedOut = true
          r()
        }, SAFE_CLOSE_TIMEOUT_MS)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
    if (timedOut) {
      allContexts.delete(ctx)
    }
  }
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

export interface GridBoundsOpts {
  browserCols?: number
  browserRows?: number
  browserWinW?: number
  browserWinH?: number
  browserGap?: number
  browserFitScreen?: boolean
}

/**
 * Tính tọa độ & kích thước cửa sổ trình duyệt cho vị trí `index` trong lưới `cols × rows`.
 * - Khi `browserFitScreen !== false` (mặc định): chia đều khít toàn màn hình `workArea`
 *   (ví dụ 3 cửa sổ trên 1 hàng, mỗi cửa sổ rộng 1/3 màn hình và cao hết `workArea.height`).
 * - Khi `browserFitScreen === false`: dùng kích thước thủ công `browserWinW × browserWinH` căn giữa.
 */
export function computeBrowserGridBounds(
  workArea: { x: number; y: number; width: number; height: number },
  index: number,
  totalWindows: number,
  opts: GridBoundsOpts
): { left: number; top: number; width: number; height: number } {
  const cols = Math.max(1, Math.min(10, opts.browserCols || 3))
  const rows = Math.max(1, Math.min(10, opts.browserRows || 1))
  const gap = Math.max(0, Math.min(50, opts.browserGap ?? 2))
  const fitScreen = opts.browserFitScreen ?? true
  const visibleRows = Math.min(rows, Math.max(1, Math.ceil(Math.max(1, totalWindows) / cols)))

  const col = index % cols
  const row = Math.floor(index / cols)
  const displayRow = Math.min(row, visibleRows - 1)

  if (fitScreen) {
    const cellW = Math.floor((workArea.width - gap * (cols - 1)) / cols)
    const cellH = Math.floor((workArea.height - gap * (visibleRows - 1)) / visibleRows)
    const left = workArea.x + col * (cellW + gap)
    const top = workArea.y + displayRow * (cellH + gap)
    // Cột cuối và hàng cuối khớp sát mép phải/dưới để không thừa pixel lẻ
    const width = col === cols - 1 ? workArea.width - col * (cellW + gap) : cellW
    const height = displayRow === visibleRows - 1 ? workArea.height - displayRow * (cellH + gap) : cellH
    return {
      left: Math.max(0, left),
      top: Math.max(0, top),
      width: Math.max(300, width),
      height: Math.max(240, height)
    }
  }

  // Chế độ thủ công: giữ kích thước browserWinW × browserWinH (tự co lại nếu vượt ô lưới)
  const cellW = Math.floor((workArea.width - gap * (cols - 1)) / cols)
  const cellH = Math.floor((workArea.height - gap * (visibleRows - 1)) / visibleRows)
  const userW = Math.max(300, Math.min(1920, opts.browserWinW || 480))
  const userH = Math.max(200, Math.min(1080, opts.browserWinH || 320))
  const winW = Math.min(cellW, userW)
  const winH = Math.min(cellH, userH)
  const gridW = winW * cols + gap * (cols - 1)
  const gridH = winH * visibleRows + gap * (visibleRows - 1)
  const offsetX = workArea.x + Math.floor((workArea.width - gridW) / 2)
  const offsetY = workArea.y + Math.floor((workArea.height - gridH) / 2)
  return {
    left: Math.max(0, offsetX + col * (winW + gap)),
    top: Math.max(0, offsetY + displayRow * (winH + gap)),
    width: winW,
    height: winH
  }
}

async function doArrangeOpenContexts(): Promise<void> {
  const settings = getSettings()
  // Dùng trực tiếp cài đặt hiện tại thay vì biến currentHeadless (vì getCheckpointBrowser không gọi getBrowser)
  const effectiveHeadless = settings.manualCaptcha ? false : settings.headless
  if (effectiveHeadless) return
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
    // Đặt vị trí TẤT CẢ cửa sổ song song theo thứ tự lần lượt (0 → cột 1, 1 → cột 2, 2 → cột 3...)
    const results = await Promise.allSettled(
      pages.map((page, i) => {
        const bounds = computeBrowserGridBounds(workArea, i, pages.length, settings)
        return setWindowBounds(page, bounds)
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
    let cdp: Awaited<ReturnType<BrowserContext['newCDPSession']>> | null = null
    try {
      cdp = await page.context().newCDPSession(page)
      const { windowId } = (await cdp.send('Browser.getWindowForTarget')) as { windowId: number }
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { ...bounds, windowState: 'normal' }
      })
      return true
    } catch {
      if (attempt < delays.length - 1) await new Promise((r) => setTimeout(r, delays[attempt]))
    } finally {
      await cdp?.detach().catch(() => undefined)
    }
  }
  return false
}

const LAUNCH_ARGS = [
  '--disable-blink-features=AutomationControlled',
  '--disable-infobars',
  ...LINUX_SANDBOX_ARGS,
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
  if (browser && browser.isConnected()) return Promise.resolve(browser)
  if (browser && !browser.isConnected()) {
    browser = null
  }
  if (browserPromise) return browserPromise

  browserPromise = (async () => {
    try {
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
          currentBrowserLabel = 'Google Chrome'
        } catch (err) {
          lastErr = err
        }
        // 2) Chrome cài ở vị trí tùy chỉnh — tự phát hiện rồi mở trực tiếp bằng executablePath
        if (!browser) {
          const chromePath = findChromeExecutable()
          if (chromePath) {
            try {
              browser = await chromium.launch({ ...launchOpts, executablePath: chromePath })
              currentBrowserLabel = 'Google Chrome (tùy chỉnh)'
            } catch (err) {
              lastErr = err
            }
          }
        }
        // 3) Microsoft Edge (mọi máy Windows đều có sẵn)
        if (!browser) {
          try {
            browser = await chromium.launch({ ...launchOpts, channel: 'msedge' })
            currentBrowserLabel = 'Microsoft Edge'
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
              currentBrowserLabel = 'Chromium bundled'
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
    } catch (err) {
      browserPromise = null
      throw err
    }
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
  while (active >= Math.max(1, getSettings().concurrency)) {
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

/**
 * Giải quyết proxy bắt buộc cho tài khoản theo nguyên tắc fail-closed:
 * - Nếu acc đã gán `proxyId` nhưng proxy không còn tồn tại trong store hoặc đang ở trạng thái `fail` → throw lỗi, KHÔNG fallback ra IP thật.
 * - Nếu bật cài đặt `requireProxy` mà acc chưa gán proxy hợp lệ → throw lỗi, KHÔNG kết nối trực tiếp.
 */
export function resolveAccountProxy(account: Account, proxy?: ProxyInfo | null): ProxyInfo | null {
  const resolved = proxy ?? (account.proxyId ? getProxy(account.proxyId) ?? null : null)
  const settings = getSettings()

  if (account.proxyId && (!resolved || !resolved.host)) {
    throw new Error(`[${account.name}] Proxy đã gán không tồn tại hoặc không hợp lệ — đã chặn kết nối để tránh dùng IP thật`)
  }
  if (settings.requireProxy && (!resolved || !resolved.host)) {
    throw new Error(`[${account.name}] Đang bật "Bắt buộc dùng Proxy" nhưng tài khoản chưa được gán proxy — hãy gán proxy trước khi chạy`)
  }
  if (resolved && resolved.status === 'fail' && settings.requireProxy) {
    throw new Error(`[${account.name}] Proxy ${resolved.host}:${resolved.port} đang ở trạng thái Lỗi — đã chặn kết nối để tránh rò rỉ IP thật`)
  }
  return resolved && resolved.host ? resolved : null
}

/** Mở persistent context gắn thư mục `profileDir` (và nạp extension "Get Token Cookie" nếu yêu cầu).
 *  Trả về null nếu không thể khởi động (caller sẽ fallback về context thường). */
async function launchPersistentProfileContext(
  contextOptions: BrowserContextOptions,
  opts: { profileDir: string; cleanupOnClose: boolean; useCookieExtension?: boolean }
): Promise<{ ctx: BrowserContext; browserLabel: string; extensionLoaded: boolean } | null> {
  const extDir = opts.useCookieExtension ? await ensureCookieExtension() : null

  const settings = getSettings()
  const headless = settings.manualCaptcha ? false : settings.headless
  currentHeadless = headless

  // Mở sẵn đúng vị trí & kích thước ô lưới kế tiếp (cột 1 → 2 → 3 trên 1 hàng) để cửa sổ không nhảy vị trí
  const windowGeomArgs: string[] = []
  if (!headless) {
    try {
      const { workArea } = screen.getPrimaryDisplay()
      const slotIdx = allContexts.size
      const bounds = computeBrowserGridBounds(
        workArea,
        slotIdx,
        Math.max(slotIdx + 1, settings.browserCols || 3),
        settings
      )
      windowGeomArgs.push(`--window-position=${bounds.left},${bounds.top}`, `--window-size=${bounds.width},${bounds.height}`)
    } catch {
      // ignore if screen API unavailable
    }
  }

  const launchArgs = extDir
    ? [
        ...LAUNCH_ARGS.filter((a) => a !== '--disable-extensions'),
        `--disable-extensions-except=${extDir}`,
        `--load-extension=${extDir}`,
        ...windowGeomArgs,
        ...(headless ? ['--headless=new'] : [])
      ]
    : [...LAUNCH_ARGS, ...windowGeomArgs, ...(headless ? ['--headless=new'] : [])]

  mkdirSync(opts.profileDir, { recursive: true })

  const baseLaunch = {
    ...contextOptions,
    headless,
    args: launchArgs,
    timeout: 60000
  }

  // Khi cần nạp extension, ưu tiên Chromium bundled (luôn hỗ trợ --load-extension kể cả khi Chrome 137+ tắt flag này)
  const attempts: Array<{ label: string; run: () => Promise<BrowserContext> }> = []
  if (extDir && getBrowserStatus().bundledReady) {
    attempts.push({ label: 'Chromium bundled', run: () => chromium.launchPersistentContext(opts.profileDir, baseLaunch) })
  }
  attempts.push({ label: 'Google Chrome', run: () => chromium.launchPersistentContext(opts.profileDir, { ...baseLaunch, channel: 'chrome' }) })
  const chromePath = findChromeExecutable()
  if (chromePath) {
    attempts.push({
      label: 'Google Chrome (tùy chỉnh)',
      run: () => chromium.launchPersistentContext(opts.profileDir, { ...baseLaunch, executablePath: chromePath })
    })
  }
  attempts.push({ label: 'Microsoft Edge', run: () => chromium.launchPersistentContext(opts.profileDir, { ...baseLaunch, channel: 'msedge' }) })
  if (getBrowserStatus().bundledReady && !extDir) {
    attempts.push({ label: 'Chromium bundled', run: () => chromium.launchPersistentContext(opts.profileDir, baseLaunch) })
  } else if (!getBrowserStatus().bundledReady && settings.autoDownloadBrowser) {
    attempts.push({
      label: 'Chromium bundled',
      run: async () => {
        const res = await tryAutoDownloadBundledBrowser()
        if (!res.ok) throw new Error(res.message || 'Không tải được Chromium')
        return chromium.launchPersistentContext(opts.profileDir, baseLaunch)
      }
    })
  }

  for (const attempt of attempts) {
    try {
      const ctx = await attempt.run()
      if (opts.cleanupOnClose) {
        ctx.on('close', () => {
          try {
            rmSync(opts.profileDir, { recursive: true, force: true })
          } catch {
            // bỏ qua lỗi xóa thư mục tạm
          }
        })
      }
      return { ctx, browserLabel: attempt.label, extensionLoaded: Boolean(extDir) }
    } catch {
      // thử trình duyệt tiếp theo
    }
  }

  if (opts.cleanupOnClose) {
    try {
      rmSync(opts.profileDir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
  return null
}

/** Tạo một browser context riêng cho tài khoản (kèm profile cố định + fingerprint.json + proxy fail-closed). */
export async function openContext(
  account: Account,
  proxy?: ProxyInfo | null,
  opts?: { skipCookies?: boolean; checkpoint?: boolean; useCookieExtension?: boolean }
): Promise<BrowserContext> {
  // Kiểm tra chính sách proxy TRƯỚC khi khởi động trình duyệt
  const resolvedProxy = resolveAccountProxy(account, proxy)
  const settings = getSettings()

  // Chặn tuyệt đối fallback sang Chromium/Google Chrome khi đang khóa chế độ Camoufox
  // (ngoại lệ duy nhất: luồng giải Checkpoint 282 cũ cần Chromium bundled có camera ảo --use-fake-device-for-media-stream)
  const targetEngine = pickEngineForAccount(settings.browserEngine ?? 'camoufox', account)
  if (targetEngine === 'camoufox' && !opts?.checkpoint) {
    throw new Error(
      `[${account.name}] Đang bật chế độ luôn dùng Camoufox — đã chặn mở Google Chrome/Chromium`
    )
  }
  const engineNote = opts?.checkpoint
    ? 'Chromium Checkpoint 282 (camera ảo)'
    : `Chromium (cài đặt: ${settings.browserEngine ?? 'chromium'})`

  // Lấy hoặc tạo cố định profiles/<uid>/browser_data + profiles/<uid>/fingerprint.json (khớp hệ điều hành host)
  if (settings.clearBrowserData) {
    clearAccountBrowserData(account)
  }
  const { paths, fingerprint: fp, reused } = getOrCreateAccountProfile(account)

  const contextOptions: BrowserContextOptions = {
    userAgent: fp.userAgent,
    locale: fp.locale,
    timezoneId: fp.timezone,
    permissions: ['camera', 'microphone'],
    // Khi hiện cửa sổ, đặt viewport: null để giao diện Facebook tự co giãn vừa khít từng ô lưới (3 cửa sổ/1 hàng)
    ...(settings.manualCaptcha || !settings.headless ? { viewport: null } : {})
  }
  if (resolvedProxy) {
    const auth = resolvedProxy.username ? { username: resolvedProxy.username, password: resolvedProxy.password } : undefined
    contextOptions.proxy = {
      server: `${resolvedProxy.protocol}://${resolvedProxy.host}:${resolvedProxy.port}`,
      ...(auth ?? {})
    }
  }

  let ctx: BrowserContext | null = null
  let usedBrowserLabel = opts?.checkpoint ? 'Chromium checkpoint (camera ảo)' : currentBrowserLabel
  let usedProfileMode = 'Context tiêu chuẩn (tạm)'
  let usedExtension = false

  const wantPersistent = !opts?.checkpoint && (settings.persistentProfiles || opts?.useCookieExtension)
  if (wantPersistent) {
    const useFixedProfileDir = settings.persistentProfiles && !opts?.skipCookies
    if (useFixedProfileDir) {
      // Đóng cửa sổ cũ cùng acc (nếu có) trước khi mở lại browser_data cố định để tránh xung đột SingletonLock
      closeExistingOpenContext(account.id)
      const launched = await launchPersistentProfileContext(contextOptions, {
        profileDir: paths.browserDataDir,
        cleanupOnClose: false,
        useCookieExtension: opts?.useCookieExtension
      })
      if (launched) {
        ctx = launched.ctx
        usedBrowserLabel = launched.browserLabel
        usedExtension = launched.extensionLoaded
        usedProfileMode = `Cố định (profiles/${paths.key}/browser_data)`
      }
    }
    // Nếu không dùng fixed dir (ví dụ đăng nhập mật khẩu mới với skipCookies=true) hoặc fixed dir đang bị lock → dùng profile tạm
    if (!ctx && opts?.useCookieExtension) {
      const tempDir = join(
        app.getPath('userData'),
        'ext-profiles',
        `${paths.key}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      )
      const launched = await launchPersistentProfileContext(contextOptions, {
        profileDir: tempDir,
        cleanupOnClose: true,
        useCookieExtension: true
      })
      if (launched) {
        ctx = launched.ctx
        usedBrowserLabel = launched.browserLabel
        usedExtension = launched.extensionLoaded
        usedProfileMode = 'Profile tạm (ext-profiles)'
      }
    }
  }
  if (!ctx) {
    const b = opts?.checkpoint ? await getCheckpointBrowser() : await getBrowser()
    if (opts?.checkpoint) {
      currentHeadless = settings.manualCaptcha ? false : settings.headless
    }
    ctx = await b.newContext(contextOptions)
    usedBrowserLabel = opts?.checkpoint ? 'Chromium checkpoint (camera ảo)' : currentBrowserLabel
  }

  const proxyDesc = resolvedProxy ? `${resolvedProxy.protocol}://${resolvedProxy.host}:${resolvedProxy.port}` : 'Trực tiếp (không proxy)'
  const displayMode = currentHeadless ? 'Chạy ẩn (headless)' : 'Hiện cửa sổ'
  const extDesc = usedExtension ? 'Get Token Cookie' : 'Không'
  const fpDesc = `${reused ? 'Nạp lại cũ' : 'Tạo mới'} (${fp.screen.w}×${fp.screen.h}, ${fp.platform}, os=${fp.os}, seed=${fp.seed})`

  addLog(
    'info',
    `[${account.name}] 🌐 Đang dùng: ${usedBrowserLabel} [${engineNote}] | ${displayMode} | Profile: ${usedProfileMode} | Fingerprint: ${fpDesc} | Extension: ${extDesc} | Proxy: ${proxyDesc}`,
    account.id,
    account.name
  )

  // Inject stealth script + thông số thiết bị cố định từ fingerprint.json
  await ctx.addInitScript(STEALTH_SCRIPT)

  await ctx.addInitScript(`(() => {
    Object.defineProperty(screen, 'width', { get: () => ${fp.screen.w}, configurable: true })
    Object.defineProperty(screen, 'height', { get: () => ${fp.screen.h}, configurable: true })
    Object.defineProperty(screen, 'availWidth', { get: () => ${fp.screen.w}, configurable: true })
    Object.defineProperty(screen, 'availHeight', { get: () => ${fp.screen.h - 40}, configurable: true })
    Object.defineProperty(screen, 'colorDepth', { get: () => 24, configurable: true })
    Object.defineProperty(screen, 'pixelDepth', { get: () => 24, configurable: true })
    Object.defineProperty(navigator, 'vendor', { get: () => '${fp.vendor}', configurable: true })
    Object.defineProperty(navigator, 'platform', { get: () => '${fp.platform}', configurable: true })
    Object.defineProperty(window, 'devicePixelRatio', { get: () => ${fp.dpr}, configurable: true })
  })()`)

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

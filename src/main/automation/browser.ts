// ===== Quản lý trình duyệt Playwright + giới hạn số phiên chạy song song =====

import { screen } from 'electron'
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from 'playwright-core'
import { getProxy, getSettings } from '../store'
import { findChromeExecutable, tryAutoDownloadBundledBrowser } from './browserInstall'
import type { Account, CookieItem, ProxyInfo } from '../types'

let browser: Browser | null = null
let browserPromise: Promise<Browser> | null = null
// Trạng thái headless của trình duyệt đang dùng — để cảnh báo khi cần giải CAPTCHA thủ công
let currentHeadless = true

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
  '--use-fake-ui-for-media-stream'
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
  opts?: { skipCookies?: boolean }
): Promise<BrowserContext> {
  const b = await getBrowser()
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
  if (!opts?.skipCookies) {
    const cookies = (account.cookies ?? []).map((c) => cookieToPlaywright(c))
    if (cookies.length) await ctx.addCookies(cookies)
  }
  // Ghi nhận để mọi cửa sổ trình duyệt (mọi chức năng) đều được xếp lưới theo Bố cục trong Cài đặt
  trackContext(ctx)
  return ctx
}

// ===== Các thao tác Facebook (kiểm tra live + nuôi acc) =====

import type { APIRequestContext, BrowserContext, Page } from 'playwright-core'
import { request as playwrightRequest } from 'playwright-core'
import { randInt, sleep } from '../utils'
import { openContext, withSlot } from './browser'
import { cookiesToItems, syncAccountInfo } from './profile'
import { addLog, getAccount, getProxy, getSettings, upsertAccount } from '../store'
import { type Account, type AccountStatus, type ActionResult, type ActionType, type CheckpointType, type ProxyInfo, type ScanResult } from '../types'

export const STATUS_MESSAGES: Record<AccountStatus, string> = {
  live: 'Acc hoạt động bình thường',
  checkpoint: 'Acc bị checkpoint, cần xác minh danh tính',
  review: 'Acc đang chờ Facebook xét duyệt (đã gửi thông tin xác minh)',
  banned: 'Acc đã bị vô hiệu hóa / khóa',
  dead: 'Cookie đã chết, cần lấy cookie mới',
  pending: 'Chưa kiểm tra',
  unknown: 'Không xác định được trạng thái'
}

const CHECKPOINT_PATTERNS = [
  'checkpoint',
  'confirm your identity',
  'xác nhận danh tính',
  'xác minh danh tính',
  'unusual activity',
  'hoạt động bất thường',
  'review your account',
  'verify your identity',
  'we noticed',
  'chúng tôi nhận thấy',
  'protect your account',
  'bảo vệ tài khoản'
]

const BANNED_PATTERNS = [
  'your account has been disabled',
  'tài khoản của bạn đã bị vô hiệu hóa',
  'account disabled',
  "you can't use facebook",
  'bạn không thể sử dụng facebook',
  'deactivated'
]

const DEAD_PATTERNS = [
  'log in to facebook',
  'đăng nhập facebook',
  'log into facebook',
  'create new account',
  'tạo tài khoản mới',
  'sign up for facebook',
  'bạn chưa đăng nhập'
]

// ---- Nhận diện trạng thái acc khi check theo UID (mở hồ sơ khi chưa đăng nhập) ----
// Thứ tự ưu tiên: banned → checkpoint → dead → live. Các chuỗi tiếng Anh/Việt Facebook hiển thị thực tế.

// Tài khoản đã bị vô hiệu hóa vĩnh viễn
const UID_BANNED_RE =
  /account has been disabled|account disabled|your account has been disabled|tài khoản.*(đã|bị) vô hiệu hóa|you can'?t use facebook|bạn không thể sử dụng facebook|deactivated/i

// Bị khóa tạm thời / checkpoint — hồ sơ vẫn tồn tại nhưng không xem được.
// Chỉ giữ cụm từ đặc trưng của Facebook (tránh nhầm với nội dung bài viết trên profile sống)
const UID_CHECKPOINT_RE =
  /temporarily unavailable|tạm thời không khả dụng|temporarily locked|tạm thời bị khóa|your account has been locked|account.*temporarily|tài khoản.*tạm thời/i

// UID không tồn tại / nội dung đã bị gỡ / trang bị lỗi
const UID_DEAD_RE =
  /content isn'?t available|content is not available|nội dung này hiện không khả dụng|page isn'?t available|page is not available|trang này hiện không khả dụng|link you followed may be broken|không thể truy cập/i

// User-Agent giả lập Chrome desktop — để Facebook trả đúng HTML như khi xem trên trình duyệt
const UID_CHECK_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

// Tiêu đề trang KHÔNG phải hồ sơ người dùng thật: trang đăng nhập / tường checkpoint / trang khóa tài
// khoản. Dùng để tránh nhận nhầm tường checkpoint (có thể có tiêu đề "Confirm Your Identity | Facebook")
// thành hồ sơ live, đồng thời tránh check live profile có nút "upload photo" thành checkpoint 282.
const NON_PROFILE_TITLE_RE =
  /^(log in|login|facebook|đăng nhập|confirm your identity|verify your identity|confirm it'?s you|xác minh danh tính|xác nhận danh tính|khóa tài khoản|unlock your account|secure your account)/i

/** Loại bỏ thẻ HTML/script/style khỏi HTML nhận về, trả về văn bản thuần để phân loại. */
function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&#x27;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Nhận diện loại checkpoint từ nội dung trang: 282 (xác minh danh tính / khóa tài khoản) hoặc
 * 956 (tài khoản nghi bị hack — yêu cầu đăng nhập bằng thiết bị từng dùng để mở khóa, không tự
 * giải được). Trả về null nếu không xác định được.
 */
export function detectCheckpointType(bodyText: string): '282' | '956' | null {
  const t = (bodyText ?? '').toLowerCase()
  // 956: tài khoản bị nghi hack — Facebook khóa và bắt đăng nhập lại bằng thiết bị từng dùng.
  // Phải kiểm tra TRƯỚC 282 vì trang này có thể chứa cụm chung như "khóa tài khoản".
  // Gồm cả dạng bị động "Tài khoản của bạn đã bị khóa" / "Your account has been locked" —
  // đây là tiêu đề tường 956 thực tế, nếu không có thì sẽ bị nhận nhầm thành 282 (cụm "bị khóa").
  if (
    /đăng nhập bằng thiết bị|mở khóa tài khoản|đã khóa tài khoản của bạn|tài khoản của bạn đã bị khóa|unlock your account|we('| ha)?ve locked your account|we locked your account|your account has been locked|log in from a.*device|device you'?ve (previously )?(used|logged)|used to (access|log in to) this account|không thể so khớp thiết bị|cannot match the device|(can'?t|cannot|unable to) match.*(device|thiết bị)|safe to continue|not safe to continue|không an toàn (nếu|để) tiếp tục|been hacked|bị hack|secure your account|checkpoint\s*956/i.test(
      t
    )
  ) {
    return '956'
  }
  // 282: xác minh danh tính / tạm khóa / tải giấy tờ tùy thân / video selfie
  if (
    /xác minh danh tính|xác nhận danh tính|confirm your identity|identity verification|identity confirmation|verify your identity|video selfie|video tự quay|upload.*(photo|id)|tải.*(ảnh|giấy tờ|cmnd|cccd)|giấy tờ tùy thân|account.*(locked|disabled)|tài khoản.*(tạm khóa|bị khóa)|checkpoint\s*282/.test(
      t
    )
  ) {
    return '282'
  }
  return null
}

/** Nhận diện trạng thái acc từ HTML hồ sơ theo UID (chưa đăng nhập, HTTP thuần không mở trình duyệt).
 *  - Banned: trang báo tài khoản đã bị vô hiệu hóa
 *  - Checkpoint: tài khoản tạm thời bị khóa / không khả dụng
 *  - Dead: UID không tồn tại hoặc nội dung đã bị gỡ
 *  - Live: hồ sơ hiển thị, hoặc bị chuyển hướng sang đăng nhập (hồ sơ riêng tư — acc vẫn sống) */
export async function detectStateByUid(
  url: string,
  html: string
): Promise<{ status: AccountStatus; checkpointType?: CheckpointType | null }> {
  const lowerUrl = url.toLowerCase()
  const body = htmlToText(html).slice(0, 6000).toLowerCase()

  // URL đã bị chuyển hướng tới TƯỜNG CHECKPOINT (khi check kèm cookie phiên, Facebook đưa thẳng tới
  // tường) — phải xét TRƯỚC các pattern nội dung vì tường thường không chứa "temporarily unavailable"
  // và có thể chứa role="main" → nếu để các bước dưới xử lý sẽ bị nhận nhầm là live.
  if (lowerUrl.includes('/checkpoint/') || lowerUrl.includes('checkpoint.php')) {
    return { status: 'checkpoint', checkpointType: detectCheckpointType(body) }
  }
  if (UID_BANNED_RE.test(body)) return { status: 'banned' }
  if (UID_CHECKPOINT_RE.test(body)) {
    // Loại checkpoint trả về null nếu tường (HTML thô không render JS) không đọc được nội dung đặc trưng
    // 282/956 — người gọi (có thông tin acc) tự quyết định giữ loại đã biết thay vì mặc định 282
    return { status: 'checkpoint', checkpointType: detectCheckpointType(body) }
  }
  if (UID_DEAD_RE.test(body)) return { status: 'dead' }
  // Tiêu đề trang có tên người dùng ("Tên | Facebook") — profile tồn tại → acc sống.
  // Loại trừ các tiêu đề trang không phải hồ sơ (đăng nhập / tường checkpoint / trang khóa tài khoản)
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  const title = (titleMatch ? titleMatch[1] : '').replace(/<[^>]+>/g, '').trim().toLowerCase()
  if (title && !NON_PROFILE_TITLE_RE.test(title)) return { status: 'live' }
  // Trang đăng nhập: có next trỏ về hồ sơ → hồ sơ tồn tại (acc sống, riêng tư);
  // không có next → có thể là tường đồng ý/cookie wall hoặc UID không xem được → không kết luận
  if (lowerUrl.includes('/login') || lowerUrl.includes('login.php')) {
    return lowerUrl.includes('next') ? { status: 'live' } : { status: 'unknown' }
  }
  // Trang hồ sơ thực sự có vùng nội dung chính
  if (/role="main"/.test(html)) return { status: 'live' }
  return { status: 'unknown' }
}

/** Nhận diện trạng thái tài khoản từ trang đang mở. */
export async function detectState(page: Page): Promise<AccountStatus> {
  const url = page.url().toLowerCase()
  if (url.includes('/checkpoint/') || url.includes('checkpoint.php')) return 'checkpoint'

  const body = (await page.locator('body').innerText().catch(() => '')).slice(0, 8000).toLowerCase()

  if (BANNED_PATTERNS.some((p) => body.includes(p))) return 'banned'
  if (CHECKPOINT_PATTERNS.some((p) => body.includes(p))) return 'checkpoint'
  if (DEAD_PATTERNS.some((p) => body.includes(p))) return 'dead'
  if (url.includes('/login') || url.includes('login.php')) return 'dead'

  const mainCount = await page.locator('[role="main"]').count().catch(() => 0)
  if (mainCount > 0) return 'live'
  return 'unknown'
}

// ---------- Semaphore nhẹ riêng cho check UID (không chiếm slot trình duyệt,
// nhưng vẫn giới hạn số request đồng thời để không làm nghẽn/ban IP proxy khi check hàng loạt) ----------

let uidCheckActive = 0
const uidCheckWaiters: Array<() => void> = []
const UID_CHECK_MAX_CONCURRENT = 40

async function withUidSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (uidCheckActive >= UID_CHECK_MAX_CONCURRENT) {
    await new Promise<void>((resolve) => uidCheckWaiters.push(resolve))
  }
  uidCheckActive += 1
  try {
    return await fn()
  } finally {
    uidCheckActive -= 1
    const next = uidCheckWaiters.shift()
    if (next) next()
  }
}

/** Kiểm tra acc bằng UID — dành cho acc chưa có cookie phiên.
 *  Không mở trình duyệt: dùng HTTP request (Playwright request API) tải HTML hồ sơ rồi phân loại,
 *  nhanh hơn nhiều và không chiếm slot trình duyệt khi check hàng loạt. */
async function checkByUid(
  account: Account,
  proxy?: ProxyInfo | null
): Promise<{ status: AccountStatus; message: string; checkpointType?: CheckpointType | null }> {
  return withUidSlot(async () => {
    let reqCtx: APIRequestContext | null = null
    try {
      reqCtx = await playwrightRequest.newContext({
        ...(proxy && proxy.host
          ? {
              proxy: {
                server: `${proxy.protocol}://${proxy.host}:${proxy.port}`,
                ...(proxy.username ? { username: proxy.username, password: proxy.password } : {})
              }
            }
          : {}),
        extraHTTPHeaders: {
          'user-agent': UID_CHECK_UA,
          'accept-language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7'
        },
        timeout: 30000,
        maxRedirects: 5
      })
      const resp = await reqCtx.get(`https://www.facebook.com/profile.php?id=${encodeURIComponent(account.uid)}`, {
        timeout: 30000
      })
      const statusCode = resp.status()
      const prefix = ' (check theo UID)'
      if (statusCode === 404) {
        return { status: 'dead', message: `UID không tồn tại (404)${prefix}`, checkpointType: null }
      }
      if (statusCode === 403 || statusCode === 429) {
        return { status: 'unknown', message: `Facebook chặn yêu cầu (HTTP ${statusCode})${prefix} — thử lại sau`, checkpointType: null }
      }
      const html = await resp.text()
      // Nghỉ ngắn ngẫu nhiên để không bị Facebook chặn khi check hàng loạt
      await sleep(randInt(200, 600))
      const res = await detectStateByUid(resp.url(), html)
      // Tên hiển thị từ tiêu đề trang hồ sơ ("Tên | Facebook") — check theo UID không mở trình duyệt
      // nên chỉ đọc được tên từ HTML (bạn bè / trạng thái 2FA cần phiên đăng nhập)
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
      const titleRaw = (titleMatch ? titleMatch[1].replace(/<[^>]+>/g, '').trim() : '').replace(/\s*\|\s*Facebook$/i, '')
      const scrapedName = titleRaw && !/^(facebook|đăng nhập facebook)$/i.test(titleRaw) ? titleRaw : ''
      switch (res.status) {
        case 'checkpoint':
          return {
            status: 'checkpoint',
            message: `Acc bị checkpoint${prefix}${res.checkpointType ? ` — loại ${res.checkpointType}` : account.checkpointType ? ` — loại ${account.checkpointType} (giữ nguyên)` : ''}`,
            checkpointType: res.checkpointType ?? account.checkpointType ?? '282'
          }
        case 'banned':
          return { status: 'banned', message: `Acc đã bị vô hiệu hóa / khóa${prefix}`, checkpointType: null }
        case 'dead':
          return { status: 'dead', message: `UID không tồn tại hoặc acc đã bị xóa${prefix}`, checkpointType: null }
        case 'live': {
          // Cập nhật tên hiển thị nếu hệ thống chưa có / khác với Facebook
          const cur = getAccount(account.id)
          if (scrapedName && cur && scrapedName !== cur.fbName) {
            upsertAccount({ ...cur, fbName: scrapedName })
            addLog('info', `[${account.name}] Đã cập nhật tên từ Facebook: ${scrapedName}`, account.id, account.name)
          }
          return { status: 'live', message: `Acc hoạt động bình thường${prefix}`, checkpointType: null }
        }
        default:
          return { status: 'unknown', message: 'Không xác định được trạng thái khi check theo UID', checkpointType: null }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { status: 'unknown', message: `Lỗi kiểm tra theo UID: ${msg.slice(0, 140)}` }
    } finally {
      await reqCtx?.dispose().catch(() => undefined)
    }
  })
}

/** Kiểm tra acc bằng PHIÊN qua HTTP thuần — KHÔNG mở trình duyệt. Gửi cookie phiên (c_user + xs...)
 *  kèm request tới trang hồ sơ: nếu acc đang bị checkpoint, Facebook chuyển hướng thẳng tới tường
 *  checkpoint → đọc được CHÍNH XÁC loại (282 xác minh danh tính / 956 nghi bị hack) — thứ mà check
 *  theo UID (hồ sơ công khai) không thấy được. Trả về null khi không xác định được qua phiên
 *  (cookie chết / thiếu phiên / bị chặn) — người gọi rơi xuống check theo UID. */
async function checkBySession(
  account: Account,
  proxy?: ProxyInfo | null
): Promise<{ status: AccountStatus; message: string; checkpointType?: CheckpointType | null } | null> {
  return withUidSlot(async () => {
    let reqCtx: APIRequestContext | null = null
    try {
      // Chỉ gửi các cookie phiên quan trọng — c_user + xs là tối thiểu để có một phiên hợp lệ
      const sessionNames = new Set(['c_user', 'xs', 'fr', 'datr', 'sb', 'presence', 'wd', 'locale', 'dpr'])
      const cookies = (account.cookies ?? []).filter((c) => c.name && c.value && sessionNames.has(c.name.toLowerCase()))
      if (
        !cookies.some((c) => c.name.toLowerCase() === 'c_user') ||
        !cookies.some((c) => c.name.toLowerCase() === 'xs')
      ) {
        return null
      }
      const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ')
      reqCtx = await playwrightRequest.newContext({
        ...(proxy && proxy.host
          ? {
              proxy: {
                server: `${proxy.protocol}://${proxy.host}:${proxy.port}`,
                ...(proxy.username ? { username: proxy.username, password: proxy.password } : {})
              }
            }
          : {}),
        extraHTTPHeaders: {
          'user-agent': UID_CHECK_UA,
          'accept-language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
          cookie: cookieHeader
        },
        timeout: 30000,
        // Chuỗi chuyển hướng tới tường checkpoint dài hơn trang hồ sơ thường — nới giới hạn redirect
        maxRedirects: 10
      })
      const resp = await reqCtx.get(`https://www.facebook.com/profile.php?id=${encodeURIComponent(account.uid)}`, {
        timeout: 30000
      })
      // Bị chặn / giới hạn tần suất → không kết luận được, để check theo UID xử lý
      if (resp.status() === 403 || resp.status() === 429) return null
      const html = await resp.text()
      // Nghỉ ngắn ngẫu nhiên để không bị Facebook chặn khi check hàng loạt
      await sleep(randInt(200, 600))
      const finalUrl = resp.url().toLowerCase()
      const prefix = ' (check theo phiên)'
      const body = htmlToText(html).slice(0, 6000).toLowerCase()
      // Tiêu đề có tên người dùng thật ("Tên | Facebook") — đây là hồ sơ bình thường chứ không phải
      // tường checkpoint (tường thường có tiêu đề kiểu "Facebook" / "Confirm Your Identity" /...)
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
      const title = (titleMatch ? titleMatch[1] : '').replace(/<[^>]+>/g, '').trim().toLowerCase()
      const isRealProfile = !!title && !NON_PROFILE_TITLE_RE.test(title)

      // Tường checkpoint: URL chứa /checkpoint/ (Facebook chuyển hướng phiên bị checkpoint tới đây)
      const res = await detectStateByUid(resp.url(), html)
      if (res.status === 'checkpoint') {
        // Ưu tiên loại phát hiện được từ tường; nếu HTML thô không render JS nên không đọc được loại thì
        // trả null — checkAccount sẽ mở trình duyệt thật để xác định chính xác 282/956 thay vì mặc định 282
        return {
          status: 'checkpoint',
          message: `Acc bị checkpoint — loại ${res.checkpointType ?? 'chưa xác định'}${prefix}`,
          checkpointType: res.checkpointType ?? null
        }
      }
      if (res.status === 'banned') {
        return { status: 'banned', message: `Acc đã bị vô hiệu hóa / khóa${prefix}`, checkpointType: null }
      }
      // Cookie chết → bị chuyển hướng về trang đăng nhập → để check theo UID xử lý
      if (finalUrl.includes('/login') || finalUrl.includes('login.php')) return null
      // Trang đăng nhập đôi khi render tại chính URL hiện tại (không chuyển hướng) — cookie chết
      if (DEAD_PATTERNS.some((p) => body.includes(p))) return null
      // Tường checkpoint đôi khi render ngay tại URL hiện tại (không đổi /checkpoint/) — nội dung chứa
      // đặc trưng 282/956 và tiêu đề không phải tên người dùng thật thì vẫn là checkpoint
      const bodyType = detectCheckpointType(body)
      if (bodyType && !isRealProfile) {
        return { status: 'checkpoint', message: `Acc bị checkpoint — loại ${bodyType}${prefix}`, checkpointType: bodyType }
      }
      if (res.status === 'live' || isRealProfile) {
        return { status: 'live', message: `Acc hoạt động bình thường${prefix}`, checkpointType: null }
      }
      return null
    } catch {
      return null
    } finally {
      await reqCtx?.dispose().catch(() => undefined)
    }
  })
}

/** Mở trình duyệt THẬT để đọc CHÍNH XÁC loại checkpoint (282/956) từ tường checkpoint đã render JS —
 *  thứ mà check theo phiên (HTTP thuần, HTML thô không render JS) không đọc được. Dùng làm dự phòng khi
 *  check theo phiên xác định acc bị checkpoint nhưng không đọc được loại từ HTML thô. Chậm và chiếm slot
 *  trình duyệt nên chỉ gọi khi cần. Trả về null nếu không xác định được (không vào được tường / phiên chết). */
async function readCheckpointTypeByBrowser(
  account: Account,
  proxy?: ProxyInfo | null
): Promise<CheckpointType | null> {
  return withSlot(async () => {
    let ctx: BrowserContext | null = null
    try {
      ctx = await openContext(account, proxy)
      const page = await ctx.newPage()
      page.setDefaultTimeout(20000)
      // Vào thẳng hồ sơ theo UID — nếu acc bị checkpoint, Facebook đưa thẳng tới tường checkpoint
      const url = account.uid
        ? `https://www.facebook.com/profile.php?id=${encodeURIComponent(account.uid)}`
        : 'https://www.facebook.com/'
      const state = await navigateAndWaitForState(page, url, 20000)
      if (state !== 'checkpoint') return null
      // Tường checkpoint là SPA — nội dung đặc trưng 282/956 render sau vài giây, thử đọc lại nhiều lần.
      // Dùng detectState (chứ không phải URL /checkpoint/) để bỏ cuộc: tường có thể render ngay tại URL
      // hiện tại không đổi /checkpoint/, và cũng để thoát sớm nếu acc đã được mở khóa giữa chừng.
      const deadline = Date.now() + 12_000
      while (Date.now() < deadline) {
        const bodyText = (await page.locator('body').innerText().catch(() => '')).slice(0, 6000)
        const type = detectCheckpointType(bodyText)
        if (type) return type
        // Đã rời tường checkpoint (đã mở khóa giữa chừng) thì không đọc được nữa
        if ((await detectState(page)) !== 'checkpoint') return null
        await sleep(randInt(1500, 2500))
      }
      return null
    } catch {
      return null
    } finally {
      await ctx?.close().catch(() => undefined)
    }
  })
}

/** Kiểm tra một tài khoản còn sống hay không.
 *  Luôn check bằng UID qua HTTP thuần (không mở trình duyệt) — nhanh, không chiếm slot trình duyệt,
 *  phù hợp check hàng loạt. UID lấy từ trường uid hoặc từ cookie c_user nếu hệ thống chưa lưu.
 *  Mọi request check đều phải ra internet bằng đúng proxy đã gán (tránh Facebook quét theo IP) —
 *  nếu caller không truyền proxy thì tự lấy từ account.proxyId. */
export async function checkAccount(
  account: Account,
  proxy?: ProxyInfo | null
): Promise<{ status: AccountStatus; message: string; checkpointType?: CheckpointType | null }> {
  // Tự lấy proxy từ proxyId của acc nếu caller không truyền — check HTTP cũng qua proxy chứ không lọt IP thật
  proxy = proxy ?? (account.proxyId ? getProxy(account.proxyId) ?? null : null)
  // UID thật của acc: ưu tiên trường uid, dự phòng lấy từ cookie c_user (giá trị chính là UID)
  let uid = (account.uid ?? '').trim()
  if (!uid) {
    const cUser = (account.cookies ?? []).find((c) => c.name.toLowerCase() === 'c_user')
    if (cUser) uid = (cUser.value ?? '').trim()
  }
  if (uid) {
    // Giữ trạng thái checkpoint/review khi kết quả check chỉ nói "live"/"unknown": việc hồ sơ (hoặc
    // phiên) vẫn truy cập được KHÔNG chứng minh là đã hết checkpoint — chỉ check kèm cookie mới thấy
    // được tường checkpoint thật sự. Tránh đè trạng thái gốc sang live một cách sai lầm.
    const guard = (res: { status: AccountStatus; message: string; checkpointType?: CheckpointType | null }) => {
      const isCheckpointed = account.status === 'checkpoint' || account.status === 'review'
      if (isCheckpointed && (res.status === 'live' || res.status === 'unknown')) {
        const label = account.status === 'review' ? 'chờ Facebook xét duyệt' : 'checkpoint'
        const note =
          res.status === 'live'
            ? `Hồ sơ vẫn truy cập được nhưng acc đang bị ${label} — giữ nguyên trạng thái.`
            : `Không xác định được trạng thái khi check — giữ nguyên trạng thái ${label}.`
        return {
          ...res,
          status: account.status,
          checkpointType: res.checkpointType ?? account.checkpointType ?? '282',
          message: `${note} ${res.message}`
        }
      }
      return res
    }

    // Ưu tiên check theo PHIÊN (kèm cookie phiên): Facebook chuyển hướng thẳng tới tường checkpoint nếu
    // acc đang bị checkpoint → xác định được CHÍNH XÁC loại (282/956) ngay khi bấm Kiểm tra Live, mà
    // KHÔNG cần mở trình duyệt. Kết quả check theo phiên là DỨT KHOÁT (đã dùng chính cookie của acc nên
    // thấy được tường thật): live nghĩa là acc thực sự hoạt động → không áp guard (không giữ acc kẹt ở
    // trạng thái checkpoint/review cũ khi acc đã hết checkpoint). Cookie chết/thiếu phiên/bị chặn →
    // checkBySession trả null → rơi xuống check theo UID (hồ sơ công khai) và áp guard như cũ.
    const sessionRes = await checkBySession({ ...account, uid }, proxy)
    if (sessionRes) {
      // Tường checkpoint đã xác định được nhưng HTML thô không render JS nên không đọc được loại
      // (282/956) → mở trình duyệt thật đọc tường đã render để xác định chính xác loại checkpoint,
      // thay vì chỉ giữ loại cũ mặc định. Trình duyệt cũng không đọc được thì giữ loại đã biết của acc.
      if (sessionRes.status === 'checkpoint' && !sessionRes.checkpointType) {
        // Chỉ mở trình duyệt thật khi người dùng BẬT tùy chọn trong Cài đặt — tắt đi để check nhanh hơn
        // (không bật cửa sổ Chrome) nhưng loại checkpoint có thể không xác định chính xác được.
        const fallbackEnabled = getSettings().checkpointBrowserFallback
        if (fallbackEnabled) {
          addLog('info', `[${account.name}] Không đọc được loại checkpoint từ HTML thô — mở trình duyệt để xác định chính xác loại...`)
          const browserType = await readCheckpointTypeByBrowser({ ...account, uid }, proxy)
          if (browserType) {
            return {
              ...sessionRes,
              checkpointType: browserType,
              message: `Acc bị checkpoint — loại ${browserType} (check theo phiên + trình duyệt)`
            }
          }
        }
        // Trình duyệt không được bật / không đọc được → giữ loại đã biết của acc (nếu có), báo rõ trong log
        const known = account.checkpointType
        const via = fallbackEnabled ? 'check theo phiên + trình duyệt' : 'check theo phiên'
        return {
          ...sessionRes,
          checkpointType: known ?? null,
          message: known
            ? `Acc bị checkpoint — không đọc được loại, giữ loại ${known} đã biết (${via})`
            : `Acc bị checkpoint — không xác định được loại (${via})`
        }
      }
      return sessionRes
    }
    return guard(await checkByUid({ ...account, uid }, proxy))
  }
  return { status: 'unknown', message: 'Acc chưa có UID và cookie c_user — không kiểm tra được' }
}

/** Mở URL và đợi trang đạt trạng thái xác định được (không phải 'unknown') trong tối đa timeoutMs.
 *  Facebook là SPA — trang chủ khi đăng nhập mất vài giây mới render xong [role="main"], và đôi khi
 *  chuyển hướng qua login wall. Poll thay vì ngủ cố định để không báo nhầm "không xác định được phiên".
 *  Nếu navigation thất bại (mạng/proxy lỗi, trang kẹt about:blank) thì thử lại 1 lần rồi trả về sớm
 *  thay vì quay vòng hết thời gian chờ — tránh treo ~40s mỗi acc khi quét hàng loạt. */
async function navigateAndWaitForState(page: Page, url: string, timeoutMs: number): Promise<AccountStatus> {
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => undefined)
    const deadline = Date.now() + timeoutMs
    let state: AccountStatus = 'unknown'
    while (Date.now() < deadline) {
      state = await detectState(page)
      if (state !== 'unknown') return state
      // Navigation lỗi → trang vẫn kẹt about:blank (goto thất bại không đổi URL) —
      // dừng sớm để thử lại goto thay vì quay vòng hết thời gian chờ
      if (page.url() === 'about:blank') return 'unknown'
      await sleep(randInt(2000, 3500))
    }
    if (state !== 'unknown') return state
  }
  return 'unknown'
}

/** Quét thông tin tài khoản bằng cookie hiện có: mở trình duyệt, quét tên FB / số bạn bè / UID /
 *  trạng thái 2FA và cập nhật vào hệ thống, đồng thời thu cookie phiên mới (xs/fr thường được Facebook
 *  làm mới theo phiên) về lưu lại. Trả ok=false khi cookie chết — người gọi có thể chuyển sang đăng nhập lại. */
export async function scanAccountInfo(account: Account, proxy?: ProxyInfo | null): Promise<ScanResult> {
  return withSlot(async () => {
    let ctx: BrowserContext | null = null
    try {
      ctx = await openContext(account, proxy)
      const page = await ctx.newPage()
      page.setDefaultTimeout(20000)
      // Trang chủ — chờ trạng thái xác định được (thay vì ngủ cố định 3-5s rồi check 1 lần,
      // trang chậm/proxy chậm sẽ bị báo nhầm 'unknown')
      let state = await navigateAndWaitForState(page, 'https://www.facebook.com/', 25000)
      // Trang chủ đôi khi hiện login wall dù phiên còn sống (context mới, thiếu datr...) →
      // thử mở thẳng hồ sơ theo UID để xác định lại chính xác trạng thái phiên
      if (state === 'unknown' || state === 'dead') {
        const profileUrl = account.uid
          ? `https://www.facebook.com/profile.php?id=${encodeURIComponent(account.uid)}`
          : 'https://www.facebook.com/me'
        state = await navigateAndWaitForState(page, profileUrl, 15000)
      }
      if (state === 'banned') {
        return { ok: false, status: 'banned', message: 'Acc đang bị vô hiệu hóa / khóa (banned) — không quét được' }
      }
      if (state === 'checkpoint') {
        return { ok: false, status: 'checkpoint', message: 'Acc đang bị checkpoint — cần giải checkpoint trước khi quét thông tin' }
      }
      if (state === 'unknown') {
        return { ok: false, message: 'Không xác định được phiên đăng nhập — thử đăng nhập lại trước khi quét thông tin' }
      }
      if (state === 'dead') {
        return { ok: false, message: 'Cookie không còn hiệu lực — cần đăng nhập lại trước khi quét thông tin' }
      }
      // state === 'live' → quét tên FB, số bạn bè, UID, trạng thái 2FA → cập nhật hệ thống.
      // syncAccountInfo trả về danh sách các mục đã cập nhật để báo kết quả chính xác;
      // có thể ném SESSION_DEAD nếu phiên chết giữa chừng — bắt ở catch bên dưới.
      const updated = await syncAccountInfo(page, account)
      // Thu cookie phiên mới từ trình duyệt và lưu lại (đảm bảo các lần quét sau dùng cookie tươi)
      const fresh = cookiesToItems(await ctx.cookies())
      const cur = getAccount(account.id)
      if (cur && fresh.length) {
        const cUser = fresh.find((c) => c.name === 'c_user')
        const xs = fresh.find((c) => c.name === 'xs')
        if (cUser && xs) {
          upsertAccount({ ...cur, cookies: fresh, uid: cur.uid || cUser.value, lastCheck: Date.now(), error: undefined })
        }
      }
      return {
        ok: true,
        message: updated.length
          ? `Đã quét xong: ${updated.join(', ')} + cookie phiên mới`
          : 'Đã quét xong thông tin tài khoản (không phát hiện thay đổi) + cookie phiên mới'
      }
    } catch (err) {
      // Phiên chết giữa chừng khi đang quét → báo giống như cookie hết hạn để người gọi đăng nhập lại
      if (err instanceof Error && err.message === 'SESSION_DEAD') {
        return { ok: false, message: 'Cookie không còn hiệu lực — cần đăng nhập lại trước khi quét thông tin' }
      }
      const msg = err instanceof Error ? err.message : String(err)
      return { ok: false, message: `Lỗi quét thông tin: ${msg.slice(0, 140)}` }
    } finally {
      await ctx?.close().catch(() => undefined)
    }
  })
}

// ---------- Hành vi "giống người" ----------

async function humanScroll(page: Page, minSteps = 4, maxSteps = 9): Promise<void> {
  const steps = randInt(minSteps, maxSteps)
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, randInt(500, 1100)).catch(() => undefined)
    await sleep(randInt(800, 2000))
    if (Math.random() < 0.45) {
      await page.mouse.move(randInt(120, 1200), randInt(100, 700)).catch(() => undefined)
      await sleep(randInt(400, 1100))
    }
  }
}

async function humanType(page: Page, text: string): Promise<void> {
  for (const ch of text ?? '') {
    await page.keyboard.type(ch).catch(() => undefined)
    await sleep(randInt(60, 200))
  }
}

async function likeRandomPost(page: Page): Promise<boolean> {
  const likes = page.locator('[aria-label="Like"], [aria-label="Thích"]')
  const n = await likes.count().catch(() => 0)
  if (n === 0) return false
  const idx = randInt(0, Math.min(n, 15) - 1)
  const el = likes.nth(idx)
  if (!(await el.isVisible().catch(() => false))) return false
  await el.click({ timeout: 5000 }).catch(() => undefined)
  await sleep(randInt(1500, 3500))
  return true
}

async function addRandomFriend(page: Page): Promise<boolean> {
  const btns = page.getByRole('button', { name: /add friend|thêm bạn bè|kết bạn/i })
  const n = await btns.count().catch(() => 0)
  if (n === 0) return false
  const idx = randInt(0, Math.min(n, 10) - 1)
  const el = btns.nth(idx)
  if (!(await el.isVisible().catch(() => false))) return false
  await el.click({ timeout: 5000 }).catch(() => undefined)
  await sleep(randInt(2000, 4500))
  return true
}

async function typeComment(page: Page, text: string): Promise<boolean> {
  const box = page
    .locator('div[role="textbox"][contenteditable="true"], [aria-label="Viết bình luận"], [aria-label="Write a comment"], [aria-label="Comment"]')
    .first()
  if ((await box.count().catch(() => 0)) === 0) return false
  await box.click({ timeout: 5000 }).catch(() => undefined)
  await sleep(randInt(500, 1300))
  await humanType(page, text)
  await page.keyboard.press('Enter').catch(() => undefined)
  await sleep(randInt(1500, 3000))
  return true
}

async function gotoBase(page: Page, target?: string): Promise<void> {
  const url = target && /^https?:\/\//.test(target) ? target : 'https://www.facebook.com/'
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await sleep(randInt(3000, 6000))
}

async function postStatus(page: Page, text: string): Promise<boolean> {
  await gotoBase(page)
  const opener = page
    .locator(
      '[aria-label="Tạo bài viết"], [aria-label="Create a post"], [role="button"]:has-text("Bạn đang nghĩ gì"), [role="button"]:has-text("What\'s on your mind")'
    )
    .first()
  if (await opener.count().catch(() => 0)) {
    await opener.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(1500, 3000))
  }
  const editor = page.locator('div[role="dialog"] [contenteditable="true"]').first()
  if (await editor.count().catch(() => 0)) {
    await editor.click().catch(() => undefined)
    await sleep(randInt(500, 1100))
    await humanType(page, text)
    const postBtn = page
      .locator('div[aria-label="Đăng"], div[aria-label="Post"], [role="button"]:has-text("Đăng"), [role="button"]:has-text("Post")')
      .last()
    if (await postBtn.count().catch(() => 0)) {
      await postBtn.click({ timeout: 5000 }).catch(() => undefined)
      await sleep(randInt(2500, 4500))
      return true
    }
  }
  return false
}

// ---------- Chạy một hành động ----------

export interface RunActionOptions {
  account: Account
  proxy?: ProxyInfo | null
  action: ActionType
  minCount: number
  maxCount: number
  target?: string
  text?: string
}

function failResult(status: AccountStatus): ActionResult {
  return { ok: false, status, detail: STATUS_MESSAGES[status] }
}

/** Cập nhật trạng thái / lần hoạt động của acc sau khi chạy hành động — dùng cho chạy nhanh hàng loạt. */
export function applyActionResult(accountId: string, result: ActionResult, now = Date.now()): void {
  const cur = getAccount(accountId)
  if (!cur) return
  if (result.ok) {
    upsertAccount({ ...cur, lastActive: now, status: cur.status === 'unknown' ? 'live' : cur.status, error: undefined })
  } else if (result.status && result.status !== 'live') {
    upsertAccount({ ...cur, status: result.status, lastCheck: now, error: result.detail })
  }
}

export async function runAction(opts: RunActionOptions): Promise<ActionResult> {
  return withSlot(async () => {
    let ctx: BrowserContext | null = null
    try {
      ctx = await openContext(opts.account, opts.proxy)
      const page = await ctx.newPage()
      const settings = getSettings()
      const count = randInt(Math.max(1, opts.minCount), Math.max(opts.minCount, opts.maxCount))
      const actionLabel: Record<ActionType, string> = {
        viewFeed: 'xem bảng tin',
        like: 'like bài viết',
        comment: 'bình luận',
        addFriend: 'kết bạn',
        postStatus: 'đăng trạng thái',
        visitProfile: 'ghé thăm hồ sơ'
      }
      let done = 0

      switch (opts.action) {
        case 'viewFeed': {
          await gotoBase(page)
          const state = await detectState(page)
          if (state !== 'live') return failResult(state)
          await humanScroll(page, 5, 10)
          const likes = randInt(0, Math.min(3, Math.max(0, count)))
          for (let i = 0; i < likes; i++) {
            if (Math.random() < 0.7) await likeRandomPost(page)
          }
          done = count
          break
        }
        case 'like': {
          await gotoBase(page, opts.target)
          const state = await detectState(page)
          if (state !== 'live') return failResult(state)
          let liked = 0
          for (let i = 0; i < count; i++) {
            await humanScroll(page, 1, 2)
            if (await likeRandomPost(page)) liked++
            await sleep(randInt(settings.actionDelayMin * 1000, settings.actionDelayMax * 1000))
          }
          done = liked
          break
        }
        case 'comment': {
          await gotoBase(page, opts.target)
          const state = await detectState(page)
          if (state !== 'live') return failResult(state)
          const texts = (opts.text || '').split('\n').map((s) => s.trim()).filter(Boolean)
          const pool = (texts.length ? texts : settings.commentPool).filter((s) => s.trim().length > 0)
          if (pool.length === 0) {
            return { ok: false, error: 'Danh sách bình luận trống — thêm nội dung hoặc bình luận mẫu trong Cài đặt' }
          }
          let commented = 0
          for (let i = 0; i < count; i++) {
            await humanScroll(page, 1, 2)
            if (await typeComment(page, pool[randInt(0, pool.length - 1)])) commented++
            await sleep(randInt(settings.actionDelayMin * 1000, settings.actionDelayMax * 1000))
          }
          done = commented
          break
        }
        case 'addFriend': {
          await gotoBase(page, 'https://www.facebook.com/friends/suggestions')
          const state = await detectState(page)
          if (state !== 'live') return failResult(state)
          await humanScroll(page, 2, 4)
          let added = 0
          for (let i = 0; i < count; i++) {
            if (await addRandomFriend(page)) added++
            await sleep(randInt(settings.actionDelayMin * 1000, settings.actionDelayMax * 1000))
          }
          done = added
          break
        }
        case 'postStatus': {
          await gotoBase(page)
          const state = await detectState(page)
          if (state !== 'live') return failResult(state)
          const text = (opts.text || '').trim() || settings.commentPool.find((s) => s.trim())?.trim() || ''
          if (!text) {
            return { ok: false, error: 'Chưa có nội dung để đăng — thêm nội dung hoặc bình luận mẫu trong Cài đặt' }
          }
          done = (await postStatus(page, text)) ? 1 : 0
          break
        }
        case 'visitProfile': {
          const target = opts.target || (opts.account.uid ? `https://www.facebook.com/profile.php?id=${opts.account.uid}` : undefined)
          await gotoBase(page, target)
          const state = await detectState(page)
          if (state !== 'live') return failResult(state)
          await humanScroll(page, 4, 8)
          if (Math.random() < 0.6) await likeRandomPost(page)
          done = count
          break
        }
      }

      if (done === 0 && opts.action !== 'viewFeed') {
        return { ok: false, error: 'Không thực hiện được thao tác nào (giao diện Facebook có thể đã thay đổi hoặc cần xác minh)' }
      }
      return { ok: true, detail: `Đã ${actionLabel[opts.action]} ${done} lần` }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      await ctx?.close().catch(() => undefined)
    }
  })
}

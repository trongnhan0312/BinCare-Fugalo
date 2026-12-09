// ===== Các thao tác Facebook (kiểm tra live + nuôi acc) =====

import type { APIRequestContext, BrowserContext, Page } from 'playwright-core'
import { request as playwrightRequest } from 'playwright-core'
import { randInt, sleep } from '../utils'
import { isStopRequested, openContext, resolveAccountProxy, safeCloseContext, withSlot } from './browser'
import { ensureCamoufoxReady, getCamoufoxStatus, runCamoufoxSession } from './camoufoxAdapter'
import { pickEngineForAccount } from './profileStore'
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
  'identity verification',
  'unusual activity',
  'hoạt động bất thường',
  'review your account',
  'verify your identity',
  'we noticed',
  'chúng tôi nhận thấy',
  'protect your account',
  'bảo vệ tài khoản',
  // Checkpoint 282
  'video selfie',
  'video tự quay',
  'upload',
  'tải lên',
  'giấy tờ tùy thân',
  'identity confirmation',
  // Checkpoint 956
  'locked your account',
  'đã khóa tài khoản',
  'log in from a',
  'log in from another',
  'device you',
  'thiết bị',
  'we locked your account',
  'your account has been locked',
  'tài khoản của bạn đã bị khóa',
  'locked out',
  'been hacked',
  'bị hack',
  'secure your account',
  'bảo mật tài khoản',
  // General checkpoint indicators
  'temporarily locked',
  'tạm thời bị khóa',
  'account confirmation',
  'xác nhận tài khoản',
  'please confirm',
  'vui lòng xác nhận'
]

const BANNED_PATTERNS = [
  // Disabled (English)
  'your account has been disabled',
  'account disabled',
  'account has been permanently disabled',
  'your account has been suspended',
  'account suspended',
  "you can't use facebook",
  'your account isn\'t eligible',
  'we found activity that doesn\'t follow',
  'your account was deactivated',
  'this account has been disabled',
  'account requires verification',
  // Disabled (Vietnamese)
  'tài khoản của bạn đã bị vô hiệu hóa',
  'tài khoản đã bị vô hiệu hóa',
  'bạn không thể sử dụng facebook',
  'tài khoản đã bị tạm ngưng',
  'tài khoản không đủ điều kiện',
  // Suspended / Locked vĩnh viễn
  'permanently banned',
  'bị cấm vĩnh viễn',
  'permanently suspended',
  'your account is no longer available',
  'tài khoản không còn khả dụng',
  // Deactivated
  'deactivated',
  'this account is deactivated',
  'tài khoản đã bị deactivated'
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

// Tài khoản đã bị vô hiệu hóa / khóa vĩnh viễn
// Bắt TẤT CẢ biến thể Facebook hiển thị: disabled, suspended, deactivated, locked vĩnh viễn
const UID_BANNED_RE =
  /account has been disabled|account disabled|your account has been (disabled|suspended|permanently)|account (has been )?permanently|tài khoản.*(đã|bị) (vô hiệu hóa|tạm ngưng|khóa|tạm khóa)|you can'?t use facebook|bạn không thể sử dụng facebook|deactivated|your account isn'?t eligible|we found activity that doesn'?t follow|this account (has been|is) (disabled|deactivated)|account requires verification|permanently banned|bị cấm vĩnh viễn|tài khoản không còn khả dụng|your account has been (temporarily|permanently) (disabled|suspended|restricted)|account (is|has been) (temporarily |permanently )?(disabled|suspended|restricted|locked|deactivated)|tài khoản.*đã bị.*(khóa|vô hiệu|tạm ngưng|đình chỉ)|this account has been (disabled|suspended|deactivated|locked)|unable to login|không thể đăng nhập|account (was|is) (disabled|suspended|deactivated)|we (disabled|suspended|deactivated) (this |the )?account|chúng tôi (đã )?(vô hiệu hóa|tạm ngưng|đình chỉ) tài khoản/i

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
  /^(log in|login|facebook|đăng nhập|confirm your identity|verify your identity|confirm it'?s you|xác minh danh tính|xác nhận danh tính|khóa tài khoản|unlock your account|secure your account|disabled|suspended|deactivated|vô hiệu hóa|tạm ngưng)/i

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
  // URL redirect → checkpoint
  // URL redirect → banned/disabled — PHẢI check TRƯỚC checkpoint vì
  // URL /checkpoint/disabled chứa cả 2 chuỗi, cần ưu tiên detect banned
  if (
    lowerUrl.includes('/disabled') || lowerUrl.includes('/recover') ||
    lowerUrl.includes('/suspended') || lowerUrl.includes('/banned') ||
    lowerUrl.includes('/confirm_email')
  ) return { status: 'banned' }
  if (lowerUrl.includes('/checkpoint/') || lowerUrl.includes('checkpoint.php')) {
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
    const titleText = (titleMatch ? titleMatch[1].replace(/<[^>]+>/g, '') : '').toLowerCase()
    const type = detectCheckpointType(body) ?? detectCheckpointType(titleText)
    return { status: 'checkpoint', checkpointType: type }
  }

  // Đọc title TRƯỚC — Facebook đôi khi chỉ đổi title, nội dung vẫn role="main" hoặc rỗng
  const titleMatchRaw = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  const titleText = (titleMatchRaw ? titleMatchRaw[1].replace(/<[^>]+>/g, '') : '').trim().toLowerCase()

  // Checkpoint từ title — PHẢI check TRƯỚC banned (checkpoint 956 có title "Your account has been locked" / "khóa tài khoản")
  if (/confirm your identity|verify your identity|xác minh danh tính|xác nhận danh tính|account has been locked|khóa tài khoản/.test(titleText)) {
    const type = detectCheckpointType(body) ?? detectCheckpointType(titleText)
    return { status: 'checkpoint', checkpointType: type }
  }

  // Title chứa từ khóa banned → acc đã bị vô hiệu hóa
  if (/disabled|suspended|deactivated|vô hiệu hóa|tạm ngưng|đình chỉ|permanently|banned/.test(titleText)) {
    return { status: 'banned' }
  }

  // Nội dung chứa pattern banned
  if (UID_BANNED_RE.test(body)) return { status: 'banned' }

  if (UID_CHECKPOINT_RE.test(body)) {
    const type = detectCheckpointType(body) ?? detectCheckpointType(titleText)
    return { status: 'checkpoint', checkpointType: type }
  }

  if (UID_DEAD_RE.test(body)) return { status: 'dead' }

  // Tiêu đề trang có tên người dùng ("Tên | Facebook") — profile tồn tại → acc sống.
  // Loại trừ các tiêu đề trang không phải hồ sơ (đăng nhập / tường checkpoint / trang khóa tài khoản)
  if (titleText && !NON_PROFILE_TITLE_RE.test(titleText)) return { status: 'live' }

  // Trang đăng nhập: có next trỏ về hồ sơ → hồ sơ tồn tại (acc sống, riêng tư);
  // không có next → kiểm tra thêm body xem có bị banned không
  if (lowerUrl.includes('/login') || lowerUrl.includes('login.php')) {
    // Acc bị banned đôi khi Facebook redirect về login thay vì /disabled
    if (UID_BANNED_RE.test(body)) return { status: 'banned' }
    return lowerUrl.includes('next') ? { status: 'live' } : { status: 'unknown' }
  }

  // Trang hồ sơ thực sự có vùng nội dung chính
  if (/role="main"/.test(html)) {
    // Loại trừ: trang banned/disabled cũng có [role="main"] — kiểm tra TOÀN BỘ body
    // (không chỉ限制 trong mainSection 3000 ký tự — banned content có thể ở bất kỳ đâu)
    if (UID_BANNED_RE.test(body) || /disabled|suspended|blocked|banned|deactivated|vô hiệu|tạm ngưng|khóa|permanently|bị khóa|đình chỉ/.test(body)) {
      return { status: 'banned' }
    }
    return { status: 'live' }
  }

  // Fallback: body chứa banned keywords ngay cả khi không có role=main
  if (UID_BANNED_RE.test(body) || /disabled|suspended|deactivated|vô hiệu|tạm ngưng|bị khóa|permanently/.test(body)) {
    return { status: 'banned' }
  }

  return { status: 'unknown' }
}

/** Nhận diện trạng thái tài khoản từ trang đang mở. */
export async function detectState(page: Page): Promise<AccountStatus> {
  const url = page.url().toLowerCase()

  // 1) URL redirect → checkpoint
  // 1) URL redirect → banned/disabled — PHẢI check TRƯỚC checkpoint
  //    vì URL /checkpoint/disabled chứa cả 2 chuỗi
  if (
    url.includes('/disabled') || url.includes('/recover') ||
    url.includes('/suspended') || url.includes('/banned') ||
    url.includes('/confirm_email')
  ) return 'banned'
  if (url.includes('/checkpoint/') || url.includes('checkpoint.php')) return 'checkpoint'

  // 3) Đọc title TRƯỚC — ưu tiên kiểm tra checkpoint title trước banned để không phân loại nhầm 956 thành banned
  const pageTitle = (await page.title().catch(() => '') ?? '').toLowerCase()
  if (/confirm your identity|verify your identity|xác minh danh tính|xác nhận danh tính|account has been locked|khóa tài khoản/.test(pageTitle)) {
    return 'checkpoint'
  }
  if (/disabled|suspended|deactivated|vô hiệu hóa|tạm ngưng|permanently|banned/.test(pageTitle)) {
    return 'banned'
  }

  // 4) Đọc nội dung trang
  const body = (await page.locator('body').innerText().catch(() => '')).slice(0, 8000).toLowerCase()

  // 5) Kiểm tra BANNED TRƯỚC (ưu tiên cao nhất — acc bị khóa vẫn có thể chứa từ "checkpoint" trong body)
  if (BANNED_PATTERNS.some((p) => body.includes(p))) return 'banned'
  if (CHECKPOINT_PATTERNS.some((p) => body.includes(p))) return 'checkpoint'
  if (DEAD_PATTERNS.some((p) => body.includes(p))) return 'dead'
  // Trang login: kiểm tra thêm body xem có bị banned không (Facebook đôi khi redirect về login cho acc banned)
  if (url.includes('/login') || url.includes('login.php')) {
    if (BANNED_PATTERNS.some((p) => body.includes(p))) return 'banned'
    return 'dead'
  }

  // 6) Fallback: [role="main"] — nhưng kiểm tra thêm nội dung trang
  //    Trang banned/disabled cũng có [role="main"] → cần loại trừ
  const mainCount = await page.locator('[role="main"]').count().catch(() => 0)
  if (mainCount > 0) {
    // Kiểm tra thêm: nếu body chứa các từ khóa "banned" ngay cả khi không match pattern chính xác
    const mainText = (await page.locator('[role="main"]').innerText().catch(() => '') ?? '').toLowerCase()
    if (
      /disabled|suspended|blocked|banned|deactivated|vô hiệu|tạm ngưng|khóa.*vĩnh/.test(mainText)
    ) return 'banned'
    return 'live'
  }
  return 'unknown'
}

// ---------- Semaphore nhẹ riêng cho check UID (không chiếm slot trình duyệt,
// nhưng vẫn giới hạn số request đồng thời để không làm nghẽn/ban IP proxy khi check hàng loạt) ----------

let uidCheckActive = 0
const uidCheckWaiters: Array<() => void> = []
const UID_CHECK_MAX_CONCURRENT = 40

async function withUidSlot<T>(fn: () => Promise<T>): Promise<T> {
  while (uidCheckActive >= UID_CHECK_MAX_CONCURRENT) {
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
      const resolvedProxy = resolveAccountProxy(account, proxy)
      reqCtx = await playwrightRequest.newContext({
        ...(resolvedProxy
          ? {
              proxy: {
                server: `${resolvedProxy.protocol}://${resolvedProxy.host}:${resolvedProxy.port}`,
                ...(resolvedProxy.username ? { username: resolvedProxy.username, password: resolvedProxy.password } : {})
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
      const finalUrl = resp.url()
      const bodyText = htmlToText(html).slice(0, 8000).toLowerCase()
      const titleMatchRaw = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
      const titleText = (titleMatchRaw ? titleMatchRaw[1].replace(/<[^>]+>/g, '') : '').trim()
      // Debug log: xem Facebook trả về gì cho acc này
      addLog('info', `[${account.name}] [check-uid] HTTP ${statusCode} | URL: ${finalUrl.slice(0, 120)} | title: ${titleText.slice(0, 80)} | body(200): ${bodyText.slice(0, 200)}`, account.id, account.name)
      const res = await detectStateByUid(finalUrl, html)
      // Double-check: nếu detectStateByUid trả live/unknown nhưng body chứa banned keywords → override
      if (res.status === 'live' || res.status === 'unknown') {
        if (UID_BANNED_RE.test(bodyText) || /disabled|suspended|deactivated|vô hiệu|tạm ngưng|bị khóa|permanently/.test(titleText.toLowerCase())) {
          addLog('warn', `[${account.name}] [check-uid] Override ${res.status} → banned (body/title chứa banned keywords)`, account.id, account.name)
          return { status: 'banned', message: `Acc đã bị vô hiệu hóa / khóa${prefix} (phát hiện từ nội dung trang)`, checkpointType: null }
        }
      }
      // Tên hiển thị từ tiêu đề trang hồ sơ ("Tên | Facebook") — check theo UID không mở trình duyệt
      // nên chỉ đọc được tên từ HTML (bạn bè / trạng thái 2FA cần phiên đăng nhập)
      const titleRaw = titleText.replace(/\s*\|\s*Facebook$/i, '')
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
          // ★ CHECK THÊM qua mobile Facebook — acc bị banned có thể hiện khác trên mobile
          try {
            await sleep(randInt(300, 600))
            const mobileResp = await reqCtx.get(`https://m.facebook.com/profile.php?id=${encodeURIComponent(account.uid)}`, {
              timeout: 15000,
              maxRedirects: 5
            })
            const mobileUrl = mobileResp.url().toLowerCase()
            const mobileHtml = await mobileResp.text()
            const mobileBody = htmlToText(mobileHtml).slice(0, 4000).toLowerCase()
            const mobileTitleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(mobileHtml)
            const mobileTitle = (mobileTitleMatch ? mobileTitleMatch[1].replace(/<[^>]+>/g, '') : '').trim().toLowerCase()
            addLog('info', `[${account.name}] [check-uid] mobile → HTTP ${mobileResp.status()} | URL: ${mobileUrl.slice(0, 100)} | title: ${mobileTitle.slice(0, 80)}`, account.id, account.name)
            // Mobile check: banned
            if (UID_BANNED_RE.test(mobileBody) || /disabled|suspended|deactivated|vô hiệu|tạm ngưng|bị khóa|permanently/.test(mobileTitle)) {
              addLog('warn', `[${account.name}] [check-uid] Mobile phát hiện banned`, account.id, account.name)
              return { status: 'banned', message: `Acc đã bị vô hiệu hóa / khóa${prefix} (phát hiện qua mobile)`, checkpointType: null }
            }
            // Mobile check: checkpoint
            if (mobileUrl.includes('/checkpoint') || /confirm your identity|verify your identity|xác minh danh tính/.test(mobileTitle)) {
              return { status: 'checkpoint', message: `Acc bị checkpoint${prefix} (phát hiện qua mobile)`, checkpointType: account.checkpointType ?? '282' }
            }
            // Mobile redirect login
            if (mobileUrl.includes('/login') || mobileUrl.includes('login.php')) {
              if (UID_BANNED_RE.test(mobileBody)) {
                return { status: 'banned', message: `Acc đã bị vô hiệu hóa / khóa${prefix} (mobile redirect login + banned body)`, checkpointType: null }
              }
            }
          } catch {
            // Lỗi mobile check → bỏ qua, giữ kết quả từ desktop
          }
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
      const resolvedProxy = resolveAccountProxy(account, proxy)
      const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ')
      reqCtx = await playwrightRequest.newContext({
        ...(resolvedProxy
          ? {
              proxy: {
                server: `${resolvedProxy.protocol}://${resolvedProxy.host}:${resolvedProxy.port}`,
                ...(resolvedProxy.username ? { username: resolvedProxy.username, password: resolvedProxy.password } : {})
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
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
      const title = (titleMatch ? titleMatch[1] : '').replace(/<[^>]+>/g, '').trim().toLowerCase()
      // Debug log
      addLog('info', `[${account.name}] [check-session] HTTP ${resp.status()} | URL: ${finalUrl.slice(0, 120)} | title: ${title.slice(0, 80)} | body(200): ${body.slice(0, 200)}`, account.id, account.name)
      const isRealProfile = !!title && !NON_PROFILE_TITLE_RE.test(title)

      // Tường checkpoint: URL chứa /checkpoint/ (Facebook chuyển hướng phiên bị checkpoint tới đây)
      const res = await detectStateByUid(resp.url(), html)
      if (res.status === 'checkpoint') {
        return {
          status: 'checkpoint',
          message: `Acc bị checkpoint — loại ${res.checkpointType ?? 'chưa xác định'}${prefix}`,
          checkpointType: res.checkpointType ?? null
        }
      }
      if (res.status === 'banned') {
        return { status: 'banned', message: `Acc đã bị vô hiệu hóa / khóa${prefix}`, checkpointType: null }
      }
      // ★ CHECK THÊM qua /settings — Facebook hiện rõ "disabled" ở trang cài đặt
      //   ngay cả khi profile vẫn hiển thị bình thường cho acc bị banned.
      //   Nếu profile trả live → kiểm tra thêm /settings để chắc chắn
      if (res.status === 'live' || isRealProfile) {
        try {
          await sleep(randInt(300, 600))
          const settingsResp = await reqCtx.get('https://www.facebook.com/settings', {
            timeout: 15000,
            maxRedirects: 5
          })
          const settingsUrl = settingsResp.url().toLowerCase()
          const settingsHtml = await settingsResp.text()
          const settingsBody = htmlToText(settingsHtml).slice(0, 4000).toLowerCase()
          const settingsTitleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(settingsHtml)
          const settingsTitle = (settingsTitleMatch ? settingsTitleMatch[1].replace(/<[^>]+>/g, '') : '').trim().toLowerCase()
          addLog('info', `[${account.name}] [check-session] /settings → HTTP ${settingsResp.status()} | URL: ${settingsUrl.slice(0, 100)} | title: ${settingsTitle.slice(0, 80)}`, account.id, account.name)
          // /settings bị redirect về /login → cookie chết hoặc acc bị banned
          if (settingsUrl.includes('/login') || settingsUrl.includes('login.php')) {
            // Kiểm tra body xem có bị banned không
            if (UID_BANNED_RE.test(settingsBody) || /disabled|suspended|deactivated|vô hiệu|tạm ngưng|bị khóa/.test(settingsBody)) {
              return { status: 'banned', message: `Acc đã bị vô hiệu hóa / khóa${prefix} (phát hiện qua /settings)`, checkpointType: null }
            }
            // /settings redirect login nhưng body không có banned → có thể cookie hết hạn
            // KHÔNG trả null ngay — nếu profile vẫn live thì acc vẫn sống (cookie có thể chỉ thiếu scope settings)
          }
          // /settings trả nội dung chứa banned keywords
          if (UID_BANNED_RE.test(settingsBody) || /disabled|suspended|deactivated|vô hiệu|tạm ngưng|bị khóa|permanently/.test(settingsTitle)) {
            return { status: 'banned', message: `Acc đã bị vô hiệu hóa / khóa${prefix} (phát hiện qua /settings)`, checkpointType: null }
          }
          // /settings redirect về /checkpoint → checkpoint
          if (settingsUrl.includes('/checkpoint') || settingsUrl.includes('checkpoint.php')) {
            return { status: 'checkpoint', message: `Acc bị checkpoint${prefix} (phát hiện qua /settings)`, checkpointType: account.checkpointType ?? '282' }
          }
        } catch {
          // Lỗi request /settings → bỏ qua, giữ kết quả từ profile
        }
        return { status: 'live', message: `Acc hoạt động bình thường${prefix}`, checkpointType: null }
      }
      // Cookie chết → bị chuyển hướng về trang đăng nhập
      if (finalUrl.includes('/login') || finalUrl.includes('login.php')) {
        // Acc bị banned đôi khi Facebook redirect về login thay vì /disabled — check thêm body/title
        if (UID_BANNED_RE.test(body)) {
          return { status: 'banned', message: `Acc đã bị vô hiệu hóa / khóa (redirect login + body banned)${prefix}`, checkpointType: null }
        }
        return null
      }
      // Trang đăng nhập đôi khi render tại chính URL hiện tại (không chuyển hướng) — cookie chết
      if (DEAD_PATTERNS.some((p) => body.includes(p))) {
        // Kiểm tra thêm body xem có bị banned không trước khi kết luận dead
        if (UID_BANNED_RE.test(body)) {
          return { status: 'banned', message: `Acc đã bị vô hiệu hóa / khóa${prefix}`, checkpointType: null }
        }
        return null
      }
      // Tường checkpoint đôi khi render ngay tại URL hiện tại (không đổi /checkpoint/) — nội dung chứa
      // đặc trưng 282/956 và tiêu đề không phải tên người dùng thật thì vẫn là checkpoint
      const bodyType = detectCheckpointType(body)
      if (bodyType && !isRealProfile) {
        return { status: 'checkpoint', message: `Acc bị checkpoint — loại ${bodyType}${prefix}`, checkpointType: bodyType }
      }
      if (isRealProfile) {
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
      await safeCloseContext(ctx)
    }
  })
}

/** Check bằng trình duyệt THẬT — mở browser, chờ JS render, check profile + /settings.
 *  Dùng làm fallback khi check HTTP ambiguous (profile sống nhưng không chắc acc có bị banned không).
 *  Facebook render nội dung banned qua JS → HTTP thuần không thấy được. */
function mapCamoufoxStatus(raw?: string): { status: AccountStatus; checkpointType?: CheckpointType } {
  switch ((raw || '').toUpperCase()) {
    case 'LIVE':
      return { status: 'live' }
    case 'CHECKPOINT_956':
      return { status: 'checkpoint', checkpointType: '956' }
    case 'CHECKPOINT_282':
      return { status: 'checkpoint', checkpointType: '282' }
    case 'LOGGED_OUT':
    case 'DIE_COOKIE':
      return { status: 'dead' }
    case 'DISABLED':
      return { status: 'banned' }
    default:
      return { status: 'unknown' }
  }
}

async function checkByBrowser(
  account: Account,
  proxy?: ProxyInfo | null
): Promise<{ status: AccountStatus; message: string; checkpointType?: CheckpointType | null } | null> {
  addLog('info', `[${account.name}] [check-browser] ★ BẮT ĐẦU check bằng trình duyệt`, account.id, account.name)
  return withSlot(async () => {
    const settings = getSettings()
    if (pickEngineForAccount(settings.browserEngine ?? 'camoufox', account) === 'camoufox') {
      const cfStatus = await getCamoufoxStatus()
      if (!cfStatus.available) {
        return { status: 'unknown', message: 'Camoufox chưa sẵn sàng — đã chặn fallback sang Chromium' }
      }
      const res = await runCamoufoxSession(account, proxy, { mode: 'session', scrollCount: 0, timeoutMs: 90_000 })
      const mapped = mapCamoufoxStatus(res.status)
      if (res.cookies?.length) {
        const cur = getAccount(account.id)
        if (cur) upsertAccount({ ...cur, cookies: res.cookies, status: mapped.status, lastCheck: Date.now() })
      }
      return { status: mapped.status, message: res.message, checkpointType: mapped.checkpointType ?? null }
    }

    let ctx: BrowserContext | null = null
    try {
      ctx = await openContext(account, proxy)
      const page = await ctx.newPage()
      page.setDefaultTimeout(25000)
      const prefix = ' (check theo trình duyệt)'

      // ★ BƯỚC 1: Kiểm tra xem cookie có còn sống không — vào trang chủ Facebook
      await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => undefined)
      await sleep(randInt(3000, 5000))
      let currentUrl = page.url().toLowerCase()
      const homeBody = (await page.locator('body').innerText().catch(() => '')).slice(0, 4000).toLowerCase()
      addLog('info', `[${account.name}] [check-browser] Cookie check → URL: ${currentUrl.slice(0, 120)} | body: ${homeBody.slice(0, 200)}`, account.id, account.name)

      // ★ BƯỚC 2: Cookie chết → thử login bằng mật khẩu
      const isLoggedOut = currentUrl.includes('/login') || currentUrl.includes('login.php') ||
        homeBody.includes('đăng nhập') || homeBody.includes('log in')
      if (isLoggedOut) {
        if (account.fbPassword && (account.uid || account.email)) {
          addLog('info', `[${account.name}] [check-browser] Chưa login — thử đăng nhập bằng mật khẩu...`, account.id, account.name)
          const loginIdentifier = account.email || account.uid
          // Chờ trang load xong
          await sleep(randInt(2000, 4000))
          // Type email/uid — thử nhiều selector
          const emailSelectors = [
            '#m_login_email', '#email', 'input[name="email"]', 'input[name="login_email"]',
            'input[autocomplete="username"]', 'input[data-testid="royal_login_form_email"]'
          ]
          let emailFilled = false
          for (const sel of emailSelectors) {
            const el = page.locator(sel).first()
            if (await el.count().catch(() => 0) && await el.isVisible().catch(() => false)) {
              await el.click({ timeout: 3000 }).catch(() => undefined)
              await sleep(randInt(200, 400))
              await el.fill(loginIdentifier).catch(() => undefined)
              emailFilled = true
              addLog('info', `[${account.name}] [check-browser] Da dien email/uid (${sel})`, account.id, account.name)
              break
            }
          }
          if (!emailFilled) {
            addLog('warn', `[${account.name}] [check-browser] Khong tim thay o email`, account.id, account.name)
            return null
          }
          await sleep(randInt(400, 800))
          // Type password
          const passSelectors = [
            '#m_login_password', '#pass', 'input[name="pass"]',
            'input[type="password"]', 'input[data-testid="royal_login_form_password"]'
          ]
          for (const sel of passSelectors) {
            const el = page.locator(sel).first()
            if (await el.count().catch(() => 0) && await el.isVisible().catch(() => false)) {
              await el.click({ timeout: 3000 }).catch(() => undefined)
              await sleep(randInt(150, 300))
              await el.fill(account.fbPassword).catch(() => undefined)
              addLog('info', `[${account.name}] [check-browser] Da dien mat khau (${sel})`, account.id, account.name)
              break
            }
          }
          await sleep(randInt(400, 800))
          // Click login button
          const loginBtnSelectors = [
            '#login_password_step_element', '#loginbutton', 'button[name="login"]',
            'input[type="submit"]', 'button[type="submit"]',
            'div[role="button"][aria-label="Log in"]', 'div[role="button"][aria-label="Đăng nhập"]',
            'button:has-text("Log in")', 'button:has-text("Đăng nhập")'
          ]
          for (const sel of loginBtnSelectors) {
            const el = page.locator(sel).first()
            if (await el.count().catch(() => 0) && await el.isVisible().catch(() => false)) {
              await el.click({ timeout: 5000 }).catch(() => undefined)
              addLog('info', `[${account.name}] [check-browser] Da bam nut dang nhap (${sel})`, account.id, account.name)
              break
            }
          }
          await sleep(randInt(6000, 10000))
          currentUrl = page.url().toLowerCase()
          addLog('info', `[${account.name}] [check-browser] Sau login -> URL: ${currentUrl.slice(0, 120)}`, account.id, account.name)
          // Kiem tra URL co phai banned/checkpoint ngay sau login khong
          if (currentUrl.includes('/checkpoint/disabled') || currentUrl.includes('/disabled')) {
            return { status: 'banned', message: `Acc da bi vo hieu hoa / khoa${prefix} (sau login redirect disabled)`, checkpointType: null }
          }
          if (currentUrl.includes('/checkpoint')) {
            const bodyType = detectCheckpointType((await page.locator('body').innerText().catch(() => '')).slice(0, 4000).toLowerCase())
            return { status: 'checkpoint', message: `Acc bi checkpoint${prefix}${bodyType ? ` - loai ${bodyType}` : ''} (sau login)`, checkpointType: bodyType ?? account.checkpointType ?? '282' }
          }
          // Kiem tra login co thanh cong khong
          const afterLoginBody = (await page.locator('body').innerText().catch(() => '')).slice(0, 2000).toLowerCase()
          if (afterLoginBody.includes('sai mật khẩu') || afterLoginBody.includes('wrong password') || afterLoginBody.includes('incorrect password')) {
            addLog('warn', `[${account.name}] [check-browser] Sai mật khẩu`, account.id, account.name)
            return { status: 'dead', message: `Sai mật khẩu / cookie hết hạn${prefix}`, checkpointType: null }
          }
          // Bị chặn ở 2FA/CAPTCHA — không thể login được
          if (currentUrl.includes('/two_step') || currentUrl.includes('/checkpoint') || afterLoginBody.includes('kiểm tra bảo mật') || afterLoginBody.includes('two-step') || afterLoginBody.includes('captcha')) {
            addLog('warn', `[${account.name}] [check-browser] Bi chan o 2FA/CAPTCHA — khong the login duoc`, account.id, account.name)
            // Thu xem co the doc trang disabled tu 2FA page khong
            const fullUrl = page.url().toLowerCase()
            if (fullUrl.includes('/checkpoint/disabled') || fullUrl.includes('/disabled')) {
              return { status: 'banned', message: `Acc da bi vo hieu hoa / khoa${prefix} (tu 2FA page)`, checkpointType: null }
            }
            return null
          }
        } else {
          addLog('warn', `[${account.name}] [check-browser] Cookie chết + không có mật khẩu — không thể login`, account.id, account.name)
          return null
        }
      }

      // ★ BƯỚC 3: Đã login thành công → check /me
      //   Facebook redirect /me về profile nếu live, về /disabled nếu banned
      await page.goto('https://www.facebook.com/me', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => undefined)
      await sleep(randInt(4000, 6000))
      const meUrl = page.url().toLowerCase()
      const meBody = (await page.locator('body').innerText().catch(() => '')).slice(0, 6000).toLowerCase()
      const meTitle = (await page.title().catch(() => '') ?? '').toLowerCase()
      const meHtml = (await page.content().catch(() => '')).toLowerCase()
      addLog('info', `[${account.name}] [check-browser] /me → URL: ${meUrl.slice(0, 120)} | title: ${meTitle.slice(0, 80)} | body: ${meBody.slice(0, 300)}`, account.id, account.name)

      // BANNED — URL redirect (gồm cả /checkpoint/disabled)
      if (meUrl.includes('/disabled') || meUrl.includes('/suspended') || meUrl.includes('/banned') || meUrl.includes('/checkpoint/disabled')) {
        return { status: 'banned', message: `Acc đã bị vô hiệu hóa / khóa${prefix} (redirect /disabled)`, checkpointType: null }
      }
      // BANNED — body/title/HTML
      if (BANNED_PATTERNS.some((p) => meBody.includes(p)) || /disabled|suspended|deactivated|vô hiệu|tạm ngưng|bị khóa|permanently/.test(meTitle)) {
        return { status: 'banned', message: `Acc đã bị vô hiệu hóa / khóa${prefix} (body banned)`, checkpointType: null }
      }
      if (/your account has been|tài khoản.*(đã|bị).*(vô hiệu hóa|tạm ngưng|khóa)|account is (disabled|suspended|deactivated)|this account is disabled|we (disabled|suspended) your/.test(meBody)) {
        return { status: 'banned', message: `Acc đã bị vô hiệu hóa / khóa${prefix} (body content banned)`, checkpointType: null }
      }
      // HTML rendered banned (SPA content)
      if (/your account has been (disabled|suspended|deactivated)|tài khoản.*(đã|bị).*(vô hiệu hóa|tạm ngưng|khóa)|account is (disabled|suspended)|this account is disabled/.test(meHtml.slice(0, 30000))) {
        return { status: 'banned', message: `Acc đã bị vô hiệu hóa / khóa${prefix} (HTML rendered banned)`, checkpointType: null }
      }
      // CHECKPOINT
      if (meUrl.includes('/checkpoint') || meUrl.includes('checkpoint.php')) {
        const bodyType = detectCheckpointType(meBody) ?? detectCheckpointType(meTitle)
        return { status: 'checkpoint', message: `Acc bị checkpoint${prefix}${bodyType ? ` — loại ${bodyType}` : ''}`, checkpointType: bodyType ?? account.checkpointType ?? '282' }
      }
      if (CHECKPOINT_PATTERNS.some((p) => meBody.includes(p))) {
        const bodyType = detectCheckpointType(meBody) ?? detectCheckpointType(meTitle)
        return { status: 'checkpoint', message: `Acc bị checkpoint${prefix}${bodyType ? ` — loại ${bodyType}` : ''}`, checkpointType: bodyType ?? account.checkpointType ?? '282' }
      }
      // LOGIN (cookie chết sau khi login cũng fail)
      if (meUrl.includes('/login') || meUrl.includes('login.php')) {
        return { status: 'dead', message: `Cookie hết hạn / không thể đăng nhập${prefix}`, checkpointType: null }
      }
      // LIVE — có [role="main"]
      if (/role="main"/.test(await page.content().catch(() => ''))) {
        return { status: 'live', message: `Acc hoạt động bình thường${prefix}`, checkpointType: null }
      }

      return null
    } catch (err) {
      addLog('error', `[${account.name}] [check-browser] Lỗi: ${(err instanceof Error ? err.message : String(err)).slice(0, 120)}`, account.id, account.name)
      return null
    } finally {
      await safeCloseContext(ctx)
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
      // ★ FALLBACK: checkBySession trả live nhưng có thể Facebook render profile bình thường
      //   cho acc bị banned → check thêm bằng trình duyệt thật
      if (sessionRes.status === 'live') {
        addLog('info', `[${account.name}] HTTP check live — gọi checkByBrowser để xác nhận...`, account.id, account.name)
        const browserRes = await checkByBrowser({ ...account, uid }, proxy)
        addLog('info', `[${account.name}] checkByBrowser kết quả: ${browserRes?.status ?? 'null'}`, account.id, account.name)
        if (browserRes && browserRes.status !== 'live') {
          // Trình duyệt phát hiện trạng thái khác live → dùng kết quả trình duyệt
          addLog('warn', `[${account.name}] HTTP check trả live nhưng trình duyệt phát hiện ${browserRes.status} — dùng kết quả trình duyệt`, account.id, account.name)
          return browserRes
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
      // dừng sớm vòng lặp poll để thử lại goto ở attempt tiếp theo
      if (page.url() === 'about:blank') break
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
    const settings = getSettings()
    if (pickEngineForAccount(settings.browserEngine ?? 'camoufox', account) === 'camoufox') {
      const cfStatus = await getCamoufoxStatus()
      if (!cfStatus.available) {
        return { ok: false, status: 'unknown', message: 'Camoufox chưa sẵn sàng — đã chặn fallback sang Chromium' }
      }
      const res = await runCamoufoxSession(account, proxy, { mode: 'session', scrollCount: 0, timeoutMs: 90_000 })
      const mapped = mapCamoufoxStatus(res.status)
      if (res.ok && mapped.status === 'live') {
        const cur = getAccount(account.id)
        if (cur) {
          upsertAccount({
            ...cur,
            ...(res.cookies?.length ? { cookies: res.cookies } : {}),
            status: 'live',
            lastCheck: Date.now()
          })
        }
        return { ok: true, status: 'live', message: res.message }
      }
      return { ok: false, status: mapped.status, message: res.message }
    }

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
      await safeCloseContext(ctx)
    }
  })
}

// ---------- Hành vi "giống người" ----------

// Di chuyển chuột theo đường cong bezier tự nhiên (thay vì move thẳng)
async function humanMouseMove(page: Page, fromX: number, fromY: number, toX: number, toY: number): Promise<void> {
  const steps = randInt(8, 18)
  // Tạo control point ngẫu nhiên cho đường cong bezier
  const cpX = (fromX + toX) / 2 + randInt(-150, 150)
  const cpY = (fromY + toY) / 2 + randInt(-80, 80)
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    // Quadratic bezier interpolation
    const x = (1 - t) * (1 - t) * fromX + 2 * (1 - t) * t * cpX + t * t * toX
    const y = (1 - t) * (1 - t) * fromY + 2 * (1 - t) * t * cpY + t * t * toY
    await page.mouse.move(x, y).catch(() => undefined)
    await sleep(randInt(5, 20)) // Di chuyển mượt, mỗi bước ~5-20ms
  }
}

// Di chuyển chuột ngẫu nhiên trong viewport (khi "nghỉ" giữa các hành động)
async function randomMouseJitter(page: Page): Promise<void> {
  if (Math.random() > 0.4) return // Chỉ jitter 40% lần
  const x = randInt(100, 1200)
  const y = randInt(80, 700)
  await page.mouse.move(x, y).catch(() => undefined)
  await sleep(randInt(200, 600))
}

async function humanScroll(page: Page, minSteps = 4, maxSteps = 9): Promise<void> {
  const steps = randInt(minSteps, maxSteps)
  let lastX = randInt(200, 800)
  let lastY = randInt(200, 500)
  for (let i = 0; i < steps; i++) {
    // Scroll với khoảng cách ngẫu nhiên hơn (có cả scroll lên)
    const scrollDown = Math.random() > 0.15 // 85% scroll xuống, 15% scroll lên
    const delta = scrollDown ? randInt(300, 1200) : -randInt(100, 400)
    await page.mouse.wheel(0, delta).catch(() => undefined)
    await sleep(randInt(600, 2200))
    // Di chuyển chuột ngẫu nhiên sau khi scroll (giống người đang đọc)
    if (Math.random() < 0.6) {
      const newX = randInt(100, 1200)
      const newY = randInt(100, 700)
      await humanMouseMove(page, lastX, lastY, newX, newY)
      lastX = newX
      lastY = newY
      await sleep(randInt(300, 1200))
    }
    // Đôi khi dừng lại lâu hơn (giống đang đọc nội dung)
    if (Math.random() < 0.25) {
      await sleep(randInt(1500, 3500))
    }
  }
}

async function humanType(page: Page, text: string): Promise<void> {
  const chars = text ?? ''
  let lastChar = ''
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    await page.keyboard.type(ch).catch(() => undefined)
    // Gõ nhanh hơn cho chữ cái thường, chậm hơn cho số/dấu câu/spaces
    let delay: number
    if (/[^a-zA-Z]/.test(ch)) {
      delay = randInt(80, 250) // Dấu, số: chậm hơn
    } else if (ch === lastChar) {
      delay = randInt(30, 90) // Gõ trùng chữ cái: nhanh hơn
    } else {
      delay = randInt(40, 150) // Chữ cái thường
    }
    // Đôi khi pause ngắn (giống đang suy nghĩ)
    if (Math.random() < 0.08) delay += randInt(200, 600)
    await sleep(delay)
    lastChar = ch
  }
}

// Phản ứng Facebook: Like, Love, Haha, Wow, Sad, Angry
// Weighted: Like 45%, Love 25%, Haha 12%, Wow 8%, Sad 5%, Angry 5%
const REACTION_WEIGHTS: { label: string; emoji: string; weight: number }[] = [
  { label: 'Like', emoji: '👍', weight: 45 },
  { label: 'Love', emoji: '❤️', weight: 25 },
  { label: 'Haha', emoji: '😆', weight: 12 },
  { label: 'Wow', emoji: '😮', weight: 8 },
  { label: 'Sad', emoji: '😢', weight: 5 },
  { label: 'Angry', emoji: '😡', weight: 5 }
]

function pickReaction(): string {
  const total = REACTION_WEIGHTS.reduce((s, r) => s + r.weight, 0)
  let r = Math.random() * total
  for (const reaction of REACTION_WEIGHTS) {
    r -= reaction.weight
    if (r <= 0) return reaction.label
  }
  return 'Like'
}

async function likeRandomPost(page: Page): Promise<boolean> {
  // Bước 1: Tìm nút Like/Thích
  const likes = page.locator('[aria-label="Like"], [aria-label="Thích"]')
  const n = await likes.count().catch(() => 0)
  if (n === 0) return false
  const idx = randInt(0, Math.min(n, 15) - 1)
  const el = likes.nth(idx)
  if (!(await el.isVisible().catch(() => false))) return false
  // Di chuyển chuột tới nút trước khi click (giống người thật)
  const box = await el.boundingBox().catch(() => null)
  if (box) {
    await humanMouseMove(page, randInt(100, 600), randInt(100, 400), box.x + box.width / 2 + randInt(-5, 5), box.y + box.height / 2 + randInt(-3, 3))
    await sleep(randInt(100, 300))
  }

  // Bước 2: Chọn reaction ngẫu nhiên (45% Like, 25% Love, 12% Haha, 8% Wow, 5% Sad, 5% Angry)
  const reaction = pickReaction()
  if (reaction === 'Like') {
    // Click trực tiếp = Like (reaction mặc định)
    await el.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(1500, 3500))
    return true
  }

  // Các reaction khác: hover để mở panel, rồi click reaction
  await el.hover({ timeout: 5000 }).catch(() => undefined)
  await sleep(randInt(400, 900)) // Chờ panel reaction hiện

  // Map reaction label → aria-label trên Facebook
  const reactionMap: Record<string, string[]> = {
    Love: ['Love', 'Yêu thích'],
    Haha: ['Haha'],
    Wow: ['Wow'],
    Sad: ['Sad', 'Buồn'],
    Angry: ['Angry', 'Phẫn nộ']
  }
  const selectors = (reactionMap[reaction] || ['Like']).map(
    (label) => `[aria-label="${label}"]`
  ).join(', ')
  const reactionEl = page.locator(selectors).first()
  if ((await reactionEl.count().catch(() => 0)) > 0) {
    const rBox = await reactionEl.boundingBox().catch(() => null)
    if (rBox) {
      await humanMouseMove(page, box ? box.x + box.width / 2 : randInt(200, 600), box ? box.y : randInt(200, 400), rBox.x + rBox.width / 2 + randInt(-3, 3), rBox.y + rBox.height / 2 + randInt(-2, 2))
      await sleep(randInt(50, 200))
    }
    await reactionEl.click({ timeout: 3000 }).catch(() => undefined)
  } else {
    // Fallback: click Like bình thường nếu không tìm thấy reaction panel
    await el.click({ timeout: 5000 }).catch(() => undefined)
  }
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
  const box = await el.boundingBox().catch(() => null)
  if (box) {
    await humanMouseMove(page, randInt(100, 600), randInt(100, 400), box.x + box.width / 2 + randInt(-5, 5), box.y + box.height / 2 + randInt(-3, 3))
    await sleep(randInt(100, 300))
  }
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
    const settings = getSettings()
    // Luôn chạy qua CamoufoxEngine khi engine = camoufox (chặn fallback sang Chromium)
    if (pickEngineForAccount(settings.browserEngine ?? 'camoufox', opts.account) === 'camoufox') {
      let camouStatus = await getCamoufoxStatus()
      if (!camouStatus.available && camouStatus.pythonSupported) {
        camouStatus = await ensureCamoufoxReady()
      }
      if (!camouStatus.available) {
        const errMsg = `Chế độ luôn dùng Camoufox nhưng chưa sẵn sàng (Python=${camouStatus.pythonVersion ?? 'none'}) — đã chặn fallback sang Chromium`
        return { ok: false, detail: errMsg, error: errMsg }
      }
      const count = randInt(Math.max(1, opts.minCount), Math.max(opts.minCount, opts.maxCount))
      const mappedActions: Array<Record<string, unknown>> = []
      if (opts.action === 'viewFeed') {
        mappedActions.push({ type: 'view_feed', scrolls: count })
      } else if (opts.action === 'like') {
        for (let i = 0; i < count; i++) mappedActions.push({ type: 'like_post', reaction: 'Like' })
      } else if (opts.action === 'comment') {
        const sample = opts.text || '{Bài viết hay quá|Cảm ơn bạn đã chia sẻ|Rất hữu ích ạ}'
        for (let i = 0; i < count; i++) mappedActions.push({ type: 'comment_post', text: sample })
      } else {
        mappedActions.push({ type: 'view_feed', scrolls: Math.max(2, count) })
      }
      const res = await runCamoufoxSession(opts.account, opts.proxy, {
        mode: 'actions',
        url: opts.target || 'https://www.facebook.com/',
        scrollCount: count,
        actions: mappedActions,
        timeoutMs: 180_000
      })
      if (res.ok && res.cookies?.length) {
        const cur = getAccount(opts.account.id)
        if (cur) upsertAccount({ ...cur, cookies: res.cookies, lastActive: Date.now() })
      }
      return { ok: res.ok, detail: res.message, error: res.ok ? undefined : res.message }
    }

    let ctx: BrowserContext | null = null
    try {
      ctx = await openContext(opts.account, opts.proxy)
      const page = ctx.pages()[0] ?? (await ctx.newPage())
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
      await safeCloseContext(ctx)
    }
  })
}

// =====================================================================
// LONG SESSION: Chạy liên tục hàng giờ, mô phỏng người dùng thật
// =====================================================================

export interface LongSessionOptions {
  account: Account
  proxy?: ProxyInfo | null
  /** Tỷ lệ các hành động (tổng = 100). Null = dùng mặc định */
  weights?: Record<string, number>
  /** Hàng đợi thao tác đã shuffle từ frontend — mỗi acc 1 queue riêng */
  actionQueue?: string[]
  /** Hệ số delay: 0.6 = nhanh hơn, 1.0 = bình thường, 1.5 = chậm hơn */
  delayMultiplier?: number
  /** Delay tối thiểu giữa mỗi thao tác (ms) — override giá trị mặc định */
  scriptDelayMin?: number
  /** Delay tối đa giữa mỗi thao tác (ms) — override giá trị mặc định */
  scriptDelayMax?: number
}

export interface LongSessionResult {
  ok: boolean
  message: string
  stats: {
    actions: number
    likes: number
    comments: number
    scrolls: number
    profileVisits: number
    friendsAdded: number
    errors: number
    durationMs: number
  }
}

// Trọng số chọn hành động — Facebook-like browsing pattern
// Feed scroll chiếm phần lớn (60%), Like (15%), Comment (8%), Visit profile (7%),
// Add friend (3%), Rest (7%)
interface WeightedAction {
  name: string
  weight: number
  minDuration: number // ms tối thiểu cho hành động này
  maxDuration: number // ms tối đa
}

const LONG_SESSION_ACTIONS: WeightedAction[] = [
  // ===== Chỉ thao tác trên Facebook =====
  { name: 'feedScroll', weight: 55, minDuration: 15000, maxDuration: 45000 },
  { name: 'like', weight: 15, minDuration: 8000, maxDuration: 25000 },
  { name: 'comment', weight: 8, minDuration: 12000, maxDuration: 35000 },
  { name: 'visitProfile', weight: 8, minDuration: 10000, maxDuration: 30000 },
  { name: 'addFriend', weight: 4, minDuration: 8000, maxDuration: 20000 },
  { name: 'acceptFriend', weight: 3, minDuration: 6000, maxDuration: 15000 },
  { name: 'viewNotifications', weight: 5, minDuration: 8000, maxDuration: 20000 },
  { name: 'viewStories', weight: 3, minDuration: 10000, maxDuration: 25000 },
  { name: 'searchFriend', weight: 3, minDuration: 10000, maxDuration: 25000 },
  { name: 'joinGroup', weight: 2, minDuration: 8000, maxDuration: 20000 },
  { name: 'likePage', weight: 2, minDuration: 8000, maxDuration: 18000 },
  { name: 'postStatus', weight: 2, minDuration: 15000, maxDuration: 35000 },
  { name: 'sharePost', weight: 2, minDuration: 10000, maxDuration: 20000 },
  { name: 'addStory', weight: 1, minDuration: 10000, maxDuration: 25000 },
  { name: 'editProfile', weight: 1, minDuration: 8000, maxDuration: 15000 },
  { name: 'watchVideo', weight: 3, minDuration: 15000, maxDuration: 40000 }, // Facebook Watch
  { name: 'unfriend', weight: 1, minDuration: 8000, maxDuration: 20000 },
  { name: 'sendMessenger', weight: 2, minDuration: 10000, maxDuration: 25000 },
  { name: 'browseGroup', weight: 4, minDuration: 15000, maxDuration: 40000 },
  { name: 'postInGroup', weight: 2, minDuration: 12000, maxDuration: 30000 },
  { name: 'ratePage', weight: 2, minDuration: 8000, maxDuration: 20000 },
  { name: 'messagePage', weight: 1, minDuration: 8000, maxDuration: 20000 },
  { name: 'browseMarketplace', weight: 2, minDuration: 15000, maxDuration: 40000 }, // Facebook Marketplace
  // ĐÃ XÓA: readNews, browseShop, watchYouTube — không chạy ra ngoài Facebook
]

// Phân phối hành động theo "thời gian trong ngày" — buổi sáng like nhiều hơn, tối comment nhiều hơn
function getActionWeights(hour: number): WeightedAction[] {
  const base = [...LONG_SESSION_ACTIONS]
  // Buổi sáng (6-11h): scroll nhiều, like nhiều
  if (hour >= 6 && hour < 12) {
    base.find(a => a.name === 'like')!.weight = 20
    base.find(a => a.name === 'feedScroll')!.weight = 50
  }
  // Buổi trưa (12-14h): nghỉ — scroll ít, browser ít
  else if (hour >= 12 && hour < 14) {
    base.find(a => a.name === 'feedScroll')!.weight = 60
    base.find(a => a.name === 'comment')!.weight = 3
    base.find(a => a.name === 'addFriend')!.weight = 1
    base.find(a => a.name === 'acceptFriend')!.weight = 2
  }
  // Buổi chiều (14-18h): hoạt động bình thường — searchFriend + likePage nhiều hơn
  else if (hour >= 14 && hour < 18) {
    base.find(a => a.name === 'comment')!.weight = 10
    base.find(a => a.name === 'visitProfile')!.weight = 8
    base.find(a => a.name === 'searchFriend')!.weight = 6
    base.find(a => a.name === 'likePage')!.weight = 4
  }
  // Buổi tối (18-23h): activity cao — comment nhiều, xem story, join group
  else if (hour >= 18 && hour < 23) {
    base.find(a => a.name === 'comment')!.weight = 12
    base.find(a => a.name === 'viewStories')!.weight = 4
    base.find(a => a.name === 'feedScroll')!.weight = 40
    base.find(a => a.name === 'joinGroup')!.weight = 4
    base.find(a => a.name === 'likePage')!.weight = 3
  }
  // Đêm khuya (23-6h): rất ít activity
  else {
    base.find(a => a.name === 'feedScroll')!.weight = 70
    base.find(a => a.name === 'like')!.weight = 8
    base.find(a => a.name === 'comment')!.weight = 2
    base.find(a => a.name === 'addFriend')!.weight = 1
    base.find(a => a.name === 'acceptFriend')!.weight = 1
  }
  return base
}

function pickWeightedAction(weights: WeightedAction[]): WeightedAction {
  const total = weights.reduce((s, a) => s + a.weight, 0)
  let r = Math.random() * total
  for (const a of weights) {
    r -= a.weight
    if (r <= 0) return a
  }
  return weights[weights.length - 1]
}

// --- Các hành động nhỏ trong long session ---

async function actionFeedScroll(page: Page): Promise<{ ok: boolean; detail: string }> {
  await gotoBase(page)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  // Cuộn ngẫu nhiên 5-15 lần, thỉnh thoảng pause "đọc bài"
  const scrolls = randInt(5, 15)
  let likes = 0
  for (let i = 0; i < scrolls; i++) {
    const delta = randInt(300, 1200)
    await page.mouse.wheel(0, delta).catch(() => undefined)
    await sleep(randInt(800, 2500))
    // Di chuyển chuột ngẫu nhiên
    if (Math.random() < 0.5) {
      await page.mouse.move(randInt(100, 1200), randInt(100, 700)).catch(() => undefined)
      await sleep(randInt(300, 800))
    }
    // Đọc bài: pause 2-5s
    if (Math.random() < 0.35) {
      await sleep(randInt(2000, 5000))
    }
    // Like ngẫu nhiên
    if (Math.random() < 0.25) {
      if (await likeRandomPost(page)) likes++
    }
  }
  return { ok: true, detail: `Scroll ${scrolls} lần, like ${likes}` }
}

async function actionLike(page: Page): Promise<{ ok: boolean; detail: string }> {
  await gotoBase(page)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  // Scroll 2-4 lần rồi like
  await humanScroll(page, 2, 4)
  let liked = 0
  const target = randInt(2, 5)
  for (let i = 0; i < target; i++) {
    await humanScroll(page, 1, 2)
    if (await likeRandomPost(page)) liked++
    await sleep(randInt(3000, 7000))
  }
  return { ok: true, detail: `Like ${liked}/${target} bài viết` }
}

async function actionComment(page: Page): Promise<{ ok: boolean; detail: string }> {
  const settings = getSettings()
  const pool = settings.commentPool.filter((s) => s.trim().length > 0)
  if (pool.length === 0) return { ok: true, detail: 'Bỏ qua comment (danh sách trống)' }
  await gotoBase(page)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  await humanScroll(page, 2, 5)
  let commented = 0
  const target = randInt(1, 2)
  for (let i = 0; i < target; i++) {
    if (await typeComment(page, pool[randInt(0, pool.length - 1)])) commented++
    await sleep(randInt(5000, 12000))
  }
  return { ok: true, detail: `Comment ${commented}/${target} bài viết` }
}

async function actionVisitProfile(page: Page, account: Account): Promise<{ ok: boolean; detail: string }> {
  // Random visit: hồ sơ mình hoặc hồ sơ bạn bè ngẫu nhiên
  const selfProfile = Math.random() < 0.3
  const target = selfProfile
    ? (account.uid ? `https://www.facebook.com/profile.php?id=${account.uid}` : 'https://www.facebook.com/me')
    : undefined
  await gotoBase(page, target)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  await humanScroll(page, 3, 8)
  if (Math.random() < 0.4) await likeRandomPost(page)
  return { ok: true, detail: `Ghé thăm hồ sơ ${selfProfile ? 'của mình' : 'ngẫu nhiên'}` }
}

// ---- Phát hiện cảnh báo kết bạn từ Facebook ----
// Khi Facebook chặn gửi kết bạn, sẽ hiện dialog/popup với nội dung:
// "Bạn không thể gửi thêm lời mời kết bạn" / "You can't send more friend requests"
// "Try again in X days" / "Đã đạt giới hạn"
const FRIEND_WARNING_PATTERNS = [
  /you can't send more friend requests/i,
  /bạn không thể gửi thêm lời mời kết bạn/i,
  /friend request limit/i,
  /đã đạt giới hạn lời mời/i,
  /try again in \d+ day/i,
  /thử lại sau \d+ ngày/i,
  /your friend requests are being limited/i,
  /lời mời kết bạn.*bị hạn chế/i,
  /slow down/i,
  /chậm lại/i,
  /unable to send request/i,
  /không thể gửi lời mời/i,
  /you've been temporarily blocked/i,
  /bị chặn tạm thời/i,
  /confirm your identity/i,
  /xác minh danh tính/i
]

/** Kiểm tra trang có cảnh báo kết bạn không. Trả về nội dung cảnh báo hoặc null. */
async function checkFriendRequestWarning(page: Page): Promise<string | null> {
  try {
    // Kiểm tra dialog/popup cảnh báo
    const dialogs = page.locator('div[role="dialog"], div[role="alertdialog"], div[role="alert"]')
    const dialogCount = await dialogs.count().catch(() => 0)
    for (let i = 0; i < dialogCount; i++) {
      const text = await dialogs.nth(i).textContent().catch(() => '')
      if (text && FRIEND_WARNING_PATTERNS.some((p) => p.test(text))) {
        return text.slice(0, 200)
      }
    }
    // Kiểm tra nội dung trang
    const bodyText = await page.textContent('body').catch(() => '')
    if (bodyText && FRIEND_WARNING_PATTERNS.some((p) => p.test(bodyText))) {
      const match = FRIEND_WARNING_PATTERNS.find((p) => p.test(bodyText))
      const m = bodyText.match(match!)
      return m ? m[0].slice(0, 200) : bodyText.slice(0, 200)
    }
  } catch {
    // ignore
  }
  return null
}

/** Đóng dialog cảnh báo (nếu có) */
async function dismissFriendWarning(page: Page): Promise<void> {
  try {
    const closeBtn = page.locator('div[role="dialog"] div[aria-label="Close"], div[role="dialog"] div[aria-label="Đóng"], div[role="dialog"] button:has-text("OK"), div[role="dialog"] button:has-text("Đã hiểu")')
    if ((await closeBtn.count().catch(() => 0)) > 0) {
      await closeBtn.first().click({ timeout: 3000 }).catch(() => undefined)
      await sleep(randInt(500, 1000))
    }
  } catch {
    // ignore
  }
}

// Theo dõi acc nào đang bị Facebook chặn gửi lời mời kết bạn (theo từng accountId, tránh ảnh hưởng acc khác)
const _friendRequestBlockedAccounts = new Set<string>()
export function isFriendRequestBlocked(accountId?: string): boolean {
  return accountId ? _friendRequestBlockedAccounts.has(accountId) : _friendRequestBlockedAccounts.size > 0
}
export function resetFriendRequestBlocked(accountId?: string): void {
  if (accountId) _friendRequestBlockedAccounts.delete(accountId)
  else _friendRequestBlockedAccounts.clear()
}

async function actionAddFriend(page: Page, account: Account): Promise<{ ok: boolean; detail: string }> {
  if (_friendRequestBlockedAccounts.has(account.id)) return { ok: false, detail: 'Bỏ qua kết bạn (Facebook đang chặn)' }
  await gotoBase(page, 'https://www.facebook.com/friends/suggestions')
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  await humanScroll(page, 2, 4)
  let added = 0
  const target = randInt(1, 3)
  for (let i = 0; i < target; i++) {
    if (isStopRequested()) break
    const result = await addRandomFriend(page)
    if (result) {
      added++
      // Kiểm tra cảnh báo SAU khi gửi kết bạn
      const warning = await checkFriendRequestWarning(page)
      if (warning) {
        _friendRequestBlockedAccounts.add(account.id)
        addLog('warn', `[addFriend] ⚠️ Facebook chặn kết bạn: ${warning}`, account.id, account.name)
        await dismissFriendWarning(page)
        break
      }
    }
    await sleep(randInt(3000, 8000))
  }
  return { ok: true, detail: `Kết bạn ${added}/${target}${_friendRequestBlockedAccounts.has(account.id) ? ' (BLOCKED)' : ''}` }
}

async function actionAcceptFriend(page: Page): Promise<{ ok: boolean; detail: string }> {
  // Vào trang lời mời kết bạn
  await gotoBase(page, 'https://www.facebook.com/friends/requests')
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  await sleep(randInt(2000, 4000))
  await humanScroll(page, 1, 3)
  await sleep(randInt(1500, 3000))

  // Tìm tất cả nút "Confirm" / "Xác nhận" / "Chấp nhận" trong danh sách lời mời
  const confirmSelectors = [
    '[aria-label="Confirm"], [aria-label="Xác nhận"], [aria-label="Chấp nhận"]',
    'div[role="button"]:has-text("Confirm"), div[role="button"]:has-text("Xác nhận"), div[role="button"]:has-text("Chấp nhận")'
  ].join(', ')
  const btns = page.locator(confirmSelectors)
  const n = await btns.count().catch(() => 0)
  if (n === 0) return { ok: true, detail: 'Không có lời mời kết bạn nào' }

  // Chấp nhận 1-3 lời mời ngẫu nhiên
  let accepted = 0
  const target = randInt(1, Math.min(3, n))
  for (let i = 0; i < target; i++) {
    if (isStopRequested()) break
    const idx = randInt(0, Math.min(n, 10) - 1)
    const el = btns.nth(idx)
    if (!(await el.isVisible().catch(() => false))) continue
    const box = await el.boundingBox().catch(() => null)
    if (box) {
      await humanMouseMove(page, randInt(100, 600), randInt(100, 400), box.x + box.width / 2 + randInt(-5, 5), box.y + box.height / 2 + randInt(-3, 3))
      await sleep(randInt(100, 300))
    }
    await el.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(2000, 5000))
    accepted++
  }
  return { ok: true, detail: `Đồng ý ${accepted}/${target} lời mời kết bạn` }
}

/** Tìm và kết bạn theo danh sách từ khóa (VD: "Hà Nội", "25 tuổi", "đại học") */
async function actionSearchFriend(page: Page, account: Account): Promise<{ ok: boolean; detail: string }> {
  if (_friendRequestBlockedAccounts.has(account.id)) return { ok: false, detail: 'Bỏ qua tìm bạn (Facebook đang chặn kết bạn)' }
  const settings = getSettings()
  const keywords: string[] = settings.friendKeywords?.filter((s: string) => s.trim().length > 0) ?? []
  if (keywords.length === 0) {
    return { ok: true, detail: 'Bỏ qua tìm bạn (chưa cấu hình từ khóa)' }
  }
  // Chọn 1 từ khóa ngẫu nhiên
  const keyword = keywords[randInt(0, keywords.length - 1)]
  addLog('info', `[searchFriend] Tìm bạn với từ khóa: "${keyword}"`)
  // Tìm kiếm trên Facebook
  await page.goto(`https://www.facebook.com/search/people/?q=${encodeURIComponent(keyword)}`, {
    waitUntil: 'domcontentloaded', timeout: 45000
  })
  await sleep(randInt(3000, 6000))
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  await humanScroll(page, 2, 4)
  await sleep(randInt(1500, 3000))

  // Tìm nút "Add Friend" / "Kết bạn" trong kết quả tìm kiếm
  const addBtns = page.getByRole('button', { name: /add friend|thêm bạn|kết bạn|add friend$/i })
  const n = await addBtns.count().catch(() => 0)
  if (n === 0) return { ok: true, detail: `Không tìm thấy kết quả kết bạn cho "${keyword}"` }

  let added = 0
  const target = randInt(1, Math.min(5, n))
  for (let i = 0; i < target; i++) {
    if (isStopRequested()) break
    const idx = randInt(0, Math.min(n, 12) - 1)
    const el = addBtns.nth(idx)
    if (!(await el.isVisible().catch(() => false))) continue
    const box = await el.boundingBox().catch(() => null)
    if (box) {
      await humanMouseMove(page, randInt(100, 600), randInt(100, 400), box.x + box.width / 2 + randInt(-5, 5), box.y + box.height / 2 + randInt(-3, 3))
      await sleep(randInt(100, 300))
    }
    await el.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(3000, 7000))
    // Kiểm tra cảnh báo SAU khi gửi kết bạn
    const warning = await checkFriendRequestWarning(page)
    if (warning) {
      _friendRequestBlockedAccounts.add(account.id)
      addLog('warn', `[searchFriend] ⚠️ Facebook chặn kết bạn: ${warning}`, account.id, account.name)
      await dismissFriendWarning(page)
      break
    }
    added++
  }
  return { ok: true, detail: `Tìm bạn "${keyword}": kết bạn ${added}/${target}${_friendRequestBlockedAccounts.has(account.id) ? ' (BLOCKED)' : ''}` }
}

/** Tham gia nhóm Facebook ngẫu nhiên */
async function actionJoinGroup(page: Page): Promise<{ ok: boolean; detail: string }> {
  // Vào trang gợi ý nhóm
  await gotoBase(page, 'https://www.facebook.com/groups/feed/suggestions/')
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  await sleep(randInt(2000, 4000))
  await humanScroll(page, 2, 5)
  await sleep(randInt(1500, 3000))

  // Tìm nút "Join" / "Tham gia"
  const joinBtns = page.locator(
    'div[role="button"]:has-text("Join"), div[role="button"]:has-text("Tham gia"), '
    + 'button:has-text("Join"), button:has-text("Tham gia")'
  )
  const n = await joinBtns.count().catch(() => 0)
  if (n === 0) return { ok: true, detail: 'Không có nhóm gợi ý để tham gia' }

  let joined = 0
  const target = randInt(1, Math.min(3, n))
  for (let i = 0; i < target; i++) {
    if (isStopRequested()) break
    const idx = randInt(0, Math.min(n, 8) - 1)
    const el = joinBtns.nth(idx)
    if (!(await el.isVisible().catch(() => false))) continue
    const box = await el.boundingBox().catch(() => null)
    if (box) {
      await humanMouseMove(page, randInt(100, 600), randInt(100, 400), box.x + box.width / 2 + randInt(-5, 5), box.y + box.height / 2 + randInt(-3, 3))
      await sleep(randInt(100, 300))
    }
    await el.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(2000, 5000))
    joined++
  }
  return { ok: true, detail: `Tham gia ${joined}/${target} nhóm` }
}

/** Like trang Facebook theo link hoặc random */
async function actionLikePage(page: Page): Promise<{ ok: boolean; detail: string }> {
  const settings = getSettings()
  const pageLinks: string[] = settings.pageLinks?.filter((s: string) => s.trim().length > 0) ?? []
  let targetUrl: string

  if (pageLinks.length > 0 && Math.random() < 0.7) {
    // 70% lần: like trang từ danh sách user nhập
    targetUrl = pageLinks[randInt(0, pageLinks.length - 1)]
    addLog('info', `[likePage] Like trang từ danh sách: ${targetUrl}`)
  } else {
    // 30% lần: tìm trang ngẫu nhiên qua search
    const randomQueries = ['music', 'food', 'travel', 'fitness', 'gaming', 'technology', 'art', 'photography']
    const q = randomQueries[randInt(0, randomQueries.length - 1)]
    targetUrl = `https://www.facebook.com/search/pages/?q=${encodeURIComponent(q)}`
    addLog('info', `[likePage] Tìm trang ngẫu nhiên: "${q}"`)
  }

  await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await sleep(randInt(3000, 6000))
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  await humanScroll(page, 1, 3)
  await sleep(randInt(1500, 3000))

  // Nếu đang ở trang search → click vào 1 trang đầu tiên
  if (targetUrl.includes('search/pages')) {
    const pageLinks2 = page.locator('[role="link"][href*="/pages/"], [role="link"][href*="/profile.php"]')
    if ((await pageLinks2.count().catch(() => 0)) > 0) {
      const first = pageLinks2.first()
      await first.click({ timeout: 5000 }).catch(() => undefined)
      await sleep(randInt(3000, 5000))
    }
  }

  // Tìm nút Like / Thích trên trang
  const likeBtn = page.locator(
    '[aria-label="Like"], [aria-label="Thích"], '
    + 'div[role="button"]:has-text("Like"), div[role="button"]:has-text("Thích")'
  ).first()
  if ((await likeBtn.count().catch(() => 0)) === 0) {
    return { ok: true, detail: 'Không tìm thấy nút Like trên trang' }
  }
  const box = await likeBtn.boundingBox().catch(() => null)
  if (box) {
    await humanMouseMove(page, randInt(100, 600), randInt(100, 400), box.x + box.width / 2 + randInt(-5, 5), box.y + box.height / 2 + randInt(-3, 3))
    await sleep(randInt(100, 300))
  }
  await likeBtn.click({ timeout: 5000 }).catch(() => undefined)
  await sleep(randInt(1500, 3000))
  return { ok: true, detail: `Đã like trang Facebook` }
}

async function actionViewNotifications(page: Page): Promise<{ ok: boolean; detail: string }> {
  // Click chuông thông báo
  const bell = page.locator('[aria-label="Notifications"], [aria-label="Thông báo"]').first()
  if (!(await bell.count().catch(() => 0))) return { ok: true, detail: 'Không tìm thấy nút thông báo' }
  const box = await bell.boundingBox().catch(() => null)
  if (box) {
    await humanMouseMove(page, randInt(200, 600), randInt(200, 400), box.x + box.width / 2, box.y + box.height / 2)
    await sleep(randInt(200, 500))
  }
  await bell.click({ timeout: 5000 }).catch(() => undefined)
  await sleep(randInt(2000, 4000))
  // Đọc thông báo
  await humanScroll(page, 2, 5)
  await sleep(randInt(3000, 7000))
  // Đóng panel
  await page.keyboard.press('Escape').catch(() => undefined)
  await sleep(randInt(1000, 2000))
  return { ok: true, detail: 'Xem thông báo' }
}

async function actionBrowseMarketplace(page: Page): Promise<{ ok: boolean; detail: string }> {
  await gotoBase(page, 'https://www.facebook.com/marketplace/')
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  // Browse marketplace: scroll, xem ảnh
  await humanScroll(page, 4, 8)
  // Click ngẫu nhiên 1-2 sản phẩm
  const items = page.locator('[aria-label*="Marketplace"], [data-testid="marketplace-item"]').first()
  if ((await items.count().catch(() => 0)) > 0) {
    const box = await items.boundingBox().catch(() => null)
    if (box) {
      await humanMouseMove(page, randInt(200, 600), randInt(200, 400), box.x + box.width / 2, box.y + box.height / 2)
      await sleep(randInt(200, 500))
    }
    await items.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(3000, 6000))
  }
  return { ok: true, detail: 'Dạo Marketplace' }
}

async function actionViewStories(page: Page): Promise<{ ok: boolean; detail: string }> {
  await gotoBase(page)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  // Click vào story đầu tiên
  const story = page.locator('[aria-label*="Story"], [aria-label*="story"], [role="listitem"]:has([role="img"])').first()
  if (!(await story.count().catch(() => 0))) return { ok: true, detail: 'Không có story mới' }
  const box = await story.boundingBox().catch(() => null)
  if (box) {
    await humanMouseMove(page, randInt(200, 600), randInt(200, 400), box.x + box.width / 2, box.y + box.height / 2)
    await sleep(randInt(200, 500))
  }
  await story.click({ timeout: 5000 }).catch(() => undefined)
  // Xem story trong 3-8s
  await sleep(randInt(3000, 8000))
  // Bấm next 2-3 lần để xem tiếp
  for (let i = 0; i < randInt(1, 3); i++) {
    await page.keyboard.press('ArrowRight').catch(() => undefined)
    await sleep(randInt(2000, 5000))
  }
  // Đóng story
  await page.keyboard.press('Escape').catch(() => undefined)
  await sleep(randInt(1000, 2000))
  return { ok: true, detail: 'Xem stories' }
}

// ---- Hành động mới: Story, Post, Share, Edit Profile ----

/** Đăng bài viết status lên trang cá nhân */
async function actionPostStatus(page: Page): Promise<{ ok: boolean; detail: string }> {
  const settings = getSettings()
  const pool = settings.commentPool.filter((s) => s.trim().length > 0)
  const text = pool.length > 0 ? pool[randInt(0, pool.length - 1)] : 'Chúc mọi người một ngày tốt lành!'
  await gotoBase(page)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  await sleep(randInt(2000, 4000))
  // Click "Bạn đang nghĩ gì" / "What's on your mind"
  const opener = page.locator(
    '[aria-label="Tạo bài viết"], [aria-label="Create a post"], '
    + 'div[role="button"]:has-text("Bạn đang nghĩ gì"), div[role="button"]:has-text("What\'s on your mind")'
  ).first()
  if ((await opener.count().catch(() => 0)) === 0) return { ok: true, detail: 'Không tìm thấy ô tạo bài viết' }
  const box = await opener.boundingBox().catch(() => null)
  if (box) {
    await humanMouseMove(page, randInt(200, 600), randInt(200, 400), box.x + box.width / 2, box.y + box.height / 2)
    await sleep(randInt(200, 500))
  }
  await opener.click({ timeout: 5000 }).catch(() => undefined)
  await sleep(randInt(1500, 3000))
  // Type nội dung
  const editor = page.locator('div[role="dialog"] [contenteditable="true"]').first()
  if ((await editor.count().catch(() => 0)) === 0) return { ok: true, detail: 'Không tìm thấy editor bài viết' }
  await editor.click().catch(() => undefined)
  await sleep(randInt(500, 1100))
  await humanType(page, text)
  await sleep(randInt(800, 1500))
  // Click nút Đăng
  const postBtn = page.locator(
    'div[aria-label="Đăng"], div[aria-label="Post"], '
    + '[role="button"]:has-text("Đăng"), [role="button"]:has-text("Post")'
  ).last()
  if ((await postBtn.count().catch(() => 0)) > 0) {
    await postBtn.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(2000, 4000))
  }
  return { ok: true, detail: `Đăng bài: "${text.slice(0, 40)}..."` }
}

/** Chia sẻ / Share bài viết ngẫu nhiên từ feed */
async function actionSharePost(page: Page): Promise<{ ok: boolean; detail: string }> {
  await gotoBase(page)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  await humanScroll(page, 2, 5)
  // Tìm nút Share / Chia sẻ
  const shareBtns = page.locator(
    '[aria-label="Share"], [aria-label="Chia sẻ"], '
    + 'div[role="button"]:has-text("Share"), div[role="button"]:has-text("Chia sẻ")'
  )
  const n = await shareBtns.count().catch(() => 0)
  if (n === 0) return { ok: true, detail: 'Không tìm thấy bài viết nào để chia sẻ' }
  const idx = randInt(0, Math.min(n, 10) - 1)
  const el = shareBtns.nth(idx)
  const box = await el.boundingBox().catch(() => null)
  if (box) {
    await humanMouseMove(page, randInt(100, 600), randInt(100, 400), box.x + box.width / 2, box.y + box.height / 2)
    await sleep(randInt(200, 500))
  }
  await el.click({ timeout: 5000 }).catch(() => undefined)
  await sleep(randInt(1500, 3000))
  // Click "Share now" / "Chia sẻ ngay" trong dialog
  const shareNow = page.locator(
    'div[role="button"]:has-text("Share now"), div[role="button"]:has-text("Chia sẻ ngay"), '
    + 'div[role="button"]:has-text("Share"), div[role="button"]:has-text("Chia sẻ")'
  ).last()
  if ((await shareNow.count().catch(() => 0)) > 0) {
    await shareNow.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(2000, 4000))
  }
  return { ok: true, detail: 'Đã chia sẻ bài viết' }
}

/** Đăng Story */
async function actionAddStory(page: Page): Promise<{ ok: boolean; detail: string }> {
  await gotoBase(page)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  await sleep(randInt(2000, 3000))
  // Click nút "Thêm vào Story" / "Add to Story"
  const addStory = page.locator(
    '[aria-label="Add to Story"], [aria-label="Thêm vào Story"], '
    + 'div[role="button"]:has-text("Add to Story"), div[role="button"]:has-text("Thêm vào Story")'
  ).first()
  if ((await addStory.count().catch(() => 0)) === 0) return { ok: true, detail: 'Không tìm thấy nút tạo Story' }
  await addStory.click({ timeout: 5000 }).catch(() => undefined)
  await sleep(randInt(2000, 4000))
  // Chế độ text story: click "Aa" / Text
  const textMode = page.locator(
    'div[role="button"]:has-text("Aa"), div[role="button"]:has-text("Text"), '
    + 'div[role="button"]:has-text("Chữ")'
  ).first()
  if ((await textMode.count().catch(() => 0)) > 0) {
    await textMode.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(1500, 3000))
  }
  // Type nội dung story
  const storyInput = page.locator('[contenteditable="true"]').first()
  if ((await storyInput.count().catch(() => 0)) > 0) {
    await storyInput.click().catch(() => undefined)
    await sleep(randInt(500, 1000))
    const greetings = ['Chào buổi sáng! ☀️', 'Good morning! 🌅', 'Happy day! 😊', 'Have a nice day! 🌸', 'Good vibes only ✨']
    await humanType(page, greetings[randInt(0, greetings.length - 1)])
    await sleep(randInt(1000, 2000))
  }
  // Click "Share" / "Chia sẻ" để đăng story
  const shareBtn = page.locator(
    'div[role="button"]:has-text("Share"), div[role="button"]:has-text("Chia sẻ"), '
    + 'div[role="button"]:has-text("Post"), div[role="button"]:has-text("Đăng")'
  ).last()
  if ((await shareBtn.count().catch(() => 0)) > 0) {
    await shareBtn.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(2000, 4000))
  }
  return { ok: true, detail: 'Đã đăng Story' }
}

/** Chỉnh sửa thông tin hồ sơ (đổi giới thiệu / bio) */
async function actionEditProfile(page: Page): Promise<{ ok: boolean; detail: string }> {
  if (!(await page.goto('https://www.facebook.com/me/about', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => false))) {
    return { ok: false, detail: 'Không thể vào trang hồ sơ' }
  }
  await sleep(randInt(3000, 5000))
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  // Click "Chỉnh sửa" / "Edit" bio
  const editBtn = page.locator(
    'div[role="button"]:has-text("Chỉnh sửa"), div[role="button"]:has-text("Edit"), '
    + 'div[role="button"]:has-text("Thêm thông tin"), div[role="button"]:has-text("Add info")'
  ).first()
  if ((await editBtn.count().catch(() => 0)) === 0) return { ok: true, detail: 'Không tìm thấy nút chỉnh sửa hồ sơ' }
  await editBtn.click({ timeout: 5000 }).catch(() => undefined)
  await sleep(randInt(1500, 3000))
  // Đóng dialog
  await page.keyboard.press('Escape').catch(() => undefined)
  await sleep(randInt(1000, 2000))
  return { ok: true, detail: 'Đã xem chỉnh sửa hồ sơ' }
}

// ===== HÀNH ĐỘNG MỚI — Maxcare style =====

/** Xem Facebook Watch — vào tab Video, xem ngẫu nhiên */
async function actionWatchVideo(page: Page): Promise<{ ok: boolean; detail: string }> {
  await gotoBase(page)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  // Click tab Watch/Video
  const watchBtn = page.locator('a[href*="/watch"], a[href*="/videos"], div[role="tab"]:has-text("Watch"), div[role="tab"]:has-text("Video")').first()
  if ((await watchBtn.count().catch(() => 0)) > 0) {
    await watchBtn.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(2000, 4000))
  } else {
    await page.goto('https://www.facebook.com/watch/', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => undefined)
    await sleep(randInt(2000, 4000))
  }
  // Cuộn + xem video
  let watched = 0
  for (let i = 0; i < randInt(3, 8); i++) {
    if (isStopRequested()) break
    await page.mouse.wheel(0, randInt(300, 800)).catch(() => undefined)
    await sleep(randInt(3000, 8000)) // Đọc/xem 3-8s
    // Di chuyển chuột ngẫu nhiên
    await page.mouse.move(randInt(100, 1000), randInt(100, 600)).catch(() => undefined)
    // Like video ngẫu nhiên 20%
    if (Math.random() < 0.2) {
      const likeBtn = page.locator('div[aria-label="Like"]:visible, div[aria-label="Thích"]:visible').first()
      if ((await likeBtn.count().catch(() => 0)) > 0) await likeBtn.click({ timeout: 3000 }).catch(() => undefined)
    }
    watched++
  }
  return { ok: true, detail: `Xem ${watched} video trên Watch` }
}

/** Hủy kết bạn — unfriend những acc rác/không tương tác */
async function actionUnfriend(page: Page): Promise<{ ok: boolean; detail: string }> {
  await gotoBase(page)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  await page.goto('https://www.facebook.com/me/friends', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => undefined)
  await sleep(randInt(2000, 4000))
  let unfriended = 0
  // Scroll qua danh sách bạn bè, bấm unfriend ngẫu nhiên
  for (let i = 0; i < randInt(2, 5); i++) {
    if (isStopRequested()) break
    const unfriendBtn = page.locator('div[role="button"]:has-text("Friends"), div[role="button"]:has-text("Bạn bè"), div[aria-label="Friends"]').first()
    if ((await unfriendBtn.count().catch(() => 0)) > 0) {
      await unfriendBtn.click({ timeout: 3000 }).catch(() => undefined)
      await sleep(randInt(1000, 2000))
      // Click Unfriend trong dropdown
      const confirmBtn = page.locator('div[role="menuitem"]:has-text("Unfriend"), div[role="menuitem"]:has-text("Hủy kết bạn")').first()
      if ((await confirmBtn.count().catch(() => 0)) > 0) {
        await confirmBtn.click({ timeout: 3000 }).catch(() => undefined)
        unfriended++
      }
    }
    await page.mouse.wheel(0, randInt(200, 500)).catch(() => undefined)
    await sleep(randInt(1000, 3000))
  }
  return { ok: true, detail: `Hủy ${unfriended} kết bạn` }
}

/** Nhắn tin Messenger — gửi tin nhắn hỏi thăm bạn bè */
async function actionSendMessenger(page: Page): Promise<{ ok: boolean; detail: string }> {
  await gotoBase(page)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  // Vào Messenger
  await page.goto('https://www.facebook.com/messages/', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => undefined)
  await sleep(randInt(2000, 4000))
  // Click vào conversation đầu tiên
  const conv = page.locator('div[role="row"]:has-text(""), a[href*="/messages/t/"]').first()
  if ((await conv.count().catch(() => 0)) > 0) {
    await conv.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(1500, 3000))
    // Gõ tin nhắn ngẫu nhiên
    const greetings = ['Hello!', 'Hi!', 'Chào bạn!', 'Bạn khỏe không?', 'How are you?', 'Xin chào!']
    const msg = greetings[randInt(0, greetings.length - 1)]
    const input = page.locator('div[role="textbox"][contenteditable="true"]').first()
    if ((await input.count().catch(() => 0)) > 0) {
      await input.click({ timeout: 3000 }).catch(() => undefined)
      await sleep(randInt(500, 1000))
      for (const ch of msg) {
        await page.keyboard.type(ch).catch(() => undefined)
        await sleep(randInt(30, 100))
      }
      await sleep(randInt(500, 1500))
      await page.keyboard.press('Enter').catch(() => undefined)
      await sleep(randInt(1000, 2000))
      return { ok: true, detail: `Đã gửi tin nhắn: "${msg}"` }
    }
  }
  return { ok: false, detail: 'Không tìm thấy conversation trên Messenger' }
}

/** Lướt & tương tác nhóm */
async function actionBrowseGroup(page: Page): Promise<{ ok: boolean; detail: string }> {
  await gotoBase(page)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  // Vào danh sách nhóm đã tham gia
  await page.goto('https://www.facebook.com/groups/?category=member', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => undefined)
  await sleep(randInt(2000, 4000))
  // Click vào nhóm đầu tiên
  const groupLink = page.locator('a[href*="/groups/"]').first()
  if ((await groupLink.count().catch(() => 0)) > 0) {
    await groupLink.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(2000, 4000))
    // Cuộn + like + comment
    let interactions = 0
    for (let i = 0; i < randInt(3, 8); i++) {
      if (isStopRequested()) break
      await page.mouse.wheel(0, randInt(300, 800)).catch(() => undefined)
      await sleep(randInt(2000, 5000))
      // Like bài 30%
      if (Math.random() < 0.3) {
        const likeBtn = page.locator('div[aria-label="Like"]:visible, div[aria-label="Thích"]:visible').first()
        if ((await likeBtn.count().catch(() => 0)) > 0) await likeBtn.click({ timeout: 3000 }).catch(() => undefined)
        interactions++
      }
    }
    return { ok: true, detail: `Lướt nhóm, ${interactions} tương tác` }
  }
  return { ok: false, detail: 'Không tìm thấy nhóm nào' }
}

/** Đăng bài vào nhóm */
async function actionPostInGroup(page: Page): Promise<{ ok: boolean; detail: string }> {
  await gotoBase(page)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  await page.goto('https://www.facebook.com/groups/?category=member', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => undefined)
  await sleep(randInt(2000, 4000))
  const groupLink = page.locator('a[href*="/groups/"]').first()
  if ((await groupLink.count().catch(() => 0)) > 0) {
    await groupLink.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(2000, 4000))
    // Bấm "Write something"
    const writeBtn = page.locator('div[role="button"]:has-text("Write something"), div[role="button"]:has-text("Viết gì đó"), span:has-text("Write something")').first()
    if ((await writeBtn.count().catch(() => 0)) > 0) {
      await writeBtn.click({ timeout: 5000 }).catch(() => undefined)
      await sleep(randInt(1000, 2000))
    }
    // Gõ bài viết ngắn
    const posts = ['Chào mọi người!', 'Mình vừa tham gia nhóm, mong được kết bạn!', 'Chia sẻ hay quá, cảm ơn!', 'Bài viết rất hữu ích!']
    const content = posts[randInt(0, posts.length - 1)]
    const editor = page.locator('div[role="textbox"][contenteditable="true"]').first()
    if ((await editor.count().catch(() => 0)) > 0) {
      await editor.click({ timeout: 3000 }).catch(() => undefined)
      await sleep(randInt(500, 1000))
      for (const ch of content) {
        await page.keyboard.type(ch).catch(() => undefined)
        await sleep(randInt(30, 80))
      }
      await sleep(randInt(1000, 2000))
      // Click Post
      const postBtn = page.locator('div[role="button"]:has-text("Post"), div[role="button"]:has-text("Đăng")').first()
      if ((await postBtn.count().catch(() => 0)) > 0) {
        await postBtn.click({ timeout: 5000 }).catch(() => undefined)
        await sleep(randInt(2000, 4000))
        return { ok: true, detail: `Đã đăng bài vào nhóm: "${content.slice(0, 40)}..."` }
      }
    }
  }
  return { ok: false, detail: 'Không thể đăng bài vào nhóm' }
}

/** Lướt & Đánh giá Page — like, đọc bài, đánh giá 5 sao */
async function actionRatePage(page: Page): Promise<{ ok: boolean; detail: string }> {
  await gotoBase(page)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  // Tìm page ngẫu nhiên qua search
  await page.goto('https://www.facebook.com/pages/category/all/', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => undefined)
  await sleep(randInt(2000, 4000))
  let rated = 0
  for (let i = 0; i < randInt(1, 3); i++) {
    if (isStopRequested()) break
    await page.mouse.wheel(0, randInt(200, 500)).catch(() => undefined)
    await sleep(randInt(1500, 3000))
    // Click like nếu có
    const likeBtn = page.locator('div[aria-label="Like"]:visible, div[aria-label="Thích"]:visible').first()
    if ((await likeBtn.count().catch(() => 0)) > 0) {
      await likeBtn.click({ timeout: 3000 }).catch(() => undefined)
      rated++
    }
  }
  return { ok: true, detail: `Đánh giá ${rated} Page` }
}

/** Nhắn tin cho Fanpage */
async function actionMessagePage(page: Page): Promise<{ ok: boolean; detail: string }> {
  await gotoBase(page)
  const state = await detectState(page)
  if (state !== 'live') return { ok: false, detail: STATUS_MESSAGES[state] }
  // Click nút Message trên page
  const msgBtn = page.locator('div[role="button"]:has-text("Message"), div[role="button"]:has-text("Gửi tin nhắn"), a:has-text("Message")').first()
  if ((await msgBtn.count().catch(() => 0)) > 0) {
    await msgBtn.click({ timeout: 5000 }).catch(() => undefined)
    await sleep(randInt(2000, 4000))
    const input = page.locator('div[role="textbox"][contenteditable="true"]').first()
    if ((await input.count().catch(() => 0)) > 0) {
      const msg = 'Xin chào, mình muốn tìm hiểu thêm về sản phẩm/dịch vụ của bạn!'
      await input.click({ timeout: 3000 }).catch(() => undefined)
      await sleep(randInt(500, 1000))
      for (const ch of msg) {
        await page.keyboard.type(ch).catch(() => undefined)
        await sleep(randInt(20, 60))
      }
      await sleep(randInt(800, 1500))
      await page.keyboard.press('Enter').catch(() => undefined)
      return { ok: true, detail: 'Đã gửi tin nhắn cho Fanpage' }
    }
  }
  return { ok: false, detail: 'Không tìm thấy nút Message trên Fanpage' }
}

/** Đọc báo ngoài (VnExpress, Dân Trí, Kenh14...) — tạo trust */
async function actionReadNews(page: Page): Promise<{ ok: boolean; detail: string }> {
  const sites = [
    'https://vnexpress.net/', 'https://dantri.com.vn/', 'https://kenh14.vn/',
    'https://tuoitre.vn/', 'https://thanhnien.vn/', 'https://24h.com.vn/'
  ]
  const site = sites[randInt(0, sites.length - 1)]
  await page.goto(site, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => undefined)
  await sleep(randInt(2000, 4000))
  // Cuộn đọc 2-4 bài
  let read = 0
  for (let i = 0; i < randInt(2, 4); i++) {
    if (isStopRequested()) break
    // Click vào bài báo
    const article = page.locator('article a, .title-news a, h3 a, h2 a').first()
    if ((await article.count().catch(() => 0)) > 0) {
      await article.click({ timeout: 5000 }).catch(() => undefined)
      await sleep(randInt(3000, 8000)) // Đọc 3-8s
      // Cuộn xuống đọc
      for (let j = 0; j < randInt(2, 5); j++) {
        await page.mouse.wheel(0, randInt(300, 700)).catch(() => undefined)
        await sleep(randInt(1500, 3000))
      }
      read++
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => undefined)
      await sleep(randInt(1000, 2000))
    }
  }
  return { ok: true, detail: `Đọc ${read} bài báo từ ${new URL(site).hostname}` }
}

/** e-Commerce — vào Shopee/Lazada xem sản phẩm */
async function actionBrowseShop(page: Page): Promise<{ ok: boolean; detail: string }> {
  const sites = [
    'https://shopee.vn/', 'https://www.lazada.vn/', 'https://tiki.vn/',
    'https://www.thegioididong.com/', 'https://fptshop.com.vn/'
  ]
  const site = sites[randInt(0, sites.length - 1)]
  await page.goto(site, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => undefined)
  await sleep(randInt(2000, 4000))
  let viewed = 0
  for (let i = 0; i < randInt(2, 5); i++) {
    if (isStopRequested()) break
    await page.mouse.wheel(0, randInt(300, 800)).catch(() => undefined)
    await sleep(randInt(2000, 5000))
    // Click sản phẩm ngẫu nhiên
    const product = page.locator('a[href*="/product"], a[href*="/p/"], .product-card a, .shopee-search-item-result__item a').first()
    if ((await product.count().catch(() => 0)) > 0) {
      await product.click({ timeout: 5000 }).catch(() => undefined)
      await sleep(randInt(2000, 5000))
      viewed++
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => undefined)
      await sleep(randInt(1000, 2000))
    }
  }
  return { ok: true, detail: `Xem ${viewed} sản phẩm trên ${new URL(site).hostname}` }
}

/** Xem YouTube */
async function actionWatchYouTube(page: Page): Promise<{ ok: boolean; detail: string }> {
  await page.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => undefined)
  await sleep(randInt(2000, 4000))
  let watched = 0
  for (let i = 0; i < randInt(1, 3); i++) {
    if (isStopRequested()) break
    const video = page.locator('a#video-title, ytd-rich-grid-media a, ytd-video-renderer a').first()
    if ((await video.count().catch(() => 0)) > 0) {
      await video.click({ timeout: 5000 }).catch(() => undefined)
      await sleep(randInt(5000, 15000)) // Xem 5-15s
      await page.mouse.wheel(0, randInt(200, 500)).catch(() => undefined)
      watched++
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => undefined)
      await sleep(randInt(1000, 3000))
    }
  }
  return { ok: true, detail: `Xem ${watched} video YouTube` }
}

// Map hành động → hàm thực thi
const ACTION_HANDLERS: Record<string, (page: Page, account: Account) => Promise<{ ok: boolean; detail: string }>> = {
  feedScroll: (page) => actionFeedScroll(page),
  like: (page) => actionLike(page),
  comment: (page) => actionComment(page),
  visitProfile: (page, acc) => actionVisitProfile(page, acc),
  addFriend: (page, acc) => actionAddFriend(page, acc),
  acceptFriend: (page) => actionAcceptFriend(page),
  viewNotifications: (page) => actionViewNotifications(page),
  browseMarketplace: (page) => actionBrowseMarketplace(page),
  viewStories: (page) => actionViewStories(page),
  searchFriend: (page, acc) => actionSearchFriend(page, acc),
  joinGroup: (page) => actionJoinGroup(page),
  likePage: (page) => actionLikePage(page),
  postStatus: (page) => actionPostStatus(page),
  sharePost: (page) => actionSharePost(page),
  addStory: (page) => actionAddStory(page),
  editProfile: (page) => actionEditProfile(page),
  watchVideo: (page) => actionWatchVideo(page),
  unfriend: (page) => actionUnfriend(page),
  sendMessenger: (page) => actionSendMessenger(page),
  browseGroup: (page) => actionBrowseGroup(page),
  postInGroup: (page) => actionPostInGroup(page),
  ratePage: (page) => actionRatePage(page),
  messagePage: (page) => actionMessagePage(page),
  readNews: (page) => actionReadNews(page),
  browseShop: (page) => actionBrowseShop(page),
  watchYouTube: (page) => actionWatchYouTube(page)
}

/** Hành vi tự nhiên giữa các thao tác — di chuyển chuột, cuộn nhẹ, click ngẫu nhiên
 *  để mô phỏng người dùng thật, giảm khả năng bị checkpoint. */
async function naturalPageBehavior(page: Page, account: Account): Promise<void> {
  if (page.isClosed()) return
  try {
    // 1) Di chuyển chuột ngẫu nhiên 1-3 lần
    const moves = randInt(1, 3)
    for (let i = 0; i < moves; i++) {
      if (page.isClosed()) return
      await page.mouse.move(randInt(50, 1200), randInt(50, 650), { steps: randInt(5, 15) }).catch(() => undefined)
      await sleep(randInt(200, 600))
    }
    // 2) Cuộn nhẹ 1-2 lần (như đang đọc)
    if (Math.random() < 0.6) {
      const scrolls = randInt(1, 2)
      for (let i = 0; i < scrolls; i++) {
        if (page.isClosed()) return
        await page.mouse.wheel(0, randInt(100, 400)).catch(() => undefined)
        await sleep(randInt(400, 1200))
      }
    }
    // 3) Thỉnh thoảng bấm vào vùng trống lề bên (tránh thanh điều hướng trên cùng y=50)
    if (Math.random() < 0.2) {
      await page.mouse.click(randInt(10, 40), randInt(160, 520)).catch(() => undefined)
      await sleep(randInt(300, 800))
    }
    // 4) Ctrl+Home hoặc Home để cuộn lên đầu (thỉnh thoảng — như reset view)
    if (Math.random() < 0.15) {
      await page.keyboard.press('Home').catch(() => undefined)
      await sleep(randInt(500, 1500))
    }
  } catch {
    // Bỏ qua lỗi — không block session
  }
}

/** Sleep có thể ngắt — check isStopRequested() mỗi checkInterval ms.
 *  Nếu user bấm Dừng, throw error để thoát ngay khỏi session. */
async function interruptibleSleep(ms: number, checkInterval = 2000): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (isStopRequested()) throw new Error('__STOP_REQUESTED__')
    await sleep(Math.min(checkInterval, end - Date.now()))
  }
}

/** Chạy long session: mở trình duyệt 1 lần, chạy liên tục cho đến khi user bấm Dừng. */
export async function runLongSession(opts: LongSessionOptions): Promise<LongSessionResult> {
  return withSlot(async () => {
    // ★ Stagger delay ngẫu nhiên 0-8s trước khi bắt đầu — tránh mở nhiều browser cùng lúc
    // Facebook detect pattern: nhiều acc login cùng 1 thời điểm
    const staggerDelay = Math.floor(Math.random() * 8000)
    if (staggerDelay > 1000) {
      addLog('info', `[${opts.account.name}] Long session: chờ ${Math.round(staggerDelay / 1000)}s (stagger delay)...`)
      await sleep(staggerDelay)
    }
    // Reset cờ chặn kết bạn riêng cho acc này khi bắt đầu session mới
    resetFriendRequestBlocked(opts.account.id)
    const stats = { actions: 0, likes: 0, comments: 0, scrolls: 0, profileVisits: 0, friendsAdded: 0, friendsAccepted: 0, errors: 0, durationMs: 0 }
    const sessionStart = Date.now()
    let currentAccount: Account = opts.account

    // ★ CHẾ ĐỘ 1: Hàng đợi shuffled (ưu tiên) — mỗi acc có thứ tự riêng
    const useQueue = Boolean(opts.actionQueue && opts.actionQueue.length > 0)
    const queue = useQueue ? [...opts.actionQueue!] : []
    const shuffleQueue = (): void => {
      for (let i = queue.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[queue[i], queue[j]] = [queue[j], queue[i]]
      }
    }
    let queueIndex = 0
    /** Lấy hành động tiếp theo từ queue (xáo trộn lại Fisher-Yates khi hết) */
    const pickNextFromQueue = (): string => {
      if (queue.length === 0) return ''
      if (queueIndex >= queue.length) {
        shuffleQueue()
        queueIndex = 0
        addLog('info', `[${opts.account.name}] 🔄 Queue hết — đã reshuffle để tiếp tục`)
      }
      return queue[queueIndex++]
    }

    // ★ CHẾ ĐỘ 2: Weighted random (fallback)
    const hasCustomWeights = opts.weights && Object.keys(opts.weights).length > 0
    const weights: WeightedAction[] = LONG_SESSION_ACTIONS.map(a => ({
      ...a,
      weight: hasCustomWeights ? (opts.weights![a.name] ?? 0) : a.weight
    })).filter(a => a.weight > 0)

    if (!useQueue && weights.length === 0) {
      addLog('warn', `[${opts.account.name}] Long session: không có hành động nào (weights rỗng)`)
      return { ok: false, message: 'Không có hành động nào được chọn', stats }
    }

    let ctx: BrowserContext | null = null
    try {
      addLog('info', `[${opts.account.name}] Long session: đang mở context...`)
      ctx = await openContext(currentAccount, opts.proxy)
      addLog('info', `[${opts.account.name}] Long session: context đã mở, đang tạo page...`)
      let page = await ctx.newPage()
      page.setDefaultTimeout(20000)

      const modeDesc = useQueue
        ? `queue shuffled (${queue.length} thao tác/đợt)`
        : `weighted (${weights.map(a => `${a.name}(${a.weight}%)`).join(', ')})`
      addLog('info', `[${opts.account.name}] 🟢 Long session bắt đầu — delay ×${opts.delayMultiplier ?? 1.0} — chế độ: ${modeDesc}`)

      // Đếm số lần liên tiếp action trả về status không phải 'live' (dead/checkpoint/banned)
      let consecutiveDead = 0
      const MAX_CONSECUTIVE_DEAD = 5
      let nextLongBreakAt = randInt(15, 25)

      // Chạy VÔ HẠN cho đến khi user bấm Dừng
      while (true) {
        // Check stop TRƯỚC mỗi hành động
        if (isStopRequested()) {
          addLog('info', `[${opts.account.name}] Đã nhận lệnh dừng — thoát session`)
          break
        }

        // Chọn hành động: ưu tiên queue shuffled, fallback weighted random
        const actionName = useQueue ? pickNextFromQueue() : pickWeightedAction(weights).name

        addLog('info', `[${opts.account.name}] [session #${stats.actions + 1}] ${actionName}`)

        try {
          const handler = ACTION_HANDLERS[actionName]
          if (handler) {
            const result = await handler(page, currentAccount)
            if (result.ok) {
              addLog('info', `[${opts.account.name}] ✅ ${result.detail}`)
              if (actionName === 'feedScroll' || actionName === 'like') stats.scrolls++
              if (actionName === 'like') stats.likes++
              if (actionName === 'comment') stats.comments++
              if (actionName === 'visitProfile') stats.profileVisits++
              if (actionName === 'addFriend') stats.friendsAdded++
              if (actionName === 'acceptFriend') stats.friendsAccepted++
            } else {
              addLog('warn', `[${opts.account.name}] ⚠️ ${result.detail}`)
              // Kiểm tra xem action có fail vì cookie die/checkpoint không
              const detail = (result.detail ?? '').toLowerCase()
              const isDead = /cookie.*chết|dead|login|đăng nhập|checkpoint|banned|không.*hoạt động/.test(detail)
              if (isDead) {
                consecutiveDead++
                addLog('warn', `[${opts.account.name}] Cookie có vấn đề (${consecutiveDead}/${MAX_CONSECUTIVE_DEAD})`)
              } else {
                consecutiveDead = 0 // action fail vì lý do khác → reset đếm
              }
            }
          }
          stats.actions++

          // ===== AUTO-LOGIN: cookie die liên tiếp → thử login lại (không deadlock withSlot) =====
          if (consecutiveDead >= MAX_CONSECUTIVE_DEAD) {
            addLog('info', `[${opts.account.name}] 🔄 Cookie died ${consecutiveDead} lần liên tiếp — thử login lại...`)
            try {
              const { loginWithPasswordUnlocked } = await import('./login')
              await safeCloseContext(ctx)
              ctx = null
              const loginResult = await loginWithPasswordUnlocked(currentAccount, opts.proxy, { closeAfterLogin: true })
              if (loginResult.ok) {
                addLog('success', `[${opts.account.name}] ✅ Login lại thành công — tiếp tục session`)
                const freshCookies = loginResult.cookies?.length ? loginResult.cookies : currentAccount.cookies
                currentAccount = { ...currentAccount, cookies: freshCookies }
                const cur = getAccount(opts.account.id)
                if (cur && loginResult.cookies?.length) {
                  upsertAccount({ ...cur, cookies: loginResult.cookies, status: 'live', lastCheck: Date.now(), error: undefined })
                }
                // Mở context mới với cookie MỚI
                ctx = await openContext(currentAccount, opts.proxy)
                page = await ctx.newPage()
                page.setDefaultTimeout(20000)
                consecutiveDead = 0
              } else {
                addLog('error', `[${opts.account.name}] ❌ Login lại thất bại: ${loginResult.message} — dừng session`)
                const cur = getAccount(opts.account.id)
                if (cur) {
                  upsertAccount({ ...cur, status: loginResult.status ?? 'dead', error: loginResult.message, lastCheck: Date.now() })
                }
                break
              }
            } catch (loginErr) {
              addLog('error', `[${opts.account.name}] ❌ Lỗi khi login lại: ${(loginErr instanceof Error ? loginErr.message : String(loginErr)).slice(0, 120)} — dừng session`)
              break
            }
          }
        } catch (err) {
          // Stop requested trong lúc thực thi hành động
          if (err instanceof Error && err.message === '__STOP_REQUESTED__') {
            addLog('info', `[${opts.account.name}] Đã nhận lệnh dừng — thoát session`)
            break
          }
          stats.errors++
          const msg = err instanceof Error ? err.message : String(err)
          addLog('error', `[${opts.account.name}] ❌ Lỗi ${actionName}: ${msg.slice(0, 120)}`)
          if (page.isClosed()) {
            addLog('warn', `[${opts.account.name}] Page đã đóng — thử mở lại...`)
            try {
              if (!ctx) ctx = await openContext(currentAccount, opts.proxy)
              page = await ctx.newPage()
              page.setDefaultTimeout(20000)
            } catch {
              addLog('error', `[${opts.account.name}] Không thể mở lại page — dừng session`)
              break
            }
          }
        }

        // Hành vi tự nhiên trước khi nghỉ — di chuyển chuột, cuộn nhẹ
        await naturalPageBehavior(page, currentAccount)

        // Nghỉ giữa các hành động — dùng interruptibleSleep để có thể dừng ngay
        const hour = new Date().getHours()
        const delayMult = opts.delayMultiplier ?? 1.0
        const hasScriptDelay = (opts.scriptDelayMin != null && opts.scriptDelayMax != null)
        const breakTime = Math.round(
          (hasScriptDelay
            ? randInt(opts.scriptDelayMin!, opts.scriptDelayMax!)
            : (hour >= 23 || hour < 6
              ? randInt(30000, 120000)
              : randInt(15000, 90000)
            )
          ) * delayMult
        )
        addLog('info', `[${opts.account.name}] ⏸️ Nghỉ ${Math.round(breakTime / 1000)}s (×${delayMult})`)
        try {
          await interruptibleSleep(breakTime)
        } catch {
          addLog('info', `[${opts.account.name}] Đã nhận lệnh dừng — thoát session`)
          break
        }

        // Nghỉ giải lao định kỳ: mỗi ~15-25 hành động, nghỉ 3-8 phút
        if (stats.actions >= nextLongBreakAt) {
          nextLongBreakAt = stats.actions + randInt(15, 25)
          const longBreak = Math.round(randInt(3 * 60000, 8 * 60000) * delayMult)
          addLog('info', `[${opts.account.name}] ☕ Nghỉ giải lao ${Math.round(longBreak / 60000)} phút (sau ${stats.actions} hành động, ×${delayMult})`)
          try {
            await interruptibleSleep(longBreak)
          } catch {
            addLog('info', `[${opts.account.name}] Đã nhận lệnh dừng — thoát session`)
            break
          }
        }
      }

      stats.durationMs = Date.now() - sessionStart
      const mins = Math.round(stats.durationMs / 60000)
      const msg = `Dừng session: ${stats.actions} hành động trong ${mins} phút (${stats.scrolls} scroll, ${stats.likes} like, ${stats.comments} comment, ${stats.profileVisits} profile, ${stats.friendsAdded} kết bạn, ${stats.friendsAccepted} đồng ý kết bạn, ${stats.errors} lỗi)`
      addLog('success', `[${opts.account.name}] 🏁 ${msg}`)
      return { ok: true, message: msg, stats }
    } catch (err) {
      stats.durationMs = Date.now() - sessionStart
      const msg = `Lỗi session: ${(err instanceof Error ? err.message : String(err)).slice(0, 150)}`
      addLog('error', `[${opts.account.name}] ${msg}`)
      return { ok: false, message: msg, stats }
    } finally {
      await safeCloseContext(ctx)
    }
  })
}

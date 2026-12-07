// ===== Đồng bộ thông tin tài khoản từ Facebook (tên, số bạn bè, UID, trạng thái 2FA) =====
// Dùng chung cho luồng đăng nhập (login.ts) và luồng kiểm tra live (actions.ts):
// sau khi có phiên hợp lệ, đọc thông tin thật từ Facebook rồi so với dữ liệu hệ thống và cập nhật.

import type { Page } from 'playwright-core'
import { randInt, sleep } from '../utils'
import { addLog, getAccount, upsertAccount } from '../store'
import type { Account, CookieItem } from '../types'

/** Chuẩn hóa danh sách cookie của trình duyệt về CookieItem để lưu vào hệ thống. */
export function cookiesToItems(
  cookies: Array<{ name: string; value: string; domain: string; path?: string; httpOnly?: boolean; secure?: boolean; sameSite?: string }>
): CookieItem[] {
  return cookies
    .filter((c) => {
      const d = c.domain.toLowerCase()
      return d === 'facebook.com' || d.endsWith('.facebook.com')
    })
    .map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path || '/',
      httpOnly: c.httpOnly ?? false,
      secure: c.secure ?? true,
      sameSite: c.sameSite === 'Strict' || c.sameSite === 'Lax' || c.sameSite === 'None' ? c.sameSite : 'None'
    }))
}

/** Chạy một Promise nhưng đảm bảo trả kết quả sau tối đa `ms` — tránh treo vô hạn. */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

/** Đọc trạng thái 2FA (bật/tắt) từ nội dung trang bảo mật Facebook. Trả null nếu không xác định được.
 *  Ưu tiên cụm trạng thái tường minh ("is on/off", "đang bật/tắt"); nếu không có thì mới dùng tín hiệu
 *  phụ (mã phục hồi/khóa bảo mật khi bật, lời mời thiết lập khi tắt) để tránh báo nhầm. */
function detectTwoFaState(body: string): boolean | null {
  const b = body.toLowerCase()
  const stateOn =
    /two-factor authentication is on|two factor authentication is on|xác thực hai lớp đang bật|xác thực 2 lớp đang bật|bảo mật hai lớp đang bật|xác thực hai lớp: on|two.?factor.*: on|two-step verification is on|two step verification is on|xác minh hai bước đang bật|two-step verification: on|two step verification: on/i.test(
      b
    )
  const stateOff =
    /two-factor authentication is off|two factor authentication is off|xác thực hai lớp đang tắt|xác thực 2 lớp đang tắt|bảo mật hai lớp đang tắt|xác thực hai lớp: off|two.?factor.*: off|two-step verification is off|two step verification is off|xác minh hai bước đang tắt|two-step verification: off|two step verification: off/i.test(
      b
    )
  if (stateOn !== stateOff) return stateOn
  if (stateOn && stateOff) return null // mâu thuẫn — không dám kết luận
  // Không có trạng thái tường minh → dùng tín hiệu phụ
  if (
    /recovery codes|mã phục hồi|get codes|code generator|dùng ứng dụng xác thực|security keys|khóa bảo mật|turn off two-factor|tắt xác thực hai lớp/i.test(
      b
    )
  ) {
    return true
  }
  if (
    /use two-factor authentication|turn on two-factor|set up two-factor|start setup|bắt đầu thiết lập|thiết lập xác thực hai lớp|bật xác thực hai lớp/i.test(
      b
    )
  ) {
    return false
  }
  return null
}

/** Đọc trạng thái 2FA từ Trung tâm tài khoản (Account Center). Giao diện Facebook mới đã chuyển cài đặt
 *  2FA khỏi facebook.com/settings sang accountscenter.facebook.com/password_and_security/two_factor/.
 *  Luồng xác định trạng thái:
 *   - Khi truy cập từ thiết bị mới, Facebook bắt nhập LẠI mật khẩu (đưa về facebook.com/login.php?next=...):
 *      + Nhập lại mật khẩu CÓ hỏi mã 2FA (trang two_step_verification.php) → 2FA đang BẬT.
 *      + Nhập lại mật khẩu KHÔNG hỏi mã → vào thẳng trang two_factor → 2FA đang TẮT.
 *   - Khi phiên được chấp nhận thẳng (thiết bị quen thuộc): trang two_factor hiển thị màn hình THIẾT LẬP
 *     nếu 2FA chưa bật ("Chọn tài khoản để thiết lập..." / "Chọn cách xác nhận đó là bạn" + các phương
 *     thức Ứng dụng xác thực/SMS/Khóa bảo mật + nút Tiếp tục), hoặc màn hình QUẢN LÝ nếu 2FA đang bật
 *     ("Tắt xác thực 2 yếu tố"/"mã phục hồi"/recovery codes).
 *  Cổng "thiết bị không hay dùng" có thể chặn xem chi tiết nhưng không ảnh hưởng các tín hiệu trên
 *  (chúng xảy ra trước/không cần vượt qua cổng). Không xác định được → null, không đoán bừa. */
async function detectTwoFaStatus(page: Page, account: Account): Promise<boolean | null> {
  // 1) Vào trang Account Center (URL đúng là /two_factor/ — /two_step_verification bị 404)
  await page
    .goto('https://accountscenter.facebook.com/password_and_security/two_factor/', {
      waitUntil: 'domcontentloaded',
      timeout: 20000
    })
    .catch(() => undefined)
  await sleep(randInt(2000, 3500))

  // 2) Bị đưa về form đăng nhập (nhập lại mật khẩu do thiết bị mới) → tự điền UID/email + mật khẩu
  let didReauth = false
  if (/\/login|login\.php/.test(page.url())) {
    const identifier = account.uid || account.email || ''
    const password = account.fbPassword || ''
    if (!identifier || !password) return null
    const emailInput = page.locator('#email, #m_login_email, input[name="email"], input[name="login_email"]').first()
    if (await emailInput.count()) await emailInput.fill(identifier).catch(() => undefined)
    const passInput = page.locator('#pass, #m_login_password, input[type="password"]').first()
    if (await passInput.count()) await passInput.fill(password).catch(() => undefined)
    await sleep(randInt(800, 1500))
    await page.keyboard.press('Enter').catch(() => undefined)
    await sleep(randInt(5500, 7500))
    didReauth = true
  }

  // 3) Đọc kết quả
  const url = page.url().toLowerCase()
  // Vẫn ở form đăng nhập → sai mật khẩu/tài khoản hoặc lỗi — không xác định được
  if (/\/login|login\.php/.test(page.url())) return null
  // Trang yêu cầu mã 2FA (two_step_verification.php) → 2FA ĐANG BẬT
  if (/two_step|two step/i.test(url)) return true
  // Trang two_factor của Account Center → phân loại màn hình thiết lập (TẮT) hay quản lý (BẬT)
  if (url.includes('accountscenter') && url.includes('two_factor')) {
    const state = await classifyTwoFactorScreen(page)
    if (state !== null) return state
    // Nhập lại mật khẩu mà không bị hỏi mã 2FA → chắc chắn 2FA đang TẮT
    if (didReauth) return false
    return null
  }
  // Dự phòng: quét văn bản trang (giao diện cũ còn sót) — chỉ nhận cụm trạng thái tường minh
  const body = (await page.locator('body').innerText().catch(() => '')).slice(0, 5000).toLowerCase()
  const state = detectTwoFaState(body)
  if (state !== null) return state
  return null
}

/** Phân loại trạng thái 2FA từ nội dung trang two_factor của Account Center:
 *  true = 2FA đang BẬT (màn hình quản lý: Tắt/mã phục hồi/recovery codes),
 *  false = 2FA đang TẮT (màn hình thiết lập: "Chọn tài khoản để thiết lập" / "Chọn cách xác nhận đó
 *  là bạn" + các phương thức + nút Tiếp tục). null = chưa đủ bằng chứng. */
async function classifyTwoFactorScreen(page: Page): Promise<boolean | null> {
  // Chờ SPA render xong rồi đọc nội dung trang
  await sleep(randInt(1200, 2000))
  const body = (await page.locator('body').innerText().catch(() => '')).slice(0, 9000).toLowerCase()
  // Màn hình QUẢN LÝ — 2FA đang BẬT
  const manageOn =
    /tắt xác thực 2 yếu tố|tắt xác thực hai yếu tố|turn off two[- ]factor|disable two[- ]factor|mã phục hồi|recovery codes|thay đổi phương thức|change authentication method/i.test(
      body
    )
  // Màn hình THIẾT LẬP — 2FA đang TẮT. CHỈ dùng cụm tường minh của màn hình thiết lập (tên phương thức
  // như "Ứng dụng xác thực"/"SMS" cũng xuất hiện trên màn hình quản lý → không dùng để tránh báo nhầm)
  const setupOff =
    /chọn tài khoản để thiết lập|select an account to set up|chọn cách xác nhận đó là bạn|select how you want to confirm|thiết lập tính năng xác thực 2 yếu tố|set up two[- ]factor/i.test(
      body
    )
  if (manageOn && !setupOff) return true
  if (setupOff && !manageOn) return false
  // Xuất hiện cả hai hoặc không xuất hiện cụm nào → không dám kết luận
  return null
}

/** Đếm số bạn bè từ trang hồ sơ: ưu tiên link "X người bạn / X bạn bè / X friends" trên hồ sơ,
 *  dự phòng quét toàn trang. Hỗ trợ cả định dạng dấu phân cách "1.234" (vi) lẫn "1,234" (en). */
async function detectFriendsCount(page: Page): Promise<number | null> {
  const parse = (text: string): number | null => {
    // (?! chung) để không nhầm với "X người bạn chung" (bạn chung) khi quét dự phòng toàn trang
    const m = /(\d[\d.,\s]*)\s*(?:người bạn(?! chung)|bạn bè|friends)/i.exec(text)
    if (!m) return null
    const digits = m[1].replace(/[\s.,]/g, '')
    if (!/^\d+$/.test(digits)) return null
    const n = Number(digits)
    return Number.isFinite(n) && n > 0 ? n : null
  }
  // Link "Bạn bè" ngay trên hồ sơ — đọc vài link đầu để tránh link "bạn bè" ở thanh điều hướng
  const linkTexts = await page
    .locator('a[href*="/friends"]')
    .evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()).filter(Boolean))
    .catch(() => [] as string[])
  for (const t of linkTexts.slice(0, 8)) {
    const n = parse(t)
    if (n !== null) return n
  }
  // Dự phòng: quét toàn trang (số bạn bè nằm trong phần giới thiệu của hồ sơ)
  const body = (await page.locator('body').innerText().catch(() => '')).slice(0, 20000)
  return parse(body)
}

/** Trích tên hiển thị từ nội dung trang hồ sơ. Facebook mới KHÔNG đặt og:title/h1 cho tên trên chính
 *  trang hồ sơ của mình (h1 bị header "Thông báo" của panel thông báo chiếm) — tên nằm trong văn bản,
 *  ngay trước các nút hành động hồ sơ ("Thêm vào tin"/"Chỉnh sửa trang cá nhân"/"Thêm bạn bè"...) hoặc
 *  ngay sau ô soạn trạng thái ("Chia sẻ suy nghĩ..."/"Share your thoughts..."). */
function extractProfileName(body: string): string | null {
  const lines = body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  const JUNK =
    /^(facebook|trang chủ|thông báo|home|notifications|cài đặt|settings|đăng nhập|log in|tìm kiếm|search|bạn bè|friends|tin|reels|ảnh|photos|giới thiệu|about|xem thêm|see more|tất cả|all)$/i
  // Dòng KHÔNG phải tên: rác, số bạn bè, nút bấm, link điều hướng
  // Regex riêng để dễ đọc, kết hợp bằng mã kiểm tra
  const IS_NUMBER_ONLY = /^\d[\d.,\s]*$/ // Chỉ chứa số ("1,234" / "1.234")
  const IS_FRIENDS_COUNT = /\d[\d.,\s]*(?:người bạn|bạn bè|friends|mutual|bạn chung)/i // Số + "bạn bè"
  const IS_NAV_BUTTON = /\b(?:like|comment|share|chia sẻ|bình luận|lượt thích|reel|reels|stories|tin|video|ảnh|photo|album|group|nhóm|event|sự kiện|marketplace|chợ|page|trang)\b/i
  const isName = (l: string): boolean =>
    l.length >= 2 && l.length <= 60 &&
    !JUNK.test(l) && !IS_NUMBER_ONLY.test(l) && !IS_FRIENDS_COUNT.test(l) && !IS_NAV_BUTTON.test(l)
  // Cách 1: LÙI từ nút hành động hồ sơ — lấy dòng "hợp lý" đầu tiên tìm thấy,
  // bỏ qua số bạn bè / nút / rác nằm giữa tên và nút hành động.
  // Facebook mới đặt: [Tên] → [1,234] → [người bạn] → [nút hành động]
  // Hoặc: [Tên] → [người bạn] → [nút hành động]
  const ACTION_RE = /thêm vào tin|add to story|chỉnh sửa trang cá nhân|edit profile|thêm bạn bè|add friend/i
  for (let i = 1; i < lines.length; i++) {
    if (ACTION_RE.test(lines[i])) {
      // Lùi từ nút hành động, lấy dòng hợp lệ đầu tiên (bỏ qua rác/số bạn bè)
      for (let j = i - 1; j >= 0 && j >= i - 5; j--) {
        if (isName(lines[j])) return lines[j]
      }
    }
  }
  // Cách 2: tên là dòng đầu tiên ngay sau ô soạn trạng thái
  for (let i = 0; i < lines.length; i++) {
    if (/chia sẻ suy nghĩ|share your thoughts|bạn đang nghĩ gì|what'?s on your mind/i.test(lines[i])) {
      for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
        if (isName(lines[j])) return lines[j]
      }
      break
    }
  }
  return null
}

/** Sau khi có phiên hợp lệ: đọc thông tin thật từ Facebook (tên hiển thị, số bạn bè, UID, trạng thái 2FA,
 *  email đã dùng) rồi so với dữ liệu lưu trong hệ thống — nếu khác/trống thì tự cập nhật lại.
 *  Trả về danh sách các mục đã cập nhật để người gọi báo kết quả chính xác (ví dụ thông báo "đã quét xong").
 *  Mật khẩu & key 2FA được xác nhận đúng ngầm định vì phiên đã hợp lệ (đăng nhập thành công / check live).
 *  Ném lỗi 'SESSION_DEAD' khi phiên chết giữa chừng (trang báo đăng nhập) để người gọi chuyển sang đăng nhập lại.
 *  Các lỗi khác (Facebook đổi giao diện, trang chưa kịp render...) là best-effort — bỏ qua, không làm hỏng
 *  kết quả của luồng gọi. Chỉ quét trạng thái 2FA khi hệ thống chưa biết (lần đầu) để không làm chậm hàng loạt. */
export async function syncAccountInfo(
  page: Page,
  account: Account,
  identifier?: string,
  loginById?: 'UID' | 'email'
): Promise<string[]> {
  const cur = getAccount(account.id)
  if (!cur) return []
  const updated: string[] = []
  try {
    const patch: Partial<Account> = {}
    // Email thực tế dùng để đăng nhập (khi đăng nhập bằng email) — nếu hệ thống lưu khác/trống thì cập nhật
    if (loginById === 'email' && identifier && identifier !== cur.email) {
      patch.email = identifier
      updated.push(`email → ${identifier}`)
    }
    // Vào trang hồ sơ để đọc tên hiển thị + số bạn bè + UID.
    // QUAN TRỌNG: Facebook là SPA — page.goto chỉ đổi URL, nội dung hồ sơ render SAU. Trước đây đọc
    // ngay sau goto khiến hồ sơ chưa tải: tiêu đề chỉ là "Facebook", h1 rơi vào header "Thông báo" của
    // panel thông báo → ghi nhầm tên. Phải chờ URL rời trang chủ + tên hồ sơ render xong mới đọc.
    const profileUrl = account.uid
      ? `https://www.facebook.com/profile.php?id=${encodeURIComponent(account.uid)}`
      : 'https://www.facebook.com/me'
    await page.goto(profileUrl, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => undefined)
    // Chờ URL chuyển tới trang hồ sơ (profile.php?id=... hoặc /people/<ten>/...) — rời khỏi trang chủ
    await page
      .waitForURL((u) => u.href.includes('profile') || u.href.includes('people/'), { timeout: 20000 })
      .catch(() => undefined)
    // Chờ hồ sơ render ra tên: tiêu đề "Tên | Facebook", meta og:title, hoặc h1 trong phần chính.
    // Truy cập DOM qua cast globalThis để tránh phụ thuộc type DOM (tsconfig node không có lib dom)
    await page
      .waitForFunction(
        () => {
          const doc = (globalThis as unknown as {
            document: {
              title: string
              querySelector: (sel: string) => { getAttribute: (n: string) => string | null; textContent?: string | null } | null
            }
          }).document
          const t = doc.title
          const og = (doc.querySelector('meta[property="og:title"]')?.getAttribute('content') ?? '').trim()
          const mainH1 = (doc.querySelector('[role="main"] h1')?.textContent ?? '').trim()
          return (
            t.includes('| Facebook') ||
            og.length > 1 ||
            (mainH1.length > 1 && !/^(thông báo|trang chủ|home)$/i.test(mainH1))
          )
        },
        { timeout: 20000 }
      )
      .catch(() => undefined)
    // Phiên chết giữa chừng: hồ sơ chuyển về màn hình đăng nhập → báo để người gọi đăng nhập lại
    const wallText = (await page.locator('body').innerText().catch(() => '')).slice(0, 4000).toLowerCase()
    if (/log in to facebook|log into facebook|đăng nhập facebook|create new account|tạo tài khoản mới/.test(wallText)) {
      throw new Error('SESSION_DEAD')
    }
    await sleep(randInt(1500, 2500))
    // UID thật từ URL hồ sơ — cập nhật nếu hệ thống đang trống (đăng nhập bằng email vẫn lấy được UID)
    const uidMatch = /profile\.php\?id=(\d+)/.exec(page.url())
    if (uidMatch && uidMatch[1] && uidMatch[1] !== cur.uid) {
      patch.uid = uidMatch[1]
      updated.push(`UID → ${uidMatch[1]}`)
    }
    // Tên hiển thị thật — ưu tiên meta og:title (trang hồ sơ công khai / người khác có og:title), rồi
    // tiêu đề "Tên | Facebook". Facebook mới không đặt og:title/h1 cho hồ sơ của chính mình (h1 là
    // header "Thông báo" của panel) → dự phòng trích tên từ nội dung trang (extractProfileName).
    let name = ''
    const ogTitle = (await page.locator('meta[property="og:title"]').getAttribute('content').catch(() => '')) ?? ''
    if (ogTitle.trim()) name = ogTitle.trim()
    if (!name || name.length > 80 || /^(facebook|log in|đăng nhập)/i.test(name)) {
      const title = (await page.title().catch(() => '')).trim()
      const titleMatch = /^(.+?)\s*\|\s*Facebook$/i.exec(title)
      if (titleMatch) name = titleMatch[1].trim()
    }
    // Chỉ trích tên từ nội dung trang khi THỰC SỰ đang ở trang hồ sơ — nếu navigation bị kẹt
    // (cả 2 bước chờ đều timeout) mà vẫn quét body trang chủ sẽ ghi nhầm tên ("Video trực tiếp"...)
    const onProfile = page.url().includes('profile') || page.url().includes('people/')
    if (onProfile && (!name || name.length > 80 || /^(facebook|log in|đăng nhập facebook|trang chủ|thông báo)$/i.test(name))) {
      const body = (await page.locator('body').innerText().catch(() => '')).slice(0, 15000)
      const fromBody = extractProfileName(body)
      if (fromBody) name = fromBody
    }
    if (name && name !== cur.fbName) {
      patch.fbName = name
      updated.push(`tên → ${name}`)
    }
    // Số bạn bè: "1.234 người bạn" / "1,234 friends". Chờ link "Bạn bè" trên hồ sơ render xong rồi
    // mới đếm — hồ sơ chưa tải thì chưa có link, đọc sớm sẽ bỏ lỡ số bạn bè (chờ ngắn vì acc không
    // có phần bạn bè vẫn sẽ timeout hết — detectFriendsCount đã có bước quét toàn trang dự phòng)
    if (onProfile) {
      await page.waitForSelector('a[href*="/friends"]', { timeout: 4000 }).catch(() => undefined)
      const friends = await detectFriendsCount(page)
      if (friends !== null && friends !== cur.friends) {
        patch.friends = friends
        updated.push(`bạn bè → ${friends.toLocaleString('vi-VN')}`)
      }
    }
    // Trạng thái 2FA (bật/tắt) từ trang bảo mật — key 2FA không đọc lại được, nhưng trạng thái thì được.
    // Chỉ quét khi hệ thống chưa biết trạng thái (lần đầu của acc); quét treo quá 20s thì bỏ qua.
    let twoFaScanned = false
    if (cur.twoFaEnabled === undefined) {
      twoFaScanned = true
      const twoFaState = await withTimeout(detectTwoFaStatus(page, account), 50000, 'Quét trạng thái 2FA quá lâu').catch(
        () => null
      )
      if (twoFaState !== null && twoFaState !== cur.twoFaEnabled) {
        patch.twoFaEnabled = twoFaState
        updated.push(`2FA → ${twoFaState ? 'bật' : 'tắt'}`)
      }
    }
    if (Object.keys(patch).length > 0) {
      upsertAccount({ ...cur, ...patch })
      addLog('info', `[${account.name}] Đã cập nhật thông tin từ Facebook: ${updated.join(', ')}`)
    }
    // Sau khi rời sang trang bảo mật để quét 2FA, đưa trang về hồ sơ — cửa sổ đang giữ mở
    // (luồng đăng nhập lại khi quét) hiển thị đúng trang hồ sơ thay vì trang cài đặt bảo mật
    if (twoFaScanned) {
      await page.goto(profileUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => undefined)
    }
    return updated
  } catch (err) {
    // Lỗi phiên chết phải lan truyền để người gọi (quét thông tin) chuyển sang đăng nhập lại
    if (err instanceof Error && err.message === 'SESSION_DEAD') throw err
    // Các lỗi khác: bỏ qua — trả về những gì đã cập nhật được trước khi gặp lỗi
    return updated
  }
}

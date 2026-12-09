// ===== Đăng nhập tự động bằng mật khẩu + 2FA (TOTP) để lấy cookie phiên =====

import { app } from 'electron'
import { createHmac } from 'node:crypto'
import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { APIRequestContext, BrowserContext, Locator, Page } from 'playwright-core'
import { request as playwrightRequest } from 'playwright-core'
import {
  getOpenContextAccountIds,
  isCurrentBrowserHeadless,
  isStopRequested,
  openContext,
  registerOpenContext,
  withSlot
} from './browser'
import { detectCheckpointType, detectState } from './actions'
import { ensureCamoufoxReady, getCamoufoxStatus, runCamoufoxSession } from './camoufoxAdapter'
import { extractCookieViaExtension, importCookieViaExtension } from './cookieExtension'
import { cookiesToItems, syncAccountInfo, withTimeout } from './profile'
import { pickEngineForAccount } from './profileStore'
import { randInt, sleep } from '../utils'
import { addLog, getAccount, getSettings, upsertAccount } from '../store'
import type { Account, AccountStatus, CheckpointType, CookieItem, ProxyInfo } from '../types'

/** Tự động lưu cookie (+ token nếu có) mới nhất vào store ngay khi đăng nhập thành công. */
function persistFreshLoginCookies(accountId: string, cookies: CookieItem[], token?: string): void {
  if (!cookies.length) return
  const cur = getAccount(accountId)
  if (!cur) return
  const cUser = cookies.find((c) => c.name.toLowerCase() === 'c_user')?.value
  upsertAccount({
    ...cur,
    cookies,
    ...(token ? { token } : {}),
    uid: cur.uid || cUser || '',
    status: 'live',
    checkpointType: null,
    lastCheck: Date.now(),
    error: undefined
  })
}

// Giới hạn tối đa cho toàn bộ phiên đăng nhập — đảm bảo nút "Đăng nhập" luôn có kết quả, không xoay mãi
const LOGIN_TIMEOUT_MS = 240_000
// Thời gian chờ tối đa khi đóng context (ctx.close() đôi khi treo trên Windows)
const CLOSE_TIMEOUT_MS = 8_000
// Ô nhập mã 2FA trên các trang Facebook — hỗ trợ cả giao diện cũ (#approvals_code) lẫn giao diện mới
// (autocomplete="one-time-code", name chứa "code", placeholder "Mã...")
const TWOFA_INPUT_SELECTOR =
  '#approvals_code, input[name="approvals_code"], input[name="code"], input[name="two_factor_code"], input[name="mfa_code"], ' +
  'input[autocomplete="one-time-code"]:visible:enabled, #m_login_two_step_code, ' +
  'input[name*="code" i]:visible:enabled:not([type="hidden"]):not([type="password"]), ' +
  'input[placeholder*="code" i]:visible:enabled, input[placeholder*="mã" i]:visible:enabled'
// Nút submit trên trang xác minh 2FA / remember-browser
const TWOFA_SUBMIT_SELECTOR =
  '#checkpointSubmitButton, input[type="submit"], button[type="submit"], ' +
  'button:has-text("Continue"), button:has-text("Tiếp tục"), ' +
  'div[role="button"][aria-label="Continue"], div[role="button"][aria-label="Tiếp tục"], ' +
  'div[role="button"]:has-text("Continue"), div[role="button"]:has-text("Tiếp tục")'
// Thông báo Facebook khi sai mật khẩu hoặc sai tài khoản (kể cả từ chối đăng nhập bằng UID dạng số)
const WRONG_CREDENTIALS_RE =
  /wrong password|sai mật khẩu|incorrect password|không đúng mật khẩu|the password you entered is incorrect|doesn't match any account|không tìm thấy tài khoản|no account found|không tồn tại/i
// Trang yêu cầu DUYỆT đăng nhập từ thiết bị khác — "Check your notifications on another device" /
// "Waiting for approval". Thay vì chờ duyệt thủ công, app tự bấm "Try another way" để chuyển sang nhập mã 2FA.
const APPROVAL_PAGE_RE =
  /check your notifications on another device|waiting for approval|approve the login|we sent a notification to your|kiểm tra thông báo trên thiết bị|đang chờ xác nhận đăng nhập|chờ phê duyệt đăng nhập/i
// Link "thử cách khác" trên trang duyệt đăng nhập (mở menu chọn cách xác minh khác)
const APPROVAL_ALT_SELECTOR =
  'a[role="link"]:has-text("Try another way"), a:has-text("Try another way"), ' +
  'a[role="link"]:has-text("Use a different method"), a:has-text("Use a different method"), ' +
  'a[role="link"]:has-text("Dùng cách khác"), a:has-text("Dùng cách khác"), ' +
  'a[role="link"]:has-text("Thử cách khác"), a:has-text("Thử cách khác"), ' +
  'div[role="button"]:has-text("Try another way"), div[role="button"]:has-text("Dùng cách khác"), ' +
  'div[role="button"]:has-text("Thử cách khác")'
// Lựa chọn "dùng mã bảo mật" trong menu cách xác minh (dẫn tới ô nhập mã 2FA)
const APPROVAL_CODE_OPTION_SELECTOR =
  'a[role="link"]:has-text("Use a security code"), a:has-text("Use a security code"), ' +
  'a[role="link"]:has-text("Use code"), a:has-text("Use code"), ' +
  'a[role="link"]:has-text("Enter a code"), a:has-text("Enter a code"), ' +
  'a[role="link"]:has-text("Mã bảo mật"), a:has-text("Mã bảo mật"), ' +
  'a[role="link"]:has-text("Nhập mã"), a:has-text("Nhập mã"), ' +
  'div[role="button"]:has-text("Use a security code"), div[role="button"]:has-text("Mã bảo mật"), ' +
  'div[role="button"]:has-text("Nhập mã")'
// Nút submit trên các trang đăng nhập Facebook.
// QUAN TRỌNG: DOM hiện tại của facebook.com/login — nút "Log in" là <div role="button" aria-label="Log in">
// (không phải <button>, và chữ nằm trong aria-label nên :has-text() không khớp).
// div[role=button] dùng cả cho "Log in" lẫn "Continue/Tiếp tục" (luồng 2 bước mobile web).
const LOGIN_SUBMIT_SELECTOR =
  '#login_password_step_element, #loginbutton, button[name="login"], input[type="submit"], button[type="submit"], ' +
  'button:has-text("Log in"), button:has-text("Đăng nhập"), button:has-text("Continue"), button:has-text("Tiếp tục"), ' +
  'div[role="button"][aria-label="Log in"], div[role="button"][aria-label="Đăng nhập"], ' +
  'div[role="button"][aria-label="Continue"], div[role="button"][aria-label="Tiếp tục"], ' +
  'div[role="button"]:has-text("Continue"), div[role="button"]:has-text("Tiếp tục")'

// ---------- TOTP (mã 2FA) ----------

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[=\s]/g, '')
  let bits = 0
  let value = 0
  const output: number[] = []
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch)
    if (idx === -1) continue
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(output)
}

/** Tạo mã 2FA 6 chữ số (TOTP, chuẩn RFC 6238) từ key dạng base32. */
export function generateTotp(secret: string, digits = 6, timeStepSeconds = 30): string {
  const key = base32Decode(secret)
  if (key.length === 0) {
    throw new Error('Key 2FA không hợp lệ (không phải chuỗi Base32)')
  }
  const counter = Math.floor(Date.now() / 1000 / timeStepSeconds)
  const counterBuf = Buffer.alloc(8)
  counterBuf.writeBigUInt64BE(BigInt(counter))
  const digest = createHmac('sha1', key).update(counterBuf).digest()
  const offset = digest[digest.length - 1] & 0x0f
  const code =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff)
  const truncated = code % 10 ** digits
  return truncated.toString().padStart(digits, '0')
}

// ---------- Lấy mã 2FA từ dịch vụ ngoài (2fa.live / URL tùy chỉnh) ----------

const TWOFA_LIVE_TIMEOUT_MS = 15_000
// 2fa.live chỉ là một trường hợp đặc biệt của URL mẫu — placeholder {secret} thay bằng key 2FA của acc
const TWOFA_LIVE_URL = 'https://2fa.live/totp/{secret}'

/** Đọc chuỗi 6 số từ một giá trị (string hoặc number). */
function asSixDigit(value: unknown): string | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 999_999) {
    return String(value).padStart(6, '0')
  }
  if (typeof value === 'string') {
    const t = value.trim()
    if (/^\d{6}$/.test(t)) return t
  }
  return null
}

/** Lấy giá trị theo đường dẫn chấm, ví dụ "data.code". */
function getByPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj
  for (const part of path.split('.').map((s) => s.trim()).filter(Boolean)) {
    if (cur && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, part)) {
      cur = (cur as Record<string, unknown>)[part]
    } else {
      return undefined
    }
  }
  return cur
}

/** Tự dò tìm mã 6 số trong JSON trả về: ưu tiên khóa quen thuộc (token/code/otp...) ở mọi độ sâu, giá trị 6 số bất kỳ chỉ là phương án cuối. */
function findCodeInBody(body: unknown): string | null {
  let hinted: string | null = null
  let any: string | null = null
  const walk = (node: unknown, depth: number): void => {
    if (hinted || depth > 8) return
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1)
      return
    }
    if (node && typeof node === 'object') {
      const entries = Object.entries(node as Record<string, unknown>)
      // ưu tiên khóa có tên gợi ý mã xác minh tại mức này
      for (const [k, v] of entries) {
        if (/code|token|otp|two.?fa|mfa|auth|verify/i.test(k)) {
          const hit = asSixDigit(v)
          if (hit) {
            hinted = hit
            return
          }
        }
      }
      // đào sâu vào các giá trị con
      for (const v of entries.map(([, val]) => val)) walk(v, depth + 1)
      return
    }
    // phương án cuối: bất kỳ giá trị 6 số nào ở mức lá
    if (!any) any = asSixDigit(node)
  }
  walk(body, 0)
  return hinted ?? any
}

/** Lấy mã 2FA từ dịch vụ ngoài theo URL mẫu. Dùng playwrightRequest (có proxy) thay vì fetch().
 *  Trả về mã 6 số hoặc null nếu thất bại. */
export async function fetchTwoFaCode(
  account: Account,
  urlTemplate: string,
  apiKey: string,
  codePath: string,
  proxy?: ProxyInfo | null
): Promise<string | null> {
  const url = urlTemplate
    .replace(/\{uid\}/g, encodeURIComponent(account.uid ?? ''))
    .replace(/\{key\}/g, encodeURIComponent(apiKey ?? ''))
    .replace(/\{secret\}/g, encodeURIComponent(account.twoFaSecret ?? ''))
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
      timeout: TWOFA_LIVE_TIMEOUT_MS,
      maxRedirects: 5
    })
    const resp = await reqCtx.get(url, { timeout: TWOFA_LIVE_TIMEOUT_MS })
    if (!resp.ok()) return null
    const text = await resp.text()
    let body: unknown = text
    try {
      body = JSON.parse(text)
    } catch {
      // không phải JSON — giữ nguyên chuỗi thô
    }
    // 1) theo đường dẫn đã cấu hình trong Cài đặt
    if (codePath.trim()) {
      const hit = asSixDigit(getByPath(body, codePath))
      if (hit) return hit
    }
    // 2) tự dò trong JSON
    const found = findCodeInBody(body)
    if (found) return found
    // 3) chuỗi thô chứa mã 6 số
    const raw = typeof body === 'string' ? body : text
    const m = /\b\d{6}\b/.exec(raw)
    return m ? m[0] : null
  } catch {
    return null
  } finally {
    await reqCtx?.dispose().catch(() => undefined)
  }
}

/** Lấy mã 2FA cho acc theo cài đặt nguồn mã (TOTP trên máy / 2fa.live / URL tùy chỉnh). */
async function getTwoFaCode(account: Account, proxy?: ProxyInfo | null): Promise<{ code?: string; message?: string }> {
  const settings = getSettings()

  // Các chế độ dịch vụ ngoài (2fa.live hoặc API riêng)
  if (settings.twoFaMode === 'twofaLive' || settings.twoFaMode === 'custom') {
    const urlTemplate = settings.twoFaMode === 'twofaLive' ? TWOFA_LIVE_URL : settings.twoFaApiUrl.trim()
    if (settings.twoFaMode === 'twofaLive' && !account.twoFaSecret) {
      return { message: 'Facebook yêu cầu mã 2FA nhưng acc chưa có key 2FA (cột "Key 2FA")' }
    }
    if (!urlTemplate) {
      return { message: 'Cài đặt thiếu URL dịch vụ 2FA — vào trang Cài đặt để cấu hình' }
    }
    addLog('info', `[${account.name}] Đang lấy mã 2FA từ dịch vụ ngoài...`)
    const code = await fetchTwoFaCode(account, urlTemplate, settings.twoFaApiKey, settings.twoFaCodePath, proxy)
    if (code) return { code }
    return {
      message:
        settings.twoFaMode === 'twofaLive'
          ? 'Không lấy được mã từ 2fa.live — kiểm tra key 2FA của acc và kết nối mạng'
          : 'Không lấy được mã từ dịch vụ 2FA — kiểm tra URL, API key và định dạng JSON trả về'
    }
  }

  // Chế độ sinh TOTP ngay trên máy
  if (!account.twoFaSecret) {
    return { message: 'Facebook yêu cầu mã 2FA nhưng acc chưa có key 2FA (cột "Key 2FA")' }
  }
  return { code: generateTotp(account.twoFaSecret) }
}

/**
 * Tìm ô nhập mã 2FA trên trang. Ưu tiên selector cụ thể (giao diện cũ của Facebook); nếu không khớp
 * thì dò input text đang hiển thị trên trang xác minh — giao diện mới dùng ô nhập mã KHÔNG có
 * name/placeholder (id ngẫu nhiên, vd "_r_3_"), và là input text duy nhất trên trang.
 */
export async function findTwoFaInput(page: Page): Promise<Locator | null> {
  const specific = page.locator(TWOFA_INPUT_SELECTOR).first()
  if (await specific.count().catch(() => 0)) return specific
  // Chỉ dò fallback khi đang ở trang xác minh 2 bước / checkpoint — tránh điền nhầm ô khác ở trang khác
  const url = page.url().toLowerCase()
  if (!url.includes('two_step') && !url.includes('checkpoint')) return null
  // Loại ô đang bị disabled — sau khi submit mã, Facebook khóa ô nhập trong lúc trang chuyển tiếp
  const candidates = page.locator('input:visible:enabled[type="text"], input:visible:enabled:not([type])')
  const n = await candidates.count().catch(() => 0)
  if (n === 0) return null
  // Ưu tiên ô có autocomplete="one-time-code" hoặc maxLength 6–8
  for (let i = 0; i < n; i++) {
    const el = candidates.nth(i)
    const hit = await el
      .evaluate((e) => {
        const input = e as unknown as { maxLength?: number; autocomplete?: string; type?: string }
        if ((input.autocomplete ?? '').toLowerCase() === 'one-time-code') return true
        const max = input.maxLength ?? -1
        if (max >= 6 && max <= 8) return true
        return false
      })
      .catch(() => false)
    if (hit) return el
  }
  // Ô text đầu tiên trên trang xác minh (giao diện mới: chỉ có đúng 1 ô text — chính là ô mã)
  return candidates.first()
}

/**
 * Bấm nút submit một cách chắc chắn. Giao diện mới của Facebook để nút ngoài vùng nhìn thấy nên click
 * chuột của Playwright thất bại ("element is outside of the viewport") → dùng JS click trực tiếp trên
 * element, và nhấn Enter dự phòng nếu trang chưa chuyển sau đó.
 */
export async function robustSubmit(page: Page, locator: Locator): Promise<void> {
  const urlBefore = page.url()
  if (await locator.count()) {
    await locator.evaluate((el) => (el as { click: () => void }).click()).catch(() => undefined)
  }
  await sleep(randInt(1200, 2000))
  if (page.url() === urlBefore) {
    await page.keyboard.press('Enter').catch(() => undefined)
  }
}

/** Nếu trang đang hỏi mã 2FA thì lấy mã (TOTP/dịch vụ ngoài), điền và bấm submit. */
async function trySubmitTwoFa(page: Page, account: Account, proxy?: ProxyInfo | null): Promise<{ submitted: boolean; error: string | null }> {
  const codeInput = await findTwoFaInput(page)
  if (!codeInput) return { submitted: false, error: null }
  const got = await getTwoFaCode(account, proxy)
  if (!got.code) return { submitted: true, error: got.message ?? 'Không lấy được mã 2FA' }
  addLog('info', `[${account.name}] Đang xác minh 2FA...`)
  await codeInput.fill(got.code)
  await sleep(randInt(600, 1400))
  await robustSubmit(page, page.locator(TWOFA_SUBMIT_SELECTOR).first())
  await sleep(randInt(4000, 6000))
  return { submitted: true, error: null }
}

/**
 * Trang "Check your notifications on another device / Waiting for approval" — Facebook mới yêu cầu
 * duyệt đăng nhập từ thiết bị khác. App tự bấm "Try another way" rồi chọn "Use a security code"
 * để chuyển sang nhập mã 2FA (thay vì chờ người dùng duyệt thủ công). Trả về true nếu đã bấm gì đó.
 */
async function bypassApprovalPage(page: Page): Promise<boolean> {
  try {
    const body = (await page.locator('body').innerText().catch(() => '')).slice(0, 4000)
    if (!APPROVAL_PAGE_RE.test(body)) return false
    // Chỉ trả về true khi thực sự bấm được thứ gì đó — để vòng lặp gọi lại khi trang chưa kịp
    // dựng link (SPA còn đang tải) thay vì tưởng đã bấm qua mà bỏ qua luôn.
    let didClick = false
    // Bấm link "Try another way" (nếu menu cách khác đã mở thì link này có thể không còn — bỏ qua)
    const alt = page.locator(APPROVAL_ALT_SELECTOR).first()
    if (await alt.count()) {
      addLog('info', 'Trang yêu cầu duyệt đăng nhập từ thiết bị khác — tự bấm "Try another way" để chuyển sang mã 2FA')
      await alt.evaluate((el) => (el as { click: () => void }).click()).catch(() => undefined)
      didClick = true
      await sleep(randInt(2000, 3500))
    }
    // Menu mở ra → chọn "Use a security code" để vào trang nhập mã
    const codeOption = page.locator(APPROVAL_CODE_OPTION_SELECTOR).first()
    if (await codeOption.count()) {
      addLog('info', 'Đã chọn "Use a security code" — chờ trang nhập mã 2FA')
      await codeOption.evaluate((el) => (el as { click: () => void }).click()).catch(() => undefined)
      didClick = true
      await sleep(randInt(2500, 4000))
    }
    return didClick
  } catch {
    return false
  }
}

// ---------- Kết quả đăng nhập ----------

export interface LoginResult {
  ok: boolean
  message: string
  cookies?: CookieItem[]
  status?: AccountStatus
  checkpointType?: CheckpointType | null
}

/** Nếu context còn cookie phiên (c_user + xs) thì thu về — dùng khi login gặp lỗi ở cuối phiên. */
async function tryRecoverSessionCookies(ctx: BrowserContext): Promise<CookieItem[] | null> {
  try {
    const items = cookiesToItems(await ctx.cookies())
    const cUser = items.find((c) => c.name === 'c_user')
    const xs = items.find((c) => c.name === 'xs')
    return cUser && xs ? items : null
  } catch {
    return null
  }
}

// ---------- Tiện ích an toàn ----------

/** Đóng context nhưng không bao giờ chờ quá CLOSE_TIMEOUT_MS (đôi khi treo trên Windows). */
async function safeClose(ctx: BrowserContext | null): Promise<void> {
  if (!ctx) return
  await Promise.race([ctx.close(), sleep(CLOSE_TIMEOUT_MS)]).catch(() => undefined)
}

/** Gợi ý thêm khi đang chạy chế độ ẩn — Facebook hay chặn đăng nhập headless. */
function headlessHint(): string {
  const settings = getSettings()
  // Đã bật "Chờ xác minh thủ công" thì trình duyệt luôn hiện cửa sổ — không nhắc gợi ý chế độ ẩn nữa
  if (settings.manualCaptcha) return ''
  return settings.headless ? ' Đang chạy chế độ ẩn — nếu bị chặn, hãy tắt "Chạy ẩn" trong Cài đặt rồi thử lại.' : ''
}

/** Điền tài khoản (UID hoặc email) + mật khẩu và bấm nút đăng nhập. Ghi log chi tiết từng bước để dễ chẩn đoán. */
async function fillLoginForm(
  page: Page,
  identifier: string,
  password: string,
  accountName: string,
  loginById: 'UID' | 'email'
): Promise<boolean> {
  let didSomething = false
  // Đăng nhập tối đa 4 bước (email -> mật khẩu -> Continue as... -> xong).
  // Giới hạn nhỏ để tránh bấm lại nhiều lần trên trang sai mật khẩu (dễ bị khóa acc).
  for (let step = 0; step < 4; step++) {
    const emailInput = page.locator('#m_login_email, #email, input[name="email"], input[name="login_email"]').first()
    const passInput = page.locator('#m_login_password, #pass, input[name="pass"]').first()
    // Nút submit — Facebook có thể dùng button thật hoặc div[role=button], và nhãn thay đổi theo ngôn ngữ
    const submit = page.locator(LOGIN_SUBMIT_SELECTOR).first()

    const emailCount = await emailInput.count()
    const passCount = await passInput.count()
    const submitCount = await submit.count()
    addLog('info', `[${accountName}] Bước ${step + 1}/4: ô tài khoản=${emailCount}, ô mật khẩu=${passCount}, nút đăng nhập=${submitCount} (URL: ${page.url()})`)

    if (emailCount === 0 && passCount === 0 && submitCount === 0) {
      addLog('warn', `[${accountName}] Không tìm thấy form đăng nhập ở bước ${step + 1}`)
      break
    }

    const selectAllKey = process.platform === 'darwin' ? 'Meta+a' : 'Control+a'
    if (emailCount) {
      // Human-like: click vào ô trước, xóa nội dung cũ rồi gõ từng ký tự
      await emailInput.click({ timeout: 3000 }).catch(() => undefined)
      await sleep(randInt(200, 500))
      await page.keyboard.press(selectAllKey).catch(() => undefined)
      await sleep(randInt(50, 150))
      await page.keyboard.press('Backspace').catch(() => undefined)
      await sleep(randInt(100, 300))
      for (const ch of identifier) {
        await page.keyboard.type(ch).catch(() => undefined)
        await sleep(randInt(35, 140))
      }
      addLog('info', `[${accountName}] Đã điền ${loginById} vào ô tài khoản (human typing)`)
      didSomething = true
    }
    if (passCount) {
      if (emailCount) await sleep(randInt(400, 1200))
      await passInput.click({ timeout: 3000 }).catch(() => undefined)
      await sleep(randInt(150, 400))
      // Xóa mật khẩu cũ trước khi gõ lại ở các bước retry để tránh gõ nối tiếp thành sai pass
      await page.keyboard.press(selectAllKey).catch(() => undefined)
      await sleep(randInt(50, 120))
      await page.keyboard.press('Backspace').catch(() => undefined)
      await sleep(randInt(80, 200))
      for (const ch of password) {
        await page.keyboard.type(ch).catch(() => undefined)
        await sleep(randInt(25, 110))
      }
      addLog('info', `[${accountName}] Đã điền mật khẩu (human typing)`)
      didSomething = true
    }
    if (emailCount || passCount) await sleep(randInt(600, 1800))

    // Bấm nút đăng nhập: chờ nút hết disabled (Facebook thường disable tới khi điền đủ) rồi mới bấm.
    // Nếu không tìm thấy nút thì nhấn Enter để submit form.
    if (submitCount) {
      const btnDesc = await submit
        .evaluate((el) => `${el.tagName} ${(el.textContent ?? '').trim().slice(0, 40) || (el.getAttribute('aria-label') ?? '')}`)
        .catch(() => '?')
      addLog('info', `[${accountName}] Tìm thấy nút đăng nhập: ${btnDesc} — chờ nút sẵn sàng rồi bấm`)
      for (let attempt = 0; attempt < 3; attempt++) {
        if (await submit.isEnabled().catch(() => true)) break
        await sleep(randInt(500, 1000))
      }
      await submit.click({ timeout: 5000 }).catch(() => undefined)
      // Giao diện React mới hay có lớp phủ (cookie banner...) chặn click chuột → Playwright click
      // sẽ fail âm thầm. Nếu sau click mà URL vẫn còn /login, form vẫn còn hiện, và trang chưa
      // báo sai mật khẩu thì dispatch click trực tiếp qua JS — không bấm khi đã sang trang khác
      // hoặc khi Facebook đã báo lỗi (tránh bấm lại sai mật khẩu → dễ bị khóa acc)
      await sleep(randInt(1500, 2500))
      if (page.url().toLowerCase().includes('login') && (await submit.count())) {
        const formStillVisible =
          (await emailInput.isVisible().catch(() => false)) || (await passInput.isVisible().catch(() => false))
        const bodyText = (await page.locator('body').innerText().catch(() => '')).slice(0, 3000)
        if (formStillVisible && !WRONG_CREDENTIALS_RE.test(bodyText.toLowerCase())) {
          await submit.evaluate((el) => (el as { click: () => void }).click()).catch(() => undefined)
        }
      }
      addLog('info', `[${accountName}] Đã bấm nút đăng nhập`)
      didSomething = true
    } else if (emailCount || passCount) {
      addLog('info', `[${accountName}] Không tìm thấy nút đăng nhập — nhấn Enter để submit`)
      await page.keyboard.press('Enter').catch(() => undefined)
    }

    await sleep(randInt(4000, 7000))

    // Dừng sớm nếu trang báo sai mật khẩu / sai tài khoản — không bấm lại lần nữa
    const body = (await page.locator('body').innerText().catch(() => '')).slice(0, 3000).toLowerCase()
    if (WRONG_CREDENTIALS_RE.test(body)) {
      addLog('warn', `[${accountName}] Trang báo sai tài khoản/mật khẩu — dừng bấm lại`)
      break
    }
  }
  return didSomething
}

/** Mở một trang đăng nhập và đợi form hiện ra. */
async function gotoLoginPage(page: Page, url: string, timeoutMs: number): Promise<void> {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => undefined)
  await page
    .locator('#m_login_email, #email, input[name="email"], input[name="login_email"], input[name="pass"]')
    .first()
    .waitFor({ state: 'visible', timeout: timeoutMs })
    .catch(() => undefined)
  await sleep(randInt(1500, 3000))
}

/** Giữ tối đa 200 ảnh chụp gần nhất, xóa ảnh cũ hơn để tránh thư mục phình to khi chạy hàng loạt. */
function cleanupOldScreenshots(dir: string): void {
  try {
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.png'))
      .map((f) => join(dir, f))
    if (files.length <= 200) return
    files
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
      .slice(200)
      .forEach((f) => unlinkSync(f))
  } catch {
    // lỗi dọn dẹp không ảnh hưởng luồng chính
  }
}

/** Chụp màn hình trang đang mở (thường khi đăng nhập thất bại). Trả về đường dẫn file hoặc null. */
async function saveScreenshot(page: Page, account: Account): Promise<string | null> {
  try {
    const dir = join(app.getPath('userData'), 'screenshots')
    mkdirSync(dir, { recursive: true })
    cleanupOldScreenshots(dir)
    const safe = (account.uid || account.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'acc'
    // Thêm hậu tố ngẫu nhiên tránh trùng tên khi nhiều acc lỗi trong cùng mili giây
    const file = join(dir, `login-${safe}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.png`)
    await page.screenshot({ path: file })
    return file
  } catch {
    return null
  }
}

/** Thực hiện các bước đăng nhập thực tế (mở trình duyệt, điền form, 2FA, thu cookie). */
async function doLoginSteps(
  account: Account,
  proxy: ProxyInfo | null | undefined,
  identifier: string,
  loginById: 'UID' | 'email',
  setCtx: (ctx: BrowserContext) => void,
  setPage: (page: Page) => void
): Promise<LoginResult> {
  // Không mang cookie cũ khi đăng nhập bằng mật khẩu; nạp kèm extension Get Token Cookie để lấy cookie sau khi login xong
  const ctx = await openContext(account, proxy, { skipCookies: true, useCookieExtension: true })
  setCtx(ctx)
  const page = ctx.pages()[0] ?? (await ctx.newPage())
  setPage(page)
  // Ghi nhận cửa sổ ngay khi mở để tự xếp theo bố cục lưới đã lưu (cols × rows); nếu đăng nhập thất bại,
  // đóng cửa sổ sẽ tự xóa khỏi danh sách đang giữ mở. Chỉ làm khi acc chưa có cửa sổ đang giữ mở —
  // tránh đăng nhập lại thất bại làm mất luôn cửa sổ đang chạy tốt của lần trước.
  if (!getOpenContextAccountIds().includes(account.id)) registerOpenContext(account.id, ctx)
  page.setDefaultTimeout(30000)

  // Trang đăng nhập chuẩn trước — mbasic đã bị Facebook ngừng ở nhiều khu vực
  await gotoLoginPage(page, 'https://www.facebook.com/login/', 20000)
  addLog('info', `[${account.name}] Đã mở trang đăng nhập (URL: ${page.url()})`)
  let filled = await fillLoginForm(page, identifier, account.fbPassword ?? '', account.name, loginById)

  // Dự phòng: mbasic vẫn hoạt động ở một số nơi
  if (!filled) {
    addLog('info', `[${account.name}] Trang đăng nhập chuẩn không hiện form, thử mbasic...`)
    await gotoLoginPage(page, 'https://mbasic.facebook.com/login/', 15000)
    filled = await fillLoginForm(page, identifier, account.fbPassword ?? '', account.name, loginById)
  }

  if (!filled) {
    return { ok: false, message: `Không tìm thấy form đăng nhập — Facebook có thể đã đổi giao diện hoặc chặn trình duyệt này.${headlessHint()}` }
  }

  // Đã điền + bấm nhưng URL vẫn còn /login → nhấn Enter submit lại một lần cuối trước khi kết luận lỗi.
  // Chỉ thử lại khi form đăng nhập vẫn còn hiện (đã sang trang 2FA/checkpoint thì không cần) và
  // trang chưa báo sai mật khẩu (tránh submit lại khi đã sai — dễ bị khóa acc).
  if (page.url().toLowerCase().includes('login')) {
    const formVisible = await page
      .locator('#m_login_email, #email, input[name="email"], #m_login_password, #pass, input[name="pass"]')
      .first()
      .isVisible()
      .catch(() => false)
    const bodyText = (await page.locator('body').innerText().catch(() => '')).slice(0, 3000)
    if (formVisible && !WRONG_CREDENTIALS_RE.test(bodyText.toLowerCase())) {
      addLog('info', `[${account.name}] Đã điền xong nhưng vẫn ở trang đăng nhập — thử lại bằng Enter một lần nữa...`)
      await page.keyboard.press('Enter').catch(() => undefined)
      await sleep(randInt(4000, 7000))
    }
  }

  // ---------- Xác minh 2 bước / security check (Arkose Labs) ----------
  // Luồng hay gặp: bấm đăng nhập → Facebook chạy "Running security checks" (Arkose MatchKey,
  // thường tự qua sau vài giây) → trang two_step_verification hỏi mã 2FA (#approvals_code).
  // Nếu check không tự qua thì cần người dùng giải CAPTCHA thủ công.
  const SECURITY_CHECK_RE =
    /running security checks|arkose|two-step verification|two step verification|please wait while we verify|xác minh 2 bước/i
  const isSecurityCheckPage = async (): Promise<boolean> => {
    const url = page.url().toLowerCase()
    if (url.includes('two_step')) return true
    const body = (await page.locator('body').innerText().catch(() => '')).slice(0, 4000).toLowerCase()
    return SECURITY_CHECK_RE.test(body) || APPROVAL_PAGE_RE.test(body)
  }
  const gotSession = async (): Promise<boolean> => (await ctx.cookies()).some((c) => c.name === 'c_user')

  // Chờ + xử lý 2FA trong một vòng duy nhất: sau khi bấm đăng nhập, Facebook chạy "Running security
  // checks" (Arkose) vài giây → vài chục giây rồi mới tới trang nhập mã 2FA. Vòng lặp vừa chờ check
  // qua (tối đa ~45s) vừa tự điền mã TOTP ngay khi ô mã hiện ra (tối đa 2 lần — tránh mã hết hạn).
  let twoFaError: string | null = null
  let twoFaSubmitted = false
  let twoFaAttempts = 0
  const twoFaDeadline = Date.now() + 45_000
  if (await isSecurityCheckPage()) {
    // Trang chỉ là trang nhập mã 2FA thường (chưa có Arkose) thì không cần log "chờ check"
    if (!(await findTwoFaInput(page))) {
      addLog('info', `[${account.name}] Facebook đang chạy kiểm tra bảo mật (two-step / CAPTCHA) — chờ tự qua...`)
    }
  }
  let approvalBypassed = false
  while (Date.now() < twoFaDeadline) {
    if (await gotSession()) break
    // Người dùng bấm "Dừng" — thoát ngay, không chờ tiếp
    if (isStopRequested()) {
      addLog('warn', `[${account.name}] Đã ngừng đăng nhập theo yêu cầu`)
      return { ok: false, message: 'Đã ngừng đăng nhập theo yêu cầu' }
    }
    if (!(await findTwoFaInput(page))) {
      // Chưa có ô mã — còn trong luồng xác minh thì chờ tiếp, đã rời đi thì thôi
      const url = page.url().toLowerCase()
      if (!/two_step|login|checkpoint/.test(url) && !(await isSecurityCheckPage())) break
      // Trang "duyệt đăng nhập từ thiết bị khác" → tự bấm qua để về nhập mã 2FA (1 lần)
      if (!approvalBypassed && (await bypassApprovalPage(page))) approvalBypassed = true
      await sleep(2000)
      continue
    }
    const res = await trySubmitTwoFa(page, account, proxy)
    if (!res.submitted) break
    twoFaSubmitted = true
    twoFaAttempts++
    if (res.error) {
      twoFaError = res.error
      addLog('warn', `[${account.name}] ${res.error}`)
      await sleep(randInt(4000, 7000))
      continue
    }
    twoFaError = null
    if (twoFaAttempts >= 2) break
  }

  // Facebook vẫn còn hỏi mã 2FA sau khi đã thử → báo lỗi rõ ràng thay vì "xác minh phụ" chung chung.
  // Khi bật "Chờ xác minh thủ công" thì KHÔNG trả về sớm — để người dùng tự gõ mã nhận qua email.
  if (!getSettings().manualCaptcha && (twoFaError || twoFaSubmitted)) {
    const stillAsking = (await findTwoFaInput(page)) ? 1 : 0
    if (stillAsking) {
      return { ok: false, message: twoFaError ?? 'Mã 2FA bị từ chối — key 2FA của acc có thể sai hoặc mã đã hết hạn' }
    }
  }

  // (chẩn đoán) Chưa có phiên mà vẫn ở trang xác minh → ghi các ô input đang hiển thị để nhận diện giao diện Facebook hiện tại
  if (!(await gotSession()) && (await isSecurityCheckPage())) {
    const inputs = await page
      .locator('input:visible')
      .evaluateAll((els) =>
        els.slice(0, 20).map((el) => {
          const e = el as unknown as { id?: string | null; name?: string | null; type?: string | null; placeholder?: string | null; maxLength?: number }
          return { id: e.id || '', name: e.name || '', type: e.type || '', placeholder: e.placeholder || '', maxLength: e.maxLength ?? -1 }
        })
      )
      .catch(() => [])
    if (inputs.length) {
      addLog('warn', `[${account.name}] Không tìm thấy ô mã 2FA — input trên trang: ${JSON.stringify(inputs)}`)
    }
  }

  // Vẫn kẹt ở xác minh 2 bước (hoặc ô mã 2FA còn hiện) và chưa có phiên → thử giải CAPTCHA tự động trước
  if (!(await gotSession()) && ((await isSecurityCheckPage()) || (await findTwoFaInput(page)))) {
    // ★ Thử giải CAPTCHA tự động bằng AI Vision (nếu có API key)
    const { detectCaptcha, trySolveCaptcha } = await import('./captchaSolver')
    if (await detectCaptcha(page)) {
      addLog('info', `[${account.name}] Phát hiện CAPTCHA — đang thử giải tự động bằng AI...`)
      const solved = await trySolveCaptcha(page, account.name, 5)
      if (solved && (await gotSession()) && !page.url().toLowerCase().includes('/checkpoint')) {
        addLog('success', `[${account.name}] Đã giải CAPTCHA tự động — đăng nhập thành công!`)
        const cookies = cookiesToItems(await ctx.cookies())
        return { ok: true, status: 'live', cookies, message: 'Đăng nhập thành công (giải CAPTCHA tự động)' }
      }
      if (solved) {
        addLog('info', `[${account.name}] CAPTCHA đã giải xong — tiếp tục kiểm tra trạng thái...`)
        await sleep(randInt(3000, 5000))
      } else {
        addLog('warn', `[${account.name}] Không giải được CAPTCHA tự động — chuyển sang chế độ thủ công (nếu bật)`)
      }
    }
    const settings = getSettings()
    const manualMs = Math.max(1, settings.manualCaptchaTimeoutMin || 3) * 60_000
    if (settings.manualCaptcha) {
      // Trình duyệt thực tế đang chạy ẩn (bật setting khi app đang chạy) → không nhìn thấy cửa sổ để giải, báo rõ thay vì chờ phí
      if (isCurrentBrowserHeadless()) {
        return {
          ok: false,
          status: 'checkpoint',
          message: `Facebook yêu cầu xác minh thủ công nhưng trình duyệt đang chạy ẩn. Hãy tắt "Chạy ẩn" trong Cài đặt và khởi động lại app rồi thử lại.${headlessHint()}`
        }
      }
      addLog(
        'warn',
        `[${account.name}] Facebook yêu cầu xác minh thủ công (CAPTCHA / mã gửi email). Hãy xử lý trong cửa sổ trình duyệt — app sẽ chờ tối đa ${Math.round(manualMs / 60000)} phút...`
      )
      const manualUntil = Date.now() + manualMs
      let autoFilled = false
      let approvalBypassed = false
      while (Date.now() < manualUntil) {
        if (await gotSession()) break
        // Người dùng bấm "Dừng" — thoát ngay
        if (isStopRequested()) {
          addLog('warn', `[${account.name}] Đã ngừng đăng nhập theo yêu cầu`)
          return { ok: false, message: 'Đã ngừng đăng nhập theo yêu cầu' }
        }
        // Check đã qua và ô mã 2FA hiện ra → tự điền mã TOTP (chỉ 1 lần) để bạn khỏi gõ tay
        if (!autoFilled && (await findTwoFaInput(page))) {
          autoFilled = true
          const res = await trySubmitTwoFa(page, account, proxy)
          if (res.submitted && !res.error) twoFaSubmitted = true
        } else if (!approvalBypassed && (await bypassApprovalPage(page))) {
          approvalBypassed = true
        }
        const url = page.url().toLowerCase()
        if (!/two_step|login|checkpoint/.test(url) && !(await isSecurityCheckPage())) break // đã rời trang xác minh
        await sleep(3000)
      }
      if (await gotSession()) {
        addLog('success', `[${account.name}] Đã có phiên đăng nhập sau khi xử lý thủ công`)
      } else if ((await isSecurityCheckPage()) || (await findTwoFaInput(page))) {
        return {
          ok: false,
          status: 'checkpoint',
          message: `Không hoàn tất xác minh thủ công trong ${Math.round(manualMs / 60000)} phút — acc vẫn bị chặn ở bước xác minh 2 bước.${headlessHint()}`
        }
      }
    }
  }

  // Trang "Continue as..." / "remember browser" — bấm nút submit cuối khi chưa có cookie phiên.
  // (Facebook thêm bước two_factor/remember_browser ngay sau khi nhập đúng mã 2FA.)
  const hasSessionCookie = (await ctx.cookies()).some((c) => c.name === 'c_user')
  const currentUrl = page.url().toLowerCase()
  if (!hasSessionCookie && (currentUrl.includes('login') || currentUrl.includes('checkpoint') || currentUrl.includes('two_factor'))) {
    await robustSubmit(page, page.locator(LOGIN_SUBMIT_SELECTOR).first())
    await sleep(randInt(3000, 5000))
  }

  const items = cookiesToItems(await ctx.cookies())
  const cUser = items.find((c) => c.name === 'c_user')
  const xs = items.find((c) => c.name === 'xs')
  const url = page.url().toLowerCase()
  const body = (await page.locator('body').innerText().catch(() => '')).slice(0, 6000).toLowerCase()
  addLog(
    'info',
    `[${account.name}] Kết thúc phiên đăng nhập — URL: ${page.url()}, cookie facebook: ${items.length} (c_user=${cUser ? 'có' : 'không'}, xs=${xs ? 'có' : 'không'})`
  )

  if (WRONG_CREDENTIALS_RE.test(body)) {
    return {
      ok: false,
      message:
        loginById === 'UID'
          ? 'Sai UID hoặc mật khẩu — đăng nhập bằng UID có thể bị Facebook từ chối; hãy bổ sung email đăng nhập cho acc nếu có'
          : 'Sai email hoặc mật khẩu — không đăng nhập được'
    }
  }
  // Trang checkpoint thật (đường dẫn /checkpoint/ hoặc checkpoint.php) — KHÔNG tính tham số
  // ?checkpoint_src=any mà Facebook thêm vào trang chủ sau khi đăng nhập thành công
  const onRealCheckpoint = /\/checkpoint\/|checkpoint\.php/.test(url)
  if (
    onRealCheckpoint ||
    /confirm your identity|xác nhận danh tính|verify your identity|xác minh danh tính|unusual activity|hoạt động bất thường/i.test(body)
  ) {
    const cpType = detectCheckpointType(body)
    const cpLabel = cpType ? ` (loại ${cpType})` : ''
    if (cUser || xs) {
      return {
        ok: false,
        status: 'checkpoint',
        checkpointType: cpType,
        cookies: items,
        message: `Đã lấy được cookie nhưng acc bị checkpoint${cpLabel}, cần xác minh thủ công.${headlessHint()}`
      }
    }
    return {
      ok: false,
      status: 'checkpoint',
      checkpointType: cpType,
      message: `Đăng nhập bị chặn ở bước xác minh danh tính (checkpoint${cpLabel}) — cần xử lý thủ công.${headlessHint()}`
    }
  }
  if (cUser && xs) {
    return { ok: true, cookies: items, message: 'Đăng nhập thành công, đã lấy cookie phiên mới' }
  }
  if (url.includes('two_step') || (await isSecurityCheckPage())) {
    const settings = getSettings()
    const suggestion = settings.manualCaptcha
      ? ''
      : ' Bật "Chờ xác minh thủ công" trong Cài đặt để giải CAPTCHA ngay trong cửa sổ trình duyệt.'
    const cpType = detectCheckpointType(body)
    return {
      ok: false,
      status: 'checkpoint',
      checkpointType: cpType,
      message: `Facebook yêu cầu xác minh 2 bước${cpType ? ` (checkpoint ${cpType})` : ''} (CAPTCHA của Arkose / mã gửi email) nhưng phiên chưa hoàn tất.${suggestion}${headlessHint()}`
    }
  }
  return {
    ok: false,
    message: `Đăng nhập chưa hoàn tất — Facebook có thể yêu cầu xác minh phụ (CAPTCHA / mã gửi email).${headlessHint()}`
  }
}

/** Phiên bản nội bộ không gọi withSlot — dùng khi caller (checkpoint / longSession) đã giữ slot sẵn để tránh deadlock. */
export async function loginWithPasswordUnlocked(
  account: Account,
  proxy?: ProxyInfo | null,
  opts?: { syncInfo?: boolean; closeAfterLogin?: boolean }
): Promise<LoginResult> {
  let ctx: BrowserContext | null = null
  let page: Page | null = null
  let keepOpen = false

  const run = (async (): Promise<LoginResult> => {
    // Ưu tiên đăng nhập bằng UID + mật khẩu; email chỉ dùng khi acc không có UID
    const loginById = account.uid ? 'UID' : 'email'
    const identifier = account.uid || account.email
    if (!account.fbPassword) {
      return { ok: false, message: 'Acc chưa có mật khẩu Facebook — bổ sung ở phần "Thông tin đăng nhập"' }
    }
    if (!identifier) {
      return { ok: false, message: 'Acc thiếu UID/email để đăng nhập' }
    }
    if (isStopRequested()) {
      return { ok: false, message: 'Đã ngừng đăng nhập theo yêu cầu' }
    }
    addLog('info', `[${account.name}] Bắt đầu đăng nhập bằng ${loginById} + mật khẩu...`)

    try {
      const result = await doLoginSteps(
        account,
        proxy,
        identifier,
        loginById,
        (c) => {
          ctx = c
        },
        (p) => {
          page = p
        }
      )
      keepOpen =
        !isCurrentBrowserHeadless() &&
        !opts?.closeAfterLogin &&
        (result.ok || result.status === 'checkpoint')
      // Khi đăng nhập thất bại, chụp ảnh trang đang dừng để dễ chẩn đoán
      if (!result.ok && page) {
        const shot = await saveScreenshot(page, account)
        if (shot) {
          addLog('warn', `[${account.name}] Đã lưu ảnh chụp màn hình: ${shot}`)
          return { ...result, message: `${result.message} — Ảnh chụp: ${shot}` }
        }
      }
      if (result.ok) {
        // Ưu tiên lấy cookie (+ token) bằng extension Get Token Cookie, dự phòng đọc trực tiếp từ context
        const activeCtx = ctx as BrowserContext | null
        const extRes = activeCtx ? await extractCookieViaExtension(activeCtx).catch(() => null) : null
        const latestCookies = extRes?.cookies.length
          ? extRes.cookies
          : activeCtx
            ? cookiesToItems(await activeCtx.cookies().catch(() => []))
            : []
        const finalCookies = latestCookies.length ? latestCookies : (result.cookies ?? [])
        if (finalCookies.length) {
          persistFreshLoginCookies(account.id, finalCookies, extRes?.token)
          addLog(
            'info',
            extRes?.cookies.length
              ? `[${account.name}] Đã lấy & lưu ${finalCookies.length} cookie${extRes.token ? ' + token' : ''} bằng extension Get Token Cookie`
              : `[${account.name}] Đã tự động cập nhật ${finalCookies.length} cookie mới sau khi đăng nhập`
          )
        }
        addLog('success', `[${account.name}] Đăng nhập thành công${keepOpen ? ' — cửa sổ trình duyệt được giữ mở' : ''}`)
        if (opts?.syncInfo && page) {
          const updated = await syncAccountInfo(page, account, identifier, loginById).catch(() => [] as string[])
          if (updated.length) addLog('info', `[${account.name}] Đã cập nhật thông tin: ${updated.join(', ')}`)
        }
        return {
          ...result,
          cookies: finalCookies.length ? finalCookies : result.cookies,
          message: `${result.message}${keepOpen ? ' — cửa sổ trình duyệt được giữ mở' : ''}`
        }
      }
      return result
    } catch (err) {
      const message = `Lỗi đăng nhập: ${err instanceof Error ? err.message : String(err)}`
      const recovered = ctx ? await tryRecoverSessionCookies(ctx) : null
      if (recovered) {
        keepOpen = !isCurrentBrowserHeadless() && !opts?.closeAfterLogin
        persistFreshLoginCookies(account.id, recovered)
        addLog('success', `[${account.name}] Đăng nhập đã thành công — đã tự động cập nhật ${recovered.length} cookie phiên mới`)
        return { ok: true, cookies: recovered, message: 'Đăng nhập thành công, đã cập nhật cookie phiên mới' }
      }
      if (page) {
        const shot = await saveScreenshot(page, account)
        if (shot) return { ok: false, message: `${message} — Ảnh chụp: ${shot}` }
      }
      return { ok: false, message }
    } finally {
      if (keepOpen && ctx) registerOpenContext(account.id, ctx)
      else await safeClose(ctx)
    }
  })()

  try {
    const settings = getSettings()
    const manualExtraMs = settings.manualCaptcha ? Math.max(1, settings.manualCaptchaTimeoutMin || 3) * 60_000 : 0
    const totalMs = LOGIN_TIMEOUT_MS + manualExtraMs
    return await withTimeout(
      run,
      totalMs,
      `Quá thời gian chờ đăng nhập (${Math.round(totalMs / 60000)} phút) — kiểm tra mạng/proxy và thử tắt "Chạy ẩn" trong Cài đặt`
    )
  } catch (err) {
    // Hết timeout: đóng ngay context để tránh rò rỉ cửa sổ & vòng lặp chạy ngầm
    keepOpen = false
    await safeClose(ctx)
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

/** Đăng nhập acc bằng UID/email + mật khẩu (+ 2FA nếu có key) và trả về cookie phiên.
 *  Mặc định KHÔNG quét thông tin (tên, bạn bè, 2FA) khi đăng nhập — chỉ quét khi được yêu cầu
 *  (opts.syncInfo=true, dùng trong luồng "Quét thông tin" để lấy dữ liệu ngay sau khi đăng nhập lại). */
export async function loginWithPassword(
  account: Account,
  proxy?: ProxyInfo | null,
  opts?: { syncInfo?: boolean; closeAfterLogin?: boolean }
): Promise<LoginResult> {
  // Chờ slot trước rồi mới bắt đầu đếm thời gian — acc xếp hàng chờ không bị tính giờ oan
  return withSlot(() => loginWithPasswordUnlocked(account, proxy, opts))
}

let cookieLoginActive = 0
const cookieLoginWaiters: Array<() => void> = []

async function withCookieLoginSlot<T>(fn: () => Promise<T>): Promise<T> {
  const limit = Math.max(getSettings().concurrency * 2, 6)
  while (cookieLoginActive >= limit) {
    await new Promise<void>((r) => cookieLoginWaiters.push(r))
  }
  cookieLoginActive += 1
  try {
    return await fn()
  } finally {
    cookieLoginActive -= 1
    const next = cookieLoginWaiters.shift()
    if (next) next()
  }
}

/** Acc có cookie phiên thực sự (có `xs` kèm `c_user` hoặc `uid`) thì ưu tiên đăng nhập bằng cookie trước. */
function hasSessionCookies(account: Account): boolean {
  const cookies = account.cookies ?? []
  const hasXs = cookies.some((c) => c.name.toLowerCase() === 'xs' && Boolean(c.value?.trim()))
  const hasCUser = cookies.some((c) => c.name.toLowerCase() === 'c_user' && Boolean(c.value?.trim()))
  return hasXs && (hasCUser || Boolean(account.uid?.trim()))
}

/**
 * Đăng nhập bằng cookie đã lưu: mở trình duyệt kèm cookie sẵn có, vào facebook.com rồi kiểm tra phiên còn sống.
 * - ok=true → phiên hợp lệ, trả về cookie mới nhất và GIỮ cửa sổ trình duyệt mở.
 * - ok=false → cookie chết / không dùng được, đã đóng trình duyệt để người gọi thử UID + mật khẩu.
 *
 * KHÔNG dùng withSlot: kiểm tra cookie rất nhẹ (mỗi acc chỉ mở 1 trang để xác minh phiên), nên khi đăng
 * nhập hàng loạt các lượt kiểm tra cookie chạy song song KHÔNG bị giới hạn concurrency. Giới hạn concurrency
 * chỉ áp dụng cho đăng nhập bằng mật khẩu (loginWithPassword) — thao tác nặng cần kiểm soát số phiên.
 * Mặc định KHÔNG quét thông tin khi đăng nhập — chỉ quét khi opts.syncInfo=true (luồng "Quét thông tin").
 */
export async function loginWithCookie(
  account: Account,
  proxy?: ProxyInfo | null,
  opts?: { syncInfo?: boolean }
): Promise<LoginResult> {
  return withCookieLoginSlot(async () => {
    if (isStopRequested()) {
      return { ok: false, message: 'Đã ngừng đăng nhập theo yêu cầu' }
    }
    let ctx: BrowserContext | null = null
    let keepOpen = false
    const run = (async (): Promise<LoginResult> => {
      try {
        // Nếu acc có `xs` + `uid` nhưng thiếu cookie `c_user`, tự bổ sung `c_user` từ `uid` để đăng nhập bằng cookie thành công
        const hasCUserInAccount = (account.cookies ?? []).some((c) => c.name.toLowerCase() === 'c_user' && Boolean(c.value?.trim()))
        const accountForCookieLogin: Account =
          !hasCUserInAccount && account.uid?.trim()
            ? {
                ...account,
                cookies: [
                  ...(account.cookies ?? []),
                  { name: 'c_user', value: account.uid.trim(), domain: '.facebook.com', path: '/', httpOnly: false, secure: true, sameSite: 'None' }
                ]
              }
            : account
        // Mở trình duyệt kèm extension Get Token Cookie và dùng extension để Import cookie (dự phòng ctx.addCookies nếu extension chưa nạp)
        ctx = await openContext(accountForCookieLogin, proxy, { skipCookies: true, useCookieExtension: true })
        const page = ctx.pages()[0] ?? (await ctx.newPage())
        if (!getOpenContextAccountIds().includes(account.id)) registerOpenContext(account.id, ctx)
        page.setDefaultTimeout(20000)

        const cookieStr = accountForCookieLogin.cookies.map((c) => `${c.name}=${c.value}`).join(';')
        const importedByExt = await importCookieViaExtension(ctx, cookieStr)
        if (importedByExt) {
          addLog('info', `[${account.name}] Đã nhập cookie bằng extension Get Token Cookie — đang mở facebook.com...`)
        } else {
          // Dự phòng khi không nạp được extension (offline / lỗi giải nén)
          const pwCookies = accountForCookieLogin.cookies.map((c) => ({
            name: c.name,
            value: c.value,
            domain: c.domain || '.facebook.com',
            path: c.path || '/',
            httpOnly: c.httpOnly,
            secure: c.secure,
            sameSite: c.sameSite
          }))
          if (pwCookies.length) await ctx.addCookies(pwCookies)
        }

        await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => undefined)
        await sleep(randInt(3000, 5000))

        const items = cookiesToItems(await ctx.cookies())
        const hasCUser = items.some((c) => c.name === 'c_user' && Boolean(c.value))
        const hasXs = items.some((c) => c.name === 'xs' && Boolean(c.value))
        const url = page.url().toLowerCase()
        const onLoginPage = url.includes('/login') || url.includes('login.php')
        const state = await detectState(page)
        addLog(
          'info',
          `[${account.name}] Thử đăng nhập bằng cookie${importedByExt ? ' (Get Token Cookie)' : ''}: trạng thái=${state}, c_user=${hasCUser ? 'có' : 'không'}, xs=${hasXs ? 'có' : 'không'}, URL=${page.url()}`
        )

        if (state === 'banned') {
          return { ok: false, status: 'banned', message: 'Acc đang bị vô hiệu hóa / khóa (banned) — không đăng nhập được' }
        }

        if (hasCUser && hasXs && !onLoginPage) {
          if (state === 'checkpoint') {
            if (isCurrentBrowserHeadless()) {
              return {
                ok: false,
                status: 'checkpoint',
                cookies: items,
                message: 'Acc bị checkpoint nhưng trình duyệt đang chạy ẩn — hãy tắt "Chạy ẩn" trong Cài đặt rồi thử lại'
              }
            }
            keepOpen = true
            return {
              ok: false,
              status: 'checkpoint',
              cookies: items,
              message: 'Cookie còn phiên nhưng acc đang bị checkpoint — cửa sổ trình duyệt được giữ mở để xác minh thủ công'
            }
          }
          keepOpen = !isCurrentBrowserHeadless()
          // Lấy lại cookie (+ token) mới nhất qua extension Get Token Cookie sau khi đăng nhập thành công
          const extRes = await extractCookieViaExtension(ctx).catch(() => null)
          const finalCookies = extRes?.cookies.length ? extRes.cookies : items
          persistFreshLoginCookies(account.id, finalCookies, extRes?.token)
          addLog(
            'info',
            extRes?.cookies.length
              ? `[${account.name}] Đã cập nhật ${finalCookies.length} cookie${extRes.token ? ' + token' : ''} mới qua extension Get Token Cookie`
              : `[${account.name}] Đã tự động cập nhật ${finalCookies.length} cookie mới sau khi đăng nhập bằng cookie`
          )
          if (opts?.syncInfo) {
            await syncAccountInfo(page, account).catch(() => undefined)
          }
          return {
            ok: true,
            cookies: finalCookies,
            message:
              state === 'live'
                ? `Đăng nhập bằng cookie${importedByExt ? ' (Get Token Cookie)' : ''} thành công (đã cập nhật cookie mới)`
                : `Đã có phiên hợp lệ bằng cookie${importedByExt ? ' (Get Token Cookie)' : ''} (đã cập nhật cookie mới)`
          }
        }
        return { ok: false, message: 'Cookie không còn hiệu lực (phiên đã chết)' }
      } catch (err) {
        return { ok: false, message: `Không dùng được cookie: ${err instanceof Error ? err.message : String(err)}` }
      } finally {
        if (keepOpen && ctx) registerOpenContext(account.id, ctx)
        else await safeClose(ctx)
      }
    })()

    try {
      return await withTimeout(run, 60_000, 'Quá thời gian kiểm tra cookie (60 giây)')
    } catch (err) {
      keepOpen = false
      await safeClose(ctx)
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  })
}

/**
 * Đăng nhập acc theo thứ tự ưu tiên:
 * 1) Có cookie phiên → đăng nhập bằng cookie (không cần mật khẩu).
 * 2) Cookie chết / không có cookie → đăng nhập bằng UID/email + mật khẩu (+ 2FA).
 * Sau khi đăng nhập thành công, cửa sổ trình duyệt được giữ mở (không tự đóng).
 * Mặc định KHÔNG quét thông tin khi đăng nhập — chỉ quét khi opts.syncInfo=true (luồng "Quét thông tin").
 */
export async function loginAccount(
  account: Account,
  proxy?: ProxyInfo | null,
  opts?: { syncInfo?: boolean }
): Promise<LoginResult> {
  const settings = getSettings()
  const targetEngine = pickEngineForAccount(settings.browserEngine ?? 'camoufox', account)
  if (targetEngine === 'camoufox') {
    let cfStatus = await getCamoufoxStatus()
    if (!cfStatus.available && cfStatus.pythonSupported) {
      cfStatus = await ensureCamoufoxReady()
    }
    if (!cfStatus.available) {
      const errMsg = `Chế độ luôn dùng Camoufox nhưng chưa sẵn sàng (Python=${cfStatus.pythonVersion ?? 'none'}) — đã chặn fallback sang Chromium`
      addLog('error', `[${account.name}] ${errMsg}`, account.id, account.name)
      return { ok: false, message: errMsg }
    }
    const cfRes = await withSlot(() =>
      runCamoufoxSession(account, proxy, {
        mode: 'login',
        keepOpen: true,
        keepOpenOnFail: settings.closeBrowserOnLoginFail === false,
        timeoutMs: 180_000
      })
    )
    if (cfRes.ok && cfRes.status === 'LIVE') {
      if (cfRes.cookies?.length) {
        persistFreshLoginCookies(account.id, cfRes.cookies)
      }
      const cur = getAccount(account.id)
      if (cur) {
        upsertAccount({ ...cur, status: 'live', checkpointType: undefined, lastCheck: Date.now() })
      }
      return { ok: true, status: 'live', cookies: cfRes.cookies, message: cfRes.message }
    }
    if (cfRes.status === 'CHECKPOINT_956' || cfRes.status === 'CHECKPOINT_282') {
      const cpType: CheckpointType = cfRes.status === 'CHECKPOINT_956' ? '956' : '282'
      const cur = getAccount(account.id)
      if (cur) {
        upsertAccount({ ...cur, status: 'checkpoint', checkpointType: cpType, lastCheck: Date.now() })
      }
      return { ok: false, status: 'checkpoint', checkpointType: cpType, message: cfRes.message }
    }
    return { ok: false, message: cfRes.message }
  }

  if (hasSessionCookies(account)) {
    const cookieResult = await loginWithCookie(account, proxy, opts)
    if (cookieResult.ok) return cookieResult
    // Đã xác định được trạng thái rõ ràng (checkpoint/banned) → không cần thử đăng nhập lại bằng mật khẩu
    if (cookieResult.status) return cookieResult
    addLog('info', `[${account.name}] Cookie không dùng được (${cookieResult.message}) — chuyển sang đăng nhập bằng UID + mật khẩu`)
  }

  if (!account.fbPassword) {
    return {
      ok: false,
      message: 'Acc không có cookie phiên hợp lệ và chưa có mật khẩu Facebook — bổ sung mật khẩu ở phần "Thông tin đăng nhập"'
    }
  }
  if (!account.uid && !account.email) {
    return { ok: false, message: 'Acc thiếu UID/email để đăng nhập bằng mật khẩu' }
  }
  return loginWithPassword(account, proxy, opts)
}

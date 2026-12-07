// ===== Giải checkpoint Facebook (282) tự động =====
// Ưu tiên xác minh theo tỉ lệ sống cao nhất (để giải nhiều acc an toàn):
//   1) Mã xác minh qua email (an toàn nhất) khi acc có email + mật khẩu email
//   2) Video selfie bằng camera ảo ở bước "Xác Minh Danh Tính" (dự phòng)
// → chờ acc về trạng thái hoạt động.
// Trang "nhập mã" (trước đây gọi là 952) được xử lý chung bằng luồng đọc mã từ email bên dưới —
// nó phục vụ luôn bước xác minh email của 282, không còn là loại checkpoint riêng.
// Checkpoint 956 (tài khoản nghi bị hack): không có đường mã email/video selfie nhưng KHÔNG bỏ cuộc ngay —
// app thử mở khóa bằng mật khẩu đã lưu / email mới; tường cứng không bấm được gì sẽ được thử lại từ
// facebook.com/hacked; nếu vẫn không qua thì GIỮ CỬA SỔ MỞ để mở khóa bằng thiết bị từng dùng,
// và tự thu cookie + cập nhật trạng thái ngay khi mở khóa xong.

import type { BrowserContext, Page } from 'playwright-core'
import { randInt, sleep } from '../utils'
import { closeExistingOpenContext, isCurrentBrowserHeadless, isStopRequested, openContext, registerOpenContext, safeCloseContext, withSlot } from './browser'
import { detectCheckpointType, detectState } from './actions'
import { findTwoFaInput, loginWithPasswordUnlocked, robustSubmit } from './login'
import { cookiesToItems } from './profile'
import { readVerificationCode } from './email'
import { addLog, getAccount, upsertAccount } from '../store'
import type { Account, AccountStatus, CheckpointType, CookieItem, ProxyInfo } from '../types'

const CHECKPOINT_TIMEOUT_MS = 480_000 // 8 phút cho một acc (tăng từ 5 phút để video selfie có đủ thời gian)
const MANUAL_956_TIMEOUT_MS = 600_000 // chờ mở khóa 956 thủ công tối đa 10 phút (cửa sổ được giữ mở)
const EMAIL_READ_TIMEOUT_MS = 150_000 // chờ tối đa 2.5 phút để Facebook gửi mã về email
const MAX_CODE_ATTEMPTS = 5 // tăng từ 3 lên 5 — email có thể gửi chậm, cần nhiều lần thử

// ---- Step tracking: theo dõi từng bước trong flow checkpoint ----
type CheckpointStep =
  | 'opening_browser'
  | 'loading_facebook'
  | 'detecting_type'
  | 'login_password'
  | 'email_2fa'
  | 'email_code_input'
  | 'email_code_verify'
  | 'video_method_select'
  | 'video_start'
  | 'video_recording'
  | 'video_upload'
  | 'video_confirm'
  | 'captcha_solve'
  | 'continue_click'
  | '956_password'
  | '956_email'
  | '956_hacked'
  | 'waiting_manual'
  | 'closing_browser'
  | 'completed'
  | 'failed'

const STEP_LABELS: Record<CheckpointStep, string> = {
  opening_browser: 'Đang mở trình duyệt',
  loading_facebook: 'Đang tải Facebook',
  detecting_type: 'Đang nhận diện checkpoint',
  login_password: 'Đang nhập mật khẩu',
  email_2fa: 'Đang chọn xác minh email',
  email_code_input: 'Đang đọc mã từ email',
  email_code_verify: 'Đang nhập mã xác minh',
  video_method_select: 'Đang chọn video selfie',
  video_start: 'Đang bắt đầu quay video',
  video_recording: 'Đang quay video selfie',
  video_upload: 'Đang tải video lên',
  video_confirm: 'Đang xác nhận video',
  captcha_solve: 'Đang giải CAPTCHA',
  continue_click: 'Đang bấm Tiếp tục',
  '956_password': 'Đang nhập mật khẩu (956)',
  '956_email': 'Đang gửi mã khôi phục (956)',
  '956_hacked': 'Đang thử facebook.com/hacked',
  waiting_manual: 'Đang chờ mở khóa thủ công',
  closing_browser: 'Đang đóng trình duyệt',
  completed: 'Hoàn thành',
  failed: 'Thất bại'
}

function logStep(accountName: string, step: CheckpointStep, detail?: string): void {
  const label = STEP_LABELS[step]
  addLog('info', `[${accountName}] 📍 Bước: ${label}${detail ? ` — ${detail}` : ''}`)
}

// Các nút "tiếp tục" xuất hiện ở từng bước của luồng checkpoint
const CONTINUE_SELECTOR = [
  'button:has-text("Continue")',
  'button:has-text("Tiếp tục")',
  'div[role="button"]:has-text("Continue")',
  'div[role="button"]:has-text("Tiếp tục")',
  'div[role="button"][aria-label="Continue"]',
  'div[role="button"][aria-label="Tiếp tục"]'
].join(', ')

// Tùy chọn "xác minh bằng email" khi Facebook hỏi cách xác nhận danh tính
const EMAIL_OPTION_SELECTOR = [
  'div[role="button"]:has-text("Use email")',
  'div[role="button"]:has-text("Dùng email")',
  'div[role="button"]:has-text("Send code to")',
  'div[role="button"]:has-text("Gửi mã tới")',
  'div[role="button"]:has-text("use email")',
  'div[role="button"]:has-text("dùng email")',
  'div[role="button"]:has-text("email address")',
  'div[role="button"]:has-text("địa chỉ email")',
  'div[role="radio"]:has-text("email")',
  'div[role="radio"]:has-text("Email")'
].join(', ')

// Luồng 956 (nghi bị hack): tùy chọn "dùng email khác / nhập email mới" để Facebook gửi mã khôi phục —
// không cần thiết bị từng dùng nếu người dùng kiểm soát được email
const NEW_EMAIL_OPTION_SELECTOR = [
  'div[role="button"]:has-text("different email")',
  'div[role="button"]:has-text("email khác")',
  'div[role="button"]:has-text("new email")',
  'div[role="button"]:has-text("email mới")',
  'div[role="button"]:has-text("Enter a new email")',
  'div[role="button"]:has-text("Nhập email mới")',
  'a:has-text("different email")',
  'a:has-text("email khác")',
  'a:has-text("new email")',
  'a:has-text("email mới")'
].join(', ')

// Ô nhập email mới (nơi Facebook gửi mã/liên kết khôi phục) — chỉ nhận ô có gợi ý email,
// tránh nhầm với ô nhập số điện thoại hoặc ô khác trên trang
const NEW_EMAIL_INPUT_SELECTOR =
  'input[type="email"]:visible, ' +
  'input[type="text"]:visible[placeholder*="email" i], ' +
  'input[type="text"]:visible[name*="email" i]'

// Nút "OK" / "Got it" / "Đã hiểu" — đóng dialog hướng dẫn trước khi chụp
const DIALOG_DISMISS_SELECTOR = [
  '[role="dialog"] button:has-text("OK")',
  '[role="dialog"] button:has-text("Got it")',
  '[role="dialog"] button:has-text("Đã hiểu")',
  '[role="dialog"] button:has-text("OK, got it")',
  '[role="dialog"] button:has-text("Continue")',
  '[role="dialog"] div[role="button"]:has-text("OK")',
  '[role="dialog"] div[role="button"]:has-text("Got it")',
  '[role="dialog"] div[role="button"]:has-text("Đã hiểu")'
].join(', ')

// Nút "gửi mã"
const SEND_CODE_SELECTOR = [
  'button:has-text("Send code")',
  'button:has-text("Gửi mã")',
  'button:has-text("Send")',
  'button:has-text("Gửi")',
  'div[role="button"]:has-text("Send code")',
  'div[role="button"]:has-text("Gửi mã")'
].join(', ')

// Nút submit — xác nhận mã / hoàn tất bước
const SUBMIT_SELECTOR = [
  '#checkpointSubmitButton',
  'input[type="submit"]',
  'button[type="submit"]',
  'button:has-text("Continue")',
  'button:has-text("Tiếp tục")',
  'button:has-text("Submit")',
  'button:has-text("Gửi")',
  'button:has-text("Xác nhận")',
  'button:has-text("Confirm")',
  'div[role="button"]:has-text("Submit")',
  'div[role="button"]:has-text("Xác nhận")',
  'div[role="button"]:has-text("Confirm")',
  'div[role="button"][aria-label="Submit"]',
  'div[role="button"][aria-label="Xác nhận"]',
  'div[role="button"][aria-label="Confirm"]'
].join(', ')

// ---- Bước "Xác Minh Danh Tính" (checkpoint 282) + video selfie (camera ảo) ----
const IDENTITY_RE =
  /confirm your identity|xác minh danh tính|xác nhận danh tính|identity confirmation|xác nhận danh tính của bạn|video selfie|video tự quay|record a video of yourself|quay video|selfie/i// Trang thông báo đã gửi thông tin xác minh — Facebook đang xem xét, acc sẽ tự mở lại sau
const REVIEW_RE = /under review|in review|will be reviewed|video selfie.*submitted|selfie.*review|đang được xem xét|đang được xét duyệt|sẽ được xem xét|đã gửi.*video|cảm ơn.*(gửi|giúp)|thank you for (submitting|helping)|we.*review|đang xem xét|chờ.*xét|pending review|we.*received|chúng tôi.*nhận|video.*received|đã nhận.*video|upload.*complete|tải lên.*thành công|submitted.*successfully|gửi.*thành công/i

// Tùy chọn chọn phương thức xác minh bằng video selfie
const VIDEO_METHOD_SELECTOR = [
  'div[role="button"]:has-text("Video selfie")',
  'div[role="button"]:has-text("video tự quay")',
  'div[role="button"]:has-text("selfie")',
  'div[role="button"]:has-text("Record a video")',
  'div[role="button"]:has-text("quay video")',
  'div[role="radio"]:has-text("video")'
].join(', ')

// Nút bắt đầu quay video selfie / chụp ảnh
const VIDEO_START_SELECTOR = [
  'button:has-text("Start recording")',
  'button:has-text("Bắt đầu quay")',
  'button:has-text("Start")',
  'button:has-text("Bắt đầu")',
  'button:has-text("Turn on camera")',
  'button:has-text("Bật camera")',
  'button:has-text("Record video")',
  'button:has-text("Quay video")',
  'button:has-text("Take photo")',
  'button:has-text("Chụp ảnh")',
  'button:has-text("Capture")',
  'button:has-text("Photo")',
  'div[role="button"]:has-text("Bắt đầu")',
  'div[role="button"]:has-text("Start")',
  'div[role="button"]:has-text("Bật camera")',
  'div[role="button"]:has-text("Take photo")',
  'div[role="button"]:has-text("Capture")'
].join(', ')

// Nút dừng quay
const VIDEO_STOP_SELECTOR = [
  'button:has-text("Stop recording")',
  'button:has-text("Dừng quay")',
  'button:has-text("Stop")',
  'button:has-text("Dừng")',
  'button:has-text("Done")',
  'button:has-text("Xong")',
  'div[role="button"]:has-text("Dừng")',
  'div[role="button"]:has-text("Stop")',
  'div[role="button"]:has-text("Xong")'
].join(', ')

// Nút gửi video/ảnh sau khi quay/chụp xong (upload / dùng video / submit)
const VIDEO_NEXT_SELECTOR = [
  // <button> HTML elements
  'button:has-text("Next")',
  'button:has-text("Submit")',
  'button:has-text("Gửi")',
  'button:has-text("Upload")',
  'button:has-text("Tải lên")',
  'button:has-text("Upload video")',
  'button:has-text("Upload photo")',
  'button:has-text("Tải video")',
  'button:has-text("Use this video")',
  'button:has-text("Dùng video này")',
  'button:has-text("Sử dụng video này")',
  'button:has-text("Hoàn tất")',
  'button:has-text("Continue")',
  'button:has-text("Tiếp tục")',
  // <div role="button"> elements
  'div[role="button"]:has-text("Next")',
  'div[role="button"]:has-text("Upload")',
  'div[role="button"]:has-text("Submit")',
  'div[role="button"]:has-text("Continue")',
  'div[role="button"]:has-text("Gửi")',
  'div[role="button"]:has-text("Tải lên")',
  'div[role="button"]:has-text("Upload video")',
  'div[role="button"]:has-text("Use this video")',
  'div[role="button"]:has-text("Dùng video này")',
  'div[role="button"]:has-text("Hoàn tất")'
].join(', ')

// Trang đang tải video lên / xử lý video — chờ thay vì bấm nút (bấm lúc này dễ bị bỏ qua hoặc gửi 2 lần)
const UPLOADING_RE = /uploading|processing.*video|preparing.*video|đang tải lên|đang xử lý|đang chuẩn bị|đang đăng/i

export interface ResolveCheckpointResult {
  ok: boolean
  message: string
  status?: AccountStatus
  cookies?: CookieItem[]
  checkpointType?: CheckpointType | null
}

function headlessHint(): string {
  return isCurrentBrowserHeadless()
    ? ' Trình duyệt đang chạy ẩn — nếu bị chặn, hãy tắt "Chạy ẩn" trong Cài đặt rồi thử lại.'
    : ''
}

/** Bấm nút theo text bằng JS evaluate — dùng khi selector không match (div thường, không role). */
async function clickByText(page: Page, text: string): Promise<boolean> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return page.evaluate(([t]: [string]): boolean => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const doc = (globalThis as any).document
    if (!doc) return false
    const els = Array.from(doc.querySelectorAll('*') as any[])
    for (const el of els) {
      if (el.textContent?.trim() === t && el.children.length === 0) {
        const r = el.getBoundingClientRect()
        if (r.width > 0 && r.height > 0) { el.click(); return true }
      }
    }
    return false
  }, [text] as [string]).catch(() => false)
}

/** Thao tác chuột/scroll giống người thật — giảm khả năng bị Facebook detect automation.
 * Click vào vị trí ngẫu nhiên trên trang, scroll nhẹ, di chuyển chuột tự nhiên. */
async function humanLikeDelay(page: Page): Promise<void> {
  // Random scroll nhẹ 30% chance
  if (Math.random() < 0.3) {
    const scrollY = randInt(-80, 80)
    await page.mouse.wheel(0, scrollY).catch(() => undefined)
    await sleep(randInt(200, 500))
  }
  // Random mouse move 40% chance
  if (Math.random() < 0.4) {
    const x = randInt(100, 600)
    const y = randInt(100, 400)
    await page.mouse.move(x, y, { steps: randInt(3, 8) }).catch(() => undefined)
    await sleep(randInt(100, 300))
  }
}

/** Click một nút với human-like behavior — di chuyển chuột đến gần nút rồi click. */
async function humanClick(page: Page, locator: ReturnType<typeof page.locator>): Promise<boolean> {
  try {
    const box = await locator.boundingBox({ timeout: 2000 })
    if (!box) return false
    // Click vào vị trí ngẫu nhiên trong nút (không phải chính giữa)
    const offsetX = randInt(Math.round(box.width * 0.2), Math.round(box.width * 0.8))
    const offsetY = randInt(Math.round(box.height * 0.2), Math.round(box.height * 0.8))
    await page.mouse.move(box.x + offsetX, box.y + offsetY, { steps: randInt(5, 12) }).catch(() => undefined)
    await sleep(randInt(80, 200))
    await page.mouse.click(box.x + offsetX, box.y + offsetY).catch(() => undefined)
    return true
  } catch {
    return false
  }
}

/** Bấm một nút một cách chắc chắn bằng JS click (tránh overlay chặn chuột). Trả về true nếu đã bấm.
 * Bỏ qua nút đang bị vô hiệu (đang xử lý/tải lên) — để vòng lặp quét lại sau thay vì bấm không tác dụng. */
async function clickButton(page: Page, selector: string): Promise<boolean> {
  const loc = page.locator(selector).first()
  if (!(await loc.count().catch(() => 0))) return false
  if (!(await loc.isVisible().catch(() => false))) return false
  if (!(await loc.isEnabled().catch(() => true))) return false
  await loc.evaluate((el) => (el as { click: () => void }).click()).catch(() => undefined)
  await sleep(randInt(1200, 2400))
  return true
}

/** Giải checkpoint cho một tài khoản. Cập nhật cookie + trạng thái vào store khi thành công. */
const MAX_CHECKPOINT_RETRIES = 2 // Retry tối đa 2 lần — nhanh hơn, không mở quá nhiều context
const RETRY_DELAY_MS = 5000 // Delay giữa các lần thử lại

/** Giải checkpoint cho một tài khoản. Cập nhật cookie + trạng thái vào store khi thành công.
 *  Tự động retry tối đa MAX_CHECKPOINT_RETRIES lần nếu thất bại (mở context mới mỗi lần). */
export async function resolveCheckpoint(account: Account, proxy?: ProxyInfo | null): Promise<ResolveCheckpointResult> {
  let lastResult: ResolveCheckpointResult | null = null
  for (let attempt = 1; attempt <= MAX_CHECKPOINT_RETRIES; attempt++) {
    if (isStopRequested()) {
      return lastResult ?? { ok: false, message: 'Đã ngừng giải checkpoint theo yêu cầu' }
    }
    if (attempt > 1) {
      addLog('info', `[${account.name}] 🔄 Retry lần ${attempt}/${MAX_CHECKPOINT_RETRIES} — chờ ${RETRY_DELAY_MS / 1000}s rồi thử lại...`)
      await sleep(RETRY_DELAY_MS)
      if (isStopRequested()) {
        return lastResult ?? { ok: false, message: 'Đã ngừng giải checkpoint theo yêu cầu' }
      }
    }
    lastResult = await resolveCheckpointOnce(account, proxy)
    // Thành công, bị banned, đang review, cookie chết, hoặc 956 (đã giữ cửa sổ mở) → không retry
    if (
      lastResult.ok ||
      lastResult.status === 'banned' ||
      lastResult.status === 'review' ||
      lastResult.status === 'dead' ||
      lastResult.checkpointType === '956'
    ) {
      return lastResult
    }
    addLog('warn', `[${account.name}] Lần ${attempt} thất bại: ${lastResult.message}`)
  }
  return lastResult!
}

/** Giải checkpoint 1 lần duy nhất (không retry). */
async function resolveCheckpointOnce(account: Account, proxy?: ProxyInfo | null): Promise<ResolveCheckpointResult> {
  return withSlot(async () => {
    let ctx: BrowserContext | null = null
    // Cửa sổ đang được giữ mở để chờ mở khóa 956 thủ công — không đóng trong finally
    let keepOpen = false
    let autoClosePopups = true
    try {
      // ★ Đóng cửa sổ trình duyệt cũ của acc này (nếu có) để tránh 1 account mở 2 Chrome
      closeExistingOpenContext(account.id)

      // Luôn dùng Chromium bundled (camera ảo) cho checkpoint — Chrome/Edge không hỗ trợ
      // flag --use-fake-device-for-media-stream nên video selfie không hoạt động trên Chrome/Edge.
      // Chromium bundled được tải tự động nếu chưa có (ensureBundledBrowser).
      ctx = await openContext(account, proxy, { checkpoint: true })
      addLog('info', `[${account.name}] [checkpoint] Context đã mở trên Chromium`)
      const page = await ctx.newPage()
      page.setDefaultTimeout(30000)
      // Auto-accept mọi browser dialog (xin phép camera/mic, confirm, alert...) — tránh dialog
      // chặn video stream导致 countdown bị restart
      page.on('dialog', (dialog) => {
        addLog('info', `[${account.name}] [checkpoint] Auto-accept dialog: type=${dialog.type()} msg=${dialog.message().slice(0, 100)}`)
        dialog.accept().catch(() => undefined)
      })
      // Theo dõi popup mới mở — chỉ auto-close trong lúc tự động giải (không đóng tab người dùng mở khi chờ 956)
      ctx.on('page', (popup) => {
        if (!autoClosePopups) return
        addLog('info', `[${account.name}] [checkpoint] Popup mới mở: ${popup.url().slice(0, 100)}`)
        setTimeout(() => {
          if (autoClosePopups) popup.close().catch(() => undefined)
        }, 1500)
      })
      // Theo dõi sự kiện crash/close để debug
      page.on('close', () => addLog('warn', `[${account.name}] [checkpoint] PAGE CLOSED`))
      page.on('crash', () => addLog('error', `[${account.name}] [checkpoint] PAGE CRASHED`))
      ctx.on('close', () => addLog('warn', `[${account.name}] [checkpoint] CONTEXT CLOSED`))
      await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => undefined)
      addLog('info', `[${account.name}] [checkpoint] Đã tải Facebook, URL: ${page.url()}`)
      // Chờ SPA render xong — Facebook cần 3-8s để render nội dung sau khi DOM loaded
      await sleep(randInt(5000, 8000))
      // Chờ thêm nếu trang chưa render xong (kiểm tra body có nội dung không)
      const bodyLen = (await page.locator('body').innerText().catch(() => '')).length
      if (bodyLen < 100) {
        addLog('info', `[${account.name}] [checkpoint] Trang chưa render xong (body=${bodyLen}) — chờ thêm 5s...`)
        await sleep(5000)
      }

      const deadline = Date.now() + CHECKPOINT_TIMEOUT_MS
      let codeAttempts = 0
      // Đã thử nhập mật khẩu cho 956 chưa (chỉ thử 1 lần — sai mật khẩu thì không lặp vô hạn)
      let triedPassword956 = false
      // Máy trạng thái bước "nhập email mới" của 956 (chọn tùy chọn → điền email → gửi)
      let newEmailStep: 'idle' | 'option' | 'filled' = 'idle'
      // Đã thử lại từ facebook.com/hacked chưa (chỉ 1 lần) + thời điểm phát hiện 956 đầu tiên
      // (chờ ít nhất 15 giây trên tường cứng rồi mới chuyển hướng, tránh cắt ngang trang đang tải)
      let triedHacked956 = false
      let first956SeenAt = 0
      // Đã đổ log chẩn đoán DOM tường 956 chưa (chỉ 1 lần mỗi luồng — để tinh chỉnh bộ chọn nút)
      let diagnosed956 = false
      // Đã dump DOM trang checkpoint 282 chưa
      let diagnosed282 = false
      // Máy trạng thái cho luồng quay video selfie (camera ảo) ở bước xác minh danh tính
      let selfiePhase: 'idle' | 'recording' | 'submitting' = 'idle'
      // Theo dõi reload trang trong quá trình video selfie — nếu URL thay đổi giữa chừng thì đặt lại
      // selfiePhase để vòng lặp bắt đầu lại từ đầu
      let lastUrl = ''
      // Thời điểm bấm nút Start gần nhất — dùng để chống bấm lại quá nhanh (gây reload giữa countdown)
      let lastStartClickAt = 0
      // Đã chọn phương thức video selfie chưa (tránh chọn đi chọn lại mỗi vòng lặp)
      let videoMethodSelected = false
      let lastVideoMethodClickAt = 0
      // Loại checkpoint đã log — chỉ ghi 1 lần mỗi khi loại thay đổi để log không lặp
      let loggedType: CheckpointType | null = null
      let loopCount = 0 // Đếm số vòng lặp để thêm human-like delay định kỳ

      while (Date.now() < deadline) {
        loopCount++
        // Người dùng bấm "Dừng" — thoát ngay, không quét tiếp
        if (isStopRequested()) {
          addLog('warn', `[${account.name}] Đã ngừng giải checkpoint theo yêu cầu`)
          return { ok: false, message: 'Đã ngừng giải checkpoint theo yêu cầu' }
        }
        // Kiểm tra page còn sống không trước khi thao tác
        if (page.isClosed()) {
          addLog('warn', `[${account.name}] [checkpoint] Page đã bị đóng — thoát`)
          break
        }
        const state = await detectState(page)
        const url = page.url().toLowerCase()
        const bodyText = (await page.locator('body').innerText().catch(() => '')).slice(0, 6000)
        // Human-like delay mỗi 3 vòng lặp để tránh bị detect automation
        if (loopCount % 3 === 0) await humanLikeDelay(page)

        // Phát hiện reload trang trong quá trình video selfie: CHỈ dùng URL thay đổi làm tín hiệu
        // reload thực sự. Body length thay đổi quá nhạy — countdown overlay / giao diện thay đổi
        // giữa các bước cũng bị nhầm là reload → gây bấm Start nhiều lần → lỗi.
        if (selfiePhase !== 'idle') {
          const currentUrl = page.url()
          if (lastUrl && lastUrl !== currentUrl) {
            addLog('warn', `[${account.name}] Phát hiện reload trang khi đang quay video selfie (URL: ${lastUrl} → ${currentUrl}) — đặt lại quy trình`)
            selfiePhase = 'idle'
          }
          lastUrl = currentUrl
        }
        const codeInput = await findTwoFaInput(page).catch((err) => { addLog('warn', `[${account.name}] [checkpoint] findTwoFaInput error: ${err instanceof Error ? err.message : String(err)}`); return null })
        // Nhận diện loại checkpoint từ nội dung trang (282: xác minh danh tính / 956: nghi bị hack).
        // Trang có ô nhập mã vẫn được xử lý chung ở nhánh bên dưới (đọc mã email — phục vụ 282)
        const cpType = detectCheckpointType(bodyText)
        if (cpType && cpType !== loggedType) {
          loggedType = cpType
          addLog('info', `[${account.name}] Phát hiện checkpoint ${cpType}`)
        }
        if (cpType === '956' && first956SeenAt === 0) first956SeenAt = Date.now()

        // Checkpoint 956 (nghi bị hack): thử mở khóa tự động KHÔNG cần thiết bị từng dùng nếu:
        //  a) Trang yêu cầu nhập lại mật khẩu để xác nhận chủ tài khoản → điền mật khẩu đã lưu
        //  b) Facebook hỏi "email mới / email khác" để gửi mã khôi phục → tự điền email đang đọc được
        //     hộp thư (email + mật khẩu email) → mã về hộp thư và được nhập tự động ở nhánh bên dưới
        // Chỉ tự điền khi KHÔNG ở trang đăng nhập — tránh điền nhầm vào form login khi flow bị chuyển hướng
        if (cpType === '956' && !url.includes('/login') && !url.includes('login.php')) {
          // a) Thử mở khóa bằng mật khẩu đã lưu (chỉ 1 lần — sai mật khẩu thì không lặp vô hạn)
          if (account.fbPassword && !triedPassword956) {
            const pwInput = page.locator('input[type="password"]:visible').first()
            if ((await pwInput.count().catch(() => 0)) > 0) {
              triedPassword956 = true
              addLog('info', `[${account.name}] Checkpoint 956 — đang thử mở khóa bằng mật khẩu đã lưu...`)
              // Human-like typing cho mật khẩu
              await pwInput.click({ timeout: 3000 }).catch(() => undefined)
              await sleep(randInt(150, 400))
              for (const ch of account.fbPassword) {
                await page.keyboard.type(ch).catch(() => undefined)
                await sleep(randInt(30, 120))
              }
              await sleep(randInt(600, 1200))
              await robustSubmit(page, page.locator(SUBMIT_SELECTOR).first())
              await sleep(randInt(5000, 8000))
              continue
            }
          }
          // b) Điền "email mới" để nhận mã khôi phục — chỉ khi đọc được hộp thư của email đó
          if (account.email && account.emailPassword) {
            if (newEmailStep === 'idle' && (await clickButton(page, NEW_EMAIL_OPTION_SELECTOR))) {
              newEmailStep = 'option'
              addLog('info', `[${account.name}] Checkpoint 956 — đã chọn dùng email khác để nhận mã khôi phục`)
              continue
            }
            if (newEmailStep !== 'filled') {
              const emailInput = page.locator(NEW_EMAIL_INPUT_SELECTOR).first()
              if ((await emailInput.count().catch(() => 0)) > 0) {
                await emailInput.fill(account.email).catch(() => undefined)
                // Chỉ đánh dấu đã điền khi ô nhập thực sự nhận đúng email — điền trượt thì thử lại vòng sau
                const gotValue = await emailInput.inputValue().catch(() => '')
                if (gotValue !== account.email) continue
                newEmailStep = 'filled'
                addLog('info', `[${account.name}] Checkpoint 956 — đã điền ${account.email} để Facebook gửi mã khôi phục...`)
                await sleep(randInt(600, 1200))
                await robustSubmit(page, page.locator(SUBMIT_SELECTOR).first())
                await sleep(randInt(5000, 8000))
                continue
              }
            }
          }
        }

        // Đã vào trang chủ với phiên hợp lệ → giải thành công
        if (state === 'live' && !url.includes('checkpoint') && !url.includes('login')) {
          const cookies = cookiesToItems(await ctx.cookies())
          const cur = getAccount(account.id)
          if (cur) {
            upsertAccount({ ...cur, cookies, status: 'live', checkpointType: null, lastCheck: Date.now(), error: undefined })
          }
          addLog('success', `[${account.name}] Đã giải checkpoint — acc hoạt động trở lại`)
          return { ok: true, message: 'Đã giải checkpoint — acc hoạt động trở lại', cookies }
        }
        if (state === 'banned') {
          const cur = getAccount(account.id)
          if (cur) upsertAccount({ ...cur, status: 'banned', checkpointType: null, lastCheck: Date.now(), error: 'Acc bị vô hiệu hóa' })
          addLog('warn', `[${account.name}] Acc bị vô hiệu hóa/khóa — không thể giải checkpoint`)
          return { ok: false, status: 'banned', message: 'Acc bị vô hiệu hóa — không giải được' }
        }
        // Với 956 (nghi bị hack) KHÔNG trả về 'dead' sớm — luồng khôi phục (email/giấy tờ/hacked) vẫn
        // chạy được khi chưa đăng nhập; để chạy tiếp tới bước giữ cửa sổ thay vì kết thúc luôn
        if (state === 'dead' && loggedType !== '956') {
          // ★ Thử login lại TRONG checkpoint nếu có mật khẩu (dùng loginWithPasswordUnlocked để không deadlock withSlot)
          if (account.fbPassword && (account.uid || account.email) && !triedPassword956) {
            triedPassword956 = true
            addLog('info', `[${account.name}] Cookie chết — thử đăng nhập lại bằng mật khẩu TRONG checkpoint...`)
            const loginRes = await loginWithPasswordUnlocked(account, proxy, { closeAfterLogin: true })
            if (loginRes.ok && loginRes.cookies?.length) {
              const pwCookies = loginRes.cookies.map((c: CookieItem) => ({
                name: c.name, value: c.value, domain: c.domain || '.facebook.com',
                path: c.path || '/', httpOnly: c.httpOnly, secure: c.secure,
                sameSite: c.sameSite as 'Strict' | 'Lax' | 'None'
              }))
              await ctx.addCookies(pwCookies).catch(() => undefined)
              addLog('info', `[${account.name}] Đã cập nhật cookie mới vào context — tiếp tục giải checkpoint`)
              const cur = getAccount(account.id)
              if (cur) upsertAccount({ ...cur, cookies: loginRes.cookies })
              await sleep(randInt(3000, 5000))
              continue
            } else {
              addLog('warn', `[${account.name}] Login lại thất bại trong checkpoint: ${loginRes.message}`)
            }
          }
          addLog('warn', `[${account.name}] Cookie không còn hiệu lực — không thể giải checkpoint`)
          return {
            ok: false,
            status: 'dead',
            message: 'Cookie không còn hiệu lực — hãy đăng nhập lại để lấy cookie mới rồi thử giải checkpoint'
          }
        }

        // Đã gửi thông tin xác minh (video selfie / mã) — Facebook đang xem xét, acc sẽ tự mở lại sau
        if (REVIEW_RE.test(bodyText)) {
          const cur = getAccount(account.id)
          if (cur) {
            upsertAccount({ ...cur, status: 'review', checkpointType: null, lastCheck: Date.now(), error: 'Chờ Facebook xét duyệt' })
          }
          addLog('success', `[${account.name}] Đã gửi thông tin xác minh — chờ Facebook xét duyệt (acc sẽ tự mở lại)`)
          return {
            ok: true,
            status: 'review',
            message: 'Đã gửi thông tin xác minh — chờ Facebook xét duyệt. Acc sẽ tự hoạt động trở lại sau khi duyệt.'
          }
        }

        // Có ô nhập mã xác minh → đọc mã từ email và điền
        if (codeInput) {
          if (codeAttempts >= MAX_CODE_ATTEMPTS) {
            addLog('warn', `[${account.name}] Đã thử nhập mã ${MAX_CODE_ATTEMPTS} lần không thành công — dừng lại để tránh khóa acc`)
            return {
              ok: false,
              status: 'checkpoint',
              checkpointType: loggedType ?? account.checkpointType ?? '282',
              message: `Đã thử ${MAX_CODE_ATTEMPTS} lần không thành công — cần xử lý thủ công.${headlessHint()}`
            }
          }
          codeAttempts += 1
          addLog('info', `[${account.name}] Facebook yêu cầu mã xác minh — đang đọc mã từ email...`)
          // Human-like delay trước khi nhập mã
          await humanLikeDelay(page)
          // Không chờ email lâu hơn thời gian còn lại của phiên giải
          const remaining = deadline - Date.now()
          const got = await readVerificationCode(account, Math.min(EMAIL_READ_TIMEOUT_MS, Math.max(10_000, remaining)))
          if (!got.code) {
            // Thử bấm "Resend code" / "Gửi lại mã" nếu không nhận được mã
            const resendClicked = await clickButton(page, [
              'div[role="button"]:has-text("Resend")', 'div[role="button"]:has-text("Gửi lại")',
              'div[role="button"]:has-text("resend")', 'div[role="button"]:has-text("didn\'t receive")',
              'div[role="button"]:has-text("Không nhận")', 'a:has-text("Resend code")',
              'a:has-text("Gửi lại mã")', 'a:has-text("resend")',
              'button:has-text("Resend")', 'button:has-text("Gửi lại")'
            ].join(', '))
            if (resendClicked) {
              addLog('info', `[${account.name}] Đã bấm gửi lại mã — chờ email mới...`)
              await sleep(randInt(3000, 5000))
              // Thử đọc lại mã lần nữa sau khi gửi lại
              const retry = await readVerificationCode(account, Math.min(EMAIL_READ_TIMEOUT_MS, Math.max(10_000, remaining)))
              if (retry.code) {
                addLog('info', `[${account.name}] Đã nhận mã sau khi gửi lại — đang nhập...`)
                await codeInput.fill(retry.code)
                await sleep(randInt(600, 1400))
                await robustSubmit(page, page.locator(SUBMIT_SELECTOR).first())
                await sleep(randInt(5000, 8000))
                continue
              }
            }
            addLog('warn', `[${account.name}] ${got.error ?? 'Không đọc được mã từ email'}`)
            return {
              ok: false,
              status: 'checkpoint',
              checkpointType: loggedType ?? account.checkpointType ?? '282',
              message: `${got.error ?? 'Không đọc được mã từ email'}.${headlessHint()}`
            }
          }
          addLog('info', `[${account.name}] Đã nhận mã từ email — đang nhập...`)
          // Human-like typing: nhập mã từ từ
          await codeInput.click({ timeout: 3000 }).catch(() => undefined)
          await sleep(randInt(200, 400))
          for (const ch of got.code) {
            await page.keyboard.type(ch).catch(() => undefined)
            await sleep(randInt(50, 150))
          }
          await sleep(randInt(800, 1600))
          await robustSubmit(page, page.locator(SUBMIT_SELECTOR).first())
          await sleep(randInt(5000, 8000))
          continue
        }

        // Ưu tiên xác minh bằng email (tỉ lệ sống cao nhất) khi acc có email + mật khẩu email
        const hasEmailCreds = !!(account.email && account.emailPassword)
        if (hasEmailCreds && (await clickButton(page, EMAIL_OPTION_SELECTOR))) {
          addLog('info', `[${account.name}] Đã chọn xác minh bằng email`)
          continue
        }

        // Bước "Xác Minh Danh Tính" (checkpoint 282): dự phòng bằng video selfie (camera ảo)
        if (IDENTITY_RE.test(bodyText)) {
          // Chẩn đoán (1 lần): dump tất cả buttons/links/radios trên trang để debug
          if (!diagnosed282) {
            diagnosed282 = true
            const allButtons = await page.locator('div[role="button"], button').evaluateAll((els) =>
              els.slice(0, 30).map((el) => ({
                tag: el.tagName,
                text: (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 100),
                role: el.getAttribute('role'),
                ariaLabel: el.getAttribute('aria-label') || ''
              })).filter(e => e.text)
            ).catch(() => [])
            const allRadios = await page.locator('div[role="radio"], input[type="radio"], label').evaluateAll((els) =>
              els.slice(0, 15).map((el) => ({
                tag: el.tagName,
                text: (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 100),
                role: el.getAttribute('role') || ''
              })).filter(e => e.text)
            ).catch(() => [])
            const allLinks = await page.locator('a:visible').evaluateAll((els) =>
              els.slice(0, 15).map((el) => ({
                text: (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 80),
                href: el.getAttribute('href') || ''
              })).filter(e => e.text)
            ).catch(() => [])
            addLog('warn', `[${account.name}] [checkpoint 282 dump] buttons=${JSON.stringify(allButtons)} radios=${JSON.stringify(allRadios)} links=${JSON.stringify(allLinks)}`)
          }
          // Facebook hỏi cách xác nhận → chọn video selfie (chỉ khi không có email để xác minh —
          // tránh bấm nhầm trong lúc trang chuyển sau khi đã chọn email)
          if (!hasEmailCreds && !videoMethodSelected) {
            const sinceLastMethod = Date.now() - lastVideoMethodClickAt
            // Cooldown 8s — nếu vừa bấm rồi thì bỏ qua
            if (sinceLastMethod >= 8000 || lastVideoMethodClickAt === 0) {
              // Thử click bằng page.click (chuột thực) trước — el.click() đôi khi không trigger React event
              const methodLoc = page.locator(VIDEO_METHOD_SELECTOR).first()
              if ((await methodLoc.count().catch(() => 0)) > 0 && (await methodLoc.isVisible().catch(() => false))) {
                addLog('info', `[${account.name}] Đang chọn video selfie (page.click)...`)
                await methodLoc.click({ timeout: 5000 }).catch(async () => {
                  // Fallback: dùng el.click() nếu page.click không được
                  addLog('info', `[${account.name}] page.click thất bại — thử el.click()`)
                  await methodLoc.evaluate((el) => (el as { click: () => void }).click()).catch(() => undefined)
                })
                lastVideoMethodClickAt = Date.now()
                videoMethodSelected = true
                addLog('info', `[${account.name}] Đã chọn phương thức video selfie — chờ trang chuyển...`)
                await sleep(5000) // Đợi Facebook xử lý và chuyển trang
                continue
              }
            } else {
              // Vừa bấm rồi nhưng trang chưa chuyển — thử bấm Continue
              addLog('info', `[${account.name}] Đã chọn video selfie ${Math.round(sinceLastMethod / 1000)}s trước — thử bấm Continue...`)
            }
          }
          // Sau khi chọn video selfie, thử bấm Continue để sang bước tiếp
          if (videoMethodSelected || lastVideoMethodClickAt > 0) {
            if (await clickButton(page, CONTINUE_SELECTOR)) {
              addLog('info', `[${account.name}] Đã bấm Tiếp tục (sau khi chọn video selfie)`)
              videoMethodSelected = true
              await sleep(3000)
              continue
            }
          }
          // --- Debug: quét tất cả nút trên trang để biết chính xác Facebook đang hiện gì ---
          const selfieButtons = await page.locator('div[role="button"], button, a[role="button"]').evaluateAll((els) =>
            els.filter((el) => {
              const r = (el as unknown as { getBoundingClientRect: () => { width: number; height: number } }).getBoundingClientRect()
              return r.width > 0 && r.height > 0
            }).slice(0, 20).map((el) => ({
              text: (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 80),
              tag: el.tagName,
              disabled: !!(el as unknown as { disabled?: boolean }).disabled,
              visible: (el as unknown as { offsetParent: unknown }).offsetParent !== null
            }))
          ).catch(() => [])
          addLog('info', `[${account.name}] [selfie] phase=${selfiePhase} buttons=${JSON.stringify(selfieButtons)}`)
          addLog('info', `[${account.name}] [selfie] body(500)=${bodyText.replace(/\s+/g, ' ').slice(0, 500)}`)

          // Bước 0: Đóng dialog hướng dẫn ("OK" / "Got it" / "Đã hiểu") nếu có
          if (selfiePhase === 'idle' && (await clickButton(page, DIALOG_DISMISS_SELECTOR))) {
            addLog('info', `[${account.name}] Đã đóng dialog hướng dẫn`)
            await sleep(randInt(1000, 2000))
            continue
          }
          if (selfiePhase === 'idle') {
            // Chống bấm Start lại quá nhanh — nếu vừa bấm <15s trước thì bỏ qua
            const sinceLastStart = Date.now() - lastStartClickAt
            if (sinceLastStart < 15000 && lastStartClickAt > 0) {
              addLog('info', `[${account.name}] Vừa bấm Start ${Math.round(sinceLastStart / 1000)}s trước — chờ thêm...`)
              await sleep(3000)
              continue
            }
            if (await clickButton(page, VIDEO_START_SELECTOR)) {
              addLog('info', `[${account.name}] Đã bấm bắt đầu (quay/chụp video selfie)...`)
              selfiePhase = 'recording'
              lastStartClickAt = Date.now()
              // Chờ camera ảo khởi động + countdown 3-2-1 + thời gian quay/chụp
              // CHIA NHỎ thành các khoảng 2s — trong mỗi khoảng kiểm tra và đóng popup
              // nếu có (Facebook hay hiện popup hướng dẫn / xin phép giữa countdown → gây restart)
              // Total ~30s (clickButton đã sleep ~1.5s + 12×2s) — đủ thời gian cho Facebook ghi video
              const POPUP_DISMISS_ONLY = [
                'div[role="dialog"] button:has-text("OK")',
                'div[role="dialog"] button:has-text("Got it")',
                'div[role="dialog"] button:has-text("Đã hiểu")',
                'div[role="dialog"] button:has-text("Close")',
                'div[role="dialog"] button:has-text("Đóng")',
                'div[role="dialog"] div[role="button"]:has-text("OK")',
                'div[role="dialog"] div[role="button"]:has-text("Got it")',
                'div[role="dialog"] div[role="button"]:has-text("Đã hiểu")',
                'div[role="dialog"] div[role="button"]:has-text("Close")',
                'div[role="dialog"] div[role="button"]:has-text("Đóng")'
              ].join(', ')
              for (let i = 0; i < 20; i++) {
                await sleep(2000)
                // Kiểm tra page còn sống
                if (page.isClosed()) break
                const bodyNow = (await page.locator('body').innerText().catch(() => '')).slice(0, 3000)
                // ★ Nếu video selfie đã hoàn thành → bấm Upload ngay, KHÔNG chờ hết loop
                if (/video selfie complete|selfie.*complete|video tự quay.*hoàn thành|video selfie done/i.test(bodyNow)) {
                  addLog('info', `[${account.name}] [selfie] Video selfie complete detected trong loop (iteration ${i}) — bấm Upload...`)
                  selfiePhase = 'submitting'
                  lastStartClickAt = 0
                  // ★★★ Bấm Upload bằng nhiều cách ★★★
                  let uploaded = await clickByText(page, 'Upload')
                  if (!uploaded) uploaded = await clickByText(page, 'Tải lên')
                  if (!uploaded) uploaded = await clickByText(page, 'Use this video')
                  if (!uploaded) uploaded = await clickButton(page, VIDEO_NEXT_SELECTOR)
                  if (!uploaded) {
                    // Fallback: dùng page.evaluate tìm + click element có text Upload/Tải lên
                    uploaded = await page.evaluate((): boolean => {
                      const all = document.querySelectorAll('button, div[role="button"], div, a, span')
                      for (const el of Array.from(all)) {
                        const text = (el.textContent ?? '').trim()
                        if ((text === 'Upload' || text === 'Tải lên' || text === 'Upload video' || text === 'Use this video' || text === 'Dùng video này') &&
                            el.children.length <= 2) {
                          const r = el.getBoundingClientRect()
                          if (r.width > 0 && r.height > 0 && r.width < 300) {
                            (el as HTMLElement).click()
                            return true
                          }
                        }
                      }
                      return false
                    }).catch(() => false)
                  }
                  addLog('info', `[${account.name}] [selfie] Upload result=${uploaded}`)
                  await sleep(5000)
                  break
                }
                // Đóng popup overlay (nếu có) — chỉ bấm nút dismiss an toàn (OK/Got it/Close),
                // KHÔNG bấm Continue/Start để tránh restart countdown
                const dialogLoc = page.locator(POPUP_DISMISS_ONLY).first()
                if ((await dialogLoc.count().catch(() => 0)) > 0 && (await dialogLoc.isVisible().catch(() => false))) {
                  addLog('info', `[${account.name}] [selfie] Popup detected — dismissing (iteration ${i})`)
                  await dialogLoc.evaluate((el) => (el as { click: () => void }).click()).catch(() => undefined)
                  await sleep(500)
                }
                // Kiểm tra thêm dialog role="dialog" có nút nào khác không
                const anyDialogBtn = page.locator('div[role="dialog"]').first()
                if ((await anyDialogBtn.count().catch(() => 0)) > 0) {
                  const dialogText = await anyDialogBtn.innerText().catch(() => '')
                  addLog('info', `[${account.name}] [selfie] Dialog đang mở: ${dialogText.replace(/\s+/g, ' ').slice(0, 200)}`)
                }
              }
              continue
            }
          } else if (selfiePhase === 'recording') {
            // Kiểm tra xem trang còn ở bước video selfie không (không bị reload)
            const stillOnVideoPage = IDENTITY_RE.test(bodyText) || page.url().toLowerCase().includes('checkpoint')
            if (!stillOnVideoPage) {
              addLog('warn', `[${account.name}] Đã rời khỏi trang video selfie — đặt lại quy trình`)
              selfiePhase = 'idle'
              continue
            }
            // Facebook hiện "Video selfie complete" → video đã xong, chuyển sang bước Upload
            if (/video selfie complete|selfie.*complete|video tự quay.*hoàn thành/i.test(bodyText)) {
              addLog('info', `[${account.name}] [selfie] Video selfie complete detected — chuyển sang submitting`)
              selfiePhase = 'submitting'
              await sleep(1000)
              continue
            }
            // Thử bấm nút dừng quay (nếu có — video chưa tự dừng)
            if (await clickButton(page, VIDEO_STOP_SELECTOR)) {
              addLog('info', `[${account.name}] Đã dừng quay — đang xử lý video...`)
              selfiePhase = 'submitting'
              await sleep(3000)
              continue
            }
            // Video tự dừng — thử bấm Upload/Submit/Next/Tải lên
            let uploadedInRecording = await clickByText(page, 'Upload')
            if (!uploadedInRecording) uploadedInRecording = await clickByText(page, 'Tải lên')
            if (!uploadedInRecording) uploadedInRecording = await clickByText(page, 'Submit')
            if (!uploadedInRecording) uploadedInRecording = await clickByText(page, 'Use this video')
            if (!uploadedInRecording) uploadedInRecording = await clickByText(page, 'Dùng video này')
            if (!uploadedInRecording) uploadedInRecording = await clickButton(page, VIDEO_NEXT_SELECTOR)
            if (!uploadedInRecording) {
              // Fallback: page.evaluate
              uploadedInRecording = await page.evaluate((): boolean => {
                const all = document.querySelectorAll('button, div[role="button"], div, a, span')
                for (const el of Array.from(all)) {
                  const text = (el.textContent ?? '').trim()
                  if ((text === 'Upload' || text === 'Tải lên' || text === 'Use this video' || text === 'Dùng video này') &&
                      el.children.length <= 2) {
                    const r = el.getBoundingClientRect()
                    if (r.width > 0 && r.height > 0 && r.width < 300) {
                      (el as HTMLElement).click()
                      return true
                    }
                  }
                }
                return false
              }).catch(() => false)
            }
            if (uploadedInRecording) {
              addLog('info', `[${account.name}] [selfie] Đã bấm Upload (recording branch)`)
              selfiePhase = 'idle'
              await sleep(5000)
              continue
            }
            // Đang chờ countdown/quay — chờ rồi quét lại
            await sleep(2000)
          } else if (selfiePhase === 'submitting') {
            // Kiểm tra xem trang còn ở bước video selfie không (không bị reload)
            const stillOnVideoPage = IDENTITY_RE.test(bodyText) || page.url().toLowerCase().includes('checkpoint')
            if (!stillOnVideoPage) {
              addLog('warn', `[${account.name}] Đã rời khỏi trang video selfie khi đang gửi — đặt lại quy trình`)
              selfiePhase = 'idle'
              continue
            }

            // ★★★ STRATEGY 1: Tìm Upload trong dialog (nhiều selector khác nhau) ★★★
            const uploadSelectors = [
              'div[role="dialog"] div[role="button"]:has-text("Upload")',
              'div[role="dialog"] button:has-text("Upload")',
              'div[role="dialog"]:has-text("Video selfie complete") div:has-text("Upload")',
              'div[role="dialog"]:has-text("Upload") >> text=Upload',
              // Bổ sung: nút Upload/Tải lên ngoài dialog
              'button:has-text("Upload")',
              'button:has-text("Tải lên")',
              'button:has-text("Use this video")',
              'button:has-text("Dùng video này")',
              'button:has-text("Sử dụng video này")',
              'div[role="button"]:has-text("Upload")',
              'div[role="button"]:has-text("Tải lên")',
              'div[role="button"]:has-text("Use this video")',
              'div[role="button"]:has-text("Dùng video này")'
            ]
            let uploadClicked = false
            for (const sel of uploadSelectors) {
              const btn = page.locator(sel).first()
              const cnt = await btn.count().catch(() => 0)
              if (cnt > 0) {
                const vis = await btn.isVisible().catch(() => false)
                if (vis) {
                  addLog('info', `[${account.name}] [selfie] Upload selector match: ${sel.slice(0, 60)}...`)
                  await btn.click({ timeout: 5000 }).catch(async () => {
                    await btn.evaluate((el) => (el as { click: () => void }).click()).catch(() => undefined)
                  })
                  addLog('info', `[${account.name}] [selfie] Đã bấm Upload (selector)`)
                  uploadClicked = true
                  break
                }
              }
            }

            // ★★★ STRATEGY 2: clickByText Upload/Tải lên ★★★
            if (!uploadClicked) {
              if (await clickByText(page, 'Upload')) {
                addLog('info', `[${account.name}] [selfie] Đã bấm Upload (clickByText)`)
                uploadClicked = true
              } else if (await clickByText(page, 'Tải lên')) {
                addLog('info', `[${account.name}] [selfie] Đã bấm Tải lên (clickByText)`)
                uploadClicked = true
              }
            }

            // ★★★ STRATEGY 3: videoNextSelector ★★★
            if (!uploadClicked && (await clickButton(page, VIDEO_NEXT_SELECTOR))) {
              addLog('info', `[${account.name}] Đã gửi video selfie (VIDEO_NEXT fallback)`)
              uploadClicked = true
            }

            // ★★★ STRATEGY 4: page.evaluate — tìm BẤT KỲ element nào có text Upload/Tải lên ★★★
            if (!uploadClicked) {
              uploadClicked = await page.evaluate((): boolean => {
                const all = document.querySelectorAll('button, div[role="button"], div, a, span')
                for (const el of Array.from(all)) {
                  const text = (el.textContent ?? '').trim()
                  if ((text === 'Upload' || text === 'Tải lên' || text === 'Upload video' || text === 'Use this video' || text === 'Dùng video này') &&
                      el.children.length <= 2) {
                    const r = el.getBoundingClientRect()
                    if (r.width > 0 && r.height > 0 && r.width < 300) {
                      (el as HTMLElement).click()
                      return true
                    }
                  }
                }
                return false
              }).catch(() => false)
              if (uploadClicked) addLog('info', `[${account.name}] [selfie] Đã bấm Upload (page.evaluate)`)
            }

            if (uploadClicked) {
              selfiePhase = 'idle'
              // ★ Sau khi bấm Upload, chờ Facebook xử lý + kiểm tra trạng thái review
              // Tăng từ 8 lên 12 lần (~36s) — Facebook cần thời gian xử lý video selfie
              addLog('info', `[${account.name}] [selfie] Đã bấm Upload — chờ Facebook xử lý...`)
              for (let w = 0; w < 12; w++) {
                if (isStopRequested()) break
                await sleep(3000)
                if (page.isClosed()) break
                const bodyAfter = (await page.locator('body').innerText().catch(() => '')).slice(0, 4000)
                const urlAfter = page.url().toLowerCase()
                const freshState = await detectState(page)
                // Kiểm tra trang đã chuyển sang "đang xét duyệt"
                if (REVIEW_RE.test(bodyAfter)) {
                  const cur = getAccount(account.id)
                  if (cur) {
                    upsertAccount({ ...cur, status: 'review', checkpointType: null, lastCheck: Date.now(), error: 'Chờ Facebook xét duyệt' })
                  }
                  addLog('success', `[${account.name}] Đã gửi video selfie — chờ Facebook xét duyệt`)
                  return { ok: true, status: 'review', message: 'Đã gửi video selfie — chờ Facebook xét duyệt. Acc sẽ tự hoạt động trở lại sau khi duyệt.' }
                }
                // Kiểm tra trang đã về live chưa
                if (freshState === 'live' || (!urlAfter.includes('checkpoint') && !IDENTITY_RE.test(bodyAfter) && bodyAfter.length > 200)) {
                  // Có thể đã về trang chủ hoặc trang khác — kiểm tra cookie live
                  const cookies = cookiesToItems(await ctx.cookies())
                  const hasSession = cookies.some((c) => c.name === 'c_user' && c.value)
                  if (hasSession) {
                    const cur = getAccount(account.id)
                    if (cur) {
                      upsertAccount({ ...cur, cookies, status: 'live', checkpointType: null, lastCheck: Date.now(), error: undefined })
                    }
                    addLog('success', `[${account.name}] Acc đã hoạt động trở lại sau khi upload`)
                    return { ok: true, message: 'Acc đã hoạt động trở lại', cookies }
                  }
                }
                // Đang tải lên / xử lý — chờ thêm
                if (UPLOADING_RE.test(bodyAfter)) {
                  addLog('info', `[${account.name}] [selfie] Đang tải lên/xử lý video... (${w + 1}/12)`)
                  continue
                }
              }
              continue
            }

            // Đang tải lên / xử lý video — chờ
            if (UPLOADING_RE.test(bodyText)) {
              await sleep(2500)
              continue
            }
            // ★ Retake video: Facebook hiện "Try again" / "Retake" / "Quay lại" → bấm để quay lại
            const retakeClicked = await clickButton(page, [
              'div[role="button"]:has-text("Try again")', 'div[role="button"]:has-text("Retake")',
              'div[role="button"]:has-text("Quay lại")', 'div[role="button"]:has-text("Thử lại")',
              'button:has-text("Try again")', 'button:has-text("Retake")',
              'button:has-text("Quay lại")', 'button:has-text("Thử lại")'
            ].join(', '))
            if (retakeClicked) {
              addLog('info', `[${account.name}] [selfie] Facebook yêu cầu quay lại — đặt lại selfiePhase`)
              selfiePhase = 'idle'
              videoMethodSelected = false
              await sleep(randInt(2000, 4000))
              continue
            }
            // Chưa bấm được — debug log rồi chờ
            addLog('warn', `[${account.name}] [selfie] Chưa tìm thấy nút Upload/Retake (phase=submitting) — chờ 3s`) 
            await sleep(3000)
          }
          // Chưa thấy nút quay / đang ở giữa bước — bấm Tiếp tục để vào bước kế tiếp
          // CHỈ bấm Continue khi selfiePhase='idle' (chưa bắt đầu quay)
          // Trong recording/submitting mà bấm Continue sẽ gây reload trang
          if (selfiePhase === 'idle' && (await clickButton(page, CONTINUE_SELECTOR))) {
            addLog('info', `[${account.name}] Đã bấm Tiếp tục (bước xác minh danh tính)`)
            continue
          }
          // Nút Tiếp tục chưa bấm được mà trang đang tải/xử lý video — chờ rồi quét lại
          if (UPLOADING_RE.test(bodyText)) {
            await sleep(2500)
            continue
          }
          await sleep(2500)
          continue
        }
        // Không còn ở bước xác minh danh tính — đặt lại máy trạng thái quay video
        selfiePhase = 'idle'
        videoMethodSelected = false

        // Bấm "gửi mã" nếu có
        if (await clickButton(page, SEND_CODE_SELECTOR)) {
          addLog('info', `[${account.name}] Đã yêu cầu Facebook gửi mã tới email`)
          continue
        }

        // Bấm nút "Tiếp tục" nếu có
        if (await clickButton(page, CONTINUE_SELECTOR)) {
          addLog('info', `[${account.name}] Đã bấm Tiếp tục (${url.slice(0, 70)})`)
          continue
        }

        // Chẩn đoán (1 lần): tường 956 không bấm được nút nào → đổ DOM thực tế (input/button/link)
        // vào log để tinh chỉnh bộ chọn nút theo giao diện Facebook hiện tại
        if (loggedType === '956' && !diagnosed956 && !url.includes('/login') && !url.includes('login.php')) {
          diagnosed956 = true
          const inputs = await page
            .locator('input:visible')
            .evaluateAll((els) =>
              els.slice(0, 15).map((el) => {
                const e = el as unknown as { id?: string | null; name?: string | null; type?: string | null; placeholder?: string | null }
                return { id: e.id || '', name: e.name || '', type: e.type || '', placeholder: e.placeholder || '' }
              })
            )
            .catch(() => [])
          const buttons = await page
            .getByRole('button')
            .evaluateAll((els) =>
              els
                .slice(0, 25)
                .map((el) => (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 70))
                .filter(Boolean)
            )
            .catch(() => [])
          const links = await page
            .locator('a:visible')
            .evaluateAll((els) =>
              els
                .slice(0, 15)
                .map((el) => (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 60))
                .filter(Boolean)
            )
            .catch(() => [])
          addLog(
            'warn',
            `[${account.name}] Chẩn đoán tường 956: inputs=${JSON.stringify(inputs)} buttons=${JSON.stringify(buttons)} links=${JSON.stringify(links)}`
          )
        }

        // Tường cứng 956 (không bấm được nút email/mã nào): thử lại từ facebook.com/hacked — luồng khôi
        // phục chính thức của Facebook đôi khi hiện thêm tùy chọn email/giấy tờ thay vì màn hình kẹt cứng
        if (loggedType === '956' && !triedHacked956 && first956SeenAt > 0 && Date.now() - first956SeenAt >= 15000) {
          triedHacked956 = true
          addLog('info', `[${account.name}] Tường 956 không có nút email/mã — thử lại từ https://www.facebook.com/hacked/...`)
          await page
            .goto('https://www.facebook.com/hacked/', { waitUntil: 'domcontentloaded', timeout: 45000 })
            .catch(() => undefined)
          await sleep(randInt(3500, 5500))
          continue
        }

        // Chưa có gì để bấm (có thể đang chờ email / trang tải) — quét lại
        await sleep(2500)
      }

      // Checkpoint 956 chưa tự mở khóa được → GIỮ cửa sổ trình duyệt mở và chờ người dùng mở khóa bằng
      // thiết bị từng dùng; app tự thu cookie + cập nhật trạng thái live ngay khi mở khóa xong
      if (loggedType === '956' && ctx) {
        autoClosePopups = false
        keepOpen = true
        registerOpenContext(account.id, ctx)
        addLog(
          'warn',
          `[${account.name}] Chưa tự mở khóa được checkpoint 956 — đã giữ cửa sổ trình duyệt. Trong cửa sổ này hãy chọn nhận mã qua email/số điện thoại (nếu có), hoặc dùng xác minh giấy tờ tùy thân; có thể thử lại từ https://www.facebook.com/hacked/. App sẽ tự lưu cookie khi mở khóa xong (chờ tối đa 10 phút).`
        )
        const manualUntil = Date.now() + MANUAL_956_TIMEOUT_MS
        while (Date.now() < manualUntil) {
          if (isStopRequested()) {
            return { ok: false, status: 'checkpoint', checkpointType: '956', message: 'Đã ngừng chờ mở khóa checkpoint 956 theo yêu cầu' }
          }
          // Cửa sổ đã bị đóng (người dùng đóng / nút "Đóng trình duyệt") → không còn chờ được nữa
          let pageAlive = true
          try {
            pageAlive = ctx.pages().some((p) => !p.isClosed())
          } catch {
            pageAlive = false
          }
          if (!pageAlive) {
            return {
              ok: false,
              status: 'checkpoint',
              checkpointType: '956',
              message: 'Đã đóng cửa sổ trình duyệt — checkpoint 956 chưa được mở khóa. Cần đăng nhập bằng thiết bị từng dùng.'
            }
          }
          // Có phiên sống (c_user + xs) → đã mở khóa thành công: thu cookie và cập nhật trạng thái
          let cookies: CookieItem[] = []
          try {
            cookies = cookiesToItems(await ctx.cookies())
          } catch {
            cookies = []
          }
          const hasSession =
            cookies.some((c) => c.name === 'c_user' && c.value) && cookies.some((c) => c.name === 'xs' && c.value)
          if (hasSession) {
            const cur = getAccount(account.id)
            if (cur) {
              upsertAccount({ ...cur, cookies, status: 'live', checkpointType: null, lastCheck: Date.now(), error: undefined })
            }
            addLog('success', `[${account.name}] Đã mở khóa checkpoint 956 — acc hoạt động trở lại (đã lưu cookie phiên mới)`)
            return { ok: true, message: 'Đã mở khóa checkpoint 956 — acc hoạt động trở lại', cookies }
          }
          await sleep(5000)
        }
        return {
          ok: false,
          status: 'checkpoint',
          checkpointType: '956',
          message: `Chưa mở khóa xong checkpoint 956 trong thời gian chờ — hãy mở khóa bằng thiết bị từng dùng rồi thử lại.${headlessHint()}`
        }
      }

      addLog('warn', `[${account.name}] Hết thời gian giải checkpoint — cần xử lý thủ công`)
      return {
        ok: false,
        status: 'checkpoint',
        checkpointType: loggedType ?? account.checkpointType ?? '282',
        message: `Hết thời gian (${Math.round(CHECKPOINT_TIMEOUT_MS / 60000)} phút) — checkpoint ${loggedType ?? 'không xác định'} chưa được giải.${headlessHint()}`
      }
    } catch (err) {
      const message = `Lỗi giải checkpoint: ${err instanceof Error ? err.message : String(err)}`
      addLog('error', `[${account.name}] ${message}`)
      return { ok: false, message: message.slice(0, 200) }
    } finally {
      // Cửa sổ 956 đã được đăng ký giữ mở ở phần chờ thủ công — KHÔNG đóng và KHÔNG đăng ký lại ở đây
      // (đăng ký lại context đã đóng sẽ để lại entry mồ côi trong danh sách cửa sổ đang mở)
      if (!keepOpen) {
        await safeCloseContext(ctx)
      }
    }
  })
}

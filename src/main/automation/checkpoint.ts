// ===== Giải checkpoint Facebook (282 / 952) tự động =====
// Ưu tiên xác minh theo tỉ lệ sống cao nhất (để giải nhiều acc an toàn):
//   1) Mã xác minh qua email (an toàn nhất) khi acc có email + mật khẩu email
//   2) Video selfie bằng camera ảo ở bước "Xác Minh Danh Tính" (dự phòng)
// → chờ acc về trạng thái hoạt động.

import type { BrowserContext, Page } from 'playwright-core'
import { randInt, sleep } from '../utils'
import { isCurrentBrowserHeadless, isStopRequested, openContext, withSlot } from './browser'
import { detectCheckpointType, detectState } from './actions'
import { findTwoFaInput, robustSubmit } from './login'
import { cookiesToItems } from './profile'
import { readVerificationCode } from './email'
import { addLog, getAccount, upsertAccount } from '../store'
import type { Account, AccountStatus, CheckpointType, CookieItem, ProxyInfo } from '../types'

const CHECKPOINT_TIMEOUT_MS = 300_000 // 5 phút cho một acc
const EMAIL_READ_TIMEOUT_MS = 150_000 // chờ tối đa 2.5 phút để Facebook gửi mã về email
const MAX_CODE_ATTEMPTS = 3 // tránh nhập sai mã nhiều lần (dễ khiến acc bị khóa sâu hơn)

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
  /confirm your identity|xác minh danh tính|xác nhận danh tính|identity confirmation|xác nhận danh tính của bạn|video selfie|video tự quay|record a video of yourself|quay video|selfie/i

// Trang thông báo đã gửi thông tin xác minh — Facebook đang xem xét, acc sẽ tự mở lại sau
const REVIEW_RE =
  /under review|in review|will be reviewed|video selfie.*submitted|selfie.*review|đang được xem xét|đang được xét duyệt|sẽ được xem xét|đã gửi.*video|cảm ơn.*(gửi|giúp)|thank you for (submitting|helping)/i

// Tùy chọn chọn phương thức xác minh bằng video selfie
const VIDEO_METHOD_SELECTOR = [
  'div[role="button"]:has-text("Video selfie")',
  'div[role="button"]:has-text("video tự quay")',
  'div[role="button"]:has-text("selfie")',
  'div[role="button"]:has-text("Record a video")',
  'div[role="button"]:has-text("quay video")',
  'div[role="radio"]:has-text("video")'
].join(', ')

// Nút bắt đầu quay video selfie
const VIDEO_START_SELECTOR = [
  'button:has-text("Start recording")',
  'button:has-text("Bắt đầu quay")',
  'button:has-text("Start")',
  'button:has-text("Bắt đầu")',
  'button:has-text("Turn on camera")',
  'button:has-text("Bật camera")',
  'button:has-text("Record video")',
  'button:has-text("Quay video")',
  'div[role="button"]:has-text("Bắt đầu")',
  'div[role="button"]:has-text("Start")',
  'div[role="button"]:has-text("Bật camera")'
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

// Nút gửi video sau khi quay xong (upload / dùng video / submit)
const VIDEO_NEXT_SELECTOR = [
  'button:has-text("Next")',
  'button:has-text("Submit")',
  'button:has-text("Gửi")',
  'button:has-text("Upload")',
  'button:has-text("Tải lên")',
  'button:has-text("Upload video")',
  'button:has-text("Tải video")',
  'button:has-text("Use this video")',
  'button:has-text("Dùng video này")',
  'button:has-text("Sử dụng video này")',
  'button:has-text("Hoàn tất")',
  'div[role="button"]:has-text("Next")',
  'div[role="button"]:has-text("Submit")',
  'div[role="button"]:has-text("Gửi")',
  'div[role="button"]:has-text("Upload")',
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
export async function resolveCheckpoint(account: Account, proxy?: ProxyInfo | null): Promise<ResolveCheckpointResult> {
  return withSlot(async () => {
    let ctx: BrowserContext | null = null
    try {
      ctx = await openContext(account, proxy)
      const page = await ctx.newPage()
      page.setDefaultTimeout(30000)
      await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => undefined)
      await sleep(randInt(3000, 5000))

      const deadline = Date.now() + CHECKPOINT_TIMEOUT_MS
      let codeAttempts = 0
      // Máy trạng thái cho luồng quay video selfie (camera ảo) ở bước xác minh danh tính
      let selfiePhase: 'idle' | 'recording' | 'submitting' = 'idle'
      // Loại checkpoint đã log — chỉ ghi 1 lần mỗi khi loại thay đổi để log không lặp
      let loggedType: CheckpointType | null = null

      while (Date.now() < deadline) {
        // Người dùng bấm "Dừng" — thoát ngay, không quét tiếp
        if (isStopRequested()) {
          addLog('warn', `[${account.name}] Đã ngừng giải checkpoint theo yêu cầu`)
          return { ok: false, message: 'Đã ngừng giải checkpoint theo yêu cầu' }
        }
        const state = await detectState(page)
        const url = page.url().toLowerCase()
        const bodyText = (await page.locator('body').innerText().catch(() => '')).slice(0, 6000)
        const codeInput = await findTwoFaInput(page)
        // Có ô nhập mã → gần như chắc chắn là 952 (nhập mã xác minh), tránh bị chữ chung chung đánh lệch về 282
        const cpType = codeInput ? '952' : detectCheckpointType(bodyText)
        if (cpType && cpType !== loggedType) {
          loggedType = cpType
          addLog('info', `[${account.name}] Phát hiện checkpoint ${cpType}`)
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
        if (state === 'dead') {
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
              checkpointType: loggedType,
              message: `Đã thử ${MAX_CODE_ATTEMPTS} lần không thành công — cần xử lý thủ công.${headlessHint()}`
            }
          }
          codeAttempts += 1
          addLog('info', `[${account.name}] Facebook yêu cầu mã xác minh — đang đọc mã từ email...`)
          // Không chờ email lâu hơn thời gian còn lại của phiên giải
          const remaining = deadline - Date.now()
          const got = await readVerificationCode(account, Math.min(EMAIL_READ_TIMEOUT_MS, Math.max(10_000, remaining)))
          if (!got.code) {
            addLog('warn', `[${account.name}] ${got.error ?? 'Không đọc được mã từ email'}`)
            return {
              ok: false,
              status: 'checkpoint',
              checkpointType: loggedType,
              message: `${got.error ?? 'Không đọc được mã từ email'}.${headlessHint()}`
            }
          }
          addLog('info', `[${account.name}] Đã nhận mã từ email — đang nhập...`)
          await codeInput.fill(got.code)
          await sleep(randInt(600, 1400))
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
          // Facebook hỏi cách xác nhận → chọn video selfie (chỉ khi không có email để xác minh —
          // tránh bấm nhầm trong lúc trang chuyển sau khi đã chọn email)
          if (!hasEmailCreds && (await clickButton(page, VIDEO_METHOD_SELECTOR))) {
            addLog('info', `[${account.name}] Đã chọn phương thức video selfie`)
            continue
          }
          if (selfiePhase === 'idle') {
            if (await clickButton(page, VIDEO_START_SELECTOR)) {
              addLog('info', `[${account.name}] Đang quay video selfie (camera ảo, không cần bạn quay)...`)
              selfiePhase = 'recording'
              // Chờ countdown 3-2-1 + thời gian quay (~3 giây) rồi mới dừng
              await sleep(7000)
              continue
            }
          } else if (selfiePhase === 'recording') {
            if (await clickButton(page, VIDEO_STOP_SELECTOR)) {
              addLog('info', `[${account.name}] Đã dừng quay — đang xử lý video...`)
              selfiePhase = 'submitting'
              await sleep(3000)
              continue
            }
            // Facebook tự dừng quay sau countdown — không cần bấm nút dừng, gửi luôn
            if (await clickButton(page, VIDEO_NEXT_SELECTOR)) {
              addLog('info', `[${account.name}] Video tự dừng — đã gửi, chờ xét duyệt...`)
              selfiePhase = 'idle'
              await sleep(4000)
              continue
            }
          } else if (selfiePhase === 'submitting') {
            // Thử bấm nút gửi trước — clickButton tự bỏ qua nút đang bị vô hiệu (đang tải lên)
            if (await clickButton(page, VIDEO_NEXT_SELECTOR)) {
              addLog('info', `[${account.name}] Đã gửi video selfie — chờ Facebook xét duyệt...`)
              selfiePhase = 'idle'
              await sleep(4000)
              continue
            }
            // Chưa bấm được mà trang đang tải/xử lý video — chờ rồi quét lại
            if (UPLOADING_RE.test(bodyText)) {
              await sleep(2500)
              continue
            }
          }
          // Chưa thấy nút quay / đang ở giữa bước — bấm Tiếp tục để vào bước kế tiếp
          if (await clickButton(page, CONTINUE_SELECTOR)) {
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

        // Chưa có gì để bấm (có thể đang chờ email / trang tải) — quét lại
        await sleep(2500)
      }

      addLog('warn', `[${account.name}] Hết thời gian giải checkpoint — cần xử lý thủ công`)
      return {
        ok: false,
        status: 'checkpoint',
        checkpointType: loggedType,
        message: `Hết thời gian (5 phút) — checkpoint ${loggedType ?? 'không xác định'} chưa được giải.${headlessHint()}`
      }
    } catch (err) {
      const message = `Lỗi giải checkpoint: ${err instanceof Error ? err.message : String(err)}`
      addLog('error', `[${account.name}] ${message}`)
      return { ok: false, message: message.slice(0, 200) }
    } finally {
      // Đóng trình duyệt sau khi xử lý xong (thành công hay thất bại)
      await ctx?.close().catch(() => undefined)
    }
  })
}

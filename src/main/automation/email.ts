// ===== Đọc mã xác minh từ email tài khoản qua IMAP =====
// Dùng emailPassword đã lưu (định dạng acc full) để tự lấy mã mà Facebook gửi về hộp thư
// trong luồng giải checkpoint / xác minh danh tính, rồi điền vào trang xác minh.

import { ImapFlow } from 'imapflow'
import { sleep } from '../utils'
import { isStopRequested } from './browser'
import type { Account } from '../types'

// ---- Semaphore: giới hạn kết nối IMAP đồng thời ----
// outlook.office365.com / imap.gmail.com sẽ block nếu quá nhiều kết nối cùng lúc
let _imapActive = 0
const IMAP_MAX_CONCURRENT = 2 // tối đa 2 kết nối IMAP cùng lúc
const IMAP_QUEUE: Array<() => void> = []

async function acquireImap(): Promise<void> {
  while (_imapActive >= IMAP_MAX_CONCURRENT) {
    await new Promise<void>((resolve) => {
      IMAP_QUEUE.push(resolve)
    })
  }
  _imapActive += 1
}

function releaseImap(): void {
  _imapActive = Math.max(0, _imapActive - 1)
  const next = IMAP_QUEUE.shift()
  if (next) next()
}

// Bản đồ máy chủ IMAP cho các nhà cung cấp phổ biến; còn lại mặc định imap.<domain>
const IMAP_HOSTS: Record<string, string> = {
  'gmail.com': 'imap.gmail.com',
  'googlemail.com': 'imap.gmail.com',
  'outlook.com': 'outlook.office365.com',
  'hotmail.com': 'outlook.office365.com',
  'live.com': 'outlook.office365.com',
  'msn.com': 'outlook.office365.com',
  'yahoo.com': 'imap.mail.yahoo.com',
  'ymail.com': 'imap.mail.yahoo.com',
  'aol.com': 'imap.aol.com',
  'icloud.com': 'imap.mail.me.com',
  'zoho.com': 'imap.zoho.com',
  'mail.com': 'imap.mail.com',
  'proton.me': 'imap.protonmail.ch',
  'protonmail.com': 'imap.protonmail.ch'
}

function imapHostFor(email: string): string | null {
  const parts = email.trim().split('@')
  if (parts.length !== 2 || !parts[1] || !parts[1].includes('.')) return null
  const domain = parts[1].toLowerCase()
  return IMAP_HOSTS[domain] || `imap.${domain}`
}

export interface EmailCodeResult {
  code: string | null
  error?: string
}

// Mã thường nằm cạnh từ khóa "code/mã/confirmation/verification/security/confirm"
const CODE_NEAR_KEYWORD = /(?:code|mã|confirmation|verification|security|otp|confirm)[^\d]{0,40}?\b(\d{6})\b/i
const CODE_ANY = /\b(\d{6})\b/

/** Tách phần body khỏi raw RFC822 MIME và loại bỏ thẻ HTML để tránh bốc nhầm số 6 chữ số trong header/CSS. */
function stripMimeHeadersAndHtml(raw: string): string {
  const headerEnd = raw.search(/\r?\n\r?\n/)
  const body = headerEnd >= 0 ? raw.slice(headerEnd + 2) : raw
  return body
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
}

function extractCode(rawMime: string): string | null {
  const text = stripMimeHeadersAndHtml(rawMime)
  const near = CODE_NEAR_KEYWORD.exec(text)
  if (near) return near[1]
  const any = CODE_ANY.exec(text)
  return any ? any[1] : null
}

/**
 * Đọc mã xác minh 6 số Facebook gửi vào hộp thư của acc.
 * Liên tục quét email mới trong `timeoutMs` (Facebook thường gửi mã sau 10–60 giây).
 */
export async function readVerificationCode(
  account: Pick<Account, 'email' | 'emailPassword'>,
  timeoutMs = 120_000
): Promise<EmailCodeResult> {
  if (!account.email || !account.emailPassword) {
    return { code: null, error: 'Acc thiếu email hoặc mật khẩu email — bổ sung ở phần "Thông tin đăng nhập" để tự đọc mã' }
  }
  const host = imapHostFor(account.email)
  if (!host) {
    return { code: null, error: `Địa chỉ email không hợp lệ: "${account.email}"` }
  }

  const MAX_RETRIES = 3
  const startedAt = Date.now()
  let lastErr: unknown = null

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    if (isStopRequested()) {
      return { code: null, error: 'Đã ngừng thao tác theo yêu cầu' }
    }
    const client = new ImapFlow({
      host,
      port: 993,
      secure: true,
      auth: { user: account.email, pass: account.emailPassword },
      logger: false,
      connectionTimeout: 15000
    })

    // Luôn acquire và release semaphore trong DUY NHẤT một khối try/finally để không bao giờ rò rỉ hoặc double-release
    await acquireImap()
    try {
      await client.connect()
      return await processImapMailbox(client, timeoutMs, host, startedAt)
    } catch (err) {
      lastErr = err
      await client.logout().catch(() => undefined)
      if (attempt < MAX_RETRIES && !isStopRequested()) {
        await sleep(attempt * 3000)
        continue
      }
      break
    } finally {
      releaseImap()
    }
  }

  return {
    code: null,
    error: `Không kết nối được email (${host}) sau ${MAX_RETRIES} lần: ${(lastErr instanceof Error ? lastErr.message : String(lastErr)).slice(0, 140)} — kiểm tra mật khẩu email (Gmail/Outlook/Yahoo thường cần mật khẩu ứng dụng)`
  }
}

async function processImapMailbox(
  client: ImapFlow,
  timeoutMs: number,
  host: string,
  startedAt: number
): Promise<EmailCodeResult> {
  let lock: { release: () => unknown } | null = null
  try {
    lock = await client.getMailboxLock('INBOX')
  } catch (err) {
    await client.logout().catch(() => undefined)
    return {
      code: null,
      error: `Không mở được hộp thư INBOX (${host}): ${(err instanceof Error ? err.message : String(err)).slice(0, 120)}`
    }
  }

  try {
    const deadline = Date.now() + timeoutMs
    const seenUids = new Set<number>()
    // Chấp nhận email đến từ 15 phút trước thời điểm bắt đầu
    const minInternalTime = startedAt - 15 * 60 * 1000

    while (Date.now() < deadline) {
      if (isStopRequested()) {
        return { code: null, error: 'Đã ngừng thao tác theo yêu cầu' }
      }
      const since = new Date(minInternalTime)
      let uids: number[] = []
      const fb = await client.search({ from: 'facebookmail.com', since }, { uid: true }).catch(() => false)
      if (Array.isArray(fb) && fb.length) {
        uids = fb
      } else {
        const other = await client.search({ from: 'facebook.com', since }, { uid: true }).catch(() => false)
        if (Array.isArray(other) && other.length) {
          uids = other
        } else {
          const any = await client.search({ since }, { uid: true }).catch(() => false)
          if (Array.isArray(any) && any.length <= 5) uids = any
        }
      }
      const recent = uids.slice(-12).reverse()
      for (const uid of recent) {
        if (seenUids.has(uid)) continue
        seenUids.add(uid)
        const msg = await client.fetchOne(uid, { source: true, internalDate: true }).catch(() => false)
        if (!msg || msg === true) continue
        // Lọc chính xác theo thời gian nhận thư (vì IMAP SINCE chỉ lọc theo ngày)
        if (msg.internalDate instanceof Date && msg.internalDate.getTime() < minInternalTime) continue
        const code = extractCode(msg.source?.toString('utf-8') ?? '')
        if (code) return { code }
      }
      await sleep(5000)
    }
    return { code: null, error: `Không nhận được email chứa mã xác minh trong ${Math.round(timeoutMs / 1000)} giây` }
  } finally {
    await lock.release()
    await client.logout().catch(() => undefined)
  }
}

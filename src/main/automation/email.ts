// ===== Đọc mã xác minh từ email tài khoản qua IMAP =====
// Dùng emailPassword đã lưu (định dạng acc full) để tự lấy mã mà Facebook gửi về hộp thư
// trong luồng giải checkpoint / xác minh danh tính, rồi điền vào trang xác minh.

import { ImapFlow } from 'imapflow'
import { sleep } from '../utils'
import type { Account } from '../types'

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

function imapHostFor(email: string): string {
  const domain = (email.split('@')[1] ?? '').toLowerCase()
  return IMAP_HOSTS[domain] || `imap.${domain}`
}

export interface EmailCodeResult {
  code: string | null
  error?: string
}

// Mã thường nằm cạnh từ khóa "code/mã/confirmation/verification/security/confirm"
const CODE_NEAR_KEYWORD = /(?:code|mã|confirmation|verification|security|otp|confirm)[^\d]{0,40}?\b(\d{6})\b/i
const CODE_ANY = /\b(\d{6})\b/

function extractCode(text: string): string | null {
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
  const client = new ImapFlow({
    host,
    port: 993,
    secure: true,
    auth: { user: account.email, pass: account.emailPassword },
    logger: false
  })
  try {
    await client.connect()
  } catch (err) {
    return {
      code: null,
      error: `Không kết nối được email (${host}): ${(err instanceof Error ? err.message : String(err)).slice(0, 140)} — kiểm tra mật khẩu email (Gmail/Outlook/Yahoo thường cần mật khẩu ứng dụng)`
    }
  }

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
    while (Date.now() < deadline) {
      const since = new Date(Date.now() - 15 * 60 * 1000)
      // imapflow trả false nếu máy chủ không hỗ trợ điều kiện lọc — coi như không có kết quả
      let uids: number[] = []
      const fb = await client.search({ from: 'facebookmail.com', since }, { uid: true }).catch(() => false)
      if (Array.isArray(fb) && fb.length) {
        uids = fb
      } else {
        // Facebook đôi khi đổi địa chỉ gửi — thử thêm facebook.com
        const other = await client.search({ from: 'facebook.com', since }, { uid: true }).catch(() => false)
        if (Array.isArray(other) && other.length) uids = other
        else {
          // Phương án cuối: quét toàn bộ thư gần đây nhưng chỉ khi số thư ít — tránh bắt nhầm mã dịch vụ khác
          const any = await client.search({ since }, { uid: true }).catch(() => false)
          if (Array.isArray(any) && any.length <= 5) uids = any
        }
      }
      // Duyệt từ email mới nhất trở về
      const recent = uids.slice(-12).reverse()
      for (const uid of recent) {
        const msg = await client.fetchOne(uid, { source: true }).catch(() => false)
        if (!msg || msg === true) continue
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

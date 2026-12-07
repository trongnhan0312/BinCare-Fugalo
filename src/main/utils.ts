// ===== Tiện ích dùng chung ở main process =====

import type { AccountFieldKey, CookieItem, NewProxyInput, ParsedAccountInput, ProxyProtocol } from './types'

let counter = 0

export function uid(prefix = 'id'): string {
  counter += 1
  return `${prefix}_${Date.now().toString(36)}_${counter}_${Math.random().toString(36).slice(2, 8)}`
}

export function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

export function rand(min: number, max: number): number {
  return Math.random() * (max - min) + min
}

export function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const BASE_COOKIE = {
  domain: '.facebook.com',
  path: '/',
  httpOnly: false,
  secure: true,
  sameSite: 'None'
} as const

const SKIP_COOKIE_NAMES = new Set([
  'expires',
  'max-age',
  'path',
  'domain',
  'secure',
  'httponly',
  'samesite',
  'priority',
  'partitioned'
])

/** Tách chuỗi cookie kiểu "c_user=123; xs=abc; fr=xyz" thành danh sách cookie */
export function parseCookiesFromString(text: string): CookieItem[] {
  const cookies: CookieItem[] = []
  const regex = /([^=;\s]+)=([^;]*)/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    const name = match[1].trim()
    const value = match[2].trim().replace(/^"(.*)"$/, '$1')
    if (!name || SKIP_COOKIE_NAMES.has(name.toLowerCase())) continue
    cookies.push({ name, value, ...BASE_COOKIE })
  }
  return cookies
}

/** Tách danh sách proxy từ chuỗi: host:port[:user:pass] hoặc scheme://host:port...
 *  (Bản song song với parseProxies ở renderer — nếu sửa thì sửa cả 2 bên để không lệch nhau.) */
export function parseProxies(text: string): NewProxyInput[] {
  const out: NewProxyInput[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    let protocol: ProxyProtocol = 'http'
    let rest = line
    const schemeMatch = /^(https?|socks5|socks4|socks):\/\//i.exec(line)
    if (schemeMatch) {
      protocol = schemeMatch[1].toLowerCase() === 'http' || schemeMatch[1].toLowerCase() === 'https' ? 'http' : 'socks5'
      rest = line.slice(schemeMatch[0].length)
    }
    const parts = rest.split(':').map((s) => s.trim())
    if (parts.length < 2) continue
    const host = parts[0]
    const port = Number(parts[1])
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) continue
    const [username = '', password = ''] = parts.length >= 4 ? [parts[2], parts.slice(3).join(':')] : []
    out.push({ protocol, host, port, username, password })
  }
  return out
}

/**
 * Nhận diện key 2FA dạng base32 (RFC 4648): chữ hoa hoặc thường A-Z + số 2-7, dài >=16,
 * bỏ qua dấu "=" đệm ở cuối (nếu có).
 */
function isBase32Key(value: string): boolean {
  return /^[A-Za-z2-7]{16,}$/.test(value.replace(/=+$/, ''))
}

/** Nhận diện token truy cập Facebook (dạng EAAAAUa... rất dài) — chuỗi chữ cái/số dài >= 60, không có ký tự đặc biệt. */
function isTokenLike(value: string): boolean {
  return /^[A-Za-z0-9_-]{60,}$/.test(value)
}

/** Đọc 1 dòng dữ liệu acc theo thứ tự cột do người dùng chọn thủ công (fieldOrder).
 *  Mỗi phần tử ứng với 1 cột sau khi split theo '|' — dùng khi nguồn dữ liệu có thứ tự cột khác chuẩn. */
function parseWithFieldOrder(parts: string[], fieldOrder: AccountFieldKey[]): ParsedAccountInput | null {
  const out: ParsedAccountInput = { cookies: [] }
  parts.forEach((raw, i) => {
    const role = fieldOrder[i]
    if (!role || role === 'skip') return
    const value = raw.trim()
    if (!value) return
    switch (role) {
      case 'uid':
        out.uid = value
        out.cookies.push({ name: 'c_user', value, ...BASE_COOKIE })
        break
      case 'xs':
        out.cookies.push({ name: 'xs', value, ...BASE_COOKIE })
        break
      case 'fbPassword':
        out.fbPassword = value
        break
      case 'twoFaSecret':
        out.twoFaSecret = value
        break
      case 'token':
        out.token = value
        break
      case 'cookie': {
        // Ưu tiên c_user trong chuỗi cookie (đúng phiên thật), tránh trùng với c_user do role uid tạo
        const parsed = parseCookiesFromString(value)
        if (parsed.some((c) => c.name.toLowerCase() === 'c_user')) {
          out.cookies = out.cookies.filter((c) => c.name.toLowerCase() !== 'c_user')
        }
        out.cookies.push(...parsed)
        break
      }
      case 'email':
        out.email = value
        break
      case 'emailPassword':
        out.emailPassword = value
        break
      case 'backupEmail':
        out.backupEmail = value
        break
      case 'name':
        out.name = value
        break
    }
  })
  return out.uid || out.email || out.fbPassword ? out : null
}

/**
 * Đọc 1 dòng dữ liệu acc. Hỗ trợ các định dạng:
 *  - JSON: { "name": "...", "uid": "...", "cookies": [...] }
 *  - uid|xs[|tên]   (ví dụ: 100012345678901|AbC123...)
 *  - chuỗi cookie: c_user=123; xs=abc; fr=xyz
 * Nếu truyền fieldOrder (người dùng chọn thủ công) thì ưu tiên map theo cột thay vì heuristic.
 */
export function parseAccountLine(line: string, fieldOrder?: AccountFieldKey[]): ParsedAccountInput | null {
  const text = line.trim()
  if (!text) return null

  // JSON (kiểm tra trước để dòng JSON chứa ký tự '|' trong chuỗi không bị nhầm thành dữ liệu cột)
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text) as {
        name?: string
        uid?: string | number
        c_user?: string | number
        xs?: string
        cookies?: CookieItem[]
      }
      const cookies: CookieItem[] = Array.isArray(obj.cookies) ? obj.cookies : []
      if (!cookies.length && obj.c_user) {
        cookies.push({ name: 'c_user', value: String(obj.c_user), ...BASE_COOKIE })
      }
      if (!cookies.length && obj.xs) {
        cookies.push({ name: 'xs', value: String(obj.xs), ...BASE_COOKIE })
      }
      if (!cookies.length && obj.uid) {
        cookies.push({ name: 'c_user', value: String(obj.uid), ...BASE_COOKIE })
      }
      if (cookies.length) {
        return { name: obj.name, uid: obj.uid !== undefined ? String(obj.uid) : obj.c_user !== undefined ? String(obj.c_user) : undefined, cookies }
      }
    } catch {
      // rơi xuống các định dạng khác
    }
  }

  // Nếu có dấu '|' và người dùng chọn thủ công thứ tự cột → map theo vị trí cột (bỏ qua heuristic)
  if (fieldOrder && fieldOrder.length && text.includes('|')) {
    return parseWithFieldOrder(text.split('|'), fieldOrder)
  }

  // uid|xs[|tên] hoặc acc full: uid|pass_fb|key_2fa|email|pass_email|email_dự_phòng
  // Lưu ý: heuristic nhận diện acc full dùng chung với previewAccounts (src/renderer/src/utils.ts)
  // — nếu sửa logic ở đây, hãy sửa luôn bản preview bên renderer để không lệch nhau.
  const parts = text.split('|').map((s) => s.trim())
  if (parts.length >= 2 && /^\d{5,}$/.test(parts[0])) {
    const uidValue = parts[0]
    // 3 phần: uid|xs|tên  vs  uid|pass|key2FA — key 2FA nhận diện nhờ dạng base32 (viết hoa/thường đều được, >=16 ký tự),
    // kèm guard: parts[1] không được dài như token xs (xs thường >=30 ký tự) để tránh lẫn thành uid|xs|tên
    const isFullFormat =
      parts.length >= 4 || (parts.length === 3 && (parts[1] ?? '').length < 30 && isBase32Key(parts[2] ?? ''))

    if (isFullFormat) {
      // Định dạng chuẩn:      uid|pass|2FA|email|pass_email|email_dự_phòng|tên
      // Định dạng mở rộng:    uid|pass|2FA|token|cookie|email|pass_email|email_dự_phòng|tên
      // (token dạng EA... ở cột 3, chuỗi cookie "c_user=..;xs=.." ở cột 4 → các cột sau dịch sang phải)
      const token = isTokenLike(parts[3] ?? '') ? parts[3] : undefined
      const cookieStr = token && (parts[4] ?? '').includes('=') ? parts[4] : undefined
      const shift = cookieStr ? 2 : token ? 1 : 0
      const parsedCookies = cookieStr ? parseCookiesFromString(cookieStr) : []
      // Ưu tiên c_user trong chuỗi cookie (đúng phiên thật); chỉ thêm c_user từ uid khi chưa có
      const cookies: CookieItem[] = parsedCookies.some((c) => c.name.toLowerCase() === 'c_user')
        ? parsedCookies
        : [{ name: 'c_user', value: uidValue, ...BASE_COOKIE }, ...parsedCookies]
      const out: ParsedAccountInput = {
        uid: uidValue,
        fbPassword: parts[1] || undefined,
        twoFaSecret: parts[2] || undefined,
        email: parts[3 + shift] || undefined,
        emailPassword: parts[4 + shift] || undefined,
        backupEmail: parts[5 + shift] || undefined,
        name: parts[6 + shift] || undefined,
        cookies
      }
      if (token) out.token = token
      return out
    }

    // uid|xs[|tên] — cookie rút gọn
    const xs = parts[1]
    const cookies: CookieItem[] = [
      { name: 'c_user', value: uidValue, ...BASE_COOKIE },
      { name: 'xs', value: xs, ...BASE_COOKIE }
    ]
    return { name: parts[2] || undefined, uid: uidValue, cookies }
  }

  // chuỗi cookie
  if (text.includes('=')) {
    const cookies = parseCookiesFromString(text)
    if (cookies.length) {
      const cu = cookies.find((c) => c.name.toLowerCase() === 'c_user')
      return { uid: cu?.value, cookies }
    }
  }

  return null
}

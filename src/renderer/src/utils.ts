import type { AccountFieldKey, AccountStatus, ActionType, LogLevel, NewProxyInput, ProxyProtocol } from '../../main/types'

// Nhãn hiển thị cho từng vai trò cột khi người dùng chọn thủ công thứ tự cột (AddAccountModal)
export const FIELD_ROLE_LABELS: Record<AccountFieldKey, string> = {
  uid: 'UID',
  xs: 'xs (cookie)',
  fbPassword: 'Pass Facebook',
  twoFaSecret: 'Key 2FA',
  token: 'Token (EA...)',
  cookie: 'Cookie (chuỗi)',
  email: 'Email (tk mail)',
  emailPassword: 'Mật khẩu email',
  backupEmail: 'Email dự phòng',
  name: 'Tên',
  skip: '— Bỏ qua —'
}

export type PageKey = 'dashboard' | 'accounts' | 'proxies' | 'longsession' | 'logs' | 'settings' | 'trash'

// Màu bão hòa, tương phản cao — dễ phân biệt từ xa. 'review' = đã gửi thông tin xác minh, chờ Facebook duyệt.
export const STATUS_META: Record<AccountStatus, { label: string; color: string }> = {
  live: { label: 'Hoạt động', color: '#00d26a' },
  checkpoint: { label: 'Checkpoint', color: '#ff9f1c' },
  review: { label: 'Chờ xét duyệt', color: '#00b7ff' },
  banned: { label: 'Bị khóa', color: '#ff3b30' },
  dead: { label: 'Cookie chết', color: '#ff5d8f' },
  pending: { label: 'Chờ kiểm tra', color: '#9aa7b8' },
  unknown: { label: 'Không xác định', color: '#7c8698' }
}

export const ACTION_LABELS: Record<ActionType, string> = {
  viewFeed: 'Xem bảng tin',
  like: 'Like bài viết',
  comment: 'Bình luận',
  addFriend: 'Kết bạn',
  postStatus: 'Đăng trạng thái',
  visitProfile: 'Ghé thăm hồ sơ'
}

export const ACTION_DESCRIPTIONS: Record<ActionType, string> = {
  viewFeed: 'Lướt bảng tin, xem bài viết, thỉnh thoảng like — hành động an toàn nhất',
  like: 'Like bài viết trên bảng tin hoặc trang mục tiêu',
  comment: 'Bình luận ngẫu nhiên trong danh sách nội dung có sẵn',
  addFriend: 'Vào trang gợi ý kết bạn và gửi lời mời',
  postStatus: 'Đăng trạng thái ngắn lên tường của acc',
  visitProfile: 'Ghé thăm hồ sơ mục tiêu, lướt và like nhẹ nhàng'
}

export const LOG_LABELS: Record<LogLevel, string> = {
  info: 'Thông tin',
  success: 'Thành công',
  warn: 'Cảnh báo',
  error: 'Lỗi'
}

export const LOG_COLORS: Record<LogLevel, string> = {
  info: '#38bdf8',
  success: '#22c55e',
  warn: '#f59e0b',
  error: '#ef4444'
}

export function fmtDateTime(ts: number | null): string {
  if (!ts) return '—'
  const d = new Date(ts)
  const time = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const date = d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' })
  return `${date} ${time}`
}

export function fmtRelative(ts: number | null): string {
  if (!ts) return '—'
  const diff = Date.now() - ts
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return 'vừa xong'
  if (minutes < 60) return `${minutes} phút trước`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} giờ trước`
  const days = Math.floor(hours / 24)
  return `${days} ngày trước`
}

/** Đếm số dòng acc hợp lệ trong chuỗi dán vào (để hiển thị trước khi thêm). */
export function countAccountLines(text: string): number {
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && (s.includes('=') || s.includes('|') || s.startsWith('{'))).length
}

export interface AccountLinePreview {
  uid: string
  email: string
  format: 'cookie' | 'full' | 'uidxs' | 'json' | 'custom' | 'unknown'
}

/** Dự đoán trước định dạng của từng dòng acc khi dán vào (để hiển thị trong modal).
 *  Nếu truyền fieldOrder (người dùng chọn thủ công) thì map từng cột theo vai trò đã chọn. */
export function previewAccounts(text: string, fieldOrder?: AccountFieldKey[]): AccountLinePreview[] {
  const out: AccountLinePreview[] = []
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (!t) continue
    if (t.includes('|')) {
      const parts = t.split('|').map((s) => s.trim())
      if (fieldOrder && fieldOrder.length) {
        // Map theo vị trí cột người dùng chọn
        const uidIdx = fieldOrder.indexOf('uid')
        const emailIdx = fieldOrder.indexOf('email')
        const xsIdx = fieldOrder.indexOf('xs')
        out.push({
          uid: uidIdx >= 0 && uidIdx < parts.length ? parts[uidIdx] : '',
          email: emailIdx >= 0 && emailIdx < parts.length ? parts[emailIdx] : '',
          format: xsIdx >= 0 ? 'uidxs' : 'custom'
        })
      } else if (/^\d{5,}$/.test(parts[0] ?? '')) {
        // Phải khớp heuristic trong src/main/utils.ts (parseAccountLine) — key 2FA base32 viết hoa/thường, dài >=16,
        // bỏ qua dấu = đệm; và parts[1] không được dài như token xs (>=30 ký tự) để tránh lẫn với uid|xs|tên
        const isFull =
          parts.length >= 4 ||
          (parts.length === 3 && (parts[1] ?? '').length < 30 && /^[A-Za-z2-7]{16,}$/.test((parts[2] ?? '').replace(/=+$/, '')))
        // Dòng mở rộng có token (EA...) ở cột 3 và chuỗi cookie ở cột 4 → email dịch sang phải (khớp main/utils.ts)
        const tokenLike = /^[A-Za-z0-9_-]{60,}$/.test(parts[3] ?? '')
        const cookieLike = tokenLike && (parts[4] ?? '').includes('=') && (parts[4] ?? '').includes(';')
        const emailIdx = tokenLike ? (cookieLike ? 5 : 4) : 3
        out.push({ uid: parts[0], email: parts[emailIdx] ?? '', format: isFull ? 'full' : 'uidxs' })
      } else {
        out.push({ uid: '', email: '', format: 'unknown' })
      }
    } else if (t.includes('=')) {
      const m = /c_user=(\d+)/.exec(t)
      out.push({ uid: m?.[1] ?? '', email: '', format: 'cookie' })
    } else if (t.startsWith('{')) {
      out.push({ uid: '', email: '', format: 'json' })
    }
  }
  return out
}

export function formatPreviewLabel(format: AccountLinePreview['format']): string {
  switch (format) {
    case 'full':
      return 'acc full (uid|pass|2FA|email|pass_email|email dự phòng)'
    case 'uidxs':
      return 'uid|xs'
    case 'custom':
      return 'thứ tự cột tùy chỉnh'
    case 'cookie':
      return 'cookie'
    case 'json':
      return 'JSON'
    default:
      return 'không nhận diện được'
  }
}

/**
 * Tính vị trí hiển thị menu thả xuống (fixed) sao cho luôn nằm gọn trong PHẦN MÀN HÌNH nhìn thấy được:
 * - không vượt quá mép phải (dịch sang trái)
 * - không vượt quá mép dưới (lật ngược lên phía trên)
 * Quan trọng: window.innerWidth/innerHeight chỉ là kích thước CỬA SỔ — nếu cửa sổ to hơn màn hình
 * (màn hình nhỏ, ví dụ 1366x768/1280x720, hoặc Windows scale DPI) thì phần cửa sổ nằm ngoài màn hình
 * không nhìn thấy được, và menu kẹp theo cửa sổ vẫn có thể trôi ra ngoài màn hình. Vì vậy hàm còn kẹp
 * theo đúng phần cửa sổ nằm trong màn hình (screenX/screenY + availWidth/availHeight, đã trừ taskbar).
 * Dùng cho mọi dropdown/context-menu để hoạt động đúng ở mọi kích thước cửa sổ.
 */
export function menuPosition(x: number, y: number, width: number, height: number): { left: number; top: number } {
  const pad = 8
  const winW = window.innerWidth
  const winH = window.innerHeight
  // Phần cửa sổ nằm gọn trong màn hình, quy về tọa độ cửa sổ. screenX/screenY có thể âm khi cửa sổ
  // tràn ra ngoài màn hình bên trái/trên; availWidth/availHeight đã trừ thanh tác vụ.
  const visLeft = Math.max(window.screenX, 0) - window.screenX
  const visTop = Math.max(window.screenY, 0) - window.screenY
  const visW = Math.min(window.screenX + winW, window.screen.availWidth) - window.screenX - visLeft
  const visH = Math.min(window.screenY + winH, window.screen.availHeight) - window.screenY - visTop
  // Cửa sổ nằm trọn trong màn hình → visW=winW, visH=winH (giữ nguyên hành vi cũ);
  // cửa sổ to hơn màn hình → kẹp vào đúng vùng nhìn thấy được.
  const vw = visW > pad * 2 ? visW : winW
  const vh = visH > pad * 2 ? visH : winH
  const originX = visW > pad * 2 ? visLeft : 0
  const originY = visH > pad * 2 ? visTop : 0
  const left = Math.max(originX + pad, Math.min(x, originX + vw - width - pad))
  const top = y + height > originY + vh - pad ? Math.max(originY + pad, y - height) : y
  return { left, top }
}

/** Tách danh sách proxy từ chuỗi: host:port[:user:pass] hoặc scheme://host:port... */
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

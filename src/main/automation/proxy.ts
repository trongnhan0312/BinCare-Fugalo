// ===== Kiểm tra proxy còn hoạt động không =====

import type { BrowserContext, Page } from 'playwright-core'
import { getBrowser, trackContext, withSlot } from './browser'
import type { ProxyInfo, ProxyTestResult } from '../types'

// Nhiều endpoint trả IP công khai dạng text/plain — thử lần lượt để tránh lệ thuộc 1 site duy nhất
// (có site bị chặn/chậm ở một số mạng/quốc gia → proxy sống nhưng bị báo chết oan nếu chỉ dùng 1 site)
const HTTPS_ENDPOINTS = ['https://api.ipify.org', 'https://ifconfig.me/ip', 'https://ipinfo.io/ip']
// Một số proxy chỉ hỗ trợ HTTP thuần (không CONNECT HTTPS) — vẫn tính là sống nhưng cảnh báo không
// dùng được cho Facebook (Facebook yêu cầu HTTPS)
const HTTP_ENDPOINTS = ['http://api.ipify.org', 'http://ifconfig.me/ip']

const NAV_TIMEOUT = 8000

// Lỗi ở TẦNG KẾT NỐI (proxy chết / không thể kết nối) — thử thêm endpoint nào cũng vô ích nên dừng sớm
// để test hàng loạt không phải chờ đủ timeout cho từng proxy chết
const CONNECTION_ERROR_MARKERS = [
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ERR_PROXY_CONNECTION_FAILED',
  'ERR_PROXY_CONNECTION_REFUSED',
  'ERR_CONNECTION_REFUSED',
  'ERR_CONNECTION_RESET',
  'ERR_ADDRESS_UNREACHABLE',
  'ERR_NAME_NOT_RESOLVED',
  'proxy connection failed',
  'connection refused',
  'connection reset',
  'socket hang up'
]

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isConnectionError(msg: string): boolean {
  const m = msg.toLowerCase()
  return CONNECTION_ERROR_MARKERS.some((k) => m.includes(k.toLowerCase()))
}

/** Đọc IP công khai qua 1 endpoint. Mỗi lần thử dùng MỘT trang mới — nếu navigation timeout làm hỏng
 *  trạng thái trang, trang kế tiếp vẫn thử được bình thường. Trả về { ip, error }. */
async function tryEndpoint(ctx: BrowserContext, url: string): Promise<{ ip: string | null; error: string }> {
  let page: Page | null = null
  try {
    page = await ctx.newPage()
    await page.goto(url, { timeout: NAV_TIMEOUT, waitUntil: 'domcontentloaded' })
    const ip = (await page.locator('body').innerText().catch(() => '')).trim()
    return { ip: ip ? ip.slice(0, 45) : null, error: '' }
  } catch (err) {
    return { ip: null, error: errMsg(err) }
  } finally {
    await page?.close().catch(() => undefined)
  }
}

export async function testProxy(proxy: ProxyInfo): Promise<ProxyTestResult> {
  return withSlot(async () => {
    let ctx: BrowserContext | null = null
    try {
      const b = await getBrowser()
      const auth = proxy.username ? { username: proxy.username, password: proxy.password } : undefined
      const start = Date.now()
      ctx = await b.newContext({
        proxy: {
          server: `${proxy.protocol}://${proxy.host}:${proxy.port}`,
          ...(auth ?? {})
        }
      })
      // Ghi nhận để cửa sổ kiểm tra proxy cũng được xếp lưới theo Bố cục trong Cài đặt
      trackContext(ctx)

      // Thử các endpoint HTTPS — dừng ngay khi đọc được IP công khai
      let lastHttpsErr = ''
      for (const url of HTTPS_ENDPOINTS) {
        const { ip, error } = await tryEndpoint(ctx, url)
        if (ip) return { ok: true, ip, latencyMs: Date.now() - start }
        lastHttpsErr = error
        // Lỗi tầng kết nối = proxy chết → dừng sớm, không thử tiếp endpoint/HTTP làm gì
        if (isConnectionError(lastHttpsErr)) {
          return { ok: false, error: `Proxy không kết nối được — ${lastHttpsErr}` }
        }
      }

      // HTTPS đều lỗi (có thể do site chặn) → thử qua HTTP thuần (nhiều proxy giá rẻ chỉ chạy HTTP)
      for (const url of HTTP_ENDPOINTS) {
        const { ip } = await tryEndpoint(ctx, url)
        if (ip) {
          return {
            ok: true,
            ip,
            latencyMs: Date.now() - start,
            warning: 'Proxy chỉ hỗ trợ HTTP — không mở được trang HTTPS nên KHÔNG dùng được để đăng nhập Facebook'
          }
        }
      }

      const detail = lastHttpsErr ? ` — ${lastHttpsErr}` : ''
      return { ok: false, error: `Không kết nối được qua proxy${detail}` }
    } catch (err) {
      return { ok: false, error: errMsg(err) }
    } finally {
      await ctx?.close().catch(() => undefined)
    }
  })
}

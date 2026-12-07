// ===== Kiểm tra proxy còn hoạt động không (HTTP request nhẹ, không bật cửa sổ trình duyệt) =====

import { isIP } from 'node:net'
import { request as playwrightRequest, type APIRequestContext } from 'playwright-core'
import type { ProxyInfo, ProxyTestResult } from '../types'

// Nhiều endpoint trả IP công khai dạng text/plain — thử lần lượt để tránh lệ thuộc 1 site duy nhất
const HTTPS_ENDPOINTS = ['https://api.ipify.org', 'https://ifconfig.me/ip', 'https://ipinfo.io/ip']
// Một số proxy chỉ hỗ trợ HTTP thuần (không CONNECT HTTPS) — vẫn tính là sống nhưng cảnh báo không
// dùng được cho Facebook (Facebook yêu cầu HTTPS)
const HTTP_ENDPOINTS = ['http://api.ipify.org', 'http://ifconfig.me/ip']

const REQ_TIMEOUT = 8000
const PROXY_TEST_CONCURRENCY = 10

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
  'socket hang up',
  '407'
]

let proxyTestActive = 0
const proxyTestWaiters: Array<() => void> = []

async function withProxyTestSlot<T>(fn: () => Promise<T>): Promise<T> {
  while (proxyTestActive >= PROXY_TEST_CONCURRENCY) {
    await new Promise<void>((r) => proxyTestWaiters.push(r))
  }
  proxyTestActive += 1
  try {
    return await fn()
  } finally {
    proxyTestActive -= 1
    const next = proxyTestWaiters.shift()
    if (next) next()
  }
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isConnectionError(msg: string): boolean {
  const m = msg.toLowerCase()
  return CONNECTION_ERROR_MARKERS.some((k) => m.includes(k.toLowerCase()))
}

/** Đọc IP công khai qua 1 endpoint bằng APIRequestContext (nhanh, không chiếm browser slot). */
async function tryEndpoint(
  reqCtx: APIRequestContext,
  url: string
): Promise<{ ip: string | null; latencyMs: number; error: string }> {
  const start = Date.now()
  try {
    const resp = await reqCtx.get(url, { timeout: REQ_TIMEOUT })
    const latencyMs = Date.now() - start
    if (!resp.ok()) {
      return { ip: null, latencyMs, error: `HTTP ${resp.status()}` }
    }
    const text = (await resp.text()).trim()
    const firstLine = text.split(/\r?\n/)[0]?.trim() ?? ''
    if (!firstLine || isIP(firstLine) === 0) {
      return { ip: null, latencyMs, error: `Phản hồi không phải địa chỉ IP hợp lệ (${firstLine.slice(0, 40)})` }
    }
    return { ip: firstLine, latencyMs, error: '' }
  } catch (err) {
    return { ip: null, latencyMs: Date.now() - start, error: errMsg(err) }
  }
}

export async function testProxy(proxy: ProxyInfo): Promise<ProxyTestResult> {
  return withProxyTestSlot(async () => {
    let reqCtx: APIRequestContext | null = null
    try {
      const auth = proxy.username ? { username: proxy.username, password: proxy.password } : undefined
      reqCtx = await playwrightRequest.newContext({
        proxy: {
          server: `${proxy.protocol}://${proxy.host}:${proxy.port}`,
          ...(auth ?? {})
        },
        ignoreHTTPSErrors: false
      })

      // Thử các endpoint HTTPS — dừng ngay khi đọc được IP công khai hợp lệ
      let lastHttpsErr = ''
      for (const url of HTTPS_ENDPOINTS) {
        const { ip, latencyMs, error } = await tryEndpoint(reqCtx, url)
        if (ip) return { ok: true, ip, latencyMs }
        lastHttpsErr = error
        if (isConnectionError(lastHttpsErr)) {
          return { ok: false, error: `Proxy không kết nối được — ${lastHttpsErr}` }
        }
      }

      // HTTPS đều lỗi → thử qua HTTP thuần (nhiều proxy giá rẻ chỉ chạy HTTP)
      for (const url of HTTP_ENDPOINTS) {
        const { ip, latencyMs } = await tryEndpoint(reqCtx, url)
        if (ip) {
          return {
            ok: true,
            ip,
            latencyMs,
            warning: 'Proxy chỉ hỗ trợ HTTP — không mở được trang HTTPS nên KHÔNG dùng được để đăng nhập Facebook'
          }
        }
      }

      const detail = lastHttpsErr ? ` — ${lastHttpsErr}` : ''
      return { ok: false, error: `Không kết nối được qua proxy${detail}` }
    } catch (err) {
      return { ok: false, error: errMsg(err) }
    } finally {
      await reqCtx?.dispose().catch(() => undefined)
    }
  })
}

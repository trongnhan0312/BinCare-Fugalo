// ===== Kiểm tra proxy còn hoạt động không =====

import type { BrowserContext } from 'playwright-core'
import { getBrowser, withSlot } from './browser'
import type { ProxyInfo, ProxyTestResult } from '../types'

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
      const page = await ctx.newPage()
      await page.goto('https://api.ipify.org', { timeout: 20000, waitUntil: 'domcontentloaded' })
      const ip = (await page.locator('body').innerText().catch(() => '')).trim()
      const latencyMs = Date.now() - start
      return { ok: true, ip: ip || undefined, latencyMs }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      await ctx?.close().catch(() => undefined)
    }
  })
}

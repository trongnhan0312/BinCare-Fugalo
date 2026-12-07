// ===== Tích hợp Chrome Extension "Get Token Cookie" (naciaagbkifhpnoodlkhbejjldaiffcm) =====
// - Tự tải & giải nén CRX3 từ Chrome Web Store vào userData/extensions/<id> (chỉ 1 lần)
// - Lấy cookie (+ token nếu có) sau khi đăng nhập thành công qua popup.html (#cookieResult, #tokenResult)
// - Import cookie để đăng nhập bằng cookie cho các lần sau qua popup.html (#cookieResult + #btnImportCookie)

import { app } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { BrowserContext, Page } from 'playwright-core'
import { addLog } from '../store'
import type { CookieItem } from '../types'
import { parseCookiesFromString, sleep } from '../utils'

const execFileAsync = promisify(execFile)

export const COOKIE_EXT_ID = 'naciaagbkifhpnoodlkhbejjldaiffcm'
const COOKIE_EXT_CRX_URL =
  `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=126.0.6478.127&acceptformat=crx2,crx3&x=id%3D${COOKIE_EXT_ID}%26uc`

let installPromise: Promise<string | null> | null = null

function getExtensionDir(): string {
  return join(app.getPath('userData'), 'extensions', COOKIE_EXT_ID)
}

/** Tách phần payload ZIP ra khỏi file CRX2 hoặc CRX3 của Chrome Web Store. */
function extractZipFromCrx(buf: Buffer): Buffer {
  if (buf.length < 16 || buf.subarray(0, 4).toString('ascii') !== 'Cr24') {
    throw new Error('Dữ liệu tải về không phải định dạng CRX hợp lệ')
  }
  const version = buf.readUInt32LE(4)
  if (version === 3) {
    const headerLen = buf.readUInt32LE(8)
    const zipOffset = 12 + headerLen
    if (zipOffset >= buf.length) throw new Error('Header CRX3 không hợp lệ')
    return buf.subarray(zipOffset)
  }
  if (version === 2) {
    const pubKeyLen = buf.readUInt32LE(8)
    const sigLen = buf.readUInt32LE(12)
    const zipOffset = 16 + pubKeyLen + sigLen
    if (zipOffset >= buf.length) throw new Error('Header CRX2 không hợp lệ')
    return buf.subarray(zipOffset)
  }
  throw new Error(`Không hỗ trợ phiên bản CRX: ${version}`)
}

async function extractZipArchive(zipPath: string, destDir: string): Promise<void> {
  mkdirSync(destDir, { recursive: true })
  if (process.platform === 'win32') {
    await execFileAsync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`
      ],
      { windowsHide: true, timeout: 30_000 }
    )
  } else {
    await execFileAsync('unzip', ['-qo', zipPath, '-d', destDir], { timeout: 30_000 })
  }
}

/**
 * Đảm bảo extension "Get Token Cookie" đã được tải và giải nén sẵn trên máy.
 * Trả về đường dẫn thư mục chứa manifest.json, hoặc null nếu tải thất bại (offline).
 */
export async function ensureCookieExtension(): Promise<string | null> {
  const extDir = getExtensionDir()
  if (existsSync(join(extDir, 'manifest.json'))) {
    return extDir
  }
  if (installPromise) return installPromise

  installPromise = (async () => {
    const baseDir = join(app.getPath('userData'), 'extensions')
    const tmpZip = join(baseDir, `${COOKIE_EXT_ID}.zip`)
    const tmpDir = join(baseDir, `${COOKIE_EXT_ID}_tmp`)
    try {
      mkdirSync(baseDir, { recursive: true })
      addLog('info', `[extension] Đang tải extension Get Token Cookie (${COOKIE_EXT_ID}) từ Chrome Web Store...`)
      const resp = await fetch(COOKIE_EXT_CRX_URL, {
        signal: AbortSignal.timeout(30_000),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
        }
      })
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`)
      }
      const crxBuf = Buffer.from(await resp.arrayBuffer())
      const zipBuf = extractZipFromCrx(crxBuf)
      writeFileSync(tmpZip, zipBuf)
      rmSync(tmpDir, { recursive: true, force: true })
      await extractZipArchive(tmpZip, tmpDir)
      if (!existsSync(join(tmpDir, 'manifest.json'))) {
        throw new Error('Giải nén xong nhưng thiếu manifest.json')
      }
      rmSync(extDir, { recursive: true, force: true })
      mkdirSync(extDir, { recursive: true })
      await extractZipArchive(tmpZip, extDir)
      addLog('success', `[extension] Đã cài đặt extension Get Token Cookie tại ${extDir}`)
      return extDir
    } catch (err) {
      addLog(
        'warn',
        `[extension] Không tải được extension Get Token Cookie: ${(err instanceof Error ? err.message : String(err)).slice(0, 120)} — dùng cơ chế cookie mặc định`
      )
      return null
    } finally {
      rmSync(tmpZip, { force: true })
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })().finally(() => {
    installPromise = null
  })

  return installPromise
}

/** Lấy chrome-extension ID thực tế của extension đã nạp trong persistent context. */
export async function getLoadedCookieExtensionId(ctx: BrowserContext): Promise<string | null> {
  const findId = (): string | null => {
    for (const sw of ctx.serviceWorkers()) {
      const m = /^chrome-extension:\/\/([a-z]{32})\//i.exec(sw.url())
      if (m) return m[1]
    }
    return null
  }
  const existing = findId()
  if (existing) return existing
  try {
    const sw = await ctx.waitForEvent('serviceworker', { timeout: 6000 })
    const m = /^chrome-extension:\/\/([a-z]{32})\//i.exec(sw.url())
    if (m) return m[1]
  } catch {
    // service worker có thể đã khởi động xong hoặc context không nạp extension
  }
  return findId()
}

export interface ExtensionExtractResult {
  cookies: CookieItem[]
  rawCookie: string
  token?: string
}

/**
 * Mở popup của extension "Get Token Cookie" để đọc chuỗi cookie (và token nếu có) của phiên Facebook hiện tại.
 */
export async function extractCookieViaExtension(ctx: BrowserContext): Promise<ExtensionExtractResult | null> {
  const extId = await getLoadedCookieExtensionId(ctx)
  if (!extId) return null

  let extPage: Page | null = null
  try {
    extPage = await ctx.newPage()
    extPage.setDefaultTimeout(10_000)
    await extPage.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: 'domcontentloaded', timeout: 10_000 })

    // Chờ extension chạy chrome.cookies.getAll() và điền vào #cookieResult (tối đa ~5 giây)
    let rawCookie = ''
    for (let i = 0; i < 10; i++) {
      rawCookie = (await extPage.locator('#cookieResult').inputValue().catch(() => '')).trim()
      if (rawCookie.includes('c_user=') && rawCookie.includes('xs=')) break
      await sleep(500)
    }

    // Chờ thêm ngắn để extension lấy token (nếu có) nhưng không chặn lâu
    await sleep(1000)
    const token1 = (await extPage.locator('#tokenResult').inputValue().catch(() => '')).trim()
    const token2 = (await extPage.locator('#tokenResult2').inputValue().catch(() => '')).trim()
    const token = /^EA[A-Za-z0-9_-]{30,}$/.test(token1)
      ? token1
      : /^EA[A-Za-z0-9_-]{30,}$/.test(token2)
        ? token2
        : undefined

    // Extension có thể nối "|User-Agent" nếu checkbox user-agent bật — cắt lấy phần cookie thuần
    const cleanRaw = rawCookie.split('|')[0]?.trim() ?? ''
    if (!cleanRaw) return null

    const cookies = parseCookiesFromString(cleanRaw)
    if (!cookies.length) return null

    return { cookies, rawCookie: cleanRaw, token }
  } catch {
    return null
  } finally {
    await extPage?.close().catch(() => undefined)
  }
}

/**
 * Dùng extension "Get Token Cookie" để nhập (Import) chuỗi cookie vào trình duyệt cho lần đăng nhập sau.
 */
export async function importCookieViaExtension(ctx: BrowserContext, cookieStr: string): Promise<boolean> {
  const clean = cookieStr.trim()
  if (!clean) return false
  const extId = await getLoadedCookieExtensionId(ctx)
  if (!extId) return false

  let extPage: Page | null = null
  try {
    extPage = await ctx.newPage()
    extPage.setDefaultTimeout(10_000)
    await extPage.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: 'domcontentloaded', timeout: 10_000 })
    await extPage.locator('#cookieResult').waitFor({ state: 'visible', timeout: 5000 })
    await extPage.locator('#cookieResult').fill(clean)
    await sleep(250)
    await extPage.locator('#btnImportCookie').click({ timeout: 5000 })
    // Đợi extension chạy chrome.cookies.remove + chrome.cookies.set hoàn tất
    await sleep(2200)
    return true
  } catch {
    return false
  } finally {
    await extPage?.close().catch(() => undefined)
  }
}

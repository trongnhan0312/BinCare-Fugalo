// ===== Quản lý Profile & Fingerprint cố định theo từng UID =====
// Cấu trúc thư mục cho mỗi tài khoản:
//   <userData>/profiles/<uid>/
//     ├── browser_data/        # user_data_dir (Cookie, LocalStorage, Cache, IndexedDB)
//     └── fingerprint.json     # Lưu cứng thông số thiết bị sinh ở lần đầu (tái sử dụng ở các lần sau)

import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Account } from '../types'

export type HostOs = 'windows' | 'macos' | 'linux'

export interface AccountFingerprint {
  uid: string
  os: HostOs
  seed: number
  screen: { w: number; h: number }
  dpr: number
  userAgent: string
  platform: string
  vendor: string
  locale: string
  timezone: string
  // Các khóa mở rộng dùng riêng cho Camoufox (lưu chung trong fingerprint.json)
  camou_env?: Record<string, string>
  firefox_user_prefs?: Record<string, unknown>
  createdAt: number
}

export interface AccountProfilePaths {
  key: string
  profileDir: string
  browserDataDir: string
  fingerprintFile: string
}

/** Khớp hệ điều hành với máy chạy thật (Nguyên tắc #1 — tránh lệch phần cứng GPU/OS). */
export function detectHostOs(): HostOs {
  if (process.platform === 'win32') return 'windows'
  if (process.platform === 'darwin') return 'macos'
  return 'linux'
}

/** Tạo khóa thư mục an toàn cho từng tài khoản (ưu tiên UID, dự phòng account.id). */
export function profileKeyFor(account: Pick<Account, 'id' | 'uid'>): string {
  const raw = (account.uid || account.id || 'default').trim()
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_') || 'default'
}

/** Sinh seed số nguyên cố định từ UID (dùng cho nhịp thao tác humanize nhất quán). */
export function deterministicSeed(key: string): number {
  const digits = key.replace(/\D/g, '')
  if (digits.length >= 4) {
    const n = Number(digits.slice(-6))
    if (Number.isFinite(n) && n > 0) return n
  }
  let hash = 2166136261
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return Math.abs(hash) % 999999 || 1337
}

function getProfilesRoot(): string {
  return join(app.getPath('userData'), 'profiles')
}

export function getAccountProfilePaths(account: Pick<Account, 'id' | 'uid'>): AccountProfilePaths {
  const key = profileKeyFor(account)
  const profileDir = join(getProfilesRoot(), key)
  return {
    key,
    profileDir,
    browserDataDir: join(profileDir, 'browser_data'),
    fingerprintFile: join(profileDir, 'fingerprint.json')
  }
}

const OS_PRESETS: Record<HostOs, Array<{ w: number; h: number; dpr: number; platform: string; ua: string; vendor: string }>> = {
  windows: [
    { w: 1366, h: 768, dpr: 1, platform: 'Win32', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1920, h: 1080, dpr: 1, platform: 'Win32', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1536, h: 864, dpr: 1.25, platform: 'Win32', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1600, h: 900, dpr: 1, platform: 'Win32', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1280, h: 720, dpr: 1, platform: 'Win32', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', vendor: 'Google Inc.' }
  ],
  macos: [
    { w: 1440, h: 900, dpr: 2, platform: 'MacIntel', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1512, h: 982, dpr: 2, platform: 'MacIntel', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1680, h: 1050, dpr: 2, platform: 'MacIntel', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1280, h: 800, dpr: 2, platform: 'MacIntel', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36', vendor: 'Google Inc.' }
  ],
  linux: [
    { w: 1366, h: 768, dpr: 1, platform: 'Linux x86_64', ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1920, h: 1080, dpr: 1, platform: 'Linux x86_64', ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36', vendor: 'Google Inc.' },
    { w: 1440, h: 900, dpr: 1, platform: 'Linux x86_64', ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36', vendor: 'Google Inc.' }
  ]
}

/**
 * Đọc hoặc sinh mới (và lưu cố định) fingerprint.json + thư mục browser_data/ cho tài khoản.
 * Đảm bảo mỗi UID luôn giữ đúng 1 bộ thông số thiết bị xuyên suốt mọi phiên chạy.
 */
export function getOrCreateAccountProfile(account: Pick<Account, 'id' | 'uid'>): {
  paths: AccountProfilePaths
  fingerprint: AccountFingerprint
  reused: boolean
} {
  const paths = getAccountProfilePaths(account)
  mkdirSync(paths.browserDataDir, { recursive: true })

  const hostOs = detectHostOs()

  if (existsSync(paths.fingerprintFile)) {
    try {
      const saved = JSON.parse(readFileSync(paths.fingerprintFile, 'utf-8')) as Partial<AccountFingerprint>
      if (saved.userAgent && saved.screen?.w && saved.screen?.h && saved.platform) {
        return {
          paths,
          reused: true,
          fingerprint: {
            uid: saved.uid || paths.key,
            os: saved.os || hostOs,
            seed: saved.seed || deterministicSeed(paths.key),
            screen: saved.screen,
            dpr: saved.dpr || 1,
            userAgent: saved.userAgent,
            platform: saved.platform,
            vendor: saved.vendor || 'Google Inc.',
            locale: saved.locale || 'vi-VN',
            timezone: saved.timezone || 'Asia/Ho_Chi_Minh',
            ...(saved.camou_env ? { camou_env: saved.camou_env } : {}),
            ...(saved.firefox_user_prefs ? { firefox_user_prefs: saved.firefox_user_prefs } : {}),
            createdAt: saved.createdAt || Date.now()
          }
        }
      }
    } catch {
      // file JSON hỏng — sẽ tạo lại bên dưới
    }
  }

  const seed = deterministicSeed(paths.key)
  const pool = OS_PRESETS[hostOs]
  const preset = pool[seed % pool.length]
  const fingerprint: AccountFingerprint = {
    uid: paths.key,
    os: hostOs,
    seed,
    screen: { w: preset.w, h: preset.h },
    dpr: preset.dpr,
    userAgent: preset.ua,
    platform: preset.platform,
    vendor: preset.vendor,
    locale: 'vi-VN',
    timezone: 'Asia/Ho_Chi_Minh',
    createdAt: Date.now()
  }

  try {
    writeFileSync(paths.fingerprintFile, JSON.stringify(fingerprint, null, 2), 'utf-8')
  } catch {
    // không chặn khởi động nếu đĩa chỉ đọc
  }

  return { paths, fingerprint, reused: false }
}

/** Xóa dữ liệu trình duyệt (browser_data) của 1 tài khoản nhưng vẫn GIỮ nguyên fingerprint.json cố định. */
export function clearAccountBrowserData(account: Pick<Account, 'id' | 'uid'>): void {
  const paths = getAccountProfilePaths(account)
  try {
    rmSync(paths.browserDataDir, { recursive: true, force: true })
    mkdirSync(paths.browserDataDir, { recursive: true })
  } catch {
    // bỏ qua lỗi xóa file đang bị khóa
  }
}

/** Chọn engine theo tỷ lệ hỗn hợp (75% Chromium / 25% Camoufox — Nguyên tắc #5) cố định theo từng UID. */
export function pickEngineForAccount(
  configured: 'chromium' | 'camoufox' | 'mixed',
  account: Pick<Account, 'id' | 'uid'>
): 'chromium' | 'camoufox' {
  if (configured === 'chromium') return 'chromium'
  if (configured === 'camoufox') return 'camoufox'
  const seed = deterministicSeed(profileKeyFor(account))
  return seed % 4 === 0 ? 'camoufox' : 'chromium'
}

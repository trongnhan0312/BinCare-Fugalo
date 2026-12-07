// ===== Lưu trữ dữ liệu JSON (accounts, proxies, logs, jobs, settings) =====

import { app, safeStorage } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, type Account, type Folder, type Job, type LogEntry, type LogLevel, type ProxyInfo, type Settings } from './types'
import { uid } from './utils'

const ENC_PREFIX = 'enc:'

function canEncrypt(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

function encryptStr(val: string | undefined): string | undefined {
  if (!val || val.startsWith(ENC_PREFIX) || !canEncrypt()) return val
  try {
    return ENC_PREFIX + safeStorage.encryptString(val).toString('base64')
  } catch {
    return val
  }
}

function decryptStr(val: string | undefined): string | undefined {
  if (!val || !val.startsWith(ENC_PREFIX)) return val
  try {
    return safeStorage.decryptString(Buffer.from(val.slice(ENC_PREFIX.length), 'base64'))
  } catch {
    return val
  }
}

function transformAccountSecrets(a: Account, fn: (v: string | undefined) => string | undefined): Account {
  return {
    ...a,
    fbPassword: fn(a.fbPassword),
    emailPassword: fn(a.emailPassword),
    twoFaSecret: fn(a.twoFaSecret),
    token: fn(a.token),
    cookies: (a.cookies ?? []).map((c) => ({ ...c, value: fn(c.value) ?? c.value }))
  }
}

function transformDBSecrets(data: DB, fn: (v: string | undefined) => string | undefined): DB {
  return {
    ...data,
    accounts: (data.accounts ?? []).map((a) => transformAccountSecrets(a, fn)),
    deletedAccounts: (data.deletedAccounts ?? []).map((a) => transformAccountSecrets(a, fn)),
    proxies: (data.proxies ?? []).map((p) => ({ ...p, password: fn(p.password) ?? '' })),
    settings: {
      ...data.settings,
      captchaApiKey: fn(data.settings.captchaApiKey) ?? '',
      geminiApiKey: fn(data.settings.geminiApiKey) ?? '',
      twoFaApiKey: fn(data.settings.twoFaApiKey) ?? ''
    }
  }
}

interface DB {
  accounts: Account[]
  deletedAccounts: Account[]
  proxies: ProxyInfo[]
  logs: LogEntry[]
  settings: Settings
  jobs: Job[]
  folders: Folder[]
}

let db: DB | null = null
let filePath = ''
let saveTimer: NodeJS.Timeout | null = null

type ChangeListener = () => void
const listeners = new Set<ChangeListener>()

function notifyChange(): void {
  for (const fn of listeners) fn()
}

export function onStoreChange(fn: ChangeListener): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

function defaultDB(): DB {
  return { accounts: [], deletedAccounts: [], proxies: [], logs: [], settings: { ...DEFAULT_SETTINGS }, jobs: [], folders: [] }
}

export function initStore(): void {
  filePath = join(app.getPath('userData'), 'bincare-data.json')
  // Di chuyển dữ liệu từ phiên bản cũ (AccNest) sang tên file mới — giữ nguyên dữ liệu người dùng
  if (!existsSync(filePath)) {
    const legacyPath = join(app.getPath('userData'), 'accnest-data.json')
    try {
      if (existsSync(legacyPath)) {
        mkdirSync(app.getPath('userData'), { recursive: true })
        writeFileSync(filePath, readFileSync(legacyPath, 'utf-8'), 'utf-8')
      }
    } catch {
      // lỗi di chuyển không chặn việc khởi động — app sẽ bắt đầu với dữ liệu trống
    }
  }
  if (existsSync(filePath)) {
    try {
      const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as Partial<DB>
      db = {
        ...defaultDB(),
        ...raw,
        settings: { ...DEFAULT_SETTINGS, ...(raw.settings ?? {}) }
      }
      // Dọn tên tự sinh cũ: "Acc 61577243259458" → "61577243259458" (đổi 1 lần khi load, không phụ thuộc nơi hiển thị)
      // + đảm bảo mọi acc đều có trường thư mục (file dữ liệu cũ chưa có)
      db.accounts = db.accounts.map((a) => ({
        ...a,
        name: /^Acc\s+\d+$/.test(a.name) && a.uid ? a.uid : a.name,
        folderId: a.folderId ?? null
      }))
      // Đảm bảo deletedAccounts tồn tại (file cũ chưa có)
      if (!db.deletedAccounts) db.deletedAccounts = []
      // Giải mã các trường nhạy cảm (mật khẩu, 2FA, cookie, API key...) nếu đã được mã hóa bằng safeStorage
      db = transformDBSecrets(db, decryptStr)
    } catch (err) {
      // Không âm thầm ghi đè file hỏng — sao lưu file lỗi + thử khôi phục từ bản backup .bak
      console.error('Đọc file dữ liệu thất bại:', err)
      try {
        copyFileSync(filePath, `${filePath}.corrupt-${Date.now()}`)
      } catch {
        // bỏ qua lỗi sao lưu
      }
      const bakPath = `${filePath}.bak`
      if (existsSync(bakPath)) {
        try {
          const rawBak = JSON.parse(readFileSync(bakPath, 'utf-8')) as Partial<DB>
          db = {
            ...defaultDB(),
            ...rawBak,
            settings: { ...DEFAULT_SETTINGS, ...(rawBak.settings ?? {}) }
          }
          if (!db.deletedAccounts) db.deletedAccounts = []
          db = transformDBSecrets(db, decryptStr)
        } catch {
          db = defaultDB()
        }
      } else {
        db = defaultDB()
      }
    }
  } else {
    db = defaultDB()
  }
}

/** Ghi ngay ra đĩa theo kiểu atomic (tmp -> rename) + giữ bản sao lưu .bak (gọi khi thoát app) */
export function flushSave(): void {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (!db || !filePath) return
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    const tmpPath = `${filePath}.tmp`
    const bakPath = `${filePath}.bak`
    // Mã hóa các trường nhạy cảm (safeStorage) trước khi ghi xuống đĩa; bộ nhớ RAM vẫn giữ bản rõ
    const data = JSON.stringify(transformDBSecrets(db, encryptStr), null, 2)
    writeFileSync(tmpPath, data, 'utf-8')
    if (existsSync(filePath)) {
      try {
        copyFileSync(filePath, bakPath)
      } catch {
        // lỗi tạo backup không chặn việc lưu chính
      }
    }
    renameSync(tmpPath, filePath)
  } catch (err) {
    console.error('Lưu dữ liệu thất bại:', err)
  }
}

/** Ghi trì hoãn (debounce) để tránh ghi đĩa liên tục. Mọi thao tác ghi dữ liệu đều đi qua save() nên cũng
 * báo cho giao diện biết để đẩy snapshot mới (trước đây notifyChange không bao giờ được gọi → UI không cập nhật).
 * addLog gọi save(false) vì log riêng lẻ đã được đẩy qua sự kiện 'log' nhẹ — tránh ngập IPC khi chạy hàng loạt. */
export function save(notify = true): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(flushSave, 400)
  if (notify) notifyChange()
}

function getDB(): DB {
  if (!db) throw new Error('Store chưa được khởi tạo')
  return db
}

// ---------- Accounts ----------

export function listAccounts(): Account[] {
  return getDB().accounts
}

export function getAccount(id: string): Account | undefined {
  return getDB().accounts.find((a) => a.id === id)
}

/** Đánh giá "giá trị" của acc: càng có nhiều thông tin → điểm cao hơn. Dùng để ưu tiên giữ acc tốt hơn khi trùng UID. */
export function scoreAccount(a: Account): number {
  let s = 0
  if (a.cookies?.length) s += 10
  if (a.fbPassword) s += 8
  if (a.twoFaSecret) s += 6
  if (a.email) s += 5
  if (a.emailPassword) s += 3
  if (a.token) s += 4
  if (a.status === 'live') s += 7
  if (a.fbName) s += 2
  if (a.friends && a.friends > 0) s += 2
  return s
}

export function addAccounts(list: Account[]): void {
  const db = getDB()
  // Thêm tất cả acc — KHÔNG tự động xóa trùng UID
  // Mỗi acc có ID riêng nên dù UID giống nhau vẫn là acc riêng biệt
  let added = 0
  for (const acc of list) {
    db.accounts.push(acc)
    added++
  }
  if (added > 0) save()
  if (added > 0) {
    addLog('info', `Import: đã thêm ${added} tài khoản`)
  }
}

export function upsertAccount(acc: Account): void {
  const dbRef = getDB()
  const idx = dbRef.accounts.findIndex((a) => a.id === acc.id)
  if (idx >= 0) dbRef.accounts[idx] = acc
  else dbRef.accounts.push(acc)
  save()
}

/** Cập nhật hàng loạt nhiều tài khoản trong 1 lần save() & 1 lần pushSnapshot() duy nhất */
export function upsertAccountsBatch(updates: Account[]): void {
  if (updates.length === 0) return
  const dbRef = getDB()
  const indexById = new Map<string, number>()
  dbRef.accounts.forEach((a, i) => indexById.set(a.id, i))
  for (const acc of updates) {
    const idx = indexById.get(acc.id)
    if (idx !== undefined) {
      dbRef.accounts[idx] = acc
    } else {
      indexById.set(acc.id, dbRef.accounts.length)
      dbRef.accounts.push(acc)
    }
  }
  save()
}

export function removeAccounts(ids: string[]): void {
  const dbRef = getDB()
  dbRef.accounts = dbRef.accounts.filter((a) => !ids.includes(a.id))
  save()
}

// ---------- Trash ----------

export function listDeletedAccounts(): Account[] {
  return getDB().deletedAccounts
}

/** Chuyển tài khoản vào thùng rác (xóa mềm). */
export function moveToTrash(ids: string[]): void {
  const dbRef = getDB()
  const toMove = dbRef.accounts.filter((a) => ids.includes(a.id))
  if (toMove.length === 0) return
  dbRef.accounts = dbRef.accounts.filter((a) => !ids.includes(a.id))
  dbRef.deletedAccounts.push(...toMove)
  save()
}

/** Khôi phục tài khoản từ thùng rác về lại danh sách chính. */
export function restoreFromTrash(ids: string[]): void {
  const dbRef = getDB()
  const toRestore = dbRef.deletedAccounts.filter((a) => ids.includes(a.id))
  if (toRestore.length === 0) return
  dbRef.deletedAccounts = dbRef.deletedAccounts.filter((a) => !ids.includes(a.id))
  dbRef.accounts.push(...toRestore)
  save()
}

/** Xóa vĩnh viễn các tài khoản trong thùng rác. */
export function permanentDelete(ids: string[]): void {
  const dbRef = getDB()
  dbRef.deletedAccounts = dbRef.deletedAccounts.filter((a) => !ids.includes(a.id))
  save()
}

/** Xóa hết thùng rác. */
export function emptyTrash(): void {
  getDB().deletedAccounts = []
  save()
}

// ---------- Folders ----------

export function listFolders(): Folder[] {
  return getDB().folders
}

export function addFolder(name: string): Folder {
  const folder: Folder = { id: uid('folder'), name: name.trim() || 'Thư mục mới', createdAt: Date.now() }
  getDB().folders.push(folder)
  save()
  return folder
}

export function removeFolder(id: string): void {
  const dbRef = getDB()
  dbRef.folders = dbRef.folders.filter((f) => f.id !== id)
  // Xóa tham chiếu thư mục trong tài khoản
  dbRef.accounts = dbRef.accounts.map((a) => (a.folderId === id ? { ...a, folderId: null } : a))
  save()
}

export function setAccountsFolder(ids: string[], folderId: string | null): void {
  const dbRef = getDB()
  dbRef.accounts = dbRef.accounts.map((a) => (ids.includes(a.id) ? { ...a, folderId } : a))
  save()
}

// ---------- Proxies ----------

export function listProxies(): ProxyInfo[] {
  return getDB().proxies
}

export function getProxy(id: string): ProxyInfo | undefined {
  return getDB().proxies.find((p) => p.id === id)
}

export function addProxies(list: ProxyInfo[]): void {
  getDB().proxies.push(...list)
  save()
}

export function upsertProxy(p: ProxyInfo): void {
  const dbRef = getDB()
  const idx = dbRef.proxies.findIndex((x) => x.id === p.id)
  if (idx >= 0) dbRef.proxies[idx] = p
  else dbRef.proxies.push(p)
  save()
}

export function removeProxies(ids: string[]): void {
  const dbRef = getDB()
  dbRef.proxies = dbRef.proxies.filter((p) => !ids.includes(p.id))
  // Xóa tham chiếu proxy trong tài khoản
  dbRef.accounts = dbRef.accounts.map((a) => (a.proxyId && ids.includes(a.proxyId) ? { ...a, proxyId: null } : a))
  save()
}

// ---------- Logs ----------

type LogListener = (entry: LogEntry) => void
const logListeners = new Set<LogListener>()

/** Đăng ký lắng nghe log mới — dùng để đẩy từng dòng log xuống giao diện bằng sự kiện nhẹ thay vì snapshot đầy đủ. */
export function onLog(fn: LogListener): () => void {
  logListeners.add(fn)
  return () => {
    logListeners.delete(fn)
  }
}

export function addLog(level: LogLevel, message: string, accountId?: string, accountName?: string): LogEntry {
  const dbRef = getDB()
  const entry: LogEntry = { id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, time: Date.now(), level, message, accountId, accountName }
  dbRef.logs.push(entry)
  if (dbRef.logs.length > 2000) dbRef.logs = dbRef.logs.slice(-2000)
  save(false)
  // Gửi log xuống giao diện SAU khi ghi — nếu listener có lỗi thì không ảnh hưởng việc lưu dữ liệu
  for (const fn of logListeners) fn(entry)
  return entry
}

export function listLogs(): LogEntry[] {
  return getDB().logs
}

export function clearLogs(): void {
  getDB().logs = []
  save()
}

// ---------- Settings ----------

export function getSettings(): Settings {
  // Merge với DEFAULT_SETTINGS để đảm bảo field mới luôn có giá trị mặc định
  // (file dữ liệu cũ chưa có browserGap, browserAutoArrange, browserFitScreen...)
  const raw = getDB().settings as Partial<Settings>
  const merged: Settings = { ...DEFAULT_SETTINGS, ...raw }
  // Luôn ưu tiên dùng Camoufox làm engine trình duyệt chính
  merged.browserEngine = 'camoufox'
  if (raw.browserFitScreen === undefined) {
    merged.browserFitScreen = true
    if (raw.browserRows === 2) {
      merged.browserRows = 1
    }
  }
  return merged
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const dbRef = getDB()
  dbRef.settings = { ...dbRef.settings, ...patch }
  save()
  return dbRef.settings
}

// ---------- Jobs ----------

export function listJobs(): Job[] {
  return getDB().jobs
}

export function getJob(id: string): Job | undefined {
  return getDB().jobs.find((j) => j.id === id)
}

export function upsertJob(job: Job): void {
  const dbRef = getDB()
  const idx = dbRef.jobs.findIndex((j) => j.id === job.id)
  if (idx >= 0) dbRef.jobs[idx] = job
  else dbRef.jobs.push(job)
  save()
}

export function removeJobs(ids: string[]): void {
  const dbRef = getDB()
  dbRef.jobs = dbRef.jobs.filter((j) => !ids.includes(j.id))
  save()
}

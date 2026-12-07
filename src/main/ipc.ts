// ===== IPC: cầu nối giữa giao diện (renderer) và logic (main) =====

import { BrowserWindow, dialog, ipcMain } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import * as store from './store'
import { parseAccountLine, parseProxies, uid } from './utils'
import { applyActionResult, checkAccount, runAction, runLongSession, scanAccountInfo, STATUS_MESSAGES } from './automation/actions'
import {
  arrangeOpenContexts,
  closeAllOpenContexts,
  closeBrowserIfHeadlessChanged,
  getOpenContextAccountIds,
  isStopRequested,
  onOpenContextsChange,
  requestStopAll,
  resetStopAll
} from './automation/browser'
import { ensureBundledBrowser, getBrowserStatus, onBrowserInstallProgress } from './automation/browserInstall'
import { getCamoufoxStatus } from './automation/camoufoxAdapter'
import { resolveCheckpoint } from './automation/checkpoint'
import { generateTotp, loginAccount } from './automation/login'
import { testProxy } from './automation/proxy'
import { startJob, stopAllJobs, stopJob } from './automation/scheduler'
import type { Account, AddAccountsPayload, BrowserStatus, CamoufoxStatus, CheckResult, Folder, Job, JobInput, LoginManyResult, LoginResult, NewProxyInput, ParsedAccountInput, ProxyInfo, ProxyTestResult, ResolveCheckpointResult, RunManyResult, Settings, Snapshot, TwoFaCodeItem } from './types'

export function broadcast(channel: string, payload?: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send(channel, payload)
  }
}

function buildSnapshot(): Snapshot {
  return {
    accounts: store.listAccounts(),
    deletedAccounts: store.listDeletedAccounts(),
    proxies: store.listProxies(),
    logs: store.listLogs(),
    jobs: store.listJobs(),
    folders: store.listFolders(),
    settings: store.getSettings(),
    openContexts: getOpenContextAccountIds()
  }
}

function createAccount(item: ParsedAccountInput, payload: AddAccountsPayload): Account {
  const now = Date.now()
  return {
    id: uid('acc'),
    name: item.name?.trim() || item.uid || 'Chưa đặt tên',
    uid: item.uid ?? '',
    cookies: item.cookies ?? [],
    email: item.email ?? '',
    emailPassword: item.emailPassword ?? '',
    fbPassword: item.fbPassword ?? '',
    twoFaSecret: item.twoFaSecret ?? '',
    token: item.token ?? '',
    backupEmail: item.backupEmail ?? '',
    proxyId: payload.proxyId,
    folderId: null,
    status: 'pending',
    ageDays: payload.ageDays ?? 0,
    lastCheck: null,
    lastActive: null,
    createdAt: now,
    notes: payload.notes ?? '',
    error: undefined
  }
}

function parseAndCreateAccounts(text: string, payload: AddAccountsPayload): Account[] {
  const created: Account[] = []
  for (const line of text.split(/\r?\n/)) {
    const parsed = parseAccountLine(line, payload.fieldOrder)
    if (parsed) created.push(createAccount(parsed, payload))
  }
  return created
}

/** Acc có khả năng check live bằng UID (có uid hoặc cookie c_user — giá trị cookie chính là UID). */
function isUidCheckable(a: Account): boolean {
  return (a.uid ?? '').trim() !== '' || (a.cookies ?? []).some((c) => c.name.toLowerCase() === 'c_user')
}

// Số thứ tự đợt check — chỉ đợt mới nhất được broadcast progress, tránh 2 đợt (tự động + tay)
// chạy song song làm nhảy/nhòe card tiến trình trên giao diện
let checkRunSeq = 0

/** Kiểm tra live hàng loạt bằng UID (HTTP thuần, không mở trình duyệt) và cập nhật trạng thái từng acc.
 *  Dùng chung cho nút "Kiểm tra" và tự động check ngay sau khi thêm tài khoản. */
async function runChecks(accounts: Account[]): Promise<{ done: number; total: number }> {
  // Không có acc nào để check → không broadcast progress (tránh reset card tiến trình đang chạy của người dùng)
  if (accounts.length === 0) return { done: 0, total: 0 }
  const runId = ++checkRunSeq
  const isLatest = (): boolean => runId === checkRunSeq
  let done = 0
  const total = accounts.length
  await Promise.all(
    accounts.map(async (acc) => {
      const proxy = acc.proxyId ? store.getProxy(acc.proxyId) ?? null : null
      const result = await checkAccount(acc, proxy)
      const cur = store.getAccount(acc.id)
      if (cur) {
        store.upsertAccount({
          ...cur,
          status: result.status,
          // Chỉ ghi loại checkpoint khi acc thực sự checkpoint; nếu kết quả không xác định loại thì giữ
          // loại đã biết của acc (tránh đổi nhầm 956 thành 282 khi check live), còn live thì xóa loại cũ
          checkpointType: result.status === 'checkpoint' ? result.checkpointType ?? cur.checkpointType ?? '282' : null,
          lastCheck: Date.now(),
          error: result.status === 'unknown' ? result.message : undefined
        })
      }
      done += 1
      // Chỉ broadcast khi vẫn là đợt mới nhất — đợt cũ không được phép đè tiến trình của đợt mới
      if (isLatest()) {
        broadcast('check-progress', {
          done,
          total,
          current: { id: acc.id, name: acc.name, status: result.status, message: result.message }
        })
      }
      store.addLog(
        result.status === 'live' ? 'success' : result.status === 'unknown' ? 'warn' : 'error',
        `[${acc.name}] ${result.message}`,
        acc.id,
        acc.name
      )
    })
  )
  if (isLatest()) broadcast('check-progress', { done: total, total, current: null })
  return { done, total }
}

/** Lưu kết quả giải checkpoint chưa thành công (loại checkpoint phát hiện được, trạng thái, lỗi) vào store. */
function persistCheckpointResult(id: string, result: ResolveCheckpointResult): void {
  if (result.ok) return
  const cur = store.getAccount(id)
  if (!cur) return
  store.upsertAccount({
    ...cur,
    ...(result.status ? { status: result.status, lastCheck: Date.now() } : {}),
    // Giữ loại đã biết của acc nếu kết quả giải không xác định loại (tránh đè 956 thành 282)
    checkpointType: result.checkpointType ?? cur.checkpointType ?? '282',
    error: result.message
  })
}

/** Đăng nhập một acc (ưu tiên cookie, dự phòng UID/email + mật khẩu + 2FA) và cập nhật cookie/trạng thái vào store. */
async function runLogin(acc: Account): Promise<LoginResult> {
  const proxy = acc.proxyId ? store.getProxy(acc.proxyId) ?? null : null
  const result = await loginAccount(acc, proxy)
  if (result.cookies && result.cookies.length) {
    const cur = store.getAccount(acc.id)
    if (cur) {
      const cUserCookie = result.cookies.find((c) => c.name === 'c_user')
      store.upsertAccount({
        ...cur,
        cookies: result.cookies,
        uid: cur.uid || cUserCookie?.value || '',
        status: result.ok ? 'live' : result.status ?? 'unknown',
        checkpointType: result.ok ? null : result.checkpointType ?? cur.checkpointType ?? '282',
        lastCheck: Date.now(),
        error: result.ok ? undefined : result.message
      })
    }
  } else if (result.status === 'checkpoint' || result.checkpointType) {
    // Đăng nhập dính checkpoint nhưng không trả cookie — vẫn phải lưu trạng thái + loại checkpoint
    const cur = store.getAccount(acc.id)
    if (cur) {
      store.upsertAccount({
        ...cur,
        status: result.status ?? cur.status,
        checkpointType: result.checkpointType ?? cur.checkpointType ?? '282',
        lastCheck: Date.now(),
        error: result.message
      })
    }
  }
  store.addLog(result.ok ? 'success' : 'warn', `[${acc.name}] ${result.message}`, acc.id, acc.name)
  return result
}

/** Đăng nhập xong → tự check live + quét thông tin (tên FB, bạn bè, 2FA, cookie mới). */
async function runLoginAndCheck(acc: Account): Promise<LoginResult> {
  const loginResult = await runLogin(acc)
  // Nếu Camoufox đã xác nhận LIVE và lưu sẵn cookie mới → không cần mở thêm trình duyệt kiểm tra lại
  if (loginResult.ok && loginResult.status === 'live') {
    return loginResult
  }
  // Đăng nhập thành công (chưa rõ status) → chạy check live + quét thông tin ngay
  if (loginResult.ok) {
    store.addLog('info', `[${acc.name}] Đăng nhập thành công — đang kiểm tra trạng thái + quét thông tin...`, acc.id, acc.name)
    const proxy = acc.proxyId ? store.getProxy(acc.proxyId) ?? null : null
    const freshCookies = loginResult.cookies ?? acc.cookies
    // Bước 1: Check live
    const checkResult = await checkAccount({ ...acc, cookies: freshCookies }, proxy)
    const cur = store.getAccount(acc.id)
    if (cur) {
      store.upsertAccount({
        ...cur,
        status: checkResult.status,
        checkpointType: checkResult.status === 'checkpoint' ? checkResult.checkpointType ?? cur.checkpointType ?? '282' : null,
        lastCheck: Date.now(),
        error: checkResult.status !== 'live' ? checkResult.message : undefined
      })
    }
    store.addLog(
      checkResult.status === 'live' ? 'success' : 'warn',
      `[${acc.name}] Sau đăng nhập: ${STATUS_MESSAGES[checkResult.status]} — ${checkResult.message}`,
      acc.id,
      acc.name
    )
    // Bước 2: Nếu live → quét thông tin (tên FB, bạn bè, 2FA) + cập nhật cookie phiên mới
    if (checkResult.status === 'live') {
      store.addLog('info', `[${acc.name}] Đang quét thông tin tài khoản + cập nhật cookie...`, acc.id, acc.name)
      try {
        const scanResult = await scanAccountInfo({ ...acc, cookies: freshCookies }, proxy)
        if (scanResult.ok) {
          store.addLog('success', `[${acc.name}] ${scanResult.message}`, acc.id, acc.name)
        } else {
          store.addLog('warn', `[${acc.name}] Quét thông tin: ${scanResult.message}`, acc.id, acc.name)
        }
      } catch (err) {
        store.addLog('warn', `[${acc.name}] Lỗi quét thông tin: ${(err instanceof Error ? err.message : String(err)).slice(0, 100)}`, acc.id, acc.name)
      }
    }
    // Trả về kết quả kết hợp
    return {
      ...loginResult,
      status: checkResult.status,
      message: `${loginResult.message} → ${STATUS_MESSAGES[checkResult.status]}`
    }
  }
  return loginResult
}

export function registerIpc(): void {
  // Đẩy snapshot mới xuống giao diện khi danh sách cửa sổ trình duyệt đang giữ mở thay đổi
  onOpenContextsChange(() => pushSnapshot())

  // Đẩy từng dòng log mới xuống giao diện bằng sự kiện nhẹ (tránh đẩy snapshot đầy đủ mỗi dòng log)
  store.onLog((entry) => broadcast('log', entry))

  // ---------- Trình duyệt ----------

  // Đẩy tiến trình tải Chromium xuống giao diện (trang Cài đặt)
  onBrowserInstallProgress((phase, message) => broadcast('browser-install-progress', { phase, message }))

  // Trạng thái môi trường trình duyệt: Chrome/Edge hệ thống + Chromium kèm sẵn đã tải chưa
  ipcMain.handle('browser:status', (): BrowserStatus => getBrowserStatus())

  // Trạng thái môi trường Camoufox (Python 3.11+ & gói camoufox[geoip])
  ipcMain.handle('browser:camoufoxStatus', (_e, force = false): Promise<CamoufoxStatus> => getCamoufoxStatus(Boolean(force)))

  // Tải Chromium kèm sẵn (chỉ tải khi chưa có) — có tiến trình qua sự kiện browser-install-progress
  ipcMain.handle('browser:downloadChromium', async (): Promise<{ ok: boolean; message: string }> => {
    return ensureBundledBrowser(false)
  })

  ipcMain.handle('browser:openContexts', (): string[] => getOpenContextAccountIds())

  // Sắp xếp lại cửa sổ trình duyệt đang giữ mở thành lưới theo cài đặt.
  // Nhận toàn bộ settings từ renderer để lưu + xếp ngay.
  ipcMain.handle('browser:arrange', (_e, opts?: unknown): boolean => {
    if (opts && typeof opts === 'object') {
      const o = opts as Record<string, unknown>
      const patch: Partial<import('./types').Settings> = {}
      if (typeof o.browserCols === 'number') patch.browserCols = Math.max(1, Math.min(10, Math.round(o.browserCols)))
      if (typeof o.browserRows === 'number') patch.browserRows = Math.max(1, Math.min(10, Math.round(o.browserRows)))
      if (typeof o.browserWinW === 'number') patch.browserWinW = Math.max(300, Math.min(1920, Math.round(o.browserWinW)))
      if (typeof o.browserWinH === 'number') patch.browserWinH = Math.max(200, Math.min(1080, Math.round(o.browserWinH)))
      if (typeof o.browserGap === 'number') patch.browserGap = Math.max(0, Math.min(50, Math.round(o.browserGap)))
      if (typeof o.browserFitScreen === 'boolean') patch.browserFitScreen = o.browserFitScreen
      if (typeof o.browserAutoArrange === 'boolean') patch.browserAutoArrange = o.browserAutoArrange
      if (Object.keys(patch).length > 0) store.updateSettings(patch)
    }
    arrangeOpenContexts(true) // force=true: sắp xếp ngay kể cả khi tắt "Tự xếp lại"
    return true
  })

  // Đóng tất cả cửa sổ trình duyệt đang giữ mở (sau đăng nhập/giải checkpoint).
  // Cũng yêu cầu dừng thao tác đang chạy — đóng cửa sổ giữa chừng sẽ làm đăng nhập đang chạy
  // thoát sạch với thông báo "đã ngừng" thay vì lỗi "trình duyệt đã bị đóng".
  ipcMain.handle('browser:closeAll', async (): Promise<number> => {
    requestStopAll()
    return closeAllOpenContexts()
  })

  // Yêu cầu dừng toàn bộ thao tác đang chạy (đăng nhập, kiểm tra, giải checkpoint...)
  ipcMain.handle('browser:stopAll', (): boolean => {
    requestStopAll()
    return true
  })

  // ---------- Accounts ----------

  ipcMain.handle('accounts:list', (): Account[] => store.listAccounts())

  ipcMain.handle('accounts:add', (_e, payload: AddAccountsPayload): number => {
    const created = parseAndCreateAccounts(payload.text ?? '', payload)
    if (created.length) store.addAccounts(created)
    // Tự động check live bằng UID ngay sau khi thêm để cập nhật trạng thái acc mới (chạy nền, có tiến trình)
    const toCheck = created.filter(isUidCheckable)
    if (toCheck.length) {
      store.addLog('info', `Tự động kiểm tra live ${toCheck.length}/${created.length} tài khoản vừa thêm...`)
      void runChecks(toCheck).catch(() => undefined)
    }
    return created.length
  })

  ipcMain.handle('accounts:update', (_e, acc: Account): boolean => {
    if (acc?.id) store.upsertAccount(acc)
    return true
  })

  ipcMain.handle('accounts:remove', (_e, ids: string[]): boolean => {
    // Chuyển vào thùng rác thay vì xóa vĩnh viễn
    store.moveToTrash(ids)
    return true
  })

  ipcMain.handle('accounts:listDeleted', (): Account[] => {
    return store.listDeletedAccounts()
  })

  ipcMain.handle('accounts:restoreFromTrash', (_e, ids: string[]): boolean => {
    store.restoreFromTrash(ids)
    return true
  })

  ipcMain.handle('accounts:permanentDelete', (_e, ids: string[]): boolean => {
    store.permanentDelete(ids)
    return true
  })

  ipcMain.handle('accounts:emptyTrash', (): boolean => {
    store.emptyTrash()
    return true
  })

  ipcMain.handle('accounts:setProxy', (_e, ids: string[], proxyId: string | null): boolean => {
    const updates: Account[] = []
    for (const id of ids) {
      const acc = store.getAccount(id)
      if (acc) updates.push({ ...acc, proxyId })
    }
    store.upsertAccountsBatch(updates)
    return true
  })

  // Gán proxy ĐÃ LƯU (nhiều proxy) cho nhiều acc — phân bổ theo chế độ sequential/roundrobin/shared
  ipcMain.handle(
    'accounts:assignSavedProxies',
    (
      _e,
      payload: { proxyIds: string[]; accountIds: string[]; mode?: 'sequential' | 'shared' | 'roundrobin' }
    ): boolean => {
      const { proxyIds, accountIds, mode = 'roundrobin' } = payload
      if (proxyIds.length === 0 || accountIds.length === 0) return false
      const updates: Account[] = []
      for (let i = 0; i < accountIds.length; i++) {
        const acc = store.getAccount(accountIds[i])
        if (!acc) continue
        let proxyId: string | null = null
        if (mode === 'shared') {
          proxyId = proxyIds[0]
        } else if (mode === 'roundrobin') {
          proxyId = proxyIds[i % proxyIds.length]
        } else {
          // sequential: chỉ acc có proxy gán, acc thừa không được gán
          proxyId = i < proxyIds.length ? proxyIds[i] : null
        }
        updates.push({ ...acc, proxyId })
      }
      store.upsertAccountsBatch(updates)
      return true
    }
  )

  // Gán proxy HÀNG LOẠT: dán danh sách proxy → lưu tất cả vào store → phân đều cho các acc đang chọn
  // theo chế độ 1 proxy / 1 acc (nếu proxy ít hơn acc thì dùng lại vòng tròn; chỉ 1 proxy thì tất cả
  // acc dùng chung proxy đó). Trả về số proxy đã lưu + số acc đã được gán + danh sách id proxy mới
  // (để giao diện tự kiểm tra sống/chết ngay sau khi gán).
  ipcMain.handle(
    'accounts:assignProxiesMany',
    (
      _e,
      payload: { text: string; accountIds: string[]; mode?: 'sequential' | 'shared' | 'roundrobin'; accountsPerProxy?: number }
    ): { saved: number; assigned: number; proxyIds: string[] } => {
      const items = parseProxies(payload.text ?? '')
      if (items.length === 0) return { saved: 0, assigned: 0, proxyIds: [] }
      const created: ProxyInfo[] = items.map((i) => ({
        id: uid('px'),
        protocol: i.protocol,
        host: String(i.host).trim(),
        port: Number(i.port),
        username: i.username ?? '',
        password: i.password ?? '',
        status: 'untested',
        latencyMs: null,
        lastTest: null,
        lastError: null
      }))
      store.addProxies(created)
      const ids = payload.accountIds ?? []
      const mode = payload.mode ?? 'sequential'
      const updates: Account[] = []

      if (mode === 'shared') {
        // Chế độ chung: 1 proxy cho N acc (tất cả acc dùng chung 1 proxy đầu tiên)
        const sharedProxy = created[0]
        for (const id of ids) {
          const acc = store.getAccount(id)
          if (acc && sharedProxy) {
            updates.push({ ...acc, proxyId: sharedProxy.id })
          }
        }
      } else if (mode === 'roundrobin') {
        // Chế độ vòng tròn: proxy hết thì quay lại proxy đầu tiên
        // VD: 15 proxy, 20 acc → acc 1-15 dùng proxy 1-15, acc 16-20 dùng proxy 1-5
        for (let i = 0; i < ids.length; i++) {
          const acc = store.getAccount(ids[i])
          const proxy = created[i % created.length]
          if (acc && proxy) {
            updates.push({ ...acc, proxyId: proxy.id })
          }
        }
      } else {
        // Chế độ mặc định: sequential — 1 acc / 1 proxy, proxy hết thì dừng
        for (let i = 0; i < ids.length; i++) {
          const acc = store.getAccount(ids[i])
          const proxy = i < created.length ? created[i] : undefined
          if (acc && proxy) {
            updates.push({ ...acc, proxyId: proxy.id })
          }
        }
      }
      store.upsertAccountsBatch(updates)
      return { saved: created.length, assigned: updates.length, proxyIds: created.map((p) => p.id) }
    }
  )

  ipcMain.handle('accounts:setFolder', (_e, ids: string[], folderId: string | null): boolean => {
    store.setAccountsFolder(ids, folderId)
    return true
  })

  ipcMain.handle('accounts:import', async (): Promise<number> => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (!win) return 0
    const res = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Dữ liệu acc', extensions: ['txt', 'json', 'log', 'csv'] }]
    })
    if (res.canceled || !res.filePaths[0]) return 0
    const content = readFileSync(res.filePaths[0], 'utf-8')
    const payload: AddAccountsPayload = { text: content, proxyId: null, ageDays: 0, notes: `Nhập từ file: ${res.filePaths[0]}` }
    const created = parseAndCreateAccounts(content, payload)
    if (created.length) {
      store.addAccounts(created)
      // Tự động check live bằng UID ngay sau khi nhập file để cập nhật trạng thái acc mới
      const toCheck = created.filter(isUidCheckable)
      if (toCheck.length) {
        store.addLog('info', `Tự động kiểm tra live ${toCheck.length}/${created.length} tài khoản vừa nhập...`)
        void runChecks(toCheck).catch(() => undefined)
      }
    }
    return created.length
  })

  ipcMain.handle('accounts:export', async (_e, ids?: string[]): Promise<string | null> => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (!win) return null
    // Lọc acc theo IDs (nếu có), nếu không thì lấy tất cả
    const allAccounts = store.listAccounts()
    const accounts = (ids && ids.length) ? allAccounts.filter((a) => ids.includes(a.id)) : allAccounts
    if (accounts.length === 0) return null
    const res = await dialog.showSaveDialog(win, {
      defaultPath: `bincare-accounts-${Date.now()}.txt`,
      filters: [{ name: 'Text', extensions: ['txt'] }]
    })
    if (res.canceled || !res.filePath) return null
    // Loại bỏ acc trùng UID — ưu tiên giữ acc có nhiều thông tin nhất (email, 2FA, cookie...)
    const uidGroups = new Map<string, typeof accounts>()
    const noUid: typeof accounts = []
    for (const a of accounts) {
      if (!a.uid) { noUid.push(a); continue }
      const g = uidGroups.get(a.uid)
      if (g) g.push(a)
      else uidGroups.set(a.uid, [a])
    }
    const unique = [...noUid]
    for (const group of uidGroups.values()) {
      if (group.length <= 1) { unique.push(group[0]); continue }
      group.sort((a, b) => store.scoreAccount(b) - store.scoreAccount(a))
      unique.push(group[0]) // Giữ acc điểm cao nhất
    }
    // Xuất theo định dạng acc gốc (pipe-separated): uid|password|2fa|token|cookie|email|pass_email|backup_email
    const lines: string[] = unique.map((acc) => {
      const cookieStr = acc.cookies.map((c) => `${c.name}=${c.value}`).join(';')
      return [
        acc.uid || '',
        acc.fbPassword || '',
        acc.twoFaSecret || '',
        acc.token || '',
        cookieStr,
        acc.email || '',
        acc.emailPassword || '',
        acc.backupEmail || ''
      ].join('|')
    })
    writeFileSync(res.filePath, lines.join('\n'), 'utf-8')
    return res.filePath
  })

  ipcMain.handle('accounts:testOne', async (_e, id: string): Promise<CheckResult> => {
    const acc = store.getAccount(id)
    if (!acc) return { status: 'unknown', message: 'Không tìm thấy tài khoản' }
    const proxy = acc.proxyId ? store.getProxy(acc.proxyId) ?? null : null
    const result = await checkAccount(acc, proxy)
    const cur = store.getAccount(id)
    if (cur) {
      store.upsertAccount({
        ...cur,
        status: result.status,
        // Chỉ ghi loại checkpoint khi acc thực sự checkpoint; giữ loại đã biết nếu kết quả không xác định
        checkpointType: result.status === 'checkpoint' ? result.checkpointType ?? cur.checkpointType ?? '282' : null,
        lastCheck: Date.now(),
        error: result.status === 'unknown' ? result.message : undefined
      })
    }
    store.addLog(
      result.status === 'live' ? 'success' : result.status === 'unknown' ? 'warn' : 'error',
      `[${acc.name}] ${result.message}`,
      acc.id,
      acc.name
    )
    return result
  })

  ipcMain.handle('accounts:getTwoFaCodes', (_e, ids: string[]): TwoFaCodeItem[] => {
    const remainingSec = 30 - (Math.floor(Date.now() / 1000) % 30)
    const out: TwoFaCodeItem[] = []
    for (const id of ids ?? []) {
      const acc = store.getAccount(id)
      if (!acc) continue
      const secret = (acc.twoFaSecret ?? '').trim()
      if (!secret) {
        out.push({ id: acc.id, name: acc.name, uid: acc.uid, code: null, remainingSec, error: 'Chưa có Key 2FA' })
        continue
      }
      try {
        const code = generateTotp(secret)
        out.push({ id: acc.id, name: acc.name, uid: acc.uid, code, remainingSec })
      } catch (err) {
        out.push({
          id: acc.id,
          name: acc.name,
          uid: acc.uid,
          code: null,
          remainingSec,
          error: err instanceof Error ? err.message : 'Key 2FA không hợp lệ'
        })
      }
    }
    return out
  })

  ipcMain.handle('accounts:login', async (_e, id: string): Promise<LoginResult> => {
    resetStopAll()
    const acc = store.getAccount(id)
    if (!acc) return { ok: false, message: 'Không tìm thấy tài khoản' }
    return runLoginAndCheck(acc)
  })

  // Đăng nhập hàng loạt song song (giới hạn bởi cài đặt concurrency trong withSlot)
  ipcMain.handle('accounts:loginMany', async (_e, ids: string[]): Promise<LoginManyResult> => {
    resetStopAll()
    const all = store.listAccounts()
    // Có thể đăng nhập: acc có cookie phiên (ưu tiên dùng cookie) hoặc có UID/email + mật khẩu (dự phòng)
    const accounts = (ids && ids.length ? all.filter((a) => ids.includes(a.id)) : all).filter(
      (a) => (a.cookies?.length ?? 0) > 0 || (a.fbPassword && (a.email || a.uid))
    )
    let done = 0
    let ok = 0
    const total = accounts.length
    await Promise.all(
      accounts.map(async (acc) => {
        const result = await runLoginAndCheck(acc)
        done += 1
        if (result.ok) ok += 1
        broadcast('login-progress', {
          done,
          total,
          current: { id: acc.id, name: acc.name, ok: result.ok, message: result.message }
        })
      })
    )
    broadcast('login-progress', { done: total, total, current: null })
    return { done, total, ok }
  })

  // Giải checkpoint hàng loạt song song theo cài đặt concurrency (mặc định 3 luồng cùng lúc)
  ipcMain.handle('accounts:resolveCheckpointMany', async (_e, ids: string[]): Promise<RunManyResult> => {
    resetStopAll()
    const all = store.listAccounts()
    const accounts =
      ids && ids.length
        ? all.filter((a) => ids.includes(a.id))
        : all.filter((a) => a.status === 'checkpoint' || a.status === 'review')
    let done = 0
    let ok = 0
    const total = accounts.length
    const maxParallel = Math.max(1, store.getSettings().concurrency || 3)
    let cursor = 0

    const runWorker = async (workerIdx: number): Promise<void> => {
      // Giãn nhẹ thời điểm khởi chạy giữa các worker (0ms, 800ms, 1600ms...) để 3 cửa sổ vào đúng 3 cột
      if (workerIdx > 0) {
        await new Promise((r) => setTimeout(r, workerIdx * 800))
      }
      while (!isStopRequested()) {
        const idx = cursor++
        if (idx >= accounts.length) break
        let acc = accounts[idx]
        const proxy = acc.proxyId ? store.getProxy(acc.proxyId) ?? null : null
        // ★ LOGIN TRƯỚC khi giải checkpoint — cookie có thể đã chết
        if (acc.fbPassword && (acc.uid || acc.email)) {
          store.addLog('info', `[${acc.name}] [checkpoint] Đang đăng nhập trước khi giải checkpoint...`, acc.id, acc.name)
          const loginRes = await runLogin(acc)
          if (loginRes.ok && loginRes.cookies?.length) {
            acc = { ...acc, cookies: loginRes.cookies }
            store.addLog('success', `[${acc.name}] [checkpoint] Đăng nhập thành công — cookie mới đã cập nhật`, acc.id, acc.name)
          } else if (!loginRes.ok) {
            store.addLog('warn', `[${acc.name}] [checkpoint] Đăng nhập thất bại: ${loginRes.message} — thử giải checkpoint với cookie cũ`, acc.id, acc.name)
          }
        }
        if (isStopRequested()) break
        const result = await resolveCheckpoint(acc, proxy)
        persistCheckpointResult(acc.id, result)
        done += 1
        if (result.ok) ok += 1
        broadcast('checkpoint-progress', {
          done,
          total,
          current: { id: acc.id, name: acc.name, ok: result.ok, message: result.message }
        })
      }
    }

    const workerCount = Math.min(maxParallel, Math.max(1, total))
    await Promise.all(Array.from({ length: workerCount }, (_, wIdx) => runWorker(wIdx)))
    broadcast('checkpoint-progress', { done: total, total, current: null })
    return { done, total, ok }
  })

  // Quét thông tin tài khoản (tên FB, số bạn bè, UID, trạng thái 2FA) + làm mới cookie phiên.
  // Cookie chết thì tự đăng nhập lại bằng mật khẩu (nếu có) — đăng nhập xong cũng tự quét thông tin.
  ipcMain.handle('accounts:scanInfoMany', async (_e, ids: string[]): Promise<RunManyResult> => {
    resetStopAll()
    const accounts = store.listAccounts().filter((a) => !ids || ids.length === 0 || ids.includes(a.id))
    let done = 0
    let ok = 0
    const total = accounts.length
    await Promise.all(
      accounts.map(async (acc) => {
        const proxy = acc.proxyId ? store.getProxy(acc.proxyId) ?? null : null
        let result = await scanAccountInfo(acc, proxy)
        // Cookie chết nhưng acc có mật khẩu → đăng nhập lại; syncInfo:true để đăng nhập xong tự quét
        // thông tin (đăng nhập thường bỏ qua bước quét này)
        if (!result.ok && !result.status && acc.fbPassword && (acc.uid || acc.email)) {
          const login = await loginAccount(acc, proxy, { syncInfo: true })
          result = login.ok
            ? { ok: true, message: 'Đã đăng nhập lại và quét xong thông tin (tên FB, bạn bè, 2FA) + cookie mới' }
            : {
                ok: false,
                message: `Cookie chết và đăng nhập lại thất bại: ${(login.message ?? '').slice(0, 140)}`,
                status: login.status
              }
        }
        const cur = store.getAccount(acc.id)
        if (cur) {
          store.upsertAccount({
            ...cur,
            ...(result.status ? { status: result.status, lastCheck: Date.now() } : {}),
            error: result.ok ? undefined : result.message
          })
        }
        done += 1
        if (result.ok) ok += 1
        store.addLog(result.ok ? 'success' : 'warn', `[${acc.name}] ${result.message}`, acc.id, acc.name)
        broadcast('scan-progress', {
          done,
          total,
          current: { id: acc.id, name: acc.name, ok: result.ok, message: result.message }
        })
      })
    )
    broadcast('scan-progress', { done: total, total, current: null })
    return { done, total, ok }
  })

  ipcMain.handle('accounts:check', async (_e, ids: string[]): Promise<{ done: number; total: number }> => {
    const accounts = store.listAccounts().filter((a) => !ids || ids.length === 0 || ids.includes(a.id))
    return runChecks(accounts)
  })

  // ---------- Proxies ----------

  ipcMain.handle('proxies:list', (): ProxyInfo[] => store.listProxies())

  ipcMain.handle('proxies:add', (_e, items: NewProxyInput[]): number => {
    const created: ProxyInfo[] = items.map((i) => ({
      id: uid('px'),
      protocol: i.protocol,
      host: String(i.host).trim(),
      port: Number(i.port),
      username: i.username ?? '',
      password: i.password ?? '',
      status: 'untested',
      latencyMs: null,
      lastTest: null,
      lastError: null
    }))
    if (created.length) store.addProxies(created)
    return created.length
  })

  ipcMain.handle('proxies:update', (_e, p: ProxyInfo): boolean => {
    // Sửa proxy → trạng thái cũ (kể cả lỗi) không còn đúng nữa, đưa về "chưa kiểm tra" để test lại
    if (p?.id) store.upsertProxy({ ...p, status: 'untested', latencyMs: null, lastTest: null, lastError: null })
    return true
  })

  ipcMain.handle('proxies:remove', (_e, ids: string[]): boolean => {
    store.removeProxies(ids)
    return true
  })

  ipcMain.handle('proxies:test', async (_e, id: string): Promise<ProxyTestResult> => {
    const p = store.getProxy(id)
    if (!p) return { ok: false, error: 'Không tìm thấy proxy' }
    const result = await testProxy(p)
    store.upsertProxy({
      ...p,
      status: result.ok ? 'ok' : 'fail',
      latencyMs: result.latencyMs ?? null,
      lastTest: Date.now(),
      lastError: result.ok ? null : (result.error ?? '').slice(0, 300) || null
    })
    return result
  })

  ipcMain.handle('proxies:testAll', async (): Promise<{ done: number; total: number }> => {
    const list = store.listProxies()
    let done = 0
    const total = list.length
    await Promise.all(
      list.map(async (p) => {
        const result = await testProxy(p)
        const cur = store.getProxy(p.id)
        if (cur) {
          store.upsertProxy({
            ...cur,
            status: result.ok ? 'ok' : 'fail',
            latencyMs: result.latencyMs ?? null,
            lastTest: Date.now(),
            lastError: result.ok ? null : (result.error ?? '').slice(0, 300) || null
          })
        }
        done += 1
      })
    )
    return { done, total }
  })

  // Kiểm tra nhanh một danh sách proxy cụ thể (dùng để test proxy vừa gán cho acc).
  // Chạy song song giới hạn bởi withSlot — trả về số lượng sống/chết để giao diện báo kết quả.
  ipcMain.handle('proxies:testMany', async (_e, ids: string[]): Promise<{ done: number; total: number; ok: number }> => {
    const list = store.listProxies().filter((p) => (ids ?? []).includes(p.id))
    let done = 0
    let ok = 0
    const total = list.length
    await Promise.all(
      list.map(async (p) => {
        const result = await testProxy(p)
        const cur = store.getProxy(p.id)
        if (cur) {
          store.upsertProxy({
            ...cur,
            status: result.ok ? 'ok' : 'fail',
            latencyMs: result.latencyMs ?? null,
            lastTest: Date.now(),
            lastError: result.ok ? null : (result.error ?? '').slice(0, 300) || null
          })
        }
        done += 1
        if (result.ok) ok += 1
      })
    )
    return { done, total, ok }
  })

  // ---------- Thư mục ----------

  ipcMain.handle('folders:list', (): Folder[] => store.listFolders())

  ipcMain.handle('folders:add', (_e, name: string): Folder => {
    return store.addFolder(name ?? '')
  })

  ipcMain.handle('folders:remove', (_e, id: string): boolean => {
    store.removeFolder(id)
    return true
  })

  // ---------- Logs ----------

  ipcMain.handle('logs:list', () => store.listLogs())
  ipcMain.handle('logs:clear', (): boolean => {
    store.clearLogs()
    return true
  })

  // ---------- Settings ----------

  ipcMain.handle('settings:get', (): Settings => store.getSettings())
  ipcMain.handle('settings:update', (_e, patch: Partial<Settings>): Settings => {
    const updated = store.updateSettings(patch)
    // Đổi chế độ cửa sổ trình duyệt ("Chạy ẩn" / "Chờ xác minh thủ công") → đóng trình duyệt đang chạy
    // nếu chế độ ẩn/hiện thay đổi, để lần mở kế tiếp dùng ngay chế độ mới (không cần khởi động lại app)
    if (closeBrowserIfHeadlessChanged({ headless: updated.headless, manualCaptcha: updated.manualCaptcha })) {
      store.addLog(
        'info',
        'Đã áp dụng thay đổi chế độ cửa sổ trình duyệt — trình duyệt sẽ được mở lại với chế độ mới ở lần thao tác kế tiếp.'
      )
    }
    // Chỉ sắp xếp lại khi cài đặt bố cục cửa sổ thực sự thay đổi
    if (
      patch.browserCols !== undefined ||
      patch.browserRows !== undefined ||
      patch.browserGap !== undefined ||
      patch.browserFitScreen !== undefined
    ) {
      arrangeOpenContexts()
    }
    // Đẩy snapshot xuống giao diện để store renderer luôn đồng bộ với cài đặt mới
    pushSnapshot()
    return updated
  })

  // ---------- Jobs ----------

  ipcMain.handle('jobs:list', (): Job[] => store.listJobs())

  ipcMain.handle('jobs:add', (_e, input: JobInput): Job => {
    const minCount = Math.max(1, Number(input.minCount) || 1)
    const job: Job = {
      id: uid('job'),
      name: (input.name || 'Kế hoạch mới').trim(),
      action: input.action,
      accountIds: input.accountIds ?? [],
      minCount,
      maxCount: Math.max(minCount, Number(input.maxCount) || minCount),
      intervalMin: Math.max(1, Number(input.intervalMin) || 20),
      intervalMax: Math.max(Math.max(1, Number(input.intervalMin) || 20), Number(input.intervalMax) || 90),
      target: input.target ?? '',
      text: input.text ?? '',
      enabled: true,
      running: false,
      createdAt: Date.now(),
      lastRun: null
    }
    store.upsertJob(job)
    return job
  })

  ipcMain.handle('jobs:update', (_e, job: Job): boolean => {
    if (job?.id) {
      if (!job.enabled && job.running) {
        // Tắt kế hoạch đang chạy thì phải dừng vòng lặp ngay
        stopJob(job.id)
        store.upsertJob({ ...job, running: false })
      } else {
        store.upsertJob(job)
      }
    }
    return true
  })

  ipcMain.handle('jobs:remove', (_e, id: string): boolean => {
    stopJob(id)
    store.removeJobs([id])
    return true
  })

  ipcMain.handle('jobs:start', (_e, id: string): boolean => {
    startJob(id)
    return true
  })

  ipcMain.handle('jobs:stop', (_e, id: string): boolean => {
    stopJob(id)
    return true
  })

  ipcMain.handle('jobs:stopAll', (): boolean => {
    stopAllJobs()
    return true
  })

  // Chạy nhanh 1 lượt hành động của kế hoạch trên các acc đã chọn (không phải vòng lặp nền)
  ipcMain.handle('jobs:runOnce', async (_e, jobId: string, accountIds: string[]): Promise<RunManyResult> => {
    const job = store.getJob(jobId)
    if (!job) return { done: 0, total: 0, ok: 0 }
    const accounts = store
      .listAccounts()
      .filter((a) => (accountIds ?? []).includes(a.id) && a.status !== 'banned' && a.status !== 'dead')
    let done = 0
    let ok = 0
    const total = accounts.length
    await Promise.all(
      accounts.map(async (acc) => {
        const result = await runAction({
          account: acc,
          proxy: acc.proxyId ? store.getProxy(acc.proxyId) ?? null : null,
          action: job.action,
          minCount: job.minCount,
          maxCount: job.maxCount,
          target: job.target || undefined,
          text: job.text || undefined
        })
        const now = Date.now()
        if (result.ok) {
          ok += 1
          store.addLog('success', `[${job.name}] ${acc.name}: ${result.detail}`, acc.id, acc.name)
        } else if (result.status && result.status !== 'live') {
          store.addLog('warn', `[${job.name}] ${acc.name}: ${STATUS_MESSAGES[result.status]}`, acc.id, acc.name)
        } else {
          store.addLog('error', `[${job.name}] ${acc.name}: ${result.error ?? 'Thất bại'}`, acc.id, acc.name)
        }
        applyActionResult(acc.id, result, now)
        done += 1
        broadcast('run-progress', {
          done,
          total,
          current: { id: acc.id, name: acc.name, ok: result.ok, message: result.detail ?? result.error ?? '' }
        })
      })
    )
    broadcast('run-progress', { done: total, total, current: null })
    return { done, total, ok }
  })

  // ---------- Long Session ----------

  ipcMain.handle('accounts:runLongSession', async (_e, accountId: string, opts?: { weights?: Record<string, number>; actionQueue?: string[]; delayMultiplier?: number; scriptDelayMin?: number; scriptDelayMax?: number }) => {
    resetStopAll() // Reset cờ dừng trước khi bắt đầu session mới
    const account = store.getAccount(accountId)
    if (!account) return { ok: false, message: 'Không tìm thấy tài khoản' }
    const proxy = account.proxyId ? store.getProxy(account.proxyId) ?? null : null
    const result = await runLongSession({
      account,
      proxy,
      weights: opts?.weights,
      actionQueue: opts?.actionQueue,
      delayMultiplier: opts?.delayMultiplier ?? 1.0,
      scriptDelayMin: opts?.scriptDelayMin,
      scriptDelayMax: opts?.scriptDelayMax
    })
    // Đọc lại tài khoản mới nhất từ store để không ghi đè cookie/trạng thái vừa được cập nhật trong session
    if (result.ok && result.stats.actions > 0) {
      const fresh = store.getAccount(accountId)
      if (fresh) store.upsertAccount({ ...fresh, lastActive: Date.now(), error: undefined })
    }
    return result
  })
}

/** Gửi toàn bộ trạng thái hiện tại xuống renderer. */
export function pushSnapshot(): void {
  broadcast('store-updated', buildSnapshot())
}

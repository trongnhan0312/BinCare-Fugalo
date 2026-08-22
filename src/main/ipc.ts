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
import { resolveCheckpoint } from './automation/checkpoint'
import { loginAccount } from './automation/login'
import { testProxy } from './automation/proxy'
import { startJob, stopAllJobs, stopJob } from './automation/scheduler'
import type { Account, AddAccountsPayload, BrowserStatus, CheckResult, Folder, Job, JobInput, LoginManyResult, LoginResult, NewProxyInput, ParsedAccountInput, ProxyInfo, ProxyTestResult, ResolveCheckpointResult, RunManyResult, Settings, Snapshot } from './types'

export function broadcast(channel: string, payload?: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send(channel, payload)
  }
}

function buildSnapshot(): Snapshot {
  return {
    accounts: store.listAccounts(),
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

  // Tải Chromium kèm sẵn (chỉ tải khi chưa có) — có tiến trình qua sự kiện browser-install-progress
  ipcMain.handle('browser:downloadChromium', async (): Promise<{ ok: boolean; message: string }> => {
    return ensureBundledBrowser(false)
  })

  ipcMain.handle('browser:openContexts', (): string[] => getOpenContextAccountIds())

  // Sắp xếp lại cửa sổ trình duyệt đang giữ mở thành lưới theo cài đặt.
  // Có thể truyền cols/rows để áp dụng ngay tỉ lệ đang chọn (và lưu lại 2 thông số này).
  ipcMain.handle('browser:arrange', (_e, cols?: unknown, rows?: unknown): boolean => {
    const c = typeof cols === 'number' ? Math.max(1, Math.min(8, Math.round(cols))) : undefined
    const r = typeof rows === 'number' ? Math.max(1, Math.min(6, Math.round(rows))) : undefined
    if (c !== undefined || r !== undefined) {
      store.updateSettings({
        ...(c !== undefined ? { browserCols: c } : {}),
        ...(r !== undefined ? { browserRows: r } : {})
      })
    }
    arrangeOpenContexts()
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
    store.removeAccounts(ids)
    return true
  })

  ipcMain.handle('accounts:setProxy', (_e, ids: string[], proxyId: string | null): boolean => {
    for (const id of ids) {
      const acc = store.getAccount(id)
      if (acc) store.upsertAccount({ ...acc, proxyId })
    }
    return true
  })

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
      const accountsPerProxy = Math.max(1, payload.accountsPerProxy ?? 1)
      let assigned = 0

      if (mode === 'shared') {
        // Chế độ chung: 1 proxy cho N acc (tất cả acc dùng chung 1 proxy đầu tiên)
        const sharedProxy = created[0]
        for (const id of ids) {
          const acc = store.getAccount(id)
          if (acc && sharedProxy) {
            store.upsertAccount({ ...acc, proxyId: sharedProxy.id })
            assigned += 1
          }
        }
      } else if (mode === 'roundrobin') {
        // Chế độ vòng tròn: proxy hết thì quay lại proxy đầu tiên
        // VD: 15 proxy, 20 acc → acc 1-15 dùng proxy 1-15, acc 16-20 dùng proxy 1-5
        for (let i = 0; i < ids.length; i++) {
          const acc = store.getAccount(ids[i])
          const proxy = created[i % created.length]
          if (acc && proxy) {
            store.upsertAccount({ ...acc, proxyId: proxy.id })
            assigned += 1
          }
        }
      } else {
        // Chế độ mặc định: sequential — 1 acc / 1 proxy, proxy hết thì dừng
        for (let i = 0; i < ids.length; i++) {
          const acc = store.getAccount(ids[i])
          const proxy = i < created.length ? created[i] : undefined
          if (acc && proxy) {
            store.upsertAccount({ ...acc, proxyId: proxy.id })
            assigned += 1
          }
        }
      }
      return { saved: created.length, assigned, proxyIds: created.map((p) => p.id) }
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
    // Xuất thông tin chi tiết từng acc ra TXT
    const lines: string[] = []
    lines.push('=== BINCARE ACCOUNT EXPORT ===')
    lines.push(`Ngày xuất: ${new Date().toLocaleString('vi-VN')}`)
    lines.push(`Số tài khoản: ${accounts.length}`)
    lines.push('')
    accounts.forEach((acc, idx) => {
      lines.push(`--- Account ${idx + 1} ---`)
      lines.push(`Tên: ${acc.name || '(chưa có)'}`)
      lines.push(`UID: ${acc.uid || '(chưa có)'}`)
      lines.push(`Email: ${acc.email || '(chưa có)'}`)
      lines.push(`Mật khẩu FB: ${acc.fbPassword || '(chưa có)'}`)
      lines.push(`Mật khẩu email: ${acc.emailPassword || '(chưa có)'}`)
      lines.push(`Trạng thái: ${acc.status || 'unknown'}`)
      lines.push(`Checkpoint: ${acc.checkpointType || 'Không'}`)
      lines.push(`2FA: ${acc.twoFaSecret || '(chưa có)'}`)
      lines.push(`Thư mục: ${acc.folderId || '(chưa xếp)'}`)
      lines.push(`Proxy: ${acc.proxyId || '(không dùng)'}`)
      lines.push(`Cookie: ${acc.cookies.length > 0 ? `${acc.cookies.length} cookie` : '(chưa có)'}`)
      lines.push(`Ghi chú: ${acc.notes || '(không có)'}`)
      lines.push(`Lần check cuối: ${acc.lastCheck ? new Date(acc.lastCheck).toLocaleString('vi-VN') : '(chưa check)'}`)
      if (acc.error) lines.push(`Lỗi: ${acc.error}`)
      lines.push('')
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

  ipcMain.handle('accounts:login', async (_e, id: string): Promise<LoginResult> => {
    resetStopAll()
    const acc = store.getAccount(id)
    if (!acc) return { ok: false, message: 'Không tìm thấy tài khoản' }
    return runLogin(acc)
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
        const result = await runLogin(acc)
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

  // Giải checkpoint hàng loạt (chỉ các acc đang ở trạng thái checkpoint), có tiến trình
  ipcMain.handle('accounts:resolveCheckpointMany', async (_e, ids: string[]): Promise<RunManyResult> => {
    resetStopAll()
    const all = store.listAccounts()
    // Gồm cả acc đang chờ xét duyệt (đã gửi thông tin xác minh) — phòng khi chờ mãi không được duyệt
    const accounts = (ids && ids.length ? all.filter((a) => ids.includes(a.id)) : all).filter(
      (a) => a.status === 'checkpoint' || a.status === 'review'
    )
    let done = 0
    let ok = 0
    const total = accounts.length
    // Chạy HOÀN TOÀN tuần tự — 1 acc/lần
    // IMAP server (outlook.office365.com) reset kết nối nếu có >1 connection cùng lúc
    // Mỗi checkpoint cần: 1 Chromium context + 1 IMAP connection + xử lý video selfie
    for (let i = 0; i < accounts.length; i++) {
      if (isStopRequested()) break
      const acc = accounts[i]
      // Delay ngẫu nhiên 3-8s trước khi bắt đầu mỗi acc — tránh patterns detection
      if (i > 0) {
        const jitter = 3000 + Math.random() * 5000
        store.addLog('info', `[checkpoint] Chờ ${Math.round(jitter / 1000)}s trước acc tiếp theo (${done + 1}/${total})`)
        await new Promise((r) => setTimeout(r, jitter))
      }
      const proxy = acc.proxyId ? store.getProxy(acc.proxyId) ?? null : null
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
    if (patch.browserCols !== undefined || patch.browserRows !== undefined) {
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
}

// ---------- Long Session ----------

ipcMain.handle('accounts:runLongSession', async (_e, accountId: string, opts?: { weights?: Record<string, number>; delayMultiplier?: number }) => {
  resetStopAll() // Reset cờ dừng trước khi bắt đầu session mới
  const account = store.getAccount(accountId)
  if (!account) return { ok: false, message: 'Không tìm thấy tài khoản' }
  const proxy = account.proxyId ? store.getProxy(account.proxyId) ?? null : null
  const result = await runLongSession({
    account,
    proxy,
    weights: opts?.weights,
    delayMultiplier: opts?.delayMultiplier ?? 1.0
  })
  // Cập nhật trạng thái acc sau session
  if (result.ok && result.stats.actions > 0) {
    store.upsertAccount({ ...account, lastActive: Date.now(), error: undefined })
  }
  return result
})

/** Gửi toàn bộ trạng thái hiện tại xuống renderer. */
export function pushSnapshot(): void {
  broadcast('store-updated', buildSnapshot())
}

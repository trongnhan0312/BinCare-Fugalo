// ===== Cầu nối an toàn giữa renderer và main =====

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type {
  Account,
  AddAccountsPayload,
  BrowserStatus,
  CamoufoxStatus,
  CheckProgressEvent,
  CheckResult,
  Folder,
  Job,
  JobInput,
  LogEntry,
  LoginManyResult,
  LoginProgressEvent,
  LoginResult,
  LongSessionResult,
  NewProxyInput,
  ProxyInfo,
  ProxyTestResult,
  RunManyResult,
  Settings,
  Snapshot,
  TwoFaCodeItem
} from '../main/types'

const api = {
  accounts: {
    list: (): Promise<Account[]> => ipcRenderer.invoke('accounts:list'),
    add: (payload: AddAccountsPayload): Promise<number> => ipcRenderer.invoke('accounts:add', payload),
    update: (acc: Account): Promise<boolean> => ipcRenderer.invoke('accounts:update', acc),
    remove: (ids: string[]): Promise<boolean> => ipcRenderer.invoke('accounts:remove', ids),
    setProxy: (ids: string[], proxyId: string | null): Promise<boolean> => ipcRenderer.invoke('accounts:setProxy', ids, proxyId),
    // Gán proxy hàng loạt: dán danh sách proxy → lưu + phân đều (1 proxy/acc, dùng lại vòng tròn)
    assignProxiesMany: (payload: { text: string; accountIds: string[]; mode?: 'sequential' | 'shared' | 'roundrobin'; accountsPerProxy?: number }): Promise<{ saved: number; assigned: number; proxyIds: string[] }> =>
      ipcRenderer.invoke('accounts:assignProxiesMany', payload),
    // Gán proxy đã lưu (nhiều proxy) cho nhiều acc — phân bổ theo chế độ sequential/roundrobin/shared
    assignSavedProxies: (payload: { proxyIds: string[]; accountIds: string[]; mode?: 'sequential' | 'shared' | 'roundrobin' }): Promise<boolean> =>
      ipcRenderer.invoke('accounts:assignSavedProxies', payload),
    setFolder: (ids: string[], folderId: string | null): Promise<boolean> => ipcRenderer.invoke('accounts:setFolder', ids, folderId),
    check: (ids: string[]): Promise<{ done: number; total: number }> => ipcRenderer.invoke('accounts:check', ids),
    scanInfoMany: (ids: string[]): Promise<RunManyResult> => ipcRenderer.invoke('accounts:scanInfoMany', ids),
    testOne: (id: string): Promise<CheckResult> => ipcRenderer.invoke('accounts:testOne', id),
    getTwoFaCodes: (ids: string[]): Promise<TwoFaCodeItem[]> => ipcRenderer.invoke('accounts:getTwoFaCodes', ids),
    login: (id: string): Promise<LoginResult> => ipcRenderer.invoke('accounts:login', id),
    loginMany: (ids: string[]): Promise<LoginManyResult> => ipcRenderer.invoke('accounts:loginMany', ids),
    resolveCheckpointMany: (ids: string[]): Promise<RunManyResult> => ipcRenderer.invoke('accounts:resolveCheckpointMany', ids),
    importFile: (): Promise<number> => ipcRenderer.invoke('accounts:import'),
    exportFile: (ids?: string[]): Promise<string | null> => ipcRenderer.invoke('accounts:export', ids),
    runLongSession: (id: string, opts?: { weights?: Record<string, number>; actionQueue?: string[]; delayMultiplier?: number; scriptDelayMin?: number; scriptDelayMax?: number }): Promise<LongSessionResult> =>
      ipcRenderer.invoke('accounts:runLongSession', id, opts),
    listDeleted: (): Promise<Account[]> => ipcRenderer.invoke('accounts:listDeleted'),
    restoreFromTrash: (ids: string[]): Promise<boolean> => ipcRenderer.invoke('accounts:restoreFromTrash', ids),
    permanentDelete: (ids: string[]): Promise<boolean> => ipcRenderer.invoke('accounts:permanentDelete', ids),
    emptyTrash: (): Promise<boolean> => ipcRenderer.invoke('accounts:emptyTrash')
  },
  browser: {
    openContexts: (): Promise<string[]> => ipcRenderer.invoke('browser:openContexts'),
    arrange: (opts?: { browserCols?: number; browserRows?: number; browserWinW?: number; browserWinH?: number; browserGap?: number; browserFitScreen?: boolean; browserAutoArrange?: boolean }): Promise<boolean> => ipcRenderer.invoke('browser:arrange', opts),
    closeAll: (): Promise<number> => ipcRenderer.invoke('browser:closeAll'),
    stopAll: (): Promise<boolean> => ipcRenderer.invoke('browser:stopAll'),
    status: (): Promise<BrowserStatus> => ipcRenderer.invoke('browser:status'),
    camoufoxStatus: (force?: boolean): Promise<CamoufoxStatus> => ipcRenderer.invoke('browser:camoufoxStatus', force),
    downloadChromium: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('browser:downloadChromium')
  },
  folders: {
    list: (): Promise<Folder[]> => ipcRenderer.invoke('folders:list'),
    add: (name: string): Promise<Folder> => ipcRenderer.invoke('folders:add', name),
    remove: (id: string): Promise<boolean> => ipcRenderer.invoke('folders:remove', id)
  },
  proxies: {
    list: (): Promise<ProxyInfo[]> => ipcRenderer.invoke('proxies:list'),
    add: (items: NewProxyInput[]): Promise<number> => ipcRenderer.invoke('proxies:add', items),
    update: (p: ProxyInfo): Promise<boolean> => ipcRenderer.invoke('proxies:update', p),
    remove: (ids: string[]): Promise<boolean> => ipcRenderer.invoke('proxies:remove', ids),
    test: (id: string): Promise<ProxyTestResult> => ipcRenderer.invoke('proxies:test', id),
    testAll: (): Promise<{ done: number; total: number }> => ipcRenderer.invoke('proxies:testAll'),
    testMany: (ids: string[]): Promise<{ done: number; total: number; ok: number }> => ipcRenderer.invoke('proxies:testMany', ids)
  },
  logs: {
    list: (): Promise<LogEntry[]> => ipcRenderer.invoke('logs:list'),
    clear: (): Promise<boolean> => ipcRenderer.invoke('logs:clear')
  },
  settings: {
    get: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
    update: (patch: Partial<Settings>): Promise<Settings> => ipcRenderer.invoke('settings:update', patch)
  },
  jobs: {
    list: (): Promise<Job[]> => ipcRenderer.invoke('jobs:list'),
    add: (input: JobInput): Promise<Job> => ipcRenderer.invoke('jobs:add', input),
    update: (job: Job): Promise<boolean> => ipcRenderer.invoke('jobs:update', job),
    remove: (id: string): Promise<boolean> => ipcRenderer.invoke('jobs:remove', id),
    start: (id: string): Promise<boolean> => ipcRenderer.invoke('jobs:start', id),
    stop: (id: string): Promise<boolean> => ipcRenderer.invoke('jobs:stop', id),
    stopAll: (): Promise<boolean> => ipcRenderer.invoke('jobs:stopAll'),
    runOnce: (jobId: string, accountIds: string[]): Promise<RunManyResult> => ipcRenderer.invoke('jobs:runOnce', jobId, accountIds)
  },
  /** Đăng ký lắng nghe sự kiện từ main; trả về hàm hủy đăng ký. */
  on: <T = unknown>(channel: string, cb: (payload: T) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: T): void => cb(payload)
    ipcRenderer.on(channel, listener)
    return () => {
      ipcRenderer.removeListener(channel, listener)
    }
  }
}

export type Api = typeof api

contextBridge.exposeInMainWorld('api', api)

export type { Snapshot, CheckProgressEvent, LoginProgressEvent }

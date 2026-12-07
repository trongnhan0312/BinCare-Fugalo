import { create } from 'zustand'
import { DEFAULT_SETTINGS, type Account, type CheckProgressEvent, type CheckpointProgressEvent, type Folder, type Job, type LogEntry, type LoginProgressEvent, type ProxyInfo, type RunProgressEvent, type ScanProgressEvent, type Settings, type Snapshot } from '../../main/types'

export interface Toast {
  id: string
  type: 'success' | 'error' | 'info' | 'warn'
  message: string
}

interface AppState {
  accounts: Account[]
  deletedAccounts: Account[]
  proxies: ProxyInfo[]
  logs: LogEntry[]
  jobs: Job[]
  folders: Folder[]
  settings: Settings
  // Id các tài khoản đang có cửa sổ trình duyệt được giữ mở
  openContexts: string[]
  ready: boolean
  initError: string | null
  toasts: Toast[]
  checkProgress: CheckProgressEvent | null
  scanProgress: ScanProgressEvent | null
  loginProgress: LoginProgressEvent | null
  runProgress: RunProgressEvent | null
  checkpointProgress: CheckpointProgressEvent | null
  longSessionRunning: boolean
  setLongSessionRunning: (running: boolean) => void
  hydrate: () => Promise<void>
  refresh: () => Promise<void>
  notify: (type: Toast['type'], message: string) => void
  dismissToast: (id: string) => void
}

let toastSeq = 0
// Lưu danh sách hàm hủy listener IPC để tránh nhân đôi listener khi Vite HMR reload module
let ipcUnsubs: Array<() => void> = []

export const useApp = create<AppState>()((set, get) => {
  const applySnapshot = (s: Snapshot): void => {
    set({
      accounts: s.accounts,
      deletedAccounts: s.deletedAccounts ?? [],
      proxies: s.proxies,
      logs: s.logs,
      jobs: s.jobs,
      folders: s.folders ?? [],
      settings: s.settings,
      openContexts: s.openContexts ?? []
    })
  }

  const refresh = async (): Promise<void> => {
    const [accounts, deletedAccounts, proxies, logs, jobs, folders, settings, openContexts] = await Promise.all([
      window.api.accounts.list(),
      window.api.accounts.listDeleted(),
      window.api.proxies.list(),
      window.api.logs.list(),
      window.api.jobs.list(),
      window.api.folders.list(),
      window.api.settings.get(),
      window.api.browser.openContexts()
    ])
    applySnapshot({ accounts, deletedAccounts, proxies, logs, jobs, folders, settings, openContexts })
  }

  // Hủy listener cũ (nếu có) trước khi đăng ký mới — chống chồng chéo sự kiện khi HMR
  for (const off of ipcUnsubs) off()
  ipcUnsubs = [
    window.api.on<Snapshot>('store-updated', applySnapshot),
    window.api.on<LogEntry>('log', (entry) => {
      set((s) => ({ logs: [...s.logs.slice(-1999), entry] }))
    }),
    window.api.on<CheckProgressEvent>('check-progress', (e) => {
      set({ checkProgress: e })
    }),
    window.api.on<ScanProgressEvent>('scan-progress', (e) => {
      set({ scanProgress: e })
    }),
    window.api.on<LoginProgressEvent>('login-progress', (e) => {
      set({ loginProgress: e })
    }),
    window.api.on<RunProgressEvent>('run-progress', (e) => {
      set({ runProgress: e })
    }),
    window.api.on<CheckpointProgressEvent>('checkpoint-progress', (e) => {
      set({ checkpointProgress: e })
    })
  ]

  return {
    accounts: [],
    deletedAccounts: [],
    proxies: [],
    logs: [],
    jobs: [],
    folders: [],
    settings: { ...DEFAULT_SETTINGS },
    openContexts: [],
    ready: false,
    initError: null,
    toasts: [],
    checkProgress: null,
    scanProgress: null,
    loginProgress: null,
    runProgress: null,
    checkpointProgress: null,
    longSessionRunning: false,
    setLongSessionRunning: (running) => set({ longSessionRunning: running }),

    hydrate: async () => {
      try {
        set({ initError: null })
        await refresh()
        set({ ready: true })
      } catch (err) {
        set({ initError: err instanceof Error ? err.message : 'Không thể tải dữ liệu từ tiến trình chính' })
      }
    },

    refresh,

    notify: (type, message) => {
      toastSeq += 1
      const id = `toast_${toastSeq}`
      set((s) => ({ toasts: [...s.toasts, { id, type, message }] }))
      setTimeout(() => get().dismissToast(id), 4500)
    },

    dismissToast: (id) => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
    }
  }
})

import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronRight, Columns, Copy, Download, Folder, FolderOpen, FolderPlus, FolderX, Globe, GripVertical, KeyRound, Pencil, Play, Plus, RotateCcw, ScanEye, Search, ShieldCheck, Square, Trash2, Unlock, Upload, UserPlus, Users, Workflow, X, XCircle } from 'lucide-react'
import { useApp } from '../store'
import {
  ACTION_LABELS,
  countAccountLines,
  FIELD_ROLE_LABELS,
  fmtRelative,
  formatPreviewLabel,
  menuPosition,
  parseProxies,
  previewAccounts,
  STATUS_META
} from '../utils'
import { CHECK_SESSION_COOKIES, type Account, type AccountFieldKey, type AccountStatus } from '../../../main/types'
import { PageHeader } from '../components/PageHeader'
import { StatusBadge } from '../components/StatusBadge'
import { Modal } from '../components/Modal'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { EmptyState } from '../components/EmptyState'
import { ProgressBanners } from '../components/ProgressBanners'

const FILTERS: Array<{ key: 'all' | AccountStatus; label: string }> = [
  { key: 'all', label: 'Tất cả' },
  { key: 'live', label: 'Hoạt động' },
  { key: 'checkpoint', label: 'Checkpoint' },
  { key: 'review', label: 'Chờ xét duyệt' },
  { key: 'banned', label: 'Bị khóa' },
  { key: 'dead', label: 'Cookie chết' },
  { key: 'pending', label: 'Chờ kiểm tra' }
]

// Các cột có thể hiển thị trong bảng Tài khoản — bật/tắt trong menu "Cột" trên thanh công cụ
type AccountColumnKey =
  | 'name'
  | 'fbName'
  | 'uid'
  | 'pass'
  | '2fa'
  | 'token'
  | 'email'
  | 'emailPassword'
  | 'backupEmail'
  | 'age'
  | 'friends'
  | 'status'
  | 'proxy'
  | 'cookie'
  | 'browser'
  | 'lastCheck'
  | 'lastActive'
  | 'notes'
  | 'actions'

const ACCOUNT_COLUMNS: Array<{ key: AccountColumnKey; label: string; secret?: boolean }> = [
  { key: 'name', label: 'Tài khoản' },
  { key: 'fbName', label: 'Tên Facebook' },
  { key: 'uid', label: 'UID' },
  { key: 'pass', label: 'Pass', secret: true },
  { key: '2fa', label: '2FA', secret: true },
  { key: 'token', label: 'Token', secret: true },
  { key: 'email', label: 'Tk mail' },
  { key: 'emailPassword', label: 'Mk mail', secret: true },
  { key: 'backupEmail', label: 'Email dự phòng' },
  { key: 'age', label: 'Tuổi' },
  { key: 'friends', label: 'Bạn bè' },
  { key: 'status', label: 'Trạng thái' },
  { key: 'proxy', label: 'Proxy' },
  { key: 'cookie', label: 'Cookie' },
  { key: 'browser', label: 'Trình duyệt' },
  { key: 'lastCheck', label: 'Kiểm tra gần nhất' },
  { key: 'lastActive', label: 'Hoạt động cuối' },
  { key: 'notes', label: 'Ghi chú' },
  { key: 'actions', label: 'Thao tác' }
]

const DEFAULT_ACCOUNT_COLUMNS: AccountColumnKey[] = [
  'name',
  'fbName',
  'uid',
  'pass',
  '2fa',
  'email',
  'emailPassword',
  'backupEmail',
  'age',
  'friends',
  'status',
  'proxy',
  'cookie',
  'browser',
  'lastCheck',
  'lastActive',
  'actions'
]

// Độ rộng mặc định từng cột (px) — dùng cho table-layout: fixed để các cột co giãn đúng
const DEFAULT_COL_WIDTHS: Partial<Record<AccountColumnKey, number>> = {
  name: 200,
  fbName: 160,
  uid: 120,
  pass: 120,
  '2fa': 190,
  token: 230,
  email: 160,
  emailPassword: 120,
  backupEmail: 160,
  age: 70,
  friends: 90,
  status: 150,
  proxy: 130,
  cookie: 90,
  browser: 100,
  lastCheck: 130,
  lastActive: 130,
  notes: 160,
  actions: 310
}

export function Accounts(): JSX.Element {
  const accounts = useApp((s) => s.accounts)
  const proxies = useApp((s) => s.proxies)
  const jobs = useApp((s) => s.jobs)
  const openContexts = useApp((s) => s.openContexts)
  // Chỉ subscribe boolean để bảng không re-render theo từng tick tiến trình
  const isRunningJob = useApp((s) => Boolean(s.runProgress?.current))
  const notify = useApp((s) => s.notify)
  const refresh = useApp((s) => s.refresh)
  const settings = useApp((s) => s.settings)
  const folders = useApp((s) => s.folders)

  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | AccountStatus>('all')
  // Thư mục đang lọc — null = tất cả, 'none' = chưa xếp thư mục, còn lại là id thư mục
  const [folderFilter, setFolderFilter] = useState<string | null>(null)
  const [folderMenuPos, setFolderMenuPos] = useState<{ x: number; y: number } | null>(null)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  // Menu con "Thêm vào thư mục" trong menu chuột phải
  const [folderSubPos, setFolderSubPos] = useState<{ x: number; y: number } | null>(null)
  const [confirmRemoveFolder, setConfirmRemoveFolder] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [addOpen, setAddOpen] = useState(false)
  const [proxyOpen, setProxyOpen] = useState(false)
  const [longSessionOpen, setLongSessionOpen] = useState(false)
  const [longSessionAccIds, setLongSessionAccIds] = useState<string[]>([])
  const [longSessionRunning, setLongSessionRunning] = useState<boolean>(false)
  const [longSessionWeights, setLongSessionWeights] = useState<Record<string, number>>({                  feedScroll: 35, like: 15, comment: 7, visitProfile: 6, addFriend: 3,
    acceptFriend: 4, viewNotifications: 4, browseMarketplace: 2, viewStories: 2,
    searchFriend: 5, joinGroup: 3, likePage: 3
  })
  const [editAcc, setEditAcc] = useState<Account | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [confirmDedup, setConfirmDedup] = useState(false)
  const [testingIds, setTestingIds] = useState<Set<string>>(new Set())
  const [loginIds, setLoginIds] = useState<Set<string>>(new Set())
  const [batchLogging, setBatchLogging] = useState(false)
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null)
  const [runJobOpen, setRunJobOpen] = useState(false)
  // Dòng cuối cùng được click bằng chuột trái — mốc để chọn khoảng liên tiếp bằng Shift
  const [lastAnchor, setLastAnchor] = useState<string | null>(null)
  // Menu thả xuống "Cột" trên thanh công cụ
  const [colPos, setColPos] = useState<{ x: number; y: number } | null>(null)
  // Độ rộng từng cột do người dùng kéo co giãn — lưu bền qua cài đặt accountColumnWidths.
  // Cột Thao tác luôn giữ tối thiểu 300px để các nút (Đăng nhập, Kiểm tra...) nằm vừa trên 1 hàng,
  // tránh hàng bị cao rỗng do nút xuống dòng.
  const [colWidths, setColWidths] = useState<Record<string, number>>(() => {
    const stored = settings.accountColumnWidths ?? {}
    const out = { ...stored }
    if ((out.actions ?? DEFAULT_COL_WIDTHS.actions) < 300) out.actions = 300
    return out
  })
  const colWidthsRef = useRef(colWidths)
  colWidthsRef.current = colWidths

  const resizeCleanupRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.()
    }
  }, [])

  // Kéo cạnh phải của ô tiêu đề để đổi độ rộng cột (throttle qua requestAnimationFrame); thả chuột thì lưu vào cài đặt
  const startResize = (key: AccountColumnKey, e: MouseEvent<HTMLSpanElement>): void => {
    e.preventDefault()
    e.stopPropagation()
    resizeCleanupRef.current?.()
    const startX = e.clientX
    const startW = colWidthsRef.current[key] ?? 140
    let currentW = startW
    let rafId = 0
    const min = key === 'actions' ? 300 : 60
    const onMove = (ev: globalThis.MouseEvent): void => {
      currentW = Math.max(min, Math.min(500, startW + (ev.clientX - startX)))
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0
          setColWidths((prev) => ({ ...prev, [key]: Math.round(currentW) }))
        })
      }
    }
    const cleanup = (): void => {
      if (rafId) cancelAnimationFrame(rafId)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
      resizeCleanupRef.current = null
    }
    const onUp = (): void => {
      cleanup()
      void window.api.settings.update({ accountColumnWidths: { ...colWidthsRef.current, [key]: Math.round(currentW) } })
    }
    resizeCleanupRef.current = cleanup
    document.body.style.cursor = 'col-resize'
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const [pageSize, setPageSize] = useState<number>(200)
  const [pageIndex, setPageIndex] = useState<number>(0)

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return accounts.filter((a) => {
      if (filter !== 'all' && a.status !== filter) return false
      // Lọc theo thư mục: 'none' = chưa xếp thư mục, còn lại = đúng id thư mục
      if (folderFilter === 'none') {
        if (a.folderId) return false
      } else if (folderFilter && a.folderId !== folderFilter) {
        return false
      }
      if (!q) return true
      return a.name.toLowerCase().includes(q) || a.uid.includes(q)
    })
  }, [accounts, search, filter, folderFilter])

  const totalPages = pageSize > 0 ? Math.max(1, Math.ceil(filtered.length / pageSize)) : 1
  const safePageIndex = Math.min(pageIndex, totalPages - 1)
  const visibleRows = useMemo(() => {
    if (pageSize <= 0) return filtered
    const start = safePageIndex * pageSize
    return filtered.slice(start, start + pageSize)
  }, [filtered, pageSize, safePageIndex])

  useEffect(() => {
    setPageIndex(0)
  }, [search, filter, folderFilter, pageSize])

  // Tra cứu nhanh acc đang có cửa sổ trình duyệt mở (Set thay vì includes trên từng dòng)
  const openSet = useMemo(() => new Set(openContexts), [openContexts])

  // Có thể đăng nhập: acc có cookie phiên (dùng cookie trước) hoặc có UID/email + mật khẩu (dự phòng)
  const loginableCount = useMemo(
    () => accounts.filter((a) => a.cookies.length > 0 || (a.fbPassword && (a.email || a.uid))).length,
    [accounts]
  )

  // Số acc theo từng trạng thái — hiển thị trong thanh trạng thái dưới bảng
  const statusCounts = useMemo(() => {
    const m: Record<AccountStatus, number> = { live: 0, checkpoint: 0, review: 0, banned: 0, dead: 0, pending: 0, unknown: 0 }
    for (const a of accounts) m[a.status] = (m[a.status] ?? 0) + 1
    return m
  }, [accounts])

  // Bản đồ tra cứu O(1) thay vì proxies.find / folders.find O(N×P) mỗi lần render
  const proxyMap = useMemo(() => new Map(proxies.map((p) => [p.id, p])), [proxies])
  const folderMap = useMemo(() => new Map(folders.map((f) => [f.id, f.name])), [folders])
  const folderCountMap = useMemo(() => {
    const counts = new Map<string, number>()
    for (const a of accounts) {
      if (a.folderId) counts.set(a.folderId, (counts.get(a.folderId) ?? 0) + 1)
    }
    return counts
  }, [accounts])

  const proxyOf = (id: string | null): string => {
    if (!id) return '—'
    const p = proxyMap.get(id)
    return p ? `${p.host}:${p.port}` : '—'
  }

  // Các cột đang hiển thị — giữ state cục bộ để bật/tắt phản hồi NGAY LẬP TỨC (không chờ IPC),
  // đồng thời lưu xuống cài đặt trong nền để lần mở app sau vẫn giữ đúng.
  const [visCols, setVisCols] = useState<AccountColumnKey[]>(() =>
    settings.accountColumns?.length ? (settings.accountColumns as AccountColumnKey[]) : DEFAULT_ACCOUNT_COLUMNS
  )
  const visibleCols = useMemo(() => new Set(visCols), [visCols])

  // Danh sách cột đang hiển thị theo ĐÚNG THỨ TỰ người dùng chọn (visCols) — kéo thả tiêu đề cột để đổi thứ tự.
  // Dùng cho cả phần đầu bảng lẫn thân bảng (colgroup/thead/tbody đều duyệt theo cols).
  const cols = useMemo(() => {
    const byKey = new Map(ACCOUNT_COLUMNS.map((c) => [c.key, c]))
    return visCols
      .map((k) => byKey.get(k))
      .filter((c): c is (typeof ACCOUNT_COLUMNS)[number] => c !== undefined)
  }, [visCols])

  const saveCols = (next: AccountColumnKey[]): void => {
    setVisCols(next)
    void window.api.settings.update({ accountColumns: next })
  }

  const toggleCol = (key: AccountColumnKey): void => {
    const next = visCols.includes(key) ? visCols.filter((c) => c !== key) : [...visCols, key]
    if (next.length === 0) {
      notify('warn', 'Phải giữ ít nhất 1 cột')
      return
    }
    saveCols(next)
  }

  // ---------- Kéo thả sắp xếp lại thứ tự cột ----------
  // Cột đang được kéo và cột đang trỏ tới (để hiện vạch báo vị trí thả)
  const [dragCol, setDragCol] = useState<AccountColumnKey | null>(null)
  const [dropTarget, setDropTarget] = useState<AccountColumnKey | null>(null)

  const onColDragStart = (key: AccountColumnKey, e: DragEvent<HTMLTableCellElement>): void => {
    // Không bắt đầu kéo khi bấm vào tay cầm co giãn độ rộng (góc phải ô tiêu đề)
    if ((e.target as HTMLElement).closest('.col-resize')) {
      e.preventDefault()
      return
    }
    setDragCol(key)
    setDropTarget(null)
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', key)
  }

  const onColDragOver = (key: AccountColumnKey, e: DragEvent<HTMLTableCellElement>): void => {
    if (!dragCol || dragCol === key) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDropTarget(key)
  }

  const onColDragLeave = (key: AccountColumnKey, e: DragEvent<HTMLTableCellElement>): void => {
    // Chỉ xóa vạch báo khi chuột thực sự rời khỏi ô tiêu đề (không phải đi vào con bên trong)
    const related = e.relatedTarget as Node | null
    if (related && e.currentTarget.contains(related)) return
    if (dropTarget === key) setDropTarget(null)
  }

  const onColDrop = (key: AccountColumnKey, e: DragEvent<HTMLTableCellElement>): void => {
    e.preventDefault()
    if (dragCol && dragCol !== key) {
      // Di chuyển cột đang kéo tới vị trí TRƯỚC cột đích
      const next = visCols.filter((k) => k !== dragCol)
      next.splice(next.indexOf(key), 0, dragCol)
      saveCols(next)
    }
    setDragCol(null)
    setDropTarget(null)
  }

  const onColDragEnd = (): void => {
    setDragCol(null)
    setDropTarget(null)
  }

  // Sao chép văn bản: dùng Clipboard API, dự phòng bằng execCommand cho môi trường file:// trong Electron
  const copyText = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      try {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        const ok = document.execCommand('copy')
        document.body.removeChild(ta)
        return ok
      } catch {
        return false
      }
    }
  }

  const copyCell = async (label: string, value?: string): Promise<void> => {
    if (!value) return
    const ok = await copyText(value)
    notify(ok ? 'info' : 'error', ok ? `Đã sao chép ${label}` : 'Không sao chép được')
  }

  // Sao chép dữ liệu các acc đang chọn theo định dạng: UID / Pass / Key 2FA / Email / Pass Mail / Mail khôi phục / Cookie / Toàn bộ
  const copySelectedAccounts = async (
    mode: 'uid' | 'pass' | '2fa' | 'email' | 'emailPassword' | 'backupEmail' | 'cookie' | 'full'
  ): Promise<void> => {
    const lines = selectedAccounts.map((a) => {
      switch (mode) {
        case 'uid':
          return a.uid
        case 'pass':
          return a.fbPassword ?? ''
        case '2fa':
          return a.twoFaSecret ?? ''
        case 'email':
          return a.email ?? ''
        case 'emailPassword':
          return a.emailPassword ?? ''
        case 'backupEmail':
          return a.backupEmail ?? ''
        case 'cookie':
          return a.cookies.map((c) => `${c.name}=${c.value}`).join(';')
        case 'full':
          return [
            a.uid,
            a.fbPassword ?? '',
            a.twoFaSecret ?? '',
            a.token ?? '',
            a.cookies.map((c) => `${c.name}=${c.value}`).join(';'),
            a.email ?? '',
            a.emailPassword ?? '',
            a.backupEmail ?? '',
            a.name
          ].join('|')
      }
    })
    // Toàn bộ: giữ cấu trúc cột, chỉ bỏ dòng trống rỗng; từng trường: bỏ giá trị trống
    const text = lines
      .filter((l) => (mode === 'full' ? l.replace(/\|/g, '').trim() !== '' : l.trim() !== ''))
      .join('\n')
    if (!text) {
      notify('warn', 'Không có dữ liệu để sao chép')
      return
    }
    const ok = await copyText(text)
    notify(ok ? 'success' : 'error', ok ? `Đã sao chép ${selectedAccounts.length} acc vào clipboard` : 'Không sao chép được')
  }

  // Ô dữ liệu nhạy cảm (pass / 2FA / mk mail): hiển thị giá trị thật, nhấn để sao chép
  const secretCell = (label: string, value?: string): JSX.Element => (
    <span
      className={`cell-mono cell-copy ${value ? '' : 'muted'}`}
      title={value ? `Nhấn để sao chép ${label}` : undefined}
      onClick={(e) => {
        e.stopPropagation()
        void copyCell(label, value)
      }}
    >
      {value || '—'}
    </span>
  )

  // Trạng thái khả dụng của từng mục menu chuột phải dựa trên acc đang chọn
  const selectedAccounts = useMemo(() => accounts.filter((a) => selected.has(a.id)), [accounts, selected])
  // Có thể đăng nhập: có cookie phiên hoặc UID/email + mật khẩu
  const selLoginable = selectedAccounts.some((a) => a.cookies.length > 0 || (a.fbPassword && (a.email || a.uid)))
  // Có thể kiểm tra live: có cookie phiên (xs/fr/datr/sb) hoặc có UID (check bằng UID, không cần đăng nhập)
  const selCheckable = selectedAccounts.some(
    (a) => a.cookies.some((c) => CHECK_SESSION_COOKIES.includes(c.name.toLowerCase())) || a.uid.trim() !== ''
  )
  // Có thể quét thông tin: có cookie hoặc có mật khẩu (+ UID/email) để đăng nhập lại khi cookie chết
  const selScannable = selectedAccounts.some(
    (a) => a.cookies.length > 0 || (a.fbPassword && (a.uid || a.email))
  )
  // Có thể chạy kế hoạch: có ít nhất 1 kế hoạch đang bật và ít nhất 1 acc khả dụng (không banned/dead),
  // và không đang có đợt chạy kế hoạch nào khác (popup đóng ngay khi bấm Chạy nên phải chặn chạy đè)
  const enabledJobsCount = jobs.filter((j) => j.enabled).length
  const selRunPlanable =
    enabledJobsCount > 0 && !isRunningJob && selectedAccounts.some((a) => a.status !== 'banned' && a.status !== 'dead')
  // Cho phép giải checkpoint trên toàn bộ các tài khoản đang chọn
  const selCheckpointCount = selectedAccounts.length
  // Có ít nhất 1 acc đang chọn có Key 2FA để sinh mã TOTP 6 chữ số
  const selHasTwoFa = selectedAccounts.some((a) => Boolean(a.twoFaSecret?.trim()))

  const doGetTwoFaCodes = async (ids: string[]): Promise<void> => {
    try {
      const results = await window.api.accounts.getTwoFaCodes(ids)
      const valid = results.filter((r) => r.code)
      if (valid.length === 0) {
        notify('warn', results[0]?.error ?? 'Tài khoản đã chọn chưa có Key 2FA hợp lệ')
        return
      }
      if (valid.length === 1 && ids.length === 1) {
        const item = valid[0]
        await navigator.clipboard.writeText(item.code!)
        notify('success', `Mã 2FA (${item.name}): ${item.code} (còn ${item.remainingSec}s — đã sao chép)`)
      } else {
        const text = valid.map((r) => `${r.uid || r.name}|${r.code}`).join('\n')
        await navigator.clipboard.writeText(text)
        notify('success', `Đã sao chép mã 2FA của ${valid.length}/${ids.length} tài khoản (còn ${valid[0].remainingSec}s)`)
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Lấy mã 2FA thất bại')
    }
  }

  // Đóng menu chuột phải khi click ra ngoài / nhấn Escape / cuộn trang / thay đổi kích thước cửa sổ
  useEffect(() => {
    if (!ctxMenu) return
    const close = (): void => {
      setCtxMenu(null)
      setFolderSubPos(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setCtxMenu(null)
        setFolderSubPos(null)
      }
    }
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [ctxMenu])

  // Đóng menu thư mục trên thanh công cụ khi click ra ngoài / Escape / resize
  useEffect(() => {
    if (!folderMenuPos) return
    const close = (): void => setFolderMenuPos(null)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setFolderMenuPos(null)
    }
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', close)
    }
  }, [folderMenuPos])

  // Đóng menu con "Thêm vào thư mục" khi click ra ngoài
  useEffect(() => {
    if (!folderSubPos) return
    const close = (): void => setFolderSubPos(null)
    window.addEventListener('click', close)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [folderSubPos])

  // Phím tắt: Ctrl+A chọn tất cả acc đang hiển thị, Delete xóa acc đang chọn (có hộp xác nhận)
  useEffect(() => {
    const onShortcut = (e: KeyboardEvent): void => {
      // Không can thiệp khi đang gõ trong ô nhập liệu, có modal đang mở hoặc menu thả xuống đang mở
      if ((e.target as HTMLElement).closest('input, textarea, select, .modal-overlay, .quick-menu')) return
      if (document.querySelector('.modal-overlay')) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        setSelected(new Set(filtered.map((a) => a.id)))
      } else if (e.key === 'Delete' && selected.size > 0) {
        e.preventDefault()
        setConfirmRemove(true)
      }
    }
    window.addEventListener('keydown', onShortcut)
    return () => window.removeEventListener('keydown', onShortcut)
  }, [filtered, selected.size])

  // Đóng menu "Cột" khi click ra ngoài / nhấn Escape / thay đổi kích thước cửa sổ.
  // Đóng khi resize để menu không bị treo ở vị trí cũ không còn khớp sau khi kéo/phóng to cửa sổ.
  useEffect(() => {
    if (!colPos) return
    const close = (): void => setColPos(null)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setColPos(null)
    }
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', close)
    }
  }, [colPos])

  const runMenuAction = (fn: () => void): void => {
    setCtxMenu(null)
    setFolderSubPos(null)
    fn()
  }

  const toggleSelect = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAll = (): void => {
    setSelected((prev) => {
      if (filtered.length && filtered.every((a) => prev.has(a.id))) return new Set()
      return new Set(filtered.map((a) => a.id))
    })
  }

  // Chọn dòng bằng chuột trái: click thường → chọn riêng dòng đó; Ctrl/Cmd+click → thêm/bỏ dòng;
  // Shift+click → chọn khoảng liên tiếp từ dòng mốc (lastAnchor) tới dòng vừa click
  // ---------- Quét chuột chọn liên tiếp (bấm giữ chuột trái rồi lướt qua các dòng) ----------
  const brushingRef = useRef(false)
  const brushStartIdRef = useRef<string | null>(null)
  const brushMovedRef = useRef(false)

  const onRowMouseDown = (e: MouseEvent<HTMLTableRowElement>, id: string): void => {
    // Chỉ quét bằng chuột trái, không bấm lên nút/checkbox bên trong dòng, không dùng phím bổ trợ
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('button, input, a, select')) return
    if (e.ctrlKey || e.metaKey || e.shiftKey) return
    brushingRef.current = true
    brushStartIdRef.current = id
    brushMovedRef.current = false
    // Bắt đầu quét: chọn riêng dòng vừa bấm (giống click thường)
    setSelected(new Set([id]))
    setLastAnchor(id)
  }

  const onRowMouseEnter = (e: MouseEvent<HTMLTableRowElement>, id: string): void => {
    if (!brushingRef.current || !brushStartIdRef.current) return
    if (brushStartIdRef.current === id) return
    brushMovedRef.current = true
    // Chọn toàn bộ khoảng từ dòng bắt đầu quét tới dòng chuột đang đi qua
    const ids = filtered.map((a) => a.id)
    const from = ids.indexOf(brushStartIdRef.current)
    const to = ids.indexOf(id)
    if (from >= 0 && to >= 0) {
      const [s, en] = from < to ? [from, to] : [to, from]
      setSelected(new Set(ids.slice(s, en + 1)))
      // Cập nhật mốc để Shift+click ngay sau đó tiếp tục từ dòng cuối vùng vừa quét
      setLastAnchor(id)
    }
  }

  // Kết thúc quét khi nhả chuột trái (ở bất kỳ đâu)
  useEffect(() => {
    const endBrush = (): void => {
      brushingRef.current = false
      brushStartIdRef.current = null
    }
    window.addEventListener('mouseup', endBrush)
    return () => window.removeEventListener('mouseup', endBrush)
  }, [])

  const rowClick = (e: MouseEvent<HTMLTableRowElement>, id: string): void => {
    // Sau khi quét chuột, bỏ qua click thường để không làm mất vùng đã chọn
    if (brushMovedRef.current) {
      brushMovedRef.current = false
      return
    }
    // Không chặn thao tác với checkbox / nút bên trong dòng
    if ((e.target as HTMLElement).closest('button, input, a, select')) return
    if (e.shiftKey) {
      const ids = filtered.map((a) => a.id)
      const from = ids.indexOf(lastAnchor ?? '')
      const to = ids.indexOf(id)
      if (lastAnchor && from >= 0 && to >= 0) {
        const [start, end] = from < to ? [from, to] : [to, from]
        setSelected(new Set(ids.slice(start, end + 1)))
        return
      }
    }
    if (e.ctrlKey || e.metaKey) {
      toggleSelect(id)
      setLastAnchor(id)
      return
    }
    setSelected(new Set([id]))
    setLastAnchor(id)
  }

  const doCheck = async (ids: string[]): Promise<void> => {
    try {
      await window.api.accounts.check(ids)
      notify('success', 'Đã kiểm tra xong')
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Kiểm tra thất bại')
    } finally {
      await refresh()
    }
  }

  // Quét thông tin tài khoản (tên FB, số bạn bè, 2FA, cookie mới) cho các acc đang chọn
  const doScanInfoMany = async (ids: string[]): Promise<void> => {
    try {
      const res = await window.api.accounts.scanInfoMany(ids)
      if (res.total === 0) notify('warn', 'Không có tài khoản nào để quét thông tin')
      else notify(res.ok > 0 ? 'success' : 'warn', `Đã quét thông tin ${res.ok}/${res.total} tài khoản`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Quét thông tin thất bại')
    } finally {
      await refresh()
    }
  }

  // Giải checkpoint hàng loạt cho các acc checkpoint đang chọn
  const doResolveCheckpointMany = async (ids: string[]): Promise<void> => {
    try {
      const res = await window.api.accounts.resolveCheckpointMany(ids)
      if (res.total === 0) notify('warn', 'Không có acc nào ở trạng thái checkpoint trong lựa chọn')
      else notify(res.ok > 0 ? 'success' : 'warn', `Đã giải checkpoint ${res.ok}/${res.total} acc thành công`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Giải checkpoint hàng loạt thất bại')
    } finally {
      await refresh()
    }
  }

  const doRemove = async (): Promise<void> => {
    try {
      await window.api.accounts.remove([...selected])
      setSelected(new Set())
      setConfirmRemove(false)
      notify('success', `Đã xóa ${selected.size} tài khoản`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Xóa thất bại')
    }
  }

  // Tìm và xóa các tài khoản có UID bị trùng
  // Ưu tiên giữ lại acc có nhiều thông tin nhất (email, 2FA, cookie, password...)
  const doRemoveDuplicates = async (): Promise<void> => {
    // Đánh giá "giá trị" của 1 acc: càng có nhiều thông tin → điểm càng cao → được giữ lại
    const scoreAccount = (a: Account): number => {
      let s = 0
      if (a.cookies?.length) s += 10       // Có cookie phiên
      if (a.fbPassword) s += 8              // Có mật khẩu FB
      if (a.twoFaSecret) s += 6             // Có key 2FA
      if (a.email) s += 5                   // Có email
      if (a.emailPassword) s += 3           // Có mật khẩu email
      if (a.token) s += 4                   // Có token
      if (a.status === 'live') s += 7       // Acc đang live
      if (a.fbName) s += 2                  // Có tên FB (đã quét info)
      if (a.friends && a.friends > 0) s += 2 // Có số bạn bè
      return s
    }

    // Nhóm acc theo UID
    const uidGroups = new Map<string, Account[]>()
    for (const acc of accounts) {
      if (!acc.uid) continue
      const group = uidGroups.get(acc.uid)
      if (group) group.push(acc)
      else uidGroups.set(acc.uid, [acc])
    }

    const duplicateIds: string[] = []
    let keptCount = 0
    for (const group of uidGroups.values()) {
      if (group.length <= 1) continue // Chỉ 1 acc → không trùng
      // Sắp xếp giảm dần theo điểm → acc đầu tiên là acc "giá trị nhất"
      group.sort((a, b) => scoreAccount(b) - scoreAccount(a))
      // Giữ lại acc đầu tiên (điểm cao nhất), xóa phần còn lại
      for (let i = 1; i < group.length; i++) {
        duplicateIds.push(group[i].id)
      }
      keptCount++
    }

    if (duplicateIds.length === 0) {
      notify('info', 'Không có tài khoản trùng UID')
      setConfirmDedup(false)
      return
    }
    try {
      await window.api.accounts.remove(duplicateIds)
      setSelected(new Set())
      setConfirmDedup(false)
      notify('success', `Đã xóa ${duplicateIds.length} tài khoản trùng UID (giữ lại ${keptCount} acc có nhiều thông tin nhất)`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Xóa trùng thất bại')
    }
  }

  const doTestOne = async (acc: Account): Promise<void> => {
    setTestingIds((prev) => new Set(prev).add(acc.id))
    try {
      const result = await window.api.accounts.testOne(acc.id)
      notify(result.status === 'live' ? 'success' : result.status === 'unknown' ? 'info' : 'warn', `[${acc.name}] ${result.message}`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Kiểm tra thất bại')
    } finally {
      setTestingIds((prev) => {
        const next = new Set(prev)
        next.delete(acc.id)
        return next
      })
      await refresh()
    }
  }

  const doLogin = async (id: string): Promise<void> => {
    setLoginIds((prev) => new Set(prev).add(id))
    try {
      const acc = accounts.find((a) => a.id === id)
      const result = await window.api.accounts.login(id)
      if (result.ok) notify('success', `[${acc?.name ?? id}] ${result.message}`)
      else notify('warn', `[${acc?.name ?? id}] ${result.message}`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Đăng nhập thất bại')
    } finally {
      setLoginIds((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      await refresh()
    }
  }

  // Đăng nhập hàng loạt song song (main giới hạn số acc chạy cùng lúc theo cài đặt concurrency)
  const doLoginMany = async (ids: string[]): Promise<void> => {
    setBatchLogging(true)
    try {
      const res = await window.api.accounts.loginMany(ids)
      if (res.total === 0) notify('warn', 'Không có tài khoản nào có cookie hoặc mật khẩu để đăng nhập')
      else notify(res.ok > 0 ? 'success' : 'warn', `Đã đăng nhập ${res.ok}/${res.total} tài khoản thành công`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Đăng nhập hàng loạt thất bại')
    } finally {
      setBatchLogging(false)
      await refresh()
    }
  }

  const doImport = async (): Promise<void> => {
    try {
      const count = await window.api.accounts.importFile()
      notify('success', `Đã nhập ${count} tài khoản từ file`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Nhập file thất bại')
    }
  }

  const doExport = async (): Promise<void> => {
    try {
      // Xuất file selected accounts (nếu không chọn gì thì xuất tất cả)
      const ids = selected.size > 0 ? [...selected] : undefined
      const count = ids ? ids.length : accounts.length
      const path = await window.api.accounts.exportFile(ids)
      if (path) notify('success', `Đã xuất ${count} tài khoản ra ${path}`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Xuất file thất bại')
    }
  }

  // ---------- Thư mục ----------

  const folderName = (id: string): string => folderMap.get(id) ?? 'Thư mục'
  const folderCount = (id: string): number => folderCountMap.get(id) ?? 0

  // Tạo thư mục mới từ ô nhập tên trên thanh công cụ
  const createFolder = async (): Promise<void> => {
    const name = newFolderName.trim()
    if (!name) return
    try {
      const folder = await window.api.folders.add(name)
      setNewFolderName('')
      setCreatingFolder(false)
      notify('success', `Đã tạo thư mục "${folder.name}"`)
      // Tự chuyển sang lọc thư mục vừa tạo để thấy ngay danh sách trống (sẵn sàng gán acc)
      setFolderFilter(folder.id)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Tạo thư mục thất bại')
    } finally {
      await refresh()
    }
  }

  // Xóa thư mục — acc trong thư mục được giữ lại và trở thành "chưa xếp"
  const removeFolder = async (id: string): Promise<void> => {
    try {
      await window.api.folders.remove(id)
      if (folderFilter === id) setFolderFilter(null)
      notify('success', 'Đã xóa thư mục — các tài khoản trong đó được giữ lại')
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Xóa thư mục thất bại')
    } finally {
      setConfirmRemoveFolder(null)
      setFolderMenuPos(null)
      await refresh()
    }
  }

  // Gán các acc đang chọn vào một thư mục (hoặc bỏ khỏi thư mục khi folderId = null)
  const assignToFolder = async (folderId: string | null): Promise<void> => {
    const ids = [...selected]
    setCtxMenu(null)
    setFolderSubPos(null)
    if (ids.length === 0) return
    try {
      await window.api.accounts.setFolder(ids, folderId)
      notify(
        'success',
        folderId ? `Đã thêm ${ids.length} tài khoản vào thư mục "${folderName(folderId)}"` : `Đã bỏ ${ids.length} tài khoản khỏi thư mục`
      )
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gán thư mục thất bại')
    } finally {
      await refresh()
    }
  }

  return (
    <div className="page">
      <PageHeader
        title="Quản lý tài khoản"
        subtitle={`${accounts.length} tài khoản trong hệ thống — dán cookie hoặc uid|xs để thêm hàng loạt${openContexts.length > 0 ? ` · ${openContexts.length} cửa sổ trình duyệt đang mở` : ''}`}
        actions={
          <>
            <button className="btn" onClick={() => void doImport()}>
              <Upload size={15} /> Nhập file
            </button>
            <button className="btn" onClick={() => void doExport()} disabled={accounts.length === 0}>
              <Download size={15} /> Xuất file
            </button>
            <button
              className="btn"
              onClick={async () => {
                try {
                  await window.api.browser.stopAll().catch(() => undefined)
                  const n = await window.api.browser.closeAll()
                  notify('success', n > 0 ? `Đã đóng ${n} cửa sổ trình duyệt` : 'Không có cửa sổ nào đang mở')
                } catch (err) {
                  notify('error', err instanceof Error ? err.message : 'Đóng trình duyệt thất bại')
                }
              }}
              title="Dừng tất cả + Đóng tất cả cửa sổ trình duyệt"
            >
              <X size={15} /> Đóng browser {openContexts.length > 0 && `(${openContexts.length})`}
            </button>
            {(batchLogging || loginIds.size > 0) && (
              <button
                className="btn btn-danger"
                onClick={() => void window.api.browser.stopAll()}
                title="Yêu cầu dừng thao tác đang chạy — các acc đang xử lý sẽ dừng ở bước kế tiếp"
              >
                <XCircle size={15} /> Dừng
              </button>
            )}
            <button
              className="btn btn-primary"
              onClick={() => void doLoginMany([])}
              disabled={batchLogging || loginableCount === 0}
              title="Đăng nhập tất cả acc có cookie hoặc mật khẩu — kiểm tra cookie chạy song song không giới hạn, đăng nhập mật khẩu chạy song song giới hạn theo cài đặt concurrency"
            >
              {batchLogging ? <span className="spinner" /> : <KeyRound size={15} />}
              Đăng nhập tất cả
            </button>
            <button className="btn btn-primary" onClick={() => setAddOpen(true)}>
              <UserPlus size={15} /> Thêm tài khoản
            </button>
          </>
        }
      />

      {/* Thanh công cụ */}
      <div className="toolbar">
        <div className="search-box">
          <Search size={15} />
          <input className="input" placeholder="Tìm theo tên hoặc UID..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {/* Thư mục: dropdown lọc + nút tạo thư mục mới */}
        <div className="folder-bar">
          <div className="folder-select">
            <button
              className={`btn btn-sm ${folderFilter ? 'btn-accent' : ''}`}
              onClick={(e) => {
                e.stopPropagation()
                const rect = e.currentTarget.getBoundingClientRect()
                setFolderMenuPos((p) => (p ? null : { x: rect.left, y: rect.bottom + 6 }))
              }}
              title="Lọc tài khoản theo thư mục"
            >
              <Folder size={14} />
              {folderFilter === 'none' ? 'Chưa xếp thư mục' : folderFilter ? folderName(folderFilter) : 'Tất cả thư mục'}
              <ChevronDown size={13} style={{ opacity: 0.7 }} />
            </button>
            {folderMenuPos &&
              createPortal(
                <div className="context-menu quick-menu folder-menu" style={menuPosition(folderMenuPos.x, folderMenuPos.y, 260, folders.length * 40 + 150)}>
                  <div className="context-menu-header">Thư mục ({folders.length})</div>
                  <button
                    className={`context-menu-item ${folderFilter === null ? 'active' : ''}`}
                    onClick={() => {
                      setFolderFilter(null)
                      setFolderMenuPos(null)
                    }}
                  >
                    <FolderOpen size={14} /> Tất cả tài khoản
                    <span className="muted" style={{ marginLeft: 'auto' }}>{accounts.length}</span>
                  </button>
                  <button
                    className={`context-menu-item ${folderFilter === 'none' ? 'active' : ''}`}
                    onClick={() => {
                      setFolderFilter('none')
                      setFolderMenuPos(null)
                    }}
                    title="Tài khoản chưa được xếp vào thư mục nào"
                  >
                    <FolderX size={14} /> Chưa xếp thư mục
                    <span className="muted" style={{ marginLeft: 'auto' }}>{accounts.filter((a) => !a.folderId).length}</span>
                  </button>
                  {folders.length === 0 && (
                    <div className="context-menu-item" style={{ opacity: 0.55, cursor: 'default' }}>
                      Chưa có thư mục nào — bấm "Tạo thư mục"
                    </div>
                  )}
                  {folders.map((f) => (
                    <div key={f.id} className={`context-menu-item folder-row ${folderFilter === f.id ? 'active' : ''}`}>
                      <button
                        className="folder-row-main"
                        onClick={() => {
                          setFolderFilter(f.id)
                          setFolderMenuPos(null)
                        }}
                        title={`${folderCount(f.id)} tài khoản trong thư mục này`}
                      >
                        <Folder size={14} /> {f.name}
                        <span className="muted" style={{ marginLeft: 'auto' }}>{folderCount(f.id)}</span>
                      </button>
                      <button
                        className="folder-row-del"
                        onClick={(e) => {
                          e.stopPropagation()
                          setConfirmRemoveFolder(f.id)
                        }}
                        title="Xóa thư mục (tài khoản trong đó được giữ lại)"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                </div>,
                document.body
              )}
          </div>
          {creatingFolder ? (
            <div className="folder-create">
              <input
                className="input"
                autoFocus
                placeholder="Tên thư mục..."
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void createFolder()
                  if (e.key === 'Escape') {
                    setCreatingFolder(false)
                    setNewFolderName('')
                  }
                }}
                style={{ width: 160 }}
              />
              <button className="btn btn-sm btn-primary" onClick={() => void createFolder()} disabled={!newFolderName.trim()}>
                <Check size={13} /> Tạo
              </button>
              <button className="btn btn-sm" onClick={() => { setCreatingFolder(false); setNewFolderName('') }} title="Hủy">
                <X size={13} />
              </button>
            </div>
          ) : (
            <button
              className="btn btn-sm"
              onClick={() => setCreatingFolder(true)}
              title="Tạo thư mục mới để nhóm các tài khoản"
            >
              <FolderPlus size={14} /> Tạo thư mục
            </button>
          )}
        </div>
        <div className="filter-tabs">
          {FILTERS.map((f) => (
            <button key={f.key} className={`filter-tab ${filter === f.key ? 'active' : ''}`} onClick={() => setFilter(f.key)}>
              {f.label}
              {f.key !== 'all' && (
                <span style={{ marginLeft: 5, opacity: 0.7 }}>{statusCounts[f.key] ?? 0}</span>
              )}
            </button>
          ))}
        </div>
        <div className="quick-select">
          <button
            className="btn btn-sm"
            onClick={(e) => {
              e.stopPropagation()
              const rect = e.currentTarget.getBoundingClientRect()
              setColPos((p) => (p ? null : { x: rect.left, y: rect.bottom + 6 }))
            }}
            title="Chọn các cột hiển thị trong bảng tài khoản (UID, pass, 2FA, email...)"
          >
            <Columns size={14} /> Cột
            <ChevronDown size={13} style={{ opacity: 0.7 }} />
          </button>
          {colPos &&
            createPortal(
            <div
              className="context-menu quick-menu col-menu"
              style={menuPosition(colPos.x, colPos.y, 250, 450)}
            >
              <div className="context-menu-header">Cột hiển thị</div>
              {ACCOUNT_COLUMNS.map((c) => (
                <label
                  key={c.key}
                  className="col-toggle"
                  title={c.secret ? 'Dữ liệu nhạy cảm' : undefined}
                  tabIndex={0}
                  onClick={(e) => {
                    // Bấm vào chữ / toàn bộ dòng cũng tích checkbox (không chỉ riêng ô vuông),
                    // và giữ menu mở để tích/bỏ nhiều cột cùng lúc
                    e.preventDefault()
                    e.stopPropagation()
                    toggleCol(c.key)
                  }}
                  onKeyDown={(e) => {
                    // Hỗ trợ bàn phím: Enter / Space cũng tích/bỏ cột
                    if (e.key === ' ' || e.key === 'Enter') {
                      e.preventDefault()
                      e.stopPropagation()
                      toggleCol(c.key)
                    }
                  }}
                >
                  <input type="checkbox" checked={visibleCols.has(c.key)} readOnly tabIndex={-1} />
                  <span>{c.label}</span>
                  {c.secret && <span className="muted" style={{ fontSize: 11 }}>🔒</span>}
                </label>
              ))}
              <button
                className="context-menu-item"
                onClick={() => saveCols(DEFAULT_ACCOUNT_COLUMNS)}
              >
                <RotateCcw size={14} /> Khôi phục cột mặc định
              </button>
            </div>,
            document.body
          )}
        </div>
        {selected.size > 0 && (
          <div className="sel-area">
            <span className="sel-count">
              Đã chọn <b className="highlight">{selected.size}</b>
            </span>
            <button className="btn btn-sm" onClick={() => setSelected(new Set())} title="Bỏ chọn tất cả acc đã chọn">
              <Square size={14} /> Bỏ chọn
            </button>
            <div className="sel-sep" />
            <button className="btn btn-sm" onClick={() => void doLoginMany([...selected])} disabled={batchLogging || loginIds.size > 0}>
              <KeyRound size={14} /> Đăng nhập ({selected.size})
            </button>
            <button
              className="btn btn-sm"
              onClick={() => void window.api.settings.update({ closeBrowserOnLoginFail: !(settings.closeBrowserOnLoginFail ?? true) })}
              title="Bật: tự đóng trình duyệt khi đăng nhập thất bại. Tắt: giữ mở cửa sổ trình duyệt để xem lỗi hoặc tự xử lý."
              style={{
                borderColor: (settings.closeBrowserOnLoginFail ?? true) ? 'var(--accent)' : 'var(--border)',
                opacity: (settings.closeBrowserOnLoginFail ?? true) ? 1 : 0.8
              }}
            >
              Tự tắt khi login lỗi: {(settings.closeBrowserOnLoginFail ?? true) ? 'ON' : 'OFF'}
            </button>
            <button className="btn btn-sm" onClick={() => setProxyOpen(true)} title="Dán danh sách proxy để lưu + phân đều, hoặc chọn proxy đã lưu dùng chung">
              <Globe size={14} /> Gán proxy hàng loạt ({selected.size})
            </button>
            <button className="btn btn-sm" onClick={() => void doCheck([...selected])}>
              <Play size={14} /> Kiểm tra Live ({selected.size})
            </button>
            <button
              className="btn btn-sm"
              onClick={() => void doScanInfoMany([...selected])}
              disabled={!selScannable}
              title={selScannable ? 'Quét thông tin tài khoản: tên FB, số bạn bè, trạng thái 2FA + làm mới cookie' : 'Không có acc nào đã chọn có cookie hoặc mật khẩu để quét thông tin'}
            >
              <ScanEye size={14} /> Quét thông tin ({selected.size})
            </button>
            <button
              className="btn btn-sm"
              onClick={() => void doResolveCheckpointMany([...selected])}
              disabled={selected.size === 0}
              title={`Giải checkpoint cho toàn bộ ${selected.size} tài khoản đang chọn`}
            >
              <Unlock size={14} /> Giải checkpoint ({selected.size})
            </button>
            {selected.size >= 1 && (
              <button
                className="btn btn-sm"
                onClick={() => { setLongSessionAccIds([...selected]); setLongSessionOpen(true) }}
                title="Chạy long session: mở browser, chạy liên tục nhiều hành động"
              >
                <Workflow size={14} /> Long Session ({selected.size})
              </button>
            )}
            <button className="btn btn-sm btn-danger" onClick={() => setConfirmRemove(true)}>
              <Trash2 size={14} /> Xóa ({selected.size})
            </button>
          </div>
        )}
      </div>

      {/* Các banner tiến trình tách riêng để không re-render toàn bộ bảng mỗi tick */}
      <ProgressBanners />

      {/* Bảng */}
      {accounts.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={Users}
            title="Chưa có tài khoản nào"
            desc="Thêm tài khoản bằng cách dán cookie (c_user; xs; fr...) hoặc định dạng uid|xs. Mỗi dòng là một tài khoản."
            action={
              <button className="btn btn-primary" onClick={() => setAddOpen(true)}>
                <Plus size={15} /> Thêm tài khoản đầu tiên
              </button>
            }
          />
        </div>
      ) : (
        <>
          <div className="muted" style={{ marginBottom: 8, fontSize: 12 }}>
            💡 Mẹo: click để chọn 1 dòng · <b>kéo/giữ chuột lướt qua</b> để quét chọn nhiều dòng · giữ <b>Ctrl</b> để thêm/bỏ dòng · <b>Shift</b> chọn khoảng liên tiếp · <b>Ctrl+A</b> chọn tất cả · <b>Delete</b> xóa đang chọn · chuột phải có menu nhanh + sao chép · <b>kéo tiêu đề cột</b> để đổi thứ tự
          </div>
          <div className="table-wrap">
            <table className="data-table cols-resizable">
            <colgroup>
              <col style={{ width: 36 }} />
              {cols.map((c) => (
                <col key={c.key} style={{ width: colWidths[c.key] ?? DEFAULT_COL_WIDTHS[c.key] }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th style={{ width: 36 }}>
                  <input type="checkbox" checked={filtered.length > 0 && filtered.every((a) => selected.has(a.id))} onChange={toggleAll} />
                </th>
                {cols.map((c) => (
                  <th
                    key={c.key}
                    draggable={c.key !== 'actions'}
                    className={dragCol === c.key ? 'col-dragging' : dropTarget === c.key ? 'col-drop-target' : undefined}
                    onDragStart={(e) => onColDragStart(c.key, e)}
                    onDragOver={(e) => onColDragOver(c.key, e)}
                    onDragLeave={(e) => onColDragLeave(c.key, e)}
                    onDrop={(e) => onColDrop(c.key, e)}
                    onDragEnd={onColDragEnd}
                    style={{
                      ...(c.key === 'actions' ? { textAlign: 'right' } : {}),
                      width: colWidths[c.key] ?? DEFAULT_COL_WIDTHS[c.key]
                    }}
                    title="Kéo để đổi thứ tự cột — kéo cạnh phải ô để co giãn độ rộng"
                  >
                    {c.key !== 'actions' && <GripVertical size={12} className="col-grip" />}
                    {c.label}
                    {c.secret && (
                      <span className="muted" style={{ marginLeft: 4, fontSize: 11 }} title="Dữ liệu nhạy cảm">
                        🔒
                      </span>
                    )}
                    {c.key !== 'actions' && (
                      <span
                        className="col-resize"
                        onMouseDown={(e) => startResize(c.key, e)}
                        title="Kéo để co giãn độ rộng cột"
                      />
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((acc) => (
                <tr
                  key={acc.id}
                  onClick={(e) => rowClick(e, acc.id)}
                  onMouseDown={(e) => onRowMouseDown(e, acc.id)}
                  onMouseEnter={(e) => onRowMouseEnter(e, acc.id)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    // Chuột phải vào dòng chưa chọn → chọn riêng dòng đó; đã chọn thì giữ nguyên cả khối
                    if (!selected.has(acc.id)) {
                      setSelected(new Set([acc.id]))
                    }
                    setFolderSubPos(null)
                    setCtxMenu({ x: e.clientX, y: e.clientY })
                  }}
                  className={`row-status${selected.has(acc.id) ? ' row-selected' : ''}`}
                  style={{ '--status-color': STATUS_META[acc.status]?.color ?? '#9aa7b8' } as CSSProperties}
                >
                  <td>
                    <input type="checkbox" checked={selected.has(acc.id)} onChange={() => toggleSelect(acc.id)} />
                  </td>
                  {cols.map((c) => {
                    switch (c.key) {
                      case 'name':
                        return (
                          <td key="name">
                            <div className="cell-main" title={acc.name}>
                              {acc.name.replace(/^Acc\s+(\d+)$/i, '$1')}
                              {acc.folderId && (
                                <span className="folder-chip" title={`Thư mục: ${folderName(acc.folderId)}`}>
                                  <Folder size={10} /> {folderName(acc.folderId)}
                                </span>
                              )}
                            </div>
                            {(acc.uid || acc.email || acc.fbName) &&
                              (!visibleCols.has('uid') || !visibleCols.has('email') || !visibleCols.has('fbName')) && (
                                <div className="cell-sub cell-mono">
                                  {!visibleCols.has('fbName') && acc.fbName ? acc.fbName : ''}
                                  {!visibleCols.has('uid') && acc.uid
                                    ? `${!visibleCols.has('fbName') && acc.fbName ? ' · ' : ''}UID: ${acc.uid}`
                                    : ''}
                                  {!visibleCols.has('email') && acc.email
                                    ? `${(!visibleCols.has('fbName') && acc.fbName) || (!visibleCols.has('uid') && acc.uid) ? ' · ' : ''}${acc.email}`
                                    : ''}
                                </div>
                              )}
                          </td>
                        )
                      case 'fbName':
                        return (
                          <td key="fbName">
                            <span title={acc.fbName}>{acc.fbName || <span className="muted">—</span>}</span>
                          </td>
                        )
                      case 'uid':
                        return (
                          <td key="uid">
                            <span className="cell-mono" title={acc.uid}>{acc.uid || <span className="muted">—</span>}</span>
                          </td>
                        )
                      case 'pass':
                        return <td key="pass">{secretCell('Pass', acc.fbPassword)}</td>
                      case '2fa':
                        return (
                          <td key="2fa">
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                              {secretCell('2FA', acc.twoFaSecret)}
                              {acc.twoFaEnabled !== undefined && (
                                <span
                                  className={`badge ${acc.twoFaEnabled ? 'badge-ok' : 'badge-neutral'}`}
                                  title={
                                    acc.twoFaEnabled
                                      ? '2FA đang BẬT trên Facebook (quét sau khi đăng nhập thành công)'
                                      : '2FA đang TẮT trên Facebook (quét sau khi đăng nhập thành công)'
                                  }
                                >
                                  <span className="dot" style={{ background: acc.twoFaEnabled ? '#22c55e' : '#94a3b8' }} />
                                  {acc.twoFaEnabled ? 'Bật' : 'Tắt'}
                                </span>
                              )}
                            </span>
                          </td>
                        )
                      case 'token':
                        return <td key="token">{secretCell('Token', acc.token)}</td>
                      case 'email':
                        return (
                          <td key="email">
                            <span className="cell-mono">{acc.email || <span className="muted">—</span>}</span>
                          </td>
                        )
                      case 'emailPassword':
                        return <td key="emailPassword">{secretCell('Mk mail', acc.emailPassword)}</td>
                      case 'backupEmail':
                        return (
                          <td key="backupEmail">
                            <span className="cell-mono">{acc.backupEmail || <span className="muted">—</span>}</span>
                          </td>
                        )
                      case 'age':
                        return (
                          <td key="age">
                            {acc.ageDays > 0 ? (
                              <span className="badge badge-neutral">
                                {acc.ageDays} <span style={{ fontWeight: 400 }}>ngày</span>
                              </span>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                        )
                      case 'friends':
                        return (
                          <td key="friends">
                            {acc.friends && acc.friends > 0 ? (
                              <span className="badge badge-ok">{acc.friends.toLocaleString('vi-VN')}</span>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                        )
                      case 'status':
                        return (
                          <td key="status">
                            <StatusBadge status={acc.status} checkpointType={acc.checkpointType} />
                          </td>
                        )
                      case 'proxy':
                        return (
                          <td key="proxy">
                            <span className="cell-mono">{proxyOf(acc.proxyId)}</span>
                          </td>
                        )
                      case 'cookie':
                        return (
                          <td key="cookie">
                            {acc.cookies.some((x) => x.name.toLowerCase() === 'xs') ? (
                              <span className="badge badge-ok">
                                <span className="dot" style={{ background: '#22c55e' }} /> Có
                              </span>
                            ) : (
                              <span className="badge badge-neutral">Chưa có</span>
                            )}
                          </td>
                        )
                      case 'browser':
                        return (
                          <td key="browser">
                            {openSet.has(acc.id) ? (
                              <span className="badge badge-open" title="Cửa sổ trình duyệt của acc này đang được giữ mở">
                                <span className="dot" /> Đang mở
                              </span>
                            ) : (
                              <span className="muted" title="Không có cửa sổ trình duyệt nào đang mở cho acc này">
                                —
                              </span>
                            )}
                          </td>
                        )
                      case 'lastCheck':
                        return (
                          <td key="lastCheck" className="muted">
                            {fmtRelative(acc.lastCheck)}
                          </td>
                        )
                      case 'lastActive':
                        return (
                          <td key="lastActive" className="muted">
                            {fmtRelative(acc.lastActive)}
                          </td>
                        )
                      case 'notes':
                        return (
                          <td key="notes" className="muted" title={acc.notes}>
                            {acc.notes || '—'}
                          </td>
                        )
                      case 'actions':
                        return (
                          <td key="actions">
                            {/* Cột Thao tác: nút tự xuống dòng khi cột hẹp thay vì bị cắt đứt */}
                            <div style={{ display: 'flex', gap: 6, rowGap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                              {(acc.cookies.length > 0 || acc.fbPassword) && (
                                <button
                                  className="btn btn-sm"
                                  onClick={() => void doLogin(acc.id)}
                                  disabled={batchLogging || loginIds.has(acc.id)}
                                  title="Đăng nhập: ưu tiên dùng cookie đã lưu, nếu chết sẽ đăng nhập bằng UID + mật khẩu + 2FA"
                                >
                                  {loginIds.has(acc.id) ? <span className="spinner" /> : <KeyRound size={13} />}
                                  Đăng nhập
                                </button>
                              )}
                              <button
                                className="btn btn-sm"
                                onClick={() => void doTestOne(acc)}
                                disabled={testingIds.has(acc.id)}
                                title="Kiểm tra ngay"
                              >
                                {testingIds.has(acc.id) ? <span className="spinner" /> : <Play size={13} />}
                                Kiểm tra
                              </button>
                              <button className="btn btn-icon" onClick={() => setEditAcc(acc)} title="Sửa">
                                ✏️
                              </button>
                              <button
                                className="btn btn-icon btn-danger"
                                onClick={() => {
                                  setSelected(new Set([acc.id]))
                                  setConfirmRemove(true)
                                }}
                                title="Xóa"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </td>
                        )
                      default:
                        return null
                    }
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          {filtered.length > 100 && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 10, fontSize: 12 }}>
              <span className="muted">
                Hiển thị {pageSize > 0 ? `${safePageIndex * pageSize + 1}–${Math.min(filtered.length, (safePageIndex + 1) * pageSize)}` : `1–${filtered.length}`} / {filtered.length} tài khoản
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <select
                  className="select"
                  style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                >
                  <option value={100}>100 / trang</option>
                  <option value={200}>200 / trang</option>
                  <option value={500}>500 / trang</option>
                  <option value={0}>Hiển thị tất cả</option>
                </select>
                {pageSize > 0 && totalPages > 1 && (
                  <>
                    <button
                      className="btn btn-sm"
                      disabled={safePageIndex <= 0}
                      onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
                    >
                      Trước
                    </button>
                    <span className="muted">
                      Trang {safePageIndex + 1}/{totalPages}
                    </span>
                    <button
                      className="btn btn-sm"
                      disabled={safePageIndex >= totalPages - 1}
                      onClick={() => setPageIndex((p) => Math.min(totalPages - 1, p + 1))}
                    >
                      Sau
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* Thanh trạng thái chọn dòng */}
      <div className="table-status">
        <span>
          {selected.size > 0 ? (
            <>
              Đang chọn <b className="highlight">{selected.size}</b>/{accounts.length} acc
            </>
          ) : (
            <>
              Chưa chọn acc nào · Tổng <b>{accounts.length}</b> acc
            </>
          )}
        </span>
        <span className="table-status-right">
          {(Object.keys(STATUS_META) as AccountStatus[]).map((s) => (
            <span key={s} className="table-status-stat" title={`${STATUS_META[s].label}: ${statusCounts[s]}`}>
              <span className="dot" style={{ background: STATUS_META[s].color }} />
              {STATUS_META[s].label} {statusCounts[s]}
            </span>
          ))}
          {filtered.length < accounts.length && (
            <span className="muted">Hiển thị {filtered.length}/{accounts.length}</span>
          )}
        </span>
      </div>

      <AddAccountModal open={addOpen} onClose={() => setAddOpen(false)} />
      <AssignProxyModal
        open={proxyOpen}
        onClose={() => setProxyOpen(false)}
        ids={[...selected]}
        onDone={() => setSelected(new Set())}
      />
      {/* Long Session Modal */}
      {longSessionOpen && longSessionAccIds.length > 0 && (
        <Modal open={longSessionOpen} onClose={() => { if (!longSessionRunning) setLongSessionOpen(false) }} title={`🎯 Long Session (${longSessionAccIds.length} acc)`}>
          <div style={{ padding: 0, minWidth: 440 }}>
            <p style={{ fontSize: 13, color: '#888', margin: '0 0 8px' }}>
              Chọn tỷ lệ các hành động. Session chạy liên tục cho đến khi bạn bấm <b>Dừng</b>.
            </p>
            {longSessionAccIds.length > 1 && (
              <p style={{ fontSize: 12, color: '#5b8def', margin: '0 0 12px' }}>
                ℹ️ {longSessionAccIds.length} acc sẽ chạy song song, mỗi acc 1 browser riêng.
              </p>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {Object.entries(longSessionWeights).map(([key, val]) => {
                const labels: Record<string, string> = {
                  feedScroll: '📰 Cuộn bảng tin',
                  like: '❤️ Like + Reaction',
                  comment: '💬 Comment',
                  visitProfile: '👤 Ghé hồ sơ',
                  addFriend: '👥 Tự kết bạn',
                  acceptFriend: '🤝 Đồng ý kết bạn',
                  searchFriend: '🔍 Tìm bạn theo từ khóa',
                  joinGroup: '🏘️ Tham gia nhóm',
                  likePage: '👍 Like trang Facebook',
                  viewNotifications: '🔔 Xem thông báo',
                  browseMarketplace: '🛒 Marketplace',
                  viewStories: '📖 Xem Stories'
                }
                return (
                  <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ width: 170, fontSize: 13 }}>{labels[key] ?? key}</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={val}
                      onChange={(e) => setLongSessionWeights({ ...longSessionWeights, [key]: Number(e.target.value) })}
                      style={{ flex: 1 }}
                      disabled={!!longSessionRunning}
                    />
                    <span style={{ width: 36, textAlign: 'right', fontSize: 13, fontFamily: 'monospace' }}>{val}%</span>
                  </div>
                )
              })}
            </div>
            <div style={{ marginTop: 16, fontSize: 12, color: '#666' }}>
              Tổng: {Object.values(longSessionWeights).reduce((a, b) => a + b, 0)}% — hành động có weight = 0 sẽ không chạy
            </div>
            <div style={{ marginTop: 16, display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              {!longSessionRunning ? (
                <>
                  <button className="btn btn-sm" onClick={() => setLongSessionOpen(false)}>Hủy</button>
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={async () => {
                      setLongSessionRunning(true)
                      try {
                        // Chạy song song tất cả acc đã chọn
                        await Promise.all(longSessionAccIds.map(id =>
                          window.api.accounts.runLongSession(id, { weights: longSessionWeights }).catch(e => {
                            console.error(`Long session error for ${id}:`, e)
                          })
                        ))
                      } finally {
                        setLongSessionRunning(false)
                      }
                    }}
                  >
                    ▶️ Bắt đầu chạy ({longSessionAccIds.length} acc)
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={async () => {
                      await window.api.browser.stopAll()
                      await window.api.browser.closeAll().catch(() => undefined)
                      notify('success', 'Đã dừng session và đóng tất cả browser')
                    }}
                  >
                    ⏹️ Dừng + Đóng browser
                  </button>
                  <button className="btn btn-sm" onClick={() => window.api.browser.closeAll()}>
                    🖥️ Đóng browser
                  </button>
                </>
              )}
            </div>
          </div>
        </Modal>
      )}
      <EditAccountModal acc={editAcc} onClose={() => setEditAcc(null)} />
      <ConfirmDialog
        open={confirmRemove}
        title="Xóa tài khoản"
        message={`Bạn chắc chắn muốn xóa ${selected.size} tài khoản? Hành động này không thể hoàn tác.`}
        confirmLabel="Xóa"
        onConfirm={() => void doRemove()}
        onCancel={() => setConfirmRemove(false)}
      />
      <ConfirmDialog
        open={confirmDedup}
        title="Xóa trùng UID"
        message={`Tìm tài khoản trùng UID, ưu tiên giữ lại acc có nhiều thông tin nhất (cookie, mật khẩu, 2FA, email...). Hành động này không thể hoàn tác.`}
        confirmLabel="Xóa trùng"
        onConfirm={() => void doRemoveDuplicates()}
        onCancel={() => setConfirmDedup(false)}
      />
      <ConfirmDialog
        open={confirmRemoveFolder !== null}
        title="Xóa thư mục"
        message={`Bạn chắc chắn muốn xóa thư mục "${confirmRemoveFolder ? folderName(confirmRemoveFolder) : ''}"? Các tài khoản trong thư mục sẽ được giữ lại và chuyển thành chưa xếp thư mục.`}
        confirmLabel="Xóa thư mục"
        onConfirm={() => {
          if (confirmRemoveFolder) void removeFolder(confirmRemoveFolder)
        }}
        onCancel={() => setConfirmRemoveFolder(null)}
      />

      {/* Menu chuột phải */}
      {ctxMenu &&
        createPortal(
        <div className="context-menu" style={menuPosition(ctxMenu.x, ctxMenu.y, 240, 660)}>
          <div className="context-menu-header">{selected.size} acc đã chọn</div>
          <button
            className="context-menu-item"
            disabled={!selLoginable}
            title={selLoginable ? undefined : 'Không có acc nào đã chọn có cookie hoặc mật khẩu để đăng nhập'}
            onClick={() => runMenuAction(() => void doLoginMany([...selected]))}
          >
            <KeyRound size={14} /> Đăng nhập
          </button>
          <button
            className="context-menu-item"
            disabled={!selCheckable}
            title={selCheckable ? undefined : 'Không có acc nào đã chọn có cookie phiên hoặc UID để kiểm tra'}
            onClick={() => runMenuAction(() => void doCheck([...selected]))}
          >
            <Play size={14} /> Kiểm tra live
          </button>
          <button
            className="context-menu-item"
            disabled={!selScannable}
            title={selScannable ? undefined : 'Không có acc nào đã chọn có cookie hoặc mật khẩu để quét thông tin'}
            onClick={() => runMenuAction(() => void doScanInfoMany([...selected]))}
          >
            <ScanEye size={14} /> Quét thông tin tài khoản
          </button>
          {selected.size === 1 && selectedAccounts[0] && (
            <button
              className="context-menu-item"
              onClick={() => runMenuAction(() => setEditAcc(selectedAccounts[0]))}
              title="Mở hộp thoại chỉnh sửa / cập nhật lại thông tin của tài khoản đang chọn"
            >
              <Pencil size={14} /> Cập nhật thông tin tài khoản
            </button>
          )}
          <button
            className="context-menu-item"
            disabled={!selHasTwoFa}
            title={selHasTwoFa ? 'Tạo mã 2FA (6 số TOTP) từ Key 2FA và sao chép vào clipboard' : 'Các tài khoản đã chọn chưa có Key 2FA'}
            onClick={() => runMenuAction(() => void doGetTwoFaCodes([...selected]))}
          >
            <ShieldCheck size={14} /> Lấy mã 2FA
          </button>
          <button
            className="context-menu-item"
            disabled={selected.size === 0}
            title={`Giải checkpoint cho toàn bộ ${selected.size} tài khoản đang chọn`}
            onClick={() => runMenuAction(() => void doResolveCheckpointMany([...selected]))}
          >
            <Unlock size={14} /> Giải checkpoint ({selected.size})
          </button>
          <button
            className="context-menu-item"
            disabled={!selRunPlanable}
            title={
              selRunPlanable
                ? undefined
                : enabledJobsCount === 0
                  ? 'Chưa có kế hoạch nào đang bật — tạo kế hoạch ở trang Tự động hóa trước'
                  : 'Các acc đã chọn đều bị khóa hoặc cookie chết'
            }
            onClick={() => runMenuAction(() => setRunJobOpen(true))}
          >
            <Workflow size={14} /> Chạy kế hoạch tự động hóa
          </button>
          <button
            className="context-menu-item"
            onClick={() => runMenuAction(() => setProxyOpen(true))}
            title="Dán danh sách proxy → lưu + phân đều cho acc đang chọn, hoặc chọn proxy đã lưu dùng chung"
          >
            <Globe size={14} /> Gán proxy hàng loạt
          </button>
          {/* Thêm vào thư mục — di chuột vào sẽ hiện menu con liệt kê các thư mục đã tạo */}
          <div
            className="context-menu-item has-sub"
            onMouseEnter={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              setFolderSubPos({ x: rect.right + 4, y: rect.top - 4 })
            }}
            title="Xếp các tài khoản đang chọn vào một thư mục"
          >
            <Folder size={14} /> Thêm vào thư mục <ChevronRight size={13} style={{ marginLeft: 'auto', opacity: 0.6 }} />
          </div>
          <div className="context-menu-sep" />
          <div className="context-menu-header">Sao chép theo</div>
          <button className="context-menu-item" onClick={() => runMenuAction(() => void copySelectedAccounts('uid'))}>
            <Copy size={14} /> UID
          </button>
          <button className="context-menu-item" onClick={() => runMenuAction(() => void copySelectedAccounts('pass'))}>
            <Copy size={14} /> Mật khẩu
          </button>
          <button className="context-menu-item" onClick={() => runMenuAction(() => void copySelectedAccounts('2fa'))}>
            <Copy size={14} /> Key 2FA
          </button>
          <button className="context-menu-item" onClick={() => runMenuAction(() => void copySelectedAccounts('email'))}>
            <Copy size={14} /> Email
          </button>
          <button className="context-menu-item" onClick={() => runMenuAction(() => void copySelectedAccounts('emailPassword'))}>
            <Copy size={14} /> Pass Mail
          </button>
          <button className="context-menu-item" onClick={() => runMenuAction(() => void copySelectedAccounts('backupEmail'))}>
            <Copy size={14} /> Mail khôi phục
          </button>
          <button className="context-menu-item" onClick={() => runMenuAction(() => void copySelectedAccounts('cookie'))}>
            <Copy size={14} /> Cookie
          </button>
          <button className="context-menu-item" onClick={() => runMenuAction(() => void copySelectedAccounts('full'))}>
            <Copy size={14} /> Toàn bộ (uid|pass|2fa|token|cookie|...)
          </button>
          <div className="context-menu-sep" />
          <button className="context-menu-item" onClick={() => runMenuAction(() => setConfirmDedup(true))}>
            <Copy size={14} /> Xóa trùng UID
          </button>
          <button className="context-menu-item danger" onClick={() => runMenuAction(() => setConfirmRemove(true))}>
            <Trash2 size={14} /> Xóa
          </button>
        </div>,
        document.body
      )}

      {/* Menu con "Thêm vào thư mục" — hiện cạnh menu chuột phải khi di chuột vào mục tương ứng */}
      {folderSubPos &&
        createPortal(
          <div
            className="context-menu folder-submenu"
            style={menuPosition(folderSubPos.x, folderSubPos.y, 240, folders.length * 38 + 70)}
            onMouseLeave={() => setFolderSubPos(null)}
          >
            <div className="context-menu-header">Thêm vào thư mục</div>
            {folders.length === 0 ? (
              <div className="context-menu-item" style={{ opacity: 0.55, cursor: 'default' }}>
                Chưa có thư mục nào
              </div>
            ) : (
              folders.map((f) => (
                <button
                  key={f.id}
                  className={`context-menu-item ${selectedAccounts.every((a) => a.folderId === f.id) && selectedAccounts.length > 0 ? 'active' : ''}`}
                  onClick={() => {
                    runMenuAction(() => void assignToFolder(f.id))
                  }}
                  title={`${folderCount(f.id)} tài khoản trong thư mục này`}
                >
                  <Folder size={14} /> {f.name}
                  <span className="muted" style={{ marginLeft: 'auto' }}>{folderCount(f.id)}</span>
                </button>
              ))
            )}
            <div className="context-menu-sep" />
            <button
              className="context-menu-item"
              disabled={!selectedAccounts.some((a) => a.folderId)}
              title={selectedAccounts.some((a) => a.folderId) ? undefined : 'Các tài khoản đã chọn chưa xếp vào thư mục nào'}
              onClick={() => {
                runMenuAction(() => void assignToFolder(null))
              }}
            >
              <FolderX size={14} /> Bỏ khỏi thư mục
            </button>
          </div>,
          document.body
        )}

      <RunJobModal open={runJobOpen} ids={[...selected]} onClose={() => setRunJobOpen(false)} />
    </div>
  )
}

// ============ Thêm tài khoản ============

// Thứ tự cột chuẩn của acc full — dùng làm mặc định khi người dùng chọn thủ công thứ tự cột
const STANDARD_FIELD_ORDER: AccountFieldKey[] = ['uid', 'fbPassword', 'twoFaSecret', 'email', 'emailPassword', 'backupEmail', 'name']

/** Đoán vai trò từng cột của một dòng acc (UID số, key 2FA base32, email...) để khởi tạo khi chọn thủ công. */
function guessFieldOrder(parts: string[]): AccountFieldKey[] {
  const used = new Set<AccountFieldKey>(['skip'])
  const roles = parts.map((v, i) => {
    const value = v.trim()
    if (i === 0 && /^\d{5,}$/.test(value)) {
      used.add('uid')
      return 'uid'
    }
    if (value.length >= 16 && /^[A-Za-z2-7]+$/.test(value.replace(/=+$/, ''))) {
      used.add('twoFaSecret')
      return 'twoFaSecret'
    }
    if (/^[A-Za-z0-9_-]{60,}$/.test(value)) {
      used.add('token')
      return 'token'
    }
    if (value.includes('=') && value.includes(';')) {
      used.add('cookie')
      return 'cookie'
    }
    if (/^[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}$/.test(value)) {
      used.add('email')
      return 'email'
    }
    return 'skip'
  })
  // Điền các cột còn lại theo thứ tự chuẩn (pass, pass_email, backup, tên...), bỏ vai trò đã dùng
  return roles.map((r) => {
    if (r !== 'skip') return r
    for (const role of STANDARD_FIELD_ORDER) {
      if (!used.has(role)) {
        used.add(role)
        return role
      }
    }
    return 'skip'
  })
}

function AddAccountModal({ open, onClose }: { open: boolean; onClose: () => void }): JSX.Element | null {
  const proxies = useApp((s) => s.proxies)
  const notify = useApp((s) => s.notify)
  const [text, setText] = useState('')
  const [proxyId, setProxyId] = useState<string>('')
  const [ageDays, setAgeDays] = useState(0)
  const [notes, setNotes] = useState('')
  // Định dạng dữ liệu: tự động nhận diện hoặc chọn thủ công thứ tự cột
  const [formatMode, setFormatMode] = useState<'auto' | 'custom'>('auto')
  const [fieldOrder, setFieldOrder] = useState<AccountFieldKey[]>([])

  const previewCount = countAccountLines(text)
  // Số cột tối đa trong dữ liệu dán vào — để hiện đủ ô chọn vai trò từng cột
  const maxCols = useMemo(() => {
    let n = 0
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim()
      if (t.includes('|')) n = Math.max(n, t.split('|').length)
    }
    return n
  }, [text])
  const preview = previewAccounts(text, formatMode === 'custom' ? fieldOrder : undefined)

  // Bật chế độ chọn thủ công: đoán trước vai trò từng cột từ dòng dữ liệu đầu tiên
  const enableCustom = (): void => {
    const first = text.split(/\r?\n/).map((s) => s.trim()).find((s) => s.includes('|')) ?? ''
    const parts = first ? first.split('|') : []
    const roles = guessFieldOrder(parts)
    while (roles.length < Math.max(maxCols, 1)) roles.push('skip')
    setFieldOrder(roles)
    setFormatMode('custom')
  }

  const submit = async (): Promise<void> => {
    if (!text.trim()) {
      notify('error', 'Vui lòng dán dữ liệu tài khoản vào ô bên dưới')
      return
    }
    try {
      const count = await window.api.accounts.add({
        text,
        proxyId: proxyId || null,
        ageDays: Number(ageDays) || 0,
        notes,
        fieldOrder: formatMode === 'custom' && fieldOrder.length ? fieldOrder : undefined
      })
      notify('success', `Đã thêm ${count} tài khoản`)
      setText('')
      setNotes('')
      setProxyId('')
      setFormatMode('auto')
      setFieldOrder([])
      onClose()
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Thêm tài khoản thất bại')
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Thêm tài khoản"
      subtitle="Mỗi dòng là một tài khoản. Dán cookie đầy đủ (c_user; xs; fr...) hoặc uid|xs."
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Hủy
          </button>
          <button className="btn btn-primary" onClick={() => void submit()}>
            <UserPlus size={15} /> Thêm {previewCount > 0 ? previewCount : ''} tài khoản
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="field full">
          <label>Cookie / dữ liệu tài khoản</label>
          <textarea
            className="textarea mono"
            rows={7}
            placeholder={'c_user=100012345678901; xs=abc123; fr=xyz; datr=...\n100045678901|AbC123def...\n61577243259458|pass_fb|KEY2FA123...|email@mail.com|pass_mail|backup@mail.com'}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <span className="hint">
            {previewCount > 0 ? `Nhận diện được ${previewCount} tài khoản hợp lệ. ` : ''}
            Tự nhận diện: cookie · uid|xs · acc full (uid|pass|2FA|email|pass_email|email dự phòng) · JSON. Nếu thứ tự cột
            của nguồn dữ liệu khác chuẩn, chọn "Chọn thủ công" bên dưới.
          </span>
          {preview.length > 0 && (
            <div className="card" style={{ padding: 12, marginTop: 6 }}>
              <div className="muted" style={{ fontSize: 11.5, marginBottom: 6 }}>
                Xem trước ({preview.length} dòng):
              </div>
              {preview.slice(0, 6).map((p, i) => (
                <div key={i} style={{ fontSize: 12, display: 'flex', justifyContent: 'space-between', gap: 10, padding: '2px 0' }}>
                  <span className="cell-mono">UID {p.uid || '?'}</span>
                  <span className="muted" style={{ textAlign: 'right' }}>
                    {p.email || formatPreviewLabel(p.format)}
                  </span>
                </div>
              ))}
              {preview.length > 6 && (
                <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                  ...và {preview.length - 6} tài khoản khác
                </div>
              )}
            </div>
          )}

          {/* Chọn định dạng: tự động hoặc chọn thủ công thứ tự cột */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
            <label style={{ fontSize: 12.5, fontWeight: 600 }}>Định dạng dòng:</label>
            <select
              className="select"
              style={{ width: 210 }}
              value={formatMode}
              onChange={(e) => (e.target.value === 'custom' ? enableCustom() : setFormatMode('auto'))}
            >
              <option value="auto">Tự động nhận diện</option>
              <option value="custom">Chọn thủ công thứ tự cột</option>
            </select>
            {formatMode === 'custom' && (
              <button
                className="btn btn-sm"
                onClick={() => {
                  const roles = [...STANDARD_FIELD_ORDER]
                  while (roles.length < Math.max(maxCols, 1)) roles.push('skip')
                  setFieldOrder(roles)
                }}
                title="Đặt lại theo thứ tự chuẩn: uid|pass|2FA|email|pass_email|email dự phòng|tên"
              >
                <RotateCcw size={13} /> Thứ tự chuẩn
              </button>
            )}
          </div>
          {formatMode === 'custom' && (
            <div style={{ marginTop: 10 }}>
              <div className="muted" style={{ fontSize: 11.5, marginBottom: 6 }}>
                Chọn vai trò cho từng cột (theo thứ tự xuất hiện trong dòng):
              </div>
              {/* Tất cả các cột hiển thị trên 1 hàng; nếu quá rộng thì cuộn ngang thay vì xuống dòng */}
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'nowrap',
                  gap: 8,
                  overflowX: 'auto',
                  paddingBottom: 4,
                  alignItems: 'flex-end'
                }}
              >
                {Array.from({ length: Math.max(maxCols, 1) }, (_, i) => (
                  <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0 }}>
                    <span className="muted" style={{ fontSize: 10.5 }}>
                      Cột {i + 1}
                    </span>
                    <select
                      className="select"
                      style={{ width: 150 }}
                      value={fieldOrder[i] ?? 'skip'}
                      onChange={(e) => {
                        const next = [...fieldOrder]
                        next[i] = e.target.value as AccountFieldKey
                        setFieldOrder(next)
                      }}
                    >
                      {(Object.keys(FIELD_ROLE_LABELS) as AccountFieldKey[]).map((role) => (
                        <option key={role} value={role}>
                          {FIELD_ROLE_LABELS[role]}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
              <span className="hint" style={{ display: 'block', marginTop: 6 }}>
                Ví dụ dòng <b className="cell-mono">61552270961979|Thientaii52!|VHAKAQOXH7QMFZUZS272SNRYOO74V7N4</b> → cột 1 = UID,
                cột 2 = Pass Facebook, cột 3 = Key 2FA. Thứ tự cột khác thì chỉ cần đổi vai trò từng ô.
              </span>
            </div>
          )}
        </div>
        <div className="field">
          <label>Proxy (tùy chọn)</label>
          <select className="select" value={proxyId} onChange={(e) => setProxyId(e.target.value)}>
            <option value="">— Không dùng proxy —</option>
            {proxies.map((p) => (
              <option key={p.id} value={p.id}>
                {p.host}:{p.port} {p.status === 'ok' ? '✓' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Tuổi acc (ngày)</label>
          <input className="input" type="number" min={0} value={ageDays} onChange={(e) => setAgeDays(Number(e.target.value))} />
        </div>
        <div className="field full">
          <label>Ghi chú</label>
          <input className="input" placeholder="Ví dụ: acc nuôi 2 tuần, acc mua mới..." value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </div>
    </Modal>
  )
}

// ============ Gán proxy hàng loạt ============

// ============ Gán proxy hàng loạt ============
// Hai chế độ: (1) dán danh sách proxy mới → lưu + phân đều cho acc (1 proxy/acc, dùng lại vòng tròn
// nếu proxy ít hơn acc; chỉ 1 proxy thì tất cả acc dùng chung); (2) chọn proxy đã lưu → gán cho tất cả
// acc đang chọn. Giúp mỗi acc có IP riêng để tránh Facebook quét/bám theo dấu vết chung.
function AssignProxyModal({
  open,
  onClose,
  ids,
  onDone
}: {
  open: boolean
  onClose: () => void
  ids: string[]
  onDone: () => void
}): JSX.Element | null {
  const proxies = useApp((s) => s.proxies)
  const notify = useApp((s) => s.notify)
  const [mode, setMode] = useState<'paste' | 'saved'>('paste')
  const [text, setText] = useState('')
  const [proxyId, setProxyId] = useState('')
  const [savedProxyIds, setSavedProxyIds] = useState<Set<string>>(new Set())
  const [savedAssignMode, setSavedAssignMode] = useState<'sequential' | 'shared' | 'roundrobin'>('roundrobin')
  const [assignMode, setAssignMode] = useState<'sequential' | 'shared' | 'roundrobin'>('sequential')
  const [accountsPerProxy, setAccountsPerProxy] = useState(5)
  // Đang tự kiểm tra sống/chết các proxy vừa gán (hiện spinner + dòng trạng thái)
  const [testing, setTesting] = useState(false)

  const parsed = useMemo(() => parseProxies(text), [text])

  // Dự kiến phân bổ khi dán danh sách
  const distribution = useMemo(() => {
    if (parsed.length === 0) return null
    if (assignMode === 'shared') {
      return `Tất cả ${ids.length} acc dùng chung 1 proxy (proxy đầu tiên)`
    }
    if (assignMode === 'roundrobin') {
      return `Vòng tròn: ${parsed.length} proxy → ${ids.length} acc (proxy lặp lại khi hết)`
    }
    // sequential
    if (parsed.length >= ids.length) {
      return `Mỗi acc 1 proxy riêng (${ids.length}/${parsed.length})`
    }
    return `Chỉ đủ proxy cho ${parsed.length}/${ids.length} acc — ${ids.length - parsed.length} acc còn lại KHÔNG được gán`
  }, [parsed.length, ids.length, assignMode])

  const submit = async (): Promise<void> => {
    try {
      let testIds: string[] = []
      if (mode === 'paste') {
        if (parsed.length === 0) {
          notify('error', 'Không nhận diện được proxy nào. Định dạng: host:port hoặc host:port:user:pass')
          return
        }
        const res = await window.api.accounts.assignProxiesMany({ text, accountIds: ids, mode: assignMode, accountsPerProxy })
        notify(
          'success',
          res.saved > 0 && res.assigned > 0
            ? `Đã lưu ${res.saved} proxy và gán cho ${res.assigned} tài khoản`
            : 'Không có tài khoản nào được gán proxy'
        )
        testIds = res.proxyIds
      } else if (mode === 'saved' && savedProxyIds.size > 1) {
        // Nhiều proxy đã lưu được chọn → phân bổ theo chế độ
        const pIds = [...savedProxyIds]
        await window.api.accounts.assignSavedProxies({ proxyIds: pIds, accountIds: ids, mode: savedAssignMode })
        const modeLabel = savedAssignMode === 'shared' ? 'dùng chung' : savedAssignMode === 'roundrobin' ? 'vòng tròn' : 'tuần tự'
        notify('success', `Đã gán ${pIds.length} proxy (${modeLabel}) cho ${ids.length} tài khoản`)
        testIds = pIds
      } else {
        // 1 proxy hoặc không chọn proxy → gán 1 proxy cho tất cả (hoặc gỡ)
        const singleId = mode === 'saved' ? (proxyId || [...savedProxyIds][0] || '') : proxyId
        await window.api.accounts.setProxy(ids, singleId || null)
        notify('success', singleId ? `Đã gán proxy cho ${ids.length} tài khoản` : `Đã gỡ proxy khỏi ${ids.length} tài khoản`)
        if (singleId) testIds = [singleId]
      }
      // Tự động kiểm tra proxy vừa gán để biết proxy nào sống/chết
      if (testIds.length > 0) {
        setTesting(true)
        try {
          const res = await window.api.proxies.testMany(testIds)
          notify(
            res.ok === res.total && res.total > 0 ? 'success' : res.ok > 0 ? 'warn' : 'error',
            res.total > 0
              ? `Đã kiểm tra ${res.total} proxy vừa gán — sống ${res.ok}, chết ${res.total - res.ok}`
              : 'Không có proxy nào được kiểm tra'
          )
        } finally {
          setTesting(false)
        }
      }
      setText('')
      setProxyId('')
      setSavedProxyIds(new Set())
      onDone()
      onClose()
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gán proxy thất bại')
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Gán proxy hàng loạt"
      subtitle={`Áp dụng cho ${ids.length} tài khoản đang chọn — mỗi acc dùng IP riêng để tránh bị Facebook quét`}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={testing}>
            Hủy
          </button>
          <button
            className="btn btn-primary"
            onClick={() => void submit()}
            disabled={testing}
            title={mode === 'saved' && !proxyId && savedProxyIds.size === 0 ? 'Chọn proxy để gán, hoặc để trống để gỡ proxy khỏi các acc đang chọn' : undefined}
          >
            {testing ? (
              <span className="spinner" />
            ) : (
              <Globe size={15} />
            )}{' '}
            {testing
              ? 'Đang kiểm tra proxy...'
              : mode === 'paste'
                ? `Lưu ${parsed.length || ''} proxy & gán (${assignMode === 'shared' ? 'dùng chung' : assignMode === 'roundrobin' ? 'vòng tròn' : 'tuần tự'}) cho ${ids.length} acc`
                : savedProxyIds.size > 1
                  ? `Gán ${savedProxyIds.size} proxy (${savedAssignMode === 'shared' ? 'dùng chung' : savedAssignMode === 'roundrobin' ? 'vòng tròn' : 'tuần tự'}) cho ${ids.length} acc`
                  : `Gán proxy cho ${ids.length} acc`}
          </button>
        </>
      }
    >
      {/* Đang kiểm tra proxy vừa gán */}
      {testing && (
        <div className="field" style={{ marginBottom: 14 }}>
          <span className="hint">
            Đang kiểm tra sống/chết các proxy vừa gán — mỗi proxy mở một kết nối thử. Kết quả sẽ hiện sau vài giây.
          </span>
        </div>
      )}

      {/* Chọn chế độ */}
      <div style={{ display: 'flex', gap: 6, marginBottom: 14 }}>
        <button
          className={`btn btn-sm ${mode === 'paste' ? 'btn-primary' : ''}`}
          onClick={() => setMode('paste')}
          title="Dán danh sách proxy — app tự lưu và phân đều cho từng acc"
        >
          <Upload size={13} /> Dán danh sách proxy
        </button>
        <button
          className={`btn btn-sm ${mode === 'saved' ? 'btn-primary' : ''}`}
          onClick={() => setMode('saved')}
          title="Chọn nhiều proxy đã lưu để phân bổ cho các acc đang chọn"
        >
          <Globe size={13} /> Chọn proxy đã lưu
        </button>
      </div>

      {mode === 'paste' ? (
        <div className="field">
          <label>Danh sách proxy (mỗi dòng một proxy)</label>
          <textarea
            className="textarea mono"
            rows={8}
            placeholder={'103.12.34.56:8080\n45.67.89.10:3128:username:password\nsocks5://198.51.100.7:1080:user:pass'}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <span className="hint">
            {parsed.length > 0 ? `Nhận diện ${parsed.length} proxy hợp lệ · ${distribution}. ` : ''}
            Định dạng: <code>host:port</code> · <code>host:port:user:pass</code> · <code>socks5://host:port</code>
          </span>

          {/* Chọn chế độ phân bổ */}
          {parsed.length > 0 && (
            <div style={{ marginTop: 12, padding: '10px 12px', background: 'var(--panel)', border: '1px solid var(--border)', borderRadius: 6 }}>
              <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 8 }}>📦 Chế độ phân bổ proxy cho {ids.length} tài khoản:</label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer', padding: '4px 8px', borderRadius: 4, background: assignMode === 'sequential' ? 'rgba(99,102,241,0.16)' : 'transparent' }}>
                  <input type='radio' name='assignMode' checked={assignMode === 'sequential'} onChange={() => setAssignMode('sequential')} />
                  <div>
                    <b>1 acc = 1 proxy riêng</b> (Tuần tự)
                    <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>Mỗi acc nhận 1 proxy riêng. Proxy hết thì acc còn lại không được gán.</div>
                  </div>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer', padding: '4px 8px', borderRadius: 4, background: assignMode === 'roundrobin' ? 'rgba(99,102,241,0.16)' : 'transparent' }}>
                  <input type='radio' name='assignMode' checked={assignMode === 'roundrobin'} onChange={() => setAssignMode('roundrobin')} />
                  <div>
                    <b>Vòng tròn</b> (Nhiều acc dùng chung proxy theo vòng)
                    <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>15 proxy, 20 acc → acc 1-15: proxy 1-15, acc 16-20: proxy 1-5 (lặp lại)</div>
                  </div>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer', padding: '4px 8px', borderRadius: 4, background: assignMode === 'shared' ? 'rgba(99,102,241,0.16)' : 'transparent' }}>
                  <input type='radio' name='assignMode' checked={assignMode === 'shared'} onChange={() => setAssignMode('shared')} />
                  <div>
                    <b>1 proxy dùng chung</b> (Tất cả acc dùng 1 proxy)
                    <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>Tất cả acc dùng chung proxy đầu tiên trong danh sách</div>
                  </div>
                </label>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="field">
          <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span>Chọn proxy ({savedProxyIds.size}/{proxies.length})</span>
            <span style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="btn btn-sm"
                style={{ fontSize: 11, padding: '2px 8px' }}
                onClick={() => setSavedProxyIds(new Set(proxies.map(p => p.id)))}
              >
                Chọn tất cả
              </button>
              <button
                type="button"
                className="btn btn-sm"
                style={{ fontSize: 11, padding: '2px 8px' }}
                onClick={() => setSavedProxyIds(new Set())}
              >
                Bỏ chọn
              </button>
            </span>
          </label>
          <div style={{ border: '1px solid var(--border)', borderRadius: 6, maxHeight: 180, overflowY: 'auto', background: 'var(--panel)' }}>
            {/* Checkbox gỡ proxy */}
            <label
              style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', cursor: 'pointer', borderBottom: '1px solid var(--border)', fontSize: 12 }}
            >
              <input
                type="checkbox"
                checked={proxyId === '' && savedProxyIds.size === 0}
                onChange={() => { setProxyId(''); setSavedProxyIds(new Set()) }}
              />
              <span style={{ color: 'var(--text-faint)' }}>— Không dùng proxy — (Gỡ proxy khỏi acc)</span>
            </label>
            {proxies.map((p) => (
              <label
                key={p.id}
                style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 10px', cursor: 'pointer', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 12 }}
              >
                <input
                  type="checkbox"
                  checked={savedProxyIds.has(p.id)}
                  onChange={() => {
                    setProxyId('')
                    setSavedProxyIds(prev => {
                      const next = new Set(prev)
                      if (next.has(p.id)) next.delete(p.id)
                      else next.add(p.id)
                      return next
                    })
                  }}
                />
                <span style={{ flex: 1 }}>
                  <span style={{ fontFamily: 'monospace' }}>{p.host}:{p.port}</span>
                  <span style={{ color: 'var(--text-faint)', marginLeft: 6 }}>{p.protocol.toUpperCase()}</span>
                  {p.status === 'ok' && <span style={{ color: '#22c55e', marginLeft: 4 }}>✓ {p.latencyMs}ms</span>}
                  {p.status === 'fail' && <span style={{ color: '#ef4444', marginLeft: 4 }}>✗</span>}
                </span>
              </label>
            ))}
          </div>
          {proxies.length === 0 && <span className="hint">Bạn chưa có proxy nào — dùng chế độ "Dán danh sách proxy" để thêm mới.</span>}

          {/* Chọn chế độ phân bổ khi nhiều proxy được chọn */}
          {savedProxyIds.size > 1 && (
            <div style={{ marginTop: 12, padding: '10px 12px', background: 'var(--panel)', border: '1px solid var(--border)', borderRadius: 6 }}>
              <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 8 }}>📦 Chế độ phân bổ {savedProxyIds.size} proxy cho {ids.length} tài khoản:</label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer', padding: '4px 8px', borderRadius: 4, background: savedAssignMode === 'roundrobin' ? 'rgba(99,102,241,0.16)' : 'transparent' }}>
                  <input type="radio" name="savedAssignMode" checked={savedAssignMode === 'roundrobin'} onChange={() => setSavedAssignMode('roundrobin')} />
                  <div>
                    <b>Vòng tròn</b> (Mặc định)
                    <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>Proxy lặp lại khi hết — mỗi acc có IP riêng, proxy nào cũng được dùng</div>
                  </div>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer', padding: '4px 8px', borderRadius: 4, background: savedAssignMode === 'sequential' ? 'rgba(99,102,241,0.16)' : 'transparent' }}>
                  <input type="radio" name="savedAssignMode" checked={savedAssignMode === 'sequential'} onChange={() => setSavedAssignMode('sequential')} />
                  <div>
                    <b>Tuần tự</b>
                    <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>Mỗi acc 1 proxy riêng — proxy hết thì acc còn lại không được gán</div>
                  </div>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer', padding: '4px 8px', borderRadius: 4, background: savedAssignMode === 'shared' ? 'rgba(99,102,241,0.16)' : 'transparent' }}>
                  <input type="radio" name="savedAssignMode" checked={savedAssignMode === 'shared'} onChange={() => setSavedAssignMode('shared')} />
                  <div>
                    <b>Dùng chung</b>
                    <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>Tất cả acc dùng proxy đầu tiên trong danh sách đã chọn</div>
                  </div>
                </label>
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}

// ============ Sửa tài khoản ============

function EditAccountModal({ acc, onClose }: { acc: Account | null; onClose: () => void }): JSX.Element | null {
  const notify = useApp((s) => s.notify)
  const [name, setName] = useState('')
  const [uid, setUid] = useState('')
  const [cookieText, setCookieText] = useState('')
  const [ageDays, setAgeDays] = useState(0)
  const [notes, setNotes] = useState('')
  const [status, setStatus] = useState<AccountStatus>('pending')
  const [email, setEmail] = useState('')
  const [emailPassword, setEmailPassword] = useState('')
  const [fbPassword, setFbPassword] = useState('')
  const [twoFaSecret, setTwoFaSecret] = useState('')
  const [token, setToken] = useState('')
  const [backupEmail, setBackupEmail] = useState('')
  const [fbName, setFbName] = useState('')
  const [friends, setFriends] = useState<number | undefined>(undefined)

  useEffect(() => {
    if (!acc) return
    setName(acc.name)
    setUid(acc.uid ?? '')
    setCookieText((acc.cookies ?? []).map((c) => `${c.name}=${c.value}`).join('; '))
    setAgeDays(acc.ageDays)
    setNotes(acc.notes)
    setStatus(acc.status)
    setEmail(acc.email ?? '')
    setEmailPassword(acc.emailPassword ?? '')
    setFbPassword(acc.fbPassword ?? '')
    setTwoFaSecret(acc.twoFaSecret ?? '')
    setToken(acc.token ?? '')
    setBackupEmail(acc.backupEmail ?? '')
    setFbName(acc.fbName ?? '')
    setFriends(acc.friends ?? undefined)
  }, [acc])

  if (!acc) return null

  const submit = async (): Promise<void> => {
    try {
      const trimmedCookie = cookieText.trim()
      const origCookieStr = (acc.cookies ?? []).map((c) => `${c.name}=${c.value}`).join('; ').trim()
      let nextCookies = acc.cookies
      if (trimmedCookie !== origCookieStr) {
        if (!trimmedCookie) {
          nextCookies = []
        } else {
          const skip = new Set(['expires', 'max-age', 'path', 'domain', 'secure', 'httponly', 'samesite', 'priority', 'partitioned'])
          const parsed: Account['cookies'] = []
          const regex = /([^=;\s]+)=([^;]*)/g
          let m: RegExpExecArray | null
          while ((m = regex.exec(trimmedCookie)) !== null) {
            const cName = m[1].trim()
            const cVal = m[2].trim().replace(/^"(.*)"$/, '$1')
            if (!cName || skip.has(cName.toLowerCase())) continue
            parsed.push({
              name: cName,
              value: cVal,
              domain: '.facebook.com',
              path: '/',
              httpOnly: false,
              secure: true,
              sameSite: 'None'
            })
          }
          nextCookies = parsed
        }
      }

      await window.api.accounts.update({
        ...acc,
        name: name.trim() || acc.name,
        uid: uid.trim(),
        cookies: nextCookies,
        ageDays: Number(ageDays) || 0,
        notes,
        status,
        email: email.trim(),
        emailPassword,
        fbPassword,
        twoFaSecret: twoFaSecret.trim(),
        token: token.trim(),
        backupEmail: backupEmail.trim(),
        fbName: fbName.trim() || undefined,
        friends
      })
      notify('success', 'Đã cập nhật thông tin tài khoản')
      onClose()
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Cập nhật thất bại')
    }
  }

  return (
    <Modal
      open={!!acc}
      onClose={onClose}
      title="Cập nhật thông tin tài khoản"
      subtitle={acc.uid ? `UID: ${acc.uid}` : undefined}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Hủy
          </button>
          <button className="btn btn-primary" onClick={() => void submit()}>
            Lưu thay đổi
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="field">
          <label>Tên gợi nhớ</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label>UID Facebook</label>
          <input className="input cell-mono" value={uid} onChange={(e) => setUid(e.target.value)} placeholder="1000..." />
        </div>
        <div className="field">
          <label>Tuổi acc (ngày)</label>
          <input className="input" type="number" min={0} value={ageDays} onChange={(e) => setAgeDays(Number(e.target.value))} />
        </div>
        <div className="field">
          <label>Trạng thái</label>
          <select className="select" value={status} onChange={(e) => setStatus(e.target.value as AccountStatus)}>
            {(Object.keys(STATUS_META) as AccountStatus[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_META[s].label}
              </option>
            ))}
          </select>
        </div>
        <div className="field full">
          <label>Cookie (c_user=...; xs=...; fr=...)</label>
          <textarea
            className="textarea mono"
            rows={2}
            value={cookieText}
            onChange={(e) => setCookieText(e.target.value)}
            placeholder="c_user=...; xs=...; fr=...; datr=..."
          />
        </div>
        <div className="field full">
          <label>Ghi chú</label>
          <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        <div className="field full">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="badge badge-action">Thông tin đăng nhập</span>
            <span className="hint">từ định dạng acc full — chỉ lưu trên máy của bạn</span>
          </div>
        </div>
        <div className="field">
          <label>Email đăng nhập</label>
          <input className="input" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="field">
          <label>Mật khẩu email</label>
          <input className="input" type="password" value={emailPassword} onChange={(e) => setEmailPassword(e.target.value)} />
        </div>
        <div className="field">
          <label>Mật khẩu Facebook</label>
          <input className="input" type="password" value={fbPassword} onChange={(e) => setFbPassword(e.target.value)} />
        </div>
        <div className="field">
          <label>Key 2FA (TOTP)</label>
          <input className="input cell-mono" value={twoFaSecret} onChange={(e) => setTwoFaSecret(e.target.value)} />
        </div>
        <div className="field">
          <label>Token (EA...)</label>
          <input className="input cell-mono" value={token} onChange={(e) => setToken(e.target.value)} placeholder="EAAAAUa... (tùy chọn)" />
        </div>
        <div className="field">
          <label>Email dự phòng</label>
          <input className="input" value={backupEmail} onChange={(e) => setBackupEmail(e.target.value)} />
        </div>
        <div className="field">
          <label>Tên hiển thị Facebook (tự quét khi đăng nhập)</label>
          <input className="input" value={fbName} onChange={(e) => setFbName(e.target.value)} />
        </div>
        <div className="field">
          <label>Số bạn bè (tự quét khi đăng nhập)</label>
          <input
            className="input"
            type="number"
            min={0}
            value={friends ?? ''}
            onChange={(e) => setFriends(e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)))}
          />
        </div>
      </div>
    </Modal>
  )
}

// ============ Chạy kế hoạch nhanh trên acc đã chọn ============

function RunJobModal({ open, ids, onClose }: { open: boolean; ids: string[]; onClose: () => void }): JSX.Element | null {
  const jobs = useApp((s) => s.jobs)
  const notify = useApp((s) => s.notify)
  const [jobId, setJobId] = useState('')

  const enabledJobs = jobs.filter((j) => j.enabled)

  // Bấm "Chạy" → ẩn popup chọn kịch bản NGAY (kịch bản chạy nền, theo dõi qua card tiến trình + log)
  const run = (): void => {
    if (!jobId) {
      notify('error', 'Vui lòng chọn một kế hoạch')
      return
    }
    const chosen = jobId
    setJobId('')
    onClose()
    void window.api.jobs
      .runOnce(chosen, ids)
      .then((res) => {
        if (res.total === 0) notify('warn', 'Không có acc khả dụng (acc đã chọn đều bị khóa hoặc cookie chết)')
        else notify(res.ok > 0 ? 'success' : 'warn', `Đã chạy kế hoạch trên ${res.done}/${res.total} acc — thành công ${res.ok}`)
      })
      .catch((err) => notify('error', err instanceof Error ? err.message : 'Chạy kế hoạch thất bại'))
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Chạy kế hoạch tự động hóa"
      subtitle={`Chọn kế hoạch để chạy ngay 1 lượt trên ${ids.length} acc đã chọn (không chạy vòng lặp nền)`}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Hủy
          </button>
          <button className="btn btn-primary" onClick={() => run()} disabled={!jobId}>
            <Workflow size={15} /> Chạy trên {ids.length} acc
          </button>
        </>
      }
    >
      {enabledJobs.length === 0 ? (
        <div className="field">
          <span className="hint">Chưa có kế hoạch nào đang bật — hãy tạo kế hoạch ở trang Tự động hóa trước.</span>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {enabledJobs.map((job) => {
            const active = job.id === jobId
            return (
              <label
                key={job.id}
                className="checkbox-row"
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: `1px solid ${active ? 'var(--accent)' : 'var(--border-strong)'}`,
                  background: active ? 'rgba(99, 102, 241, 0.12)' : 'transparent',
                  transition: 'all 0.15s ease'
                }}
              >
                <input type="radio" name="run-job" checked={active} onChange={() => setJobId(job.id)} />
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ fontWeight: 600 }}>{job.name}</span>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {ACTION_LABELS[job.action]} · {job.minCount}–{job.maxCount} lần/lượt
                    {job.target ? ` · 🎯 ${job.target}` : ''}
                  </span>
                </span>
              </label>
            )
          })}
        </div>
      )}
    </Modal>
  )
}

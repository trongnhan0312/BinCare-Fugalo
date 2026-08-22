import { Fragment, useMemo, useState } from 'react'
import { Play, Plus, Square, X, Folder, FolderOpen, RotateCcw, Settings } from 'lucide-react'
import { useApp } from '../store'
import { PageHeader } from '../components/PageHeader'

// ---- Nhóm hành động (theo giao diện screenshot) ----
interface ActionDef {
  name: string
  label: string
  emoji: string
  group: string
  defaultDelay: number // ms
}

const ALL_ACTIONS: ActionDef[] = [
  // Quản lý tài khoản
  { name: 'feedScroll', label: 'Đọc bảng tin', emoji: '📰', group: 'Quản lý tài khoản', defaultDelay: 5000 },
  { name: 'visitProfile', label: 'Ghé hồ sơ', emoji: '👤', group: 'Quản lý tài khoản', defaultDelay: 3000 },
  { name: 'editProfile', label: 'Cập nhật thông tin', emoji: '✏️', group: 'Quản lý tài khoản', defaultDelay: 3000 },
  { name: 'addStory', label: 'Đăng Story', emoji: '📖', group: 'Quản lý tài khoản', defaultDelay: 5000 },
  // Tương tác với bạn bè
  { name: 'like', label: 'Like bài viết', emoji: '❤️', group: 'Tương tác bạn bè', defaultDelay: 3000 },
  { name: 'comment', label: 'Bình luận', emoji: '💬', group: 'Tương tác bạn bè', defaultDelay: 5000 },
  { name: 'sharePost', label: 'Chia sẻ bài viết', emoji: '🔄', group: 'Tương tác bạn bè', defaultDelay: 4000 },
  { name: 'viewStories', label: 'Xem Story', emoji: '👁️', group: 'Tương tác bạn bè', defaultDelay: 3000 },
  { name: 'viewNotifications', label: 'Xem thông báo', emoji: '🔔', group: 'Tương tác bạn bè', defaultDelay: 2000 },
  // Kết bạn & Nhóm
  { name: 'addFriend', label: 'Kết bạn gợi ý', emoji: '👥', group: 'Kết bạn & Nhóm', defaultDelay: 4000 },
  { name: 'searchFriend', label: 'Kết bạn theo từ khóa', emoji: '🔍', group: 'Kết bạn & Nhóm', defaultDelay: 5000 },
  { name: 'acceptFriend', label: 'Xác nhận kết bạn', emoji: '🤝', group: 'Kết bạn & Nhóm', defaultDelay: 3000 },
  { name: 'joinGroup', label: 'Tham gia nhóm', emoji: '🏘️', group: 'Kết bạn & Nhóm', defaultDelay: 4000 },
  // Đăng bài & Page
  { name: 'postStatus', label: 'Đăng bài viết', emoji: '📝', group: 'Đăng bài & Page', defaultDelay: 8000 },
  { name: 'likePage', label: 'Like trang', emoji: '👍', group: 'Đăng bài & Page', defaultDelay: 3000 },
  // Khác
  { name: 'browseMarketplace', label: 'Marketplace', emoji: '🛒', group: 'Khác', defaultDelay: 5000 },
]

const GROUPS = [...new Set(ALL_ACTIONS.map((a) => a.group))]

// ---- Item trong danh sách thao tác (script) ----
interface ScriptItem {
  id: string
  actionName: string
  enabled: boolean
  delay: number // ms delay sau khi hành động này chạy
  repeat: number // số lần lặp
  // Cài đặt chi tiết
  maxDelay?: number // delay tối đa (random giữa delay và maxDelay)
  skipIfDone?: boolean // bỏ qua nếu đã thực hiện trong session này
  randomOrder?: boolean // thực hiện ngẫu nhiên (không theo thứ tự)
  customNote?: string // ghi chú riêng
}

let _scriptId = 0
function makeItem(actionName: string, delay?: number): ScriptItem {
  const def = ALL_ACTIONS.find((a) => a.name === actionName)
  return {
    id: `si_${++_scriptId}_${Date.now()}`,
    actionName,
    enabled: true,
    delay: delay ?? def?.defaultDelay ?? 5000,
    repeat: 1,
    maxDelay: undefined,
    skipIfDone: false,
    randomOrder: false,
    customNote: ''
  }
}

// Script mẫu
interface ScriptTemplate {
  name: string
  items: Array<{ actionName: string; delay?: number; repeat?: number }>
}
const SCRIPT_TEMPLATES: ScriptTemplate[] = [
  {
    name: '🟢 Nuôi Facebook cơ bản',
    items: [
      { actionName: 'feedScroll', repeat: 3 },
      { actionName: 'like', repeat: 2 },
      { actionName: 'viewStories', repeat: 1 },
      { actionName: 'viewNotifications' },
      { actionName: 'comment', repeat: 1 },
    ]
  },
  {
    name: '👥 Tăng kết bạn',
    items: [
      { actionName: 'searchFriend', repeat: 2 },
      { actionName: 'addFriend', repeat: 2 },
      { actionName: 'acceptFriend', repeat: 1 },
      { actionName: 'feedScroll', repeat: 1 },
    ]
  },
  {
    name: '📝 Đăng bài & Tương tác',
    items: [
      { actionName: 'feedScroll', repeat: 2 },
      { actionName: 'like', repeat: 3 },
      { actionName: 'comment', repeat: 2 },
      { actionName: 'postStatus', repeat: 1 },
      { actionName: 'sharePost', repeat: 1 },
      { actionName: 'addStory', repeat: 1 },
    ]
  },
  {
    name: '🏘️ Tham gia nhóm + Like Page',
    items: [
      { actionName: 'joinGroup', repeat: 3 },
      { actionName: 'likePage', repeat: 3 },
      { actionName: 'feedScroll', repeat: 1 },
    ]
  }
]

type Tab = 'script' | 'comments' | 'friends' | 'pages'

// ---- Chế độ chạy: tự động điều chỉnh delay/repeat theo số acc ----
type RunMode = 'solo' | 'small' | 'mass'
interface RunModeConfig {
  label: string
  desc: string
  delayMultiplier: number   // nhân delay (1.0 = bình thường)
  repeatMultiplier: number  // nhân số lần lặp (1.0 = bình thường)
  breakMultiplier: number   // nhân thời gian nghỉ
  icon: string
}
const RUN_MODES: Record<RunMode, RunModeConfig> = {
  solo: {
    label: 'Đơn lẻ (1 acc)',
    desc: 'Delays dài, hành vi tự nhiên nhất — như người thật dùng máy',
    delayMultiplier: 1.5,
    repeatMultiplier: 1.2,
    breakMultiplier: 1.5,
    icon: '👤'
  },
  small: {
    label: 'Nhóm nhỏ (2-5 acc)',
    desc: 'Delays vừa phải, cân bằng giữa tốc độ và tự nhiên',
    delayMultiplier: 1.0,
    repeatMultiplier: 1.0,
    breakMultiplier: 1.0,
    icon: '👥'
  },
  mass: {
    label: 'Nhóm lớn (5+ acc)',
    desc: 'Delays ngắn, chạy nhanh — tập trung vào số lượng',
    delayMultiplier: 0.6,
    repeatMultiplier: 0.8,
    breakMultiplier: 0.5,
    icon: '🚀'
  }
}

/** Tự xác định chế độ dựa trên số acc */
function autoDetectMode(count: number): RunMode {
  if (count <= 1) return 'solo'
  if (count <= 5) return 'small'
  return 'mass'
}

export function LongSessionPage(): JSX.Element {
  const accounts = useApp((s) => s.accounts)
  const folders = useApp((s) => s.folders)
  const settings = useApp((s) => s.settings)
  const notify = useApp((s) => s.notify)

  // ---- Chế độ chạy ----
  const [runMode, setRunMode] = useState<RunMode>('small')
  const [autoMode, setAutoMode] = useState(true) // Tự động chọn chế độ theo số acc
  const modeConfig = RUN_MODES[runMode]

  // ---- Chọn acc ----
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const toggleSelect = (id: string): void => {
    setSelected((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })
  }
  const selectAll = (): void => setSelected(new Set(accounts.map((a) => a.id)))
  const deselectAll = (): void => setSelected(new Set())
  const selectByFolder = (folderId: string | null): void => {
    const ids = accounts.filter((a) => (folderId === null ? !a.folderId : a.folderId === folderId)).map((a) => a.id)
    setSelected((prev) => { const n = new Set(prev); ids.forEach((id) => n.add(id)); return n })
  }
  const deselectByFolder = (folderId: string | null): void => {
    const ids = accounts.filter((a) => (folderId === null ? !a.folderId : a.folderId === folderId)).map((a) => a.id)
    setSelected((prev) => { const n = new Set(prev); ids.forEach((id) => n.delete(id)); return n })
  }

  // Tự động chọn chế độ khi số acc thay đổi
  const selectedCount = selected.size
  const effectiveMode = autoMode ? autoDetectMode(selectedCount) : runMode
  const effectiveConfig = RUN_MODES[effectiveMode]

  // ---- Danh sách thao tác (script) ----
  const [script, setScript] = useState<ScriptItem[]>([
    makeItem('feedScroll'), makeItem('like'), makeItem('viewStories'), makeItem('comment')
  ])
  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const [settingsOpen, setSettingsOpen] = useState<string | null>(null) // id của item đang mở settings
  const moveItem = (from: number, to: number): void => {
    setScript((prev) => {
      const next = [...prev]
      const [item] = next.splice(from, 1)
      next.splice(to, 0, item)
      return next
    })
  }
  const updateItem = (idx: number, patch: Partial<ScriptItem>): void => {
    setScript((prev) => { const next = [...prev]; next[idx] = { ...next[idx], ...patch }; return next })
  }

  // ---- Config tabs ----
  const [tab, setTab] = useState<Tab>('script')
  const [commentPool, setCommentPool] = useState<string[]>(settings.commentPool ?? [])
  const [friendKeywords, setFriendKeywords] = useState<string[]>(settings.friendKeywords ?? [])
  const [friendMessages, setFriendMessages] = useState<string[]>(settings.friendMessages ?? [])
  const [pageLinks, setPageLinks] = useState<string[]>(settings.pageLinks ?? [])
  const [clearBrowserData, setClearBrowserData] = useState(settings.clearBrowserData ?? false)

  // ---- Running ----
  const [running, setRunning] = useState(false)

  const saveConfig = async (): Promise<void> => {
    await window.api.settings.update({
      commentPool: commentPool.map((s) => s.trim()).filter(Boolean),
      friendKeywords: friendKeywords.map((s) => s.trim()).filter(Boolean),
      friendMessages: friendMessages.map((s) => s.trim()).filter(Boolean),
      pageLinks: pageLinks.map((s) => s.trim()).filter(Boolean),
      clearBrowserData
    })
    notify('success', 'Đã lưu cấu hình')
  }

  /** Chuyển script thành weights cho runLongSession, có考虑 chế độ chạy */
  const buildWeights = (): Record<string, number> => {
    const counts: Record<string, number> = {}
    script.filter((s) => s.enabled).forEach((s) => {
      const adjustedRepeat = Math.max(1, Math.round(s.repeat * effectiveConfig.repeatMultiplier))
      counts[s.actionName] = (counts[s.actionName] || 0) + adjustedRepeat
    })
    const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1
    const w: Record<string, number> = {}
    Object.entries(counts).forEach(([k, v]) => { w[k] = Math.round((v / total) * 100) })
    return w
  }

  const startSession = async (): Promise<void> => {
    if (selected.size === 0) { notify('warn', 'Chưa chọn tài khoản nào'); return }
    if (script.filter((s) => s.enabled).length === 0) { notify('warn', 'Chưa có thao tác nào được bật'); return }
    // Lưu config (không block nếu lỗi)
    try { await saveConfig() } catch { /* ignore */ }
    const weights = buildWeights()
    if (Object.keys(weights).length === 0) { notify('warn', 'Không có hành động nào được chọn'); return }
    notify(`info`, `${effectiveConfig.icon} Bắt đầu: ${Object.keys(weights).length} hành động × ${effectiveConfig.repeatMultiplier} lặp cho ${selected.size} acc (${effectiveMode})`)
    setRunning(true)
    try {
      await Promise.all([...selected].map((id) =>
        window.api.accounts.runLongSession(id, {
          weights,
          delayMultiplier: effectiveConfig.delayMultiplier
        }).catch((e) => {
          console.error(`Long session error for ${id}:`, e)
          notify('error', `Lỗi session ${id}: ${(e instanceof Error ? e.message : String(e)).slice(0, 100)}`)
        })
      ))
    } finally {
      setRunning(false)
      notify('info', 'Session đã kết thúc')
    }
  }

  const stopSession = async (): Promise<void> => {
    await window.api.browser.stopAll()
    await window.api.browser.closeAll().catch(() => undefined)
    setRunning(false)
    notify('success', 'Đã dừng session và đóng tất cả browser')
  }

  const loadTemplate = (tpl: ScriptTemplate): void => {
    setScript(tpl.items.map((it) => {
      const item = makeItem(it.actionName)
      if (it.repeat != null) item.repeat = it.repeat
      if (it.delay != null) item.delay = it.delay
      return item
    }))
    notify('info', `Đã tải kịch bản: ${tpl.name}`)
  }

  // Nhóm các action theo group cho panel phải
  const actionByGroup = useMemo(() => {
    const map: Record<string, ActionDef[]> = {}
    ALL_ACTIONS.forEach((a) => { (map[a.group] ??= []).push(a) })
    return map
  }, [])

  return (
    <div className='page'>
      <PageHeader
        title='Long Session — Quản lý kịch bản'
        subtitle='Xây dựng chuỗi thao tác, chọn tài khoản, bấm Chạy. Session chạy liên tục cho đến khi bạn dừng.'
        actions={
          <>
            <button className='btn' onClick={() => {
              void window.api.browser.stopAll().catch(() => undefined)
              void window.api.browser.closeAll().then((n) =>
                notify('success', n > 0 ? `Đã đóng ${n} cửa sổ trình duyệt` : 'Không có cửa sổ nào đang mở')
              )
            }}>
              <X size={15} /> Đóng browser
            </button>
            {!running ? (
              <button className='btn btn-primary' disabled={selected.size === 0} onClick={() => void startSession()}>
                <Play size={15} /> Chạy ({selected.size} acc)
              </button>
            ) : (
              <button className='btn btn-danger' onClick={() => void stopSession()}>
                <Square size={15} /> Dừng session
              </button>
            )}
          </>
        }
      />

      <div style={{ display: 'flex', gap: 16 }}>
        {/* ===== TRÁI: Chọn acc + Script ===== */}
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>

          {/* Chọn tài khoản */}
          <div className='card'>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <b style={{ fontSize: 13 }}>👤 Chọn tài khoản ({selected.size}/{accounts.length})</b>
              <div style={{ display: 'flex', gap: 4 }}>
                <button className='btn btn-sm' onClick={selectAll}>Tất cả</button>
                <button className='btn btn-sm' onClick={deselectAll}>Bỏ</button>
              </div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
              <span style={{ fontSize: 11, color: 'var(--text-faint)', lineHeight: '24px', marginRight: 2 }}>Thư mục:</span>
              {(() => {
                const ungrouped = accounts.filter((a) => !a.folderId).length
                return ungrouped > 0 ? (
                  <div key='none' style={{ display: 'inline-flex', gap: 2 }}>
                    <button className='btn btn-sm' style={{ fontSize: 10, padding: '1px 6px' }} onClick={() => selectByFolder(null)} title={`Chọn ${ungrouped} acc chưa xếp`}>
                      <Folder size={10} /> Chưa xếp ({ungrouped})
                    </button>
                    <button className='btn btn-sm' style={{ fontSize: 9, padding: '1px 3px', opacity: 0.6 }} onClick={() => deselectByFolder(null)}>✕</button>
                  </div>
                ) : null
              })()}
              {folders.map((f) => {
                const c = accounts.filter((a) => a.folderId === f.id).length
                return c > 0 ? (
                  <div key={f.id} style={{ display: 'inline-flex', gap: 2 }}>
                    <button className='btn btn-sm' style={{ fontSize: 10, padding: '1px 6px' }} onClick={() => selectByFolder(f.id)} title={`Chọn ${c} acc`}>
                      <FolderOpen size={10} /> {f.name} ({c})
                    </button>
                    <button className='btn btn-sm' style={{ fontSize: 9, padding: '1px 3px', opacity: 0.6 }} onClick={() => deselectByFolder(f.id)}>✕</button>
                  </div>
                ) : null
              })}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, maxHeight: 80, overflow: 'auto' }}>
              {accounts.map((acc) => (
                <button key={acc.id} className={`btn btn-sm ${selected.has(acc.id) ? 'btn-primary' : ''}`} onClick={() => toggleSelect(acc.id)} style={{ fontSize: 11, padding: '2px 8px' }}>
                  {acc.name || acc.uid || acc.id.slice(0, 8)}
                </button>
              ))}
              {accounts.length === 0 && <span className='muted' style={{ fontSize: 12 }}>Chưa có tài khoản</span>}
            </div>
          </div>

          {/* Chế độ chạy */}
          <div className='card' style={{ padding: '12px 16px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13, fontWeight: 600, flexShrink: 0 }}>⚡ Chế độ chạy:</span>
              {(Object.entries(RUN_MODES) as [RunMode, RunModeConfig][]).map(([key, cfg]) => (
                <button key={key}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 6,
                    padding: '5px 12px', borderRadius: 8, cursor: 'pointer',
                    fontSize: 12, fontWeight: 500,
                    background: effectiveMode === key ? 'rgba(99,102,241,0.15)' : 'rgba(255,255,255,0.03)',
                    border: `1px solid ${effectiveMode === key ? 'var(--accent)' : 'var(--border)'}`,
                    color: effectiveMode === key ? 'var(--text)' : 'var(--text-dim)',
                    transition: 'all 0.15s'
                  }}
                  onClick={() => { setRunMode(key); setAutoMode(false) }}
                >
                  <span>{cfg.icon}</span>
                  <span>{cfg.label}</span>
                </button>
              ))}
              <button
                style={{
                  padding: '5px 10px', borderRadius: 8, cursor: 'pointer',
                  fontSize: 11, fontWeight: 500,
                  background: autoMode ? 'rgba(34,197,94,0.15)' : 'rgba(255,255,255,0.03)',
                  border: `1px solid ${autoMode ? 'var(--green)' : 'var(--border)'}`,
                  color: autoMode ? 'var(--green)' : 'var(--text-dim)',
                  transition: 'all 0.15s'
                }}
                onClick={() => setAutoMode(!autoMode)}
                title={autoMode ? 'Tự chọn chế độ theo số acc' : 'Chọn chế độ thủ công'}
              >
                {autoMode ? '🤖 Tự động' : '✋ Thủ công'}
              </button>
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-faint)', marginTop: 6 }}>
              {autoMode
                ? `Tự chọn: ${effectiveConfig.icon} ${effectiveConfig.label} (${selected.size} acc) — ${effectiveConfig.desc}`
                : `${effectiveConfig.icon} ${effectiveConfig.desc}`
              }
              {' '}(Delay ×{effectiveConfig.delayMultiplier}, Lặp ×{effectiveConfig.repeatMultiplier}, Nghỉ ×{effectiveConfig.breakMultiplier})
            </div>
          </div>

          {/* Danh sách thao tác + Tabs cấu hình */}
          <div className='card' style={{ flex: 1 }}>
            <div style={{ display: 'flex', gap: 0, borderBottom: '1px solid var(--border)', marginBottom: 12 }}>
              {([
                { key: 'script' as Tab, label: '📋 Danh sách thao tác' },
                { key: 'comments' as Tab, label: '💬 Bình luận' },
                { key: 'friends' as Tab, label: '👥 Kết bạn' },
                { key: 'pages' as Tab, label: '👍 Page' }
              ]).map((t) => (
                <button key={t.key}
                  className={`btn btn-sm ${tab === t.key ? 'btn-primary' : ''}`}
                  style={{ borderRadius: 0, borderBottom: tab === t.key ? '2px solid var(--accent)' : '2px solid transparent', fontSize: 12 }}
                  onClick={() => setTab(t.key)}
                >{t.label}</button>
              ))}
            </div>

            {/* Tab: Danh sách thao tác */}
            {tab === 'script' && (
              <div>
                {/* Script mẫu */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                  <span style={{ fontSize: 11, color: 'var(--text-faint)', lineHeight: '26px' }}>Kịch bản mẫu:</span>
                  {SCRIPT_TEMPLATES.map((tpl) => (
                    <button key={tpl.name} className='btn btn-sm' style={{ fontSize: 11 }} onClick={() => loadTemplate(tpl)} title={`Tải kịch bản: ${tpl.name}`}>
                      {tpl.name}
                    </button>
                  ))}
                </div>

                {/* Danh sách thao tác */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 0, maxHeight: 400, overflow: 'auto' }}>
                  {script.map((item, idx) => {
                    const def = ALL_ACTIONS.find((a) => a.name === item.actionName)
                    const isLast = idx === script.length - 1
                    return (
                      <Fragment key={item.id}>
                      <div style={{
                        display: 'flex', alignItems: 'center', gap: 8,
                        padding: '10px 12px',
                        borderBottom: isLast && settingsOpen !== item.id ? 'none' : '1px solid var(--border)',
                        opacity: item.enabled ? 1 : 0.4,
                        transition: 'opacity 0.15s'
                      }}>
                        {/* Nút lên/xuống + STT */}
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, width: 20 }}>
                          <button style={{ background: 'none', border: 'none', cursor: idx === 0 ? 'default' : 'pointer', padding: 0, color: idx === 0 ? 'rgba(255,255,255,0.1)' : 'var(--accent)', fontSize: 8, lineHeight: 1 }} disabled={idx === 0} onClick={() => moveItem(idx, idx - 1)}>▲</button>
                          <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--accent)', lineHeight: 1 }}>{idx + 1}</span>
                          <button style={{ background: 'none', border: 'none', cursor: isLast ? 'default' : 'pointer', padding: 0, color: isLast ? 'rgba(255,255,255,0.1)' : 'var(--accent)', fontSize: 8, lineHeight: 1 }} disabled={isLast} onClick={() => moveItem(idx, idx + 1)}>▼</button>
                        </div>

                        {/* Checkbox */}
                        <input type='checkbox' checked={item.enabled} style={{ margin: 0, flexShrink: 0 }}
                          onChange={(e) => { const next = [...script]; next[idx] = { ...item, enabled: e.target.checked }; setScript(next) }}
                        />

                        {/* Tên hành động */}
                        <span style={{ fontSize: 13, fontWeight: 500, flex: 1, color: 'var(--text)' }}>
                          {def?.emoji} {def?.label ?? item.actionName}
                        </span>

                        {/* Badge: Lặp + Delay — to, dễ bấm */}
                        <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                          {/* Nút lặp */}
                          <div style={{
                            display: 'flex', alignItems: 'center', gap: 4,
                            background: 'rgba(6,182,212,0.1)',
                            border: '1px solid rgba(6,182,212,0.3)',
                            borderRadius: 8, padding: '5px 10px'
                          }}>
                            <span style={{ fontSize: 12 }}>🔄</span>
                            <input type='number' min={1} max={999} value={item.repeat}
                              style={{ width: 40, minWidth: 40, fontSize: 14, fontWeight: 700, padding: '2px 4px', background: 'transparent', border: 'none', color: 'var(--cyan)', textAlign: 'center', outline: 'none' }}
                              onChange={(e) => { const next = [...script]; next[idx] = { ...item, repeat: Math.max(1, Number(e.target.value) || 1) }; setScript(next) }}
                            />
                            <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>lần</span>
                          </div>
                          {/* Nút delay */}
                          <div style={{
                            display: 'flex', alignItems: 'center', gap: 4,
                            background: 'rgba(245,158,11,0.1)',
                            border: '1px solid rgba(245,158,11,0.3)',
                            borderRadius: 8, padding: '5px 10px'
                          }}>
                            <span style={{ fontSize: 12 }}>⏱️</span>
                            <input type='number' min={0} step={500} value={item.delay}
                              style={{ width: 60, minWidth: 60, fontSize: 14, fontWeight: 700, padding: '2px 4px', background: 'transparent', border: 'none', color: 'var(--amber)', textAlign: 'center', outline: 'none' }}
                              onChange={(e) => { const next = [...script]; next[idx] = { ...item, delay: Math.max(0, Number(e.target.value) || 0) }; setScript(next) }}
                            />
                            <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>ms</span>
                          </div>
                        </div>

                        {/* Nút cài đặt + xóa */}
                        <div style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
                          <button style={{
                            background: settingsOpen === item.id ? 'rgba(99,102,241,0.15)' : 'none',
                            border: settingsOpen === item.id ? '1px solid var(--accent)' : '1px solid transparent',
                            cursor: 'pointer', padding: '3px 5px', color: settingsOpen === item.id ? 'var(--accent)' : 'var(--text-faint)',
                            fontSize: 13, borderRadius: 4
                          }}
                            title='Cài đặt chi tiết'
                            onClick={() => setSettingsOpen(settingsOpen === item.id ? null : item.id)}
                          >⚙️</button>
                          <button style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4, color: 'var(--text-faint)', fontSize: 13 }}
                            title='Xóa'
                            onClick={() => setScript(script.filter((_, i) => i !== idx))}
                          >✕</button>
                        </div>
                      </div>

                      {/* Panel cài đặt chi tiết */}
                      {settingsOpen === item.id && (
                        <div style={{
                          padding: '12px 16px 12px 44px',
                          background: 'rgba(99,102,241,0.04)',
                          borderBottom: '1px solid var(--border)',
                          display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start'
                        }}>
                          {/* Delay tối đa (random range) */}
                          <div>
                            <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>⏱️ Delay tối đa (random)</label>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                              <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>Từ</span>
                              <input type='number' min={0} step={500} value={item.delay}
                                style={{ width: 55, fontSize: 12, padding: '3px 6px', background: 'var(--bg)', border: '1px solid var(--border-strong)', borderRadius: 4, color: 'var(--amber)', textAlign: 'center' }}
                                onChange={(e) => updateItem(idx, { delay: Math.max(0, Number(e.target.value) || 0) })}
                              />
                              <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>ms →</span>
                              <input type='number' min={0} step={500} value={item.maxDelay ?? item.delay}
                                style={{ width: 55, fontSize: 12, padding: '3px 6px', background: 'var(--bg)', border: '1px solid var(--border-strong)', borderRadius: 4, color: 'var(--amber)', textAlign: 'center' }}
                                onChange={(e) => updateItem(idx, { maxDelay: Math.max(0, Number(e.target.value) || 0) })}
                              />
                              <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>ms</span>
                            </div>
                            <div style={{ fontSize: 10, color: 'var(--text-faint)', marginTop: 2 }}>
                              Delay thực tế sẽ random giữa 2 giá trị trên
                            </div>
                          </div>

                          {/* Số lần lặp chi tiết */}
                          <div>
                            <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>🔄 Số lần lặp</label>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                              <input type='number' min={1} max={999} value={item.repeat}
                                style={{ width: 50, fontSize: 12, padding: '3px 6px', background: 'var(--bg)', border: '1px solid var(--border-strong)', borderRadius: 4, color: 'var(--cyan)', textAlign: 'center' }}
                                onChange={(e) => updateItem(idx, { repeat: Math.max(1, Number(e.target.value) || 1) })}
                              />
                              <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>lần</span>
                            </div>
                          </div>

                          {/* Tùy chọn */}
                          <div>
                            <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>🔧 Tùy chọn</label>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: 'pointer', color: 'var(--text-dim)' }}>
                                <input type='checkbox' checked={item.skipIfDone ?? false}
                                  onChange={(e) => updateItem(idx, { skipIfDone: e.target.checked })}
                                />
                                Bỏ qua nếu đã chạy rồi
                              </label>
                              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: 'pointer', color: 'var(--text-dim)' }}>
                                <input type='checkbox' checked={item.randomOrder ?? false}
                                  onChange={(e) => updateItem(idx, { randomOrder: e.target.checked })}
                                />
                                Chạy ngẫu nhiên (không theo thứ tự)
                              </label>
                            </div>
                          </div>

                          {/* Ghi chú */}
                          <div style={{ flex: 1, minWidth: 150 }}>
                            <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>📝 Ghi chú</label>
                            <input type='text' value={item.customNote ?? ''}
                              placeholder='Ghi chú cho thao tác này...'
                              style={{ width: '100%', fontSize: 11, padding: '4px 8px', background: 'var(--bg)', border: '1px solid var(--border-strong)', borderRadius: 4, color: 'var(--text)' }}
                              onChange={(e) => updateItem(idx, { customNote: e.target.value })}
                            />
                          </div>
                        </div>
                      )}
                      </Fragment>
                    )
                  })}
                  {script.length === 0 && (
                    <div style={{ textAlign: 'center', padding: 32, color: 'var(--text-faint)' }}>
                      <div style={{ fontSize: 28, marginBottom: 6 }}>📋</div>
                      <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>Chưa có thao tác nào</div>
                      <div style={{ fontSize: 11, marginTop: 4 }}>Nhấn nút bên phải để thêm thao tác</div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Tab: Bình luận mẫu */}
            {tab === 'comments' && (
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>💬 Bình luận mẫu (mỗi dòng 1 câu)</label>
                <textarea className='textarea' rows={8} value={commentPool.join('\n')} onChange={(e) => setCommentPool(e.target.value.split('\n'))} style={{ width: '100%' }}
                  placeholder={'Bài viết rất hay!\nThông tin hữu ích quá\nChúc bạn ngày tốt lành!'} />
                <button className='btn btn-sm btn-primary' style={{ marginTop: 6 }} onClick={() => void saveConfig()}>💾 Lưu</button>
              </div>
            )}

            {/* Tab: Kết bạn */}
            {tab === 'friends' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div>
                  <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>🔍 Từ khóa tìm bạn (mỗi dòng 1 từ)</label>
                  <textarea className='textarea' rows={5} value={friendKeywords.join('\n')} onChange={(e) => setFriendKeywords(e.target.value.split('\n'))} style={{ width: '100%' }}
                    placeholder={'Hà Nội\n25 tuổi\nđại học\nIT developer'} />
                </div>
                <div>
                  <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>✉️ Lời nhắn kết bạn (mỗi dòng 1 lời, chọn ngẫu nhiên)</label>
                  <textarea className='textarea' rows={4} value={friendMessages.join('\n')} onChange={(e) => setFriendMessages(e.target.value.split('\n'))} style={{ width: '100%' }}
                    placeholder={'Xin chào, mình muốn kết bạn!\nMình thấy mình có nhiều sở thích chung\nHello, let\'s be friends!'} />
                </div>
                <button className='btn btn-sm btn-primary' onClick={() => void saveConfig()}>💾 Lưu</button>
              </div>
            )}

            {/* Tab: Page */}
            {tab === 'pages' && (
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>👍 Link trang Facebook cần like (mỗi dòng 1 link)</label>
                <textarea className='textarea' rows={8} value={pageLinks.join('\n')} onChange={(e) => setPageLinks(e.target.value.split('\n'))} style={{ width: '100%' }}
                  placeholder={'https://www.facebook.com/cocacola\nhttps://www.facebook.com/foody.vn'} />
                <button className='btn btn-sm btn-primary' style={{ marginTop: 6 }} onClick={() => void saveConfig()}>💾 Lưu</button>
              </div>
            )}
          </div>
        </div>

        {/* ===== PHẢI: Panel thêm hành động ===== */}
        <div style={{ width: 260, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {/* Thêm hành động */}
          <div className='card' style={{ padding: 12 }}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Plus size={14} /> Thêm thao tác
            </div>
            {GROUPS.map((group) => (
              <div key={group} style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--accent)', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6, paddingBottom: 4, borderBottom: '1px solid var(--border)' }}>{group}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {actionByGroup[group]?.map((a) => (
                    <button key={a.name}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 8,
                        padding: '6px 10px', background: 'transparent', border: 'none',
                        borderRadius: 6, cursor: 'pointer', fontSize: 13, textAlign: 'left',
                        color: 'var(--text)', transition: 'all 0.15s'
                      }}
                      onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(99,102,241,0.12)' }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
                      title={`Thêm ${a.label}`}
                      onClick={() => setScript([...script, makeItem(a.name)])}
                    >
                      <span style={{ fontSize: 15, width: 22, textAlign: 'center' }}>{a.emoji}</span>
                      <span style={{ fontWeight: 500 }}>{a.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Cài đặt chung */}
          <div className='card' style={{ padding: 12 }}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Settings size={14} /> Cài đặt
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer', padding: '6px 8px', background: 'rgba(255,255,255,0.04)', borderRadius: 6, border: '1px solid var(--border)' }}>
              <input type='checkbox' checked={clearBrowserData} onChange={(e) => setClearBrowserData(e.target.checked)} />
              <div>
                <div>🧹 Xóa dữ liệu browser</div>
                <div style={{ fontSize: 10, color: 'var(--text-faint)' }}>Trước mỗi session mới</div>
              </div>
            </label>
            <button className='btn btn-sm btn-primary' style={{ marginTop: 8, width: '100%' }} onClick={() => void saveConfig()}>
              💾 Lưu cài đặt
            </button>
          </div>

          {/* Tóm tắt */}
          <div className='card' style={{ padding: 12, background: 'rgba(99,102,241,0.08)' }}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>📊 Tóm tắt</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              {[
                { label: 'Chế độ', value: `${effectiveConfig.icon} ${effectiveMode}`, color: autoMode ? 'var(--green)' : 'var(--accent)' },
                { label: 'Thao tác', value: `${script.filter((s) => s.enabled).length}/${script.length}`, color: '#3b82f6' },
                { label: 'Tài khoản', value: `${selected.size}/${accounts.length}`, color: '#10b981' },
                { label: 'Delay', value: `×${effectiveConfig.delayMultiplier}`, color: '#f59e0b' },
                { label: 'Lặp', value: `×${effectiveConfig.repeatMultiplier}`, color: '#8b5cf6' },
                { label: 'Nghỉ', value: `×${effectiveConfig.breakMultiplier}`, color: '#ec4899' },
                { label: 'Bình luận', value: `${commentPool.filter((s) => s.trim()).length} câu`, color: '#06b6d4' },
                { label: 'Từ khóa KB', value: `${friendKeywords.filter((s) => s.trim()).length} từ`, color: '#06b6d4' }
              ].map((s) => (
                <div key={s.label} style={{ fontSize: 11, padding: '4px 6px', background: 'rgba(255,255,255,0.04)', borderRadius: 4, border: '1px solid var(--border)' }}>
                  <div style={{ color: 'var(--text-faint)', fontSize: 10 }}>{s.label}</div>
                  <div style={{ fontWeight: 600, color: s.color }}>{s.value}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Running indicator */}
      {running && (
        <div className='card' style={{ marginTop: 12, border: '1px solid var(--accent)', background: 'rgba(99,102,241,0.1)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <RotateCcw size={18} className='spin' />
            <div>
              <b style={{ fontSize: 13 }}>🟢 Session đang chạy — {selected.size} acc</b>
              <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>Xem chi tiết trong tab <b>Nhật ký</b>. Bấm Dừng để dừng tất cả.</div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

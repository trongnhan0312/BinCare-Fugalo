import { Fragment, useMemo, useState } from 'react'
import { Play, Plus, Square, X, Folder, FolderOpen, RotateCcw, Settings, Save, Trash2, Copy, Edit2, Check } from 'lucide-react'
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
  delay: number
  repeat: number
  maxDelay?: number
  skipIfDone?: boolean
  randomOrder?: boolean
  customNote?: string
}

let _itemId = 0
function makeItem(actionName: string, delay?: number): ScriptItem {
  const def = ALL_ACTIONS.find((a) => a.name === actionName)
  return {
    id: `si_${++_itemId}_${Date.now()}`,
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

// ---- Kịch bản (Script) ----
interface Script {
  id: string
  name: string
  icon: string
  items: ScriptItem[]
  createdAt: number
}

let _scriptCounter = 0
function createScript(name: string, icon: string = '📋'): Script {
  return {
    id: `script_${++_scriptCounter}_${Date.now()}`,
    name,
    icon,
    items: [],
    createdAt: Date.now()
  }
}

// Kịch bản mẫu
const DEFAULT_SCRIPTS: Script[] = [
  {
    id: 'script_default_1',
    name: 'Đang gõ',
    icon: '⌨️',
    items: [makeItem('feedScroll'), makeItem('like'), makeItem('viewStories'), makeItem('comment')],
    createdAt: Date.now()
  },
  {
    id: 'script_default_2',
    name: 'Kết bạn',
    icon: '👥',
    items: [makeItem('searchFriend'), makeItem('addFriend'), makeItem('acceptFriend')],
    createdAt: Date.now()
  },
  {
    id: 'script_default_3',
    name: 'Ngày 1 - Login',
    icon: '🔑',
    items: [makeItem('feedScroll', 10000), makeItem('visitProfile')],
    createdAt: Date.now()
  },
  {
    id: 'script_default_4',
    name: 'Nhập 2fa',
    icon: '🔐',
    items: [],
    createdAt: Date.now()
  },
  {
    id: 'script_default_5',
    name: 'Ngày 3 - TT shop',
    icon: '🛍️',
    items: [makeItem('editProfile'), makeItem('addStory'), makeItem('postStatus')],
    createdAt: Date.now()
  },
  {
    id: 'script_default_6',
    name: 'addmail',
    icon: '📧',
    items: [],
    createdAt: Date.now()
  },
  {
    id: 'script_default_7',
    name: 'Chickpass',
    icon: '✅',
    items: [],
    createdAt: Date.now()
  },
  {
    id: 'script_default_8',
    name: 'DivPhone',
    icon: '📱',
    items: [],
    createdAt: Date.now()
  },
  {
    id: 'script_default_9',
    name: 'get2fa',
    icon: '🔢',
    items: [],
    createdAt: Date.now()
  },
  {
    id: 'script_default_10',
    name: 'TTPage',
    icon: '📄',
    items: [makeItem('likePage'), makeItem('joinGroup')],
    createdAt: Date.now()
  },
  {
    id: 'script_default_11',
    name: 'CheckPass',
    icon: '🔍',
    items: [],
    createdAt: Date.now()
  },
  {
    id: 'script_default_12',
    name: 'ddPhone',
    icon: '📲',
    items: [],
    createdAt: Date.now()
  },
  {
    id: 'script_default_13',
    name: 'TimTin Nhom Mua Ban',
    icon: '🏷️',
    items: [makeItem('joinGroup'), makeItem('feedScroll')],
    createdAt: Date.now()
  },
  {
    id: 'script_default_14',
    name: 'Nuoi Nick Ngay 1',
    icon: '🌱',
    items: [makeItem('feedScroll', 8000), makeItem('like', 2), makeItem('viewStories'), makeItem('viewNotifications')],
    createdAt: Date.now()
  },
  {
    id: 'script_default_15',
    name: '7 ngay tiep theo',
    icon: '📅',
    items: [makeItem('feedScroll', 5), makeItem('like', 3), makeItem('comment', 2), makeItem('addFriend'), makeItem('joinGroup')],
    createdAt: Date.now()
  },
  {
    id: 'script_default_16',
    name: 'CheckAnhAV',
    icon: '🖼️',
    items: [],
    createdAt: Date.now()
  },
  {
    id: 'script_default_17',
    name: 'LockProfile',
    icon: '🔒',
    items: [],
    createdAt: Date.now()
  },
  {
    id: 'script_default_18',
    name: 'JenThom',
    icon: '🌸',
    items: [makeItem('addStory'), makeItem('postStatus')],
    createdAt: Date.now()
  },
]

type Tab = 'comments' | 'friends' | 'pages'

// ---- Chế độ chạy ----
type RunMode = 'solo' | 'small' | 'mass'
interface RunModeConfig {
  label: string
  desc: string
  delayMultiplier: number
  repeatMultiplier: number
  breakMultiplier: number
  icon: string
}
const RUN_MODES: Record<RunMode, RunModeConfig> = {
  solo: { label: 'Đơn lẻ', desc: '1 acc', delayMultiplier: 1.5, repeatMultiplier: 1.2, breakMultiplier: 1.5, icon: '👤' },
  small: { label: 'Nhóm nhỏ', desc: '2-5 acc', delayMultiplier: 1.0, repeatMultiplier: 1.0, breakMultiplier: 1.0, icon: '👥' },
  mass: { label: 'Nhóm lớn', desc: '5+ acc', delayMultiplier: 0.6, repeatMultiplier: 0.8, breakMultiplier: 0.5, icon: '🚀' }
}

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

  // ---- Kịch bản (Scripts) ----
  const [scripts, setScripts] = useState<Script[]>(DEFAULT_SCRIPTS)
  const [selectedScriptId, setSelectedScriptId] = useState<string>(scripts[0]?.id ?? '')
  const [editingScriptId, setEditingScriptId] = useState<string | null>(null)
  const [editingScriptName, setEditingScriptName] = useState('')

  const selectedScript = scripts.find((s) => s.id === selectedScriptId) ?? scripts[0]
  const scriptItems = selectedScript?.items ?? []

  const updateScript = (scriptId: string, patch: Partial<Script>): void => {
    setScripts((prev) => prev.map((s) => s.id === scriptId ? { ...s, ...patch } : s))
  }

  const updateScriptItems = (scriptId: string, items: ScriptItem[]): void => {
    setScripts((prev) => prev.map((s) => s.id === scriptId ? { ...s, items } : s))
  }

  const addScript = (): void => {
    const newScript = createScript(`Kịch bản ${scripts.length + 1}`)
    setScripts([...scripts, newScript])
    setSelectedScriptId(newScript.id)
  }

  const deleteScript = (scriptId: string): void => {
    if (scripts.length <= 1) { notify('warn', 'Phải có ít nhất 1 kịch bản'); return }
    setScripts((prev) => prev.filter((s) => s.id !== scriptId))
    if (selectedScriptId === scriptId) setSelectedScriptId(scripts[0]?.id ?? '')
  }

  const duplicateScript = (scriptId: string): void => {
    const src = scripts.find((s) => s.id === scriptId)
    if (!src) return
    const dup = createScript(`${src.name} (Bản sao)`, src.icon)
    dup.items = src.items.map((item) => ({ ...item, id: `si_${++_itemId}_${Date.now()}` }))
    setScripts([...scripts, dup])
    setSelectedScriptId(dup.id)
  }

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

  // ---- Chế độ chạy ----
  const [runMode, setRunMode] = useState<RunMode>('small')
  const [autoMode, setAutoMode] = useState(true)
  const selectedCount = selected.size
  const effectiveMode = autoMode ? autoDetectMode(selectedCount) : runMode
  const effectiveConfig = RUN_MODES[effectiveMode]

  // ---- Script items ----
  const [settingsOpen, setSettingsOpen] = useState<string | null>(null)
  const moveItem = (from: number, to: number): void => {
    if (!selectedScript) return
    const items = [...scriptItems]
    const [item] = items.splice(from, 1)
    items.splice(to, 0, item)
    updateScriptItems(selectedScript.id, items)
  }
  const updateItem = (idx: number, patch: Partial<ScriptItem>): void => {
    if (!selectedScript) return
    const items = [...scriptItems]
    items[idx] = { ...items[idx], ...patch }
    updateScriptItems(selectedScript.id, items)
  }
  const addItem = (actionName: string): void => {
    if (!selectedScript) return
    updateScriptItems(selectedScript.id, [...scriptItems, makeItem(actionName)])
  }
  const removeItem = (idx: number): void => {
    if (!selectedScript) return
    updateScriptItems(selectedScript.id, scriptItems.filter((_, i) => i !== idx))
  }

  // ---- Config tabs ----
  const [tab, setTab] = useState<Tab>('comments')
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

  const buildWeights = (): Record<string, number> => {
    const counts: Record<string, number> = {}
    scriptItems.filter((s) => s.enabled).forEach((s) => {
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
    if (scriptItems.filter((s) => s.enabled).length === 0) { notify('warn', 'Chưa có thao tác nào được bật'); return }
    try { await saveConfig() } catch { /* ignore */ }
    const weights = buildWeights()
    if (Object.keys(weights).length === 0) { notify('warn', 'Không có hành động nào được chọn'); return }
    notify('info', `${effectiveConfig.icon} Bắt đầu: ${selectedScript?.name} — ${Object.keys(weights).length} hành động × ${effectiveConfig.repeatMultiplier} lặp cho ${selected.size} acc`)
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

  const actionByGroup = useMemo(() => {
    const map: Record<string, ActionDef[]> = {}
    ALL_ACTIONS.forEach((a) => { (map[a.group] ??= []).push(a) })
    return map
  }, [])

  return (
    <div className='page'>
      <PageHeader
        title='Quản lý kịch bản'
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

      <div style={{ display: 'flex', gap: 12, height: 'calc(100vh - 140px)' }}>
        {/* ===== TRÁI: Danh sách kịch bản ===== */}
        <div style={{ width: 200, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {/* Header */}
          <div className='card' style={{ padding: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <b style={{ fontSize: 12 }}>📋 Danh sách kịch bản</b>
              <button className='btn btn-sm' style={{ padding: '2px 6px' }} onClick={addScript} title='Tạo kịch bản mới'>
                <Plus size={12} />
              </button>
            </div>
          </div>

          {/* Danh sách scripts */}
          <div className='card' style={{ flex: 1, overflow: 'auto', padding: 4 }}>
            {scripts.map((script) => (
              <div
                key={script.id}
                style={{
                  display: 'flex', alignItems: 'center', gap: 6,
                  padding: '8px 10px', cursor: 'pointer',
                  background: selectedScriptId === script.id ? 'rgba(99,102,241,0.15)' : 'transparent',
                  borderLeft: selectedScriptId === script.id ? '3px solid var(--accent)' : '3px solid transparent',
                  borderRadius: 4, transition: 'all 0.15s'
                }}
                onClick={() => setSelectedScriptId(script.id)}
              >
                <span style={{ fontSize: 14 }}>{script.icon}</span>
                {editingScriptId === script.id ? (
                  <input
                    type='text'
                    value={editingScriptName}
                    autoFocus
                    style={{ flex: 1, fontSize: 12, padding: '2px 4px', background: 'var(--bg)', border: '1px solid var(--accent)', borderRadius: 3, color: 'var(--text)' }}
                    onChange={(e) => setEditingScriptName(e.target.value)}
                    onBlur={() => {
                      if (editingScriptName.trim()) {
                        updateScript(script.id, { name: editingScriptName.trim() })
                      }
                      setEditingScriptId(null)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        if (editingScriptName.trim()) updateScript(script.id, { name: editingScriptName.trim() })
                        setEditingScriptId(null)
                      }
                      if (e.key === 'Escape') setEditingScriptId(null)
                    }}
                  />
                ) : (
                  <span style={{ flex: 1, fontSize: 12, fontWeight: selectedScriptId === script.id ? 600 : 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {script.name}
                  </span>
                )}
                <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>{script.items.length}</span>
                {selectedScriptId === script.id && (
                  <div style={{ display: 'flex', gap: 2 }}>
                    <button
                      style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, color: 'var(--text-faint)', fontSize: 10 }}
                      onClick={(e) => { e.stopPropagation(); setEditingScriptId(script.id); setEditingScriptName(script.name) }}
                      title='Đổi tên'
                    >✏️</button>
                    <button
                      style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, color: 'var(--text-faint)', fontSize: 10 }}
                      onClick={(e) => { e.stopPropagation(); duplicateScript(script.id) }}
                      title='Nhân bản'
                    >📋</button>
                    <button
                      style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, color: 'var(--text-faint)', fontSize: 10 }}
                      onClick={(e) => { e.stopPropagation(); deleteScript(script.id) }}
                      title='Xóa'
                    >🗑️</button>
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Chọn tài khoản */}
          <div className='card' style={{ padding: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <b style={{ fontSize: 11 }}>👤 Chọn tài khoản ({selected.size}/{accounts.length})</b>
              <div style={{ display: 'flex', gap: 2 }}>
                <button className='btn btn-sm' style={{ fontSize: 10, padding: '1px 4px' }} onClick={selectAll}>Tất cả</button>
                <button className='btn btn-sm' style={{ fontSize: 10, padding: '1px 4px' }} onClick={deselectAll}>Bỏ</button>
              </div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3, marginBottom: 6 }}>
              {(() => {
                const ungrouped = accounts.filter((a) => !a.folderId).length
                return ungrouped > 0 ? (
                  <div key='none' style={{ display: 'inline-flex', gap: 2 }}>
                    <button className='btn btn-sm' style={{ fontSize: 9, padding: '1px 4px' }} onClick={() => selectByFolder(null)}>
                      <Folder size={9} /> ({ungrouped})
                    </button>
                    <button className='btn btn-sm' style={{ fontSize: 8, padding: '1px 2px', opacity: 0.6 }} onClick={() => deselectByFolder(null)}>✕</button>
                  </div>
                ) : null
              })()}
              {folders.map((f) => {
                const c = accounts.filter((a) => a.folderId === f.id).length
                return c > 0 ? (
                  <div key={f.id} style={{ display: 'inline-flex', gap: 2 }}>
                    <button className='btn btn-sm' style={{ fontSize: 9, padding: '1px 4px' }} onClick={() => selectByFolder(f.id)}>
                      <FolderOpen size={9} /> {f.name} ({c})
                    </button>
                    <button className='btn btn-sm' style={{ fontSize: 8, padding: '1px 2px', opacity: 0.6 }} onClick={() => deselectByFolder(f.id)}>✕</button>
                  </div>
                ) : null
              })}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3, maxHeight: 60, overflow: 'auto' }}>
              {accounts.map((acc) => (
                <button key={acc.id} className={`btn btn-sm ${selected.has(acc.id) ? 'btn-primary' : ''}`} onClick={() => toggleSelect(acc.id)} style={{ fontSize: 10, padding: '2px 6px' }}>
                  {acc.name || acc.uid || acc.id.slice(0, 6)}
                </button>
              ))}
              {accounts.length === 0 && <span className='muted' style={{ fontSize: 11 }}>Chưa có tài khoản</span>}
            </div>
          </div>
        </div>

        {/* ===== GIỮA: Danh sách thao tác ===== */}
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {/* Header */}
          <div className='card' style={{ padding: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 16 }}>{selectedScript?.icon}</span>
                <b style={{ fontSize: 13 }}>{selectedScript?.name}</b>
                <span style={{ fontSize: 11, color: 'var(--text-faint)' }}>({scriptItems.length} thao tác)</span>
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <button className='btn btn-sm btn-primary' onClick={() => {
                  // Scroll to action library
                  const el = document.querySelector('[data-action-library]')
                  el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                }}>
                  <Plus size={12} /> Thêm thao tác
                </button>
                <button className='btn btn-sm' onClick={() => {
                  const enabled = scriptItems.filter((s) => s.enabled).length
                  const items = scriptItems.map((s) => ({ ...s, enabled: enabled < scriptItems.length }))
                  if (selectedScript) updateScriptItems(selectedScript.id, items)
                }}>
                  {scriptItems.every((s) => s.enabled) ? 'Bỏ chọn' : 'Chọn tất cả'}
                </button>
              </div>
            </div>
          </div>

          {/* Danh sách thao tác */}
          <div className='card' style={{ flex: 1, overflow: 'auto', padding: 0 }}>
            {scriptItems.map((item, idx) => {
              const def = ALL_ACTIONS.find((a) => a.name === item.actionName)
              const isLast = idx === scriptItems.length - 1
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
                      onChange={(e) => updateItem(idx, { enabled: e.target.checked })}
                    />

                    {/* Tên hành động */}
                    <span style={{ fontSize: 13, fontWeight: 500, flex: 1, color: 'var(--text)' }}>
                      {def?.emoji} {def?.label ?? item.actionName}
                    </span>

                    {/* Badge: Lặp + Delay */}
                    <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, background: 'rgba(6,182,212,0.1)', border: '1px solid rgba(6,182,212,0.3)', borderRadius: 8, padding: '4px 8px' }}>
                        <span style={{ fontSize: 11 }}>🔄</span>
                        <input type='number' min={1} max={999} value={item.repeat}
                          style={{ width: 36, minWidth: 36, fontSize: 13, fontWeight: 700, padding: '2px 4px', background: 'transparent', border: 'none', color: 'var(--cyan)', textAlign: 'center', outline: 'none' }}
                          onChange={(e) => updateItem(idx, { repeat: Math.max(1, Number(e.target.value) || 1) })}
                        />
                        <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>lần</span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, background: 'rgba(245,158,11,0.1)', border: '1px solid rgba(245,158,11,0.3)', borderRadius: 8, padding: '4px 8px' }}>
                        <span style={{ fontSize: 11 }}>⏱️</span>
                        <input type='number' min={0} step={500} value={item.delay}
                          style={{ width: 52, minWidth: 52, fontSize: 13, fontWeight: 700, padding: '2px 4px', background: 'transparent', border: 'none', color: 'var(--amber)', textAlign: 'center', outline: 'none' }}
                          onChange={(e) => updateItem(idx, { delay: Math.max(0, Number(e.target.value) || 0) })}
                        />
                        <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>ms</span>
                      </div>
                    </div>

                    {/* Nút cài đặt + xóa */}
                    <div style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
                      <button style={{
                        background: settingsOpen === item.id ? 'rgba(99,102,241,0.15)' : 'none',
                        border: settingsOpen === item.id ? '1px solid var(--accent)' : '1px solid transparent',
                        cursor: 'pointer', padding: '3px 5px', color: settingsOpen === item.id ? 'var(--accent)' : 'var(--text-faint)',
                        fontSize: 12, borderRadius: 4
                      }}
                        title='Cài đặt chi tiết'
                        onClick={() => setSettingsOpen(settingsOpen === item.id ? null : item.id)}
                      >⚙️</button>
                      <button style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4, color: 'var(--text-faint)', fontSize: 12 }}
                        title='Xóa'
                        onClick={() => removeItem(idx)}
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
                      <div>
                        <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>⏱️ Delay (random range)</label>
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
                      </div>
                      <div>
                        <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>🔄 Số lần lặp</label>
                        <input type='number' min={1} max={999} value={item.repeat}
                          style={{ width: 50, fontSize: 12, padding: '3px 6px', background: 'var(--bg)', border: '1px solid var(--border-strong)', borderRadius: 4, color: 'var(--cyan)', textAlign: 'center' }}
                          onChange={(e) => updateItem(idx, { repeat: Math.max(1, Number(e.target.value) || 1) })}
                        />
                      </div>
                      <div>
                        <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>🔧 Tùy chọn</label>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: 'pointer', color: 'var(--text-dim)' }}>
                            <input type='checkbox' checked={item.skipIfDone ?? false} onChange={(e) => updateItem(idx, { skipIfDone: e.target.checked })} />
                            Bỏ qua nếu đã chạy
                          </label>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: 'pointer', color: 'var(--text-dim)' }}>
                            <input type='checkbox' checked={item.randomOrder ?? false} onChange={(e) => updateItem(idx, { randomOrder: e.target.checked })} />
                            Chạy ngẫu nhiên
                          </label>
                        </div>
                      </div>
                      <div style={{ flex: 1, minWidth: 150 }}>
                        <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>📝 Ghi chú</label>
                        <input type='text' value={item.customNote ?? ''} placeholder='Ghi chú...'
                          style={{ width: '100%', fontSize: 11, padding: '4px 8px', background: 'var(--bg)', border: '1px solid var(--border-strong)', borderRadius: 4, color: 'var(--text)' }}
                          onChange={(e) => updateItem(idx, { customNote: e.target.value })}
                        />
                      </div>
                    </div>
                  )}
                </Fragment>
              )
            })}
            {scriptItems.length === 0 && (
              <div style={{ textAlign: 'center', padding: 32, color: 'var(--text-faint)' }}>
                <div style={{ fontSize: 32, marginBottom: 8 }}>📋</div>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)', marginBottom: 4 }}>Kịch bản trống</div>
                <div style={{ fontSize: 12, color: 'var(--text-dim)', marginBottom: 12 }}>Thêm thao tác từ thư viện bên phải</div>
                <button className='btn btn-primary' onClick={() => {
                  // Focus vào panel hành động
                  const el = document.querySelector('[data-action-library]')
                  el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                }}>
                  <Plus size={14} /> Thêm thao tác ngay
                </button>
              </div>
            )}
          </div>

          {/* Chế độ chạy */}
          <div className='card' style={{ padding: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>⚡ Chế độ:</span>
              {(Object.entries(RUN_MODES) as [RunMode, RunModeConfig][]).map(([key, cfg]) => (
                <button key={key}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 4,
                    padding: '4px 10px', borderRadius: 6, cursor: 'pointer',
                    fontSize: 11, fontWeight: 500,
                    background: effectiveMode === key ? 'rgba(99,102,241,0.15)' : 'rgba(255,255,255,0.03)',
                    border: `1px solid ${effectiveMode === key ? 'var(--accent)' : 'var(--border)'}`,
                    color: effectiveMode === key ? 'var(--text)' : 'var(--text-dim)'
                  }}
                  onClick={() => { setRunMode(key); setAutoMode(false) }}
                >{cfg.icon} {cfg.label}</button>
              ))}
              <button
                style={{
                  padding: '4px 8px', borderRadius: 6, cursor: 'pointer',
                  fontSize: 10, fontWeight: 500,
                  background: autoMode ? 'rgba(34,197,94,0.15)' : 'rgba(255,255,255,0.03)',
                  border: `1px solid ${autoMode ? 'var(--green)' : 'var(--border)'}`,
                  color: autoMode ? 'var(--green)' : 'var(--text-dim)'
                }}
                onClick={() => setAutoMode(!autoMode)}
              >{autoMode ? '🤖 Auto' : '✋ Manual'}</button>
            </div>
          </div>
        </div>

        {/* ===== PHẢI: Thư viện hành động + Config ===== */}
        <div style={{ width: 280, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {/* Tabs */}
          <div className='card' style={{ padding: 0 }}>
            <div style={{ display: 'flex', gap: 0, borderBottom: '1px solid var(--border)' }}>
              {([
                { key: 'actions' as string, label: '➕ Hành động' },
                { key: 'comments' as Tab, label: '💬' },
                { key: 'friends' as Tab, label: '👥' },
                { key: 'pages' as Tab, label: '👍' }
              ]).map((t) => (
                <button key={t.key}
                  style={{
                    flex: 1, padding: '8px 4px', fontSize: 11, fontWeight: 500,
                    background: tab === t.key || (t.key === 'actions' && !['comments', 'friends', 'pages'].includes(tab)) ? 'rgba(99,102,241,0.1)' : 'transparent',
                    border: 'none', borderBottom: (tab === t.key || (t.key === 'actions' && !['comments', 'friends', 'pages'].includes(tab))) ? '2px solid var(--accent)' : '2px solid transparent',
                    cursor: 'pointer', color: 'var(--text)'
                  }}
                  onClick={() => setTab(t.key === 'actions' ? 'comments' : t.key as Tab)}
                >{t.label}</button>
              ))}
            </div>
          </div>

          {/* Thư viện hành động */}
          {!['comments', 'friends', 'pages'].includes(tab) ? (
            <div data-action-library className='card' style={{ flex: 1, overflow: 'auto', padding: 8 }}>
              {GROUPS.map((group) => (
                <div key={group} style={{ marginBottom: 12 }}>
                  <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--accent)', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6, paddingBottom: 4, borderBottom: '1px solid var(--border)' }}>{group}</div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                    {actionByGroup[group]?.map((a) => (
                      <button key={a.name}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 6,
                          padding: '6px 8px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)',
                          borderRadius: 6, cursor: 'pointer', fontSize: 11, textAlign: 'left',
                          color: 'var(--text)', transition: 'all 0.15s'
                        }}
                        onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(99,102,241,0.15)'; e.currentTarget.style.borderColor = 'var(--accent)' }}
                        onMouseLeave={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.03)'; e.currentTarget.style.borderColor = 'var(--border)' }}
                        onClick={() => addItem(a.name)}
                        title={`Thêm ${a.label}`}
                      >
                        <span style={{ fontSize: 14 }}>{a.emoji}</span>
                        <span style={{ fontWeight: 500 }}>{a.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className='card' style={{ flex: 1, overflow: 'auto', padding: 12 }}>
              {tab === 'comments' && (
                <div>
                  <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>💬 Bình luận mẫu</label>
                  <div style={{ fontSize: 10, color: 'var(--text-faint)', marginBottom: 6 }}>Mỗi dòng 1 câu</div>
                  <textarea className='textarea' rows={10} value={commentPool.join('\n')} onChange={(e) => setCommentPool(e.target.value.split('\n'))}
                    placeholder={'Bài viết rất hay!\nThông tin hữu ích quá\nChúc bạn ngày tốt lành!'} />
                  <button className='btn btn-sm btn-primary' style={{ marginTop: 6, width: '100%' }} onClick={() => void saveConfig()}>💾 Lưu</button>
                </div>
              )}
              {tab === 'friends' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div>
                    <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>🔍 Từ khóa tìm bạn</label>
                    <div style={{ fontSize: 10, color: 'var(--text-faint)', marginBottom: 6 }}>Mỗi dòng 1 từ</div>
                    <textarea className='textarea' rows={5} value={friendKeywords.join('\n')} onChange={(e) => setFriendKeywords(e.target.value.split('\n'))}
                      placeholder={'Hà Nội\n25 tuổi\ndại học\nIT developer'} />
                  </div>
                  <div>
                    <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>✉️ Lời nhắn kết bạn</label>
                    <div style={{ fontSize: 10, color: 'var(--text-faint)', marginBottom: 6 }}>Mỗi dòng 1 lời, chọn ngẫu nhiên</div>
                    <textarea className='textarea' rows={4} value={friendMessages.join('\n')} onChange={(e) => setFriendMessages(e.target.value.split('\n'))}
                      placeholder={'Xin chào, mình muốn kết bạn!\nMình thấy mình có nhiều sở thích chung'} />
                  </div>
                  <button className='btn btn-sm btn-primary' onClick={() => void saveConfig()}>💾 Lưu</button>
                </div>
              )}
              {tab === 'pages' && (
                <div>
                  <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>👍 Link trang cần like</label>
                  <div style={{ fontSize: 10, color: 'var(--text-faint)', marginBottom: 6 }}>Mỗi dòng 1 link</div>
                  <textarea className='textarea' rows={10} value={pageLinks.join('\n')} onChange={(e) => setPageLinks(e.target.value.split('\n'))}
                    placeholder={'https://www.facebook.com/cocacola\nhttps://www.facebook.com/foody.vn'} />
                  <button className='btn btn-sm btn-primary' style={{ marginTop: 6, width: '100%' }} onClick={() => void saveConfig()}>💾 Lưu</button>
                </div>
              )}
            </div>
          )}

          {/* Cài đặt */}
          <div className='card' style={{ padding: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
              <Settings size={12} />
              <b style={{ fontSize: 11 }}>Cài đặt</b>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, cursor: 'pointer', padding: '6px 8px', background: 'rgba(255,255,255,0.04)', borderRadius: 6, border: '1px solid var(--border)' }}>
              <input type='checkbox' checked={clearBrowserData} onChange={(e) => setClearBrowserData(e.target.checked)} />
              <div>
                <div>🧹 Xóa lịch sử tự động</div>
                <div style={{ fontSize: 9, color: 'var(--text-faint)' }}>Xóa cookies/cache trước mỗi session</div>
              </div>
            </label>
          </div>

          {/* Tóm tắt */}
          <div className='card' style={{ padding: 10, background: 'rgba(99,102,241,0.08)' }}>
            <b style={{ fontSize: 11 }}>📊 Tóm tắt</b>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, marginTop: 6 }}>
              {[
                { label: 'Kịch bản', value: selectedScript?.name ?? '-', color: 'var(--accent)' },
                { label: 'Thao tác', value: `${scriptItems.filter((s) => s.enabled).length}/${scriptItems.length}`, color: '#3b82f6' },
                { label: 'Tài khoản', value: `${selected.size}/${accounts.length}`, color: '#10b981' },
                { label: 'Chế độ', value: `${effectiveConfig.icon} ${effectiveMode}`, color: autoMode ? 'var(--green)' : 'var(--accent)' }
              ].map((s) => (
                <div key={s.label} style={{ fontSize: 10, padding: '3px 5px', background: 'rgba(255,255,255,0.04)', borderRadius: 4, border: '1px solid var(--border)' }}>
                  <div style={{ color: 'var(--text-faint)', fontSize: 9 }}>{s.label}</div>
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
              <b style={{ fontSize: 13 }}>🟢 Session đang chạy — {selectedScript?.name}</b>
              <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>{selected.size} acc × {scriptItems.filter((s) => s.enabled).length} thao tác. Xem Nhật ký để theo dõi.</div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

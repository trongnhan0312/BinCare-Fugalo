import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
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
  // 1. Tương tác Profile
  { name: 'feedScroll', label: 'Lướt Newsfeed', emoji: '📰', group: '1. Tương tác Profile', defaultDelay: 5000 },
  { name: 'viewNotifications', label: 'Đọc thông báo', emoji: '🔔', group: '1. Tương tác Profile', defaultDelay: 3000 },
  { name: 'viewStories', label: 'Xem Story', emoji: '👁️', group: '1. Tương tác Profile', defaultDelay: 3000 },
  { name: 'watchVideo', label: 'Xem Watch', emoji: '🎬', group: '1. Tương tác Profile', defaultDelay: 5000 },
  { name: 'postStatus', label: 'Đăng bài cá nhân', emoji: '📝', group: '1. Tương tác Profile', defaultDelay: 8000 },
  { name: 'editProfile', label: 'Đổi thông tin Profile', emoji: '✏️', group: '1. Tương tác Profile', defaultDelay: 5000 },
  // 2. Tương tác Bạn bè & Messenger
  { name: 'like', label: 'Like bài viết', emoji: '❤️', group: '2. Bạn bè & Messenger', defaultDelay: 3000 },
  { name: 'comment', label: 'Bình luận', emoji: '💬', group: '2. Bạn bè & Messenger', defaultDelay: 5000 },
  { name: 'sharePost', label: 'Chia sẻ bài viết', emoji: '🔄', group: '2. Bạn bè & Messenger', defaultDelay: 4000 },
  { name: 'addFriend', label: 'Kết bạn gợi ý', emoji: '👥', group: '2. Bạn bè & Messenger', defaultDelay: 4000 },
  { name: 'searchFriend', label: 'Kết bạn theo từ khóa', emoji: '🔍', group: '2. Bạn bè & Messenger', defaultDelay: 5000 },
  { name: 'acceptFriend', label: 'Xác nhận kết bạn', emoji: '🤝', group: '2. Bạn bè & Messenger', defaultDelay: 3000 },
  { name: 'unfriend', label: 'Hủy kết bạn', emoji: '🚫', group: '2. Bạn bè & Messenger', defaultDelay: 4000 },
  { name: 'sendMessenger', label: 'Nhắn tin Messenger', emoji: '✉️', group: '2. Bạn bè & Messenger', defaultDelay: 5000 },
  // 3. Hội nhóm
  { name: 'joinGroup', label: 'Tham gia nhóm', emoji: '🏘️', group: '3. Hội nhóm', defaultDelay: 4000 },
  { name: 'browseGroup', label: 'Lướt & Tương tác nhóm', emoji: '📋', group: '3. Hội nhóm', defaultDelay: 5000 },
  { name: 'postInGroup', label: 'Đăng bài vào nhóm', emoji: '📮', group: '3. Hội nhóm', defaultDelay: 8000 },
  // 4. Fanpage
  { name: 'likePage', label: 'Like/Follow Page', emoji: '👍', group: '4. Fanpage', defaultDelay: 3000 },
  { name: 'ratePage', label: 'Lướt & Đánh giá Page', emoji: '⭐', group: '4. Fanpage', defaultDelay: 5000 },
  { name: 'messagePage', label: 'Nhắn tin Page', emoji: '💬', group: '4. Fanpage', defaultDelay: 4000 },
  // 5. Marketplace (Facebook)
  { name: 'browseMarketplace', label: 'Marketplace', emoji: '🛒', group: '5. Marketplace', defaultDelay: 5000 },
  { name: 'addStory', label: 'Đăng Story', emoji: '📖', group: '1. Tương tác Profile', defaultDelay: 5000 },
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
  /** Delay tối thiểu giữa mỗi thao tác (ms) — mặc định 15s */
  scriptDelayMin: number
  /** Delay tối đa giữa mỗi thao tác (ms) — mặc định 60s */
  scriptDelayMax: number
}

let _scriptCounter = 0
function createScript(name: string, icon: string = '📋'): Script {
  return {
    id: `script_${++_scriptCounter}_${Date.now()}`,
    name,
    icon,
    items: [],
    createdAt: Date.now(),
    scriptDelayMin: 15000,
    scriptDelayMax: 60000
  }
}

// Helper: tạo script mẫu với scriptDelayMin/Max mặc định
function ds(id: string, name: string, icon: string, items: ScriptItem[], delayMin = 15000, delayMax = 60000): Script {
  return { id, name, icon, items, createdAt: Date.now(), scriptDelayMin: delayMin, scriptDelayMax: delayMax }
}

// Kịch bản mẫu — Nuôi nick chuyên nghiệp
const DEFAULT_SCRIPTS: Script[] = [
  // ===== KỊCH BẢN NUÔI NICK THEO NGÀY =====
  ds('script_default_1', 'Ngày 1 - Login & Làm quen', '🔑', [
    { ...makeItem('feedScroll', 10000), repeat: 2 },
    { ...makeItem('viewNotifications', 3000), repeat: 1 },
    { ...makeItem('viewStories', 4000), repeat: 1 },
  ], 20000, 90000),
  ds('script_default_2', 'Ngày 2 - Tương tác nhẹ', '🌱', [
    { ...makeItem('feedScroll', 8000), repeat: 3 },
    { ...makeItem('like', 4000), repeat: 2 },
    { ...makeItem('viewStories', 4000), repeat: 1 },
    { ...makeItem('viewNotifications', 3000), repeat: 1 },
    { ...makeItem('watchVideo', 5000), repeat: 1 },
  ], 18000, 80000),
  ds('script_default_3', 'Ngày 3 - Bình luận & Story', '💬', [
    { ...makeItem('feedScroll', 7000), repeat: 3 },
    { ...makeItem('like', 4000), repeat: 3 },
    { ...makeItem('comment', 5000), repeat: 2 },
    { ...makeItem('viewStories', 4000), repeat: 1 },
    { ...makeItem('addStory', 5000), repeat: 1 },
  ], 15000, 70000),
  ds('script_default_4', 'Ngày 4 - Kết bạn & Nhóm', '👥', [
    { ...makeItem('feedScroll', 6000), repeat: 2 },
    { ...makeItem('like', 4000), repeat: 2 },
    { ...makeItem('comment', 5000), repeat: 2 },
    { ...makeItem('addFriend', 4000), repeat: 1 },
    { ...makeItem('acceptFriend', 3000), repeat: 1 },
    { ...makeItem('joinGroup', 4000), repeat: 1 },
  ], 15000, 65000),
  ds('script_default_5', 'Ngày 5 - Đăng bài & Tương tác nhóm', '📝', [
    { ...makeItem('feedScroll', 6000), repeat: 2 },
    { ...makeItem('like', 4000), repeat: 3 },
    { ...makeItem('comment', 5000), repeat: 3 },
    { ...makeItem('postStatus', 8000), repeat: 1 },
    { ...makeItem('browseGroup', 5000), repeat: 1 },
    { ...makeItem('addStory', 5000), repeat: 1 },
  ], 12000, 60000),
  ds('script_default_6', 'Ngày 6 - Hoạt động mạnh', '🔥', [
    { ...makeItem('feedScroll', 5000), repeat: 3 },
    { ...makeItem('like', 4000), repeat: 4 },
    { ...makeItem('comment', 5000), repeat: 3 },
    { ...makeItem('sharePost', 4000), repeat: 1 },
    { ...makeItem('addFriend', 4000), repeat: 2 },
    { ...makeItem('sendMessenger', 5000), repeat: 1 },
    { ...makeItem('browseGroup', 5000), repeat: 1 },
    { ...makeItem('postStatus', 8000), repeat: 1 },
  ], 10000, 50000),
  ds('script_default_7', 'Ngày 7 - Duy trì & ổn định', '📅', [
    { ...makeItem('feedScroll', 5000), repeat: 4 },
    { ...makeItem('like', 4000), repeat: 3 },
    { ...makeItem('comment', 5000), repeat: 3 },
    { ...makeItem('viewStories', 4000), repeat: 2 },
    { ...makeItem('watchVideo', 5000), repeat: 2 },
    { ...makeItem('addFriend', 4000), repeat: 1 },
    { ...makeItem('joinGroup', 4000), repeat: 1 },
    { ...makeItem('postStatus', 8000), repeat: 1 },
    { ...makeItem('addStory', 5000), repeat: 1 },
  ], 10000, 55000),
  // ===== KỊCH BẢN CHUYÊN SÂU =====
  ds('script_default_10', 'Nuôi Nick Toàn Diện', '🌟', [
    { ...makeItem('feedScroll', 5000), repeat: 3 },
    { ...makeItem('like', 4000), repeat: 3 },
    { ...makeItem('comment', 5000), repeat: 2 },
    { ...makeItem('viewStories', 4000), repeat: 2 },
    { ...makeItem('watchVideo', 5000), repeat: 1 },
    { ...makeItem('addFriend', 4000), repeat: 1 },
    { ...makeItem('acceptFriend', 3000), repeat: 1 },
    { ...makeItem('sendMessenger', 5000), repeat: 1 },
    { ...makeItem('joinGroup', 4000), repeat: 1 },
    { ...makeItem('browseGroup', 5000), repeat: 1 },
    { ...makeItem('postStatus', 8000), repeat: 1 },
    { ...makeItem('addStory', 5000), repeat: 1 },
    { ...makeItem('likePage', 3000), repeat: 1 },
    { ...makeItem('viewNotifications', 3000), repeat: 1 },
  ], 8000, 45000),
  ds('script_default_13', 'Kết bạn & Nhóm', '👥', [
    { ...makeItem('feedScroll', 5000), repeat: 2 },
    { ...makeItem('like', 4000), repeat: 2 },
    { ...makeItem('comment', 5000), repeat: 1 },
    { ...makeItem('addFriend', 4000), repeat: 3 },
    { ...makeItem('acceptFriend', 3000), repeat: 1 },
    { ...makeItem('joinGroup', 4000), repeat: 2 },
    { ...makeItem('browseGroup', 5000), repeat: 1 },
  ], 12000, 55000),
  ds('script_default_14', 'Tạo nội dung', '📝', [
    { ...makeItem('feedScroll', 5000), repeat: 2 },
    { ...makeItem('like', 4000), repeat: 2 },
    { ...makeItem('comment', 5000), repeat: 3 },
    { ...makeItem('postStatus', 8000), repeat: 2 },
    { ...makeItem('addStory', 5000), repeat: 2 },
    { ...makeItem('sharePost', 4000), repeat: 1 },
  ], 12000, 55000),
  ds('script_default_15', 'Xem Video & Marketplace', '🎬', [
    { ...makeItem('feedScroll', 5000), repeat: 3 },
    { ...makeItem('like', 4000), repeat: 2 },
    { ...makeItem('watchVideo', 5000), repeat: 3 },
    { ...makeItem('browseMarketplace', 5000), repeat: 2 },
    { ...makeItem('comment', 5000), repeat: 1 },
    { ...makeItem('viewStories', 4000), repeat: 1 },
  ], 15000, 70000),
  ds('script_default_18', 'Fanpage & Nhóm', '📄', [
    { ...makeItem('feedScroll', 5000), repeat: 2 },
    { ...makeItem('like', 4000), repeat: 1 },
    { ...makeItem('likePage', 3000), repeat: 2 },
    { ...makeItem('ratePage', 5000), repeat: 1 },
    { ...makeItem('messagePage', 4000), repeat: 1 },
    { ...makeItem('joinGroup', 4000), repeat: 2 },
    { ...makeItem('browseGroup', 5000), repeat: 1 },
    { ...makeItem('postInGroup', 8000), repeat: 1 },
  ], 12000, 55000),
  ds('script_default_11', 'Nhắn tin & Messenger', '✉️', [
    { ...makeItem('feedScroll', 5000), repeat: 2 },
    { ...makeItem('like', 4000), repeat: 2 },
    { ...makeItem('comment', 5000), repeat: 2 },
    { ...makeItem('sendMessenger', 5000), repeat: 3 },
    { ...makeItem('sharePost', 4000), repeat: 1 },
  ], 12000, 50000),
  ds('script_default_12', 'Duy trì nick cũ (>2 tuần)', '♻️', [
    { ...makeItem('feedScroll', 4000), repeat: 5 },
    { ...makeItem('like', 3000), repeat: 4 },
    { ...makeItem('comment', 4000), repeat: 3 },
    { ...makeItem('viewStories', 3000), repeat: 2 },
    { ...makeItem('watchVideo', 4000), repeat: 2 },
    { ...makeItem('addFriend', 4000), repeat: 2 },
    { ...makeItem('acceptFriend', 3000), repeat: 1 },
    { ...makeItem('sendMessenger', 5000), repeat: 2 },
    { ...makeItem('browseGroup', 5000), repeat: 2 },
    { ...makeItem('postStatus', 8000), repeat: 1 },
    { ...makeItem('addStory', 5000), repeat: 1 },
  ], 8000, 40000),
]

type Tab = 'comments' | 'friends' | 'pages' | 'groups' | 'external' | 'profile'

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

/** Input样式 chung */
const inpStyle: React.CSSProperties = { width: '100%', padding: '5px 8px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 4, color: 'var(--text)', fontSize: 12 }
const lblStyle: React.CSSProperties = { fontSize: 11, fontWeight: 600, display: 'block', marginBottom: 3 }
const descStyle: React.CSSProperties = { fontSize: 9, color: 'var(--text-faint)', marginBottom: 4 }
const rowStyle: React.CSSProperties = { display: 'flex', gap: 8 }

/** Panel cấu hình chi tiết khi chọn 1 thao tác từ popup */
/** Helpers */
const S = { inp: { width: '100%', padding: '5px 8px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 4, color: 'var(--text)', fontSize: 12 } as React.CSSProperties, lbl: { fontSize: 11, fontWeight: 600, display: 'block', marginBottom: 3 } as React.CSSProperties, desc: { fontSize: 9, color: 'var(--text-faint)', marginBottom: 4 } as React.CSSProperties, row: { display: 'flex', gap: 8 } as React.CSSProperties, rowWrap: { display: 'flex', gap: 8, flexWrap: 'wrap' as const } as React.CSSProperties }

function NumInput({ v, set, min, max, step }: { v: number; set: (n: number) => void; min: number; max: number; step?: number }) {
  return <input type='number' min={min} max={max} step={step ?? 1} value={v}
    onChange={(e) => set(Math.max(min, Math.min(max, parseInt(e.target.value) || min)))}
    style={S.inp} />
}

function TextInput({ value, onChange, rows, placeholder }: { value: string; onChange: (v: string) => void; rows?: number; placeholder?: string }) {
  return <textarea className='textarea' rows={rows ?? 3} style={{ fontSize: 11 }} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
}

function Toggle({ v, set, label }: { v: boolean; set: (b: boolean) => void; label: string }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: 'pointer' }}>
      <input type='checkbox' checked={v} onChange={(e) => set(e.target.checked)} />
      {label}
    </label>
  )
}

/** Panel cấu hình chi tiết khi chọn 1 thao tác từ popup */
function ConfigPanel({ action, onAdd, editMode, initialDelay, initialRepeat }: { action: ActionDef; onAdd: (delay: number, repeat: number) => void; editMode?: boolean; initialDelay?: number; initialRepeat?: number }) {
  const [delay, setDelay] = useState(initialDelay ?? action.defaultDelay)
  const [repeat, setRepeat] = useState(initialRepeat ?? 1)

  // ---- Newsfeed / Like / Story / Watch ----
  const [scrollCount, setScrollCount] = useState(8)
  const [readTime, setReadTime] = useState(8)
  const [likeRate, setLikeRate] = useState(30)
  const [likeTypes, setLikeTypes] = useState('like,love')
  const [skipAds, setSkipAds] = useState(true)
  const [pauseOnVideo, setPauseOnVideo] = useState(false)

  // ---- Comment ----
  const [commentText, setCommentText] = useState('{Hay qua!|Dung roi ban!|Cam on nhe|Bai viet hay!}')
  const [addEmoji, setAddEmoji] = useState(true)
  const [commentLength, setCommentLength] = useState(50)

  // ---- Friend ----
  const [friendLimit, setFriendLimit] = useState(5)
  const [friendDelay, setFriendDelay] = useState(45)
  const [filterMutual, setFilterMutual] = useState(10)
  const [filterAvatar, setFilterAvatar] = useState(true)
  const [filterActive30d, setFilterActive30d] = useState(true)
  const [friendMsgs, setFriendMsgs] = useState('{Xin chao, muon ket ban!|Minh thay minh co nhau so thich chung}')

  // ---- Group ----
  const [groupCount, setGroupCount] = useState(2)
  const [groupDelay, setGroupDelay] = useState(60)
  const [adminAnswers, setAdminAnswers] = useState('{Dong y noi quy|OK admin|Em dong y}')
  const [groupLikeRate, setGroupLikeRate] = useState(30)
  const [groupCommentRate, setGroupCommentRate] = useState(10)

  // ---- External / Shop / News ----
  const [siteList, setSiteList] = useState('dantri.com.vn\nvnexpress.net\nkenh14.vn')
  const [siteTime, setSiteTime] = useState(120)
  const [clickInternalLinks, setClickInternalLinks] = useState(true)
  const [randomScroll, setRandomScroll] = useState(true)

  // ---- Messenger ----
  const [msgText, setMsgText] = useState('{Hello!|Xin chao ban!|Ban khoe khong?}')
  const [typingSpeed, setTypingSpeed] = useState(80)
  const [msgDelay, setMsgDelay] = useState(5)

  // ---- Post / Story ----
  const [postContent, setPostContent] = useState('{Chao buoi sang!|Ngay moi vui ve!}')
  const [privacy, setPrivacy] = useState('friends')
  const [addImage, setAddImage] = useState(false)
  const [imageFolder, setImageFolder] = useState('')

  // ---- Profile ----
  const [avatarFolder2, setAvatarFolder2] = useState('')
  const [bioText, setBioText] = useState('{Linh 99|Chuyen si le quan ao|Inbox tu van}')
  const [changeName, setChangeName] = useState(false)
  const [changeBio, setChangeBio] = useState(true)
  const [changeAvatar, setChangeAvatar] = useState(true)
  const [changeCover, setChangeCover] = useState(false)

  // ---- Rate Page ----
  const [rateCount, setRateCount] = useState(2)
  const [rating, setRating] = useState(5)

  // ---- YouTube ----
  const [videoCount, setVideoCount] = useState(3)
  const [watchTime, setWatchTime] = useState(10)

  const extraConfig = (() => {
    switch (action.name) {
      case 'feedScroll':
        return (<>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>📰 Số bài lướt</label><NumInput v={scrollCount} set={setScrollCount} min={3} max={20} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Đọc/bài (s)</label><div style={S.desc}>5-15s recommended</div><NumInput v={readTime} set={setReadTime} min={3} max={30} /></div>
          </div>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>❤️ Tỷ lệ Like (%)</label><div style={S.desc}>20-40% — lướt 10 bài like 2-4</div><NumInput v={likeRate} set={setLikeRate} min={5} max={80} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>👍 Loại Like</label><div style={S.desc}>like,love,haha,wow,sad,angry</div><input style={S.inp} value={likeTypes} onChange={(e) => setLikeTypes(e.target.value)} /></div>
          </div>
          <Toggle v={skipAds} set={setSkipAds} label='🚫 Bỏ qua quảng cáo' />
          <Toggle v={pauseOnVideo} set={setPauseOnVideo} label='⏸️ Dừng xem khi gặp video' />
        </>)
      case 'like':
        return (<>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>❤️ Số like/lần</label><NumInput v={scrollCount} set={setScrollCount} min={1} max={20} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay/like (s)</label><NumInput v={readTime} set={setReadTime} min={3} max={20} /></div>
          </div>
          <div><label style={S.lbl}>👍 Loại Like</label><div style={S.desc}>like,love,haha,wow,sad,angry — random 1 loại</div><input style={S.inp} value={likeTypes} onChange={(e) => setLikeTypes(e.target.value)} /></div>
        </>)
      case 'comment':
        return (<>
          <div><label style={S.lbl}>💬 Bình luận mẫu (Spintax)</label><div style={S.desc}>Mỗi dòng 1 câu. Dùng {'{a|b|c}'} để random nội dung</div>
            <TextInput value={commentText} onChange={setCommentText} rows={5} placeholder={'{Hay qua!|Dung roi ban!|Cam on nhe|Bai viet hay!}'} /></div>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>📏 Độ dài tối đa (ký tự)</label><NumInput v={commentLength} set={setCommentLength} min={10} max={200} /></div>
          </div>
          <Toggle v={addEmoji} set={setAddEmoji} label='😊 Thêm emoji ngẫu nhiên cuối câu' />
        </>)
      case 'viewStories':
        return (<>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>👁️ Số Story xem</label><NumInput v={scrollCount} set={setScrollCount} min={1} max={15} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Xem/Story (s)</label><NumInput v={readTime} set={setReadTime} min={3} max={15} /></div>
          </div>
        </>)
      case 'watchVideo':
        return (<>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>🎬 Số video xem</label><NumInput v={videoCount} set={setVideoCount} min={1} max={10} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Xem/video (s)</label><div style={S.desc}>5-15s recommended</div><NumInput v={watchTime} set={setWatchTime} min={3} max={60} /></div>
          </div>
          <Toggle v={pauseOnVideo} set={setPauseOnVideo} label='❤️ Like video ngẫu nhiên (30%)' />
        </>)
      case 'addFriend':
        return (<>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>👥 Số kết bạn/ngày</label><div style={S.desc}>Nick mới: 3-5 | Nick già ({'>'}2 tuần): 10-20</div><NumInput v={friendLimit} set={setFriendLimit} min={1} max={30} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay/giữa (s)</label><div style={S.desc}>30-60s recommended</div><NumInput v={friendDelay} set={setFriendDelay} min={15} max={120} /></div>
          </div>
          <div style={{ padding: '6px 0', borderTop: '1px solid var(--border)', borderBottom: '1px solid var(--border)', margin: '4px 0' }}>
            <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--accent)', marginBottom: 4 }}>🔍 Bộ lọc (nên bật)</div>
            <div style={S.rowWrap}>
              <div style={{ flex: 1, minWidth: 120 }}><label style={S.lbl}>Bạn chung tối thiểu</label><NumInput v={filterMutual} set={setFilterMutual} min={0} max={50} /></div>
              <div style={{ flex: 1, minWidth: 120 }}><Toggle v={filterAvatar} set={setFilterAvatar} label=' Có Avatar' /></div>
              <div style={{ flex: 1, minWidth: 120 }}><Toggle v={filterActive30d} set={setFilterActive30d} label=' Hoạt động ≤30 ngày' /></div>
            </div>
          </div>
          <div><label style={S.lbl}>✉️ Lời nhắn kết bạn (Spintax)</label><div style={S.desc}>Mỗi dòng 1 lời, random khi gửi</div>
            <TextInput value={friendMsgs} onChange={setFriendMsgs} rows={3} placeholder={'{Xin chao, muon ket ban!}'} /></div>
        </>)
      case 'searchFriend':
        return (<>
          <div><label style={S.lbl}>🔍 Từ khóa tìm bạn</label><div style={S.desc}>Mỗi dòng 1 từ khóa. VD: Hà Nội, 25 tuổi, IT developer</div>
            <TextInput value={friendMsgs} onChange={setFriendMsgs} rows={4} placeholder={'Ha Noi\n25 tuoi\nIT developer\nMarketing'} /></div>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>👥 Limit/ngày</label><NumInput v={friendLimit} set={setFriendLimit} min={1} max={30} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay (s)</label><NumInput v={friendDelay} set={setFriendDelay} min={15} max={120} /></div>
          </div>
          <Toggle v={filterAvatar} set={setFilterAvatar} label='🔍 Chỉ kết bạn nick có Avatar' />
          <Toggle v={filterActive30d} set={setFilterActive30d} label='📅 Chỉ nick hoạt động ≤30 ngày' />
        </>)
      case 'acceptFriend':
        return (<>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>🤝 Số lời mời chấp nhận/lần</label><NumInput v={scrollCount} set={setScrollCount} min={1} max={20} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay/giữa (s)</label><NumInput v={readTime} set={setReadTime} min={3} max={15} /></div>
          </div>
        </>)
      case 'joinGroup':
        return (<>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>🏘️ Số nhóm/ngày</label><div style={S.desc}>1-3 nhóm/ngày recommended</div><NumInput v={groupCount} set={setGroupCount} min={1} max={5} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay/giữa (s)</label><div style={S.desc}>45-90s recommended</div><NumInput v={groupDelay} set={setGroupDelay} min={30} max={120} /></div>
          </div>
          <div><label style={S.lbl}>💬 Trả lời câu hỏi Admin (Spintax)</label><div style={S.desc}>Dùng {'{a|b|c}'} để random câu trả lời khi Group yêu cầu</div>
            <TextInput value={adminAnswers} onChange={setAdminAnswers} rows={3} placeholder={'{Dong y noi quy|OK admin|Em dong y}'} /></div>
        </>)
      case 'browseGroup':
        return (<>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>📋 Bài xem/nhóm</label><NumInput v={scrollCount} set={setScrollCount} min={2} max={10} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay/bài (s)</label><div style={S.desc}>10-20s recommended</div><NumInput v={readTime} set={setReadTime} min={5} max={30} /></div>
          </div>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>❤️ Like rate (%)</label><NumInput v={groupLikeRate} set={setGroupLikeRate} min={10} max={60} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>💬 Comment rate (%)</label><NumInput v={groupCommentRate} set={setGroupCommentRate} min={0} max={30} /></div>
          </div>
        </>)
      case 'postInGroup':
        return (<>
          <div><label style={S.lbl}>📮 Bài viết vào nhóm (Spintax)</label><div style={S.desc}>Mỗi dòng 1 bài, random khi đăng</div>
            <TextInput value={postContent} onChange={setPostContent} rows={4} placeholder={'{Chao moi nguoi!|Minh vua tham gia nhom!}'} /></div>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>🔄 Số nhóm đăng</label><NumInput v={groupCount} set={setGroupCount} min={1} max={5} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay/giữa (s)</label><NumInput v={groupDelay} set={setGroupDelay} min={30} max={120} /></div>
          </div>
        </>)
      case 'sendMessenger':
        return (<>
          <div><label style={S.lbl}>✉️ Tin nhắn mẫu (Spintax)</label><div style={S.desc}>Mỗi dòng 1 tin, random khi gửi. Dùng {'{a|b|c}'}</div>
            <TextInput value={msgText} onChange={setMsgText} rows={4} placeholder={'{Hello!|Xin chao ban!|Ban khoe khong?}'} /></div>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>⌨️ Tốc độ gõ (ms/ký tự)</label><NumInput v={typingSpeed} set={setTypingSpeed} min={20} max={200} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay/giữa tin (s)</label><NumInput v={msgDelay} set={setMsgDelay} min={1} max={30} /></div>
          </div>
        </>)
      case 'unfriend':
        return (<>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>🚫 Số unfriend/lần</label><NumInput v={scrollCount} set={setScrollCount} min={1} max={10} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay/giữa (s)</label><NumInput v={readTime} set={setReadTime} min={3} max={15} /></div>
          </div>
        </>)
      case 'postStatus':
        return (<>
          <div><label style={S.lbl}>📝 Nội dung bài viết (Spintax)</label><div style={S.desc}>Mỗi dòng 1 bài, random khi đăng. Dùng {'{a|b|c}'}</div>
            <TextInput value={postContent} onChange={setPostContent} rows={5} placeholder={'{Chao buoi sang!|Ngay moi vui ve!|Hay lam viec hoc tap nhe!}'} /></div>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>🔒 Quyền riêng tư</label>
              <select style={S.inp} value={privacy} onChange={(e) => setPrivacy(e.target.value)}>
                <option value='public'>🌍 Công khai</option>
                <option value='friends'>👥 Bạn bè</option>
                <option value='private'>🔒 Chỉ mình tôi</option>
              </select>
            </div>
          </div>
          <Toggle v={addImage} set={setAddImage} label='🖼️ Thêm hình ảnh' />
          {addImage && <div><label style={S.lbl}>📁 Thư mục ảnh</label><input style={S.inp} value={imageFolder} onChange={(e) => setImageFolder(e.target.value)} placeholder='VD: C:\\\\Photos\\\\posts' /></div>}
        </>)
      case 'sharePost':
        return (<>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>🔄 Số share/lần</label><NumInput v={scrollCount} set={setScrollCount} min={1} max={5} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay/share (s)</label><NumInput v={readTime} set={setReadTime} min={5} max={20} /></div>
          </div>
          <div><label style={S.lbl}>💬 Lời chia sẻ (Spintax)</label>
            <TextInput value={postContent} onChange={setPostContent} rows={2} placeholder={'{Hay qua!|Chia se hay!}'} /></div>
        </>)
      case 'addStory':
        return (<>
          <Toggle v={addImage} set={setAddImage} label='🖼️ Thêm ảnh/video' />
          {addImage && <div><label style={S.lbl}>📁 Thư mục ảnh</label><input style={S.inp} value={imageFolder} onChange={(e) => setImageFolder(e.target.value)} placeholder='VD: C:\\\\Photos\\\\stories' /></div>}
        </>)
      case 'editProfile':
        return (<>
          <div style={{ padding: '4px 0', borderBottom: '1px solid var(--border)', marginBottom: 6 }}>
            <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--accent)', marginBottom: 4 }}>📋 Chọn thông tin cần thay đổi</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <Toggle v={changeAvatar} set={setChangeAvatar} label='🖼️ Đổi Avatar' />
              <Toggle v={changeCover} set={setChangeCover} label='🎨 Đổi Cover/ảnh bìa' />
              <Toggle v={changeBio} set={setChangeBio} label='✏️ Đổi Bio/Tiểu sử' />
              <Toggle v={changeName} set={setChangeName} label='👤 Đổi tên hiển thị' />
            </div>
          </div>
          {(changeAvatar || changeCover) && <div><label style={S.lbl}>📁 Thư mục ảnh</label><div style={S.desc}>Ảnh Avatar và Cover taken từ đây. Tự tránh trùng.</div><input style={S.inp} value={avatarFolder2} onChange={(e) => setAvatarFolder2(e.target.value)} placeholder='VD: C:\\\\Photos\\\\profile' /></div>}
          {changeBio && <div><label style={S.lbl}>✏️ Bio mẫu (Spintax)</label><div style={S.desc}>Mỗi dòng 1 bio, random khi cập nhật</div>
            <TextInput value={bioText} onChange={setBioText} rows={3} placeholder={'{Linh 99|Chuyen si le quan ao|Inbox tu van}'} /></div>}
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay giữa các thay đổi (s)</label><NumInput v={readTime} set={setReadTime} min={15} max={120} /></div>
          </div>
        </>)
      case 'likePage':
        return (<>
          <div><label style={S.lbl}>👍 Link trang cần Like/Follow</label><div style={S.desc}>Mỗi dòng 1 link Facebook Page</div>
            <TextInput value={siteList} onChange={setSiteList} rows={5} placeholder={'https://www.facebook.com/cocacola\nhttps://www.facebook.com/foody.vn'} /></div>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>🔄 Số Page/lần</label><NumInput v={scrollCount} set={setScrollCount} min={1} max={10} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay/Page (s)</label><NumInput v={readTime} set={setReadTime} min={3} max={15} /></div>
          </div>
          <Toggle v={filterActive30d} set={setFilterActive30d} label='📅 Chỉ Follow Page active ≤30 ngày' />
        </>)
      case 'ratePage':
        return (<>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>⭐ Số Page đánh giá</label><NumInput v={rateCount} set={setRateCount} min={1} max={5} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⭐ Số sao</label>
              <select style={S.inp} value={rating} onChange={(e) => setRating(parseInt(e.target.value))}>
                <option value={5}>⭐⭐⭐⭐⭐ 5 sao</option>
                <option value={4}>⭐⭐⭐⭐ 4 sao</option>
                <option value={3}>⭐⭐⭐ 3 sao</option>
              </select>
            </div>
          </div>
          <div><label style={S.lbl}>💬 Nhận xét (Spintax)</label>
            <TextInput value={postContent} onChange={setPostContent} rows={2} placeholder={'{Rat tot!|Dich vu hai lich!|San pham chat luong!}'} /></div>
        </>)
      case 'messagePage':
        return (<>
          <div><label style={S.lbl}>💬 Tin nhắn gửi Page (Spintax)</label><div style={S.desc}>Mô phỏng hành vi người mua hàng hỏi giá/sản phẩm</div>
            <TextInput value={msgText} onChange={setMsgText} rows={4} placeholder={'{Xin chao! Muon tim hieu san pham}|{Cho minh hoi gia!|Co giam gia khong?}'} /></div>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay/gửi (s)</label><NumInput v={msgDelay} set={setMsgDelay} min={3} max={30} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>🔄 Số Page nhắn</label><NumInput v={scrollCount} set={setScrollCount} min={1} max={5} /></div>
          </div>
        </>)
      case 'viewNotifications':
        return (<>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>🔔 Số thông báo xem</label><NumInput v={scrollCount} set={setScrollCount} min={3} max={15} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay/xem (s)</label><NumInput v={readTime} set={setReadTime} min={2} max={10} /></div>
          </div>
        </>)
      case 'browseMarketplace':
        return (<>
          <div style={S.row}>
            <div style={{ flex: 1 }}><label style={S.lbl}>🛒 Sản phẩm xem</label><NumInput v={scrollCount} set={setScrollCount} min={2} max={10} /></div>
            <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay/sản phẩm (s)</label><NumInput v={readTime} set={setReadTime} min={5} max={20} /></div>
          </div>
          <Toggle v={clickInternalLinks} set={setClickInternalLinks} label='🔗 Click vào sản phẩm ngẫu nhiên' />
        </>)
      default:
        return null
    }
  })()

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>
        Cấu hình <b>{action.emoji} {action.label}</b>
      </div>
      {extraConfig}
      <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '4px 0' }} />
      <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--text-faint)', marginBottom: 2 }}>⚙️ Tham số chung</div>
      <div style={S.row}>
        <div style={{ flex: 1 }}><label style={S.lbl}>⏱️ Delay (ms)</label><div style={S.desc}>Delay ngẫu nhiên khi thực hiện</div><NumInput v={delay} set={setDelay} min={1000} max={120000} step={500} /></div>
        <div style={{ flex: 1 }}><label style={S.lbl}>🔄 Lặp lại</label><div style={S.desc}>Số lần lặp thao tác này</div><NumInput v={repeat} set={setRepeat} min={1} max={99} /></div>
      </div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', paddingTop: 4 }}>
        <button className='btn btn-sm' onClick={() => onAdd(action.defaultDelay, 1)}>⚡ Nhanh</button>
        <button className='btn btn-sm btn-primary' onClick={() => onAdd(delay, repeat)}><Plus size={12} /> {editMode ? 'Cập nhật' : 'Thêm vào kịch bản'}</button>
      </div>
    </div>
  )
}

export function LongSessionPage(): JSX.Element {
  const accounts = useApp((s) => s.accounts)
  const folders = useApp((s) => s.folders)
  const settings = useApp((s) => s.settings)
  const notify = useApp((s) => s.notify)

  // ---- Kịch bản (Scripts) — lưu bền trong localStorage để không mất khi chuyển trang ----
  const [scripts, setScripts] = useState<Script[]>(() => {
    try {
      const saved = localStorage.getItem('bincare:longsession:scripts')
      if (saved) {
        const parsed = JSON.parse(saved) as Script[]
        if (Array.isArray(parsed) && parsed.length > 0) return parsed
      }
    } catch {
      // fallback về kịch bản mặc định
    }
    return DEFAULT_SCRIPTS
  })
  const [selectedScriptId, setSelectedScriptId] = useState<string>(scripts[0]?.id ?? '')

  useEffect(() => {
    try {
      localStorage.setItem('bincare:longsession:scripts', JSON.stringify(scripts))
    } catch {
      // bỏ qua nếu quota đầy
    }
  }, [scripts])
  const [editingScriptId, setEditingScriptId] = useState<string | null>(null)
  const [editingScriptName, setEditingScriptName] = useState('')
  const mainFlexRef = useRef<HTMLDivElement>(null)

  /** Scroll sang panel phải (thư viện hành động) */
  const scrollToActions = useCallback(() => {
    const flex = mainFlexRef.current
    if (!flex) return
    flex.scrollTo({ left: flex.scrollWidth, behavior: 'smooth' })
  }, [])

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
    const next = scripts.filter((s) => s.id !== scriptId)
    setScripts(next)
    if (selectedScriptId === scriptId) setSelectedScriptId(next[0]?.id ?? '')
  }

  const duplicateScript = (scriptId: string): void => {
    const src = scripts.find((s) => s.id === scriptId)
    if (!src) return
    const dup = createScript(`${src.name} (Bản sao)`, src.icon)
    dup.items = src.items.map((item) => ({ ...item, id: `si_${++_itemId}_${Date.now()}` }))
    dup.scriptDelayMin = src.scriptDelayMin
    dup.scriptDelayMax = src.scriptDelayMax
    setScripts([...scripts, dup])
    setSelectedScriptId(dup.id)
  }

  // ---- Hiển thị panel hành động ----
  const [showActionLib, setShowActionLib] = useState(true)
  // ---- Modal thêm thao tác ----
  const [showAddModal, setShowAddModal] = useState(false)
  const [configuringAction, setConfiguringAction] = useState<ActionDef | null>(null)
  const [editingItemId, setEditingItemId] = useState<string | null>(null)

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
  const [commentPool, setCommentPool] = useState<string[]>(settings.commentPool ?? ['Bai viet hay qua!', 'Dung roi ban!', 'Hay qua!', 'Thanks ban!'])
  const [friendKeywords, setFriendKeywords] = useState<string[]>(settings.friendKeywords ?? [])
  const [friendMessages, setFriendMessages] = useState<string[]>(settings.friendMessages ?? [])
  const [pageLinks, setPageLinks] = useState<string[]>(settings.pageLinks ?? [])
  const [clearBrowserData, setClearBrowserData] = useState(settings.clearBrowserData ?? false)
  // Config mới — Groups
  const [groupAdminAnswers, setGroupAdminAnswers] = useState<string[]>(settings.groupAdminAnswers ?? ['Toi dong y noi quy', 'Dong y', 'OK admin', 'Em dong y'])
  const [groupJoinPerDay, setGroupJoinPerDay] = useState(settings.groupJoinPerDay ?? 2)
  // Config mới — External browsing
  const [externalSites, setExternalSites] = useState<string[]>(settings.externalSites ?? ['dantri.com.vn', 'vnexpress.net', 'kenh14.vn', 'shopee.vn', 'youtube.com'])
  const [externalTimePerSite, setExternalTimePerSite] = useState(settings.externalTimePerSite ?? 120)
  // Config mới — Profile setup
  const [avatarFolder, setAvatarFolder] = useState(settings.avatarFolder ?? '')
  const [bioList, setBioList] = useState<string[]>(settings.bioList ?? [])
  // Config mới — Friend limits
  const [friendLimitNew, setFriendLimitNew] = useState(settings.friendLimitNew ?? 5)
  const [friendLimitAged, setFriendLimitAged] = useState(settings.friendLimitAged ?? 15)
  const [friendDelayMin, setFriendDelayMin] = useState(settings.friendDelayMin ?? 30)
  const [friendDelayMax, setFriendDelayMax] = useState(settings.friendDelayMax ?? 60)

  // ---- Running (đồng bộ qua Zustand store để chuyển trang không mất nút Dừng) ----
  const running = useApp((s) => s.longSessionRunning)
  const setRunning = useApp((s) => s.setLongSessionRunning)

  const saveConfig = async (): Promise<void> => {
    await window.api.settings.update({
      commentPool: commentPool.map((s) => s.trim()).filter(Boolean),
      friendKeywords: friendKeywords.map((s) => s.trim()).filter(Boolean),
      friendMessages: friendMessages.map((s) => s.trim()).filter(Boolean),
      pageLinks: pageLinks.map((s) => s.trim()).filter(Boolean),
      clearBrowserData,
      groupAdminAnswers: groupAdminAnswers.map((s) => s.trim()).filter(Boolean),
      groupJoinPerDay,
      externalSites: externalSites.map((s) => s.trim()).filter(Boolean),
      externalTimePerSite,
      avatarFolder,
      bioList: bioList.map((s) => s.trim()).filter(Boolean),
      friendLimitNew, friendLimitAged, friendDelayMin, friendDelayMax
    })
    notify('success', 'Đã lưu cấu hình')
  }

  /** Fisher-Yates shuffle */
  const shuffle = <T,>(arr: T[]): T[] => {
    const a = [...arr]
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[a[i], a[j]] = [a[j], a[i]]
    }
    return a
  }

  /**
   * Xây dựng hàng đợi thao tác đã shuffle.
   * Mỗi item trong script lặp lại `repeat` lần, rồi shuffle toàn bộ.
   * randomOrder=true → item này luôn được random vị trí; false → giữ nguyên thứ tự gốc
   * nhưng vẫn trộn chung với các item randomOrder=true.
   */
  const buildActionQueue = (): string[] => {
    const enabledItems = scriptItems.filter((s) => s.enabled)
    if (enabledItems.length === 0) return []
    const queue: string[] = []
    enabledItems.forEach((item) => {
      const repeat = Math.max(1, Math.round(item.repeat * effectiveConfig.repeatMultiplier))
      for (let i = 0; i < repeat; i++) queue.push(item.actionName)
    })
    return shuffle(queue)
  }

  const startSession = async (): Promise<void> => {
    if (selected.size === 0) { notify('warn', 'Chưa chọn tài khoản nào'); return }
    const enabledItems = scriptItems.filter((s) => s.enabled)
    if (enabledItems.length === 0) { notify('warn', 'Chưa có thao tác nào được bật'); return }
    try { await saveConfig() } catch { /* ignore */ }
    // Tạo 1 queue mẫu để đếm số thao tác
    const sampleQueue = buildActionQueue()
    if (sampleQueue.length === 0) { notify('warn', 'Không có hành động nào được chọn'); return }
    const uniqueActions = new Set(sampleQueue).size
    notify('info', `${effectiveConfig.icon} Bắt đầu: ${selectedScript?.name} — ${uniqueActions} loại hành động, ${sampleQueue.length} thao tác/queue × ${selected.size} acc (mỗi acc random thứ tự riêng)`)
    setRunning(true)
    try {
      await Promise.all([...selected].map((id) =>
        window.api.accounts.runLongSession(id, {
          actionQueue: buildActionQueue(), // Mỗi acc tạo queue shuffle riêng
          weights: undefined, // Không dùng weights nữa — dùng actionQueue
          delayMultiplier: effectiveConfig.delayMultiplier,
          scriptDelayMin: selectedScript?.scriptDelayMin,
          scriptDelayMax: selectedScript?.scriptDelayMax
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

      <div ref={mainFlexRef} style={{ display: 'flex', gap: 12, height: 'calc(100vh - 140px)', overflowX: 'auto' }}>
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
                <button className='btn btn-sm btn-primary' onClick={() => setShowAddModal(true)}>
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
            {/* Delay ngẫu nhiên giữa mỗi thao tác */}
            {selectedScript && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>⏱️ Delay giữa thao tác:</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>Từ</span>
                  <input type='number' min={1} max={300} step={1}
                    value={Math.round((selectedScript.scriptDelayMin ?? 15000) / 1000)}
                    style={{ width: 42, fontSize: 12, padding: '3px 6px', background: 'var(--bg)', border: '1px solid var(--border-strong)', borderRadius: 4, color: 'var(--amber)', textAlign: 'center' }}
                    onChange={(e) => {
                      const sec = Math.max(1, Math.min(300, parseInt(e.target.value) || 1))
                      updateScript(selectedScript.id, { scriptDelayMin: sec * 1000 })
                    }}
                  />
                  <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>s →</span>
                  <input type='number' min={1} max={300} step={1}
                    value={Math.round((selectedScript.scriptDelayMax ?? 60000) / 1000)}
                    style={{ width: 42, fontSize: 12, padding: '3px 6px', background: 'var(--bg)', border: '1px solid var(--border-strong)', borderRadius: 4, color: 'var(--amber)', textAlign: 'center' }}
                    onChange={(e) => {
                      const sec = Math.max(1, Math.min(300, parseInt(e.target.value) || 1))
                      updateScript(selectedScript.id, { scriptDelayMax: sec * 1000 })
                    }}
                  />
                  <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>s</span>
                </div>
                <span style={{ fontSize: 10, color: 'var(--text-faint)', fontStyle: 'italic' }}>
                  Random delay thực tế mỗi thao tác: {Math.round((selectedScript.scriptDelayMin ?? 15000) / 1000)}–{Math.round((selectedScript.scriptDelayMax ?? 60000) / 1000)}s
                </span>
              </div>
            )}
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
                      {/* Random order toggle */}
                      <button
                        style={{
                          display: 'flex', alignItems: 'center', gap: 3,
                          padding: '4px 8px', borderRadius: 8, cursor: 'pointer', border: 'none',
                          fontSize: 11, fontWeight: 500, transition: 'all 0.15s',
                          background: item.randomOrder ? 'rgba(168,85,247,0.2)' : 'rgba(255,255,255,0.05)',
                          color: item.randomOrder ? '#c084fc' : 'var(--text-faint)',
                          opacity: item.randomOrder ? 1 : 0.6
                        }}
                        onClick={() => updateItem(idx, { randomOrder: !item.randomOrder })}
                        title={item.randomOrder ? '🎲 Đang chạy ngẫu nhiên — click để tắt' : '🎲 Bật chạy ngẫu nhiên'}
                      >🎲</button>
                    </div>

                    {/* Nút cài đặt + xóa */}
                    <div style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
                      <button style={{
                        background: 'none',
                        border: '1px solid transparent',
                        cursor: 'pointer', padding: '3px 5px', color: 'var(--text-faint)',
                        fontSize: 12, borderRadius: 4, transition: 'all 0.15s'
                      }}
                        onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(99,102,241,0.15)'; e.currentTarget.style.borderColor = 'var(--accent)'; e.currentTarget.style.color = 'var(--accent)' }}
                        onMouseLeave={(e) => { e.currentTarget.style.background = 'none'; e.currentTarget.style.borderColor = 'transparent'; e.currentTarget.style.color = 'var(--text-faint)' }}
                        title='Cài đặt chi tiết'
                        onClick={() => {
                          const def = ALL_ACTIONS.find((a) => a.name === item.actionName)
                          if (def) {
                            setEditingItemId(item.id)
                            setConfiguringAction(def)
                          }
                        }}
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
                          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: 'pointer', color: item.randomOrder ? '#c084fc' : 'var(--text-dim)' }}>
                            <input type='checkbox' checked={item.randomOrder ?? false} onChange={(e) => updateItem(idx, { randomOrder: e.target.checked })} />
                            🎲 Random thứ tự thực hiện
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
                <button className='btn btn-primary' onClick={() => setShowAddModal(true)}>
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

      </div>

      {/* ===== MODAL CHỌN THAO TÁC ===== */}
      {showAddModal &&
        createPortal(
          <div style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, background: 'rgba(4,6,14,0.72)', backdropFilter: 'blur(6px)' }} onClick={() => setShowAddModal(false)}>
            <div style={{ background: 'var(--panel-strong)', border: '1px solid var(--border-strong)', borderRadius: 14, width: '100%', maxWidth: 'min(92vw, 520px)', maxHeight: 'calc(100vh - 40px)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
              <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
                <b style={{ fontSize: 14 }}>➕ Chọn thao tác để thêm</b>
                <button className='btn btn-sm' onClick={() => setShowAddModal(false)}><X size={14} /></button>
              </div>
              <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 12 }}>
                {GROUPS.map((group) => (
                  <div key={group} style={{ marginBottom: 14 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent)', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6, paddingBottom: 4, borderBottom: '1px solid var(--border)' }}>{group}</div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      {actionByGroup[group]?.map((a) => (
                        <button key={a.name}
                          style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', fontSize: 12, textAlign: 'left', color: 'var(--text)', transition: 'all 0.15s' }}
                          onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(99,102,241,0.15)'; e.currentTarget.style.borderColor = 'var(--accent)' }}
                          onMouseLeave={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.03)'; e.currentTarget.style.borderColor = 'var(--border)' }}
                          onClick={() => { setShowAddModal(false); setConfiguringAction(a) }}
                          title={`Thêm ${a.label}`}
                        >
                          <span style={{ fontSize: 18 }}>{a.emoji}</span>
                          <span style={{ fontWeight: 600 }}>{a.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* ===== MODAL CẤU HÌNH THAO TÁC ===== */}
      {configuringAction &&
        createPortal(
          <div style={{ position: 'fixed', inset: 0, zIndex: 1001, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, background: 'rgba(4,6,14,0.72)', backdropFilter: 'blur(6px)' }} onClick={() => { setConfiguringAction(null); setEditingItemId(null) }}>
            <div style={{ background: 'var(--panel-strong)', border: '1px solid var(--border-strong)', borderRadius: 14, width: '100%', maxWidth: 'min(92vw, 480px)', maxHeight: 'calc(100vh - 40px)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
              <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 20 }}>{configuringAction.emoji}</span>
                  <b style={{ fontSize: 14 }}>{editingItemId ? 'Chỉnh sửa' : 'Thêm'} {configuringAction.label}</b>
                </div>
                <button className='btn btn-sm' onClick={() => { setConfiguringAction(null); setEditingItemId(null) }}><X size={14} /></button>
              </div>
              <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 16 }}>
                <ConfigPanel key={editingItemId ?? 'new'} action={configuringAction} editMode={!!editingItemId}
                  initialDelay={editingItemId ? scriptItems.find((it) => it.id === editingItemId)?.delay : undefined}
                  initialRepeat={editingItemId ? scriptItems.find((it) => it.id === editingItemId)?.repeat : undefined}
                  onAdd={(delay, repeat) => {
                  if (!selectedScript) return
                  if (editingItemId) {
                    const items = scriptItems.map((it) => it.id === editingItemId ? { ...it, delay, repeat } : it)
                    updateScriptItems(selectedScript.id, items)
                    notify('success', `Đã cập nhật ${configuringAction.label}`)
                  } else {
                    const item = makeItem(configuringAction.name)
                    item.delay = delay
                    item.repeat = repeat
                    updateScriptItems(selectedScript.id, [...scriptItems, item])
                    notify('success', `Đã thêm ${configuringAction.label}`)
                  }
                  setConfiguringAction(null)
                  setEditingItemId(null)
                }} />
              </div>
            </div>
          </div>,
          document.body
        )}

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

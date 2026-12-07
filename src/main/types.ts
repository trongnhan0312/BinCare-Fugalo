// ===== Các kiểu dữ liệu dùng chung toàn ứng dụng =====

export type AccountStatus = 'live' | 'checkpoint' | 'review' | 'banned' | 'dead' | 'pending' | 'unknown'
// Loại checkpoint Facebook: 282 (xác minh danh tính / khóa tài khoản),
// 956 (tài khoản nghi bị hack — bắt buộc đăng nhập bằng thiết bị từng dùng, không thể tự giải)
export type CheckpointType = '282' | '956'
export type LogLevel = 'info' | 'success' | 'warn' | 'error'

// Cookie phiên tối thiểu cần có để kiểm tra live acc — dùng chung giữa main và renderer
// (danh sách này khác danh sách cookie đăng nhập: có c_user/xs/fr/datr/sb)
export const CHECK_SESSION_COOKIES: readonly string[] = ['xs', 'fr', 'datr', 'sb']
export type ActionType = 'viewFeed' | 'like' | 'comment' | 'addFriend' | 'postStatus' | 'visitProfile'
export type ProxyStatus = 'untested' | 'ok' | 'fail'
export type ProxyProtocol = 'http' | 'socks5'
export type TwoFaMode = 'local' | 'twofaLive' | 'custom'
export type BrowserEngine = 'chromium' | 'camoufox' | 'mixed'

export interface CookieItem {
  name: string
  value: string
  domain: string
  path: string
  httpOnly: boolean
  secure: boolean
  sameSite: 'Strict' | 'Lax' | 'None'
}

// Thư mục nhóm tài khoản — người dùng tự tạo để phân loại acc
export interface Folder {
  id: string
  name: string
  createdAt: number
}

export interface Account {
  id: string
  name: string
  // Id thư mục chứa tài khoản này (null = chưa xếp vào thư mục nào)
  folderId: string | null
  // Tên hiển thị thật trên Facebook (quét được sau khi đăng nhập thành công)
  fbName?: string
  // Số bạn bè (quét được sau khi đăng nhập thành công)
  friends?: number
  uid: string
  cookies: CookieItem[]
  // Thông tin đăng nhập từ định dạng acc full (uid|pass|2FA|email|pass_email|email_dự_phòng)
  email?: string
  emailPassword?: string
  fbPassword?: string
  twoFaSecret?: string
  // Trạng thái 2FA (bật/tắt) quét được từ trang bảo mật sau khi đăng nhập thành công —
  // key 2FA thì không đọc lại được, nhưng trạng thái bật/tắt thì xác định được
  twoFaEnabled?: boolean
  // Token truy cập Facebook (dạng EAAAAUa...) — có trong dữ liệu acc full
  token?: string
  backupEmail?: string
  proxyId: string | null
  status: AccountStatus
  // Loại checkpoint gần nhất phát hiện được — hiển thị trên badge trạng thái
  checkpointType?: CheckpointType | null
  ageDays: number
  lastCheck: number | null
  lastActive: number | null
  createdAt: number
  notes: string
  error?: string
}

export interface ProxyInfo {
  id: string
  protocol: ProxyProtocol
  host: string
  port: number
  username: string
  password: string
  status: ProxyStatus
  latencyMs: number | null
  lastTest: number | null
  // Lý do test thất bại gần nhất (để giao diện hiện tại sao proxy bị báo lỗi thay vì chỉ "Lỗi" chung chung)
  lastError: string | null
}

export interface Job {
  id: string
  name: string
  action: ActionType
  accountIds: string[]
  minCount: number
  maxCount: number
  intervalMin: number // phút nghỉ giữa 2 lượt
  intervalMax: number
  target: string
  text: string
  enabled: boolean
  running: boolean
  createdAt: number
  lastRun: number | null
}

export interface JobInput {
  name: string
  action: ActionType
  accountIds: string[]
  minCount: number
  maxCount: number
  intervalMin: number
  intervalMax: number
  target: string
  text: string
}

export interface LogEntry {
  id: string
  time: number
  level: LogLevel
  accountId?: string
  accountName?: string
  message: string
}

export interface Settings {
  concurrency: number
  headless: boolean
  // Tự tải Chromium kèm sẵn khi máy không có Chrome/Edge (để mọi chức năng đều dùng được)
  autoDownloadBrowser: boolean
  actionDelayMin: number // giây (delay ngẫu nhiên giữa các thao tác)
  actionDelayMax: number
  warmIntervalMin: number // giờ (khoảng nghỉ mặc định giữa các phiên nuôi)
  warmIntervalMax: number
  commentPool: string[]
  // Danh sách từ khóa tìm bạn (VD: "Hà Nội", "25 tuổi", "đại học")
  friendKeywords: string[]
  // Lời nhắn khi gửi kết bạn (mỗi dòng 1 lời, chọn ngẫu nhiên)
  friendMessages: string[]
  // Danh sách link trang Facebook cần like (VD: "https://www.facebook.com/cocacola")
  pageLinks: string[]
  // Nguồn mã 2FA khi đăng nhập: sinh TOTP trên máy, lấy từ 2fa.live hoặc dịch vụ API riêng
  twoFaMode: TwoFaMode
  // URL mẫu dịch vụ 2FA ngoài — hỗ trợ placeholder {uid}, {key}, {secret}
  twoFaApiUrl: string
  // API key chung của dịch vụ (thay thế placeholder {key})
  twoFaApiKey: string
  // Đường dẫn tới mã trong JSON trả về, ví dụ "data.code" (để trống = tự dò token/code/otp)
  twoFaCodePath: string
  // Khi Facebook yêu cầu xác minh phụ (CAPTCHA / mã gửi email) mà không tự qua, chờ người dùng giải thủ công
  manualCaptcha: boolean
  // Thời gian chờ tối đa khi giải xác minh thủ công (phút)
  manualCaptchaTimeoutMin: number
  // Tự động đóng cửa sổ trình duyệt khi đăng nhập thất bại (OFF = giữ mở để xem lỗi / tự xử lý)
  closeBrowserOnLoginFail: boolean
  // API key cho OpenAI GPT-4o Vision — dùng để giải CAPTCHA hình ảnh tự động
  captchaApiKey: string
  // Google Gemini API key (free tier) — dự phòng khi không dùng Groq
  geminiApiKey: string
  // Kiểm tra live: khi check theo phiên (HTTP thuần) không đọc được loại checkpoint từ HTML thô, có mở
  // trình duyệt thật để xác định chính xác loại 282/956 hay không (tắt để check nhanh hơn nhưng loại
  // checkpoint có thể không chính xác khi HTML thô không render được nội dung tường)
  checkpointBrowserFallback: boolean
  // Tự xóa dữ liệu browser (cookies, cache) trước khi mỗi session mới bắt đầu
  clearBrowserData: boolean
  // Bắt buộc dùng proxy cho mọi thao tác — từ chối chạy nếu acc chưa gán proxy hoặc proxy đang lỗi (chặn rò rỉ IP thật)
  requireProxy: boolean
  // Engine trình duyệt: chromium (Playwright mặc định), camoufox (Firefox qua Python 3.11+), mixed (75% Chromium / 25% Camoufox)
  browserEngine: BrowserEngine
  // Lưu cố định thư mục browser_data + fingerprint.json theo từng UID (profiles/<uid>/)
  persistentProfiles: boolean
  // Bố cục lưới cho các cửa sổ trình duyệt đang giữ mở (sau khi đăng nhập)
  browserCols: number // số cửa sổ trên 1 hàng
  browserRows: number // số hàng tối đa
  // Kích thước cố định mỗi cửa sổ trình duyệt (px) — Maxcare style
  browserWinW: number
  browserWinH: number
  // Khoảng cách (px) giữa các cửa sổ trình duyệt — ngăn đè lên nhau
  browserGap: number
  // Tự chia đều khít toàn màn hình (3 cửa sổ/1 hàng cao hết màn hình); tắt để dùng browserWinW × browserWinH thủ công
  browserFitScreen: boolean
  // Tự xếp lại cửa sổ khi mở/đóng — tắt để tự do di chuyển và sắp xếp thủ công
  browserAutoArrange: boolean
  // Các cột hiển thị trong bảng Tài khoản — chọn trong menu "Cột" trên thanh công cụ
  accountColumns: string[]
  // Độ rộng từng cột trong bảng Tài khoản (kéo co giãn) — lưu bền theo từng cột
  accountColumnWidths: Record<string, number>
  // ---- Long Session Config ----
  // Groups
  groupAdminAnswers: string[]
  groupJoinPerDay: number
  // External browsing
  externalSites: string[]
  externalTimePerSite: number
  // Profile setup
  avatarFolder: string
  bioList: string[]
  // Friend limits
  friendLimitNew: number
  friendLimitAged: number
  friendDelayMin: number
  friendDelayMax: number
}

export const DEFAULT_SETTINGS: Settings = {
  concurrency: 3,
  // Mặc định HIỆN cửa sổ trình duyệt (không chạy ẩn) — người dùng mới thấy Chrome ngay, muốn chạy ẩn
  // để khó bị phát hiện thì bật "Chạy ẩn" trong Cài đặt
  headless: true,
  autoDownloadBrowser: true,
  actionDelayMin: 3,
  actionDelayMax: 9,
  warmIntervalMin: 20,
  warmIntervalMax: 90,
  twoFaMode: 'local',
  twoFaApiUrl: '',
  twoFaApiKey: '',
  twoFaCodePath: '',
  manualCaptcha: false,
  manualCaptchaTimeoutMin: 3,
  closeBrowserOnLoginFail: true,
  captchaApiKey: '',
  geminiApiKey: '',
  checkpointBrowserFallback: true,
  browserCols: 3,
  browserRows: 1,
  browserWinW: 480,
  browserWinH: 320,
  browserGap: 2,
  browserFitScreen: true,
  browserAutoArrange: true,
  accountColumns: [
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
  ],
  accountColumnWidths: {},
  commentPool: [
    'Bài viết rất hay, cảm ơn bạn đã chia sẻ!',
    'Thông tin hữu ích quá, mình học được nhiều điều.',
    'Chúc bạn một ngày tốt lành nhé!',
    'Nội dung chất lượng, ủng hộ bạn!'
  ],
  friendKeywords: [] as string[],
  friendMessages: [] as string[],
  pageLinks: [] as string[],
  clearBrowserData: false,
  requireProxy: false,
  browserEngine: 'camoufox',
  persistentProfiles: true,
  // ---- Long Session Defaults ----
  groupAdminAnswers: ['{Tôi đồng ý nội quy|Đồng ý|OK admin|Em đồng ý}'],
  groupJoinPerDay: 2,
  externalSites: ['dantri.com.vn', 'vnexpress.net', 'kenh14.vn', 'shopee.vn', 'youtube.com'],
  externalTimePerSite: 120,
  avatarFolder: '',
  bioList: [] as string[],
  friendLimitNew: 5,
  friendLimitAged: 15,
  friendDelayMin: 30,
  friendDelayMax: 60
}

export interface ParsedAccountInput {
  name?: string
  uid?: string
  email?: string
  emailPassword?: string
  fbPassword?: string
  twoFaSecret?: string
  token?: string
  backupEmail?: string
  cookies: CookieItem[]
}

// Vai trò của từng cột khi dán acc full dạng uid|pass|2FA|email|... — người dùng có thể chọn thủ công
// khi thứ tự cột của nguồn dữ liệu khác chuẩn (hệ thống tự nhận diện bị sai)
export type AccountFieldKey =
  | 'uid'
  | 'xs'
  | 'fbPassword'
  | 'twoFaSecret'
  | 'token'
  | 'cookie'
  | 'email'
  | 'emailPassword'
  | 'backupEmail'
  | 'name'
  | 'skip'

export interface AddAccountsPayload {
  text: string
  proxyId: string | null
  ageDays: number
  notes: string
  // Thứ tự cột do người dùng chọn thủ công (độ dài bằng số cột của dòng dữ liệu)
  fieldOrder?: AccountFieldKey[]
}

export interface CheckResult {
  status: AccountStatus
  message: string
  checkpointType?: CheckpointType | null
}

// Kết quả quét thông tin tài khoản (tên FB, bạn bè, 2FA, cookie mới) từ menu chuột phải
export interface ScanResult {
  ok: boolean
  message: string
  status?: AccountStatus
}

export interface ScanProgressEvent {
  done: number
  total: number
  current: { id: string; name: string; ok: boolean; message: string } | null
}

export interface CheckProgressEvent {
  done: number
  total: number
  current: { id: string; name: string; status: AccountStatus; message: string } | null
}

export interface LoginProgressEvent {
  done: number
  total: number
  current: { id: string; name: string; ok: boolean; message: string } | null
}

export interface CheckpointProgressEvent {
  done: number
  total: number
  current: { id: string; name: string; ok: boolean; message: string } | null
}

export interface ResolveCheckpointResult {
  ok: boolean
  message: string
  status?: AccountStatus
  cookies?: CookieItem[]
  checkpointType?: CheckpointType | null
}

export interface LoginManyResult {
  done: number
  total: number
  ok: number
}

export interface RunProgressEvent {
  done: number
  total: number
  current: { id: string; name: string; ok: boolean; message: string } | null
}

export interface RunManyResult {
  done: number
  total: number
  ok: number
}

export interface LongSessionResult {
  ok: boolean
  message: string
  stats: {
    actions: number
    likes: number
    comments: number
    scrolls: number
    profileVisits: number
    friendsAdded: number
    friendsAccepted: number
    errors: number
    durationMs: number
  }
}

export interface ActionResult {
  ok: boolean
  detail?: string
  status?: AccountStatus
  error?: string
}

export interface ProxyTestResult {
  ok: boolean
  ip?: string
  latencyMs?: number
  error?: string
  // Cảnh báo khi proxy vẫn test OK nhưng có hạn chế (ví dụ chỉ hỗ trợ HTTP, không dùng được cho Facebook)
  warning?: string
}

export interface LoginResult {
  ok: boolean
  message: string
  cookies?: CookieItem[]
  status?: AccountStatus
  checkpointType?: CheckpointType | null
}

export interface TwoFaCodeItem {
  id: string
  name: string
  uid: string
  code: string | null
  remainingSec: number
  error?: string
}

export interface NewProxyInput {
  protocol: ProxyProtocol
  host: string
  port: number
  username: string
  password: string
}

// Trạng thái môi trường trình duyệt — dùng trong Cài đặt để hiển thị + quyết định tự tải Chromium
export interface BrowserStatus {
  chrome: boolean
  // Đường dẫn chrome.exe tìm thấy (kể cả vị trí tùy chỉnh) — null nếu chưa có
  chromePath: string | null
  edge: boolean
  // Chromium kèm sẵn (Playwright) đã tải xong và sẵn sàng dùng chưa
  bundledReady: boolean
  bundledRevision: string | null
}

// Trạng thái môi trường Camoufox (Python 3.11+ & gói camoufox[geoip])
export interface CamoufoxStatus {
  available: boolean
  pythonBin: string | null
  pythonVersion: string | null
  pythonSupported: boolean
  installed: boolean
}

// Sự kiện tiến trình tải Chromium đẩy xuống giao diện
export interface BrowserInstallProgressEvent {
  phase: 'downloading' | 'done' | 'error'
  message: string
}

export interface Snapshot {
  accounts: Account[]
  deletedAccounts: Account[]
  proxies: ProxyInfo[]
  logs: LogEntry[]
  jobs: Job[]
  folders: Folder[]
  settings: Settings
  // Id các tài khoản đang có cửa sổ trình duyệt được giữ mở (sau khi đăng nhập thành công)
  openContexts: string[]
}

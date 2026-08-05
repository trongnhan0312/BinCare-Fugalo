// Nạp acc test checkpoint 956 vào file dữ liệu của app (userData/BinCare/bincare-data.json)
// Chạy:  node scripts/prepare-956-account.cjs
// Dữ liệu đọc từ:  scripts/test-956-account.json  (KHÔNG commit file này — chứa thông tin acc)
const fs = require('node:fs')
const path = require('node:path')

const dataPath = path.join(process.env.APPDATA || '', 'BinCare', 'bincare-data.json')
const src = path.join(__dirname, 'test-956-account.json')

if (!fs.existsSync(src)) {
  console.error('Thiếu scripts/test-956-account.json — tạo file theo mẫu:')
  console.error(
    JSON.stringify(
      { uid: '', fbPassword: '', twoFaSecret: '', email: '', emailPassword: '', token: '', cookies: 'c_user=...;xs=...;...' },
      null,
      2
    )
  )
  process.exit(1)
}

const raw = JSON.parse(fs.readFileSync(src, 'utf-8'))

// Chuyển chuỗi cookie "a=b;c=d" thành CookieItem
const cookieItems = Array.isArray(raw.cookies)
  ? raw.cookies
  : String(raw.cookies || '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const i = s.indexOf('=')
        const name = i > 0 ? s.slice(0, i).trim() : s
        const value = i > 0 ? s.slice(i + 1).trim() : ''
        return { name, value, domain: '.facebook.com', path: '/', httpOnly: false, secure: true, sameSite: 'None' }
      })

const account = {
  id: 'acc_test_956',
  name: 'TEST-956',
  uid: String(raw.uid || ''),
  cookies: cookieItems,
  email: String(raw.email || ''),
  emailPassword: String(raw.emailPassword || ''),
  fbPassword: String(raw.fbPassword || ''),
  twoFaSecret: String(raw.twoFaSecret || ''),
  token: String(raw.token || ''),
  backupEmail: '',
  proxyId: null,
  folderId: null,
  status: 'checkpoint',
  checkpointType: null,
  ageDays: 0,
  lastCheck: null,
  lastActive: null,
  createdAt: Date.now(),
  notes: 'Acc test checkpoint 956',
  error: undefined
}

let db = { accounts: [], proxies: [], logs: [], settings: {}, jobs: [], folders: [] }
if (fs.existsSync(dataPath)) {
  try {
    db = { ...db, ...JSON.parse(fs.readFileSync(dataPath, 'utf-8')) }
  } catch {
    // file hỏng → dùng dữ liệu mặc định
  }
}
db.accounts = [...(db.accounts || []).filter((a) => a.id !== account.id), account]
fs.mkdirSync(path.dirname(dataPath), { recursive: true })
fs.writeFileSync(dataPath, JSON.stringify(db, null, 2), 'utf-8')

console.log('Đã nạp acc TEST-956 vào:', dataPath)
console.log('⚠ LƯU Ý: hãy ĐÓNG app BinCare trước khi chạy script này, rồi mở lại sau — nếu không, app có thể ghi đè file dữ liệu khi thoát.')
console.log('')
console.log('Cách chạy thử (TÙY CHỌN A — tôi tự lái CDP):')
console.log('  1) npm run build')
console.log('  2) npx electron out/main/index.js --remote-debugging-port=9222')
console.log('  3) node scripts/test-956-drive.cjs   (tự chạy luồng + in log chẩn đoán)')
console.log('')
console.log('Cách chạy thử (TÙY CHỌN B — tự chạy trong app):')
console.log('  1) npm run dev  →  mở trang Tài khoản')
console.log('  2) Lọc trạng thái Checkpoint → chọn dòng TEST-956 → bấm "Giải checkpoint" trên thanh công cụ')
console.log('  3) Mở trang Nhật ký và gửi lại các dòng log (đặc biệt dòng "Chẩn đoán tường 956")')

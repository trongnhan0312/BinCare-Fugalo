// Lái app chạy luồng giải checkpoint 956 cho acc test rồi in kết quả + log (kèm chẩn đoán DOM).
// Yêu cầu: app đang mở với cổng CDP 9222:
//   npm run build
//   npx electron out/main/index.js --remote-debugging-port=9222
// Chạy:  node scripts/test-956-drive.cjs [accId]
const { chromium } = require('playwright-core')

const CDP = process.env.CDP || 'http://127.0.0.1:9222'
const ACCOUNT_ID = process.argv[2] || 'acc_test_956'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  // 1) Kết nối CDP (chờ tối đa ~30s)
  let browser = null
  for (let i = 0; i < 30; i++) {
    try {
      browser = await chromium.connectOverCDP(CDP)
      break
    } catch {
      await wait(1000)
    }
  }
  if (!browser) {
    console.log('FAIL: không kết nối được CDP ' + CDP + ' — hãy mở app với --remote-debugging-port=9222')
    process.exit(1)
  }

  // 2) Tìm cửa sổ app (trang có window.api)
  let page = null
  for (let i = 0; i < 20; i++) {
    const pages = browser.contexts().flatMap((c) => c.pages()).filter((p) => !p.isClosed())
    for (const p of pages) {
      const ok = await p.evaluate(() => typeof window !== 'undefined' && typeof window.api !== 'undefined').catch(() => false)
      if (ok) {
        page = p
        break
      }
    }
    if (page) break
    await wait(1000)
  }
  if (!page) {
    console.log('FAIL: không tìm thấy cửa sổ app (cần app có window.api — cửa sổ BinCare)')
    process.exit(1)
  }
  console.log('App page:', page.url())

  // 3) Gắn bộ thu log TRƯỚC khi chạy luồng
  await page.evaluate(() => {
    window.__t956Logs = []
    window.__t956Off = window.api.on('log', (e) => {
      window.__t956Logs.push(`[${new Date(e.time).toLocaleTimeString('vi-VN')}] [${e.level}] ${e.message}`)
    })
  })

  console.log(`Đang chạy giải checkpoint cho acc ${ACCOUNT_ID} — cửa sổ Chrome sẽ mở ra, chờ xử lý...`)
  const result = await page.evaluate((id) => window.api.accounts.resolveCheckpointMany([id]), ACCOUNT_ID)

  const logs = await page.evaluate(() => {
    if (typeof window.__t956Off === 'function') window.__t956Off()
    return window.__t956Logs || []
  })

  console.log('\n===== KẾT QUẢ =====')
  console.log(JSON.stringify(result, null, 2))
  console.log('\n===== LOG (chi tiết) =====')
  console.log(logs.join('\n'))
  process.exit(0)
})().catch((err) => {
  console.error('LỖI:', err)
  process.exit(2)
})

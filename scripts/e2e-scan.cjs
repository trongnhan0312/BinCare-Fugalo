// E2E kiểm tra chức năng "Quét thông tin": kết nối tới app đang chạy (CDP 9222),
// chọn acc đầu tiên, bấm Quét thông tin, so sánh bảng trước/sau.
const { chromium } = require('playwright-core')

const CDP = 'http://127.0.0.1:9222'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  let browser = null
  for (let i = 0; i < 20; i++) {
    try {
      browser = await chromium.connectOverCDP(CDP)
      break
    } catch {
      await wait(1000)
    }
  }
  if (!browser) {
    console.log('FAIL: khong ket noi duoc CDP')
    process.exit(1)
  }

  let page = null
  for (let i = 0; i < 15; i++) {
    page = browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((p) => (p.url() || '').includes('index.html'))
    if (page) break
    await wait(1000)
  }
  if (!page) {
    console.log('FAIL: khong tim thay cua so app')
    process.exit(1)
  }
  console.log('App page:', page.url())

  const consoleErrors = []
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text())
  })
  page.on('pageerror', (e) => consoleErrors.push(String(e)))

  // Chờ app hydrate xong
  await page.waitForSelector('.nav-item', { timeout: 30000 })

  // Vào trang Tài khoản
  await page.locator('.nav-item:has-text("Tài khoản")').click()
  await page.waitForSelector('table.data-table tbody tr', { timeout: 30000 })
  await wait(1500)

  const readCells = async (row) => {
    const cells = await row.locator('td').allInnerTexts()
    return cells.map((c) => c.replace(/\s+/g, ' ').trim())
  }

  const rows = page.locator('table.data-table tbody tr')
  const n = await rows.count()
  console.log('So dong trong bang:', n)
  if (n === 0) {
    console.log('FAIL: bang trong — khong co acc nao de quet')
    process.exit(1)
  }

  // Header cột để map vị trí dữ liệu
  const headers = await page
    .locator('table.data-table thead th')
    .allInnerTexts()
    .then((hs) => hs.map((h) => h.replace(/\s+/g, ' ').trim()))
  console.log('HEADER:', JSON.stringify(headers))

  const firstRow = rows.first()
  const before = await readCells(firstRow)
  console.log('DONG 1 — TRUOC QUET:', JSON.stringify(before))

  // Chọn dòng 1 (tích checkbox ở ô đầu) — kiểm tra sel-area xuất hiện, thử lại nếu chưa
  const cb = firstRow.locator('td input[type="checkbox"]').first()
  await cb.click({ force: true })
  let selArea = page.locator('.sel-area')
  let selBtns = []
  for (let i = 0; i < 10; i++) {
    await wait(500)
    if ((await selArea.count()) > 0) {
      selBtns = await selArea.locator('button').allInnerTexts().catch(() => [])
      console.log('sel-area XUAT HIEN, buttons:', JSON.stringify(selBtns.map((b) => b.replace(/\s+/g, ' ').trim())))
      break
    }
  }
  if ((await selArea.count()) === 0) {
    console.log('sel-area CHUA XUAT HIEN — thu click vao than dong thay cho checkbox')
    await firstRow.click({ position: { x: 120, y: 15 } })
    for (let i = 0; i < 10; i++) {
      await wait(500)
      if ((await selArea.count()) > 0) break
    }
  }
  console.log('sel-area count cuoi cung:', await selArea.count())

  // Bấm nút "Quét thông tin (1)" trên thanh công cụ
  const scanBtn = page.locator('.sel-area button:has-text("Quét thông tin")').first()
  let clicked = false
  for (let i = 0; i < 10; i++) {
    if ((await scanBtn.count()) > 0) {
      await scanBtn.click()
      clicked = true
      break
    }
    await wait(500)
  }
  if (!clicked) {
    console.log('FAIL: khong thay nut Quét thông tin trong .sel-area')
    process.exit(1)
  }
  console.log('Da bam Quét thông tin — dang cho ket qua (co the mat 1-3 phut)...')

  // Chờ toast kết quả (thành công hoặc thất bại đều có toast)
  let toastText = ''
  try {
    const toast = page.locator('.toasts .toast').first()
    await toast.waitFor({ timeout: 300000 })
    toastText = (await toast.innerText()).replace(/\s+/g, ' ').trim()
    console.log('TOAST:', toastText)
  } catch {
    console.log('Khong thay toast sau 300s')
  }

  // Chờ bảng refresh (doScanInfoMany gọi refresh() sau khi xong)
  await wait(4000)

  const after = await readCells(firstRow)
  console.log('DONG 1 — SAU QUET:', JSON.stringify(after))

  console.log('--- console errors ---')
  consoleErrors.slice(0, 10).forEach((e) => console.log(e))
  console.log('--- xong (app van dang mo de ban kiem tra) ---')
  process.exit(0)
})().catch((e) => {
  console.error('ERROR:', e)
  process.exit(1)
})

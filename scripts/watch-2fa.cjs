// Kích hoạt scan qua 9222, quan sát scan browser 9223: dump mọi trang accountscenter/login mà
// luồng 2FA mở (URL/title/body), để biết app thực sự gặp gì khi đọc 2FA.
const { chromium } = require('playwright-core')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const app = await chromium.connectOverCDP('http://127.0.0.1:9222')
  const page = app.contexts().flatMap((c) => c.pages()).find((p) => (p.url() || '').includes('index.html'))
  await page.waitForSelector('.nav-item', { timeout: 30000 })
  await page.locator('.nav-item:has-text("Tài khoản")').click()
  await page.waitForSelector('table.data-table tbody tr', { timeout: 30000 })
  await wait(1000)
  let scanBtn = page.locator('.sel-area button:has-text("Quét thông tin")').first()
  for (let i = 0; i < 6; i++) {
    if ((await scanBtn.count()) > 0) break
    await wait(500)
  }
  if ((await scanBtn.count()) === 0) {
    const firstRow = page.locator('table.data-table tbody tr').first()
    await firstRow.locator('td input[type="checkbox"]').first().click({ force: true })
    for (let i = 0; i < 10; i++) {
      scanBtn = page.locator('.sel-area button:has-text("Quét thông tin")').first()
      if ((await scanBtn.count()) > 0) break
      await wait(500)
    }
  }
  if ((await scanBtn.count()) === 0) {
    console.log('FAIL: khong thay nut quet')
    process.exit(1)
  }
  await scanBtn.click()
  console.log('>>> Da bam Quét thông tin. Theo doi luong 2FA (accountscenter/login)...')

  let scan = null
  for (let i = 0; i < 20; i++) {
    try {
      scan = await chromium.connectOverCDP('http://127.0.0.1:9223')
      break
    } catch {
      await wait(1000)
    }
  }
  if (!scan) {
    console.log('FAIL: khong ket noi duoc 9223')
    process.exit(1)
  }

  let lastSig = ''
  let clicked = false
  const start = Date.now()
  while (Date.now() - start < 150000) {
    const pages = scan.contexts().flatMap((c) => c.pages()).filter((p) => !p.isClosed())
    for (const sp of pages) {
      const url = sp.url()
      if (!/accountscenter/.test(url)) continue
      const d = await sp
        .evaluate(() => {
          const body = (document.body ? document.body.innerText : '') || ''
          const switches = Array.from(document.querySelectorAll('[role="switch"], [role="checkbox"]')).map((el) => el.getAttribute('aria-checked')).slice(0, 8)
          return { title: document.title, body: body.slice(0, 900), switches }
        })
        .catch(() => null)
      if (!d) continue
      const sig = `${url.slice(0, 80)} | T:${JSON.stringify(d.title.slice(0, 40))} | sw:${JSON.stringify(d.switches)} | ${JSON.stringify(d.body.slice(0, 140))}`
      if (sig !== lastSig) {
        console.log(`[t+${Math.round((Date.now() - start) / 1000)}s] ${sig}`)
        lastSig = sig
      }
      // Khi trang two_factor hiện danh sách tài khoản → click vào acc để xem trạng thái 2FA
      if (!clicked && url.includes('two_factor') && (d.body.includes('Hồ Thi Ninh') || d.body.includes('Chọn tài khoản'))) {
        await wait(1500)
        clicked = true
        console.log('>>> Click vao dong tai khoan...')
        const row = sp.locator('text=Hồ Thi Ninh').first()
        if ((await row.count()) > 0) {
          await row.click({ force: true }).catch(() => undefined)
        } else {
          await sp.mouse.click(400, 400).catch(() => undefined)
        }
        // Dump mọi trang sau click (URL có thể rời accountscenter)
        for (let i = 0; i < 12; i++) {
          await wait(3000)
          const all = scan.contexts().flatMap((c) => c.pages()).filter((p) => !p.isClosed())
          for (const pp of all) {
            const dd = await pp
              .evaluate(() => {
                const body = (document.body ? document.body.innerText : '') || ''
                const switches = Array.from(document.querySelectorAll('[role="switch"], [role="checkbox"]')).map((el) => el.getAttribute('aria-checked')).slice(0, 8)
                return { title: document.title, body: body.slice(0, 900), switches }
              })
              .catch(() => null)
            if (!dd) continue
            console.log(`[t+${Math.round((Date.now() - start) / 1000)}s] ${pp.url().slice(0, 90)} | T:${JSON.stringify(dd.title.slice(0, 45))} | sw:${JSON.stringify(dd.switches)} | ${JSON.stringify(dd.body.slice(0, 160))}`)
          }
        }
        console.log('>>> xong dump sau click')
        process.exit(0)
      }
    }
    await wait(2000)
  }
  console.log('>>> het gio')
  process.exit(0)
})().catch((e) => {
  console.error('ERROR:', e)
  process.exit(1)
})

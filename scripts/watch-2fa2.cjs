// Watcher nâng cấp: kích hoạt scan qua 9222, quan sát scan browser 9223.
// - Dump TOÀN BỘ body trang chọn tài khoản 2FA (tín hiệu "thiết lập" = TẮT, "quản lý/Bật" = BẬT)
// - Click vào tài khoản rồi poll liên tục MỌI trang (không lọc URL), log cả lỗi evaluate.
const { chromium } = require('playwright-core')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

async function dumpPage(sp, tag) {
  const url = sp.url()
  let info = { title: '', body: '', switches: [] }
  try {
    info = await sp.evaluate(() => {
      const body = (document.body ? document.body.innerText : '') || ''
      const switches = Array.from(document.querySelectorAll('[role="switch"], [role="checkbox"]'))
        .map((el) => el.getAttribute('aria-checked'))
        .slice(0, 8)
      return { title: document.title, body, switches }
    })
  } catch (e) {
    console.log(`[${tag}] EVAL-ERR ${url.slice(0, 80)}: ${e.message.slice(0, 80)}`)
    return
  }
  console.log(`[${tag}] ${url.slice(0, 100)} | T:${JSON.stringify(info.title.slice(0, 60))} | sw:${JSON.stringify(info.switches)}`)
  console.log(`[${tag}] BODY(2000): ${JSON.stringify(info.body.slice(0, 2000))}`)
}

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
  console.log('>>> Da bam Quét thông tin.')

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

  const start = Date.now()
  let clicked = false
  while (Date.now() - start < 170000) {
    const pages = scan.contexts().flatMap((c) => c.pages()).filter((p) => !p.isClosed())
    for (const sp of pages) {
      const url = sp.url() || ''
      if (!/accountscenter/i.test(url)) continue
      // Trang chọn tài khoản 2FA → dump đầy đủ trước khi click
      if (!clicked && /two_factor/i.test(url)) {
        await dumpPage(sp, 'PICKER')
        // Tìm dòng tài khoản: click vào phần tử chứa "Hồ Thi Ninh" hoặc text "thiết lập"
        const targets = ['Hồ Thi Ninh']
        let clickedEl = false
        for (const t of targets) {
          const loc = sp.locator(`text=${t}`).first()
          if ((await loc.count()) > 0) {
            await wait(1200)
            await loc.click({ force: true, timeout: 8000 }).catch((e) => console.log('CLICK-ERR:', e.message.slice(0, 100)))
            clickedEl = true
            break
          }
        }
        if (!clickedEl) {
          await sp.mouse.click(420, 480).catch(() => undefined)
        }
        clicked = true
        console.log('>>> Da click vao tai khoan. Poll moi trang 1.5s...')
        // Poll mọi trang sau click
        for (let i = 0; i < 26; i++) {
          await wait(1500)
          const all = scan.contexts().flatMap((c) => c.pages()).filter((p) => !p.isClosed())
          for (const pp of all) {
            await dumpPage(pp, `AFTER${i}`)
          }
        }
        console.log('>>> xong dump sau click')
        process.exit(0)
      }
    }
    await wait(1500)
  }
  console.log('>>> het gio')
  process.exit(0)
})().catch((e) => {
  console.error('ERROR:', e)
  process.exit(1)
})

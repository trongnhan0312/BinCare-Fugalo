// Watcher 3: dùng raw CDP /json/list để thấy MỌI target của scan browser (9223), connect playwright
// mới mỗi lần dump → bắt được trang sau khi click vào tài khoản trong trang chọn 2FA.
const { chromium } = require('playwright-core')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

async function listPages() {
  try {
    const r = await fetch('http://127.0.0.1:9223/json/list')
    return await r.json()
  } catch {
    return []
  }
}

async function dumpUrl(url) {
  try {
    const c = await chromium.connectOverCDP('http://127.0.0.1:9223')
    const pages = c.contexts().flatMap((x) => x.pages()).filter((p) => !p.isClosed())
    for (const p of pages) {
      if (p.url() === url || url.startsWith(p.url()) || p.url().startsWith(url)) {
        const info = await p
          .evaluate(() => {
            const body = (document.body ? document.body.innerText : '') || ''
            const sw = Array.from(document.querySelectorAll('[role="switch"], [role="checkbox"]')).map((el) => el.getAttribute('aria-checked')).slice(0, 8)
            return { title: document.title, body, sw }
          })
          .catch(() => null)
        await c.close()
        return info
      }
    }
    await c.close()
    return null
  } catch (e) {
    return { err: e.message }
  }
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
    await page.locator('table.data-table tbody tr').first().locator('td input[type="checkbox"]').first().click({ force: true })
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
  console.log('>>> Da bam Quét thông tin. Cho trang two_factor...')

  const start = Date.now()
  let pickerUrl = null
  while (Date.now() - start < 120000) {
    const list = await listPages()
    const tf = list.find((t) => t.type === 'page' && /two_factor/i.test(t.url || ''))
    if (tf) {
      pickerUrl = tf.url
      break
    }
    await wait(1500)
  }
  if (!pickerUrl) {
    console.log('FAIL: khong thay trang two_factor')
    process.exit(1)
  }
  console.log(`[t+${Math.round((Date.now() - start) / 1000)}s] PICKER URL: ${pickerUrl}`)
  const picker = await dumpUrl(pickerUrl)
  console.log('PICKER TITLE:', picker && picker.title)
  console.log('PICKER BODY(1200):', picker ? JSON.stringify(picker.body.slice(0, 1200)) : picker)

  // Click vào tài khoản trong trang picker
  const c = await chromium.connectOverCDP('http://127.0.0.1:9223')
  const pages = c.contexts().flatMap((x) => x.pages()).filter((p) => !p.isClosed())
  const pickerPage = pages.find((p) => /two_factor/i.test(p.url() || ''))
  if (!pickerPage) {
    console.log('FAIL: khong tim thay picker page object')
    process.exit(1)
  }
  await wait(1200)
  const target = pickerPage.locator('text=Hồ Thi Ninh').first()
  if ((await target.count()) > 0) await target.click({ force: true, timeout: 8000 }).catch((e) => console.log('CLICK-ERR:', e.message.slice(0, 120)))
  else await pickerPage.mouse.click(420, 480).catch(() => undefined)
  console.log('>>> Da click. Theo doi moi target 1.5s x 30...')

  const seen = new Set()
  for (let i = 0; i < 30; i++) {
    await wait(1500)
    const list = await listPages()
    for (const t of list) {
      if (t.type !== 'page') continue
      const u = (t.url || '').split('?')[0]
      if (seen.has(u)) continue
      seen.add(u)
      console.log(`[t+${Math.round((Date.now() - start) / 1000)}s] NEW PAGE: ${t.url}`)
      const d = await dumpUrl(t.url)
      if (d && !d.err) {
        console.log('   TITLE:', d.title)
        console.log('   SW:', JSON.stringify(d.sw))
        console.log('   BODY(1500):', JSON.stringify(d.body.slice(0, 1500)))
      } else {
        console.log('   dump-err:', d && d.err)
      }
    }
  }
  console.log('>>> xong')
  process.exit(0)
})().catch((e) => {
  console.error('ERROR:', e)
  process.exit(1)
})

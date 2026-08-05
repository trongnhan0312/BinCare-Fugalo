// Chẩn đoán: mở trang Account Center "two_step_verification" bằng phiên thật của acc,
// dump URL/title/body/switches; nếu có màn hình nhập lại mật khẩu thì điền mật khẩu và dump tiếp.
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

const p = path.join(process.env.APPDATA, 'bincare', 'bincare-data.json')
const d = JSON.parse(fs.readFileSync(p, 'utf8'))
const acc = d.accounts.find((a) => a.uid === '61573599991269')
if (!acc) {
  console.log('Khong thay acc')
  process.exit(1)
}
const cookies = acc.cookies.map((c) => ({
  name: c.name,
  value: c.value,
  domain: c.domain.startsWith('.') ? c.domain.slice(1) : c.domain,
  path: c.path || '/',
  httpOnly: !!c.httpOnly,
  secure: !!c.secure,
  sameSite: c.sameSite === 'None' ? 'Lax' : c.sameSite
}))

async function dump(page, label) {
  const d2 = await page
    .evaluate(() => {
      const body = (document.body ? document.body.innerText : '') || ''
      const switches = Array.from(document.querySelectorAll('[role="switch"], [role="checkbox"]'))
        .map((el) => ({
          checked: el.getAttribute('aria-checked'),
          text: (el.closest('[role="row"], li, div')?.textContent || '').trim().slice(0, 80)
        }))
        .slice(0, 10)
      const passInputs = Array.from(document.querySelectorAll('input[type="password"], input[name="password"]')).map((i) => i.name || i.type)
      return { url: location.href, title: document.title, body: body.slice(0, 2500), switches, passInputs }
    })
    .catch(() => null)
  if (!d2) return
  console.log('\n--- ' + label + ' ---')
  console.log('URL:', d2.url)
  console.log('TITLE:', JSON.stringify(d2.title))
  console.log('SWITCHES:', JSON.stringify(d2.switches))
  console.log('PASSWORD INPUTS:', JSON.stringify(d2.passInputs))
  console.log('BODY:', JSON.stringify(d2.body))
  return d2
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: false, timeout: 60000 })
  const ctx = await browser.newContext()
  await ctx.addCookies(cookies)
  const page = await ctx.newPage()
  page.setDefaultTimeout(20000)

  // Vào facebook.com trước để xác lập phiên, rồi mới sang Account Center
  await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => undefined)
  await wait(4000)
  await dump(page, 'TRANG CHU facebook.com')

  const url = 'https://accountscenter.facebook.com/password_and_security/two_factor/'
  console.log('\n\n================ NAV Account Center:', url, '================')
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch((e) => console.log('goto err:', e.message))
  await wait(5000)
  const first = await dump(page, 'SAU NAV (5s)')

  // Nếu bị đưa về form đăng nhập (nhập lại mật khẩu) → điền UID + mật khẩu để tiếp tục
  if (first && first.passInputs.length > 0 && acc.fbPassword) {
    const identifier = acc.uid || acc.email || ''
    console.log('\n>>> Man hinh nhap lai mat khau — dang dien [' + identifier + '] + mat khau...')
    const emailInput = page.locator('#email, #m_login_email, input[name="email"], input[name="login_email"]').first()
    if ((await emailInput.count()) > 0) {
      await emailInput.fill(identifier).catch(() => undefined)
    }
    const pw = page.locator('#pass, #m_login_password, input[type="password"]').first()
    await pw.fill(acc.fbPassword).catch(() => undefined)
    await wait(800)
    await page.keyboard.press('Enter').catch(() => undefined)
    await wait(8000)
    await dump(page, 'SAU KHI DIEN UID + MAT KHAU (8s)')
    // Có thể còn bước 2FA/continue — đợi thêm rồi dump lần nữa
    await wait(6000)
    const twoFa = await dump(page, 'SAU THEM 6s')
    if (twoFa && (twoFa.body.includes('Chọn tài khoản') || twoFa.title.toLowerCase().includes('two') || twoFa.body.includes('Hồ Thi Ninh'))) {
      // Click vào dòng tài khoản để vào trang 2FA của chính acc
      const row = page.locator('[role="button"]:has-text("Hồ Thi Ninh"), li:has-text("Hồ Thi Ninh"), div[role="row"]:has-text("Hồ Thi Ninh")').first()
      console.log('\n>>> Click vao dong tai khoan "Hồ Thi Ninh"...')
      if ((await row.count()) > 0) {
        await row.click({ force: true }).catch(() => undefined)
        await wait(7000)
        await dump(page, 'TRANG 2FA CUA ACC (sau khi chon tai khoan)')
      } else {
        console.log('>>> Khong tim thay dong tai khoan de click — thu click theo text gan nhat')
        const alt = page.locator('text=Hồ Thi Ninh').first()
        await alt.click({ force: true }).catch(() => undefined)
        await wait(7000)
        await dump(page, 'TRANG 2FA CUA ACC (click text)')
      }
    }
  }
  await browser.close()
  process.exit(0)
})().catch((e) => {
  console.error('ERROR:', e)
  process.exit(1)
})

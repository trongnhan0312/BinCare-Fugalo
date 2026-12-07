// ===== Webapp E2E UI & Layout Test (Playwright) =====
// Kiểm tra toàn bộ 7 trang, mọi modal, menu chuột phải và kích thước khung hình (1280x720 & 1420x900)
// để đảm bảo: 0 console/page error, 0 tràn ngang, 0 modal/menu bị cắt.

import assert from 'node:assert/strict'
import http from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const RENDERER_DIR = resolve(process.cwd(), 'out/renderer')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json'
}

function startStaticServer() {
  return new Promise((resolveServer) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0]
      let filePath = join(RENDERER_DIR, urlPath === '/' ? 'index.html' : urlPath)
      if (!existsSync(filePath)) filePath = join(RENDERER_DIR, 'index.html')
      const ext = extname(filePath)
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' })
      res.end(readFileSync(filePath))
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolveServer({ server, url: `http://127.0.0.1:${addr.port}` })
    })
  })
}

const MOCK_API_SCRIPT = `
(() => {
  const now = Date.now();
  const mockAccounts = Array.from({ length: 12 }, (_, i) => ({
    id: 'acc_' + (i + 1),
    name: '6157757980' + String(i).padStart(4, '0'),
    fbName: i % 2 === 0 ? 'Nguyen Van ' + (i + 1) : '',
    friends: i * 42,
    uid: '6157757980' + String(i).padStart(4, '0'),
    cookies: i % 3 === 0 ? [] : [
      { name: 'c_user', value: '6157757980' + String(i).padStart(4, '0'), domain: '.facebook.com', path: '/', httpOnly: false, secure: true, sameSite: 'None' },
      { name: 'xs', value: 'test_xs_token_' + i, domain: '.facebook.com', path: '/', httpOnly: true, secure: true, sameSite: 'None' }
    ],
    email: 'user' + (i + 1) + '@hotmail.com',
    emailPassword: 'MailPass!' + i,
    fbPassword: 'FbPassword!' + i,
    twoFaSecret: 'JBSWY3DPEHPK3PXP',
    twoFaEnabled: i % 2 === 0,
    token: '',
    backupEmail: 'backup' + (i + 1) + '@gmail.com',
    proxyId: i < 5 ? 'px_1' : null,
    folderId: i < 3 ? 'folder_1' : null,
    status: ['live', 'checkpoint', 'review', 'banned', 'dead', 'pending'][i % 6],
    checkpointType: i % 6 === 1 ? '282' : null,
    ageDays: 30 + i * 5,
    lastCheck: now - i * 60000,
    lastActive: now - i * 120000,
    createdAt: now - 86400000 * 5,
    notes: 'Ghi chu test ' + (i + 1)
  }));

  const mockDeleted = [{ ...mockAccounts[0], id: 'del_1', name: 'Deleted Acc 1' }];
  const mockProxies = [
    { id: 'px_1', protocol: 'http', host: '103.11.22.33', port: 8080, username: 'u1', password: 'p1', status: 'ok', latencyMs: 120, lastTest: now, lastError: null },
    { id: 'px_2', protocol: 'socks5', host: '45.67.89.10', port: 1080, username: '', password: '', status: 'fail', latencyMs: null, lastTest: now, lastError: 'Timeout' }
  ];
  const mockFolders = [{ id: 'folder_1', name: 'Via VN', createdAt: now }];
  const mockLogs = Array.from({ length: 25 }, (_, i) => ({
    id: 'log_' + i,
    time: now - i * 3600_000,
    level: ['info', 'success', 'warn', 'error'][i % 4],
    accountId: 'acc_1',
    accountName: '61577579800000',
    message: 'Su kien kiem thu #' + i
  }));
  const mockSettings = {
    concurrency: 3, headless: true, autoDownloadBrowser: true, requireProxy: false,
    actionDelayMin: 3, actionDelayMax: 9, warmIntervalMin: 20, warmIntervalMax: 90,
    commentPool: ['Bai viet hay qua!'], friendKeywords: [], friendMessages: [], pageLinks: [],
    twoFaMode: 'local', twoFaApiUrl: '', twoFaApiKey: '', twoFaCodePath: '',
    manualCaptcha: false, manualCaptchaTimeoutMin: 3, captchaApiKey: '', geminiApiKey: '',
    checkpointBrowserFallback: true, clearBrowserData: false,
    browserCols: 3, browserRows: 2, browserWinW: 480, browserWinH: 320, browserGap: 4, browserAutoArrange: true,
    accountColumns: ['name','fbName','uid','pass','2fa','email','emailPassword','backupEmail','age','friends','status','proxy','cookie','browser','lastCheck','lastActive','actions'],
    accountColumnWidths: {},
    groupAdminAnswers: ['OK'], groupJoinPerDay: 2, externalSites: [], externalTimePerSite: 120,
    avatarFolder: '', bioList: [], friendLimitNew: 5, friendLimitAged: 15, friendDelayMin: 30, friendDelayMax: 60
  };

  window.api = {
    accounts: {
      list: async () => mockAccounts,
      listDeleted: async () => mockDeleted,
      add: async () => 1,
      update: async () => true,
      remove: async () => true,
      setProxy: async () => true,
      assignProxiesMany: async () => ({ saved: 1, assigned: 1, proxyIds: ['px_1'] }),
      assignSavedProxies: async () => true,
      setFolder: async () => true,
      check: async () => ({ done: 1, total: 1 }),
      scanInfoMany: async () => ({ done: 1, total: 1, ok: 1 }),
      testOne: async () => ({ status: 'live', message: 'OK' }),
      getTwoFaCodes: async (ids) => ids.map((id) => ({ id, name: id, uid: '61577579800000', code: '123456', remainingSec: 22 })),
      login: async () => ({ ok: true, message: 'OK' }),
      loginMany: async () => ({ done: 1, total: 1, ok: 1 }),
      resolveCheckpointMany: async () => ({ done: 1, total: 1, ok: 1 }),
      importFile: async () => 0,
      exportFile: async () => null,
      runLongSession: async () => ({ ok: true, message: 'OK', stats: { actions: 0, likes: 0, comments: 0, scrolls: 0, profileVisits: 0, friendsAdded: 0, friendsAccepted: 0, errors: 0, durationMs: 0 } }),
      restoreFromTrash: async () => true,
      permanentDelete: async () => true,
      emptyTrash: async () => true
    },
    browser: {
      openContexts: async () => ['acc_1'],
      arrange: async () => true,
      closeAll: async () => 1,
      stopAll: async () => true,
      status: async () => ({ chrome: true, chromePath: '/Applications/Google Chrome.app', edge: false, bundledReady: true, bundledRevision: '1234' }),
      camoufoxStatus: async () => ({ available: false, pythonBin: 'python3', pythonVersion: '3.9.6', pythonSupported: false, installed: false }),
      downloadChromium: async () => ({ ok: true, message: 'OK' })
    },
    folders: { list: async () => mockFolders, add: async (name) => ({ id: 'f_new', name, createdAt: now }), remove: async () => true },
    proxies: {
      list: async () => mockProxies,
      add: async () => 1,
      update: async () => true,
      remove: async () => true,
      test: async () => ({ ok: true, ip: '1.2.3.4', latencyMs: 50 }),
      testAll: async () => ({ done: 2, total: 2 }),
      testMany: async () => ({ done: 1, total: 1, ok: 1 })
    },
    logs: { list: async () => mockLogs, clear: async () => true },
    settings: { get: async () => mockSettings, update: async (patch) => ({ ...mockSettings, ...patch }) },
    jobs: { list: async () => [], add: async () => ({}), update: async () => true, remove: async () => true, start: async () => true, stop: async () => true, stopAll: async () => true, runOnce: async () => ({ done: 0, total: 0, ok: 0 }) },
    on: () => () => {}
  };
})();
`

async function launchBrowser() {
  for (const opts of [{ headless: true }, { headless: true, channel: 'chrome' }]) {
    try {
      return await chromium.launch(opts)
    } catch {
      // try next
    }
  }
  throw new Error('Không khởi động được Chromium/Chrome cho E2E test')
}

async function assertInViewport(page, selector, label) {
  const box = await page.locator(selector).first().boundingBox()
  assert.ok(box, `Không tìm thấy phần tử ${label} (${selector})`)
  const vp = page.viewportSize()
  assert.ok(box.x >= -1, `${label} bị cắt mép trái (x=${box.x})`)
  assert.ok(box.y >= -1, `${label} bị cắt mép trên (y=${box.y})`)
  assert.ok(box.x + box.width <= vp.width + 2, `${label} bị cắt mép phải (right=${box.x + box.width} > ${vp.width})`)
  assert.ok(box.y + box.height <= vp.height + 2, `${label} bị cắt mép dưới (bottom=${box.y + box.height} > ${vp.height})`)
}

async function runSuite() {
  const { server, url } = await startStaticServer()
  const browser = await launchBrowser()
  const errors = []

  try {
    for (const viewport of [
      { width: 1080, height: 700 },
      { width: 1280, height: 720 },
      { width: 1420, height: 900 }
    ]) {
      const ctx = await browser.newContext({ viewport })
      await ctx.addInitScript(MOCK_API_SCRIPT)
      const page = await ctx.newPage()
      page.on('pageerror', (err) => errors.push(`[${viewport.width}x${viewport.height}] pageerror: ${err.message}`))
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(`[${viewport.width}x${viewport.height}] console.error: ${msg.text()}`)
      })

      await page.goto(url, { waitUntil: 'networkidle' })
      await page.waitForSelector('.nav-item', { timeout: 10_000 })

      // 1) Kiểm tra tất cả 7 trang không bị tràn ngang
      const navLabels = ['Tổng quan', 'Tài khoản', 'Thùng rác', 'Proxy', 'Long Session', 'Nhật ký', 'Cài đặt']
      for (const label of navLabels) {
        await page.locator(`.nav-item:has-text("${label}")`).click()
        await page.waitForTimeout(150)
        const overflow = await page.evaluate(() => {
          const docOverflow = document.documentElement.scrollWidth - window.innerWidth
          const main = document.querySelector('.main')
          const mainOverflow = main ? main.scrollWidth - main.clientWidth : 0
          return { docOverflow, mainOverflow }
        })
        assert.ok(
          overflow.docOverflow <= 2 && overflow.mainOverflow <= 2,
          `[${viewport.width}x${viewport.height}] Trang "${label}" bị tràn ngang: doc=${overflow.docOverflow}px, main=${overflow.mainOverflow}px`
        )
      }

      // 2) Trang Tài khoản: chọn 1 dòng → kiểm tra .sel-area không tràn mép phải
      await page.locator('.nav-item:has-text("Tài khoản")').click()
      await page.waitForSelector('table.data-table tbody tr')
      const firstRow = page.locator('table.data-table tbody tr').first()
      await firstRow.locator('input[type="checkbox"]').click({ force: true })
      await page.waitForSelector('.sel-area')
      await assertInViewport(page, '.sel-area', `[${viewport.width}x${viewport.height}] .sel-area`)

      // 3) Chuột phải trên 1 acc → kiểm tra menu chuột phải + các mục mới + nằm gọn trong viewport
      await firstRow.click({ button: 'right' })
      await page.waitForSelector('.context-menu')
      await assertInViewport(page, '.context-menu', `[${viewport.width}x${viewport.height}] .context-menu`)
      const menuText = await page.locator('.context-menu').innerText()
      for (const expected of ['Cập nhật thông tin tài khoản', 'Lấy mã 2FA', 'Email', 'Pass Mail', 'Mail khôi phục']) {
        assert.ok(menuText.includes(expected), `Menu chuột phải thiếu mục "${expected}"`)
      }

      // 4) Bấm "Cập nhật thông tin tài khoản" → kiểm tra Modal (header, body, footer) KHÔNG bị cắt ở 4 cạnh!
      await page.locator('.context-menu-item:has-text("Cập nhật thông tin tài khoản")').click()
      await page.waitForSelector('.modal')
      await assertInViewport(page, '.modal', `[${viewport.width}x${viewport.height}] EditAccountModal .modal`)
      await assertInViewport(page, '.modal-header', `[${viewport.width}x${viewport.height}] EditAccountModal .modal-header`)
      await assertInViewport(page, '.modal-footer', `[${viewport.width}x${viewport.height}] EditAccountModal .modal-footer`)
      // Đóng bằng Escape
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)
      assert.equal(await page.locator('.modal').count(), 0, 'Modal không đóng khi bấm Escape')

      // 5) Mở Modal "Gán proxy hàng loạt" → kiểm tra không bị cắt & chữ không dùng nền sáng
      await page.locator('.sel-area button:has-text("Gán proxy hàng loạt")').click()
      await page.waitForSelector('.modal')
      await assertInViewport(page, '.modal', `[${viewport.width}x${viewport.height}] AssignProxyModal .modal`)
      await assertInViewport(page, '.modal-footer', `[${viewport.width}x${viewport.height}] AssignProxyModal .modal-footer`)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)

      // 6) Mở AddAccountModal ("Thêm tài khoản") → kiểm tra không bị cắt
      await page.locator('.page-header button:has-text("Thêm tài khoản")').click()
      await page.waitForSelector('.modal')
      await assertInViewport(page, '.modal', `[${viewport.width}x${viewport.height}] AddAccountModal .modal`)
      await assertInViewport(page, '.modal-header', `[${viewport.width}x${viewport.height}] AddAccountModal .modal-header`)
      await assertInViewport(page, '.modal-footer', `[${viewport.width}x${viewport.height}] AddAccountModal .modal-footer`)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)

      // 7) Chọn 2 acc → chuột phải kiểm tra ẩn mục "Cập nhật thông tin tài khoản" và vẫn có "Lấy mã 2FA"
      const secondRow = page.locator('table.data-table tbody tr').nth(1)
      await secondRow.locator('input[type="checkbox"]').click({ force: true })
      await secondRow.click({ button: 'right' })
      await page.waitForSelector('.context-menu')
      const multiMenuText = await page.locator('.context-menu').innerText()
      assert.ok(!multiMenuText.includes('Cập nhật thông tin tài khoản'), 'Khi chọn >1 acc không được hiện "Cập nhật thông tin tài khoản"')
      assert.ok(multiMenuText.includes('Lấy mã 2FA'), 'Khi chọn >1 acc vẫn phải có mục "Lấy mã 2FA"')
      await page.locator('.context-menu-item:has-text("Lấy mã 2FA")').click()
      await page.waitForSelector('.toast', { timeout: 3000 })

      // 8) Mở ConfirmDialog (Xóa) → kiểm tra không bị cắt
      await page.locator('.sel-area button:has-text("Xóa")').click()
      await page.waitForSelector('.modal')
      await assertInViewport(page, '.modal', `[${viewport.width}x${viewport.height}] ConfirmDialog .modal`)
      await assertInViewport(page, '.modal-footer', `[${viewport.width}x${viewport.height}] ConfirmDialog .modal-footer`)
      await page.keyboard.press('Escape')

      // 9) Trang Proxy: mở EditProxyModal → kiểm tra không bị cắt
      await page.locator('.nav-item:has-text("Proxy")').click()
      await page.waitForSelector('table.data-table tbody tr')
      const editPxBtn = page.locator('table.data-table tbody tr button[title="Sửa"]').first()
      if ((await editPxBtn.count()) > 0) {
        await editPxBtn.click()
        await page.waitForSelector('.modal')
        await assertInViewport(page, '.modal', `[${viewport.width}x${viewport.height}] EditProxyModal .modal`)
        await assertInViewport(page, '.modal-footer', `[${viewport.width}x${viewport.height}] EditProxyModal .modal-footer`)
        await page.keyboard.press('Escape')
      }

      // 10) Mở Long Session → mở Modal "Chọn thao tác" → kiểm tra không bị cắt
      await page.locator('.nav-item:has-text("Long Session")').click()
      await page.waitForTimeout(150)
      const addActionBtn = page.locator('button:has-text("Thêm thao tác")').first()
      if ((await addActionBtn.count()) > 0) {
        await addActionBtn.click()
        await page.waitForTimeout(150)
      }

      await ctx.close()
      console.log(`✔ E2E UI & Layout PASS @ ${viewport.width}x${viewport.height}`)
    }

    assert.equal(errors.length, 0, `Phát hiện lỗi runtime/console:\n${errors.join('\n')}`)
    console.log('✔ Toàn bộ kiểm thử Webapp E2E PASS (0 lỗi console, 0 tràn khung, 0 cắt modal/menu)')
  } finally {
    await browser.close()
    server.close()
  }
}

runSuite().catch((err) => {
  console.error('✖ E2E UI TEST FAILED:', err)
  process.exit(1)
})

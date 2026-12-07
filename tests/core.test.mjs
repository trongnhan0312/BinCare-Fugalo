import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)
const esbuild = require('esbuild')

/** Compile 1 file TypeScript nhỏ sang CommonJS trong RAM để test trực tiếp logic thật */
function loadTsModule(relPath, customRequire = require) {
  const abs = resolve(process.cwd(), relPath)
  const src = readFileSync(abs, 'utf8')
  const { code } = esbuild.transformSync(src, {
    loader: 'ts',
    format: 'cjs',
    target: 'node20'
  })
  const mod = { exports: {} }
  const fn = new Function('require', 'module', 'exports', code)
  fn(customRequire, mod, mod.exports)
  return mod.exports
}

test('STEALTH_SCRIPT và FACE_VIDEO_SCRIPT trong browser.ts phải là JS hợp lệ (không lỗi SyntaxError)', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/main/automation/browser.ts'), 'utf8')
  const stealthMatch = src.match(/const STEALTH_SCRIPT = `([\s\S]*?)`/)
  assert.ok(stealthMatch, 'Không tìm thấy STEALTH_SCRIPT')
  assert.doesNotThrow(() => new Function(stealthMatch[1]), 'STEALTH_SCRIPT có lỗi cú pháp JS')

  const faceMatch = src.match(/const FACE_VIDEO_SCRIPT = `([\s\S]*?)`/)
  assert.ok(faceMatch, 'Không tìm thấy FACE_VIDEO_SCRIPT')
  assert.doesNotThrow(() => new Function(faceMatch[1]), 'FACE_VIDEO_SCRIPT có lỗi cú pháp JS')
})

test('parseProxies (main & renderer): kiểm tra đúng định dạng, đồng nhất 2 bên và chặn cổng không hợp lệ', () => {
  const mainUtils = loadTsModule('src/main/utils.ts')
  const rendererUtils = loadTsModule('src/renderer/src/utils.ts')

  const input = [
    '1.2.3.4:8080',
    'socks5://5.6.7.8:1080:user1:pass:with:colon',
    'http://9.9.9.9:3128:u:p',
    'https://10.0.0.1:443',
    'invalid.host:0',
    'invalid.host:-5',
    'invalid.host:70000',
    'invalid.host:3.14',
    'invalid.host:abc',
    ''
  ].join('\n')

  const parsedMain = mainUtils.parseProxies(input)
  const parsedWeb = rendererUtils.parseProxies(input)

  assert.equal(parsedMain.length, 4)
  assert.deepEqual(parsedMain, parsedWeb)
  assert.deepEqual(parsedMain[0], { protocol: 'http', host: '1.2.3.4', port: 8080, username: '', password: '' })
  assert.deepEqual(parsedMain[1], { protocol: 'socks5', host: '5.6.7.8', port: 1080, username: 'user1', password: 'pass:with:colon' })
  assert.deepEqual(parsedMain[2], { protocol: 'http', host: '9.9.9.9', port: 3128, username: 'u', password: 'p' })
  assert.deepEqual(parsedMain[3], { protocol: 'http', host: '10.0.0.1', port: 443, username: '', password: '' })
})

test('parseAccountLine: hỗ trợ uid|xs, acc full, acc mở rộng có token+cookie, cookie string, JSON và fieldOrder', () => {
  const { parseAccountLine } = loadTsModule('src/main/utils.ts')

  const shortAcc = parseAccountLine('100012345678901|my_xs_token|TenAcc')
  assert.equal(shortAcc.uid, '100012345678901')
  assert.equal(shortAcc.name, 'TenAcc')
  assert.equal(shortAcc.cookies.length, 2)

  const fullAcc = parseAccountLine('100012345678901|FbPass123|JBSWY3DPEHPK3PXP|a@b.com|MailPass|backup@b.com')
  assert.equal(fullAcc.uid, '100012345678901')
  assert.equal(fullAcc.fbPassword, 'FbPass123')
  assert.equal(fullAcc.twoFaSecret, 'JBSWY3DPEHPK3PXP')
  assert.equal(fullAcc.email, 'a@b.com')
  assert.equal(fullAcc.emailPassword, 'MailPass')
  assert.equal(fullAcc.backupEmail, 'backup@b.com')

  const fakeToken = 'EAAAAUa' + 'A'.repeat(60)
  const extAcc = parseAccountLine(
    `100012345678901|FbPass123|JBSWY3DPEHPK3PXP|${fakeToken}|c_user=100012345678901;xs=abc123;fr=xyz|a@b.com|MailPass|backup@b.com`
  )
  assert.equal(extAcc.token, fakeToken)
  assert.equal(extAcc.email, 'a@b.com')
  assert.equal(extAcc.backupEmail, 'backup@b.com')
  assert.equal(extAcc.cookies.find((c) => c.name === 'xs')?.value, 'abc123')

  const cookieAcc = parseAccountLine('c_user=1000999888; xs=abc123; fr=xyz; Path=/; Secure; HttpOnly')
  assert.equal(cookieAcc.uid, '1000999888')
  assert.equal(cookieAcc.cookies.length, 3)

  const jsonAcc = parseAccountLine('{"name":"Acc JSON","c_user":"1000555"}')
  assert.equal(jsonAcc.uid, '1000555')
  assert.equal(jsonAcc.name, 'Acc JSON')

  const customAcc = parseAccountLine('a@b.com|FbPass|1000777888', ['email', 'fbPassword', 'uid'])
  assert.equal(customAcc.email, 'a@b.com')
  assert.equal(customAcc.fbPassword, 'FbPass')
  assert.equal(customAcc.uid, '1000777888')
})

test('generateTotp: sinh mã 6 chữ số hợp lệ và báo lỗi rõ ràng khi secret Base32 không hợp lệ', () => {
  const { createHmac } = require('node:crypto')
  // Test độc lập thuật toán Base32 + TOTP đang dùng trong login.ts
  const src = readFileSync(resolve(process.cwd(), 'src/main/automation/login.ts'), 'utf8')
  const start = src.indexOf('const BASE32_ALPHABET')
  const end = src.indexOf('// ---------- Lấy mã 2FA từ dịch vụ ngoài')
  assert.ok(start > 0 && end > start, 'Không tìm thấy khối generateTotp trong login.ts')

  const snippet = src.slice(start, end)
  const { code } = esbuild.transformSync(snippet, { loader: 'ts', format: 'cjs', target: 'node20' })
  const mod = { exports: {} }
  const fn = new Function('createHmac', 'module', 'exports', code)
  fn(createHmac, mod, mod.exports)

  const otp = mod.exports.generateTotp('JBSWY3DPEHPK3PXP')
  assert.match(otp, /^\d{6}$/, 'Mã TOTP phải gồm đúng 6 chữ số')
  assert.throws(() => mod.exports.generateTotp('!!!'), /Base32/i, 'Secret rỗng/sai phải báo lỗi')
})

test('cookiesToItems trong profile.ts chỉ giữ cookie thuộc facebook.com (chặn domain giả mạo)', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/main/automation/profile.ts'), 'utf8')
  const start = src.indexOf('export function cookiesToItems')
  const end = src.indexOf('/** Chạy một Promise')
  assert.ok(start > 0 && end > start)
  const { code } = esbuild.transformSync(src.slice(start, end), { loader: 'ts', format: 'cjs', target: 'node20' })
  const mod = { exports: {} }
  new Function('module', 'exports', code)(mod, mod.exports)

  const out = mod.exports.cookiesToItems([
    { name: 'c_user', value: '123', domain: '.facebook.com' },
    { name: 'xs', value: 'abc', domain: 'www.facebook.com' },
    { name: 'evil', value: '999', domain: 'evilfacebook.com' },
    { name: 'spoof', value: '888', domain: 'facebook.com.attacker.com' }
  ])
  assert.equal(out.length, 2)
  assert.deepEqual(
    out.map((c) => c.name),
    ['c_user', 'xs']
  )
})

test('profileStore: tạo cố định profiles/<uid>/browser_data + fingerprint.json và khớp OS máy thật', () => {
  const { mkdtempSync, existsSync, rmSync } = require('node:fs')
  const { tmpdir } = require('node:os')
  const { join } = require('node:path')
  const tmpUserData = mkdtempSync(join(tmpdir(), 'bincare-prof-test-'))

  try {
    const customRequire = (id) => {
      if (id === 'electron') return { app: { getPath: () => tmpUserData } }
      return require(id)
    }
    const profileStore = loadTsModule('src/main/automation/profileStore.ts', customRequire)
    const acc = { id: 'acc_1', uid: '100094272315544' }

    const first = profileStore.getOrCreateAccountProfile(acc)
    assert.ok(existsSync(first.paths.browserDataDir), 'Phải tạo thư mục browser_data/')
    assert.ok(existsSync(first.paths.fingerprintFile), 'Phải tạo file fingerprint.json')
    assert.equal(first.fingerprint.os, profileStore.detectHostOs(), 'OS phải khớp hệ điều hành máy chạy thật')

    const second = profileStore.getOrCreateAccountProfile(acc)
    assert.deepEqual(second.fingerprint, first.fingerprint, 'Lần mở sau phải giữ nguyên 100% fingerprint cũ')

    // Kiểm tra phân bổ hỗn hợp cố định theo UID
    const engine1 = profileStore.pickEngineForAccount('mixed', acc)
    const engine2 = profileStore.pickEngineForAccount('mixed', acc)
    assert.equal(engine1, engine2)
    assert.ok(engine1 === 'chromium' || engine1 === 'camoufox')
  } finally {
    rmSync(tmpUserData, { recursive: true, force: true })
  }
})

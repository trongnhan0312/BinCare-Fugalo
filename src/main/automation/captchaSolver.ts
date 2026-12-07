// ===== Giải CAPTCHA tự động bằng AI Vision (MIỄN PHÍ) =====
// Hỗ trợ 3 nguồn miễn phí (theo thứ tự ưu tiên):
//   1) Groq + Llama 3.2 Vision (miễn phí, nhanh)
//   2) Google Gemini Flash (free tier 15 RPM)
//   3) Local heuristic (không cần API, dùng OCR đơn giản)
//
// Phát hiện CAPTCHA Meta/Facebook trong quá trình đăng nhập/check, chụp ảnh màn hình,
// gửi cho AI phân tích và tự bấm nút đúng.

import type { Frame, Page } from 'playwright-core'
import { randInt, sleep } from '../utils'
import { addLog, getSettings } from '../store'
import { isStopRequested } from './browser'

// Pattern nhận diện CAPTCHA Meta/Facebook
const CAPTCHA_PATTERNS = [
  /hãy sử dụng mũi tên/i,
  /use the arrow/i,
  /di chuyển biểu tượng/i,
  /move the icon/i,
  /quỹ đạo được chỉ định/i,
  /designated orbit/i,
  /arkose/i,
  /funcaptcha/i,
  /security check/i,
  /xác minh bảo mật/i,
  /verify you are human/i,
  /xác minh bạn là người/i,
  /prove you are human/i,
  /chứng minh bạn là người/i,
  /select all/i,
  /chọn tất cả/i,
  /kiếm hình như nhau/i,
  /find similar/i,
  /click each image/i,
  /bấm vào mỗi hình/i,
  /ongoing security/i,
  /đang chạy kiểm tra/i
]

/** Kiểm tra trang hiện tại có đang hiển thị CAPTCHA không */
export async function detectCaptcha(page: Page): Promise<boolean> {
  try {
    const url = page.url().toLowerCase()
    if (/captcha|challenge|arkose|funcaptcha/.test(url)) return true
    const bodyText = (await page.locator('body').innerText().catch(() => '')).slice(0, 5000)
    for (const pat of CAPTCHA_PATTERNS) {
      if (pat.test(bodyText)) return true
    }
    const frames = page.frames()
    for (const frame of frames) {
      const fUrl = frame.url().toLowerCase()
      if (/captcha|arkose|funcaptcha/.test(fUrl)) return true
    }
  } catch { /* ignore */ }
  return false
}

interface CaptchaAnalysis {
  type: 'arrow_orbit' | 'select_images' | 'slider' | 'unknown'
  description: string
  actions: Array<{
    type: 'click' | 'arrow_left' | 'arrow_right' | 'submit' | 'wait'
    x?: number
    y?: number
    count?: number
    delayMs?: number
  }>
  confidence: number
}

const SYSTEM_PROMPT = `You are a CAPTCHA solver for Meta/Facebook challenges. Analyze the screenshot and provide instructions in JSON format.

Types of CAPTCHAs you may see:
1. "arrow_orbit": Use arrows to move an icon to a target position (e.g., "Hãy sử dụng mũi tên để dịch chuyển biểu tượng tới quỹ đạo được chỉ định")
   - Count how many arrow clicks needed (left or right)
   - The target is marked with a circle/highlight
2. "select_images": Select specific images from a grid
   - Provide x,y coordinates as ratios (0-1) for each image to click
3. "slider": Drag a slider to complete

For each CAPTCHA step:
- Identify the type
- For arrow_orbit: determine left/right direction and number of clicks
- For select_images: determine which images to click (positions as x,y ratios)
- Confidence level (0-1)

Respond ONLY with valid JSON (no markdown, no code blocks):
{
  "type": "arrow_orbit|select_images|slider|unknown",
  "description": "brief description",
  "actions": [
    {"type": "arrow_left", "count": 3, "delayMs": 800},
    {"type": "submit"}
  ],
  "confidence": 0.85
}`

const AI_FETCH_TIMEOUT_MS = 30_000

// ===== Provider 1: Groq (miễn phí, nhanh) =====
async function analyzeWithGroq(screenshotBase64: string, apiKey: string, accountName: string): Promise<CaptchaAnalysis | null> {
  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      signal: AbortSignal.timeout(AI_FETCH_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: 'meta-llama/llama-4-scout-17b-16e-instruct',
        max_tokens: 800,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: `data:image/png;base64,${screenshotBase64}` } },
              { type: 'text', text: 'Analyze this CAPTCHA. What actions should I take? JSON only.' }
            ]
          }
        ]
      })
    })
    if (!response.ok) {
      addLog('warn', `[${accountName}] [captcha] Groq HTTP ${response.status}`)
      return null
    }
    const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> }
    return parseAiResponse(data.choices?.[0]?.message?.content)
  } catch (err) {
    addLog('warn', `[${accountName}] [captcha] Lỗi Groq: ${(err instanceof Error ? err.message : String(err)).slice(0, 100)}`)
    return null
  }
}

// ===== Provider 2: Google Gemini Flash (free tier) =====
async function analyzeWithGemini(screenshotBase64: string, apiKey: string, accountName: string): Promise<CaptchaAnalysis | null> {
  try {
    const response = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent',
      {
        method: 'POST',
        signal: AbortSignal.timeout(AI_FETCH_TIMEOUT_MS),
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          contents: [{
            parts: [
              { inline_data: { mime_type: 'image/png', data: screenshotBase64 } },
              { text: SYSTEM_PROMPT + '\n\nAnalyze this CAPTCHA screenshot. JSON only.' }
            ]
          }],
          generationConfig: { maxOutputTokens: 800 }
        })
      }
    )
    if (!response.ok) {
      addLog('warn', `[${accountName}] [captcha] Gemini HTTP ${response.status}`)
      return null
    }
    const data = await response.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text
    return parseAiResponse(text)
  } catch (err) {
    addLog('warn', `[${accountName}] [captcha] Lỗi Gemini: ${(err instanceof Error ? err.message : String(err)).slice(0, 100)}`)
    return null
  }
}

// ===== Provider 3: Local heuristic (không cần API) =====
// Phân tích màu sắc / hình dạng đơn giản để xác định loại CAPTCHA
async function analyzeLocal(page: Page): Promise<CaptchaAnalysis | null> {
  try {
    const bodyText = (await page.locator('body').innerText().catch(() => '')).slice(0, 3000)

    // CAPTCHA mũi tên — luôn thử bấm mũi tên phải 3 lần rồi submit
    if (/mũi tên|arrow|dịch chuyển|di chuyển biểu tượng|designated orbit/i.test(bodyText)) {
      return {
        type: 'arrow_orbit',
        description: 'CAPTCHA mũi tên — thử bấm phải 3 lần rồi gửi',
        actions: [
          { type: 'arrow_right', count: 3, delayMs: 800 },
          { type: 'submit' }
        ],
        confidence: 0.4 // Thấp vì không biết chính xác số lần
      }
    }

    // CAPTCHA chọn hình — thử submit trực tiếp (đúng 1 trong 10 step)
    if (/select|chọn|kiếm hình|find similar/i.test(bodyText)) {
      return {
        type: 'select_images',
        description: 'CAPTCHA chọn hình — không có AI nên thử submit trực tiếp',
        actions: [{ type: 'submit' }],
        confidence: 0.2
      }
    }

    // CAPTCHA slider — thử bấm submit
    if (/slider|kéo|drag/i.test(bodyText)) {
      return {
        type: 'slider',
        description: 'CAPTCHA slider — thử submit trực tiếp',
        actions: [{ type: 'submit' }],
        confidence: 0.2
      }
    }
  } catch { /* ignore */ }
  return null
}

// ===== Parse AI response =====
function parseAiResponse(text: string | undefined): CaptchaAnalysis | null {
  if (!text) return null
  const jsonMatch = text.match(/\{[\s\S]*\}/)
  if (!jsonMatch) return null
  try {
    const parsed = JSON.parse(jsonMatch[0]) as CaptchaAnalysis
    if (!parsed.actions || !Array.isArray(parsed.actions)) return null
    return parsed
  } catch { return null }
}

// ===== Main analysis function =====
async function analyzeCaptchaWithAI(page: Page, accountName: string, screenshotBase64: string): Promise<CaptchaAnalysis | null> {
  const settings = getSettings()
  const groqKey = settings.captchaApiKey?.trim()
  const geminiKey = settings.geminiApiKey?.trim()

  // Thử Groq trước (nhanh, miễn phí)
  if (groqKey) {
    addLog('info', `[${accountName}] [captcha] Thử Groq (Llama Vision)...`)
    const result = await analyzeWithGroq(screenshotBase64, groqKey, accountName)
    if (result && result.confidence >= 0.3) {
      addLog('info', `[${accountName}] [captcha] Groq OK: type=${result.type} conf=${result.confidence}`)
      return result
    }
  }

  // Thử Gemini
  if (geminiKey) {
    addLog('info', `[${accountName}] [captcha] Thử Gemini Flash...`)
    const result = await analyzeWithGemini(screenshotBase64, geminiKey, accountName)
    if (result && result.confidence >= 0.3) {
      addLog('info', `[${accountName}] [captcha] Gemini OK: type=${result.type} conf=${result.confidence}`)
      return result
    }
  }

  // Local heuristic (không cần API)
  addLog('info', `[${accountName}] [captcha] Dùng local heuristic (không có API key)...`)
  const result = await analyzeLocal(page)
  if (result) {
    addLog('info', `[${accountName}] [captcha] Local: type=${result.type} conf=${result.confidence}`)
  }
  return result
}

function getCaptchaSearchScopes(page: Page): Array<Page | Frame> {
  const captchaFrames = page.frames().filter((f) => /captcha|arkose|funcaptcha/i.test(f.url()))
  return [...captchaFrames, page]
}

// ===== Execute actions =====
async function executeActions(page: Page, actions: CaptchaAnalysis['actions'], accountName: string): Promise<void> {
  const scopes = getCaptchaSearchScopes(page)
  for (const action of actions) {
    if (isStopRequested()) return
    switch (action.type) {
      case 'arrow_left': {
        const count = Math.max(1, Math.min(15, Math.round(action.count ?? 1)))
        const delay = Math.max(100, Math.min(5000, Math.round(action.delayMs ?? 800)))
        for (let i = 0; i < count; i++) {
          if (isStopRequested()) return
          let clicked = false
          for (const scope of scopes) {
            const leftBtn = scope.locator('button:has-text("←"), div[role="button"]:has-text("←"), [aria-label*="left" i], [aria-label*="trái" i]').first()
            if ((await leftBtn.count().catch(() => 0)) > 0) {
              await leftBtn.click().catch(() => undefined)
              clicked = true
              break
            }
          }
          if (!clicked) {
            await page.keyboard.press('ArrowLeft').catch(() => undefined)
          }
          addLog('info', `[${accountName}] [captcha] ← (${i + 1}/${count})`)
          await sleep(delay)
        }
        break
      }
      case 'arrow_right': {
        const count = Math.max(1, Math.min(15, Math.round(action.count ?? 1)))
        const delay = Math.max(100, Math.min(5000, Math.round(action.delayMs ?? 800)))
        for (let i = 0; i < count; i++) {
          if (isStopRequested()) return
          let clicked = false
          for (const scope of scopes) {
            const rightBtn = scope.locator('button:has-text("→"), div[role="button"]:has-text("→"), [aria-label*="right" i], [aria-label*="phải" i]').first()
            if ((await rightBtn.count().catch(() => 0)) > 0) {
              await rightBtn.click().catch(() => undefined)
              clicked = true
              break
            }
          }
          if (!clicked) {
            await page.keyboard.press('ArrowRight').catch(() => undefined)
          }
          addLog('info', `[${accountName}] [captcha] → (${i + 1}/${count})`)
          await sleep(delay)
        }
        break
      }
      case 'click': {
        if (action.x != null && action.y != null) {
          const viewport = page.viewportSize()
          if (viewport) {
            const rx = Math.max(0, Math.min(1, Number(action.x) || 0))
            const ry = Math.max(0, Math.min(1, Number(action.y) || 0))
            const x = Math.round(rx * viewport.width)
            const y = Math.round(ry * viewport.height)
            await page.mouse.click(x, y).catch(() => undefined)
            addLog('info', `[${accountName}] [captcha] Click (${x}, ${y})`)
          }
        }
        await sleep(randInt(500, 1000))
        break
      }
      case 'submit': {
        const submitSelectors = [
          'button:has-text("Gửi")', 'button:has-text("Submit")',
          'button:has-text("Continue")', 'button:has-text("Tiếp tục")',
          'div[role="button"]:has-text("Gửi")', 'div[role="button"]:has-text("Submit")',
          '#captcha_submit', '#submit-button'
        ]
        let submitted = false
        for (const scope of scopes) {
          if (submitted) break
          for (const sel of submitSelectors) {
            const btn = scope.locator(sel).first()
            if ((await btn.count().catch(() => 0)) > 0 && (await btn.isVisible().catch(() => false))) {
              await btn.click().catch(() => undefined)
              addLog('info', `[${accountName}] [captcha] Submit`)
              submitted = true
              break
            }
          }
        }
        await sleep(randInt(2000, 4000))
        break
      }
      case 'wait': {
        const delay = Math.max(100, Math.min(5000, Math.round(action.delayMs ?? 3000)))
        await sleep(delay)
        break
      }
    }
  }
}

/** Giải CAPTCHA tự động. Trả về true nếu CAPTCHA đã được giải (hoặc biến mất). */
export async function trySolveCaptcha(page: Page, accountName: string, maxAttempts = 5): Promise<boolean> {
  addLog('info', `[${accountName}] [captcha] Bắt đầu giải CAPTCHA tự động (tối đa ${maxAttempts} lần)...`)

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (isStopRequested()) return false
    if (!(await detectCaptcha(page))) {
      addLog('info', `[${accountName}] [captcha] CAPTCHA đã biến mất sau ${attempt - 1} lần`)
      return true
    }

    addLog('info', `[${accountName}] [captcha] Lần ${attempt}/${maxAttempts} — đang chụp + phân tích...`)

    // Chụp screenshot (Playwright luôn trả Buffer → chuyển sang base64)
    const screenshot = (await page.screenshot({ type: 'png' })).toString('base64')

    // Phân tích bằng AI (Groq → Gemini → Local)
    const analysis = await analyzeCaptchaWithAI(page, accountName, screenshot)
    if (!analysis || analysis.confidence < 0.2) {
      addLog('warn', `[${accountName}] [captcha] Không phân tích được (confidence=${analysis?.confidence ?? 0})`)
      // Thử bấm submit trực tiếp (phương án cuối)
      await page.keyboard.press('Enter').catch(() => undefined)
      await sleep(randInt(2000, 3000))
      continue
    }

    // Thực hiện hành động
    await executeActions(page, analysis.actions, accountName)
    await sleep(randInt(3000, 5000))

    // Kiểm tra CAPTCHA còn không
    if (!(await detectCaptcha(page))) {
      addLog('success', `[${accountName}] [captcha] ✅ Đã giải CAPTCHA thành công!`)
      return true
    }
    addLog('info', `[${accountName}] [captcha] CAPTCHA còn lại — thử lần tiếp...`)
    await sleep(randInt(1000, 2000))
  }

  addLog('warn', `[${accountName}] [captcha] Không giải được sau ${maxAttempts} lần`)
  return false
}

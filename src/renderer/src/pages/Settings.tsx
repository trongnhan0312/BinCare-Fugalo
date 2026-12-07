import { useEffect, useState } from 'react'
import { Download, Globe, KeyRound, LayoutGrid, Save, ShieldCheck, Zap, MessageSquare, MonitorSmartphone } from 'lucide-react'
import { useApp } from '../store'
import type { BrowserEngine, BrowserInstallProgressEvent, BrowserStatus, CamoufoxStatus, Settings, TwoFaMode } from '../../../main/types'
import { PageHeader } from '../components/PageHeader'

export function SettingsPage(): JSX.Element {
  const settings = useApp((s) => s.settings)
  const notify = useApp((s) => s.notify)

  const [form, setForm] = useState<Settings>(settings)
  const [dirty, setDirty] = useState(false)

  // Chỉ đồng bộ settings từ main khi người dùng chưa chỉnh sửa form (tránh store-updated xóa mất dữ liệu đang gõ)
  useEffect(() => {
    if (!dirty) setForm(settings)
  }, [settings, dirty])

  // Trạng thái trình duyệt (Chrome/Edge/Chromium kèm sẵn) + Camoufox (Python 3.11+)
  const [browserStatus, setBrowserStatus] = useState<BrowserStatus | null>(null)
  const [camoufoxStatus, setCamoufoxStatus] = useState<CamoufoxStatus | null>(null)
  const [installing, setInstalling] = useState(false)
  const [installPhase, setInstallPhase] = useState('')

  useEffect(() => {
    void window.api.browser.status().then(setBrowserStatus)
    void window.api.browser.camoufoxStatus?.().then(setCamoufoxStatus).catch(() => undefined)
    const off = window.api.on<BrowserInstallProgressEvent>('browser-install-progress', (e) => {
      setInstallPhase(e.message)
      if (e.phase === 'done' || e.phase === 'error') {
        setInstalling(false)
        void window.api.browser.status().then(setBrowserStatus)
      }
    })
    return off
  }, [])

  const startInstall = async (): Promise<void> => {
    setInstalling(true)
    setInstallPhase('Đang kiểm tra...')
    try {
      const res = await window.api.browser.downloadChromium()
      if (res.ok) notify('success', res.message)
      else notify('error', `Tải Chromium thất bại: ${res.message}`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Tải Chromium thất bại')
    } finally {
      setInstalling(false)
      void window.api.browser.status().then(setBrowserStatus)
    }
  }

  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void => {
    setDirty(true)
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  const save = async (): Promise<void> => {
    try {
      await window.api.settings.update({
        concurrency: Math.max(1, Math.min(60, form.concurrency || 1)),
        headless: form.headless,
        requireProxy: form.requireProxy,
        browserEngine: form.browserEngine ?? 'chromium',
        persistentProfiles: form.persistentProfiles ?? true,
        autoDownloadBrowser: form.autoDownloadBrowser,
        actionDelayMin: Math.max(1, form.actionDelayMin || 1),
        actionDelayMax: Math.max(form.actionDelayMin || 1, form.actionDelayMax || 1),
        warmIntervalMin: Math.max(1, form.warmIntervalMin || 1),
        warmIntervalMax: Math.max(form.warmIntervalMin || 1, form.warmIntervalMax || 1),
        commentPool: form.commentPool.map((s) => s.trim()).filter(Boolean),
        friendKeywords: (form.friendKeywords ?? []).map((s: string) => s.trim()).filter(Boolean),
        pageLinks: (form.pageLinks ?? []).map((s: string) => s.trim()).filter(Boolean),
        twoFaMode: form.twoFaMode,
        twoFaApiUrl: form.twoFaApiUrl ?? '',
        twoFaApiKey: form.twoFaApiKey ?? '',
        twoFaCodePath: form.twoFaCodePath ?? '',
        manualCaptcha: form.manualCaptcha,
        manualCaptchaTimeoutMin: Math.max(1, Math.min(15, form.manualCaptchaTimeoutMin || 3)),
        closeBrowserOnLoginFail: form.closeBrowserOnLoginFail ?? true,
        captchaApiKey: form.captchaApiKey ?? '',
        geminiApiKey: form.geminiApiKey ?? '',
        checkpointBrowserFallback: form.checkpointBrowserFallback,
        browserCols: Math.max(1, Math.min(10, form.browserCols || 3)),
        browserRows: Math.max(1, Math.min(10, form.browserRows || 1)),
        browserWinW: Math.max(300, Math.min(1920, form.browserWinW || 480)),
        browserWinH: Math.max(200, Math.min(1080, form.browserWinH || 320)),
        browserGap: Math.max(0, Math.min(50, form.browserGap ?? 2)),
        browserFitScreen: form.browserFitScreen ?? true,
        browserAutoArrange: form.browserAutoArrange ?? true
      })
      setDirty(false)
      notify('success', 'Đã lưu cài đặt')
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Lưu cài đặt thất bại')
    }
  }

  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <PageHeader
        title="Cài đặt"
        subtitle="Tùy chỉnh hành vi tự động hóa và nuôi acc"
        actions={
          <button className="btn btn-primary" onClick={() => void save()}>
            <Save size={15} /> Lưu cài đặt
          </button>
        }
      />

      <div className="card">
        <div className="card-title">
          <Zap size={14} /> Tự động hóa
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="field">
            <label>Số tài khoản chạy song song tối đa: <b className="highlight">{form.concurrency}</b></label>
            <input type="range" min={1} max={50} value={form.concurrency} onChange={(e) => set('concurrency', Number(e.target.value))} />
            <span className="hint">Càng cao càng nhanh nhưng tốn nhiều RAM hơn. Khuyên dùng 5–15 cho stable.</span>
          </div>
          <div className="field">
            <label>
              Delay ngẫu nhiên giữa các thao tác: {form.actionDelayMin}–{form.actionDelayMax} giây
            </label>
            <div style={{ display: 'flex', gap: 10 }}>
              <input className="input" type="number" min={1} max={120} value={form.actionDelayMin} onChange={(e) => set('actionDelayMin', Number(e.target.value))} />
              <input className="input" type="number" min={1} max={120} value={form.actionDelayMax} onChange={(e) => set('actionDelayMax', Number(e.target.value))} />
            </div>
          </div>
          <label className="checkbox-row">
            <input type="checkbox" checked={form.headless} onChange={(e) => set('headless', e.target.checked)} />
            Chạy ẩn (headless) — không hiện cửa sổ trình duyệt
          </label>
          <span className="hint">
            Tắt để mọi thao tác (đăng nhập, giải checkpoint, quét thông tin...) hiện cửa sổ Google Chrome. Thay đổi
            có hiệu lực ngay ở lần mở trình duyệt kế tiếp — không cần khởi động lại app.
          </span>
          <label className="checkbox-row">
            <input type="checkbox" checked={form.requireProxy} onChange={(e) => set('requireProxy', e.target.checked)} />
            Bắt buộc dùng Proxy (fail-closed — chặn kết nối nếu thiếu proxy hoặc proxy lỗi)
          </label>
          <span className="hint">
            Khi bật, mọi thao tác mở trình duyệt hoặc kiểm tra tài khoản sẽ từ chối chạy nếu tài khoản chưa được gán
            proxy hợp lệ hoặc proxy đang ở trạng thái Lỗi — tránh kết nối trực tiếp bằng IP máy thật.
          </span>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={form.checkpointBrowserFallback}
              onChange={(e) => set('checkpointBrowserFallback', e.target.checked)}
            />
            Xác định chính xác loại checkpoint bằng trình duyệt thật khi check live
          </label>
          <span className="hint">
            Khi Kiểm tra Live thấy acc bị checkpoint mà nội dung tường (HTML thô) không đọc được loại 282/956, app mở
            Google Chrome để đọc chính xác loại từ tường đã render. Tắt để check nhanh hơn (không bật cửa sổ Chrome)
            nhưng loại checkpoint có thể giữ nguyên giá trị cũ hoặc mặc định 282.
          </span>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-title">
          <Globe size={14} /> Trình duyệt
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="field">
            <label>Engine trình duyệt (BrowserAdapter)</label>
            <select
              className="select"
              value={form.browserEngine ?? 'chromium'}
              onChange={(e) => set('browserEngine', e.target.value as BrowserEngine)}
            >
              <option value="chromium">Chromium (Playwright — Mặc định, ổn định nhất)</option>
              <option value="camoufox">Camoufox (Firefox — Yêu cầu Python 3.11+ & camoufox[geoip])</option>
              <option value="mixed">Hỗn hợp (75% Chromium / 25% Camoufox cố định theo UID)</option>
            </select>
            <span className="hint">
              Khi chọn Camoufox hoặc Hỗn hợp mà máy chưa cài Python 3.11+ / camoufox, hệ thống sẽ tự fallback an toàn về Chromium.
            </span>
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={form.persistentProfiles ?? true}
              onChange={(e) => set('persistentProfiles', e.target.checked)}
            />
            Cố định Profile & Fingerprint theo từng UID (profiles/&lt;uid&gt;/browser_data + fingerprint.json)
          </label>
          <span className="hint">
            Mỗi tài khoản lưu riêng Cookie/Session/LocalStorage và 1 bộ thông số thiết bị cố định khớp với hệ điều hành máy chạy thật, không đổi thiết bị giữa các lần mở.
          </span>
          {camoufoxStatus && (
            <div className="field">
              <label>Trạng thái Camoufox Sidecar (Python 3.11+)</label>
              <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.8 }}>
                {camoufoxStatus.available ? (
                  <div style={{ color: 'var(--green)' }}>
                    ✓ Camoufox sẵn sàng (Python {camoufoxStatus.pythonVersion} · {camoufoxStatus.pythonBin})
                  </div>
                ) : (
                  <div>
                    ○ Chưa sẵn sàng —{' '}
                    {camoufoxStatus.pythonVersion
                      ? `Python ${camoufoxStatus.pythonVersion} (${camoufoxStatus.pythonSupported ? 'chưa cài camoufox' : 'cần Python 3.11+'})`
                      : 'chưa tìm thấy Python 3.11+'}
                    <div className="mono" style={{ fontSize: 11.5, marginTop: 4, opacity: 0.85 }}>
                      pip install -U &quot;camoufox[geoip]&quot; &amp;&amp; python3 -m camoufox fetch
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={form.autoDownloadBrowser}
              onChange={(e) => set('autoDownloadBrowser', e.target.checked)}
            />
            Tự tải Chromium khi máy không có Chrome/Edge
          </label>
          {browserStatus && (
            <div className="field">
              <label>Trạng thái trình duyệt</label>
              <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.9 }}>
                <div>
                  {browserStatus.chrome
                    ? 'Google Chrome: đã cài trên máy ✓'
                    : browserStatus.edge
                      ? 'Google Chrome: chưa cài — sẽ dùng Microsoft Edge'
                      : 'Google Chrome / Edge: chưa có trên máy'}
                </div>
                {browserStatus.chrome && browserStatus.chromePath && (
                  <div className="mono" style={{ fontSize: 11.5 }} title={browserStatus.chromePath}>
                    {browserStatus.chromePath}
                  </div>
                )}
                <div>
                  {browserStatus.bundledReady
                    ? `Chromium kèm sẵn: đã sẵn sàng (revision ${browserStatus.bundledRevision ?? ''})`
                    : 'Chromium kèm sẵn: chưa tải'}
                </div>
              </div>
            </div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <button
              className="btn"
              onClick={() => void startInstall()}
              disabled={installing || Boolean(browserStatus?.bundledReady)}
              title={browserStatus?.bundledReady ? 'Chromium đã sẵn sàng' : 'Tải Chromium kèm sẵn về máy'}
            >
              <Download size={15} /> {installing ? 'Đang tải...' : 'Tải Chromium ngay'}
            </button>
            {(installing || installPhase) && <span className="hint">{installPhase}</span>}
          </div>
          <span className="hint">
            App ưu tiên dùng Google Chrome đã cài trên máy (kể cả ở vị trí tùy chỉnh — tự phát hiện qua registry/ổ
            đĩa/PATH); không có Chrome thì dùng Microsoft Edge. Nếu cả hai đều không có, app tự tải Chromium
            (~170 MB, chỉ 1 lần) để mọi chức năng đều dùng được — hoặc bấm nút bên trên để tải thủ công ngay.
          </span>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-title">
          <MonitorSmartphone size={14} /> Nuôi tự nhiên
        </div>
        <div className="field">
          <label>
            Khoảng nghỉ mặc định giữa các phiên (dùng khi kế hoạch không đặt riêng): {form.warmIntervalMin}–{form.warmIntervalMax} phút
          </label>
          <div style={{ display: 'flex', gap: 10 }}>
            <input className="input" type="number" min={1} max={1440} value={form.warmIntervalMin} onChange={(e) => set('warmIntervalMin', Number(e.target.value))} />
            <input className="input" type="number" min={1} max={1440} value={form.warmIntervalMax} onChange={(e) => set('warmIntervalMax', Number(e.target.value))} />
          </div>
          <span className="hint">Nghỉ đủ lâu giúp acc trông tự nhiên hơn. Khuyên dùng 20–90 phút cho acc mới.</span>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-title">
          <KeyRound size={14} /> Mã 2FA khi đăng nhập
        </div>
        <div className="field">
          <label>Nguồn mã 2FA — dùng khi Facebook yêu cầu mã xác minh lúc đăng nhập</label>
          <select className="select" value={form.twoFaMode} onChange={(e) => set('twoFaMode', e.target.value as TwoFaMode)}>
            <option value="local">Tự sinh TOTP trên máy (dùng key 2FA của acc)</option>
            <option value="twofaLive">2fa.live (dịch vụ công khai)</option>
            <option value="custom">Dịch vụ API riêng (URL tùy chỉnh)</option>
          </select>
          <span className="hint">
            {form.twoFaMode === 'twofaLive' &&
              'Khi đăng nhập, app gọi https://2fa.live/totp/{key 2FA} để lấy mã rồi tự điền — cần acc có key 2FA hợp lệ và máy có kết nối mạng.'}
            {form.twoFaMode === 'local' && 'App tự sinh mã 6 số từ key 2FA (chuẩn TOTP) ngay trên máy — không cần dịch vụ ngoài.'}
            {form.twoFaMode === 'custom' &&
              'App gọi GET đến URL bạn cấu hình, thay placeholder bằng dữ liệu acc, rồi tự dò mã 6 số trong JSON trả về.'}
          </span>
        </div>

        {form.twoFaMode === 'custom' && (
          <>
            <div className="field">
              <label>URL dịch vụ 2FA (đang gọi bằng GET)</label>
              <input
                className="input mono"
                placeholder={'https://api.vi-du.com/v1/code?key={key}&uid={uid}'}
                value={form.twoFaApiUrl}
                onChange={(e) => set('twoFaApiUrl', e.target.value)}
              />
              <span className="hint">
                Placeholder hỗ trợ: {'{uid}'} = UID acc · {'{key}'} = API key bên dưới · {'{secret}'} = key 2FA của acc
              </span>
            </div>
            <div className="field">
              <label>API key (thay thế {'{key}'})</label>
              <input
                className="input mono"
                type="password"
                placeholder="API key của dịch vụ (nếu có)"
                value={form.twoFaApiKey}
                onChange={(e) => set('twoFaApiKey', e.target.value)}
              />
            </div>
            <div className="field">
              <label>Đường dẫn tới mã trong JSON (tùy chọn)</label>
              <input
                className="input mono"
                placeholder={'data.code (để trống = tự dò token/code/otp)'}
                value={form.twoFaCodePath}
                onChange={(e) => set('twoFaCodePath', e.target.value)}
              />
            </div>
          </>
        )}
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-title">
          <ShieldCheck size={14} /> Xác minh thủ công khi đăng nhập
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <label className="checkbox-row">
            <input type="checkbox" checked={form.manualCaptcha} onChange={(e) => set('manualCaptcha', e.target.checked)} />
            Chờ giải CAPTCHA / xác minh thủ công khi Facebook yêu cầu
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={form.closeBrowserOnLoginFail ?? true}
              onChange={(e) => set('closeBrowserOnLoginFail', e.target.checked)}
            />
            Tự động tắt trình duyệt khi đăng nhập thất bại (Tắt để giữ mở cửa sổ xem lỗi / tự xử lý)
          </label>
          <div className="field">
            <label>
              Thời gian chờ tối đa: <b className="highlight">{form.manualCaptchaTimeoutMin}</b> phút
            </label>
            <input
              type="range"
              min={1}
              max={15}
              value={form.manualCaptchaTimeoutMin}
              onChange={(e) => set('manualCaptchaTimeoutMin', Number(e.target.value))}
            />
            <span className="hint">
              Khi Facebook chạy kiểm tra bảo mật (CAPTCHA của Arkose, mã gửi email...) mà không tự qua, app dừng lại và chờ
              bạn xử lý ngay trong cửa sổ trình duyệt, sau đó tự lấy cookie. Bật chế độ này thì cửa sổ trình duyệt luôn hiện ra
              (không chạy ẩn). Thay đổi có hiệu lực ngay ở lần mở trình duyệt kế tiếp — không cần khởi động lại app.
            </span>
          </div>
          <div className="field">
            <label>API Key — Giải CAPTCHA tự động (MIỄN PHÍ)</label>
            <input
              className="input"
              type="password"
              placeholder="gsk_... (Groq) hoặc AIza... (Gemini)"
              value={form.captchaApiKey ?? ''}
              onChange={(e) => set('captchaApiKey', e.target.value)}
            />
            <span className="hint">
              Hỗ trợ miễn phí: • <b>Groq</b> (gsk_...) — console.groq.com • <b>Gemini</b> (AIza...) — aistudio.google.com/apikey • Không nhập gì → local heuristic
            </span>
          </div>
          <div className="field">
            <label>Google Gemini API Key (free tier — dự phòng)</label>
            <input
              className="input"
              type="password"
              placeholder="AIza..."
              value={form.geminiApiKey ?? ''}
              onChange={(e) => set('geminiApiKey', e.target.value)}
            />
            <span className="hint">
              Dự phòng khi Groq không hoạt động. Lấy free tại aistudio.google.com/apikey
            </span>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-title">
          <LayoutGrid size={14} /> Bố cục cửa sổ trình duyệt
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={form.browserAutoArrange ?? true}
                onChange={(e) => set('browserAutoArrange', e.target.checked)}
                style={{ marginRight: 8 }}
              />
              Tự xếp lại cửa sổ khi mở/đóng
            </label>
            <span className="hint">Bật: cửa sổ tự xếp thành lưới căn giữa. Tắt: tự do di chuyển và sắp xếp thủ công — giữ nguyên vị trí bạn đặt.</span>
          </div>
          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={form.browserFitScreen ?? true}
                onChange={(e) => set('browserFitScreen', e.target.checked)}
                style={{ marginRight: 8 }}
              />
              Tự chia đều khít toàn màn hình (mặc định 3 cửa sổ / 1 hàng)
            </label>
            <span className="hint">Bật: mỗi cửa sổ tự chia đều chiều rộng và cao hết màn hình, xếp lần lượt từ trái sang phải (1 → 2 → 3). Tắt: dùng kích thước thủ công bên dưới.</span>
          </div>
          <div className="field">
            <label>
              Số cửa sổ trên 1 hàng: <b className="highlight">{form.browserCols}</b>
            </label>
            <input type="range" min={1} max={10} value={form.browserCols} onChange={(e) => set('browserCols', Number(e.target.value))} />
          </div>
          <div className="field">
            <label>
              Số hàng: <b className="highlight">{form.browserRows}</b>
            </label>
            <input type="range" min={1} max={10} value={form.browserRows} onChange={(e) => set('browserRows', Number(e.target.value))} />
            <span className="hint">Đặt 1 để hiển thị 3 trình duyệt cao hết màn hình trên cùng 1 hàng (giống ảnh mẫu).</span>
          </div>
          <div className="field">
            <label>
              Khoảng cách giữa các cửa sổ: <b className="highlight">{form.browserGap ?? 2}px</b>
            </label>
            <input type="range" min={0} max={50} value={form.browserGap ?? 2} onChange={(e) => set('browserGap', Number(e.target.value))} />
            <span className="hint">Khoảng cách (px) giữa các cửa sổ (0–4px để xếp sát nhau như ảnh mẫu).</span>
          </div>
          {!(form.browserFitScreen ?? true) && (
          <div className="field">
            <label>
              Kích thước thủ công mỗi cửa sổ: <b className="highlight">{form.browserWinW || 480} × {form.browserWinH || 320}</b> px
            </label>
            <div style={{ display: 'flex', gap: 10 }}>
              <div style={{ flex: 1 }}>
                <span className="hint">Rộng</span>
                <input type="range" min={300} max={1200} step={10} value={form.browserWinW || 480} onChange={(e) => set('browserWinW', Number(e.target.value))} />
              </div>
              <div style={{ flex: 1 }}>
                <span className="hint">Cao</span>
                <input type="range" min={200} max={800} step={10} value={form.browserWinH || 320} onChange={(e) => set('browserWinH', Number(e.target.value))} />
              </div>
            </div>
            <span className="hint">Chỉ áp dụng khi tắt "Tự chia đều khít toàn màn hình".</span>
          </div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 8 }}>
            <button
              className="btn"
              onClick={() => {
                // Lưu settings trước, rồi xếp ngay
                void window.api.settings.update({
                  browserCols: Math.max(1, Math.min(10, form.browserCols || 3)),
                  browserRows: Math.max(1, Math.min(10, form.browserRows || 1)),
                  browserWinW: Math.max(300, Math.min(1920, form.browserWinW || 480)),
                  browserWinH: Math.max(200, Math.min(1080, form.browserWinH || 320)),
                  browserGap: Math.max(0, Math.min(50, form.browserGap ?? 2)),
                  browserFitScreen: form.browserFitScreen ?? true,
                  browserAutoArrange: form.browserAutoArrange ?? true
                }).then(() => window.api.browser.arrange())
              }}
              title="Lưu cài đặt + sắp xếp lại các cửa sổ đang mở"
            >
              <LayoutGrid size={15} /> Sắp xếp ngay
            </button>
            <span className="hint">Xếp lại ngay các cửa sổ đang mở theo lưới hiện tại.</span>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-title">
          <MessageSquare size={14} /> Nội dung bình luận mẫu
        </div>
        <div className="field">
          <label>Mỗi dòng một bình luận — hệ thống chọn ngẫu nhiên khi bình luận</label>
          <textarea
            className="textarea"
            rows={7}
            value={form.commentPool.join('\n')}
            onChange={(e) => set('commentPool', e.target.value.split('\n'))}
          />
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="field">
          <label style={{ fontWeight: 600 }}>🔍 Từ khóa tìm bạn (Long Session)</label>
          <span className="hint">Mỗi dòng một từ khóa — dùng khi hành động "Tìm bạn theo từ khóa" chạy</span>
          <textarea
            className="textarea"
            rows={3}
            value={(form.friendKeywords ?? []).join('\n')}
            onChange={(e) => set('friendKeywords', e.target.value.split('\n'))}
            placeholder={'Hà Nội\n25 tuổi\nđại học\nIT developer'}
          />
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="field">
          <label style={{ fontWeight: 600 }}>👍 Link trang Facebook cần like (Long Session)</label>
          <span className="hint">Mỗi dòng một link trang — dùng khi hành động "Like trang Facebook" chạy (70% lấy từ danh sách này, 30% random)</span>
          <textarea
            className="textarea"
            rows={3}
            value={(form.pageLinks ?? []).join('\n')}
            onChange={(e) => set('pageLinks', e.target.value.split('\n'))}
            placeholder={'https://www.facebook.com/cocacola\nhttps://www.facebook.com/thegioinoiungdung'}
          />
        </div>
      </div>

      <div className="muted" style={{ marginTop: 18, fontSize: 12, lineHeight: 1.7 }}>
        <b>⚠️ Lưu ý:</b> Việc vận hành nhiều tài khoản và tự động hóa vi phạm Điều khoản dịch vụ Facebook. Tài khoản có thể bị
        checkpoint, hạn chế hoặc khóa bất cứ lúc nào. Hãy dùng công cụ này có trách nhiệm và chấp nhận rủi ro. Dữ liệu chỉ được
        lưu trên máy của bạn.
      </div>
    </div>
  )
}

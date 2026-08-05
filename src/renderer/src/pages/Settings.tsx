import { useEffect, useState } from 'react'
import { KeyRound, LayoutGrid, Save, ShieldCheck, Zap, MessageSquare, MonitorSmartphone } from 'lucide-react'
import { useApp } from '../store'
import type { Settings, TwoFaMode } from '../../../main/types'
import { PageHeader } from '../components/PageHeader'

export function SettingsPage(): JSX.Element {
  const settings = useApp((s) => s.settings)
  const notify = useApp((s) => s.notify)

  const [form, setForm] = useState<Settings>(settings)

  useEffect(() => {
    setForm(settings)
  }, [settings])

  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void => {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  const save = async (): Promise<void> => {
    try {
      await window.api.settings.update({
        concurrency: Math.max(1, Math.min(20, form.concurrency || 1)),
        headless: form.headless,
        useSystemChrome: form.useSystemChrome,
        actionDelayMin: Math.max(1, form.actionDelayMin || 1),
        actionDelayMax: Math.max(form.actionDelayMin || 1, form.actionDelayMax || 1),
        warmIntervalMin: Math.max(1, form.warmIntervalMin || 1),
        warmIntervalMax: Math.max(form.warmIntervalMin || 1, form.warmIntervalMax || 1),
        commentPool: form.commentPool.map((s) => s.trim()).filter(Boolean),
        twoFaMode: form.twoFaMode,
        twoFaApiUrl: form.twoFaApiUrl ?? '',
        twoFaApiKey: form.twoFaApiKey ?? '',
        twoFaCodePath: form.twoFaCodePath ?? '',
        manualCaptcha: form.manualCaptcha,
        manualCaptchaTimeoutMin: Math.max(1, Math.min(15, form.manualCaptchaTimeoutMin || 3)),
        browserCols: Math.max(1, Math.min(8, form.browserCols || 3)),
        browserRows: Math.max(1, Math.min(6, form.browserRows || 2))
      })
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
            <input type="range" min={1} max={10} value={form.concurrency} onChange={(e) => set('concurrency', Number(e.target.value))} />
            <span className="hint">Càng cao càng nhanh nhưng rủi ro bị phát hiện càng lớn. Khuyên dùng 1–4.</span>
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
          <label className="checkbox-row">
            <input type="checkbox" checked={form.useSystemChrome} onChange={(e) => set('useSystemChrome', e.target.checked)} />
            Dùng Google Chrome đã cài trên máy (khuyên dùng)
          </label>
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
              (không chạy ẩn). Cần khởi động lại app nếu đã đang chạy.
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
              Số cửa sổ trình duyệt trên 1 hàng: <b className="highlight">{form.browserCols}</b>
            </label>
            <input type="range" min={1} max={8} value={form.browserCols} onChange={(e) => set('browserCols', Number(e.target.value))} />
            <span className="hint">Các cửa sổ trình duyệt đang giữ mở (sau khi đăng nhập) sẽ được xếp thành lưới theo tỉ lệ này.</span>
          </div>
          <div className="field">
            <label>
              Số hàng: <b className="highlight">{form.browserRows}</b>
            </label>
            <input type="range" min={1} max={6} value={form.browserRows} onChange={(e) => set('browserRows', Number(e.target.value))} />
            <span className="hint">Nếu số cửa sổ vượt quá lưới, app tự mở rộng thêm hàng phía dưới. Không áp dụng khi chạy ẩn (headless).</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <button
              className="btn"
              onClick={() => void window.api.browser.arrange(form.browserCols, form.browserRows)}
              title="Sắp xếp lại các cửa sổ đang mở theo tỉ lệ đang chọn"
            >
              <LayoutGrid size={15} /> Sắp xếp ngay
            </button>
            <span className="hint">Áp dụng ngay tỉ lệ đang chọn cho các cửa sổ đang mở (tự lưu 2 thông số này).</span>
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

      <div className="muted" style={{ marginTop: 18, fontSize: 12, lineHeight: 1.7 }}>
        <b>⚠️ Lưu ý:</b> Việc vận hành nhiều tài khoản và tự động hóa vi phạm Điều khoản dịch vụ Facebook. Tài khoản có thể bị
        checkpoint, hạn chế hoặc khóa bất cứ lúc nào. Hãy dùng công cụ này có trách nhiệm và chấp nhận rủi ro. Dữ liệu chỉ được
        lưu trên máy của bạn.
      </div>
    </div>
  )
}

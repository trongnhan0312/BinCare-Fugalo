import { Square } from 'lucide-react'
import { useApp } from '../store'

interface BannerProps {
  label: string
  name: string
  done: number
  total: number
  stopLabel?: string
  stopTitle?: string
}

function ProgressCard({ label, name, done, total, stopLabel, stopTitle }: BannerProps): JSX.Element {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0
  return (
    <div className="card" style={{ marginBottom: 16, padding: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, marginBottom: 8 }}>
        <span>
          {label} <b className="highlight">{name}</b>...
        </span>
        <span className="muted">
          {done}/{total} · {pct}%
        </span>
      </div>
      <div className="progress-track">
        <div className="progress-fill" style={{ width: `${pct}%` }} />
      </div>
      {stopLabel && (
        <div style={{ marginTop: 10 }}>
          <button
            className="btn btn-sm btn-danger"
            onClick={() => void window.api.browser.stopAll()}
            title={stopTitle}
          >
            <Square size={13} /> {stopLabel}
          </button>
        </div>
      )}
    </div>
  )
}

/** Component riêng lắng nghe 5 tiến trình tần suất cao để không làm re-render bảng Tài khoản mỗi tick. */
export function ProgressBanners(): JSX.Element | null {
  const loginProgress = useApp((s) => s.loginProgress)
  const checkProgress = useApp((s) => s.checkProgress)
  const scanProgress = useApp((s) => s.scanProgress)
  const checkpointProgress = useApp((s) => s.checkpointProgress)
  const runProgress = useApp((s) => s.runProgress)

  return (
    <>
      {loginProgress?.current && (
        <ProgressCard
          label="Đang đăng nhập"
          name={loginProgress.current.name}
          done={loginProgress.done}
          total={loginProgress.total}
          stopLabel="Dừng đăng nhập hàng loạt"
          stopTitle="Yêu cầu dừng đăng nhập hàng loạt — các acc chưa xử lý sẽ không bắt đầu, acc đang xử lý sẽ dừng ở bước kế tiếp"
        />
      )}
      {checkProgress?.current && (
        <ProgressCard
          label="Đang kiểm tra"
          name={checkProgress.current.name}
          done={checkProgress.done}
          total={checkProgress.total}
        />
      )}
      {scanProgress?.current && (
        <ProgressCard
          label="Đang quét thông tin"
          name={scanProgress.current.name}
          done={scanProgress.done}
          total={scanProgress.total}
          stopLabel="Dừng quét"
          stopTitle="Yêu cầu dừng quét — các acc chưa xử lý sẽ không bắt đầu, acc đang xử lý sẽ dừng ở bước kế tiếp"
        />
      )}
      {checkpointProgress?.current && (
        <ProgressCard
          label="Đang giải checkpoint"
          name={checkpointProgress.current.name}
          done={checkpointProgress.done}
          total={checkpointProgress.total}
          stopLabel="Dừng giải checkpoint"
          stopTitle="Yêu cầu dừng giải checkpoint hàng loạt"
        />
      )}
      {runProgress?.current && (
        <ProgressCard
          label="Đang chạy kế hoạch trên"
          name={runProgress.current.name}
          done={runProgress.done}
          total={runProgress.total}
        />
      )}
    </>
  )
}

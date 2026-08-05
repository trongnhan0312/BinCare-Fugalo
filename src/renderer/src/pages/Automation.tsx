import { useMemo, useState } from 'react'
import { Pause, Play, Plus, Square, Trash2, Workflow, Zap } from 'lucide-react'
import { useApp } from '../store'
import { ACTION_DESCRIPTIONS, ACTION_LABELS, fmtRelative, STATUS_META } from '../utils'
import type { ActionType } from '../../../main/types'
import { PageHeader } from '../components/PageHeader'
import { Modal } from '../components/Modal'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { EmptyState } from '../components/EmptyState'

const ACTION_OPTIONS = (Object.keys(ACTION_LABELS) as ActionType[]).map((a) => ({
  value: a,
  label: ACTION_LABELS[a],
  desc: ACTION_DESCRIPTIONS[a]
}))

export function Automation(): JSX.Element {
  const jobs = useApp((s) => s.jobs)
  const accounts = useApp((s) => s.accounts)
  const notify = useApp((s) => s.notify)

  const [createOpen, setCreateOpen] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)

  const runningCount = jobs.filter((j) => j.running).length

  const doStopAll = async (): Promise<void> => {
    await window.api.jobs.stopAll()
    notify('info', 'Đã dừng tất cả kế hoạch')
  }

  return (
    <div className="page">
      <PageHeader
        title="Tự động hóa — Nuôi tài khoản"
        subtitle="Tạo kế hoạch mô phỏng hoạt động tự nhiên với khoảng nghỉ ngẫu nhiên"
        actions={
          <>
            <button className="btn" onClick={() => void doStopAll()} disabled={runningCount === 0}>
              <Square size={15} /> Dừng tất cả
            </button>
            <button className="btn btn-primary" onClick={() => setCreateOpen(true)}>
              <Plus size={15} /> Tạo kế hoạch
            </button>
          </>
        }
      />

      {jobs.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={Workflow}
            title="Chưa có kế hoạch nuôi nào"
            desc="Tạo kế hoạch như 'Làm ấm acc mới' (xem bảng tin), 'Like bài viết', 'Kết bạn'... App sẽ tự chạy theo vòng lặp với khoảng nghỉ ngẫu nhiên."
            action={
              <button className="btn btn-primary" onClick={() => setCreateOpen(true)}>
                <Plus size={15} /> Tạo kế hoạch đầu tiên
              </button>
            }
          />
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {jobs.map((job) => {
            const accCount = job.accountIds.filter((id) => accounts.some((a) => a.id === id)).length
            return (
              <div key={job.id} className={`job-card ${job.running ? 'running' : ''}`}>
                <div className="job-card-header">
                  <div className="job-name">
                    {job.running && <span className="run-dot" />}
                    {job.name}
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span className="badge badge-action">{ACTION_LABELS[job.action]}</span>
                    <label className="switch" title={job.enabled ? 'Bật' : 'Tắt'}>
                      <input
                        type="checkbox"
                        checked={job.enabled}
                        onChange={async (e) => {
                          await window.api.jobs.update({ ...job, enabled: e.target.checked })
                        }}
                      />
                      <span className="slider" />
                    </label>
                  </div>
                </div>

                <div className="job-stats">
                  <span className="job-stat">
                    <Zap size={12} /> {accCount} tài khoản
                  </span>
                  <span className="job-stat">
                    {job.minCount}–{job.maxCount} lần/lượt
                  </span>
                  <span className="job-stat">Nghỉ {job.intervalMin}–{job.intervalMax} phút</span>
                  {job.target && (
                    <span className="job-stat" style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      🎯 {job.target}
                    </span>
                  )}
                  {job.text && (
                    <span className="job-stat" style={{ maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      💬 {job.text}
                    </span>
                  )}
                  {job.lastRun && <span className="job-stat">Gần nhất: {fmtRelative(job.lastRun)}</span>}
                </div>

                <div className="job-footer">
                  <span className="muted" style={{ fontSize: 12 }}>
                    {job.running ? (
                      <span className="run-dot">Đang chạy</span>
                    ) : (
                      <span>Dừng · {job.enabled ? 'sẵn sàng chạy' : 'đã tắt'}</span>
                    )}
                  </span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    {job.running ? (
                      <button className="btn btn-sm" onClick={() => void window.api.jobs.stop(job.id)}>
                        <Pause size={13} /> Dừng
                      </button>
                    ) : (
                      <button className="btn btn-sm btn-primary" onClick={() => void window.api.jobs.start(job.id)} disabled={!job.enabled}>
                        <Play size={13} /> Chạy
                      </button>
                    )}
                    <button className="btn btn-sm btn-danger" onClick={() => setConfirmRemove(job.id)}>
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <CreateJobModal open={createOpen} onClose={() => setCreateOpen(false)} />
      <ConfirmDialog
        open={!!confirmRemove}
        title="Xóa kế hoạch"
        message={`Xóa kế hoạch "${jobs.find((j) => j.id === confirmRemove)?.name ?? ''}"?`}
        confirmLabel="Xóa"
        onConfirm={async () => {
          if (confirmRemove) await window.api.jobs.remove(confirmRemove)
          setConfirmRemove(null)
          notify('success', 'Đã xóa kế hoạch')
        }}
        onCancel={() => setConfirmRemove(null)}
      />
    </div>
  )
}

// ============ Tạo kế hoạch ============

function CreateJobModal({ open, onClose }: { open: boolean; onClose: () => void }): JSX.Element | null {
  const accounts = useApp((s) => s.accounts)
  const notify = useApp((s) => s.notify)

  const [name, setName] = useState('')
  const [action, setAction] = useState<ActionType>('viewFeed')
  const [allAccounts, setAllAccounts] = useState(true)
  const [accountIds, setAccountIds] = useState<string[]>([])
  const [minCount, setMinCount] = useState(2)
  const [maxCount, setMaxCount] = useState(5)
  const [intervalMin, setIntervalMin] = useState(20)
  const [intervalMax, setIntervalMax] = useState(90)
  const [target, setTarget] = useState('')
  const [text, setText] = useState('')

  const selectedAction = ACTION_OPTIONS.find((o) => o.value === action)

  const toggleAccount = (id: string): void => {
    setAccountIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const resolvedIds = useMemo(() => (allAccounts ? accounts.filter((a) => a.status !== 'banned' && a.status !== 'dead').map((a) => a.id) : accountIds), [allAccounts, accountIds, accounts])

  const submit = async (): Promise<void> => {
    if (resolvedIds.length === 0) {
      notify('error', 'Vui lòng chọn ít nhất một tài khoản')
      return
    }
    if (name.trim().length === 0) {
      notify('error', 'Vui lòng đặt tên cho kế hoạch')
      return
    }
    try {
      await window.api.jobs.add({
        name: name.trim(),
        action,
        accountIds: resolvedIds,
        minCount,
        maxCount,
        intervalMin,
        intervalMax,
        target: target.trim(),
        text: text.trim()
      })
      notify('success', `Đã tạo kế hoạch "${name.trim()}" cho ${resolvedIds.length} tài khoản`)
      setName('')
      setText('')
      setTarget('')
      onClose()
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Tạo kế hoạch thất bại')
    }
  }

  const selectable = accounts.filter((a) => a.status !== 'banned' && a.status !== 'dead')

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Tạo kế hoạch nuôi"
      subtitle="App sẽ lần lượt nuôi từng tài khoản trong danh sách, nghỉ ngẫu nhiên giữa các lượt."
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Hủy
          </button>
          <button className="btn btn-primary" onClick={() => void submit()}>
            <Plus size={15} /> Tạo kế hoạch
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="field">
          <label>Tên kế hoạch</label>
          <input className="input" placeholder="VD: Làm ấm acc mới" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label>Loại hành động</label>
          <select className="select" value={action} onChange={(e) => setAction(e.target.value as ActionType)}>
            {ACTION_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          {selectedAction && <span className="hint">{selectedAction.desc}</span>}
        </div>

        <div className="field full">
          <label>Chọn tài khoản ({resolvedIds.length} acc)</label>
          <label className="checkbox-row" style={{ marginBottom: 8 }}>
            <input type="checkbox" checked={allAccounts} onChange={(e) => setAllAccounts(e.target.checked)} />
            Dùng tất cả acc (trừ acc bị khóa / cookie chết)
          </label>
          {!allAccounts && (
            <div className="chips">
              {selectable.length === 0 && <span className="hint">Không có tài khoản khả dụng nào.</span>}
              {selectable.map((a) => (
                <div key={a.id} className={`chip ${accountIds.includes(a.id) ? 'selected' : ''}`} onClick={() => toggleAccount(a.id)}>
                  <span className="dot" style={{ background: STATUS_META[a.status].color }} />
                  {a.name}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="field">
          <label>
            Số thao tác mỗi lượt: {minCount}–{maxCount}
          </label>
          <div style={{ display: 'flex', gap: 10 }}>
            <input className="input" type="number" min={1} max={50} value={minCount} onChange={(e) => setMinCount(Number(e.target.value))} />
            <input className="input" type="number" min={1} max={50} value={maxCount} onChange={(e) => setMaxCount(Number(e.target.value))} />
          </div>
        </div>
        <div className="field">
          <label>
            Nghỉ giữa 2 lượt: {intervalMin}–{intervalMax} phút
          </label>
          <div style={{ display: 'flex', gap: 10 }}>
            <input className="input" type="number" min={1} max={1440} value={intervalMin} onChange={(e) => setIntervalMin(Number(e.target.value))} />
            <input className="input" type="number" min={1} max={1440} value={intervalMax} onChange={(e) => setIntervalMax(Number(e.target.value))} />
          </div>
        </div>

        {(action === 'visitProfile' || action === 'like' || action === 'comment') && (
          <div className="field full">
            <label>Link mục tiêu (tùy chọn)</label>
            <input className="input" placeholder="https://www.facebook.com/..." value={target} onChange={(e) => setTarget(e.target.value)} />
            <span className="hint">Bỏ trống để thao tác ngay trên bảng tin của acc.</span>
          </div>
        )}

        {(action === 'comment' || action === 'postStatus') && (
          <div className="field full">
            <label>Nội dung (mỗi dòng một nội dung, chọn ngẫu nhiên)</label>
            <textarea
              className="textarea"
              rows={3}
              placeholder="Bài viết rất hay!..."
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            {action === 'comment' && text.trim() === '' && (
              <span className="hint">Bỏ trống để dùng danh sách bình luận mẫu trong Cài đặt.</span>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}

import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Activity, AlertTriangle, Layers, Play, Plus, ShieldAlert, Square, Users, Workflow } from 'lucide-react'
import { useApp } from '../store'
import { ACTION_LABELS, fmtDateTime, STATUS_META, type PageKey } from '../utils'
import { PageHeader } from '../components/PageHeader'
import { StatCard } from '../components/StatCard'
import { EmptyState } from '../components/EmptyState'

const TOOLTIP_STYLE = {
  background: '#141b31',
  border: '1px solid rgba(255,255,255,0.14)',
  borderRadius: 10,
  fontSize: 12,
  color: '#e8ebf4'
}

function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Tách riêng biểu đồ 7 ngày & danh sách nhật ký gần đây để log mới không làm re-render PieChart & StatCard */
function ActivityChartCard(): JSX.Element {
  const logs = useApp((s) => s.logs)

  const activityData = useMemo(() => {
    const days: Array<{ key: string; label: string; count: number }> = []
    const byKey = new Map<string, number>()
    const now = new Date()
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now)
      d.setHours(0, 0, 0, 0)
      d.setDate(d.getDate() - i)
      const key = localDateKey(d)
      byKey.set(key, days.length)
      days.push({ key, label: `${d.getDate()}/${d.getMonth() + 1}`, count: 0 })
    }
    for (const l of logs) {
      const idx = byKey.get(localDateKey(new Date(l.time)))
      if (idx !== undefined) days[idx].count += 1
    }
    return days
  }, [logs])

  return (
    <div className="card">
      <div className="card-title">
        <Activity size={14} /> Hoạt động 7 ngày qua
      </div>
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={activityData} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
          <XAxis dataKey="label" tick={{ fill: '#6b7280', fontSize: 11 }} axisLine={false} tickLine={false} />
          <YAxis tick={{ fill: '#6b7280', fontSize: 11 }} axisLine={false} tickLine={false} allowDecimals={false} />
          <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: 'rgba(255,255,255,0.04)' }} />
          <Bar dataKey="count" name="Thao tác" radius={[6, 6, 0, 0]}>
            {activityData.map((d, i) => (
              <Cell key={d.key} fill={i === activityData.length - 1 ? '#8b5cf6' : 'rgba(139,92,246,0.45)'} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

function RecentLogsCard(): JSX.Element {
  const logs = useApp((s) => s.logs)
  const recentLogs = useMemo(() => logs.slice(-6).reverse(), [logs])

  return (
    <div className="card">
      <div className="card-title">
        <Activity size={14} /> Nhật ký gần đây
      </div>
      {recentLogs.length === 0 ? (
        <EmptyState icon={Activity} title="Chưa có nhật ký" desc="Hoạt động của hệ thống sẽ hiển thị ở đây." />
      ) : (
        <div className="log-list" style={{ maxHeight: 280 }}>
          {recentLogs.map((l) => (
            <div key={l.id} className="log-row">
              <span className="log-time">{fmtDateTime(l.time)}</span>
              <span className="log-msg">
                {l.accountName && <span className="log-acc">[{l.accountName}] </span>}
                {l.message}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

interface DashboardProps {
  onNavigate: (page: PageKey) => void
}

export function Dashboard({ onNavigate }: DashboardProps): JSX.Element {
  const accounts = useApp((s) => s.accounts)
  const jobs = useApp((s) => s.jobs)
  const notify = useApp((s) => s.notify)
  const [checkingAll, setCheckingAll] = useState(false)

  const { total, live, checkpoint, banned, statusData } = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const a of accounts) counts[a.status] = (counts[a.status] ?? 0) + 1
    const data = (Object.keys(STATUS_META) as Array<keyof typeof STATUS_META>)
      .filter((s) => counts[s])
      .map((s) => ({ name: STATUS_META[s].label, value: counts[s], color: STATUS_META[s].color }))
    return {
      total: accounts.length,
      live: counts.live ?? 0,
      checkpoint: counts.checkpoint ?? 0,
      banned: (counts.banned ?? 0) + (counts.dead ?? 0),
      statusData: data
    }
  }, [accounts])

  const runningJobs = useMemo(() => jobs.filter((j) => j.running).length, [jobs])

  const handleCheckAll = async (): Promise<void> => {
    if (checkingAll) return
    setCheckingAll(true)
    try {
      const r = await window.api.accounts.check([])
      notify('success', `Đã kiểm tra ${r.done}/${r.total} tài khoản`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Kiểm tra tài khoản thất bại')
    } finally {
      setCheckingAll(false)
    }
  }

  return (
    <div className="page">
      <PageHeader
        title="Bảng điều khiển"
        subtitle="Tổng quan về hệ thống tài khoản của bạn"
        actions={
          <>
            <button className="btn" onClick={() => onNavigate('accounts')}>
              <Plus size={15} /> Thêm tài khoản
            </button>
            <button className="btn btn-primary" disabled={checkingAll || total === 0} onClick={() => void handleCheckAll()}>
              <Play size={15} /> {checkingAll ? 'Đang kiểm tra...' : 'Kiểm tra tất cả'}
            </button>
          </>
        }
      />

      <div className="stats-grid">
        <StatCard label="Tổng tài khoản" value={total} icon={Users} tone="indigo" />
        <StatCard label="Đang hoạt động" value={live} icon={Activity} tone="green" />
        <StatCard label="Bị checkpoint" value={checkpoint} icon={AlertTriangle} tone="amber" />
        <StatCard label="Bị khóa / Cookie chết" value={banned} icon={ShieldAlert} tone="red" />
      </div>

      <div className="dash-grid">
        <div className="card">
          <div className="card-title">
            <Layers size={14} /> Trạng thái tài khoản
          </div>
          {total === 0 ? (
            <EmptyState icon={Users} title="Chưa có tài khoản nào" desc="Thêm tài khoản để bắt đầu quản lý và nuôi acc." />
          ) : (
            <>
              <ResponsiveContainer width="100%" height={220}>
                <PieChart>
                  <Pie data={statusData} dataKey="value" nameKey="name" innerRadius={55} outerRadius={85} paddingAngle={3} stroke="none">
                    {statusData.map((entry) => (
                      <Cell key={entry.name} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                </PieChart>
              </ResponsiveContainer>
              <div className="chart-legend">
                {statusData.map((s) => (
                  <div key={s.name} className="chart-legend-item">
                    <span className="swatch" style={{ background: s.color }} />
                    {s.name} · <b style={{ color: 'var(--text)' }}>{s.value}</b>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <ActivityChartCard />
      </div>

      <div className="dash-grid">
        <div className="card">
          <div className="card-title">
            <Square size={14} /> Kế hoạch đang chạy
          </div>
          {jobs.length === 0 ? (
            <EmptyState icon={Workflow} title="Chưa có kế hoạch" desc="Tạo kế hoạch tự động hóa để nuôi acc hàng loạt." />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {jobs.slice(0, 5).map((j) => (
                <div key={j.id} className="job-stat" style={{ justifyContent: 'space-between', padding: '8px 12px' }}>
                  <span style={{ color: 'var(--text)', fontWeight: 600 }}>{j.name}</span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {j.running ? <span className="run-dot" style={{ fontSize: 10.5 }}>Đang chạy</span> : <span className="muted" style={{ fontSize: 11.5 }}>Tạm dừng</span>}
                    <span className="muted" style={{ fontSize: 11.5 }}>· {j.accountIds.length} acc · {ACTION_LABELS[j.action]}</span>
                  </span>
                </div>
              ))}
              {jobs.length > 5 && (
                <button className="btn btn-ghost btn-sm" onClick={() => onNavigate('longsession')}>
                  Xem tất cả {jobs.length} kế hoạch
                </button>
              )}
            </div>
          )}
        </div>

        <RecentLogsCard />
      </div>

      <div className="muted" style={{ fontSize: 12, marginTop: 20, textAlign: 'center' }}>
        Số kế hoạch đang chạy: <b className="highlight">{runningJobs}</b> — tất cả dữ liệu được lưu cục bộ trên máy của bạn.
      </div>
    </div>
  )
}

import { LayoutDashboard, ScrollText, Settings, Globe, Users, Play, Trash2, X } from 'lucide-react'
import { useApp } from '../store'
import type { PageKey } from '../utils'

const NAV: Array<{ key: PageKey; label: string; icon: typeof Users }> = [
  { key: 'dashboard', label: 'Tổng quan', icon: LayoutDashboard },
  { key: 'accounts', label: 'Tài khoản', icon: Users },
  { key: 'trash', label: 'Thùng rác', icon: Trash2 },
  { key: 'proxies', label: 'Proxy', icon: Globe },
  { key: 'longsession', label: 'Long Session', icon: Play },
  { key: 'logs', label: 'Nhật ký', icon: ScrollText },
  { key: 'settings', label: 'Cài đặt', icon: Settings }
]

interface SidebarProps {
  page: PageKey
  onNavigate: (page: PageKey) => void
}

export function Sidebar({ page, onNavigate }: SidebarProps): JSX.Element {
  const accounts = useApp((s) => s.accounts)
  const deletedAccounts = useApp((s) => s.deletedAccounts)
  const notify = useApp((s) => s.notify)
  const liveCount = accounts.filter((a) => a.status === 'live').length
  const total = accounts.length

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-logo">
          <Users size={22} strokeWidth={2.2} />
        </div>
        <div>
          <div className="brand-name">BinCare</div>
          <div className="brand-sub">Quản lý & nuôi tài khoản</div>
        </div>
      </div>

      <nav className="nav">
        {NAV.map((item) => {
          const Icon = item.icon
          return (
            <div
              key={item.key}
              className={`nav-item ${page === item.key ? 'active' : ''}`}
              onClick={() => onNavigate(item.key)}
            >
              <Icon size={17} strokeWidth={2} />
              {item.label}
              {item.key === 'trash' && deletedAccounts.length > 0 && (
                <span style={{ marginLeft: 'auto', background: 'var(--red)', color: '#fff', borderRadius: 10, padding: '1px 7px', fontSize: 11, fontWeight: 600 }}>
                  {deletedAccounts.length}
                </span>
              )}
            </div>
          )
        })}
      </nav>

      <div className="sidebar-footer">
        <button
          className="btn btn-sm"
          style={{ width: '100%', marginBottom: 8, fontSize: 11 }}
          onClick={async () => {
            try {
              await window.api.browser.stopAll().catch(() => undefined)
              const n = await window.api.browser.closeAll()
              notify('info', n > 0 ? `Đã dừng và đóng ${n} cửa sổ trình duyệt` : 'Đã gửi lệnh dừng tất cả thao tác')
            } catch (err) {
              notify('error', err instanceof Error ? err.message : 'Không thể đóng trình duyệt')
            }
          }}
          title="Dừng tất cả + Đóng tất cả cửa sổ trình duyệt"
        >
          <X size={13} /> Đóng browser
        </button>
        <div className="live-pill">
          <span className="dot-live">Hoạt động</span>
          <span className="highlight">
            {liveCount}/{total}
          </span>
        </div>
        <div className="version">BinCare v1.0.0</div>
      </div>
    </aside>
  )
}

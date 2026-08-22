import { useState } from 'react'
import { LayoutDashboard, ScrollText, Settings, Globe, Users, Play, X } from 'lucide-react'
import { useApp } from '../store'
import type { PageKey } from '../utils'

const NAV: Array<{ key: PageKey; label: string; icon: typeof Users }> = [
  { key: 'dashboard', label: 'Tổng quan', icon: LayoutDashboard },
  { key: 'accounts', label: 'Tài khoản', icon: Users },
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
            </div>
          )
        })}
      </nav>

      <div className="sidebar-footer">
        <button
          className="btn btn-sm"
          style={{ width: '100%', marginBottom: 8, fontSize: 11 }}
          onClick={() => {
            void window.api.browser.stopAll().catch(() => undefined)
            void window.api.browser.closeAll().then((n) => {
              // Không có notify ở sidebar — dùng alert đơn giản
              if (n > 0) alert(`Đã đóng ${n} cửa sổ trình duyệt`)
            })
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

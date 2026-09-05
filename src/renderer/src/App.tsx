import { useEffect, useState } from 'react'
import { Sidebar } from './components/Sidebar'
import { Toasts } from './components/Toasts'
import { Dashboard } from './pages/Dashboard'
import { Accounts } from './pages/Accounts'
import { Proxies } from './pages/Proxies'
import { LongSessionPage } from './pages/LongSession'
import { Logs } from './pages/Logs'
import { SettingsPage } from './pages/Settings'
import { Trash } from './pages/Trash'
import { useApp } from './store'
import type { PageKey } from './utils'

export default function App(): JSX.Element {
  const [page, setPage] = useState<PageKey>('dashboard')
  const ready = useApp((s) => s.ready)
  const hydrate = useApp((s) => s.hydrate)

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  return (
    <div className="app">
      <Sidebar page={page} onNavigate={setPage} />
      <main className="main">
        {!ready ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 10 }}>
            <span className="spinner" />
            <span className="muted">Đang tải dữ liệu...</span>
          </div>
        ) : (
          <>
            {page === 'dashboard' && <Dashboard onNavigate={setPage} />}
            {page === 'accounts' && <Accounts />}
            {page === 'trash' && <Trash />}
            {page === 'proxies' && <Proxies />}
            {page === 'longsession' && <LongSessionPage />}
            {page === 'logs' && <Logs />}
            {page === 'settings' && <SettingsPage />}
          </>
        )}
      </main>
      <Toasts />
    </div>
  )
}

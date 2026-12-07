import { Component, type ErrorInfo, type ReactNode, useEffect, useState } from 'react'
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

interface ErrorBoundaryState {
  error: Error | null
}

class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Renderer ErrorBoundary:', error, info)
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100vh', gap: 12, padding: 24, textAlign: 'center' }}>
          <h2 style={{ margin: 0 }}>Đã xảy ra lỗi giao diện</h2>
          <p className="muted" style={{ maxWidth: 480, margin: 0 }}>{this.state.error.message}</p>
          <button className="btn btn-primary" onClick={() => this.setState({ error: null })}>
            Thử tải lại giao diện
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

export default function App(): JSX.Element {
  const [page, setPage] = useState<PageKey>('dashboard')
  const ready = useApp((s) => s.ready)
  const initError = useApp((s) => s.initError)
  const hydrate = useApp((s) => s.hydrate)

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  return (
    <ErrorBoundary>
      <div className="app">
        <Sidebar page={page} onNavigate={setPage} />
        <main className="main">
          {!ready ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 12 }}>
              {initError ? (
                <>
                  <span style={{ color: 'var(--red)', fontWeight: 600 }}>Lỗi khởi tạo: {initError}</span>
                  <button className="btn btn-primary" onClick={() => void hydrate()}>
                    Thử lại
                  </button>
                </>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span className="spinner" />
                  <span className="muted">Đang tải dữ liệu...</span>
                </div>
              )}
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
    </ErrorBoundary>
  )
}

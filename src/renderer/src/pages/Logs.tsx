import { useEffect, useMemo, useRef, useState } from 'react'
import { ScrollText, Search, Trash2 } from 'lucide-react'
import { useApp } from '../store'
import { LOG_COLORS, LOG_LABELS, fmtDateTime } from '../utils'
import type { LogLevel } from '../../../main/types'
import { PageHeader } from '../components/PageHeader'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { EmptyState } from '../components/EmptyState'

const LEVELS: Array<{ key: 'all' | LogLevel; label: string }> = [
  { key: 'all', label: 'Tất cả' },
  { key: 'success', label: 'Thành công' },
  { key: 'info', label: 'Thông tin' },
  { key: 'warn', label: 'Cảnh báo' },
  { key: 'error', label: 'Lỗi' }
]

export function Logs(): JSX.Element {
  const logs = useApp((s) => s.logs)
  const notify = useApp((s) => s.notify)
  const [filter, setFilter] = useState<'all' | LogLevel>('all')
  const [search, setSearch] = useState('')
  const [autoScroll, setAutoScroll] = useState(true)
  const [confirmClear, setConfirmClear] = useState(false)
  const [visibleLimit, setVisibleLimit] = useState(200)
  const listRef = useRef<HTMLDivElement>(null)

  const entries = useMemo(() => {
    const q = search.trim().toLowerCase()
    return [...logs]
      .reverse()
      .filter((l) => (filter === 'all' || l.level === filter) && (!q || l.message.toLowerCase().includes(q) || (l.accountName ?? '').toLowerCase().includes(q)))
  }, [logs, filter, search])

  const visibleEntries = useMemo(() => entries.slice(0, visibleLimit), [entries, visibleLimit])

  const newestId = entries[0]?.id
  useEffect(() => {
    if (autoScroll && listRef.current) {
      listRef.current.scrollTop = 0
    }
  }, [newestId, autoScroll])

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: logs.length }
    for (const l of logs) c[l.level] = (c[l.level] ?? 0) + 1
    return c
  }, [logs])

  return (
    <div className="page">
      <PageHeader
        title="Nhật ký hoạt động"
        subtitle={`${logs.length} sự kiện được ghi lại`}
        actions={
          <>
            <label className="checkbox-row">
              <input type="checkbox" checked={autoScroll} onChange={(e) => setAutoScroll(e.target.checked)} />
              Tự cuộn theo log mới
            </label>
            <button className="btn btn-danger" onClick={() => setConfirmClear(true)} disabled={logs.length === 0}>
              <Trash2 size={15} /> Xóa nhật ký
            </button>
          </>
        }
      />

      <div className="toolbar">
        <div className="search-box">
          <Search size={15} />
          <input className="input" placeholder="Tìm trong nhật ký..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="filter-tabs">
          {LEVELS.map((f) => (
            <button key={f.key} className={`filter-tab ${filter === f.key ? 'active' : ''}`} onClick={() => setFilter(f.key)}>
              {f.label} <span style={{ marginLeft: 4, opacity: 0.7 }}>{counts[f.key] ?? 0}</span>
            </button>
          ))}
        </div>
      </div>

      {entries.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={ScrollText}
            title={logs.length === 0 ? 'Chưa có nhật ký' : 'Không có kết quả phù hợp'}
            desc="Hoạt động kiểm tra acc, nuôi acc và lỗi hệ thống sẽ hiển thị ở đây theo thời gian thực."
          />
        </div>
      ) : (
        <div className="log-list" ref={listRef}>
          {visibleEntries.map((l) => (
            <div key={l.id} className="log-row">
              <span className="log-time">{fmtDateTime(l.time)}</span>
              <span
                className="log-msg"
                style={{ borderLeft: `3px solid ${LOG_COLORS[l.level]}`, paddingLeft: 10 }}
              >
                <span className="muted" style={{ fontSize: 11, marginRight: 6 }}>
                  {LOG_LABELS[l.level]}
                </span>
                {l.accountName && <span className="log-acc">[{l.accountName}] </span>}
                {l.message}
              </span>
            </div>
          ))}
          {entries.length > visibleLimit && (
            <button
              className="btn btn-sm"
              style={{ alignSelf: 'center', marginTop: 8 }}
              onClick={() => setVisibleLimit((n) => n + 200)}
            >
              Xem thêm ({entries.length - visibleLimit} dòng còn lại)
            </button>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmClear}
        title="Xóa toàn bộ nhật ký"
        message="Toàn bộ nhật ký hoạt động sẽ bị xóa vĩnh viễn. Bạn có chắc chắn?"
        confirmLabel="Xóa tất cả"
        onConfirm={async () => {
          await window.api.logs.clear()
          setConfirmClear(false)
          notify('success', 'Đã xóa toàn bộ nhật ký')
        }}
        onCancel={() => setConfirmClear(false)}
      />
    </div>
  )
}

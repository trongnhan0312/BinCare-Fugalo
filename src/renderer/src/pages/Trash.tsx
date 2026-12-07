import { useState } from 'react'
import { Trash2, RotateCcw, X, Search, Check } from 'lucide-react'
import { useApp } from '../store'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { STATUS_META } from '../utils'

export function Trash(): JSX.Element {
  const deletedAccounts = useApp((s) => s.deletedAccounts)
  const notify = useApp((s) => s.notify)
  const refresh = useApp((s) => s.refresh)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState('')
  const [confirmRestore, setConfirmRestore] = useState(false)
  const [confirmPermanent, setConfirmPermanent] = useState(false)
  const [confirmEmpty, setConfirmEmpty] = useState(false)

  const filtered = deletedAccounts.filter((a) => {
    if (!search) return true
    const q = search.toLowerCase()
    return (
      a.name.toLowerCase().includes(q) ||
      a.uid.includes(q) ||
      (a.email ?? '').toLowerCase().includes(q)
    )
  })

  const toggle = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allFilteredSelected = filtered.length > 0 && filtered.every((a) => selected.has(a.id))

  const toggleAll = (): void => {
    if (allFilteredSelected) {
      setSelected((prev) => {
        const next = new Set(prev)
        for (const a of filtered) next.delete(a.id)
        return next
      })
    } else {
      setSelected((prev) => {
        const next = new Set(prev)
        for (const a of filtered) next.add(a.id)
        return next
      })
    }
  }

  const doRestore = async (): Promise<void> => {
    if (selected.size === 0) return
    try {
      await window.api.accounts.restoreFromTrash([...selected])
      setSelected(new Set())
      setConfirmRestore(false)
      await refresh()
      notify('success', `Đã khôi phục ${selected.size} tài khoản`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Khôi phục thất bại')
    }
  }

  const doPermanentDelete = async (): Promise<void> => {
    if (selected.size === 0) return
    try {
      await window.api.accounts.permanentDelete([...selected])
      setSelected(new Set())
      setConfirmPermanent(false)
      await refresh()
      notify('success', `Đã xóa vĩnh viễn ${selected.size} tài khoản`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Xóa thất bại')
    }
  }

  const doEmptyTrash = async (): Promise<void> => {
    try {
      await window.api.accounts.emptyTrash()
      setSelected(new Set())
      setConfirmEmpty(false)
      await refresh()
      notify('success', 'Đã xóa hết thùng rác')
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Xóa thất bại')
    }
  }

  return (
    <div className='page'>
      <div className='page-header'>
        <div>
          <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Trash2 size={20} /> Thùng rác
          </h2>
          <div className='muted' style={{ marginTop: 4 }}>
            {deletedAccounts.length} tài khoản đã xóa — khôi phục hoặc xóa vĩnh viễn
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {selected.size > 0 && (
            <>
              <button className='btn btn-sm' onClick={() => setConfirmRestore(true)}>
                <RotateCcw size={14} /> Khôi phục ({selected.size})
              </button>
              <button className='btn btn-sm btn-danger' onClick={() => setConfirmPermanent(true)}>
                <X size={14} /> Xóa vĩnh viễn ({selected.size})
              </button>
            </>
          )}
          {deletedAccounts.length > 0 && (
            <button className='btn btn-sm btn-danger' onClick={() => setConfirmEmpty(true)}>
              <Trash2 size={14} /> Xóa hết
            </button>
          )}
        </div>
      </div>

      {/* Search */}
      <div style={{ marginBottom: 12, display: 'flex', gap: 8, alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: 1, maxWidth: 400 }}>
          <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', opacity: 0.5 }} />
          <input
            className='input'
            placeholder='Tìm theo tên, UID, email...'
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ paddingLeft: 32 }}
          />
        </div>
        <span className='muted' style={{ fontSize: 12 }}>{filtered.length} kết quả</span>
      </div>

      {/* Table */}
      {filtered.length === 0 ? (
        <div style={{ textAlign: 'center', padding: 60, opacity: 0.5 }}>
          <Trash2 size={40} style={{ marginBottom: 12 }} />
          <div>{deletedAccounts.length === 0 ? 'Thùng rác trống' : 'Không tìm thấy tài khoản'}</div>
        </div>
      ) : (
        <div style={{ overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr>
                <th style={{ padding: '8px 10px', textAlign: 'left', borderBottom: '1px solid var(--border)' }}>
                  <div
                    onClick={toggleAll}
                    style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
                  >
                    <div
                      style={{
                        width: 16, height: 16, borderRadius: 3, border: '1.5px solid var(--border)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        background: allFilteredSelected ? 'var(--accent)' : 'transparent'
                      }}
                    >
                      {allFilteredSelected && <Check size={11} color='#fff' />}
                    </div>
                    Chọn tất cả
                  </div>
                </th>
                <th style={{ padding: '8px 10px', textAlign: 'left', borderBottom: '1px solid var(--border)' }}>Tên</th>
                <th style={{ padding: '8px 10px', textAlign: 'left', borderBottom: '1px solid var(--border)' }}>UID</th>
                <th style={{ padding: '8px 10px', textAlign: 'left', borderBottom: '1px solid var(--border)' }}>Email</th>
                <th style={{ padding: '8px 10px', textAlign: 'left', borderBottom: '1px solid var(--border)' }}>Trạng thái</th>
                <th style={{ padding: '8px 10px', textAlign: 'left', borderBottom: '1px solid var(--border)' }}>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((acc) => {
                const meta = STATUS_META[acc.status]
                return (
                  <tr
                    key={acc.id}
                    onClick={() => toggle(acc.id)}
                    style={{
                      cursor: 'pointer',
                      background: selected.has(acc.id) ? 'var(--panel-hover)' : 'transparent'
                    }}
                  >
                    <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)' }}>
                      <div
                        style={{
                          width: 16, height: 16, borderRadius: 3, border: '1.5px solid var(--border)',
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          background: selected.has(acc.id) ? 'var(--accent)' : 'transparent'
                        }}
                      >
                        {selected.has(acc.id) && <Check size={11} color='#fff' />}
                      </div>
                    </td>
                    <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)' }}>{acc.name}</td>
                    <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', fontFamily: 'monospace', fontSize: 12 }}>{acc.uid}</td>
                    <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', fontSize: 12 }}>{acc.email || '—'}</td>
                    <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)' }}>
                      <span style={{ color: meta?.color ?? '#999', fontSize: 12 }}>{meta?.label ?? acc.status}</span>
                    </td>
                    <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)' }}>
                      <button
                        className='btn btn-sm'
                        onClick={(e) => {
                          e.stopPropagation()
                          setSelected(new Set([acc.id]))
                          setConfirmRestore(true)
                        }}
                        title='Khôi phục tài khoản này'
                      >
                        <RotateCcw size={13} />
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={confirmRestore}
        title='Khôi phục tài khoản'
        message={`Khôi phục ${selected.size} tài khoản về danh sách chính?`}
        confirmLabel='Khôi phục'
        onConfirm={() => void doRestore()}
        onCancel={() => setConfirmRestore(false)}
      />
      <ConfirmDialog
        open={confirmPermanent}
        title='Xóa vĩnh viễn'
        message={`Xóa vĩnh viễn ${selected.size} tài khoản? Hành động này KHÔNG thể hoàn tác.`}
        confirmLabel='Xóa vĩnh viễn'
        onConfirm={() => void doPermanentDelete()}
        onCancel={() => setConfirmPermanent(false)}
      />
      <ConfirmDialog
        open={confirmEmpty}
        title='Xóa hết thùng rác'
        message={`Xóa vĩnh viễn tất cả ${deletedAccounts.length} tài khoản trong thùng rác? Hành động này KHÔNG thể hoàn tác.`}
        confirmLabel='Xóa hết'
        onConfirm={() => void doEmptyTrash()}
        onCancel={() => setConfirmEmpty(false)}
      />
    </div>
  )
}

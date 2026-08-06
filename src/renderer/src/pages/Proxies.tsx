import { useEffect, useMemo, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { Globe, Pencil, Plus, Trash2, Zap } from 'lucide-react'
import { useApp } from '../store'
import { fmtRelative, menuPosition, parseProxies } from '../utils'
import type { ProxyInfo, ProxyProtocol } from '../../../main/types'
import { PageHeader } from '../components/PageHeader'
import { Modal } from '../components/Modal'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { EmptyState } from '../components/EmptyState'

export function Proxies(): JSX.Element {
  const proxies = useApp((s) => s.proxies)
  const accounts = useApp((s) => s.accounts)
  const notify = useApp((s) => s.notify)

  const usedCounts = useMemo(() => {
    const m: Record<string, number> = {}
    for (const a of accounts) {
      if (a.proxyId) m[a.proxyId] = (m[a.proxyId] ?? 0) + 1
    }
    return m
  }, [accounts])

  const [addOpen, setAddOpen] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [removeIds, setRemoveIds] = useState<string[]>([])
  const [testing, setTesting] = useState<Set<string>>(new Set())
  const [testingAll, setTestingAll] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null)
  const [editProxy, setEditProxy] = useState<ProxyInfo | null>(null)
  // Dòng cuối cùng được click bằng chuột trái — mốc để chọn khoảng liên tiếp bằng Shift
  const [lastAnchor, setLastAnchor] = useState<string | null>(null)

  const toggleSelect = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAll = (): void => {
    setSelected((prev) => {
      if (proxies.length && proxies.every((p) => prev.has(p.id))) return new Set()
      return new Set(proxies.map((p) => p.id))
    })
  }

  // Chọn dòng bằng chuột trái: click thường → chọn riêng dòng đó; Ctrl/Cmd+click → thêm/bỏ dòng;
  // Shift+click → chọn khoảng liên tiếp từ dòng mốc (lastAnchor) tới dòng vừa click
  const rowClick = (e: MouseEvent<HTMLTableRowElement>, id: string): void => {
    // Không chặn thao tác với checkbox / nút bên trong dòng
    if ((e.target as HTMLElement).closest('button, input, a, select')) return
    if (e.shiftKey) {
      const ids = proxies.map((p) => p.id)
      const from = ids.indexOf(lastAnchor ?? '')
      const to = ids.indexOf(id)
      if (lastAnchor && from >= 0 && to >= 0) {
        const [start, end] = from < to ? [from, to] : [to, from]
        setSelected(new Set(ids.slice(start, end + 1)))
        return
      }
    }
    if (e.ctrlKey || e.metaKey) {
      toggleSelect(id)
      setLastAnchor(id)
      return
    }
    setSelected(new Set([id]))
    setLastAnchor(id)
  }

  // Đóng menu chuột phải khi click ra ngoài / nhấn Escape / cuộn trang / thay đổi kích thước cửa sổ
  useEffect(() => {
    if (!ctxMenu) return
    const close = (): void => setCtxMenu(null)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setCtxMenu(null)
    }
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [ctxMenu])

  // Phím tắt: Ctrl+A chọn tất cả proxy, Delete xóa proxy đang chọn (có hộp xác nhận)
  useEffect(() => {
    const onShortcut = (e: KeyboardEvent): void => {
      // Không can thiệp khi đang gõ trong ô nhập liệu hoặc khi có modal đang mở
      if ((e.target as HTMLElement).closest('input, textarea, select, .modal-overlay')) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        setSelected(new Set(proxies.map((p) => p.id)))
      } else if (e.key === 'Delete' && selected.size > 0) {
        e.preventDefault()
        setRemoveIds([...selected])
        setConfirmRemove(true)
      }
    }
    window.addEventListener('keydown', onShortcut)
    return () => window.removeEventListener('keydown', onShortcut)
  }, [proxies, selected.size])

  const runMenuAction = (fn: () => void): void => {
    setCtxMenu(null)
    fn()
  }

  const doTest = async (id: string): Promise<void> => {
    setTesting((prev) => new Set(prev).add(id))
    try {
      const res = await window.api.proxies.test(id)
      if (res.ok) {
        notify('success', `Proxy hoạt động — IP: ${res.ip ?? '?'} · ${res.latencyMs}ms${res.warning ? ` (${res.warning})` : ''}`)
      } else notify('error', `Proxy lỗi: ${res.error ?? 'không kết nối được'}`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Kiểm tra thất bại')
    } finally {
      setTesting((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }

  const doTestMany = async (ids: string[]): Promise<void> => {
    setTesting((prev) => new Set([...prev, ...ids]))
    try {
      const results = await Promise.all(ids.map((id) => window.api.proxies.test(id)))
      const ok = results.filter((r) => r.ok).length
      notify('success', `Đã kiểm tra ${ids.length} proxy — hoạt động ${ok}`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Kiểm tra thất bại')
    } finally {
      setTesting((prev) => {
        const next = new Set(prev)
        for (const id of ids) next.delete(id)
        return next
      })
    }
  }

  const doTestAll = async (): Promise<void> => {
    setTestingAll(true)
    try {
      const res = await window.api.proxies.testAll()
      notify('success', `Đã kiểm tra ${res.done}/${res.total} proxy`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Kiểm tra thất bại')
    } finally {
      setTestingAll(false)
    }
  }

  // Số proxy theo từng trạng thái — hiển thị trong thanh trạng thái dưới bảng
  const statusCounts = useMemo(() => {
    const m = { ok: 0, fail: 0, untested: 0 }
    for (const p of proxies) m[p.status] = (m[p.status] ?? 0) + 1
    return m
  }, [proxies])

  const doRemove = async (): Promise<void> => {
    try {
      await window.api.proxies.remove(removeIds)
      notify('success', `Đã xóa ${removeIds.length} proxy`)
      setSelected((prev) => {
        const next = new Set(prev)
        for (const id of removeIds) next.delete(id)
        return next
      })
      setRemoveIds([])
      setConfirmRemove(false)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Xóa thất bại')
    }
  }

  return (
    <div className="page">
      <PageHeader
        title="Quản lý proxy"
        subtitle="Mỗi tài khoản có thể gắn một proxy riêng để phân tán IP"
        actions={
          <>
            <button className="btn" onClick={() => void doTestAll()} disabled={proxies.length === 0 || testingAll}>
              {testingAll ? <span className="spinner" /> : <Zap size={15} />} Kiểm tra tất cả
            </button>
            <button className="btn btn-primary" onClick={() => setAddOpen(true)}>
              <Plus size={15} /> Thêm proxy
            </button>
          </>
        }
      />

      {/* Thao tác với proxy đang chọn */}
      {selected.size > 0 && (
        <div className="toolbar" style={{ marginTop: 12 }}>
          <button className="btn btn-sm" onClick={() => void doTestMany([...selected])} disabled={testing.size > 0}>
            <Zap size={14} /> Kiểm tra ({selected.size})
          </button>
          <button
            className="btn btn-sm"
            onClick={() => setEditProxy(proxies.find((p) => selected.has(p.id)) ?? null)}
            disabled={selected.size !== 1}
            title={selected.size === 1 ? undefined : 'Chọn đúng 1 proxy để sửa'}
          >
            <Pencil size={14} /> Sửa ({selected.size})
          </button>
          <button
            className="btn btn-sm btn-danger"
            onClick={() => {
              setRemoveIds([...selected])
              setConfirmRemove(true)
            }}
          >
            <Trash2 size={14} /> Xóa ({selected.size})
          </button>
        </div>
      )}

      {proxies.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={Globe}
            title="Chưa có proxy nào"
            desc="Thêm proxy theo định dạng host:port hoặc host:port:user:pass — mỗi dòng một proxy."
            action={
              <button className="btn btn-primary" onClick={() => setAddOpen(true)}>
                <Plus size={15} /> Thêm proxy đầu tiên
              </button>
            }
          />
        </div>
      ) : (
        <>
          <div className="muted" style={{ marginBottom: 8, fontSize: 12 }}>
            💡 Mẹo: click để chọn 1 dòng · giữ <b>Ctrl</b> để thêm/bỏ dòng · giữ <b>Shift</b> để chọn khoảng liên tiếp · <b>Ctrl+A</b> chọn tất cả · <b>Delete</b> xóa đang chọn · chuột phải mở menu nhanh
          </div>
          <div className="table-wrap">
            <table className="data-table" style={{ minWidth: 760 }}>
            <thead>
              <tr>
                <th style={{ width: 36 }}>
                  <input type="checkbox" checked={proxies.length > 0 && proxies.every((p) => selected.has(p.id))} onChange={toggleAll} />
                </th>
                <th>Proxy</th>
                <th>Loại</th>
                <th>Tài khoản dùng</th>
                <th>Trạng thái</th>
                <th>Kiểm tra gần nhất</th>
                <th style={{ textAlign: 'right' }}>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {proxies.map((p) => {
                const used = usedCounts[p.id] ?? 0
                return (
                  <tr
                    key={p.id}
                    onClick={(e) => rowClick(e, p.id)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      // Chuột phải vào dòng chưa chọn → chọn riêng dòng đó; đã chọn thì giữ nguyên cả khối
                      if (!selected.has(p.id)) {
                        setSelected(new Set([p.id]))
                      }
                      setCtxMenu({ x: e.clientX, y: e.clientY })
                    }}
                  >
                    <td>
                      <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggleSelect(p.id)} />
                    </td>
                    <td>
                      <div className="cell-main cell-mono">
                        {p.host}:{p.port}
                      </div>
                      {p.username && <div className="cell-sub cell-mono">{p.username}</div>}
                    </td>
                    <td>
                      <span className="badge badge-neutral">{p.protocol.toUpperCase()}</span>
                    </td>
                    <td className="muted">{used} acc</td>
                    <td>
                      {p.status === 'ok' && (
                        <span className="badge badge-ok">
                          <span className="dot" style={{ background: '#22c55e' }} /> OK {p.latencyMs !== null ? `· ${p.latencyMs}ms` : ''}
                        </span>
                      )}
                      {p.status === 'fail' && (
                        <span className="badge badge-fail" title={p.lastError ?? 'Không kết nối được qua proxy'}>
                          <span className="dot" style={{ background: '#ef4444' }} /> Lỗi
                        </span>
                      )}
                      {p.status === 'fail' && p.lastError && (
                        <div className="cell-sub" style={{ color: '#f87171', maxWidth: 260 }} title={p.lastError}>
                          {p.lastError}
                        </div>
                      )}
                      {p.status === 'untested' && <span className="badge badge-neutral">Chưa kiểm tra</span>}
                    </td>
                    <td className="muted">{fmtRelative(p.lastTest)}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                        <button className="btn btn-sm" onClick={() => void doTest(p.id)} disabled={testing.has(p.id)}>
                          {testing.has(p.id) ? <span className="spinner" /> : <Zap size={13} />}
                          Kiểm tra
                        </button>
                        <button className="btn btn-sm" onClick={() => setEditProxy(p)} title="Sửa">
                          <Pencil size={13} />
                        </button>
                        <button
                          className="btn btn-sm btn-danger"
                          onClick={() => {
                            setRemoveIds([p.id])
                            setConfirmRemove(true)
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          </div>
        </>
      )}

      {/* Thanh trạng thái chọn dòng */}
      <div className="table-status">
        <span>
          {selected.size > 0 ? (
            <>
              Đang chọn <b className="highlight">{selected.size}</b>/{proxies.length} proxy
            </>
          ) : (
            <>
              Chưa chọn proxy nào · Tổng <b>{proxies.length}</b> proxy
            </>
          )}
        </span>
        <span className="table-status-right">
          <span className="table-status-stat">
            <span className="dot" style={{ background: '#22c55e' }} /> OK {statusCounts.ok}
          </span>
          <span className="table-status-stat">
            <span className="dot" style={{ background: '#ef4444' }} /> Lỗi {statusCounts.fail}
          </span>
          <span className="table-status-stat">
            <span className="dot" style={{ background: '#94a3b8' }} /> Chưa kiểm tra {statusCounts.untested}
          </span>
        </span>
      </div>

      <AddProxyModal open={addOpen} onClose={() => setAddOpen(false)} />
      <EditProxyModal proxy={editProxy} onClose={() => setEditProxy(null)} />
      <ConfirmDialog
        open={confirmRemove}
        title="Xóa proxy"
        message={`Xóa ${removeIds.length} proxy? Các tài khoản đang dùng proxy này sẽ quay lại "không dùng proxy".`}
        confirmLabel="Xóa"
        onConfirm={() => void doRemove()}
        onCancel={() => setConfirmRemove(false)}
      />

      {/* Menu chuột phải */}
      {ctxMenu &&
        createPortal(
        <div className="context-menu" style={menuPosition(ctxMenu.x, ctxMenu.y, 230, 185)}>
          <div className="context-menu-header">{selected.size} proxy đã chọn</div>
          <button className="context-menu-item" onClick={() => runMenuAction(() => void doTestMany([...selected]))}>
            <Zap size={14} /> Kiểm tra
          </button>
          <button
            className="context-menu-item"
            disabled={selected.size !== 1}
            title={selected.size === 1 ? undefined : 'Chọn đúng 1 proxy để sửa'}
            onClick={() => runMenuAction(() => setEditProxy(proxies.find((p) => selected.has(p.id)) ?? null))}
          >
            <Pencil size={14} /> Sửa
          </button>
          <div className="context-menu-sep" />
          <button
            className="context-menu-item danger"
            onClick={() =>
              runMenuAction(() => {
                setRemoveIds([...selected])
                setConfirmRemove(true)
              })
            }
          >
            <Trash2 size={14} /> Xóa
          </button>
        </div>,
        document.body
      )}
    </div>
  )
}

// ============ Thêm proxy ============

function AddProxyModal({ open, onClose }: { open: boolean; onClose: () => void }): JSX.Element | null {
  const notify = useApp((s) => s.notify)
  const [text, setText] = useState('')

  const parsed = parseProxies(text)

  const submit = async (): Promise<void> => {
    if (parsed.length === 0) {
      notify('error', 'Không nhận diện được proxy nào. Định dạng: host:port hoặc host:port:user:pass')
      return
    }
    try {
      const count = await window.api.proxies.add(parsed)
      notify('success', `Đã thêm ${count} proxy`)
      setText('')
      onClose()
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Thêm proxy thất bại')
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Thêm proxy"
      subtitle="Mỗi dòng một proxy. Hỗ trợ HTTP và SOCKS5."
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Hủy
          </button>
          <button className="btn btn-primary" onClick={() => void submit()}>
            <Plus size={15} /> Thêm {parsed.length > 0 ? parsed.length : ''} proxy
          </button>
        </>
      }
    >
      <div className="field">
        <label>Danh sách proxy</label>
        <textarea
          className="textarea mono"
          rows={8}
          placeholder={'103.12.34.56:8080\n45.67.89.10:3128:username:password\nsocks5://198.51.100.7:1080:user:pass'}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <span className="hint">
          {parsed.length > 0 ? `Nhận diện ${parsed.length} proxy hợp lệ. ` : ''}
          Định dạng: <code>host:port</code> · <code>host:port:user:pass</code> · <code>socks5://host:port</code>
        </span>
      </div>
    </Modal>
  )
}

// ============ Sửa proxy ============

function EditProxyModal({ proxy, onClose }: { proxy: ProxyInfo | null; onClose: () => void }): JSX.Element | null {
  const notify = useApp((s) => s.notify)
  const [protocol, setProtocol] = useState<ProxyProtocol>('http')
  const [host, setHost] = useState('')
  const [port, setPort] = useState(0)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')

  // Đồng bộ khi mở modal với proxy khác
  const [lastId, setLastId] = useState<string | null>(null)
  if (proxy && proxy.id !== lastId) {
    setLastId(proxy.id)
    setProtocol(proxy.protocol)
    setHost(proxy.host)
    setPort(proxy.port)
    setUsername(proxy.username)
    setPassword(proxy.password)
  }

  if (!proxy) return null

  const submit = async (): Promise<void> => {
    if (!host.trim() || !Number(port)) {
      notify('error', 'Host và cổng không hợp lệ')
      return
    }
    try {
      await window.api.proxies.update({
        ...proxy,
        protocol,
        host: host.trim(),
        port: Number(port),
        username,
        password
      })
      notify('success', 'Đã cập nhật proxy')
      onClose()
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Cập nhật thất bại')
    }
  }

  return (
    <Modal
      open={!!proxy}
      onClose={onClose}
      title="Sửa proxy"
      subtitle={`${proxy.host}:${proxy.port}`}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Hủy
          </button>
          <button className="btn btn-primary" onClick={() => void submit()}>
            Lưu thay đổi
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="field">
          <label>Loại</label>
          <select className="select" value={protocol} onChange={(e) => setProtocol(e.target.value as ProxyProtocol)}>
            <option value="http">HTTP</option>
            <option value="socks5">SOCKS5</option>
          </select>
        </div>
        <div className="field">
          <label>Cổng</label>
          <input className="input" type="number" min={1} max={65535} value={port} onChange={(e) => setPort(Number(e.target.value))} />
        </div>
        <div className="field full">
          <label>Host</label>
          <input className="input mono" value={host} onChange={(e) => setHost(e.target.value)} />
        </div>
        <div className="field">
          <label>Username (tùy chọn)</label>
          <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} />
        </div>
        <div className="field">
          <label>Password (tùy chọn)</label>
          <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
      </div>
    </Modal>
  )
}

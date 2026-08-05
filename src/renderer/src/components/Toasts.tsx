import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react'
import { useApp, type Toast } from '../store'

function ToastIcon({ type }: { type: Toast['type'] }): JSX.Element {
  if (type === 'success') return <CheckCircle2 size={17} color="#22c55e" className="toast-icon" />
  if (type === 'error') return <XCircle size={17} color="#ef4444" className="toast-icon" />
  if (type === 'warn') return <AlertTriangle size={17} color="#f59e0b" className="toast-icon" />
  return <Info size={17} color="#06b6d4" className="toast-icon" />
}

export function Toasts(): JSX.Element {
  const toasts = useApp((s) => s.toasts)
  const dismiss = useApp((s) => s.dismissToast)

  if (!toasts.length) return <></>

  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.type}`} onClick={() => dismiss(t.id)}>
          <ToastIcon type={t.type} />
          <div style={{ wordBreak: 'break-word' }}>{t.message}</div>
        </div>
      ))}
    </div>
  )
}

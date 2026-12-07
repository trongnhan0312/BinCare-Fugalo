import { AlertTriangle } from 'lucide-react'
import { Modal } from './Modal'

interface ConfirmDialogProps {
  open: boolean
  title: string
  message: string
  confirmLabel?: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Xác nhận',
  danger = true,
  onConfirm,
  onCancel
}: ConfirmDialogProps): JSX.Element | null {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      footer={
        <>
          <button className="btn" onClick={onCancel}>
            Hủy
          </button>
          <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <div
          style={{
            width: 38,
            height: 38,
            borderRadius: 11,
            background: danger ? 'rgba(239,68,68,0.12)' : 'rgba(99,102,241,0.12)',
            border: `1px solid ${danger ? 'rgba(239,68,68,0.35)' : 'rgba(99,102,241,0.35)'}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: danger ? '#fca5a5' : '#c7d2fe',
            flexShrink: 0
          }}
        >
          <AlertTriangle size={19} />
        </div>
        <div className="muted" style={{ fontSize: 13.5, paddingTop: 3 }}>
          {message}
        </div>
      </div>
    </Modal>
  )
}

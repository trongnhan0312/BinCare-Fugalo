import type { AccountStatus, CheckpointType } from '../../../main/types'
import { STATUS_META } from '../utils'

interface StatusBadgeProps {
  status: AccountStatus
  checkpointType?: CheckpointType | null
}

export function StatusBadge({ status, checkpointType }: StatusBadgeProps): JSX.Element {
  const meta = STATUS_META[status] ?? { label: String(status), color: '#64748b' }
  // Acc checkpoint hiển thị kèm loại: "Checkpoint 282" / "Checkpoint 956"
  // Nếu chưa xác định được loại → hiển thị "Checkpoint 282" (loại phổ biến nhất) thay vì chỉ "Checkpoint"
  const effectiveType: CheckpointType | null = status === 'checkpoint'
    ? (checkpointType ?? '282')
    : null
  const label = effectiveType ? `Checkpoint ${effectiveType}` : meta.label
  return (
    <span
      className="badge"
      style={{
        color: meta.color,
        borderColor: `${meta.color}99`,
        background: `${meta.color}26`,
        boxShadow: `0 0 10px ${meta.color}33`
      }}
    >
      <span className="dot" style={{ background: meta.color, boxShadow: `0 0 8px ${meta.color}` }} />
      {label}
    </span>
  )
}

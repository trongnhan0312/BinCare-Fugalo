import type { AccountStatus, CheckpointType } from '../../../main/types'
import { STATUS_META } from '../utils'

interface StatusBadgeProps {
  status: AccountStatus
  checkpointType?: CheckpointType | null
}

export function StatusBadge({ status, checkpointType }: StatusBadgeProps): JSX.Element {
  const meta = STATUS_META[status]
  // Acc checkpoint hiển thị kèm loại: "Checkpoint 282" / "Checkpoint 956" (nếu đã phát hiện được)
  const label = status === 'checkpoint' && checkpointType ? `Checkpoint ${checkpointType}` : meta.label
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

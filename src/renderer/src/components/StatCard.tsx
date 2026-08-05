import type { LucideIcon } from 'lucide-react'

interface StatCardProps {
  label: string
  value: number | string
  icon: LucideIcon
  tone: 'indigo' | 'green' | 'amber' | 'red' | 'cyan'
}

export function StatCard({ label, value, icon: Icon, tone }: StatCardProps): JSX.Element {
  return (
    <div className="stat-card">
      <div className={`stat-icon ${tone}`}>
        <Icon size={21} strokeWidth={2.2} />
      </div>
      <div>
        <div className="stat-value">{value}</div>
        <div className="stat-label">{label}</div>
      </div>
    </div>
  )
}

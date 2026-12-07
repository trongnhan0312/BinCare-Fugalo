// ===== Bộ lập lịch: chạy vòng lặp nuôi acc theo từng kế hoạch (job) =====

import { addLog, getAccount, getJob, getProxy, getSettings, upsertJob } from '../store'
import { rand } from '../utils'
import { applyActionResult, runAction, STATUS_MESSAGES } from './actions'

const controllers = new Map<string, AbortController>()

function log(level: 'info' | 'success' | 'warn' | 'error', message: string, accountId?: string, accountName?: string): void {
  addLog(level, message, accountId, accountName)
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export function startJob(jobId: string): void {
  if (controllers.has(jobId)) return
  const job = getJob(jobId)
  if (!job) return
  const controller = new AbortController()
  controllers.set(jobId, controller)
  upsertJob({ ...job, running: true, enabled: true })
  void runJobLoop(jobId, controller)
}

async function runJobLoop(jobId: string, controller: AbortController): Promise<void> {
  const { signal } = controller
  try {
    while (!signal.aborted && controllers.get(jobId) === controller) {
      const job = getJob(jobId)
      if (!job || !job.enabled) break

      const candidates = job.accountIds.filter((id) => {
        const acc = getAccount(id)
        return (
          acc &&
          acc.status !== 'banned' &&
          acc.status !== 'dead' &&
          acc.status !== 'checkpoint' &&
          acc.status !== 'review'
        )
      })
      if (candidates.length === 0) {
        log('info', `[${job.name}] Không có tài khoản khả dụng, chờ 60 giây...`)
        await abortableSleep(60_000, signal)
        continue
      }

      const account = getAccount(candidates[Math.floor(Math.random() * candidates.length)])
      if (!account) continue

      try {
        log('info', `[${job.name}] Bắt đầu nuôi acc "${account.name}"...`, account.id, account.name)
        const result = await runAction({
          account,
          proxy: account.proxyId ? getProxy(account.proxyId) ?? null : null,
          action: job.action,
          minCount: job.minCount,
          maxCount: job.maxCount,
          target: job.target || undefined,
          text: job.text || undefined
        })
        const now = Date.now()

        if (result.ok) {
          log('success', `[${job.name}] ${account.name}: ${result.detail}`, account.id, account.name)
        } else if (result.status && result.status !== 'live') {
          log('warn', `[${job.name}] ${account.name}: ${STATUS_MESSAGES[result.status]}`, account.id, account.name)
        } else {
          log('error', `[${job.name}] ${account.name}: ${result.error ?? 'Thất bại'}`, account.id, account.name)
        }
        // Cập nhật trạng thái/lần hoạt động của acc (dùng chung với chạy nhanh hàng loạt)
        applyActionResult(account.id, result, now)

        const current = getJob(jobId)
        if (current) upsertJob({ ...current, lastRun: now })
      } catch (err) {
        log('error', `[${job.name}] Lỗi không mong muốn: ${err instanceof Error ? err.message : String(err)}`)
      }

      if (signal.aborted || controllers.get(jobId) !== controller) break

      const current = getJob(jobId)
      let waitMin = 20
      let waitMax = 90
      if (current) {
        waitMin = current.intervalMin
        waitMax = current.intervalMax
      } else {
        const settings = getSettings()
        waitMin = settings.warmIntervalMin
        waitMax = settings.warmIntervalMax
      }
      const waitMs = Math.max(1, rand(waitMin, waitMax)) * 60_000
      log('info', `[${job.name}] Nghỉ khoảng ${Math.round(waitMs / 60000)} phút trước lượt tiếp theo.`)
      await abortableSleep(waitMs, signal)
    }
  } finally {
    if (controllers.get(jobId) === controller) {
      controllers.delete(jobId)
      const job = getJob(jobId)
      if (job && job.running) upsertJob({ ...job, running: false })
    }
  }
}

export function stopJob(jobId: string): void {
  const controller = controllers.get(jobId)
  if (!controller) return
  controllers.delete(jobId)
  controller.abort()
  const job = getJob(jobId)
  if (job) upsertJob({ ...job, running: false })
}

export function stopAllJobs(): void {
  for (const id of [...controllers.keys()]) stopJob(id)
}

export function isRunning(jobId: string): boolean {
  return controllers.has(jobId)
}

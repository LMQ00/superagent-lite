// report_task ends a report task by delivering its report and freezes the
// worker so it cannot keep working past the delivery. A follow-up belongs to
// the same task, so continue_worker reopens that worker instead of leaving it
// frozen for the work the follow-up asks for.
const reopeners = new Map()

export function registerWorkerReopen(sessionId, reopen) {
  if (typeof sessionId === 'string' && sessionId) reopeners.set(sessionId, reopen)
}

export function forgetWorkerReopen(sessionId, reopen) {
  if (reopeners.get(sessionId) === reopen) reopeners.delete(sessionId)
}

export function reopenWorker(sessionId) {
  const reopen = reopeners.get(sessionId)
  if (typeof reopen !== 'function') return false
  reopen()
  return true
}

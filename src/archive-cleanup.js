import { listTasks } from './task-store.js'
import { readWorkerSettings } from './worker-settings.js'

// A cancelled Task is finished; failed and awaiting-merge records can still be
// resumed with continue_worker, so their archives stay until the Task is done.
const FINISHED_STATUSES = new Set(['completed', 'merged', 'cancelled'])

// Reads no longer persist a merge detected from the branch or a Pull request.
// Cleanup may still receive the panel's derived views so such a Task releases
// its archive like any other finished Task.
export function completionProjectedTasks(tasks, views) {
  if (!(views instanceof Map)) return tasks
  return tasks.map(task => {
    const status = views.get(task.id)?.status
    return status === 'completed' || status === 'answer' ? { ...task, status: 'completed' } : task
  })
}

export function protectedSessionIds(tasks) {
  const ids = new Set()
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (typeof task?.workerSessionId !== 'string' || task.workerSessionId === '') continue
    if (typeof task.status === 'string' && FINISHED_STATUSES.has(task.status)) continue
    ids.add(task.workerSessionId)
  }
  return [...ids]
}

export async function enforceArchiveLimit(archive, limitBytes, tasks) {
  const usage = await archive.usage()
  if (limitBytes === null || limitBytes === undefined || usage.bytes <= limitBytes) {
    return { before: usage, after: usage, removed: { bytes: 0, entries: 0 } }
  }
  return archive.clean({ limitBytes, keepSessionIds: protectedSessionIds(tasks) })
}

export async function cleanArchives(archive, tasks) {
  return archive.clean({ keepSessionIds: protectedSessionIds(tasks) })
}

export async function enforceArchiveQuota(archive, {
  readSettings = readWorkerSettings,
  tasks = listTasks,
} = {}) {
  const settings = await readSettings()
  const limit = settings?.archiveLimitBytes
  if (limit === null || limit === undefined) return undefined
  return enforceArchiveLimit(archive, limit, await tasks())
}

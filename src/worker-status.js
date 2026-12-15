import { randomUUID } from 'node:crypto'
import { listCancelledTasks, listTasks } from './task-store.js'

const TASK_ID = /^[a-f0-9]{16}$/
export const WORKER_STATUS_SOURCE = 'superagent-lite-worker-status'
const STATUS_SOURCE = WORKER_STATUS_SOURCE
const RUNNING = new Set(['starting', 'running', 'resuming'])
const DELIVERED = new Set([
  'review-required', 'awaiting-merge', 'awaiting-ci', 'merge-queued', 'publishing', 'merging', 'merged', 'completed',
])
const GROUPS = ['queued', 'running', 'delivered', 'cancelled', 'failed']
const LABELS = {
  queued: 'Queued',
  running: 'Running',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  failed: 'Failed',
}

export function workerCategory(task) {
  if (task.status === 'queued') return 'queued'
  if (task.status === 'cancelled') return 'cancelled'
  if (RUNNING.has(task.status)) return 'running'
  if (DELIVERED.has(task.status)) return 'delivered'
  return 'failed'
}

function oneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

// The worker Session's ending reason is the only readable failure detail a
// failed run has: the terminal stopReason alone says what happened, not why.
export function workerFailureReason(reason, stopReason) {
  if (reason?.kind === 'error') {
    const detail = oneLine(reason.error?.message)
    if (detail) {
      const code = oneLine(reason.error?.code)
      return `The worker failed: ${detail}${code && code !== 'UNKNOWN' ? ` (${code})` : ''}`
    }
  }
  if (reason?.kind === 'max-tokens') return 'The worker ran out of output tokens before it finished'
  if (reason?.kind === 'aborted') return 'The worker was stopped before it finished'
  if (reason?.kind === 'blocked') return 'The worker was blocked before it could continue the task'
  if (reason?.kind === 'interrupted') return 'The worker Session was interrupted before its turn finished'
  switch (stopReason) {
    case undefined:
    case 'completed':
      return undefined
    case 'aborted':
      return 'The worker was stopped before it finished'
    case 'max-tokens':
      return 'The worker ran out of output tokens before it finished'
    case 'refusal':
      return 'The worker declined the task'
    case 'error':
      return 'The worker failed before it finished without reporting a reason'
    default:
      return `The worker ended abnormally (${String(stopReason)}) before it finished`
  }
}

function statusLine(task) {
  const fields = [`- ${task.id} [${task.status}] "${oneLine(task.title) || 'untitled'}"`]
  if (task.projectRoot) fields.push(`project ${task.projectRoot}`)
  if (task.mode) fields.push(`mode ${task.mode}`)
  if (task.workerSessionId) fields.push(`worker ${task.workerSessionId}`)
  const failure = oneLine(task.failure)
  if (failure && workerCategory(task) === 'failed') fields.push(`failure: ${failure}`)
  const updated = task.updatedAt ?? task.cancelledAt ?? task.createdAt
  if (updated) fields.push(`updated ${updated}`)
  return fields.join('; ')
}

export function workerStatusReport(tasks, cancelled = []) {
  const all = [...tasks, ...cancelled]
  if (all.length === 0) return 'No tasks were dispatched by this Router Session.'
  const byProject = new Map()
  for (const task of all) {
    const root = typeof task.projectRoot === 'string' && task.projectRoot ? task.projectRoot : undefined
    if (!byProject.has(root)) byProject.set(root, [])
    byProject.get(root).push(task)
  }
  const summary = GROUPS
    .map(category => `${all.filter(task => workerCategory(task) === category).length} ${category}`)
    .join(', ')
  const lines = [`Worker and task status for this Router Session: ${summary}.`]
  for (const [root, rows] of byProject) {
    lines.push('', `Project ${root ?? '(unassigned)'} (${rows.length} task${rows.length === 1 ? '' : 's'}):`)
    const groups = new Map(GROUPS.map(category => [category, []]))
    for (const row of rows) groups.get(workerCategory(row)).push(row)
    for (const category of GROUPS) {
      const entries = groups.get(category)
      lines.push(`${LABELS[category]} (${entries.length}):`)
      if (entries.length === 0) lines.push('- none')
      else lines.push(...entries.map(statusLine))
    }
  }
  return lines.join('\n')
}

export function createWorkerStatusTool() {
  return {
    name: 'worker_status',
    description: 'Report the workers and tasks dispatched by this Router Session across the projects it manages. It groups queued, running, delivered, cancelled, and failed tasks by project, with each task\'s ID, title, project, mode, worker Session, lifecycle status, and the stored failure reason for a failed task.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        taskId: { type: 'string', description: 'Optional 16-character task ID to inspect one task dispatched by this Router Session.' },
      },
    },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute({ taskId } = {}, exec) {
      exec.signal?.throwIfAborted()
      const routerSessionId = exec.agent?.session?.id
      if (!routerSessionId) throw new Error('worker_status requires a Router Session')
      if (taskId !== undefined && !TASK_ID.test(taskId)) {
        throw new TypeError('taskId must be a 16-character lowercase hexadecimal task ID')
      }
      const [tasks, cancelled] = await Promise.all([listTasks(), listCancelledTasks()])
      const active = tasks.filter(task => task.parentSessionId === routerSessionId)
      const currentIds = new Set(active.map(task => task.id))
      const stopped = cancelled.filter(task =>
        task.parentSessionId === routerSessionId && !currentIds.has(task.id))
      if (taskId === undefined) return workerStatusReport(active, stopped)
      const task = active.find(record => record.id === taskId) ?? stopped.find(record => record.id === taskId)
      if (!task) throw new Error('Task does not belong to this Router Session')
      return `${LABELS[workerCategory(task)]}:\n${statusLine(task)}`
    },
  }
}

// Status notices use their own user-role source so the dispatch guard does not
// mistake them for a new user input. Injecting keeps the notice for the next
// model step without opening a turn of its own.
export function notifyWorkerStatus(ctx, task, status) {
  const parent = ctx?.agents?.get?.(task?.parentSessionId)
  if (!parent || typeof parent.inject !== 'function') return false
  const title = oneLine(task.title) || 'untitled'
  const outcome = status === 'cancelled'
    ? `task ${task.id} ("${title}") was cancelled; its worker was stopped and its concurrency slot is free`
    : status === 'failed'
      ? `task ${task.id} ("${title}") failed: ${oneLine(task.failure) || 'no failure reason was recorded'}`
      : `queued task ${task.id} ("${title}") started and is no longer waiting for a slot`
  const heading = status === 'failed' ? 'Worker failure notice' : 'Worker status notice'
  const guidance = status === 'failed'
    ? 'This is not a new user request, but it needs action, not just acknowledgment: call worker_status to confirm the task state first; if routing can recover it and no new user decision or authorization is needed, call continue_worker on this task with the missing context or correction; otherwise tell the user what failed and what they must decide. Handle the same failure once even if it also arrives as a stop notification.'
    : status === 'cancelled'
      ? 'This is background status, not a new user request; the user stopped this task, so do not reopen it. Call worker_status for the current task state.'
      : 'This is background status, not a new user request; no action is needed. Call worker_status for the current task state.'
  const text = [
    `[superagent-lite] ${heading}: ${outcome}.`,
    guidance,
  ].join('\n')
  try {
    parent.inject({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: {
        kind: STATUS_SOURCE,
        status,
        taskId: task.id,
        ...(status === 'failed' ? { requiresAction: true, failure: oneLine(task.failure) || undefined } : {}),
      },
    })
    return true
  } catch (error) {
    ctx.logger?.warn(`superagent-lite worker status notice: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

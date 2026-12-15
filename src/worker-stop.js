import { readTask, STOPPABLE_STATUSES, stopTask } from './task-store.js'
import { pumpWorkers } from './launch-queue.js'
import { notifyWorkerStatus } from './worker-status.js'
import { interruptWorker, waitForWorkerStop } from './worker-control.js'

export async function stopWorker(ctx, taskId, { waitForStop = false, notify = true, timeoutMs } = {}) {
  // A change worker may already have reported (awaiting-merge) while its memory
  // step still runs; stopping must still reach that live worker.
  const current = await readTask(taskId)
  const allowAwaitingMerge = current?.status === 'awaiting-merge' &&
    ctx.agents?.get?.(current.workerSessionId)?.status === 'running'
  const result = await stopTask(taskId, { allowAwaitingMerge })
  if (!result) return undefined
  const { task, stopped } = result
  let interruptError
  try {
    interruptWorker(ctx, task.workerSessionId)
  } catch (error) {
    interruptError = error
  }
  if (stopped) {
    // The cancelled record no longer occupies a slot. Pump now so a queued task
    // can start without waiting for the interrupted worker to settle.
    try {
      await pumpWorkers(ctx)
    } catch (error) {
      ctx.logger?.warn(`superagent-lite worker queue: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const ready = waitForStop ? await waitForWorkerStop(ctx.agents, task.workerSessionId, timeoutMs) : true
  if (stopped && notify) notifyWorkerStatus(ctx, task, 'cancelled')
  if (interruptError) throw interruptError
  return { ...result, ready }
}

// The Router's management tool for an existing worker. It runs the same stop
// path as the panel, so a task stopped here is recorded as cancelled and the
// panel counts that record as failed.
export function createStopTool(ctx) {
  return {
    name: 'stop_worker',
description: 'Stop the worker of a task already dispatched by this Router Session. It is the management tool paired with continue_worker: continue_worker sends a follow-up, while stop_worker directly ends the worker\'s current execution.\n\nThe task record is kept as cancelled, the worker Session is interrupted, its concurrency slot is freed, and the panel counts the task as failed; no worker branch or worktree is deleted. Repeating a stop on a cancelled task is idempotent; other settled states return an error because there is no current execution to terminate. A cancelled task is not reopened by a later status notice.',

    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        taskId: { type: 'string', description: '16-character lowercase hexadecimal task ID of the worker to stop.' },
      },
      required: ['taskId'],
    },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute({ taskId }, exec) {
      const parent = exec.agent
      if (!parent?.session?.id) throw new Error('stop_worker requires a Router Session')
      if (typeof taskId !== 'string' || !/^[a-f0-9]{16}$/.test(taskId)) {
        throw new TypeError('A 16-character lowercase hexadecimal task ID is required')
      }
      const record = await readTask(taskId)
      if (!record || record.parentSessionId !== parent.id) {
        throw new Error('Task does not belong to this router Session')
      }
      if (record.status === 'cancelled') {
        return `Task ${taskId} is already cancelled; its worker is not running.`
      }
      const liveWorker = ctx.agents?.get?.(record.workerSessionId)?.status === 'running'
      if (!STOPPABLE_STATUSES.has(record.status) && !(record.status === 'awaiting-merge' && liveWorker)) {
        throw new Error(`Task ${taskId} is already ${record.status}; there is no worker to stop`)
      }
      const result = await stopWorker(ctx, taskId, { notify: false })
      if (!result) throw new Error('Task not found')
      return `Stopped worker ${result.task.workerSessionId} for task ${taskId}; the task is cancelled and its concurrency slot is free.`
    },
  }
}

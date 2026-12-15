import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath } from 'node:url'

const tmp = fileURLToPath(new URL('../tmp/', import.meta.url))
await mkdir(tmp, { recursive: true })
const home = await mkdtemp(join(tmp, 'worker-status-'))
process.env.HOME = home

const {
  createWorkerStatusTool, notifyWorkerStatus, workerCategory, workerFailureReason, workerStatusReport,
} = await import('../src/worker-status.js')
const {
  createTask, dataRoot, listTasks, readTask, removeTask, stopTask,
} = await import('../src/task-store.js')
const { stopWorker } = await import('../src/worker-stop.js')
const { pumpWorkers } = await import('../src/launch-queue.js')

after(async () => {
  await rm(home, { recursive: true, force: true })
})
beforeEach(async () => {
  for (const task of await listTasks()) await removeTask(task.id)
  await rm(join(dataRoot, 'tasks', 'cancelled'), { recursive: true, force: true })
})

let sequence = 0
function task({ id, status = 'queued', parentSessionId = 'router', ...rest } = {}) {
  const suffix = (++sequence).toString(16).padStart(16, '0')
  return {
    id: id ?? suffix,
    title: `Task ${suffix}`,
    task: 'Do the work',
    mode: 'change',
    parentSessionId,
    workerSessionId: `worker-${suffix}`,
    status,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...rest,
  }
}

const exec = (routerSessionId = 'router') => ({
  agent: { id: routerSessionId, session: { id: routerSessionId } },
  signal: new AbortController().signal,
})

test('worker status categories cover queued, running, delivered, cancelled and failed', () => {
  assert.equal(workerCategory({ status: 'queued' }), 'queued')
  for (const status of ['starting', 'running', 'resuming']) assert.equal(workerCategory({ status }), 'running')
  for (const status of ['review-required', 'awaiting-merge', 'awaiting-ci', 'merge-queued', 'publishing', 'merging', 'merged', 'completed']) {
    assert.equal(workerCategory({ status }), 'delivered')
  }
  assert.equal(workerCategory({ status: 'cancelled' }), 'cancelled')
  for (const status of ['failed', 'delivery-blocked', 'merge-conflict', 'interrupted']) {
    assert.equal(workerCategory({ status }), 'failed')
  }
})

test('worker_status reports this router task categories and ignores another router', async () => {
  const queued = task({ title: 'Waiting task' })
  const stillQueued = task({ title: 'Still waiting task' })
  const running = task({ status: 'running', title: 'Running task' })
  const delivered = task({ status: 'awaiting-merge', title: 'Delivered task' })
  const merged = task({ status: 'merged', title: 'Merged task' })
  const foreign = task({ parentSessionId: 'other-router', title: 'Foreign task' })
  for (const record of [queued, stillQueued, running, delivered, merged, foreign]) assert.equal(await createTask(record), true)
  await stopTask(queued.id)

  const report = await createWorkerStatusTool().execute({}, exec())
  assert.match(report, /1 queued, 1 running, 2 delivered, 1 cancelled, 0 failed/)
  for (const title of ['Running task', 'Delivered task', 'Merged task']) assert.match(report, new RegExp(title))
  assert.match(report, new RegExp(queued.id))
  assert.match(report, /Cancelled \(1\):\n- /)
  assert.doesNotMatch(report, /Foreign task/)
  assert.doesNotMatch(report, new RegExp(foreign.id))

  const single = await createWorkerStatusTool().execute({ taskId: delivered.id }, exec())
  assert.match(single, /Delivered:/)
  assert.match(single, /Delivered task/)
  await assert.rejects(
    createWorkerStatusTool().execute({ taskId: foreign.id }, exec()),
    /does not belong to this Router Session/,
  )
  await assert.rejects(
    createWorkerStatusTool().execute({ taskId: 'not-a-task' }, exec()),
    /16-character lowercase hexadecimal/,
  )
  await assert.rejects(
    createWorkerStatusTool().execute({}, { agent: undefined, signal: new AbortController().signal }),
    /requires a Router Session/,
  )
})

test('worker_status reports tasks from every project the router manages', async () => {
  const own = task({ title: 'First project task', projectRoot: '/project-a' })
  const second = task({ title: 'Second project task', projectRoot: '/project-b' })
  for (const record of [own, second]) assert.equal(await createTask(record), true)

  const tool = createWorkerStatusTool()
  const report = await tool.execute({}, exec())
  assert.match(report, /First project task/)
  assert.match(report, /Second project task/)
  assert.match(report, /project \/project-a/)
  assert.match(report, /project \/project-b/)
  assert.doesNotMatch(report, /Worker branches and worktrees/)
  assert.match(await tool.execute({ taskId: own.id }, exec()), /First project task/)
  assert.match(await tool.execute({ taskId: second.id }, exec()), /Second project task/)
})

test('worker_failure_reason keeps the readable error from the failed worker turn', () => {
  assert.equal(workerFailureReason({ kind: 'completed' }, 'completed'), undefined)
  assert.equal(
    workerFailureReason({ kind: 'error', error: { message: 'provider timed out', code: 'TIMEOUT' } }, 'error'),
    'The worker failed: provider timed out (TIMEOUT)',
  )
  assert.equal(
    workerFailureReason({ kind: 'error', error: { message: 'spawn failed', code: 'UNKNOWN' } }, 'error'),
    'The worker failed: spawn failed',
  )
  assert.equal(
    workerFailureReason({ kind: 'error', error: { message: 'line one\nline two' } }, 'error'),
    'The worker failed: line one line two',
  )
  assert.equal(workerFailureReason({ kind: 'error' }, 'error'), 'The worker failed before it finished without reporting a reason')
  assert.equal(workerFailureReason({ kind: 'max-tokens' }, 'max-tokens'), 'The worker ran out of output tokens before it finished')
  assert.equal(workerFailureReason({ kind: 'aborted' }, 'aborted'), 'The worker was stopped before it finished')
  assert.equal(workerFailureReason({ kind: 'blocked' }, 'refusal'), 'The worker was blocked before it could continue the task')
  assert.equal(workerFailureReason(undefined, 'refusal'), 'The worker declined the task')
  assert.equal(workerFailureReason(undefined, 'error'), 'The worker failed before it finished without reporting a reason')
  assert.match(workerFailureReason(undefined, 'unknown-ending'), /ended abnormally \(unknown-ending\)/)
  assert.equal(workerFailureReason(undefined, 'completed'), undefined)
})

test('worker_failure_reason is shown in worker_status and in the failure notice', () => {
  const broken = task({ status: 'failed', failure: 'provider timed out\nafter 60s' })
  const text = workerStatusReport([broken])
  assert.match(text, /1 failed/)
  assert.match(text, /failure: provider timed out after 60s/)

  const notices = []
  const parent = { session: { id: 'router' }, inject(message) { notices.push(message) } }
  const ctx = { logger: { warn() {} }, agents: { get: () => parent } }
  assert.equal(notifyWorkerStatus(ctx, broken, 'failed'), true)
  assert.equal(notices.length, 1)
  const notice = notices[0].content[0].text
  assert.match(notice, /Worker failure notice: task .* failed: provider timed out after 60s/)
  assert.match(notice, new RegExp(broken.id))
  assert.match(notice, /call worker_status to confirm the task state first/)
  assert.match(notice, /call continue_worker on this task with the missing context or correction/)
  assert.match(notice, /otherwise tell the user what failed and what they must decide/)
  assert.match(notice, /not just acknowledgment/)
  assert.equal(notices[0].source.kind, 'superagent-lite-worker-status')
  assert.equal(notices[0].source.status, 'failed')
  assert.equal(notices[0].source.taskId, broken.id)
  assert.equal(notices[0].source.requiresAction, true)
  assert.equal(notices[0].source.failure, 'provider timed out after 60s')
})

test('workerStatusReport handles an empty router and a supplied task list without a store', () => {
  assert.equal(workerStatusReport([], []), 'No tasks were dispatched by this Router Session.')
  const text = workerStatusReport([task({ id: 'a'.repeat(16), status: 'failed', title: 'Broken' })])
  assert.match(text, /0 queued, 0 running, 0 delivered, 0 cancelled, 1 failed/)
  assert.match(text, /Broken/)
})

test('stopping a task interrupts its worker, keeps a cancelled record and notifies its router', async () => {
  const notices = []
  const interrupted = []
  const parent = { inject(message) { notices.push(message) } }
  const running = task({ status: 'running', title: 'Stop me' })
  assert.equal(await createTask(running), true)
  const worker = { status: 'running', whenIdle: async () => { worker.status = 'idle' } }
  const ctx = {
    logger: { warn() {} },
    agents: { get: id => id === 'router' ? parent : id === running.workerSessionId ? worker : undefined },
    subagents: { interrupt(id, authority) { interrupted.push([id, authority]) } },
  }

  const stopped = await stopWorker(ctx, running.id)
  assert.equal(stopped.stopped, true)
  assert.equal(stopped.task.status, 'cancelled')
  assert.deepEqual(interrupted, [[running.workerSessionId, { kind: 'user' }]])
  const cancelled = await readTask(running.id)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(typeof cancelled.cancelledAt, 'string')
  assert.equal(notices.length, 1)
  assert.match(notices[0].content[0].text, /was cancelled; its worker was stopped and its concurrency slot is free/)
  assert.match(notices[0].content[0].text, new RegExp(running.id))
  assert.match(notices[0].content[0].text, /background status, not a new user request/)
  assert.match(notices[0].content[0].text, /the user stopped this task, so it is cancelled: do not reopen it and no action is needed/)
  assert.doesNotMatch(notices[0].content[0].text, /worker_status/)
  assert.equal(notices[0].source.status, 'cancelled')
  assert.notEqual(notices[0].source.kind, 'user')
  assert.equal(notices[0].role, 'user')

  const again = await stopWorker(ctx, running.id)
  assert.equal(again.stopped, false)
  assert.equal(notices.length, 1)
  assert.equal(await stopWorker(ctx, 'ffffffffffffffff'), undefined)
})

test('a queued worker that starts notifies its router through the launch queue', async () => {
  const notices = []
  const activations = []
  const parent = { id: 'router-start', session: { id: 'router-start' }, inject(message) { notices.push(message) } }
  const queued = task({ status: 'queued', parentSessionId: 'router-start', title: 'Start me' })
  assert.equal(await createTask(queued), true)
  const ctx = {
    logger: { warn() {} },
    agents: { get: id => id === 'router-start' ? parent : undefined },
    subagents: {
      resolveMaxDepth: () => 1,
      async startActivation(spec) { activations.push(spec); return { childId: spec.childId } },
    },
  }

  await pumpWorkers(ctx)
  assert.equal(activations.length, 1)
  assert.equal((await readTask(queued.id)).status, 'starting')
  assert.equal(notices.length, 1)
  assert.match(notices[0].content[0].text, /started and is no longer waiting for a slot/)
  assert.match(notices[0].content[0].text, new RegExp(queued.id))
  assert.match(notices[0].content[0].text, /no action is needed/)
  assert.doesNotMatch(notices[0].content[0].text, /worker_status/)
  assert.equal(notices[0].source.kind, 'superagent-lite-worker-status')
  assert.equal(notices[0].source.status, 'starting')
})

test('a status notice without a live injector is skipped', () => {
  assert.equal(notifyWorkerStatus({ agents: { get: () => ({}) } }, task(), 'starting'), false)
  const failing = {
    logger: { warn() {} },
    agents: { get: () => ({ inject() { throw new Error('inbox closed') } }) },
  }
  assert.equal(notifyWorkerStatus(failing, task(), 'cancelled'), false)
})

test('a status notice reaches the router even for a task in another project', () => {
  const notices = []
  const parent = { session: { id: 'router' }, inject(message) { notices.push(message) } }
  const ctx = {
    logger: { warn() {} },
    agents: { get: () => parent },
    workingDirectory: { get: () => '/project-b' },
  }
  assert.equal(notifyWorkerStatus(ctx, task({ projectRoot: '/project-a' }), 'cancelled'), true)
  assert.equal(notices.length, 1)
  assert.match(notices[0].content[0].text, /was cancelled/)
})

test('a legacy cancelled tombstone is hidden when the same task ID is active again', async () => {
  const retried = task({ status: 'queued', title: 'Retried task' })
  await mkdir(join(dataRoot, 'tasks', 'cancelled'), { recursive: true })
  await writeFile(join(dataRoot, 'tasks', 'cancelled', `${retried.id}.json`), JSON.stringify({ ...retried, status: 'cancelled' }))
  assert.equal(await createTask({ ...retried, status: 'running' }), true)
  const report = await createWorkerStatusTool().execute({}, exec())
  assert.match(report, /0 queued, 1 running, 0 delivered, 0 cancelled, 0 failed/)
  assert.equal((await createWorkerStatusTool().execute({ taskId: retried.id }, exec())).startsWith('Running:'), true)
})

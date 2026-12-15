import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath } from 'node:url'

const tmp = fileURLToPath(new URL('../tmp/', import.meta.url))
await mkdir(tmp, { recursive: true })
const home = await mkdtemp(join(tmp, 'stop-tool-'))
process.env.HOME = home
after(() => rm(home, { recursive: true, force: true }))

const { createStopTool } = await import('../src/worker-stop.js')
const { createTask, listTasks, readTask, removeTask } = await import('../src/task-store.js')
const { panelStatus } = await import('../src/status.js')

beforeEach(async () => {
  for (const task of await listTasks()) await removeTask(task.id)
})

async function taskFixture(id, status = 'running') {
  await createTask({
    id, title: 'Task', task: 'Do the work.', parentSessionId: 'router',
    projectRoot: home, baseCommit: 'abc', baseBranch: 'main', workerSessionId: 'worker',
    status, createdAt: new Date().toISOString(),
  })
}

function context({ worker = { status: 'running', cancel() {} }, directory = home } = {}) {
  const interrupted = []
  const cancelled = []
  const agent = worker && {
    ...worker,
    cancel(authority, options) {
      cancelled.push({ authority, options })
      worker.cancel?.(authority, options)
    },
  }
  return {
    ctx: {
      logger: { warn() {} },
      agents: { get: id => id === 'worker' ? agent : undefined },
      subagents: { interrupt(id, authority) { interrupted.push({ id, authority }) } },
      workingDirectory: { get: () => directory },
    },
    interrupted,
    cancelled,
  }
}

const exec = { agent: { id: 'router', session: { id: 'router' } }, signal: new AbortController().signal }

test('stop_worker is a management tool paired with continue_worker', async () => {
  const { createContinueTool } = await import('../src/continue.js')
  const stop = createStopTool({})
  const followUp = createContinueTool({})
  assert.equal(stop.name, 'stop_worker')
  assert.deepEqual(stop.parameters.required, ['taskId'])
  assert.match(stop.description, /It is the management tool paired with continue_worker/)
  assert.match(stop.description, /directly ends the worker's current execution/)
  assert.match(stop.description, /panel counts the task as failed/)
  assert.match(followUp.description, /Send a follow-up on the same task to its worker/)
  assert.match(stop.description, /Repeating a stop on a cancelled task is idempotent/)
})

test('stopping a running task interrupts its worker, frees the slot, and counts as failed on the panel', async () => {
  const { ctx, interrupted, cancelled } = context()
  const id = 'a100000000000001'
  await taskFixture(id)
  const text = await createStopTool(ctx).execute({ taskId: id }, exec)
  assert.match(text, /Stopped worker worker/)
  assert.match(text, new RegExp(`task ${id}; the task is cancelled`))
  const task = await readTask(id)
  assert.equal(task.status, 'cancelled')
  assert.equal(typeof task.cancelledAt, 'string')
  assert.equal(panelStatus(task, {}), 'failed')
  assert.deepEqual(interrupted, [{ id: 'worker', authority: { kind: 'user' } }])
  assert.deepEqual(cancelled, [{ authority: { kind: 'user' }, options: { keepInbox: false } }])
})

test('stopping a queued task cancels it even though no worker agent is live yet', async () => {
  const { ctx, interrupted } = context({ worker: null })
  const id = 'a100000000000002'
  await taskFixture(id, 'queued')
  const text = await createStopTool(ctx).execute({ taskId: id }, exec)
  assert.match(text, /task is cancelled/)
  assert.equal((await readTask(id)).status, 'cancelled')
  assert.deepEqual(interrupted, [])
})

test('stopping an already cancelled task is an idempotent no-op', async () => {
  const { ctx, interrupted } = context()
  const id = 'a100000000000003'
  await taskFixture(id, 'cancelled')
  const text = await createStopTool(ctx).execute({ taskId: id }, exec)
  assert.match(text, /already cancelled/)
  assert.deepEqual(interrupted, [])
})

test('stopping a reported task whose worker still runs the memory step cancels it', async () => {
  const { ctx, interrupted, cancelled } = context()
  const id = 'a100000000000006'
  await taskFixture(id, 'awaiting-merge')
  const text = await createStopTool(ctx).execute({ taskId: id }, exec)
  assert.match(text, /Stopped worker worker/)
  const task = await readTask(id)
  assert.equal(task.status, 'cancelled')
  assert.deepEqual(interrupted, [{ id: 'worker', authority: { kind: 'user' } }])
  assert.deepEqual(cancelled, [{ authority: { kind: 'user' }, options: { keepInbox: false } }])
})

test('a reported task with no live worker has nothing to stop', async () => {
  const { ctx } = context({ worker: null })
  const id = 'a100000000000007'
  await taskFixture(id, 'awaiting-merge')
  await assert.rejects(
    createStopTool(ctx).execute({ taskId: id }, exec),
    /already awaiting-merge; there is no worker to stop/,
  )
  assert.equal((await readTask(id)).status, 'awaiting-merge')
})

test('a finished task has no current execution to stop', async () => {
  const { ctx } = context()
  const id = 'a100000000000004'
  await taskFixture(id, 'review-required')
  await assert.rejects(
    createStopTool(ctx).execute({ taskId: id }, exec),
    /already review-required; there is no worker to stop/,
  )
  assert.equal((await readTask(id)).status, 'review-required')
})

test('stop_worker manages a task in another project of this router Session', async () => {
  const { ctx, interrupted } = context()
  const id = 'a100000000000005'
  await taskFixture(id)
  const other = join(home, '..', 'stop-tool-other-project')
  const tool = createStopTool({ ...ctx, workingDirectory: { get: () => other } })
  const text = await tool.execute({ taskId: id }, exec)
  assert.match(text, /task is cancelled/)
  assert.equal((await readTask(id)).status, 'cancelled')
  assert.deepEqual(interrupted, [{ id: 'worker', authority: { kind: 'user' } }])
})

test('stop_worker refuses another router Session and a malformed task ID', async () => {
  const { ctx } = context()
  const id = 'a100000000000006'
  await taskFixture(id)
  const tool = createStopTool(ctx)
  await assert.rejects(
    tool.execute({ taskId: id }, { agent: { id: 'another-router', session: { id: 'another-router' } } }),
    /does not belong to this router Session/,
  )
  await assert.rejects(tool.execute({ taskId: 'not-a-task-id' }, exec), /16-character lowercase hexadecimal task ID/)
  await assert.rejects(tool.execute({}, exec), /16-character lowercase hexadecimal task ID/)
})

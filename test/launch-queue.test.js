import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath } from 'node:url'

const tmp = fileURLToPath(new URL('../tmp/', import.meta.url))
await mkdir(tmp, { recursive: true })
const home = await mkdtemp(join(tmp, 'launch-queue-'))
process.env.HOME = home

const { createTask, listTasks, readTask, removeTask, stopTask } = await import('../src/task-store.js')
const { defaultWorkerSettings, saveWorkerSettings } = await import('../src/worker-settings.js')
const { occupiedSlots, pumpWorkers, reclaimStaleWorkers, STALE_ACTIVE_MS } = await import('../src/launch-queue.js')

after(() => rm(home, { recursive: true, force: true }))
beforeEach(async () => {
  for (const task of await listTasks()) await removeTask(task.id)
  await saveWorkerSettings(defaultWorkerSettings())
})

const staleAt = () => new Date(Date.now() - STALE_ACTIVE_MS - 1_000).toISOString()
let sequence = 0

function git(cwd, args) {
  const result = spawnSync('git', ['-c', 'user.name=dsh', '-c', 'user.email=dsh@local', ...args], { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

// Reclaims read the worker branch and HEAD through the Host subprocess service,
// so the fixture context mirrors `runCommand` from src/process.js.
function commandContext() {
  return {
    logger: { warn() {} },
    agents: { get: () => undefined },
    subprocess: {
      async resolveExecutable(name) { return name },
      spawn({ argv, cwd, env }) {
        const [command, ...args] = argv
        const result = spawnSync(command, args, { cwd, env, encoding: 'utf8' })
        return {
          done: Promise.resolve({ exitCode: result.status }),
          collected: {
            stdout: { readFrom: () => ({ text: result.stdout ?? '', lossy: false }) },
            stderr: { readFrom: () => ({ text: result.stderr ?? '', lossy: false }) },
          },
        }
      },
    },
  }
}

async function reviewableFixture(name) {
  const repo = join(home, name)
  const worktree = join(home, `${name}-worktree`)
  await mkdir(repo, { recursive: true })
  git(repo, ['init', '-b', 'main'])
  await writeFile(join(repo, 'notes.txt'), 'original\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', 'initial'])
  const baseCommit = git(repo, ['rev-parse', 'HEAD'])
  git(repo, ['worktree', 'add', '-b', 'sl-worker', worktree])
  await writeFile(join(worktree, 'notes.txt'), 'changed\n')
  git(worktree, ['add', '.'])
  git(worktree, ['commit', '-m', 'change'])
  return { repo, worktree, branch: 'sl-worker', baseCommit, head: git(worktree, ['rev-parse', 'HEAD']) }
}

function task({ status = 'queued', updatedAt = new Date().toISOString(), parentSessionId = 'router', ...rest } = {}) {
  const suffix = (++sequence).toString(16).padStart(16, '0')
  return {
    id: suffix,
    title: `Task ${suffix}`,
    task: 'Do the work',
    mode: 'change',
    parentSessionId,
    projectRoot: home,
    baseBranch: 'main',
    workerSessionId: `worker-${suffix}`,
    status,
    createdAt: updatedAt,
    updatedAt,
    ...rest,
  }
}

function context(activations, { capacity, warnings = [], sends } = {}) {
  const parent = { id: 'router', session: { id: 'router' } }
  return {
    logger: { warn(message) { warnings.push(message) } },
    agents: { get: id => id === 'router' ? parent : undefined },
    subagents: {
      ...(capacity === undefined ? {} : { config: { maxActiveSubagents: { get: () => capacity } } }),
      resolveMaxDepth: () => 1,
      async startActivation(spec) { activations.push(spec); return { childId: spec.childId } },
      async sendMessage(sender, targetId, content) { sends?.push({ sender, targetId, content }) },
    },
  }
}

test('a stale starting or resuming task without a worker no longer reserves a slot', () => {
  const ctx = { agents: { get: id => id === 'live-worker' ? {} : undefined } }
  const now = Date.now()
  assert.equal(occupiedSlots(ctx, [
    { status: 'starting', workerSessionId: 'dead-starting', updatedAt: staleAt() },
    { status: 'resuming', workerSessionId: 'dead-resuming', updatedAt: staleAt() },
    { status: 'starting', workerSessionId: 'fresh-starting', updatedAt: new Date(now).toISOString() },
    { status: 'resuming', workerSessionId: 'live-worker', updatedAt: staleAt() },
    { status: 'running', workerSessionId: 'live-worker' },
    { status: 'running', workerSessionId: 'dead-running' },
  ], now), 3)
})

test('a reported change task keeps its slot while the worker still runs the memory step', () => {
  const ctx = { agents: { get: id => id === 'live-worker' ? { status: 'running' } : undefined } }
  const reported = { status: 'awaiting-merge', workerSessionId: 'live-worker' }
  assert.equal(occupiedSlots(ctx, [reported]), 1)
  assert.equal(occupiedSlots(ctx, [{ ...reported, finishedAt: new Date().toISOString() }]), 0)
  assert.equal(occupiedSlots(ctx, [{ status: 'awaiting-merge', workerSessionId: 'dead' }]), 0)
})

test('starting a report worker creates the project tmp and out folders', async () => {
  const project = join(home, 'tmp-project')
  await mkdir(project)
  const queued = task({ status: 'queued', mode: 'report', git: false, projectRoot: project })
  assert.equal(await createTask(queued), true)

  await pumpWorkers(context([]))

  assert.equal((await readTask(queued.id)).status, 'starting')
  assert.equal((await stat(join(project, 'tmp'))).isDirectory(), true)
  assert.equal((await stat(join(project, 'out'))).isDirectory(), true)
})

test('pumping reclaims a stuck resuming task and gives its slot to the queue', async () => {
  const stuck = task({ status: 'resuming', updatedAt: staleAt(), title: 'Stuck resume' })
  const queued = task({ status: 'queued', title: 'Waiting for a slot' })
  for (const record of [stuck, queued]) assert.equal(await createTask(record), true)
  await saveWorkerSettings({ workerModel: null, maxWorkers: 1 })
  const activations = []

  await pumpWorkers(context(activations))

  const reclaimed = await readTask(stuck.id)
  assert.equal(reclaimed.status, 'failed')
  assert.match(reclaimed.failure, /ended before the task resumed/)
  assert.match(reclaimed.failure, /stale resuming record was reclaimed/)
  assert.equal(typeof reclaimed.finishedAt, 'string')
  assert.equal((await readTask(queued.id)).status, 'starting')
  assert.equal(activations.length, 1)
})

test('reclaiming is idempotent and leaves a live or fresh worker alone', async () => {
  const live = task({ status: 'resuming', updatedAt: staleAt(), workerSessionId: 'live-worker' })
  const liveRunning = task({ status: 'running', updatedAt: staleAt(), workerSessionId: 'live-worker' })
  const fresh = task({ status: 'resuming', title: 'Fresh resume' })
  const stale = task({ status: 'starting', updatedAt: staleAt(), title: 'Stale start' })
  const staleRunning = task({ status: 'running', updatedAt: staleAt(), title: 'Stale running' })
  for (const record of [live, liveRunning, fresh, stale, staleRunning]) assert.equal(await createTask(record), true)
  const ctx = context([])
  ctx.agents.get = id => id === 'live-worker' ? {} : id === 'router' ? { id: 'router', session: { id: 'router' } } : undefined

  assert.equal(await reclaimStaleWorkers(ctx, await listTasks()), true)
  assert.equal(await reclaimStaleWorkers(ctx, await listTasks()), false)
  assert.equal((await readTask(live.id)).status, 'resuming')
  assert.equal((await readTask(liveRunning.id)).status, 'running')
  assert.equal((await readTask(fresh.id)).status, 'resuming')
  assert.equal((await readTask(stale.id)).status, 'failed')
  assert.equal((await readTask(staleRunning.id)).status, 'failed')
})

test('a fresh resuming task keeps its slot while the worker starts', async () => {
  const resuming = task({ status: 'resuming', title: 'Just resumed' })
  const queued = task({ status: 'queued', title: 'Waiting behind it' })
  for (const record of [resuming, queued]) assert.equal(await createTask(record), true)
  await saveWorkerSettings({ workerModel: null, maxWorkers: 1 })
  const activations = []

  await pumpWorkers(context(activations))

  assert.equal((await readTask(resuming.id)).status, 'resuming')
  assert.equal((await readTask(queued.id)).status, 'queued')
  assert.equal(activations.length, 0)
})

test('a live process keeps its stale active record from another process scan', async () => {
  const foreign = task({
    status: 'running', updatedAt: staleAt(), title: 'Other Host running', ownerPid: process.ppid,
  })
  assert.equal(await createTask(foreign), true)

  assert.equal(await reclaimStaleWorkers(commandContext(), await listTasks()), false)

  const kept = await readTask(foreign.id)
  assert.equal(kept.status, 'running')
  assert.equal(kept.failure, undefined)
})

test('a stale task whose owner process exited is reclaimed', async () => {
  const exited = spawnSync(process.execPath, ['-e', ''])
  assert.equal(Number.isInteger(exited.pid), true)
  const stale = task({
    status: 'running', updatedAt: staleAt(), title: 'Dead Host running', ownerPid: exited.pid,
  })
  assert.equal(await createTask(stale), true)

  assert.equal(await reclaimStaleWorkers(commandContext(), await listTasks()), true)

  const reclaimed = await readTask(stale.id)
  assert.equal(reclaimed.status, 'failed')
  assert.match(reclaimed.failure, /stale running record was reclaimed/)
})

test('another live process keeps its fresh task out of this process slots', () => {
  const now = Date.now()
  const ctx = { agents: { get: () => undefined } }
  assert.equal(occupiedSlots(ctx, [
    { status: 'starting', workerSessionId: 'foreign', updatedAt: new Date(now).toISOString(), ownerPid: process.ppid },
    { status: 'starting', workerSessionId: 'own', updatedAt: new Date(now).toISOString(), ownerPid: process.pid },
  ], now), 1)
})

test('a queued task owned by another live process is not started by this queue', async () => {
  await saveWorkerSettings({ workerModel: null, maxWorkers: 1 })
  const foreign = task({
    status: 'queued', title: 'Other Host queued', ownerPid: process.ppid,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: new Date().toISOString(),
  })
  const own = task({
    status: 'queued', title: 'Own queued',
    createdAt: '2026-01-01T00:00:01.000Z', updatedAt: new Date().toISOString(),
  })
  for (const record of [foreign, own]) assert.equal(await createTask(record), true)
  const activations = []

  await pumpWorkers(context(activations))

  assert.equal((await readTask(foreign.id)).status, 'queued')
  assert.equal((await readTask(own.id)).status, 'starting')
  assert.equal(activations.length, 1)
  assert.equal(activations[0].childId, own.workerSessionId)
})

test('a stale starting record is reclaimed with its own reason', async () => {
  const stale = task({ status: 'starting', updatedAt: staleAt(), title: 'Stale start' })
  assert.equal(await createTask(stale), true)

  assert.equal(await reclaimStaleWorkers(commandContext(), await listTasks()), true)

  const reclaimed = await readTask(stale.id)
  assert.equal(reclaimed.status, 'failed')
  assert.match(reclaimed.failure, /ended before the task started/)
})

test('a stale running record without a review is failed with the missing turn/end reason', async () => {
  const stale = task({ status: 'running', updatedAt: staleAt(), title: 'Stale running' })
  assert.equal(await createTask(stale), true)

  assert.equal(await reclaimStaleWorkers(commandContext(), await listTasks()), true)
  assert.equal(await reclaimStaleWorkers(commandContext(), await listTasks()), false)

  const reclaimed = await readTask(stale.id)
  assert.equal(reclaimed.status, 'failed')
  assert.match(reclaimed.failure, /without a turn\/end/)
  assert.match(reclaimed.failure, /stale running record was reclaimed/)
})

test('a stale running record with a reviewed matching HEAD lands in awaiting-merge', async () => {
  const fixture = await reviewableFixture('reviewed-zombie')
  const stale = task({
    status: 'running', updatedAt: staleAt(), title: 'Reviewed zombie',
    projectRoot: fixture.repo, baseCommit: fixture.baseCommit,
    worktree: { path: fixture.worktree, branch: fixture.branch },
    review: { approved: true, head: fixture.head },
  })
  assert.equal(await createTask(stale), true)

  assert.equal(await reclaimStaleWorkers(commandContext(), await listTasks()), true)
  assert.equal(await reclaimStaleWorkers(commandContext(), await listTasks()), false)

  const reclaimed = await readTask(stale.id)
  assert.equal(reclaimed.status, 'awaiting-merge')
  assert.equal(reclaimed.failure, undefined)
  assert.equal(typeof reclaimed.finishedAt, 'string')
})

test('a stale running record whose worktree HEAD moved past the review is failed', async () => {
  const fixture = await reviewableFixture('moved-zombie')
  const stale = task({
    status: 'running', updatedAt: staleAt(), title: 'Moved zombie',
    projectRoot: fixture.repo, baseCommit: fixture.baseCommit,
    worktree: { path: fixture.worktree, branch: fixture.branch },
    review: { approved: true, head: fixture.head },
  })
  assert.equal(await createTask(stale), true)
  await writeFile(join(fixture.worktree, 'notes.txt'), 'later\n')
  git(fixture.worktree, ['add', '.'])
  git(fixture.worktree, ['commit', '-m', 'later'])

  await reclaimStaleWorkers(commandContext(), await listTasks())

  const reclaimed = await readTask(stale.id)
  assert.equal(reclaimed.status, 'failed')
  assert.match(reclaimed.failure, /without a turn\/end/)
})

test('a stale running record whose worker branch is gone is failed', async () => {
  const fixture = await reviewableFixture('missing-branch-zombie')
  const stale = task({
    status: 'running', updatedAt: staleAt(), title: 'Missing branch zombie',
    projectRoot: fixture.repo, baseCommit: fixture.baseCommit,
    worktree: { path: fixture.worktree, branch: fixture.branch },
    review: { approved: true, head: fixture.head },
  })
  assert.equal(await createTask(stale), true)
  git(fixture.repo, ['worktree', 'remove', '--force', fixture.worktree])
  git(fixture.repo, ['branch', '-D', fixture.branch])

  await reclaimStaleWorkers(commandContext(), await listTasks())

  const reclaimed = await readTask(stale.id)
  assert.equal(reclaimed.status, 'failed')
  assert.match(reclaimed.failure, /stale running record was reclaimed/)
})

test('a Host active-child-limit rejection requeues the task and stops the current pump', async () => {
  await saveWorkerSettings({ workerModel: null, maxWorkers: 10 })
  const first = task({ title: 'First queued' })
  const second = task({ title: 'Second queued' })
  for (const record of [first, second]) assert.equal(await createTask(record), true)
  const limit = Object.assign(new Error('subagent limit reached (active child limit: 8)'), {
    code: 'ACTIVATION_LIMIT_REACHED',
  })
  const activations = []
  const ctx = context(activations)
  let attempts = 0
  ctx.subagents.startActivation = async () => {
    attempts += 1
    throw limit
  }

  await pumpWorkers(ctx)

  assert.equal(attempts, 1)
  for (const record of [first, second]) {
    const requeued = await readTask(record.id)
    assert.equal(requeued.status, 'queued')
    assert.equal(requeued.failure, undefined)
    assert.equal(requeued.finishedAt, undefined)
  }

  ctx.subagents.startActivation = async spec => {
    activations.push(spec)
    return { childId: spec.childId }
  }
  await pumpWorkers(ctx)
  assert.equal((await readTask(first.id)).status, 'starting')
  assert.equal((await readTask(second.id)).status, 'starting')
  assert.equal(activations.length, 2)
})

test('a real activation failure still marks the task failed', async () => {
  const record = task()
  assert.equal(await createTask(record), true)
  const ctx = context([])
  ctx.subagents.startActivation = async () => { throw new Error('spawn failed') }

  await pumpWorkers(ctx)

  const failed = await readTask(record.id)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.failure, 'spawn failed')
  assert.equal(typeof failed.finishedAt, 'string')
})

test('a queued non-git task starts in git mode when its folder becomes a repository', async () => {
  const project = await mkdtemp(join(tmpdir(), 'superagent-lite-launch-adopt-'))
  try {
    await writeFile(join(project, 'notes.txt'), 'original\n')
    const record = task({ status: 'queued', projectRoot: project, git: false, baseBranch: undefined, baseCommit: undefined })
    assert.equal(await createTask(record), true)
    git(project, ['init', '-b', 'main'])
    git(project, ['add', '.'])
    git(project, ['commit', '-m', 'init'])
    const head = git(project, ['rev-parse', 'HEAD'])
    const activations = []
    await pumpWorkers(context(activations))
    const started = await readTask(record.id)
    assert.equal(started.git, undefined)
    assert.equal(started.baseBranch, 'main')
    assert.equal(started.baseCommit, head)
    assert.equal(activations.length, 1)
    assert.equal(activations[0].cwd, project)
    assert.match(activations[0].prompt[0].text, /Base branch: main/)
    assert.match(activations[0].prompt[0].text, /call create_worktree once/)
    assert.doesNotMatch(activations[0].prompt[0].text, /not a git repository/)
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

test('a continue message queued before start is delivered after the dispatch message', async () => {
  const record = task({ status: 'queued' })
  assert.equal(await createTask(record), true)
  const { createContinueTool } = await import('../src/continue.js')
  const continueSends = []
  const continueTool = createContinueTool({
    logger: { warn() {} },
    agents: { get: () => undefined },
    subagents: { async sendMessage() { continueSends.push('unexpected') } },
    workingDirectory: { get: () => home },
  })
  const queuedText = await continueTool.execute(
    { taskId: record.id, task: 'Queued requirement', land: true },
    { agent: { id: 'router' }, signal: new AbortController().signal },
  )
  assert.match(queuedText, /receives it in order with the dispatch message/)
  assert.equal(continueSends.length, 0)

  const activations = []
  const sends = []
  await pumpWorkers(context(activations, { sends }))

  assert.equal(activations.length, 1)
  assert.match(activations[0].prompt[0].text, /Do the work/)
  assert.equal(sends.length, 1)
  assert.equal(sends[0].targetId, record.workerSessionId)
  assert.match(sends[0].content[0].text, /Requirements update for the same task/)
  assert.match(sends[0].content[0].text, /Queued requirement/)
  assert.match(sends[0].content[0].text, /Landing is authorized for this task/)
  const stored = await readTask(record.id)
  assert.equal(stored.land, true)
  assert.equal(typeof stored.followUps[0].deliveredAt, 'string')
})

test('launch delivers queued follow-ups in order with their images and skips delivered ones', async () => {
  const now = new Date().toISOString()
  const record = task({
    status: 'queued',
    followUps: [
      { id: 'first', text: 'First follow-up', at: now, deliverOnStart: true },
      { id: 'second', text: 'Second follow-up', at: now, deliverOnStart: true, images: [{ sha256: 'abc' }] },
      { id: 'third', text: 'Already delivered', at: now, deliverOnStart: true, deliveredAt: now },
    ],
  })
  assert.equal(await createTask(record), true)
  const activations = []
  const sends = []
  await pumpWorkers(context(activations, { sends }))

  assert.equal(activations.length, 1)
  assert.equal(sends.length, 2)
  assert.match(sends[0].content[0].text, /First follow-up/)
  assert.doesNotMatch(sends[0].content[0].text, /Second follow-up/)
  assert.match(sends[1].content[0].text, /Second follow-up/)
  assert.equal(sends[1].content[1].type, 'image')
  const stored = await readTask(record.id)
  assert.equal(typeof stored.followUps[0].deliveredAt, 'string')
  assert.equal(typeof stored.followUps[1].deliveredAt, 'string')
  assert.equal(stored.followUps[2].deliveredAt, now)
})

test('failed and cancelled tasks reserve no slot for queued work', async () => {
  await saveWorkerSettings({ workerModel: null, maxWorkers: 1 })
  const failed = task({ status: 'failed' })
  const cancelled = task()
  const next = task()
  for (const record of [failed, cancelled, next]) assert.equal(await createTask(record), true)
  assert.equal((await stopTask(cancelled.id)).task.status, 'cancelled')
  const activations = []
  const ctx = context(activations)

  assert.equal(occupiedSlots(ctx, await listTasks()), 0)
  await pumpWorkers(ctx)
  assert.equal((await readTask(next.id)).status, 'starting')
  assert.equal(activations.length, 1)
})

test('a Host ceiling below the configured worker limit warns once', async () => {
  await saveWorkerSettings({ workerModel: null, maxWorkers: 10 })
  const warnings = []
  const ctx = context([], { capacity: 8, warnings })

  await pumpWorkers(ctx)
  await pumpWorkers(ctx)

  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /Host active-child limit is 8/)
  assert.match(warnings[0], /20 implied by 10 configured workers/)
})

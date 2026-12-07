import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const tmp = fileURLToPath(new URL('../tmp/', import.meta.url))
await mkdir(tmp, { recursive: true })
const home = await mkdtemp(join(tmp, 'worker-status-'))
process.env.HOME = home

const {
  createWorkerStatusTool, notifyWorkerStatus, workerCategory, workerStatusReport,
} = await import('../src/worker-status.js')
const {
  createTask, dataRoot, listTasks, readTask, removeTask, stopTask,
} = await import('../src/task-store.js')
const { stopWorker } = await import('../src/worker-stop.js')
const { pumpWorkers } = await import('../src/launch-queue.js')

const repos = []
after(async () => {
  for (const root of repos) await rm(root, { recursive: true, force: true })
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

async function git(args, cwd) {
  const { stdout } = await run('git', [
    '-c', 'user.name=dsh', '-c', 'user.email=dsh@local', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd, maxBuffer: 1 << 20 })
  return stdout.trimEnd()
}

function gitContext() {
  return {
    subprocess: {
      async resolveExecutable(name) { return name },
      spawn({ argv: [command, ...args], cwd, env }) {
        let stdout = ''
        let stderr = ''
        const done = new Promise(resolve => {
          execFile(command, ['-c', 'user.name=dsh', '-c', 'user.email=dsh@local', ...args], { cwd, env, maxBuffer: 1 << 20 }, (error, out, err) => {
            stdout = out ?? ''
            stderr = err ?? ''
            resolve({ exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0 })
          })
        })
        return {
          done,
          collected: {
            stdout: { readFrom: () => ({ text: stdout, lossy: false }) },
            stderr: { readFrom: () => ({ text: stderr }) },
          },
        }
      },
    },
  }
}

function escaped(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// One merged branch without a worktree, one clean unmerged worktree and one
// dirty unmerged worktree, all below the project's plugin Worktree directory.
async function setupRepo() {
  const root = await mkdtemp(join(tmp, 'worker-status-repo-'))
  repos.push(root)
  const repo = join(root, 'repo')
  const worktrees = join(repo, '.agents', 'worktrees')
  await mkdir(repo)
  await git(['init', '-b', 'main'], repo)
  await writeFile(join(repo, 'notes.txt'), 'original\n')
  await git(['add', 'notes.txt'], repo)
  await git(['commit', '-m', 'initial'], repo)
  const baseCommit = await git(['rev-parse', 'HEAD'], repo)
  await git(['branch', 'sl-merged', baseCommit], repo)
  await mkdir(worktrees, { recursive: true })
  const clean = join(worktrees, 'sl-feature')
  await git(['worktree', 'add', '-b', 'sl-feature', clean, baseCommit], repo)
  await writeFile(join(clean, 'notes.txt'), 'feature change\n')
  await git(['commit', '-am', 'feature change'], clean)
  const featureTip = await git(['rev-parse', 'HEAD'], clean)
  const dirty = join(worktrees, 'sl-dirty')
  await git(['worktree', 'add', '-b', 'sl-dirty', dirty, baseCommit], repo)
  await writeFile(join(dirty, 'notes.txt'), 'dirty commit\n')
  await git(['commit', '-am', 'dirty change'], dirty)
  const dirtyTip = await git(['rev-parse', 'HEAD'], dirty)
  await writeFile(join(dirty, 'notes.txt'), 'uncommitted change\n')
  return { root, repo, clean, dirty, baseCommit, featureTip, dirtyTip }
}

function projectTask(facts, overrides = {}) {
  return task({
    projectRoot: facts.repo,
    git: true,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    ...overrides,
  })
}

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
  assert.match(await tool.execute({ taskId: own.id }, exec()), /First project task/)
  assert.match(await tool.execute({ taskId: second.id }, exec()), /Second project task/)
})

test('worker_status lists each Git project branches and worktrees with tips, merge state and cleanliness', async () => {
  const facts = await setupRepo()
  const running = projectTask(facts, {
    status: 'running',
    title: 'Feature work',
    workerSessionId: 'worker-feature',
    worktree: { path: facts.clean, branch: 'sl-feature', baseCommit: facts.baseCommit, repositoryRoot: facts.repo, sourceBranch: 'main' },
  })
  const delivered = projectTask(facts, {
    status: 'awaiting-merge',
    title: 'Dirty work',
    worktree: { path: facts.dirty, branch: 'sl-dirty', baseCommit: facts.baseCommit, repositoryRoot: facts.repo, sourceBranch: 'main' },
  })
  for (const record of [running, delivered]) assert.equal(await createTask(record), true)

  const tool = createWorkerStatusTool(gitContext())
  const report = await tool.execute({}, exec())
  assert.match(report, new RegExp(`Project ${escaped(facts.repo)} \\(2 tasks; base main\\):`))
  assert.match(report, /Running \(1\):\n- [a-f0-9]{16} \[running\] "Feature work"/)
  assert.match(report, /Delivered \(1\):\n- [a-f0-9]{16} \[awaiting-merge\] "Dirty work"/)
  assert.match(report, /Worker branches and worktrees \(3\):/)
  assert.match(report, new RegExp(`- sl-merged; tip ${facts.baseCommit}; worktree none; merged into main`))
  assert.match(report, new RegExp(`- sl-feature; tip ${facts.featureTip}; worktree ${escaped(facts.clean)}; not merged into main; worktree clean`))
  assert.match(report, new RegExp(`- sl-dirty; tip ${facts.dirtyTip}; worktree ${escaped(facts.dirty)}; not merged into main; worktree has uncommitted changes`))
  assert.match(report, /worker-feature/)
  assert.match(report, /mode change/)

  const single = await tool.execute({ taskId: running.id }, exec())
  assert.equal(single.startsWith('Running:'), true)
  assert.match(single, /Feature work/)
  assert.doesNotMatch(single, /Worker branches and worktrees/)
  assert.doesNotMatch(single, new RegExp(delivered.id))
})

test('worker_status groups Git facts per project and omits them for a non-git project', async () => {
  const gitProject = await setupRepo()
  const plainRoot = await mkdtemp(join(tmp, 'worker-status-plain-'))
  repos.push(plainRoot)
  const gitTask = projectTask(gitProject, {
    status: 'running', title: 'Git project task', updatedAt: '2026-01-02T00:00:00.000Z',
  })
  const plainTask = task({
    status: 'queued', title: 'Plain project task', projectRoot: plainRoot, git: false,
    updatedAt: '2026-01-01T00:00:00.000Z',
  })
  for (const record of [gitTask, plainTask]) assert.equal(await createTask(record), true)

  const report = await createWorkerStatusTool(gitContext()).execute({}, exec())
  assert.match(report, new RegExp(
    `Project ${escaped(gitProject.repo)} \\(1 task; base main\\):[\\s\\S]*`
    + 'Worker branches and worktrees \\(3\\):[\\s\\S]*'
    + `Project ${escaped(plainRoot)} \\(1 task\\):`,
  ))
  assert.equal(report.match(/Worker branches and worktrees \(3\):/g).length, 1)
  assert.match(report, /Git project task/)
  assert.match(report, /Plain project task/)
  assert.doesNotMatch(report.split(`Project ${plainRoot}`)[1], /Worker branches and worktrees/)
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
  assert.equal(notices[0].source.kind, 'superagent-lite-worker-status')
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

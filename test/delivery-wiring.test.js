import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath } from 'node:url'

const tmp = fileURLToPath(new URL('../tmp/', import.meta.url))
await mkdir(tmp, { recursive: true })
const home = await mkdtemp(join(tmp, 'delivery-wiring-'))
process.env.HOME = home
after(() => rm(home, { recursive: true, force: true }))

const { apply } = await import('../index.js')
const { createTask, linkWorkerSession, listTasks, readTask, removeTask, updateTask } = await import('../src/task-store.js')

beforeEach(async () => {
  for (const task of await listTasks()) await removeTask(task.id)
})

function git(cwd, args) {
  const result = spawnSync('git', ['-c', 'user.name=dsh', '-c', 'user.email=dsh@local', ...args], { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

async function createRepo(name) {
  const repo = join(home, name)
  await mkdir(repo)
  git(repo, ['init', '-b', 'main'])
  git(repo, ['config', 'user.name', 'dsh'])
  git(repo, ['config', 'user.email', 'dsh@local'])
  await writeFile(join(repo, 'notes.txt'), 'original\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', 'initial'])
  return { repo, baseCommit: git(repo, ['rev-parse', 'HEAD']) }
}

function harness({ gh } = {}) {
  const listeners = new Map()
  const agents = new Map()
  const dirs = new Map()
  const ghCalls = []
  const ctx = {
    logger: { warn() {} },
    inject() {},
    effect() { return () => {} },
    on(name, handler) { listeners.set(name, handler) },
    agents: { get: id => agents.get(id), list: () => [] },
    agentPresets: { composedPreset: () => 'superagent-lite-worker' },
    subagents: { resolveMaxDepth: () => 1, async startActivation(spec) { return { childId: spec.childId } } },
    worktrees: { async create() { throw new Error('not used') } },
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    workingDirectory: { get: session => dirs.get(session.id), async set(agent, value) { dirs.set(agent.session.id, value) } },
    systemPrompt: { context: () => () => {} },
    tools: { register() { return () => {} } },
    subprocess: {
      async resolveExecutable(name) { return name },
      spawn({ argv, cwd, env }) {
        const [command, ...args] = argv
        if (command === 'gh') {
          ghCalls.push(args)
          let output = ''
          let exitCode = 0
          if (args[0] === 'auth') output = ''
          else if (args[1] === 'view') exitCode = 1
          else if (args[1] === 'create') {
            const head = args[args.indexOf('--head') + 1]
            output = `https://github.com/owner/repo/pull/${head === 'sl-first' ? 1 : 2}`
          }
          return {
            done: Promise.resolve({ exitCode }),
            collected: {
              stdout: { readFrom: () => ({ text: output, lossy: false }) },
              stderr: { readFrom: () => ({ text: '', lossy: false }) },
            },
          }
        }
        if (args.includes('push')) {
          return {
            done: Promise.resolve({ exitCode: 0 }),
            collected: {
              stdout: { readFrom: () => ({ text: '', lossy: false }) },
              stderr: { readFrom: () => ({ text: '', lossy: false }) },
            },
          }
        }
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
  return { ctx, listeners, agents, dirs, ghCalls }
}

async function workerAgent(env, id, cwd) {
  const agent = {
    id,
    status: 'running',
    session: { id, header: { origin: 'subagent', parentSession: 'router' } },
    ctx: {
      systemPrompt: { context: () => () => {} },
      tools: { guard() { return () => {} }, register() { return () => {} } },
    },
  }
  env.agents.set(id, agent)
  env.dirs.set(id, cwd)
  await env.listeners.get('agent/created')({ agent })
  return agent
}

async function waitFor(check, timeout = 4000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('timed out waiting for delivery')
}

test('the plugin merges a reviewed merge branch into the base branch after the worker ends', async () => {
  const facts = await createRepo('merge-delivery')
  const worktree = join(home, 'merge-delivery-worktree')
  const branch = 'sl-merge-delivery'
  git(facts.repo, ['worktree', 'add', '-b', branch, worktree])
  await writeFile(join(worktree, 'notes.txt'), 'updated\n')
  git(worktree, ['commit', '-am', 'change'])
  const head = git(worktree, ['rev-parse', 'HEAD'])
  const id = 'eeee000000000001'
  await createTask({
    id,
    title: 'Merge delivered branches',
    task: 'Merge them.',
    mode: 'merge',
    land: true,
    deliveryIntent: 'merge',
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    workerSessionId: 'worker-merge-delivery',
    mergeBranches: [branch],
    worktree: { path: worktree, branch, repositoryRoot: facts.repo, sourceBranch: 'main' },
    review: { head, reviewerSessionId: 'reviewer', approved: true },
    status: 'running',
    createdAt: new Date().toISOString(),
  })
  await linkWorkerSession(id, 'worker-merge-delivery')
  const env = harness()
  env.warns = []
  env.ctx.logger.warn = message => env.warns.push(String(message))
  await apply(env.ctx)
  await workerAgent(env, 'worker-merge-delivery', worktree)
  env.listeners.get('subagent/end')({ id: 'worker-merge-delivery', parentSessionId: 'router', stopReason: 'completed' })

  const task = await waitFor(async () => {
    const record = await readTask(id)
    if (record?.status === 'failed' || record?.status === 'delivery-blocked') {
      throw new Error(`delivery stopped: ${record.status} ${record.failure ?? ''} ${env.warns.join(' | ')}`)
    }
    return record?.status === 'merged' ? record : undefined
  })
  assert.equal(task.mergeTarget, 'main')
  assert.equal(git(facts.repo, ['show', 'main:notes.txt']), 'updated')
})

test('the plugin opens one pull request per reviewed target branch after the worker ends', async () => {
  const facts = await createRepo('pull-request-delivery')
  const branches = []
  for (const name of ['sl-first', 'sl-second']) {
    git(facts.repo, ['switch', '-q', '-c', name, 'main'])
    await writeFile(join(facts.repo, `${name}.txt`), `${name}\n`)
    git(facts.repo, ['add', '.'])
    git(facts.repo, ['commit', '-m', `work on ${name}`])
    const head = git(facts.repo, ['rev-parse', 'HEAD'])
    git(facts.repo, ['switch', '-q', 'main'])
    branches.push({ name, head })
    await createTask({
      id: name === 'sl-first' ? 'ffff000000000001' : 'ffff000000000002',
      title: `Deliver ${name}`,
      task: 'deliver it',
      mode: 'change',
      parentSessionId: 'router',
      projectRoot: facts.repo,
      baseCommit: facts.baseCommit,
      baseBranch: 'main',
      workerSessionId: `worker-${name}`,
      worktree: { path: join(home, `${name}-worktree`), branch: name },
      review: { head, reviewerSessionId: 'reviewer', approved: true },
      status: 'awaiting-merge',
      createdAt: new Date().toISOString(),
    })
  }
  const id = 'eeee000000000002'
  await createTask({
    id,
    title: 'Open pull requests',
    task: 'Open one pull request per branch in owner/repo.',
    mode: 'merge',
    land: true,
    deliveryIntent: 'pull-request',
    pullRequestRepository: 'owner/repo',
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    workerSessionId: 'worker-pull-request-delivery',
    mergeBranches: branches.map(branch => branch.name),
    status: 'running',
    createdAt: new Date().toISOString(),
  })
  await linkWorkerSession(id, 'worker-pull-request-delivery')
  const env = harness()
  env.warns = []
  env.ctx.logger.warn = message => env.warns.push(String(message))
  await apply(env.ctx)
  await workerAgent(env, 'worker-pull-request-delivery', facts.repo)
  env.listeners.get('subagent/end')({ id: 'worker-pull-request-delivery', parentSessionId: 'router', stopReason: 'completed' })

  const task = await waitFor(async () => {
    const record = await readTask(id)
    return record?.status === 'awaiting-ci' ? record : undefined
  })
  assert.deepEqual(task.pullRequests.map(entry => entry.branch), ['sl-first', 'sl-second'])
  assert.equal(env.ghCalls.filter(args => args[1] === 'create').length, 2)
  assert.ok(env.ghCalls.some(args => args[1] === 'create' && args[args.indexOf('--head') + 1] === 'sl-first'))
  assert.ok(env.ghCalls.some(args => args[1] === 'create' && args[args.indexOf('--head') + 1] === 'sl-second'))
})

test('a change task already moved to awaiting-merge by its report is finalized when the worker ends', async () => {
  const facts = await createRepo('reported-awaiting-merge')
  const worktree = join(home, 'reported-awaiting-merge-worktree')
  const branch = 'sl-reported-awaiting-merge'
  git(facts.repo, ['worktree', 'add', '-b', branch, worktree])
  await writeFile(join(worktree, 'notes.txt'), 'updated\n')
  git(worktree, ['commit', '-am', 'change'])
  const head = git(worktree, ['rev-parse', 'HEAD'])
  const id = 'eeee000000000003'
  await createTask({
    id,
    title: 'Reported change',
    task: 'Change it.',
    mode: 'change',
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    workerSessionId: 'worker-reported-awaiting-merge',
    worktree: { path: worktree, branch, repositoryRoot: facts.repo, sourceBranch: 'main' },
    review: { head, reviewerSessionId: 'reviewer', approved: true },
    status: 'awaiting-merge',
    createdAt: new Date().toISOString(),
  })
  await linkWorkerSession(id, 'worker-reported-awaiting-merge')
  const env = harness()
  env.warns = []
  env.ctx.logger.warn = message => env.warns.push(String(message))
  await apply(env.ctx)
  await workerAgent(env, 'worker-reported-awaiting-merge', worktree)
  env.listeners.get('subagent/end')({ id: 'worker-reported-awaiting-merge', parentSessionId: 'router', stopReason: 'completed' })

  const task = await waitFor(async () => {
    const record = await readTask(id)
    return record?.finishedAt ? record : undefined
  })
  assert.equal(task.status, 'awaiting-merge')
  assert.equal(task.stopReason, 'completed')
})


test('a reported change task whose branch was deleted during the memory step still finalizes without failing', async () => {
  const facts = await createRepo('reported-deleted-branch')
  const worktree = join(home, 'reported-deleted-branch-worktree')
  const branch = 'sl-reported-deleted-branch'
  git(facts.repo, ['worktree', 'add', '-b', branch, worktree])
  await writeFile(join(worktree, 'notes.txt'), 'updated\n')
  git(worktree, ['commit', '-am', 'change'])
  const head = git(worktree, ['rev-parse', 'HEAD'])
  const id = 'eeee000000000004'
  await createTask({
    id,
    title: 'Reported change with deleted branch',
    task: 'Change it.',
    mode: 'change',
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    workerSessionId: 'worker-reported-deleted-branch',
    worktree: { path: worktree, branch, repositoryRoot: facts.repo, sourceBranch: 'main' },
    review: { head, reviewerSessionId: 'reviewer', approved: true },
    status: 'awaiting-merge',
    createdAt: new Date().toISOString(),
  })
  await linkWorkerSession(id, 'worker-reported-deleted-branch')
  const env = harness()
  env.warns = []
  env.ctx.logger.warn = message => env.warns.push(String(message))
  await apply(env.ctx)
  await workerAgent(env, 'worker-reported-deleted-branch', worktree)
  // The user deletes the delivered branch before the worker's turn has ended.
  git(facts.repo, ['worktree', 'remove', '--force', worktree])
  git(facts.repo, ['branch', '-D', branch])
  await updateTask(id, { worktree: undefined, branchDeletedAt: new Date().toISOString() })
  env.listeners.get('subagent/end')({ id: 'worker-reported-deleted-branch', parentSessionId: 'router', stopReason: 'completed' })

  const task = await waitFor(async () => {
    const record = await readTask(id)
    return record?.finishedAt ? record : undefined
  })
  assert.equal(task.status, 'awaiting-merge')
  assert.equal(task.failure, undefined)
})

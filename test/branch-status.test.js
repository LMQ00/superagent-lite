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
const home = await mkdtemp(join(tmp, 'branch-status-'))
process.env.HOME = home

const { branchStatusReport, createBranchStatusTool } = await import('../src/branch-status.js')
const { createTask, listTasks, removeTask } = await import('../src/task-store.js')

const roots = []
after(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
  await rm(home, { recursive: true, force: true })
})
beforeEach(async () => {
  for (const task of await listTasks()) await removeTask(task.id)
})

let sequence = 0
function task({ status = 'queued', parentSessionId = 'router', ...rest } = {}) {
  const suffix = (++sequence).toString(16).padStart(16, '0')
  return {
    id: suffix,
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
  const root = await mkdtemp(join(tmp, 'branch-status-repo-'))
  roots.push(root)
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

test('branch_status lists each Git project branches and worktrees with the matching task ID', async () => {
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

  const tool = createBranchStatusTool(gitContext())
  const report = await tool.execute({}, exec())
  assert.match(report, new RegExp(`Project ${escaped(facts.repo)} \\(base main\\):`))
  assert.match(report, new RegExp(`- sl-dirty; task ${delivered.id}; tip ${facts.dirtyTip}; worktree ${escaped(facts.dirty)}; not merged into main; worktree has uncommitted changes`))
  assert.match(report, new RegExp(`- sl-feature; task ${running.id}; tip ${facts.featureTip}; worktree ${escaped(facts.clean)}; not merged into main; worktree clean`))
  assert.match(report, new RegExp(`- sl-merged; task none; tip ${facts.baseCommit}; worktree none; merged into main`))
  assert.doesNotMatch(report, /Worker and task status/)
  assert.doesNotMatch(report, /worker-feature/)
  assert.deepEqual(Object.keys(tool.parameters.properties), [])
  await assert.rejects(
    tool.execute({}, { agent: undefined, signal: new AbortController().signal }),
    /requires a Router Session/,
  )
})

test('branch_status groups branches per project and skips a non-git project', async () => {
  const gitProject = await setupRepo()
  const plainRoot = await mkdtemp(join(tmp, 'branch-status-plain-'))
  roots.push(plainRoot)
  const gitTask = projectTask(gitProject, { status: 'running', title: 'Git project task' })
  const plainTask = task({
    status: 'queued', title: 'Plain project task', projectRoot: plainRoot, git: false,
  })
  for (const record of [gitTask, plainTask]) assert.equal(await createTask(record), true)

  const report = await createBranchStatusTool(gitContext()).execute({}, exec())
  assert.match(report, new RegExp(`Project ${escaped(gitProject.repo)} \\(base main\\):`))
  assert.doesNotMatch(report, new RegExp(escaped(plainRoot)))
  assert.match(report, /Worker branches and worktrees for this Router Session:/)
})

test('branch_status ignores another router task IDs', async () => {
  const facts = await setupRepo()
  const own = projectTask(facts, { status: 'queued', title: 'Own task' })
  const foreign = projectTask(facts, {
    status: 'running', title: 'Foreign task', parentSessionId: 'other-router',
    worktree: { path: facts.clean, branch: 'sl-feature' },
  })
  for (const record of [own, foreign]) assert.equal(await createTask(record), true)
  const report = await createBranchStatusTool(gitContext()).execute({}, exec())
  for (const branch of ['sl-dirty', 'sl-feature', 'sl-merged']) {
    assert.match(report, new RegExp(`- ${branch}; task none;`))
  }
  assert.doesNotMatch(report, new RegExp(foreign.id))
})

test('branchStatusReport handles no Git project and lists an empty branch set', () => {
  assert.equal(branchStatusReport(), 'No worker branches were found for this Router Session.')
  assert.equal(branchStatusReport([{ projectRoot: '/plain', git: false }]),
    'No worker branches were found for this Router Session.')
  const empty = branchStatusReport([{ projectRoot: '/repo', git: true, baseBranch: 'main', branches: [] }])
  assert.match(empty, /Project \/repo \(base main\):\n- none/)
})

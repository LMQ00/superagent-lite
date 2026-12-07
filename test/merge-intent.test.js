import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

const tmp = fileURLToPath(new URL('../tmp/', import.meta.url))
await mkdir(tmp, { recursive: true })
const home = await mkdtemp(join(tmp, 'merge-intent-'))
process.env.HOME = home
after(() => rm(home, { recursive: true, force: true }))

const { createMergeIntentTool, createMergeTool } = await import('../src/merge-tool.js')
const { createPullRequestTool, normalizePullRequestRepository } = await import('../src/pull-request.js')
const { createTask, linkWorkerSession, readTask, updateTask } = await import('../src/task-store.js')

function git(cwd, args, allowFailure = false) {
  const result = spawnSync('git', ['-c', 'user.name=dsh', '-c', 'user.email=dsh@local', ...args], { cwd, encoding: 'utf8' })
  if (!allowFailure) assert.equal(result.status, 0, result.stderr)
  return result
}

const ctx = {
  subprocess: {
    async resolveExecutable(name) { return name },
    spawn({ argv: [command, ...args], cwd, env }) {
      const result = spawnSync(command, ['-c', 'user.name=dsh', '-c', 'user.email=dsh@local', ...args], { cwd, env, encoding: 'utf8' })
      return {
        done: Promise.resolve({ exitCode: result.status }),
        collected: {
          stdout: { readFrom: () => ({ text: result.stdout, lossy: false }) },
          stderr: { readFrom: () => ({ text: result.stderr, lossy: false }) },
        },
      }
    },
  },
}

async function fixture(name) {
  const repo = join(home, name)
  await mkdir(repo)
  git(repo, ['init', '-b', 'main'])
  await writeFile(join(repo, 'notes.txt'), 'original\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', 'initial'])
  const worktree = join(home, `${name}-worktree`)
  const branch = `sl-${name}-merge`
  git(repo, ['worktree', 'add', '-b', branch, worktree])
  return { repo, worktree, branch }
}

function addTarget(repo, branch) {
  git(repo, ['switch', '-q', '-c', branch])
  git(repo, ['commit', '--allow-empty', '-m', `work on ${branch}`])
  git(repo, ['switch', '-q', 'main'])
}

async function taskFor(id, facts, branches, extra = {}) {
  await createTask({
    id,
    title: 'Merge delivered branches',
    task: `Merge ${branches.join(', ')}`,
    mode: 'merge',
    land: true,
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: git(facts.repo, ['rev-parse', 'HEAD']).stdout.trim(),
    baseBranch: 'main',
    workerSessionId: `worker-${id}`,
    mergeBranches: branches,
    worktree: { path: facts.worktree, branch: facts.branch, repositoryRoot: facts.repo, sourceBranch: 'main' },
    status: 'running',
    createdAt: new Date().toISOString(),
    ...extra,
  })
  await linkWorkerSession(id, `worker-${id}`)
  const agent = { id: `worker-${id}` }
  return { id, agent, exec: { agent, signal: new AbortController().signal } }
}

test('request_merge takes no branch and records the merge only after every target is merged', async () => {
  const facts = await fixture('intent-merge')
  const target = 'sl-intent-merge-target'
  addTarget(facts.repo, target)
  const { id, agent, exec } = await taskFor('6000000000000001', facts, [target])
  const intent = createMergeIntentTool(ctx, agent, id)
  await assert.rejects(intent.execute({}, exec), /Merge the recorded target .* with merge_branch/)
  assert.equal((await readTask(id)).deliveryIntent, undefined)

  const merge = createMergeTool(ctx, agent, id)
  assert.match(await merge.execute({ branch: target }, exec), /Merged/)
  assert.match(await intent.execute({}, exec), /Recorded the merge/)
  const task = await readTask(id)
  assert.equal(task.deliveryIntent, 'merge')
  assert.equal(typeof task.mergeRequestedAt, 'string')
})

test('request_pull_request records only the repository and refuses a merge task that already consolidated targets', async () => {
  const facts = await fixture('intent-pull-request')
  const target = 'sl-intent-pull-request-target'
  addTarget(facts.repo, target)
  const { id, agent, exec } = await taskFor('6000000000000002', facts, [target])
  const request = createPullRequestTool(ctx, agent, id)
  assert.match(
    await request.execute({ repository: `https://github.com/Owner/Repo.git` }, exec),
    /Recorded pull requests for .* in Owner\/Repo/,
  )
  let task = await readTask(id)
  assert.equal(task.deliveryIntent, 'pull-request')
  assert.equal(task.pullRequestRepository, 'Owner/Repo')
  await assert.rejects(request.execute({ repository: 'other/repo' }, exec), /already records pull requests/)
  await assert.rejects(createMergeIntentTool(ctx, agent, id).execute({}, exec), /records a pull request/)

  const merged = await taskFor('6000000000000003', facts, [target])
  const tool = createPullRequestTool(ctx, merged.agent, merged.id)
  await createMergeTool(ctx, merged.agent, merged.id).execute({ branch: target }, merged.exec)
  await assert.rejects(tool.execute({ repository: 'Owner/Repo' }, merged.exec), /already merged target branches/)
})

test('a revert task records its delivery as a merge and refuses a pull request', async () => {
  const facts = await fixture('intent-revert')
  const { id, agent, exec } = await taskFor('6000000000000009', facts, [], { revertBranches: ['sl-merged-branch'] })
  await assert.rejects(
    createPullRequestTool(ctx, agent, id).execute({ repository: 'owner/repo' }, exec),
    /records reverts; a revert is delivered by merging/,
  )
  assert.match(await createMergeIntentTool(ctx, agent, id).execute({}, exec), /Recorded the merge/)
  assert.equal((await readTask(id)).deliveryIntent, 'merge')
})

test('merge_branch refuses to consolidate a task that records pull requests', async () => {
  const facts = await fixture('intent-refuse')
  const target = 'sl-intent-refuse-target'
  addTarget(facts.repo, target)
  const { id, agent, exec } = await taskFor('6000000000000004', facts, [target], {
    deliveryIntent: 'pull-request',
    pullRequestRepository: 'Owner/Repo',
  })
  await assert.rejects(
    createMergeTool(ctx, agent, id).execute({ branch: target }, exec),
    /do not merge the target branches into one branch/,
  )
})

test('pull request repositories accept owner/name and GitHub URLs only', () => {
  assert.equal(normalizePullRequestRepository('owner/repo'), 'owner/repo')
  assert.equal(normalizePullRequestRepository('https://github.com/owner/repo.git'), 'owner/repo')
  assert.equal(normalizePullRequestRepository('git@github.com:owner/repo.git'), 'owner/repo')
  assert.equal(normalizePullRequestRepository('owner/..'), undefined)
  assert.equal(normalizePullRequestRepository('https://github.com.evil.test/owner/repo.git'), undefined)
  assert.equal(normalizePullRequestRepository('not a repo'), undefined)
})

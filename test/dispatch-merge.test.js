import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath } from 'node:url'

const tmp = fileURLToPath(new URL('../tmp/', import.meta.url))
await mkdir(tmp, { recursive: true })
const home = await mkdtemp(join(tmp, 'dispatch-merge-'))
process.env.HOME = home
after(() => rm(home, { recursive: true, force: true }))
beforeEach(async () => {
  for (const task of await listTasks()) await removeTask(task.id)
})

const { createDispatchTool } = await import('../src/dispatch.js')
const { createTask, listTasks, readTask, removeTask } = await import('../src/task-store.js')

function git(cwd, args) {
  const result = spawnSync('git', ['-c', 'user.name=dsh', '-c', 'user.email=dsh@local', ...args], { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

async function repoFixture(name) {
  const repo = join(home, name)
  await mkdir(repo)
  git(repo, ['init', '-b', 'main'])
  await writeFile(join(repo, 'notes.txt'), 'original\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', 'initial'])
  const baseCommit = git(repo, ['rev-parse', 'HEAD'])
  const branch = `sl-${name}-target`
  git(repo, ['switch', '-q', '-c', branch])
  await writeFile(join(repo, `${name}.txt`), 'target\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', 'target work'])
  git(repo, ['switch', '-q', 'main'])
  return { repo, baseCommit, branch }
}

function context(repo, { sendMessage, liveWorker } = {}) {
  const activations = []
  const sends = []
  const ctx = {
    workingDirectory: { get: () => repo },
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    agents: { get: id => liveWorker === undefined || liveWorker.has(id) ? { status: 'running' } : undefined },
    subagents: {
      resolveMaxDepth: () => 1,
      async startActivation(spec) { activations.push(spec); return { childId: spec.childId } },
      async sendMessage(sender, targetId, content, options) {
        if (sendMessage) await sendMessage(sender, targetId, content, options)
        sends.push({ sender: sender.id, targetId, content, text: content[0].text })
      },
    },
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
  return { ctx, activations, sends }
}

function addBranch(repo, name) {
  git(repo, ['switch', '-q', '-c', name, 'main'])
  git(repo, ['commit', '--allow-empty', '-m', name])
  git(repo, ['switch', '-q', 'main'])
}

const exec = (callId = 'call-merge') => ({ agent: { id: 'router', session: { id: 'router' } }, callId, signal: new AbortController().signal })

test('mode=merge resolves a task ID to its worker branch and dispatches a new merge worker', async () => {
  const facts = await repoFixture('by-task')
  const targetId = 'a4939a132f499bb4'
  await createTask({
    id: targetId,
    title: 'Delivered work',
    task: 'deliver it',
    mode: 'change',
    land: true,
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    workerSessionId: 'worker-target',
    worktree: { path: join(home, 'target-worktree'), branch: facts.branch },
    status: 'awaiting-merge',
    finishedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  })
  const { ctx, activations } = context(facts.repo)
  const result = await createDispatchTool(ctx).execute({
    mode: 'merge',
    title: 'Merge delivered branches',
    worktreeName: 'merge-delivered-branches',
    project: facts.repo,
    task: 'Merge the delivered branches into master.',
    land: true,
    branches: [targetId],
  }, exec())
  assert.equal(result.delegated, true)
  assert.equal(result.mode, 'merge')
  const task = await readTask(result.taskId)
  assert.equal(task.mode, 'merge')
  assert.equal(task.land, true)
  assert.equal(task.landAuthorizedVia, 'dispatch')
  assert.deepEqual(task.mergeBranches, [facts.branch])
  assert.equal(activations.length, 1)
  assert.equal(activations[0].agentPreset, 'superagent-lite-worker')
  assert.match(activations[0].prompt[0].text, /Mode: merge/)
  assert.match(activations[0].prompt[0].text, new RegExp(`Merge targets \\(in this order\\):\\n- ${facts.branch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
})

test('mode=merge without branches uses every unmerged worker branch and skips merged or foreign branches', async () => {
  const facts = await repoFixture('default-all')
  const second = 'sl-default-all-second'
  addBranch(facts.repo, second)
  const merged = 'sl-default-all-merged'
  git(facts.repo, ['switch', '-q', '-c', merged, 'main'])
  git(facts.repo, ['commit', '--allow-empty', '-m', 'already merged'])
  git(facts.repo, ['switch', '-q', 'main'])
  git(facts.repo, ['merge', '--no-ff', '-m', 'merge it', merged])
  const userBranch = 'feature-user-branch'
  addBranch(facts.repo, userBranch)
  const records = [
    ['a100000000000001', facts.branch, '2026-01-01T00:00:00.000Z'],
    ['a200000000000002', second, '2026-01-02T00:00:00.000Z'],
    ['a300000000000003', merged, '2026-01-03T00:00:00.000Z'],
  ]
  for (const [id, branch, createdAt] of records) {
    await createTask({
      id,
      title: `Delivered ${branch}`,
      task: 'deliver it',
      mode: 'change',
      parentSessionId: 'router',
      projectRoot: facts.repo,
      baseCommit: facts.baseCommit,
      baseBranch: 'main',
      workerSessionId: `worker-${id}`,
      worktree: { path: join(home, `worktree-${id}`), branch },
      status: 'awaiting-merge',
      finishedAt: new Date().toISOString(),
      createdAt,
    })
  }
  const { ctx, activations } = context(facts.repo)
  const result = await createDispatchTool(ctx).execute({
    mode: 'merge',
    title: 'Merge all delivered branches',
    worktreeName: 'merge-all-branches',
    project: facts.repo,
    task: 'Merge everything that is not merged yet.',
    land: true,
  }, exec('default-all-call'))
  assert.equal(result.delegated, true)
  assert.equal(activations.length, 1)
  assert.deepEqual((await readTask(result.taskId)).mergeBranches, [facts.branch, second])
})

test('mode=merge accepts branch names and rejects missing targets or a missing authorization', async () => {
  const facts = await repoFixture('by-branch')
  const { ctx } = context(facts.repo)
  const dispatch = createDispatchTool(ctx)
  const base = { mode: 'merge', title: 'Merge', worktreeName: 'merge-branches', project: facts.repo, task: 'merge it', land: true }
  await assert.rejects(
    dispatch.execute({ ...base, land: false, branches: [facts.branch] }, exec('no-land')),
    /merge tasks require land=true/,
  )
  await assert.rejects(
    dispatch.execute({ ...base, branches: ['sl-does-not-exist'] }, exec('missing-branch')),
    /was not found/,
  )
  const record = await dispatch.execute({ ...base, branches: [facts.branch] }, exec('branch-ok'))
  assert.deepEqual((await readTask(record.taskId)).mergeBranches, [facts.branch])
})

test('mode=merge refuses a target task owned by another router or project', async () => {
  const facts = await repoFixture('foreign-task')
  await createTask({
    id: 'bbbbccccddddeeee',
    title: 'Foreign work',
    task: 'deliver it',
    mode: 'change',
    parentSessionId: 'other-router',
    projectRoot: facts.repo,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    workerSessionId: 'worker-foreign',
    worktree: { path: join(home, 'foreign-worktree'), branch: facts.branch },
    status: 'awaiting-merge',
    finishedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  })
  const { ctx } = context(facts.repo)
  await assert.rejects(
    createDispatchTool(ctx).execute({
      mode: 'merge',
      title: 'Merge',
      worktreeName: 'merge-foreign',
      project: facts.repo,
      task: 'merge it',
      land: true,
      branches: ['bbbbccccddddeeee'],
    }, exec('foreign')),
    /does not belong to this router Session and project/,
  )
})

test('mode=merge operation=revert dispatches a worker that undoes an already merged branch', async () => {
  const facts = await repoFixture('revert-dispatch')
  git(facts.repo, ['merge', '--no-ff', '-m', 'merge the target', facts.branch])
  const { ctx, activations } = context(facts.repo)
  const result = await createDispatchTool(ctx).execute({
    mode: 'merge',
    operation: 'revert',
    title: 'Revert the delivered branch',
    worktreeName: 'revert-delivered-branch',
    project: facts.repo,
    task: 'Undo the merge of the delivered branch.',
    land: true,
    branches: [facts.branch],
  }, exec('revert-dispatch-call'))
  assert.equal(result.delegated, true)
  assert.equal(result.operation, 'revert')
  const task = await readTask(result.taskId)
  assert.deepEqual(task.revertBranches, [facts.branch])
  assert.equal(task.mergeBranches, undefined)
  assert.equal(activations.length, 1)
  const prompt = activations[0].prompt[0].text
  assert.match(prompt, /Revert targets \(in this order\):/)
  assert.ok(prompt.includes(`- ${facts.branch}`))
  assert.doesNotMatch(prompt, /Merge targets \(in this order\)/)
  assert.match(prompt, /call revert_branch for each revert target branch in order/)
})

test('mode=merge operation=pull-request dispatches a pull-request worker without merge instructions', async () => {
  const facts = await repoFixture('pull-request-dispatch')
  const { ctx, activations } = context(facts.repo)
  const result = await createDispatchTool(ctx).execute({
    mode: 'merge',
    operation: 'pull-request',
    title: 'Open pull requests',
    worktreeName: 'open-pull-requests',
    project: facts.repo,
    task: 'Open one pull request per delivered branch in owner/repo.',
    land: true,
    branches: [facts.branch],
  }, exec('pull-request-dispatch-call'))
  assert.equal(result.delegated, true)
  assert.equal(result.operation, 'pull-request')
  const task = await readTask(result.taskId)
  assert.equal(task.mergeOperation, 'pull-request')
  assert.deepEqual(task.mergeBranches, [facts.branch])
  assert.equal(task.revertBranches, undefined)
  const prompt = activations[0].prompt[0].text
  assert.equal(prompt.split('\n')[0], 'You are the merge worker.')
  assert.match(prompt, /Pull request targets \(in this order\):/)
  assert.ok(prompt.includes(`- ${facts.branch}`))
  assert.match(prompt, /Call request_pull_request once with the repository named in Requirements\./)
  assert.doesNotMatch(prompt, /create_worktree|merge_branch|revert_branch|review_worker_commit/)
})

test('mode=merge operation=revert refuses a branch that is not merged into the base branch', async () => {
  const facts = await repoFixture('revert-unmerged')
  const { ctx } = context(facts.repo)
  await assert.rejects(
    createDispatchTool(ctx).execute({
      mode: 'merge',
      operation: 'revert',
      title: 'Revert an unmerged branch',
      worktreeName: 'revert-unmerged-branch',
      project: facts.repo,
      task: 'Undo the merge of the branch.',
      land: true,
      branches: [facts.branch],
    }, exec('revert-unmerged-call')),
    /is not merged into the base branch/,
  )
})

test('mode=merge operation=revert appends its target to a running merge worker', async () => {
  const facts = await repoFixture('revert-append')
  const merged = 'sl-revert-append-merged'
  addBranch(facts.repo, merged)
  git(facts.repo, ['merge', '--no-ff', '-m', 'merge the extra branch', merged])
  const workerBase = git(facts.repo, ['rev-parse', 'HEAD'])
  const mergeId = '4444444444444444'
  await createTask({
    id: mergeId,
    title: 'Merge the delivered branch',
    task: 'Merge the delivered branch into main.',
    mode: 'merge',
    land: true,
    landAuthorizedAt: new Date().toISOString(),
    landAuthorizedVia: 'dispatch',
    mergeBranches: [facts.branch],
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: workerBase,
    baseBranch: 'main',
    workerSessionId: 'worker-merge-revert',
    status: 'running',
    createdAt: new Date().toISOString(),
  })
  const { ctx, activations, sends } = context(facts.repo)
  const result = await createDispatchTool(ctx).execute({
    mode: 'merge',
    operation: 'revert',
    title: 'Revert the extra branch',
    worktreeName: 'merge-append-revert',
    project: facts.repo,
    task: 'Also undo the merge of the extra branch.',
    land: true,
    branches: [merged],
  }, exec('append-revert-call'))
  assert.equal(result.appended, true)
  assert.equal(result.operation, 'revert')
  assert.equal(result.taskId, mergeId)
  assert.equal(activations.length, 0)
  assert.equal(sends.length, 1)
  assert.match(sends[0].text, /A new revert request was appended to this running merge task/)
  assert.match(sends[0].text, /The task's recorded revert targets are now, in order:/)
  assert.ok(sends[0].text.includes(`- ${merged} (new)`))
  assert.match(sends[0].text, /Call revert_branch for each added target/)
  assert.equal(sends[0].text.split('\n')[0], 'You are the merge worker.')
  const task = await readTask(mergeId)
  assert.deepEqual(task.revertBranches, [merged])
  assert.equal(task.followUps.length, 1)
  assert.equal(task.followUps[0].text, 'Also undo the merge of the extra branch.')
})

test('mode=merge operation=pull-request is refused while a merge worker is running', async () => {
  const facts = await repoFixture('pull-request-running-merge')
  const mergeId = '4444444444444445'
  await createTask({
    id: mergeId,
    title: 'Merge the delivered branch',
    task: 'Merge the delivered branch into main.',
    mode: 'merge',
    mergeOperation: 'merge',
    land: true,
    landAuthorizedAt: new Date().toISOString(),
    landAuthorizedVia: 'dispatch',
    mergeBranches: [facts.branch],
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    workerSessionId: 'worker-merge-running',
    status: 'running',
    createdAt: new Date().toISOString(),
  })
  const { ctx, activations, sends } = context(facts.repo)
  await assert.rejects(
    createDispatchTool(ctx).execute({
      mode: 'merge',
      operation: 'pull-request',
      title: 'Open pull requests',
      worktreeName: 'open-pull-requests',
      project: facts.repo,
      task: 'Open a pull request for the delivered branch.',
      land: true,
      branches: [facts.branch],
    }, exec('pull-request-during-merge')),
    /running merge task records a merge or revert/,
  )
  const task = await readTask(mergeId)
  assert.equal(task.mergeOperation, 'merge')
  assert.equal(task.followUps, undefined)
  assert.equal(activations.length, 0)
  assert.equal(sends.length, 0)
})

test('mode=merge operation=revert refuses a branch merged after the running worker started', async () => {
  const facts = await repoFixture('revert-late')
  const late = 'sl-revert-late-merged'
  addBranch(facts.repo, late)
  const mergeId = '6666666666666666'
  await createTask({
    id: mergeId,
    title: 'Merge the delivered branch',
    task: 'Merge the delivered branch into main.',
    mode: 'merge',
    land: true,
    mergeBranches: [facts.branch],
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    workerSessionId: 'worker-merge-late',
    status: 'running',
    createdAt: new Date().toISOString(),
  })
  git(facts.repo, ['merge', '--no-ff', '-m', 'merge the late branch', late])
  const { ctx, sends } = context(facts.repo)
  const dispatch = createDispatchTool(ctx)
  await assert.rejects(
    dispatch.execute({
      mode: 'merge',
      operation: 'revert',
      title: 'Revert the late branch',
      worktreeName: 'merge-revert-late',
      project: facts.repo,
      task: 'Undo the late branch that was merged after the worker started.',
      land: true,
      branches: [late],
    }, exec('revert-late-call')),
    /was merged after this worker started/,
  )
  assert.equal(sends.length, 0)
  assert.equal((await readTask(mergeId)).revertBranches, undefined)
})

test('a running merge task refuses to revert a branch it already records as a merge target', async () => {
  const facts = await repoFixture('revert-conflict')
  git(facts.repo, ['merge', '--no-ff', '-m', 'merge the target', facts.branch])
  const workerBase = git(facts.repo, ['rev-parse', 'HEAD'])
  const mergeId = '5555555555555555'
  await createTask({
    id: mergeId,
    title: 'Merge the delivered branch',
    task: 'Merge the delivered branch into main.',
    mode: 'merge',
    land: true,
    mergeBranches: [facts.branch],
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: workerBase,
    baseBranch: 'main',
    workerSessionId: 'worker-merge-conflict',
    status: 'running',
    createdAt: new Date().toISOString(),
  })
  const { ctx } = context(facts.repo)
  await assert.rejects(
    createDispatchTool(ctx).execute({
      mode: 'merge',
      operation: 'revert',
      title: 'Revert the same branch',
      worktreeName: 'merge-revert-conflict',
      project: facts.repo,
      task: 'Undo the branch that is also being merged.',
      land: true,
      branches: [facts.branch],
    }, exec('revert-conflict-call')),
    /is already a merge target of this task/,
  )
  assert.equal((await readTask(mergeId)).revertBranches, undefined)
})

test('mode=merge appends a new request to a running merge worker instead of dispatching another', async () => {
  const facts = await repoFixture('append-running')
  const extra = 'sl-append-running-extra'
  addBranch(facts.repo, extra)
  const mergeId = '1111111111111111'
  await createTask({
    id: mergeId,
    title: 'Merge the delivered branch',
    task: 'Merge the delivered branch into main.',
    mode: 'merge',
    land: true,
    landAuthorizedAt: new Date().toISOString(),
    landAuthorizedVia: 'dispatch',
    mergeBranches: [facts.branch],
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    workerSessionId: 'worker-merge',
    status: 'running',
    createdAt: new Date().toISOString(),
  })
  const { ctx, activations, sends } = context(facts.repo)
  const result = await createDispatchTool(ctx).execute({
    mode: 'merge',
    title: 'Merge the extra branch',
    worktreeName: 'merge-append-extra',
    project: facts.repo,
    task: 'Also merge the extra branch.',
    land: true,
    branches: [extra],
  }, exec('append-running-call'))
  assert.equal(result.appended, true)
  assert.equal(result.taskId, mergeId)
  assert.equal(result.workerSessionId, 'worker-merge')
  assert.equal(result.status, 'running')
  assert.equal(activations.length, 0)
  assert.equal(sends.length, 1)
  assert.equal(sends[0].sender, 'router')
  assert.equal(sends[0].targetId, 'worker-merge')
  assert.match(sends[0].text, /appended to this running merge task/)
  assert.match(sends[0].text, /Call merge_branch for each added target/)
  assert.ok(sends[0].text.includes(`- ${extra}`))
  assert.match(sends[0].text, /Landing is authorized for this task/)
  assert.equal(sends[0].text.split('\n')[0], 'You are the merge worker.')
  const task = await readTask(mergeId)
  assert.deepEqual(task.mergeBranches, [facts.branch, extra])
  assert.equal(task.followUps.length, 1)
  assert.equal(task.followUps[0].text, 'Also merge the extra branch.')
  assert.equal(task.land, true)
  assert.equal(task.status, 'running')
})

test('mode=merge appends images to the running merge worker message', async () => {
  const facts = await repoFixture('append-images')
  const extra = 'sl-append-images-extra'
  addBranch(facts.repo, extra)
  const imagePath = join(home, 'append-screenshot.png')
  await writeFile(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]))
  const mergeId = '3333333333333333'
  await createTask({
    id: mergeId,
    title: 'Merge the delivered branch',
    task: 'Merge the delivered branch into main.',
    mode: 'merge',
    land: true,
    mergeBranches: [facts.branch],
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    workerSessionId: 'worker-merge-images',
    status: 'running',
    createdAt: new Date().toISOString(),
  })
  const { ctx, activations, sends } = context(facts.repo)
  const saved = []
  ctx.attachments = {
    imageLimits: { maxImagesPerMessage: 20, maxMessageImageBytes: 1_000_000 },
    async saveImage(input) {
      saved.push(input)
      return { attachmentId: `sha256:${'c'.repeat(64)}`, mediaType: input.mediaType, bytes: input.data.byteLength, width: 1, height: 1, name: input.name }
    },
  }
  const router = {
    id: 'router',
    session: {
      id: 'router',
      log: [
        { type: 'turn/start', data: {} },
        { type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{
          type: 'text', text: `Also merge the extra branch. Screenshot: ${imagePath}`,
        }] } },
      ],
    },
  }
  const result = await createDispatchTool(ctx).execute({
    mode: 'merge',
    title: 'Merge the extra branch',
    worktreeName: 'merge-append-images',
    project: facts.repo,
    task: 'Also merge the extra branch.',
    land: true,
    branches: [extra],
  }, { agent: router, callId: 'append-images-call', signal: new AbortController().signal })
  assert.equal(result.appended, true)
  assert.equal(activations.length, 0)
  assert.equal(saved.length, 1)
  assert.equal(sends.length, 1)
  assert.equal(sends[0].content[0].type, 'text')
  assert.match(sends[0].content[0].text, /Files and images sent by the user/)
  assert.equal(sends[0].content[1].type, 'image')
  assert.equal(sends[0].content[1].attachment.name, 'append-screenshot.png')
  assert.deepEqual((await readTask(mergeId)).followUps[0].attachmentPaths, [imagePath])
})

test('mode=merge records a repeated target once and still delivers the appended request', async () => {
  const facts = await repoFixture('append-repeat')
  const mergeId = '2222222222222222'
  await createTask({
    id: mergeId,
    title: 'Merge the delivered branch',
    task: 'Merge the delivered branch into main.',
    mode: 'merge',
    land: true,
    mergeBranches: [facts.branch],
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    workerSessionId: 'worker-merge-repeat',
    status: 'starting',
    createdAt: new Date().toISOString(),
  })
  const { ctx, activations, sends } = context(facts.repo)
  const result = await createDispatchTool(ctx).execute({
    mode: 'merge',
    title: 'Merge it again',
    worktreeName: 'merge-append-repeat',
    project: facts.repo,
    task: 'Keep going after the conflict.',
    land: true,
    branches: [facts.branch],
  }, exec('append-repeat-call'))
  assert.equal(result.appended, true)
  assert.equal(result.taskId, mergeId)
  assert.equal(activations.length, 0)
  assert.equal(sends.length, 1)
  assert.match(sends[0].text, /No target was added; do not merge another branch/)
  const task = await readTask(mergeId)
  assert.deepEqual(task.mergeBranches, [facts.branch])
  assert.equal(task.followUps[0].text, 'Keep going after the conflict.')
})

test('mode=merge starts a new merge worker when the recorded merge task is no longer running', async () => {
  const facts = await repoFixture('settled-merge')
  const extra = 'sl-settled-merge-extra'
  addBranch(facts.repo, extra)
  const settledId = '3333333333333333'
  await createTask({
    id: settledId,
    title: 'Merge the delivered branch',
    task: 'Merge the delivered branch into main.',
    mode: 'merge',
    land: true,
    mergeBranches: [facts.branch],
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    workerSessionId: 'worker-settled',
    status: 'review-required',
    createdAt: new Date().toISOString(),
  })
  const { ctx, activations, sends } = context(facts.repo)
  const result = await createDispatchTool(ctx).execute({
    mode: 'merge',
    title: 'Merge the extra branch',
    worktreeName: 'merge-extra-branch',
    project: facts.repo,
    task: 'Merge the extra branch.',
    land: true,
    branches: [extra],
  }, exec('settled-merge-call'))
  assert.equal(result.appended, undefined)
  assert.notEqual(result.taskId, settledId)
  assert.equal(activations.length, 1)
  assert.equal(sends.length, 0)
  assert.deepEqual((await readTask(result.taskId)).mergeBranches, [extra])
  const settled = await readTask(settledId)
  assert.deepEqual(settled.mergeBranches, [facts.branch])
  assert.equal(settled.followUps, undefined)
})

test('concurrent merge requests append to one merge worker instead of racing another', async () => {
  const facts = await repoFixture('concurrent-merge')
  const first = 'sl-concurrent-merge-first'
  const second = 'sl-concurrent-merge-second'
  addBranch(facts.repo, first)
  addBranch(facts.repo, second)
  const { ctx, activations, sends } = context(facts.repo, {
    sendMessage: async () => { await new Promise(resolve => setTimeout(resolve, 5)) },
  })
  const dispatch = createDispatchTool(ctx)
  const base = { mode: 'merge', title: 'Merge concurrent', worktreeName: 'merge-concurrent', project: facts.repo, task: 'Merge the requested branches.', land: true }
  const [left, right] = await Promise.all([
    dispatch.execute({ ...base, branches: [first] }, exec('concurrent-left')),
    dispatch.execute({ ...base, branches: [second] }, exec('concurrent-right')),
  ])
  assert.equal(activations.length, 1)
  assert.equal(sends.length, 1)
  assert.equal(left.taskId, right.taskId)
  assert.equal([left.appended, right.appended].filter(Boolean).length, 1)
  const task = await readTask(left.taskId)
  assert.deepEqual([...task.mergeBranches].sort(), [first, second].sort())
  assert.equal(task.followUps.length, 1)
})

test('two aspects dispatched in one turn create two tasks and start two workers', async () => {
  const facts = await repoFixture('concurrent-aspects')
  const { ctx, activations } = context(facts.repo)
  const dispatch = createDispatchTool(ctx)
  const base = { mode: 'report', project: facts.repo }
  const [left, right] = await Promise.all([
    dispatch.execute({ ...base, title: 'Check the first aspect', task: 'Check the first aspect.' }, exec('aspect-left')),
    dispatch.execute({ ...base, title: 'Check the second aspect', task: 'Check the second aspect.' }, exec('aspect-right')),
  ])
  assert.equal(left.delegated, true)
  assert.equal(right.delegated, true)
  assert.notEqual(left.taskId, right.taskId)
  assert.notEqual(left.workerSessionId, right.workerSessionId)
  assert.equal(activations.length, 2)
  assert.deepEqual((await listTasks()).map(task => task.mode), ['report', 'report'])
  assert.equal((await readTask(left.taskId)).mode, 'report')
  assert.equal((await readTask(right.taskId)).mode, 'report')
})

test('a failed append delivery rolls back the added target and follow-up', async () => {
  const facts = await repoFixture('append-failure')
  const extra = 'sl-append-failure-extra'
  addBranch(facts.repo, extra)
  const mergeId = '4444444444444444'
  await createTask({
    id: mergeId,
    title: 'Merge the delivered branch',
    task: 'Merge the delivered branch into main.',
    mode: 'merge',
    land: true,
    mergeBranches: [facts.branch],
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    workerSessionId: 'worker-merge-failure',
    status: 'running',
    createdAt: new Date().toISOString(),
  })
  const { ctx } = context(facts.repo, {
    sendMessage: async () => { throw new Error('worker is gone') },
  })
  await assert.rejects(
    createDispatchTool(ctx).execute({
      mode: 'merge',
      title: 'Merge the extra branch',
      worktreeName: 'merge-append-failure',
      project: facts.repo,
      task: 'Merge the extra branch.',
      land: true,
      branches: [extra],
    }, exec('append-failure-call')),
    /worker is gone/,
  )
  const task = await readTask(mergeId)
  assert.deepEqual(task.mergeBranches, [facts.branch])
  assert.deepEqual(task.followUps ?? [], [])
})

test('mode=merge starts a new worker when the recorded merge task has no live worker Session', async () => {
  const facts = await repoFixture('stale-merge')
  const staleId = '5555555555555555'
  await createTask({
    id: staleId,
    title: 'Merge the delivered branch',
    task: 'Merge the delivered branch into main.',
    mode: 'merge',
    land: true,
    mergeBranches: [facts.branch],
    parentSessionId: 'router',
    projectRoot: facts.repo,
    baseCommit: facts.baseCommit,
    baseBranch: 'main',
    workerSessionId: 'worker-stale',
    status: 'running',
    createdAt: new Date().toISOString(),
  })
  const { ctx, activations, sends } = context(facts.repo, { liveWorker: new Set() })
  const result = await createDispatchTool(ctx).execute({
    mode: 'merge',
    title: 'Merge again',
    worktreeName: 'merge-again',
    project: facts.repo,
    task: 'Merge the delivered branch again.',
    land: true,
    branches: [facts.branch],
  }, exec('stale-merge-call'))
  assert.equal(result.appended, undefined)
  assert.notEqual(result.taskId, staleId)
  assert.equal(activations.length, 1)
  assert.equal(sends.length, 0)
  const stale = await readTask(staleId)
  assert.equal(stale.status, 'running')
  assert.equal(stale.followUps, undefined)
})

test('two dispatch calls issued in one turn start two independent workers', async () => {
  const facts = await repoFixture('parallel-dispatch')
  const { ctx, activations } = context(facts.repo)
  const dispatch = createDispatchTool(ctx)
  const base = { mode: 'change', project: facts.repo, task: 'Do the assigned work.', land: false }
  const [first, second] = await Promise.all([
    dispatch.execute({ ...base, title: 'First parallel task', worktreeName: 'first-parallel-task' }, exec('parallel-one')),
    dispatch.execute({ ...base, title: 'Second parallel task', worktreeName: 'second-parallel-task' }, exec('parallel-two')),
  ])
  assert.notEqual(first.taskId, second.taskId)
  const tasks = await listTasks()
  assert.deepEqual(tasks.map(task => task.id).sort(), [first.taskId, second.taskId].sort())
  assert.equal(activations.length, 2)
  assert.deepEqual(
    activations.map(activation => activation.childId).sort(),
    [first.workerSessionId, second.workerSessionId].sort(),
  )
})

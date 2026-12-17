import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath } from 'node:url'

const tmp = fileURLToPath(new URL('../tmp/', import.meta.url))
await mkdir(tmp, { recursive: true })
const home = await mkdtemp(join(tmp, 'dispatch-stash-'))
const originalHome = process.env.HOME
process.env.HOME = home
after(async () => {
  if (originalHome === undefined) delete process.env.HOME
  else process.env.HOME = originalHome
  await rm(home, { recursive: true, force: true })
})

const { createDispatchTool } = await import('../src/dispatch.js')
const { listTasks, readTask, removeTask } = await import('../src/task-store.js')

beforeEach(async () => {
  for (const task of await listTasks()) await removeTask(task.id)
})

function git(cwd, args) {
  const result = spawnSync('git', ['-c', 'user.name=dsh', '-c', 'user.email=dsh@local', ...args], { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result
}

function status(repo) {
  return git(repo, ['status', '--porcelain', '--untracked-files=all']).stdout.trim()
}

async function repoFixture(name) {
  const repo = join(home, name)
  await mkdir(repo)
  git(repo, ['init', '-b', 'main'])
  await writeFile(join(repo, 'notes.txt'), 'original\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', 'initial'])
  return { repo, baseCommit: git(repo, ['rev-parse', 'HEAD']).stdout.trim() }
}

function context(repo) {
  const activations = []
  const agents = new Map([['router', { id: 'router', session: { id: 'router' } }]])
  const ctx = {
    workingDirectory: { get: () => repo },
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    logger: { warn() {} },
    agents: { get: id => agents.get(id) },
    subagents: {
      resolveMaxDepth: () => 1,
      async startActivation(spec) {
        activations.push(spec)
        agents.set(spec.childId, { id: spec.childId, session: { id: spec.childId }, status: 'running' })
        return { childId: spec.childId }
      },
      async sendMessage() {},
      interrupt() {},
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
  return { ctx, activations }
}

const exec = callId => ({
  agent: { id: 'router', session: { id: 'router' } },
  callId,
  signal: new AbortController().signal,
})

function dispatchArgs(repo, callId) {
  return {
    arguments: {
      mode: 'change',
      project: repo,
      title: `Stash probe ${callId}`,
      worktreeName: `stash-probe-${callId}`,
      task: 'Update notes.txt.',
    },
    exec: exec(callId),
  }
}

test('dispatch stashes uncommitted checkout changes and reports the files', async () => {
  const { repo, baseCommit } = await repoFixture('dirty')
  await writeFile(join(repo, 'notes.txt'), 'changed\n')
  await writeFile(join(repo, 'added.txt'), 'new file\n')

  const { ctx, activations } = context(repo)
  const tool = createDispatchTool(ctx)
  const request = dispatchArgs(repo, 'dirty')
  const result = await tool.execute(request.arguments, request.exec)

  assert.equal(result.delegated, true)
  assert.deepEqual([...result.stashedFiles].sort(), ['added.txt', 'notes.txt'])
  assert.equal(status(repo), '')
  assert.equal(activations.length, 1)

  const stash = git(repo, ['stash', 'list']).stdout
  assert.match(stash, new RegExp(`superagent-lite dispatch ${result.taskId}`))
  const stashedNames = git(repo, ['stash', 'show', '--include-untracked', '--name-only']).stdout.trim().split('\n').sort()
  assert.deepEqual(stashedNames, ['added.txt', 'notes.txt'])

  const task = await readTask(result.taskId)
  assert.equal(task.baseCommit, baseCommit)
  assert.equal(task.failure, undefined)

  const text = tool.output.render({}, result)[0].text
  assert.match(text, /Worker (queued|started) for/)
  assert.match(text, /Stashed uncommitted changes before dispatch: .*notes\.txt/)
  assert.match(text, /Restore them with git stash pop/)
})

test('a clean checkout starts no stash and reports no stashed files', async () => {
  const { repo } = await repoFixture('clean')
  const { ctx, activations } = context(repo)
  const tool = createDispatchTool(ctx)
  const request = dispatchArgs(repo, 'clean')
  const result = await tool.execute(request.arguments, request.exec)

  assert.equal(result.delegated, true)
  assert.equal(result.stashedFiles, undefined)
  assert.equal(activations.length, 1)
  assert.equal(git(repo, ['stash', 'list']).stdout.trim(), '')
  assert.doesNotMatch(tool.output.render({}, result)[0].text, /Stashed uncommitted changes/)
})

test('untracked scratch files under tmp and artifacts under out do not trigger a stash', async () => {
  const { repo } = await repoFixture('scratch-only')
  await mkdir(join(repo, 'tmp'))
  await writeFile(join(repo, 'tmp', 'scratch.txt'), 'scratch\n')
  await mkdir(join(repo, 'out'))
  await writeFile(join(repo, 'out', 'result.txt'), 'artifact\n')

  const { ctx } = context(repo)
  const request = dispatchArgs(repo, 'scratch')
  const result = await createDispatchTool(ctx).execute(request.arguments, request.exec)

  assert.equal(result.delegated, true)
  assert.equal(result.stashedFiles, undefined)
  assert.equal(status(repo), '?? out/result.txt\n?? tmp/scratch.txt')
  assert.equal(git(repo, ['stash', 'list']).stdout.trim(), '')
  await stat(join(repo, 'tmp', 'scratch.txt'))
  await stat(join(repo, 'out', 'result.txt'))
})

test('a tracked file under tmp still triggers the stash', async () => {
  const { repo } = await repoFixture('scratch-tracked')
  await mkdir(join(repo, 'tmp'))
  await writeFile(join(repo, 'tmp', 'scratch.txt'), 'original\n')
  git(repo, ['add', 'tmp/scratch.txt'])
  git(repo, ['commit', '-m', 'track scratch'])
  await writeFile(join(repo, 'tmp', 'scratch.txt'), 'changed\n')

  const { ctx } = context(repo)
  const request = dispatchArgs(repo, 'scratch-tracked')
  const result = await createDispatchTool(ctx).execute(request.arguments, request.exec)

  assert.deepEqual(result.stashedFiles, ['tmp/scratch.txt'])
  assert.equal(status(repo), '')
})

test('dispatch keeps the plugin worktrees in place while stashing other changes', async () => {
  const { repo } = await repoFixture('worktrees')
  await writeFile(join(repo, 'notes.txt'), 'changed\n')
  const worktree = join(repo, '.agents', 'worktrees', 'sl-untracked')
  await mkdir(worktree, { recursive: true })
  await writeFile(join(worktree, '.git'), 'gitdir: /nowhere\n')
  await writeFile(join(worktree, 'file.txt'), 'worktree file\n')

  const { ctx } = context(repo)
  const request = dispatchArgs(repo, 'worktrees')
  const result = await createDispatchTool(ctx).execute(request.arguments, request.exec)

  assert.deepEqual(result.stashedFiles, ['notes.txt'])
  assert.match(status(repo), /^\?\? \.agents\/worktrees\/sl-untracked\/file\.txt$/m)
  await stat(join(worktree, 'file.txt'))
  const stashedNames = git(repo, ['stash', 'show', '--include-untracked', '--name-only']).stdout.trim()
  assert.equal(stashedNames, 'notes.txt')
})

test('parallel dispatches to one project stash the checkout only once', async () => {
  const { repo } = await repoFixture('parallel')
  await writeFile(join(repo, 'notes.txt'), 'changed\n')

  const { ctx, activations } = context(repo)
  const tool = createDispatchTool(ctx)
  const first = dispatchArgs(repo, 'parallel-a')
  const second = dispatchArgs(repo, 'parallel-b')
  const results = await Promise.all([
    tool.execute(first.arguments, first.exec),
    tool.execute(second.arguments, second.exec),
  ])

  assert.equal(activations.length, 2)
  assert.equal(results.filter(result => result.stashedFiles).length, 1)
  assert.equal(status(repo), '')
  assert.equal(git(repo, ['stash', 'list']).stdout.trim().split('\n').length, 1)
})

test('a checkout that cannot be stashed reports the failure instead of dispatching', async () => {
  const { repo } = await repoFixture('locked')
  await writeFile(join(repo, 'notes.txt'), 'changed\n')
  await writeFile(join(repo, '.git', 'index.lock'), '')

  const { ctx, activations } = context(repo)
  const request = dispatchArgs(repo, 'locked')
  await assert.rejects(
    createDispatchTool(ctx).execute(request.arguments, request.exec),
    /Could not stash uncommitted changes in the project checkout before dispatching/,
  )
  assert.equal(activations.length, 0)
  assert.equal(git(repo, ['stash', 'list']).stdout.trim(), '')
})

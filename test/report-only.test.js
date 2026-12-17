import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'

const root = await mkdtemp(join(tmpdir(), 'superagent-lite-report-'))
process.env.HOME = root
after(() => rm(root, { recursive: true, force: true }))

const { apply } = await import('../index.js')
const { createTask, linkWorkerSession, readTask, listTasks } = await import('../src/task-store.js')
const { createDispatchTool } = await import('../src/dispatch.js')

function git(cwd, args) {
  const result = spawnSync('git', ['-c', 'user.name=dsh', '-c', 'user.email=dsh@local', ...args], { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

async function createRepo(name) {
  const repo = join(root, name)
  await mkdir(repo)
  git(repo, ['init', '-b', 'main'])
  await writeFile(join(repo, 'notes.txt'), 'original\n')
  git(repo, ['add', 'notes.txt'])
  git(repo, ['commit', '-m', 'initial'])
  return { repo, baseCommit: git(repo, ['rev-parse', 'HEAD']) }
}

function harness(repo) {
  const listeners = new Map()
  const agents = new Map()
  const delivered = []
  const commands = []
  const worktrees = []
  const activations = []
  const ctx = {
    logger: { warn() {} },
    inject() {},
    effect() { return () => {} },
    on(name, handler) { listeners.set(name, handler) },
    agents: { get: id => agents.get(id), list: () => [] },
    agentPresets: { composedPreset: () => 'superagent-lite-worker' },
    subagents: {
      resolveMaxDepth: () => 1,
      async startActivation(spec) {
        activations.push(spec)
        return { childId: spec.childId }
      },
      async sendMessage(sender, target, content) {
        delivered.push({ sender: sender.id, target, text: content[0].text })
      },
    },
    worktrees: {
      async create() {
        worktrees.push('create')
        throw new Error('A report-only task must not create a worktree')
      },
    },
    subprocess: {
      async resolveExecutable(name) { return name },
      spawn({ argv, cwd, env }) {
        commands.push(argv)
        const [command, ...args] = argv
        const result = spawnSync(command, args, { cwd, env, encoding: 'utf8' })
        return { done: Promise.resolve({ exitCode: result.status }), collected: { stdout: { readFrom: () => ({ text: result.stdout ?? '', lossy: false }) } } }
      },
    },
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    workingDirectory: { get: () => repo, async set() {} },
    systemPrompt: { context: () => () => {} },
    tools: { register() { return () => {} } },
  }
  return { ctx, listeners, agents, delivered, commands, worktrees, activations }
}

async function createWorker(agents, workerSessionId) {
  const registered = new Map()
  let guard
  const worker = {
    id: workerSessionId,
    status: 'running',
    session: { id: workerSessionId, header: { origin: 'subagent', parentSession: 'router' } },
    ctx: {
      systemPrompt: { context: () => () => {} },
      tools: {
        guard(callback) { guard = callback; return () => {} },
        register(tool, options) { registered.set(tool.name, { tool, options }); return () => {} },
      },
    },
  }
  agents.set(worker.id, worker)
  return { worker, registered, guard: args => guard(args) }
}

async function createRunningTask({ id, workerSessionId, repo, baseCommit, mode }) {
  await createTask({
    id,
    title: 'Diagnose the merge worker',
    task: '只做诊断，本轮不改代码。给出结论与证据。',
    parentSessionId: 'router',
    projectRoot: repo,
    baseCommit,
    baseBranch: 'main',
    workerSessionId,
    mode,
    status: 'starting',
    createdAt: new Date().toISOString(),
  })
  await linkWorkerSession(id, workerSessionId)
}

const waitFor = () => new Promise(resolve => setTimeout(resolve, 20))
const writesToRepo = argv => argv.some(argument => ['commit', 'push', 'checkout', 'switch', 'worktree', 'branch'].includes(argument))
const ghCalls = commands => commands.filter(argv => argv[0] === 'gh')

test('a report-only task completes through report_task without a branch, commit, review, or pull request', async () => {
  const { repo, baseCommit } = await createRepo('report-happy')
  const env = harness(repo)
  await apply(env.ctx)
  const taskId = '0123456789abcdef'
  await createRunningTask({ id: taskId, workerSessionId: 'worker-report', repo, baseCommit, mode: 'report' })
  const { worker, registered, guard } = await createWorker(env.agents, 'worker-report')
  await env.listeners.get('agent/created')({ agent: worker })

  assert.equal(guard({ name: 'read' }), undefined)
  assert.equal(guard({ name: 'bash' }), undefined)
  assert.equal(guard({ name: 'pwsh' }), undefined)
  assert.equal(guard({ name: 'knowledge_query' }), undefined)
  assert.equal(guard({ name: 'knowledge_get' }), undefined)
  assert.equal(guard({ name: 'knowledge_write' }), undefined)
  assert.equal(guard({ name: 'skill' }), undefined)
  assert.equal(guard({ name: 'web_search' }), undefined)
  assert.equal(guard({ name: 'web_fetch' }), undefined)
  assert.equal(guard({ name: 'read_page' }), undefined)
  assert.equal(guard({ name: 'x_search' }), undefined)
  assert.equal(guard({ name: 'job_output' }), undefined)
  assert.equal(guard({ name: 'job_list' }), undefined)
  assert.match(guard({ name: 'bash', arguments: { command: 'git push origin main' } }), /Landing is not authorized/)
  assert.match(guard({ name: 'bash', arguments: { command: 'git merge HEAD' } }), /Landing is not authorized/)
  assert.match(guard({ name: 'bash', arguments: { command: 'echo x > notes.txt' } }), /may write only under \.\/tmp or \.\/out/)
  assert.match(guard({ name: 'bash', arguments: { command: 'rm -rf src' } }), /may write only under \.\/tmp or \.\/out/)
  assert.match(guard({ name: 'bash', arguments: { command: "bash -lc 'rm -rf src'" } }), /may write only under \.\/tmp or \.\/out/)
  assert.match(guard({ name: 'bash', arguments: { command: 'cp -t /etc x' } }), /may write only under \.\/tmp or \.\/out/)
  assert.equal(guard({ name: 'bash', arguments: { command: 'echo x > tmp/note.txt' } }), undefined)
  assert.equal(guard({ name: 'bash', arguments: { command: 'echo x > out/result.txt' } }), undefined)
  assert.equal(guard({ name: 'bash', arguments: { command: 'mkdir -p out/nested' } }), undefined)
  assert.equal(guard({ name: 'bash', arguments: { command: 'cp -t out x' } }), undefined)
  assert.match(guard({ name: 'bash', arguments: { command: 'echo x > out/../notes.txt' } }), /may write only under \.\/tmp or \.\/out/)
  assert.equal(guard({ name: 'bash', arguments: { command: 'git status' } }), undefined)
  for (const command of [
    'git branch', 'git branch -r', 'git branch -vv', 'git branch -l', 'git branch --sort refname',
    'git tag', 'git tag -n5', 'git tag -v v1.0.0', 'git tag --verify v1.0.0', 'git remote',
  ]) {
    assert.equal(guard({ name: 'bash', arguments: { command } }), undefined, command)
  }
  assert.match(guard({ name: 'write' }), /Report-only tasks/)
  assert.match(guard({ name: 'edit' }), /Report-only tasks/)
  assert.equal(guard({ name: 'write', arguments: { file_path: join(repo, 'tmp', 'scratch.txt') } }), undefined)
  assert.equal(guard({ name: 'edit', arguments: { file_path: join(repo, 'tmp', 'nested', 'x.js') } }), undefined)
  assert.equal(guard({ name: 'write', arguments: { file_path: join(repo, 'out', 'result.txt') } }), undefined)
  assert.equal(guard({ name: 'edit', arguments: { file_path: join(repo, 'out', 'nested', 'x.js') } }), undefined)
  assert.match(guard({ name: 'write', arguments: { file_path: join(repo, 'notes.txt') } }), /Report-only tasks/)
  assert.match(guard({ name: 'write', arguments: { file_path: join(repo, 'tmp', '..', 'notes.txt') } }), /Report-only tasks/)
  assert.match(guard({ name: 'write', arguments: { file_path: join(repo, 'out', '..', 'notes.txt') } }), /Report-only tasks/)
  assert.match(guard({ name: 'apply_patch' }), /Report-only tasks/)
  assert.match(guard({ name: 'create_worktree' }), /Report-only tasks/)
  // DSH 0.3.0 registers a tool without a per-step condition, so a mode that
  // must not offer a tool never registers it.
  assert.equal(registered.has('create_worktree'), false)
  assert.equal(registered.has('review_worker_commit'), false)
  assert.equal(registered.get('report_task').options.when(), true)
  assert.equal(registered.get('knowledge_write').options.when(), true)

  const signal = new AbortController().signal
  const knowledge = registered.get('knowledge_write').tool
  const { createKnowledgeQueryTool } = await import('../src/memory.js')
  const query = createKnowledgeQueryTool(env.ctx)
  assert.match(
    await knowledge.execute(
      { action: 'add', scope: 'project', text: 'Merge commands only run from an awaiting-merge task.' },
      { agent: worker, signal },
    ),
    /Stored project knowledge entry/,
  )
  assert.match(
    await query.execute({ query: 'awaiting-merge' }, { agent: worker, signal }),
    /#project:1 Merge commands only run from an awaiting-merge task\./,
  )
  assert.match(
    await knowledge.execute(
      { action: 'update', scope: 'project', id: 'project:1', text: 'Merge commands require an awaiting-merge task.' },
      { agent: worker, signal },
    ),
    /Updated project knowledge entry/,
  )
  assert.match(
    await query.execute({ query: 'require' }, { agent: worker, signal }),
    /#project:1 Merge commands require an awaiting-merge task\./,
  )
  assert.match(
    await knowledge.execute({ action: 'delete', scope: 'project', id: 'project:1' }, { agent: worker, signal }),
    /Deleted project knowledge entry/,
  )
  assert.match(await query.execute({ query: 'awaiting-merge' }, { agent: worker, signal }), /No matching/)

  const conclusion = '结论：合并命令只认 awaiting-merge；证据：src/merge.js 的 status 门禁。'
  await registered.get('report_task').tool.execute({ report: conclusion }, { agent: worker, signal })

  assert.deepEqual(env.delivered, [{
    sender: 'worker-report',
    target: 'router',
    text: `Report-only task ${taskId} (no branch, commit, review, or pull request):\n${conclusion}`,
  }])
  const task = await readTask(taskId)
  assert.equal(task.status, 'completed')
  assert.equal(task.worktree, undefined)
  assert.equal(task.review, undefined)
  assert.equal(task.prUrl, undefined)
  assert.equal(git(repo, ['rev-parse', 'HEAD']), baseCommit)
  assert.equal(git(repo, ['status', '--porcelain', '--untracked-files=all']), '')
  assert.equal(git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']), 'main')
  assert.equal(env.worktrees.length, 0)
  assert.ok(env.commands.every(argv => !writesToRepo(argv)))
  assert.deepEqual(ghCalls(env.commands), [])
  assert.match(guard({ name: 'read' }), /frozen/)

  env.listeners.get('subagent/end')({ id: 'worker-report', parentSessionId: 'router', stopReason: 'completed' })
  await waitFor()
  assert.equal((await readTask(taskId)).status, 'completed')
  assert.deepEqual(ghCalls(env.commands), [])
})

test('a follow-up queued before report_task reopens the frozen report worker', async () => {
  const { repo, baseCommit } = await createRepo('report-reopen-race')
  const env = harness(repo)
  await apply(env.ctx)
  const taskId = '0123456789abcde2'
  await createRunningTask({ id: taskId, workerSessionId: 'worker-reopen', repo, baseCommit, mode: 'report' })
  const { worker, registered, guard } = await createWorker(env.agents, 'worker-reopen')
  await env.listeners.get('agent/created')({ agent: worker })

  // The follow-up reaches the running worker, then its current step delivers
  // the report and freezes the worker before the follow-up starts its step.
  const { createContinueTool } = await import('../src/continue.js')
  await createContinueTool(env.ctx).execute(
    { taskId, task: 'Add a section' },
    { agent: { id: 'router', session: { id: 'router' } }, signal: new AbortController().signal },
  )
  await registered.get('report_task').tool.execute(
    { report: 'First report.' },
    { agent: worker, signal: new AbortController().signal },
  )
  assert.equal((await readTask(taskId)).status, 'completed')
  assert.match(guard({ name: 'read' }), /frozen/)
  // The Host resolves this step's tools before `agent/pre-step`: the frozen
  // worker is still admitted so the follow-up step can report once thawed,
  // while the guard keeps every call denied until then.
  assert.equal(registered.get('report_task').options.when(), true)
  assert.equal(registered.has('message_router'), false, 'report-only workers finish with report_task')
  assert.match(guard({ name: 'report_task' }), /frozen/)

  // The queued follow-up opens the next step: the delivered report task is
  // reopened and the worker is thawed before that step's tools execute.
  await env.listeners.get('agent/pre-step')(
    { agent: worker, messages: [{ source: { kind: 'agent-message' } }] },
    async () => ({ kind: 'enter', messages: [] }),
  )
  assert.equal((await readTask(taskId)).status, 'running')
  assert.equal(guard({ name: 'read' }), undefined)
  assert.equal(guard({ name: 'bash' }), undefined)
  assert.equal(guard({ name: 'report_task' }), undefined)
  assert.equal(registered.get('report_task').options.when(), true)

  await registered.get('report_task').tool.execute(
    { report: 'Updated report.' },
    { agent: worker, signal: new AbortController().signal },
  )
  const task = await readTask(taskId)
  assert.equal(task.status, 'completed')
  assert.equal(task.report.message, 'Updated report.')
  assert.match(guard({ name: 'read' }), /frozen/)
})

test('continue_worker reopens a delivered report task whose worker already stopped', async () => {
  const { repo, baseCommit } = await createRepo('report-reopen-ended')
  const env = harness(repo)
  await apply(env.ctx)
  const taskId = '0123456789abcde3'
  await createRunningTask({ id: taskId, workerSessionId: 'worker-reopen-ended', repo, baseCommit, mode: 'report' })
  const { worker, registered, guard } = await createWorker(env.agents, 'worker-reopen-ended')
  await env.listeners.get('agent/created')({ agent: worker })
  await registered.get('report_task').tool.execute(
    { report: 'First report.' },
    { agent: worker, signal: new AbortController().signal },
  )
  worker.status = 'idle'
  env.listeners.get('subagent/end')({ id: worker.id, parentSessionId: 'router', stopReason: 'completed' })
  await waitFor()
  assert.equal((await readTask(taskId)).status, 'completed')
  assert.match(guard({ name: 'read' }), /frozen/)
  // The resumed step is resolved before the pre-step that promotes it, so the
  // report tool must be admitted even while the worker is still frozen.
  assert.equal(registered.get('report_task').options.when(), true)
  assert.match(guard({ name: 'report_task' }), /frozen/)

  const { createContinueTool } = await import('../src/continue.js')
  const result = await createContinueTool(env.ctx).execute(
    { taskId, task: 'Add a section' },
    { agent: { id: 'router', session: { id: 'router' } }, signal: new AbortController().signal },
  )
  assert.match(result, /Follow-up delivered/)
  assert.equal((await readTask(taskId)).status, 'resuming')
  assert.equal(guard({ name: 'read' }), undefined)

  await env.listeners.get('agent/pre-step')(
    { agent: worker, messages: [{ source: { kind: 'agent-message' } }] },
    async () => ({ kind: 'enter', messages: [] }),
  )
  assert.equal((await readTask(taskId)).status, 'running')
  assert.equal(guard({ name: 'report_task' }), undefined)
  assert.equal(registered.get('report_task').options.when(), true)
  await registered.get('report_task').tool.execute(
    { report: 'Updated report.' },
    { agent: worker, signal: new AbortController().signal },
  )
  assert.equal((await readTask(taskId)).status, 'completed')
})

test('a report-only task may write scratch files under ./tmp', async () => {
  const { repo, baseCommit } = await createRepo('report-scratch')
  const env = harness(repo)
  await apply(env.ctx)
  const taskId = '0123456789abcdf0'
  await createRunningTask({ id: taskId, workerSessionId: 'worker-scratch', repo, baseCommit, mode: 'report' })
  const { worker, registered } = await createWorker(env.agents, 'worker-scratch')
  await env.listeners.get('agent/created')({ agent: worker })

  await mkdir(join(repo, 'tmp'), { recursive: true })
  await writeFile(join(repo, 'tmp', 'scratch.txt'), 'evidence\n')
  const result = await registered.get('report_task').tool.execute(
    { report: '结论：只写 ./tmp。' },
    { agent: worker, signal: new AbortController().signal },
  )
  assert.match(result, /Report delivered/)
  assert.equal((await readTask(taskId)).status, 'completed')
  assert.equal(git(repo, ['rev-parse', 'HEAD']), baseCommit)
  assert.equal(git(repo, ['status', '--porcelain', '--untracked-files=all']), '?? tmp/scratch.txt')
})

test('a report-only task may write artifacts under ./out', async () => {
  const { repo, baseCommit } = await createRepo('report-out')
  const env = harness(repo)
  await apply(env.ctx)
  const taskId = '0123456789abcdf1'
  await createRunningTask({ id: taskId, workerSessionId: 'worker-out', repo, baseCommit, mode: 'report' })
  const { worker, registered } = await createWorker(env.agents, 'worker-out')
  await env.listeners.get('agent/created')({ agent: worker })

  await mkdir(join(repo, 'out'), { recursive: true })
  await writeFile(join(repo, 'out', 'result.txt'), 'artifact\n')
  const result = await registered.get('report_task').tool.execute(
    { report: '结论：产物放在 ./out。' },
    { agent: worker, signal: new AbortController().signal },
  )
  assert.match(result, /Report delivered/)
  assert.equal((await readTask(taskId)).status, 'completed')
  assert.equal(git(repo, ['rev-parse', 'HEAD']), baseCommit)
  assert.equal(git(repo, ['status', '--porcelain', '--untracked-files=all']), '?? out/result.txt')
})

test('report out artifacts do not block the next dispatch', async () => {
  const { repo } = await createRepo('report-out-dispatch')
  const env = harness(repo)
  await apply(env.ctx)
  await mkdir(join(repo, 'out'), { recursive: true })
  await writeFile(join(repo, 'out', 'result.txt'), 'artifact\n')

  const dispatch = createDispatchTool(env.ctx)
  const result = await dispatch.execute(
    { mode: 'change', project: repo, worktreeName: 'after-report-out', title: 'Next change', task: 'Change notes.' },
    { agent: { id: 'router', session: { id: 'router' } }, callId: 'out-call', signal: new AbortController().signal },
  )
  assert.equal(result.delegated, true)
  assert.equal(result.stashedFiles, undefined)
  assert.equal(await readFile(join(repo, 'out', 'result.txt'), 'utf8'), 'artifact\n')
  assert.equal((await stat(join(repo, 'out', 'result.txt'))).isFile(), true)
})

test('report tmp scratch does not block the next dispatch', async () => {
  const { repo } = await createRepo('report-scratch-dispatch')
  const env = harness(repo)
  await apply(env.ctx)
  await mkdir(join(repo, 'tmp'), { recursive: true })
  await writeFile(join(repo, 'tmp', 'scratch.txt'), 'evidence\n')

  const dispatch = createDispatchTool(env.ctx)
  const result = await dispatch.execute(
    { mode: 'change', project: repo, worktreeName: 'after-report', title: 'Next change', task: 'Change notes.' },
    { agent: { id: 'router', session: { id: 'router' } }, callId: 'scratch-call', signal: new AbortController().signal },
  )
  assert.equal(result.delegated, true)
  assert.equal((await readTask(result.taskId)).baseCommit.length, 40)
})

test('a report-only task completes after another task advances the base branch', async () => {
  const { repo, baseCommit } = await createRepo('report-advanced')
  const env = harness(repo)
  await apply(env.ctx)
  const taskId = 'fedcba9876543212'
  await createRunningTask({ id: taskId, workerSessionId: 'worker-advanced', repo, baseCommit, mode: 'report' })
  const { worker, registered } = await createWorker(env.agents, 'worker-advanced')
  await env.listeners.get('agent/created')({ agent: worker })

  git(repo, ['checkout', '-b', 'sl-other-task'])
  await writeFile(join(repo, 'other.txt'), 'landed\n')
  git(repo, ['add', 'other.txt'])
  git(repo, ['commit', '-m', 'another task changes the project'])
  git(repo, ['checkout', 'main'])
  git(repo, ['merge', '--no-ff', '-m', "Merge branch 'sl-other-task'", 'sl-other-task'])
  const advanced = git(repo, ['rev-parse', 'HEAD'])
  assert.notEqual(advanced, baseCommit)
  assert.equal(git(repo, ['merge-base', '--is-ancestor', baseCommit, advanced]), '')

  const conclusion = '结论：基线在检查期间被另一任务推进，仍可交付报告。'
  const result = await registered.get('report_task').tool.execute(
    { report: conclusion },
    { agent: worker, signal: new AbortController().signal },
  )
  assert.match(result, /Report delivered/)
  assert.deepEqual(env.delivered, [{
    sender: 'worker-advanced',
    target: 'router',
    text: `Report-only task ${taskId} (no branch, commit, review, or pull request):\n${conclusion}`,
  }])
  const task = await readTask(taskId)
  assert.equal(task.status, 'completed')
  assert.equal(task.review, undefined)
  assert.equal(task.prUrl, undefined)
  assert.equal(git(repo, ['rev-parse', 'HEAD']), advanced)
})

test('a report-only task cannot report after its base history is rewritten', async () => {
  const { repo, baseCommit } = await createRepo('report-rewrite')
  const env = harness(repo)
  await apply(env.ctx)
  const taskId = 'fedcba9876543210'
  await createRunningTask({ id: taskId, workerSessionId: 'worker-rewrite', repo, baseCommit, mode: 'report' })
  const { worker, registered } = await createWorker(env.agents, 'worker-rewrite')
  await env.listeners.get('agent/created')({ agent: worker })

  await writeFile(join(repo, 'notes.txt'), 'rewritten\n')
  git(repo, ['commit', '-a', '--amend', '-m', 'a report task must not rewrite HEAD'])
  assert.notEqual(git(repo, ['rev-parse', 'HEAD']), baseCommit)
  await assert.rejects(
    registered.get('report_task').tool.execute({ report: '结论' }, { agent: worker, signal: new AbortController().signal }),
    /must not rewrite HEAD or switch to unrelated history/,
  )

  env.listeners.get('subagent/end')({ id: 'worker-rewrite', parentSessionId: 'router', stopReason: 'completed' })
  await waitFor()
  const task = await readTask(taskId)
  assert.equal(task.status, 'failed')
  assert.notEqual(task.status, 'review-required')
  assert.equal(task.review, undefined)
  assert.equal(task.prUrl, undefined)
  assert.deepEqual(ghCalls(env.commands), [])
})

test('a report-only task cannot report after changing the project checkout', async () => {
  const { repo, baseCommit } = await createRepo('report-dirty')
  const env = harness(repo)
  await apply(env.ctx)
  const taskId = 'fedcba9876543211'
  await createRunningTask({ id: taskId, workerSessionId: 'worker-dirty', repo, baseCommit, mode: 'report' })
  const { worker, registered } = await createWorker(env.agents, 'worker-dirty')
  await env.listeners.get('agent/created')({ agent: worker })

  await writeFile(join(repo, 'notes.txt'), 'changed\n')
  await assert.rejects(
    registered.get('report_task').tool.execute({ report: '结论' }, { agent: worker, signal: new AbortController().signal }),
    /must leave the project checkout unchanged/,
  )

  env.listeners.get('subagent/end')({ id: 'worker-dirty', parentSessionId: 'router', stopReason: 'completed' })
  await waitFor()
  const task = await readTask(taskId)
  assert.equal(task.status, 'failed')
  assert.equal(task.review, undefined)
  assert.deepEqual(ghCalls(env.commands), [])
})

test('the host never delivers a report-only task, even with a reviewed worktree', async () => {
  const { repo, baseCommit } = await createRepo('report-forged')
  const env = harness(repo)
  await apply(env.ctx)
  const taskId = '0011223344556677'
  await createRunningTask({ id: taskId, workerSessionId: 'worker-forged', repo, baseCommit, mode: 'report' })
  const { updateTask } = await import('../src/task-store.js')
  await updateTask(taskId, {
    status: 'running',
    worktree: { path: repo, branch: `sl-${taskId}` },
    review: { head: baseCommit, reviewerSessionId: 'reviewer', approved: true },
  })

  env.listeners.get('subagent/end')({ id: 'worker-forged', parentSessionId: 'router', stopReason: 'completed' })
  await waitFor()
  const task = await readTask(taskId)
  assert.equal(task.status, 'failed')
  assert.notEqual(task.status, 'review-required')
  assert.deepEqual(env.commands, [])
  assert.deepEqual(ghCalls(env.commands), [])
})

test('a change task cannot report and still has to create its worktree first', async () => {
  const { repo, baseCommit } = await createRepo('change-task')
  const env = harness(repo)
  await apply(env.ctx)
  const taskId = '8899aabbccddeeff'
  await createRunningTask({ id: taskId, workerSessionId: 'worker-change', repo, baseCommit, mode: 'change' })
  const { worker, registered, guard } = await createWorker(env.agents, 'worker-change')
  await env.listeners.get('agent/created')({ agent: worker })

  assert.match(guard({ name: 'read' }), /worktree/)
  assert.equal(guard({ name: 'create_worktree' }), undefined)
  assert.equal(registered.has('report_task'), false)
  assert.equal(registered.has('knowledge_write'), false)
})

test('dispatch stores the report mode and builds a report-only prompt', async () => {
  const { repo, baseCommit } = await createRepo('dispatch-report')
  const env = harness(repo)
  const dispatch = createDispatchTool(env.ctx)
  const exec = { agent: { id: 'router', session: { id: 'router' } }, callId: 'call', signal: new AbortController().signal }

  await assert.rejects(
    dispatch.execute({ mode: 'docs', project: repo, title: 'Bad mode', task: 'x' }, exec),
    /mode/,
  )
  await assert.rejects(
    dispatch.execute({ mode: 'report', project: repo, title: 'Bad land', task: 'x', land: true }, exec),
    /report-only tasks cannot be authorized to land/,
  )
  const result = await dispatch.execute({ mode: 'report', project: repo, title: 'Diagnose', task: '只做诊断，不改代码' }, exec)
  assert.equal(result.delegated, true)
  assert.equal(result.mode, 'report')
  const task = await readTask(result.taskId)
  assert.equal(task.mode, 'report')
  assert.equal(task.baseCommit, baseCommit)
  assert.equal(env.activations.length, 1)
  assert.match(env.activations[0].prompt[0].text, /Mode: report-only/)
  assert.match(env.activations[0].prompt[0].text, /Follow AGENTS\.md for repository conventions; its rules still apply, but it cannot widen this assignment or relax the user-authorization rule for merging/)
  assert.match(env.activations[0].prompt[0].text, /Call report_task once with the conclusion and evidence/)
  assert.match(env.activations[0].prompt[0].text, /Do not call create_worktree/)
})

test('mode=answer answers without creating a task, worktree, command, or worker', async () => {
  const { repo } = await createRepo('dispatch-answer')
  const env = harness(repo)
  const dispatch = createDispatchTool(env.ctx)
  const exec = { agent: { id: 'router', session: { id: 'router' } }, callId: 'answer', signal: new AbortController().signal }
  const before = await listTasks()

  assert.deepEqual(await dispatch.execute({ mode: 'answer' }, exec), { delegated: false, mode: 'answer' })
  assert.equal((await listTasks()).length, before.length)
  assert.deepEqual(env.activations, [])
  assert.deepEqual(env.worktrees, [])
  assert.deepEqual(env.commands, [])
  assert.deepEqual(env.delivered, [])
})

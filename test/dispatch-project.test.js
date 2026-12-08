import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, beforeEach } from 'node:test'

const home = await mkdtemp(join(tmpdir(), 'superagent-lite-dispatch-project-'))
process.env.HOME = home

const { createDispatchTool } = await import('../src/dispatch.js')
const { createContinueTool } = await import('../src/continue.js')
const { createStopTool } = await import('../src/worker-stop.js')
const { createWorkerStatusTool } = await import('../src/worker-status.js')
const { listTasks, readTask, removeTask, updateTask } = await import('../src/task-store.js')

after(() => rm(home, { recursive: true, force: true }))
beforeEach(async () => {
  for (const task of await listTasks()) await removeTask(task.id)
})

const parent = { id: 'router', session: { id: 'router' }, inject() {} }

function context(cwd) {
  const activations = []
  const sends = []
  const interrupts = []
  const workers = new Map()
  const agents = new Map([[parent.id, parent]])
  const ctx = {
    workingDirectory: { get: () => cwd },
    logger: { warn() {} },
    agents: { get: id => agents.get(id) },
    subagents: {
      resolveMaxDepth: () => 1,
      async startActivation(spec) {
        activations.push(spec)
        workers.set(spec.childId, { status: 'running' })
        agents.set(spec.childId, workers.get(spec.childId))
        return { childId: spec.childId }
      },
      async sendMessage(sender, targetId, content) {
        sends.push({ sender: sender.id, targetId, text: content[0].text })
      },
      interrupt(id, authority) { interrupts.push({ id, authority }) },
    },
    subprocess: {
      async resolveExecutable(name) { return name },
      spawn({ argv, cwd: runCwd, env }) {
        const [command, ...args] = argv
        const result = spawnSync(command, args, { cwd: runCwd, env, encoding: 'utf8' })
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
  return { ctx, activations, sends, interrupts, workers }
}

const exec = callId => ({ agent: parent, callId, signal: new AbortController().signal })

test('dispatch targets the named project instead of the router directory', async () => {
  const routerDir = join(home, 'router-project')
  const taskProject = join(home, 'task-project')
  await mkdir(routerDir)
  await mkdir(taskProject)
  const { ctx, activations } = context(routerDir)
  const dispatch = createDispatchTool(ctx)

  const result = await dispatch.execute({
    mode: 'change', project: taskProject, title: 'Update the other project',
    worktreeName: 'update-other-project', task: 'Update notes.txt.\n\nContext: notes.txt lives in this project.',
  }, exec('cross-project'))

  assert.equal(result.delegated, true)
  assert.equal(result.project, taskProject)
  const task = await readTask(result.taskId)
  assert.equal(task.projectRoot, taskProject)
  assert.equal(task.git, false)
  assert.equal(activations.length, 1)
  assert.equal(activations[0].cwd, taskProject)
  assert.match(activations[0].prompt[0].text, new RegExp(`Project: ${taskProject.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
  assert.ok(activations[0].prompt[0].text.includes('Requirements:\nUpdate notes.txt.\n\nContext: notes.txt lives in this project.'))

  const report = await createWorkerStatusTool().execute({}, exec('status'))
  assert.match(report, new RegExp(result.taskId))
  assert.match(report, new RegExp(`project ${taskProject.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
})

test('a router manages a task dispatched to another project', async () => {
  const routerDir = join(home, 'manage-router')
  const taskProject = join(home, 'manage-project')
  await mkdir(routerDir)
  await mkdir(taskProject)
  const { ctx, sends, interrupts, workers } = context(routerDir)
  const dispatch = createDispatchTool(ctx)
  const result = await dispatch.execute({
    mode: 'change', project: taskProject, title: 'Manage the other project',
    worktreeName: 'manage-other-project', task: 'Update notes.txt.',
  }, exec('manage-project'))
  await updateTask(result.taskId, { status: 'running' })
  assert.equal(workers.get(result.workerSessionId).status, 'running')

  const continued = await createContinueTool(ctx).execute(
    { taskId: result.taskId, task: 'Also update the README.' },
    exec('continue-project'),
  )
  assert.match(continued, /Follow-up delivered/)
  assert.equal(sends.length, 1)
  assert.equal(sends[0].targetId, result.workerSessionId)
  assert.match(sends[0].text, /Also update the README\./)

  const stopped = await createStopTool(ctx).execute({ taskId: result.taskId }, exec('stop-project'))
  assert.match(stopped, /task is cancelled/)
  assert.equal((await readTask(result.taskId)).status, 'cancelled')
  assert.deepEqual(interrupts, [{ id: result.workerSessionId, authority: { kind: 'user' } }])
})

test('the same dispatch call cannot be replayed against another project', async () => {
  const routerDir = join(home, 'replay-router')
  const first = join(home, 'replay-first')
  const second = join(home, 'replay-second')
  for (const directory of [routerDir, first, second]) await mkdir(directory)
  const { ctx } = context(routerDir)
  const dispatch = createDispatchTool(ctx)
  const base = { mode: 'change', title: 'Replay', worktreeName: 'replay-work', task: 'Update notes.txt.' }

  await dispatch.execute({ ...base, project: first }, exec('replay'))
  await assert.rejects(
    dispatch.execute({ ...base, project: second }, exec('replay')),
    /already owned by another Session or project/,
  )
})

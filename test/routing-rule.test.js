import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { createContinueTool } from '../src/continue.js'
import { createDispatchTool } from '../src/dispatch.js'
import { createWorkerStatusTool } from '../src/worker-status.js'
import { createStopTool } from '../src/worker-stop.js'

const dispatch = createDispatchTool({})
const followUp = createContinueTool({})
const status = createWorkerStatusTool()
const stop = createStopTool({})

test('both routing tools keep a different business goal out of continue_worker', () => {
  for (const description of [dispatch.description, followUp.description]) {
    assert.match(description, /same deliverable and goal/)
    assert.match(description, /just adds to or corrects it/)
    assert.match(description, /different business goal/)
    assert.match(description, /looks related/)
  }
})

test('the router persona states the new-work rule with both examples', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /same deliverable and goal/)
  assert.match(persona, /a different business goal is new work even if it looks related/)
  assert.match(persona, /another prompt-wording change continues that task/)
  assert.match(persona, /changing how dispatch messages are shaped is a new task/)
})

test('dispatch_worker sends overlapping work to its own worker instead of folding it in', () => {
  assert.match(dispatch.description, /files a running worker is changing/)
  assert.match(dispatch.description, /worktrees keep the edits separate/)
})

test('dispatch_worker corrects the request into fluent, logical sentences without adding to it', () => {
  assert.match(dispatch.description, /correct grammar, wording, and illogical phrasing into fluent, logical sentences/)
  assert.match(dispatch.description, /keep the intent and information intact/)
  assert.match(dispatch.description, /do not distort or embellish it/)
  assert.match(dispatch.description, /do not add features, requirements, a plan, or acceptance criteria the user did not mention/)
  assert.match(dispatch.parameters.properties.task.description, /in fluent, logical sentences/)
  assert.match(dispatch.parameters.properties.task.description, /without changing the intent/)
  assert.match(dispatch.parameters.properties.task.description, /do not add features, requirements, or a plan the user did not mention/)
})

test('dispatch_worker makes report, change, merge, and remove first-class modes', () => {
  assert.deepEqual(dispatch.parameters.properties.mode.enum, ['change', 'report', 'merge', 'remove'])
  assert.deepEqual(dispatch.parameters.required, ['mode'])
  assert.match(dispatch.description, /mode=change when the request needs project files changed/)
  assert.match(dispatch.description, /mode=report for a query or investigation/)
  assert.match(dispatch.description, /search the web and read pages/)
  assert.match(dispatch.parameters.properties.mode.description, /report: a worker handles a query or investigation and verifies read-only, including web lookup/)
  assert.match(dispatch.description, /mode=merge when the user explicitly authorizes merging delivered worker branches/)
  assert.match(dispatch.description, /when a merge worker is already running for this project, dispatch appends the request to it instead of starting a second merge worker/)
  assert.match(dispatch.description, /Merge requests are new work/)
  assert.match(dispatch.description, /mode=remove only when the user explicitly asks to delete worker branches or worktrees/)
  assert.match(dispatch.description, /refuses the base branch, a running task, a branch this plugin did not create, and a worktree with uncommitted changes/)
  assert.match(dispatch.parameters.properties.mode.description, /remove: delete worker branches and their worktrees immediately, without a worker or task/)
  assert.match(dispatch.parameters.properties.branches.description, /mode=merge or mode=remove/)
  assert.equal(dispatch.parameters.properties.delegate, undefined)
  assert.equal(dispatch.parameters.properties.reason, undefined)
  assert.doesNotMatch(dispatch.description, /mode=answer/)
})

test('dispatch_worker splits different tasks, including queries, into separate workers', () => {
  assert.match(dispatch.description, /Split different tasks across different workers/)
  assert.match(dispatch.description, /every task, including a query or investigation, gets its own dispatch_worker call and its own worker/)
  assert.match(dispatch.description, /never answer a task inline/)
  assert.match(dispatch.description, /never fold a query or another task into a worker's task/)
})

test('the router persona names all four modes, splits tasks, and defaults merges to a new worker', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /Set dispatch_worker mode by need: report/)
  assert.match(persona, /report for a query or investigation, including one you could answer from memory or the conversation/)
  assert.match(persona, /whenever the answer needs read-only repository inspection or commands/)
  assert.match(persona, /or a read-only web lookup/)
  assert.match(persona, /report workers may search the web and read pages/)
  assert.match(persona, /change when project files must change/)
  assert.match(persona, /merge when the user explicitly authorizes merging delivered worker branches/)
  assert.match(persona, /A merge request defaults to a newly dispatched merge worker/)
  assert.match(persona, /when a merge worker is already running for this project, dispatch_worker appends the request to it instead of starting a second one/)
  assert.match(persona, /Never continue the task that owns a branch in order to merge it/)
  assert.match(persona, /continue_worker land=true authorizes only pushing or a pull request, not merging/)
  assert.match(persona, /remove when the user explicitly asks to delete worker branches or worktrees/)
  assert.match(persona, /A remove request is its own routing call/)
  assert.match(persona, /Split different tasks across different workers: give each task its own dispatch_worker call and its own worker/)
  assert.match(persona, /never answer a task inline and never fold a query or another task into a worker's task/)
  assert.doesNotMatch(persona, /mode=answer/)
})

test('worker_status names every router-visible task state and one optional task', () => {
  assert.equal(status.name, 'worker_status')
  assert.match(status.description, /queued, running, delivered, cancelled, and failed/)
  assert.match(status.description, /pass taskId to inspect one task/)
  assert.match(status.description, /status question instead of dispatching/)
  assert.match(status.description, /background worker-status notices/)
  assert.deepEqual(Object.keys(status.parameters.properties), ['taskId'])
  assert.equal(status.parameters.required, undefined)
  assert.match(status.parameters.properties.taskId.description, /16-character task ID/)
})

test('the router persona routes status questions to worker_status and treats notices as background', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /or worker_status when the input only asks about worker or task state/)
  assert.match(persona, /Call worker_status when the input asks whether a task is queued, running, delivered, or cancelled/)
  assert.match(persona, /A task stopped from the panel or a queued worker that starts arrives as a background worker-status notice, not a new request/)
})

test('the router persona groups stop_worker with continue_worker as the worker management tools', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /continue_worker or stop_worker to manage an already dispatched worker/)
  assert.match(persona, /continue_worker and stop_worker are the management tools for an existing worker/)
  assert.match(persona, /stop_worker directly ends its current execution and the panel then counts the task as failed/)
  assert.equal(stop.name, 'stop_worker')
  assert.match(stop.description, /This input's routing decision|It is this input's routing decision/)
  assert.match(stop.description, /directly ends the worker's current execution/)
})

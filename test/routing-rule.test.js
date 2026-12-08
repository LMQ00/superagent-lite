import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { createContinueTool } from '../src/continue.js'
import { createDispatchTool } from '../src/dispatch.js'
import { createWorkerStatusTool } from '../src/worker-status.js'
import { createBranchStatusTool } from '../src/branch-status.js'
import { createRemoveTool } from '../src/remove-tool.js'
import { createStopTool } from '../src/worker-stop.js'

const dispatch = createDispatchTool({})
const followUp = createContinueTool({})
const status = createWorkerStatusTool()
const branch = createBranchStatusTool({})
const remove = createRemoveTool({})
const stop = createStopTool({})

test('both routing tools keep a different business goal out of continue_worker', () => {
  for (const description of [dispatch.description, followUp.description]) {
    assert.match(description, /same deliverable and goal/)
    assert.match(description, /overlaps with/)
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

test('management tools scope the decision to their task, not the whole input', () => {
  for (const description of [followUp.description, stop.description]) {
    assert.match(description, /It is this task's routing decision/)
    assert.match(description, /do not also dispatch/)
    assert.match(description, /the same (work|task)/)
  }
  assert.doesNotMatch(followUp.description, /It is this input's routing decision/)
  assert.doesNotMatch(stop.description, /It is this input's routing decision/)
})

test('dispatch_worker sends overlapping work to its own worker instead of folding it in', () => {
  assert.match(dispatch.description, /files a running worker is changing/)
  assert.match(dispatch.description, /worktrees keep the edits separate/)
})

test('dispatch_worker keeps the original request verbatim and adds the context a worker needs', () => {
  assert.match(dispatch.description, /Copy the user's original request into the task verbatim/)
  assert.match(dispatch.description, /do not correct, rewrite, summarize, or omit anything/)
  assert.match(dispatch.description, /add only the context a worker without this conversation needs to understand it/)
  assert.match(dispatch.description, /what the request refers to, which part of the input this task owns, and decisions already made/)
  assert.match(dispatch.description, /combine both into one self-contained task prompt/)
  assert.match(dispatch.description, /Do not add features, requirements, a plan, or acceptance criteria the user did not state/)
  assert.doesNotMatch(dispatch.description, /correct grammar, wording, and illogical phrasing into fluent, logical sentences/)
  assert.match(dispatch.parameters.properties.task.description, /one self-contained prompt for the worker/)
  assert.match(dispatch.parameters.properties.task.description, /copied verbatim/)
  assert.match(dispatch.parameters.properties.task.description, /Do not add features, requirements, or a plan the user did not state/)
})

test('dispatch_worker makes answer, report, change, and merge first-class modes', () => {
  assert.deepEqual(dispatch.parameters.properties.mode.enum, ['change', 'report', 'answer', 'merge'])
  assert.deepEqual(dispatch.parameters.required, ['mode'])
  assert.match(dispatch.description, /mode=change only when the request needs project files changed or code delivered/)
  assert.match(dispatch.description, /mode=report for every other task that needs a worker without changing project files/)
  assert.match(dispatch.description, /a query, an investigation, a compile, a build, or any task that running commands can complete or answer/)
  assert.match(dispatch.description, /search the web, read pages, and write scratch files under \.\/tmp/)
  assert.match(dispatch.parameters.properties.mode.description, /report: any other task that needs a worker without changing project files—a query, investigation, compile, build, or command run—checked read-only, with scratch files under \.\/tmp allowed/)
  assert.match(dispatch.description, /mode=answer when the input only asks something you can answer/)
  assert.match(dispatch.description, /no worker, worktree, or task is created/)
  assert.match(dispatch.parameters.properties.mode.description, /answer: answer directly without a worker or task when no project work or verification is needed/)
  assert.match(dispatch.description, /mode=merge when the user explicitly authorizes merging delivered worker branches/)
  assert.match(dispatch.description, /when a merge worker is already running for this project, dispatch appends the request to it instead of starting a second merge worker/)
  assert.match(dispatch.description, /Merge requests are new work/)
  assert.match(dispatch.description, /Task status questions belong to worker_status/)
  assert.match(dispatch.description, /branch and worktree questions to branch_status/)
  assert.match(dispatch.description, /deleting worker branches or worktrees to remove_worker_branches/)
  assert.doesNotMatch(dispatch.description, /mode=remove/)
  assert.doesNotMatch(dispatch.parameters.properties.mode.description, /remove:/)
  assert.match(dispatch.parameters.properties.branches.description, /For mode=merge: optional/)
  assert.doesNotMatch(dispatch.parameters.properties.branches.description, /mode=remove/)
  assert.equal(dispatch.parameters.properties.delegate, undefined)
  assert.equal(dispatch.parameters.properties.reason, undefined)
})

test('change is reserved for code changes and every other worker task goes to report', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(dispatch.description, /use mode=change only when the request needs project files changed or code delivered/)
  assert.match(dispatch.description, /a query, an investigation, a compile, a build, or any task that running commands can complete or answer/)
  assert.match(dispatch.description, /write scratch files under \.\/tmp/)
  assert.match(persona, /change only when project files must change/)
  assert.match(persona, /a compile or build, or any task that running commands can complete or answer/)
  assert.match(persona, /write scratch files under \.\/tmp/)
  assert.doesNotMatch(dispatch.description, /mode=change when the request needs project files changed, commands run/)
  assert.doesNotMatch(persona, /report for a query or investigation that needs work or verification/)
})

test('dispatch_worker parses the request into aspects and splits them into separate workers', () => {
  assert.match(dispatch.description, /Parse the user's words into the distinct aspects of the request and route each one/)
  assert.match(dispatch.description, /every new aspect gets its own dispatch_worker call and its own worker, so two aspects mean two workers/)
  assert.match(dispatch.description, /send that aspect with continue_worker instead of starting another worker/)
  assert.match(dispatch.description, /Any task that needs work or verification without changing project files—a query, an investigation, a compile, or a command run—is its own report task/)
  assert.match(dispatch.description, /never fold one aspect into another worker's task/)
  assert.match(dispatch.description, /use mode=answer only for an input that asks something the conversation or your knowledge already answers/)
})

test('the router persona names all four modes, splits tasks, and defaults merges to a new worker', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /Make one routing call per aspect of the input: dispatch_worker for each new aspect of the request—two aspects mean two workers—or for a direct answer when the whole input needs no worker/)
  assert.match(persona, /Set dispatch_worker mode by need: answer/)
  assert.match(persona, /answer when the input only asks something the conversation or your knowledge already answers/)
  assert.match(persona, /report for every other task that needs a worker without changing project files/)
  assert.match(persona, /a query or investigation that needs work or verification, read-only repository inspection, a compile or build, or any task that running commands can complete or answer/)
  assert.match(persona, /report workers may search the web, read pages, run read-only commands, and write scratch files under \.\/tmp/)
  assert.match(persona, /change only when project files must change/)
  assert.match(persona, /merge when the user explicitly authorizes merging delivered worker branches/)
  assert.match(persona, /merge when the user explicitly authorizes merging delivered worker branches into the base branch or opening pull requests for them/)
  assert.match(persona, /A merge request defaults to a newly dispatched merge worker/)
  assert.match(persona, /When a merge worker is already running for this project, dispatch_worker appends the request to it instead of starting a second one/)
  assert.match(persona, /Never continue the task that owns a branch in order to merge it/)
  assert.match(persona, /continue_worker land=true authorizes only pushing or a pull request, not merging/)
  assert.match(persona, /A remove request is its own routing call: call remove_worker_branches/)
  assert.doesNotMatch(persona, /mode=remove/)
  assert.match(persona, /Parse the user's words into the distinct aspects of the request: each new aspect gets its own dispatch_worker call and its own worker, so two aspects mean two workers/)
  assert.match(persona, /if an aspect overlaps with the task a working worker already owns, or just adds to or corrects it, send that aspect with continue_worker and start no second worker/)
  assert.match(persona, /Any task that needs work or verification without changing project files—a query, an investigation, a compile, or a command run—is its own report task and must not be folded into another worker's task/)
  assert.match(persona, /use mode=answer only when the whole input asks something the conversation or your knowledge already answers/)
  assert.match(persona, /Continue a task only when it owns the same deliverable and goal and the input overlaps with it or just adds to or corrects it/)
})

test('worker_status names every router-visible task state and one optional task', () => {
  assert.equal(status.name, 'worker_status')
  assert.match(status.description, /queued, running, delivered, cancelled, and failed/)
  assert.match(status.description, /groups .* by project/)
  assert.match(status.description, /call branch_status separately for the worker branches and worktrees/)
  assert.doesNotMatch(status.description, /branch tip/)
  assert.match(status.description, /pass taskId to inspect one task/)
  assert.match(status.description, /worker or task status question instead of dispatching/)
  assert.match(status.description, /background worker-status notices/)
  assert.deepEqual(Object.keys(status.parameters.properties), ['taskId'])
  assert.equal(status.parameters.required, undefined)
  assert.match(status.parameters.properties.taskId.description, /16-character task ID/)
})

test('branch_status reports worker branches and worktrees with the matching task ID', () => {
  assert.equal(branch.name, 'branch_status')
  assert.match(branch.description, /worker branches and worktrees of the projects/)
  assert.match(branch.description, /matching task ID/)
  assert.match(branch.description, /branch tip/)
  assert.match(branch.description, /worktree path or none/)
  assert.match(branch.description, /merged into the base branch/)
  assert.match(branch.description, /worktree is clean/)
  assert.match(branch.description, /call worker_status instead when the input asks about worker or task state/)
  assert.deepEqual(branch.parameters.properties, {})
})

test('remove_worker_branches is a standalone tool with its own safety boundary', () => {
  assert.equal(remove.name, 'remove_worker_branches')
  assert.match(remove.description, /Delete worker branches and their worktrees immediately, without starting a worker or task/)
  assert.match(remove.description, /refuses the base branch, a running task, and a worktree with uncommitted changes/)
  assert.match(remove.description, /only when the user explicitly asks to delete worker branches or worktrees/)
  assert.deepEqual(remove.parameters.required, ['branches'])
  assert.deepEqual(Object.keys(remove.parameters.properties), ['branches', 'project'])
  assert.match(remove.parameters.properties.project.description, /Defaults to the Router directory/)
})

test('the router persona routes status questions to worker_status and treats notices as background', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /worker_status answers an input that only asks about worker or task state/)
  assert.match(persona, /branch_status answers an input that only asks which worker branches and worktrees a project has/)
  assert.match(persona, /remove_worker_branches deletes worker branches and their worktrees when the user explicitly asks/)
  assert.match(persona, /Call worker_status when the input asks whether a task is queued, running, delivered, or cancelled/)
  assert.match(persona, /call branch_status when the input asks which worker branches and worktrees a project has/)
  assert.match(persona, /reports this router's tasks grouped by project/)
  assert.match(persona, /the matching task ID/)
  assert.match(persona, /whether the branch is merged into the base branch/)
  assert.match(persona, /whether the worktree is clean/)
  assert.match(persona, /neither dispatches/)
  assert.match(persona, /A task stopped from the panel or a queued worker that starts arrives as a background worker-status notice, not a new request/)
})

test('the router persona groups stop_worker with continue_worker as the worker management tools', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /continue_worker or stop_worker to manage an already dispatched worker/)
  assert.match(persona, /continue_worker and stop_worker are the management tools for an existing worker/)
  assert.match(persona, /stop_worker directly ends its current execution and the panel then counts the task as failed/)
  assert.equal(stop.name, 'stop_worker')
  assert.match(stop.description, /It is this task's routing decision; do not also dispatch or continue the same task/)
  assert.match(stop.description, /directly ends the worker's current execution/)
})

test('the router persona dispatches several independent tasks in parallel instead of folding them together', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /Every task in the user input gets one decision before answering/)
  assert.match(persona, /Route every task in the input/)
  assert.match(persona, /When the input contains several independent tasks, make one dispatch_worker call per task in the same turn/)
  assert.match(persona, /the calls run in parallel, each task gets its own worker/)
  assert.match(persona, /a separate task is never folded into another worker's call/)
  assert.doesNotMatch(persona, /Every user input gets one decision/)
  assert.doesNotMatch(persona, /Make one routing call per input/)
})

test('dispatch_worker is parallel-safe so one turn can start several independent workers', () => {
  assert.equal(dispatch.isConcurrencySafe(), true)
  assert.match(dispatch.description, /One call routes one task/)
  assert.match(dispatch.description, /call this once per task in the same turn/)
  assert.match(dispatch.description, /the calls run in parallel to start separate workers/)
})

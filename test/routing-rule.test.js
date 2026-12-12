import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { createContinueTool } from '../src/continue.js'
import { createDispatchTool } from '../src/dispatch.js'
import { ROUTER_PROMPT, routerPromptText } from '../src/router-prompt.js'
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

async function routerPersona() {
  const config = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  const start = config.indexOf('You are the router:')
  const end = config.indexOf('          - id: agent-instructions', start)
  assert.ok(start >= 0 && end > start, 'the router persona is missing')
  return config.slice(start, end).split('\n').map(line => line.replace(/^ {16}/, '')).join('\n')
}

test('continue_worker keeps a different goal out of the task', () => {
  assert.match(followUp.description, /same result and purpose/)
  assert.match(followUp.description, /overlaps with/)
  assert.match(followUp.description, /just adds to or corrects it/)
  assert.match(followUp.description, /different goal/)
  assert.match(followUp.description, /looks related/)
  assert.match(followUp.description, /including pushing it to trigger GitHub CI\/CD/)
  assert.match(followUp.parameters.properties.land.description, /including pushing it to trigger GitHub CI\/CD/)
  assert.match(dispatch.description, /A merge or revert request is new work/)
})

test('the router persona states the new-work rule with examples', async () => {
  const persona = await routerPersona()
  assert.match(persona, /The fix owns the same result and purpose: continue_worker with its task ID instead of a new dispatch/)
  assert.match(persona, /The user authorized landing: dispatch_worker mode=merge with land=true, not continue_worker/)
  assert.doesNotMatch(persona, /another prompt-wording change continues that task/)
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

test('dispatch_worker hands a new task its own worker even when the files overlap', () => {
  assert.match(dispatch.description, /A new task gets its own worker even when it touches files a running worker is changing/)
  assert.match(dispatch.description, /separate worktrees keep the edits apart and merge refuses conflicts/)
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
  assert.match(dispatch.description, /change: the request needs project files changed or code delivered/)
  assert.match(dispatch.description, /report: any other task that needs a worker without changing project files/)
  assert.match(dispatch.description, /a question that needs the repository checked, a command run, or a fact verified, or an explicit request to investigate, diagnose, compile, build, or run a command/)
  assert.match(dispatch.description, /or to add, correct, or delete knowledge-base entries; the worker returns a conclusion and may keep useful findings in the knowledge base/)
  assert.match(dispatch.parameters.properties.mode.description, /a request to add, correct, or delete knowledge-base entries is report work too/)
  assert.match(dispatch.parameters.properties.mode.description, /the worker may also write the knowledge base/)
  assert.match(dispatch.description, /the worker returns a conclusion/)
  assert.match(dispatch.parameters.properties.mode.description, /report: any other task that needs a worker without changing project files—a question that needs the repository checked, a command run, or a fact verified, or an explicit request to investigate, diagnose, compile, build, or run a command—checked read-only/)
  assert.match(dispatch.parameters.properties.mode.description, /with scratch files under \.\/tmp allowed and web search, page reads, and read-only commands permitted, returning a conclusion/)
  assert.match(dispatch.description, /answer: the input is not a task—a concern, comment, evaluation, statement of information, or a question this conversation or your knowledge already answers without verification/)
  assert.match(dispatch.description, /no worker, worktree, or task is created/)
  assert.match(dispatch.parameters.properties.mode.description, /answer: answer directly without a worker or task when the input is not a task—a concern, comment, evaluation, statement of information, or a question this conversation or your knowledge already answers without verification/)
  assert.match(dispatch.description, /merge: the user explicitly authorizes merging delivered worker branches/)
  assert.match(dispatch.description, /When a merge worker is already running for this project, dispatch appends the request to it instead of starting a second one/)
  assert.match(dispatch.description, /A merge or revert request is new work/)
  assert.match(dispatch.parameters.properties.branches.description, /For mode=merge: optional/)
  assert.match(dispatch.parameters.properties.land.description, /including pushing it to trigger GitHub CI\/CD/)
  assert.doesNotMatch(dispatch.parameters.properties.branches.description, /mode=remove/)
  assert.equal(dispatch.parameters.properties.delegate, undefined)
  assert.equal(dispatch.parameters.properties.reason, undefined)
})

test('status and removal tools are described only in their own tool descriptions', () => {
  assert.doesNotMatch(dispatch.description, /worker_status/)
  assert.doesNotMatch(dispatch.description, /branch_status/)
  assert.doesNotMatch(dispatch.description, /remove_worker_branches/)
  assert.doesNotMatch(dispatch.parameters.properties.mode.description, /remove:/)
  assert.match(branch.description, /Use it for a branch or worktree question instead of dispatching/)
  assert.match(status.description, /Use it for a worker or task status question instead of dispatching/)
  assert.match(remove.description, /Use it only when the user explicitly asks to delete worker branches or worktrees/)
})

test('the router persona sends questions that need verification to report', () => {
  const mode = dispatch.parameters.properties.mode.description
  assert.match(mode, /report: any other task that needs a worker without changing project files—a question that needs the repository checked, a command run, or a fact verified/)
  assert.match(mode, /answer: answer directly without a worker or task when the input is not a task—a concern, comment, evaluation, statement of information, or a question this conversation or your knowledge already answers without verification/)
  assert.doesNotMatch(mode, /A concern, comment, evaluation, question, or statement of information is not a task/)
  assert.match(dispatch.description, /A non-task input gets one mode=answer call instead, which starts no worker/)
})

test('change is reserved for code changes and every other worker task goes to report', async () => {
  const persona = await routerPersona()
  assert.match(dispatch.description, /change: the request needs project files changed or code delivered/)
  assert.match(dispatch.description, /report: any other task that needs a worker without changing project files/)
  assert.match(dispatch.parameters.properties.mode.description, /scratch files under \.\/tmp allowed/)
  assert.match(routerPromptText(), /dispatch_worker mode=change: a worker that edits project files and delivers code/)
  assert.match(routerPromptText(), /dispatch_worker mode=report: a worker that checks the repository, runs commands, or verifies facts without changing project files/)
  assert.match(routerPromptText(), /or a request to change the knowledge base/)
  assert.doesNotMatch(persona, /change only when project files must change/)
  assert.doesNotMatch(persona, /answer when this conversation or your knowledge already answers and no project work is needed/)
})

test('the router routes one task per call and splits independent tasks into separate workers', async () => {
  const persona = await routerPersona()
  assert.match(dispatch.description, /Route one task to one worker\. Call it once per task; calls in the same turn run in parallel/)
  assert.match(ROUTER_PROMPT[0], /one call per task, and independent tasks in the same turn run in parallel/)
  assert.match(persona, /Route every task in the user input before you answer; an earlier turn never counts/)
  assert.match(persona, /two independent tasks run in parallel/)
  assert.doesNotMatch(persona, /One call routes one task/)
  assert.doesNotMatch(persona, /no task is folded into another worker's call/)
})

test('the router persona is a role with permissions and tool-call examples', async () => {
  const persona = await routerPersona()
  assert.match(persona, /You are the router: decide which worker does each task, and do none of the work yourself/)
  assert.match(persona, /you own routing and the user-facing reply/)
  assert.match(persona, /^Always:$/m)
  assert.match(persona, /^## Authorization$/m)
  assert.match(persona, /^## Replies$/m)
  assert.match(persona, /^## Examples$/m)
  assert.doesNotMatch(persona, /^## Requests$/m)
  assert.doesNotMatch(persona, /^## Tools$/m)
  for (const tool of ['dispatch_worker mode=change', 'dispatch_worker mode=report', 'dispatch_worker mode=answer', 'dispatch_worker mode=merge', 'continue_worker', 'stop_worker', 'worker_status', 'branch_status', 'remove_worker_branches']) {
    assert.ok(persona.includes(tool), `the persona examples must show ${tool}`)
  }
  assert.match(persona, /Do not read the repository, code, logs, task files, or linked documents/)
  assert.match(persona, /Do not add requirements, implementation plans, acceptance criteria, or the worker's own rules/)
  assert.match(persona, /never poll or wait for them/)
  assert.match(persona, /Call a tool other than the routing tools only when the user asks for a skill/)
  assert.match(persona, /A knowledge-base change is report work: dispatch_worker mode=report/)
})

test('the router persona names every routing tool example without explaining status tools', async () => {
  const persona = await routerPersona()
  assert.match(persona, /A worker or task status question: worker_status; no dispatch/)
  assert.match(persona, /A branch or worktree question: branch_status; no dispatch/)
  assert.match(persona, /An explicit removal request: remove_worker_branches with the branch name or task ID/)
  assert.doesNotMatch(persona, /worker_status, branch_status, and remove_worker_branches answer status or removal questions/)
  assert.doesNotMatch(persona, /Task status questions belong to worker_status/)
})

test('worker_status names every router-visible task state and one optional task', () => {
  assert.equal(status.name, 'worker_status')
  assert.match(status.description, /queued, running, delivered, cancelled, and failed/)
  assert.match(status.description, /groups .* by project/)
  assert.match(status.description, /call branch_status separately for the worker branches and worktrees/)
  assert.doesNotMatch(status.description, /branch tip/)
  assert.match(status.description, /pass taskId to inspect one task/)
  assert.match(status.description, /worker or task status question instead of dispatching/)
  assert.match(status.description, /stored failure reason for a failed task/)
  assert.match(status.description, /background worker-status notices/)
  assert.match(status.description, /a worker that fails also arrive as background worker-status notices/)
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

test('the router persona treats notices as background and leaves status details to their tools', async () => {
  const persona = await routerPersona()
  assert.match(persona, /Environment, timestamps, summaries, notices, and reports are background, not requests/)
  assert.doesNotMatch(persona, /answer status or removal questions without dispatching/)
  assert.doesNotMatch(persona, /Task status questions belong to worker_status/)
  assert.match(branch.description, /matching task ID/)
  assert.match(branch.description, /whether the branch is merged into the base branch/)
  assert.match(branch.description, /whether the worktree is clean/)
  assert.match(status.description, /background worker-status notices/)
  assert.match(remove.description, /only when the user explicitly asks to delete worker branches or worktrees/)
})

test('the router persona groups stop_worker with continue_worker as the worker management tools', async () => {
  const persona = await routerPersona()
  assert.match(routerPromptText(), /continue_worker: hands a follow-up/)
  assert.match(routerPromptText(), /stop_worker: ends one worker's current execution/)
  assert.equal(stop.name, 'stop_worker')
  assert.match(stop.description, /It is this task's routing decision; do not also dispatch or continue the same task/)
  assert.match(stop.description, /directly ends the worker's current execution/)
  assert.match(stop.description, /the panel counts the task as failed/)
})

test('the router persona dispatches several independent tasks in parallel instead of folding them together', async () => {
  const persona = await routerPersona()
  assert.match(persona, /Route every task in the user input before you answer; an earlier turn never counts/)
  assert.match(persona, /two independent tasks run in parallel/)
  assert.match(dispatch.description, /calls in the same turn run in parallel/)
  assert.doesNotMatch(persona, /Every user input gets one decision/)
  assert.doesNotMatch(persona, /Make one routing call per input/)
})

test('dispatch_worker is parallel-safe so one turn can start several independent workers', () => {
  assert.equal(dispatch.isConcurrencySafe(), true)
  assert.match(dispatch.description, /Route one task to one worker/)
  assert.match(dispatch.description, /Call it once per task/)
  assert.match(dispatch.description, /calls in the same turn run in parallel/)
})

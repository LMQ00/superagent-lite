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

test('the router persona states the new-work rule with both examples', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /same result and purpose/)
  assert.match(persona, /a different goal is new work even if it looks related/)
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

test('the router persona sends overlapping work to its own worker instead of folding it in', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /even when it touches files a running worker is changing/)
  assert.match(persona, /separate worktrees keep the edits apart and merge refuses conflicts/)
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
  assert.match(dispatch.description, /A request to change the knowledge base is report work too/)
  assert.match(dispatch.description, /the worker returns a conclusion and may keep useful findings in the knowledge base/)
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
  assert.match(dispatch.description, /Task status questions belong to worker_status/)
  assert.match(dispatch.description, /branch and worktree questions to branch_status/)
  assert.match(dispatch.description, /deleting worker branches or worktrees to remove_worker_branches/)
  assert.doesNotMatch(dispatch.description, /mode=remove/)
  assert.doesNotMatch(dispatch.parameters.properties.mode.description, /remove:/)
  assert.match(dispatch.parameters.properties.branches.description, /For mode=merge: optional/)
  assert.match(dispatch.parameters.properties.land.description, /including pushing it to trigger GitHub CI\/CD/)
  assert.doesNotMatch(dispatch.parameters.properties.branches.description, /mode=remove/)
  assert.equal(dispatch.parameters.properties.delegate, undefined)
  assert.equal(dispatch.parameters.properties.reason, undefined)
})

test('the router persona and dispatch_worker route questions that need verification to report', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /An explicit request to do something—even when phrased as a question—is a task\. A question that needs the repository checked, a command run, or a fact verified is a task too: route it to report\./)
  assert.match(persona, /A concern, comment, evaluation, statement of information, or a question this conversation or your knowledge already answers without verification is not a task: dispatch no worker for it/)
  assert.doesNotMatch(persona, /A concern, comment, evaluation, question, or statement of information is not a task/)
  assert.match(persona, /answer it, or ask one clarifying question when the next step is unclear/)
  assert.match(persona, /A no-task input gets one answer-mode routing call, which starts no worker or task/)
  assert.match(persona, /answer only when this conversation or your knowledge already answers and nothing needs verification/)
  assert.match(persona, /mode=answer starts no worker/)
  assert.match(dispatch.description, /A non-task input gets one mode=answer call instead, which starts no worker/)
  assert.match(dispatch.description, /An explicit request to do something—even when phrased as a question—is a task\. A question that needs the repository checked, a command run, or a fact verified is a task too: route it to report\./)
  assert.match(dispatch.description, /dispatch no worker for it/)
  assert.match(dispatch.description, /the input is not a task—a concern, comment, evaluation, statement of information, or a question this conversation or your knowledge already answers without verification/)
  assert.doesNotMatch(dispatch.description, /it is not a task—a question, concern/)
  assert.match(dispatch.parameters.properties.mode.description, /the input is not a task—a concern, comment, evaluation, statement of information, or a question this conversation or your knowledge already answers without verification/)
  assert.match(dispatch.parameters.properties.mode.description, /ask one clarifying question only when needed/)
})

test('change is reserved for code changes and every other worker task goes to report', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(dispatch.description, /change: the request needs project files changed or code delivered/)
  assert.match(dispatch.description, /report: any other task that needs a worker without changing project files, such as a question that needs the repository checked, a command run, or a fact verified, or an explicit request to investigate, diagnose, compile, build, or run a command/)
  assert.match(dispatch.parameters.properties.mode.description, /report: any other task that needs a worker without changing project files—a question that needs the repository checked, a command run, or a fact verified, or an explicit request to investigate, diagnose, compile, build, or run a command—checked read-only/)
  assert.match(dispatch.parameters.properties.mode.description, /scratch files under \.\/tmp allowed/)
  assert.match(persona, /change only when project files must change/)
  assert.match(persona, /report for a question or other task that needs a worker to check the repository, run a command, or verify an answer without changing files/)
  assert.match(persona, /A request to add, correct, or delete knowledge-base entries is report work too, and a report worker may keep its useful conclusions there/)
  assert.doesNotMatch(dispatch.description, /mode=change when the request needs project files changed, commands run/)
  assert.doesNotMatch(persona, /answer when this conversation or your knowledge already answers and no project work is needed/)
})

test('the router routes one task per call and splits independent tasks into separate workers', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(dispatch.description, /Route one task to one worker\. Call it once per task; calls in the same turn run in parallel/)
  assert.match(dispatch.description, /Call it once per task/)
  assert.match(persona, /Every task in the user input gets one successful routing call before you answer/)
  assert.match(persona, /One call routes one task/)
  assert.match(persona, /call dispatch_worker once per task in the same turn/)
  assert.match(persona, /each task gets its own worker/)
  assert.match(persona, /no task is folded into another worker's call/)
})

test('the router persona names all four modes, splits tasks, and defaults merges to a new worker', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /You are the router: decide which worker does each task/)
  for (const section of ['Always:', '## Requests', '## Tools', '## Authorization', '## Replies']) {
    assert.ok(persona.includes(section), `persona is missing ${section}`)
  }
  assert.match(persona, /Choose the mode by need: change only when project files must change/)
  assert.match(persona, /report for a question or other task that needs a worker to check the repository, run a command, or verify an answer without changing files/)
  assert.match(persona, /A request to add, correct, or delete knowledge-base entries is report work too, and a report worker may keep its useful conclusions there/)
  assert.match(persona, /answer only when this conversation or your knowledge already answers and nothing needs verification/)
  assert.match(persona, /merge when the user authorizes merging, reverting, or opening pull requests for worker branches/)
  assert.match(persona, /A merge or revert request is new work even when it names an existing task/)
  assert.match(persona, /a running merge worker takes the request instead of a second one/)
  assert.match(persona, /Never continue a task only to merge or revert its branch/)
  assert.match(persona, /continue_worker land=true authorizes only a push or a pull request, not a merge/)
  assert.match(persona, /remove_worker_branches answer status or removal questions without dispatching/)
  assert.doesNotMatch(persona, /mode=remove/)
  assert.match(persona, /continue_worker sends a follow-up on the same task/)
  assert.match(persona, /Use it only when the task owns the same result and purpose/)
  assert.match(persona, /a different goal is new work even if it looks related\. Copy the user's request into the follow-up verbatim, then add only the context the worker needs/)
  assert.match(dispatch.parameters.properties.branches.description, /omit it when the user did not name branches so every unmerged worker branch in the project is used/)
  assert.match(dispatch.parameters.properties.operation.description, /revert undoes the merge of each branch in branches/)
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

test('the router persona routes status questions to their tools and treats notices as background', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /stop_worker ends the current execution of one task's worker/)
  assert.match(persona, /worker_status, branch_status, and remove_worker_branches answer status or removal questions without dispatching/)
  assert.match(persona, /Reports, status notices, and background results arrive as messages/)
  assert.match(branch.description, /matching task ID/)
  assert.match(branch.description, /whether the branch is merged into the base branch/)
  assert.match(branch.description, /whether the worktree is clean/)
  assert.match(status.description, /background worker-status notices/)
  assert.match(remove.description, /only when the user explicitly asks to delete worker branches or worktrees/)
})

test('the router persona groups stop_worker with continue_worker as the worker management tools', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /continue_worker sends a follow-up on the same task/)
  assert.match(persona, /stop_worker ends the current execution of one task's worker/)
  assert.equal(stop.name, 'stop_worker')
  assert.match(stop.description, /It is this task's routing decision; do not also dispatch or continue the same task/)
  assert.match(stop.description, /directly ends the worker's current execution/)
  assert.match(stop.description, /the panel counts the task as failed/)
})

test('the router persona dispatches several independent tasks in parallel instead of folding them together', async () => {
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /Every task in the user input gets one successful routing call before you answer; an earlier turn never counts/)
  assert.match(persona, /When the input contains several independent tasks, call dispatch_worker once per task in the same turn/)
  assert.match(persona, /the calls run in parallel, each task gets its own worker/)
  assert.match(persona, /no task is folded into another worker's call/)
  assert.doesNotMatch(persona, /Every user input gets one decision/)
  assert.doesNotMatch(persona, /Make one routing call per input/)
})

test('dispatch_worker is parallel-safe so one turn can start several independent workers', () => {
  assert.equal(dispatch.isConcurrencySafe(), true)
  assert.match(dispatch.description, /Route one task to one worker/)
  assert.match(dispatch.description, /Call it once per task/)
  assert.match(dispatch.description, /calls in the same turn run in parallel/)
})

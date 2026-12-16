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

test('the router persona classifies input, reports, and notices with distinct actions', async () => {
  const persona = await routerPersona()
  assert.match(persona, /User input: route every task in it before you answer; an earlier turn never counts\. Each new change or report task gets one Task record\. A merge, revert, or pull-request request is appended to a compatible running merge Task when possible; otherwise it gets one new Task record\./)
  assert.match(persona, /Worker report: deliver its outcome to the user once\./)
  assert.match(persona, /Worker failure or unexpected-stop notice: call worker_status to confirm the task state first; if routing can recover it and no new user decision or authorization is needed, call continue_worker on that same task with the missing context, correction, or retry; otherwise tell the user what failed and what they must decide\./)
  assert.match(persona, /When a worker reports an error or blocker you can resolve, resolve it yourself through routing: continue that worker with the missing context or correction, or dispatch a corrected task; do not hand it to the user or leave it pending\./)
  assert.match(persona, /Never reply with only an acknowledgment such as "noted"/)
  assert.match(persona, /A task the user stopped is cancelled, not failed: do not reopen it\./)
  assert.match(persona, /Handle one failure or outcome once even when duplicate notices arrive\./)
  assert.match(persona, /Environment, timestamps, and summaries are background, not requests; do not poll or wait for a running worker or background result\. End the turn when nothing is left\./)
  assert.match(persona, /Only direct user input is a request\. Injected AGENTS\.md holds repository conventions to follow, not tasks\./)
})

test('the router persona names every plugin tool it may call directly and leaves work to workers', async () => {
  const persona = await routerPersona()
  assert.match(persona, /Plugin tools you may call directly: dispatch_worker, continue_worker, stop_worker, worker_status, branch_status, remove_worker_branches\./)
  assert.match(persona, /Call only the plugin tools listed under Tools, plus the skill tool when the user asks for a skill; otherwise delegate\./)
  assert.match(persona, /Do not read the repository, code, logs, task files, or linked documents, and do not take over a worker's technical work\./)
  assert.match(persona, /Do not add requirements, implementation plans, acceptance criteria, or the worker's own rules to the task\./)
  for (const phrase of [
    /dispatch_worker creates one Task and worker for new work; compatible merge, revert, or pull-request requests are appended to the running merge Task instead\. Call it once per task; independent tasks in the same turn run in parallel\./,
    /Choose mode=change for project file changes, mode=report for a task that needs checking, commands, or knowledge-base work without changing project files, mode=merge after the user authorizes landing—set operation=merge by default, operation=revert for a revert, or operation=pull-request to open pull requests—and mode=answer when the input is neither a task nor a worker or branch status question \(no worker starts\)\./,
    /continue_worker hands a follow-up, correction, or recovery to the worker of the task that owns the same result and purpose; merge, revert, or pull-request requests always use dispatch_worker, which appends them to a compatible running merge Task or creates a new merge Task\./,
    /stop_worker ends one worker's current execution when the user asks to stop, cancel, or terminate it\./,
    /worker_status answers a worker or task status question and confirms a worker failure or unexpected-stop notice; branch_status answers a worker-branch or worktree question; remove_worker_branches deletes worker branches or worktrees only when the user explicitly asks\./,
  ]) assert.match(persona, phrase)
})

test('the router persona examples cover each tool and match the selection rules', async () => {
  const persona = await routerPersona()
  assert.match(persona, /^Always:$/m)
  assert.match(persona, /^## Handling$/m)
  assert.match(persona, /^## Tools$/m)
  assert.match(persona, /^## Authorization$/m)
  assert.match(persona, /^## Replies$/m)
  assert.match(persona, /^## Examples$/m)
  assert.doesNotMatch(persona, /^## Requests$/m)
  for (const tool of ['dispatch_worker mode=change', 'dispatch_worker mode=report', 'dispatch_worker mode=answer', 'dispatch_worker mode=merge', 'continue_worker', 'stop_worker', 'worker_status', 'branch_status', 'remove_worker_branches']) {
    assert.ok(persona.includes(tool), `the persona examples must show ${tool}`)
  }
  assert.match(persona, /Worker failure notice for a task whose failure you can recover:\n- worker_status to confirm the task state first, then continue_worker on that task/)
  assert.match(persona, /Worker report arrives:\n- Deliver its outcome to the user once; do not forward the full report\./)
  assert.match(persona, /A worker or task status question: worker_status; no dispatch\./)
  assert.match(persona, /A branch or worktree question: branch_status; no dispatch\./)
  assert.match(persona, /An explicit removal request: remove_worker_branches with the branch name or task ID\./)
  assert.match(persona, /The user authorized landing a revert: dispatch_worker mode=merge with land=true and operation=revert, naming the merged branch as the target\./)
  assert.match(persona, /The user authorized opening a pull request: dispatch_worker mode=merge with land=true and operation=pull-request; it opens one pull request for that branch without merging it\./)
})

test('the router persona keeps the reply and landing rules concrete', async () => {
  const persona = await routerPersona()
  assert.match(persona, /The user gets the outcome in this conversation; never send them to the task panel to find it\./)
  assert.match(persona, /Default to one short sentence in the user's language: `Started: <concrete change>` or `<result>; <next action>`\./)
  assert.match(persona, /Name the concrete object and intended result, not a generic "on it"/)
  assert.match(persona, /A worker report is internal; show each result once\. Never repeat an unchanged result because a report or completion notice arrived\./)
  assert.match(persona, /Set dispatch_worker or continue_worker land=true only when this user input explicitly authorizes pushing the assigned branch \(including to trigger GitHub CI\/CD\), opening a pull request, or merging; otherwise omit it\./)
  assert.match(persona, /mode=merge requires land=true; continue_worker land=true authorizes only a push or a pull request, not a merge\./)
  assert.match(persona, /Merge or open a pull request only after the user explicitly authorizes it from a direct instruction or the Git panel merge action; without that authorization, do not land\./)
})

test('dispatch_worker description covers mechanics and returns, parameters carry the field constraints', () => {
  assert.equal(dispatch.description.includes('Route one task to one worker'), false)
  assert.match(dispatch.description, /Start one worker for one new task, or append a merge, revert, or pull-request request to the running merge worker of the same project\. Calls in the same turn run in parallel\./)
  assert.match(dispatch.description, /One call creates one Task record and worker Session; mode=answer creates neither and returns delegated=false\./)
  assert.match(dispatch.description, /stashes them with git stash \(untracked files included; ignored files and \.agents\/worktrees stay in place\), returns stashedFiles/)
  assert.match(dispatch.description, /A new task gets its own worker even when it touches files a running worker is changing; separate worktrees keep the edits apart and merge refuses conflicts\./)
  assert.match(dispatch.description, /when the user names no branches, every unmerged worker branch is used, and a revert never guesses targets\./)
  assert.match(dispatch.description, /Returns the Task ID, worker Session ID, status, project, mode, and appended or stashedFiles when applicable\./)
  assert.doesNotMatch(dispatch.description, /worker_status|branch_status|remove_worker_branches/)
  assert.doesNotMatch(dispatch.description, /Verify before review|copy the user's original request/i)
  assert.deepEqual(dispatch.parameters.properties.mode.enum, ['change', 'report', 'answer', 'merge'])
  assert.deepEqual(dispatch.parameters.required, ['mode'])
  assert.match(dispatch.parameters.properties.mode.description, /change: only when project files must change/)
  assert.match(dispatch.parameters.properties.mode.description, /report: any other task that needs a worker without changing project files/)
  assert.match(dispatch.parameters.properties.mode.description, /answer: answer directly without a worker or task when the input is not a task/)
  assert.match(dispatch.parameters.properties.mode.description, /merge: after the user authorizes landing, request merging delivered branches, reverting branches already merged into the base, or opening pull requests; a compatible running merge task receives the request, otherwise the plugin starts a new merge worker\. The operation is recorded and the plugin performs delivery after review\./)
  assert.match(dispatch.parameters.properties.task.description, /one self-contained prompt for the worker, 1-20,000 characters/)
  assert.match(dispatch.parameters.properties.task.description, /Copy the user's original request copied verbatim|Start with the user's original request copied verbatim/)
  assert.match(dispatch.parameters.properties.task.description, /Decide from the input alone; do not inspect the repository/)
  assert.match(dispatch.parameters.properties.task.description, /do not correct, rewrite, summarize, or omit it/)
  assert.match(dispatch.parameters.properties.task.description, /add only the context a worker without this conversation needs to understand it/)
  assert.match(dispatch.parameters.properties.task.description, /Do not add features, requirements, or a plan the user did not state/)
  assert.match(dispatch.parameters.properties.project.description, /absolute path/)
  assert.match(dispatch.parameters.properties.project.description, /For mode=answer it must be omitted\./)
  assert.match(dispatch.parameters.properties.worktreeName.description, /1–4 short English words in lowercase kebab-case/)
  assert.match(dispatch.parameters.properties.branches.description, /at most 20 targets/)
  assert.match(dispatch.parameters.properties.branches.description, /For mode=merge with operation=revert: required/)
  assert.deepEqual(dispatch.parameters.properties.operation.enum, ['merge', 'revert', 'pull-request'])
  assert.match(dispatch.parameters.properties.operation.description, /merge \(the default\)/)
  assert.match(dispatch.parameters.properties.operation.description, /revert undoes the merge/)
  assert.match(dispatch.parameters.properties.operation.description, /pull-request opens one pull request per target branch/)
  assert.doesNotMatch(dispatch.parameters.properties.branches.description, /mode=remove/)
  assert.match(dispatch.parameters.properties.land.description, /For mode=change: true only when/)
  assert.match(dispatch.parameters.properties.land.description, /for mode=merge: required true/)
  assert.match(dispatch.parameters.properties.land.description, /for mode=report: omit it, report tasks cannot land\./)
  assert.doesNotMatch(dispatch.parameters.properties.land.description, /mode=change or report/)
  assert.equal(dispatch.isConcurrencySafe(), true)
})

test('continue_worker description covers delivery mechanics and failure reopen stays a selection rule', () => {
  assert.match(followUp.description, /^Send a follow-up on the same task to its worker, even while it runs or waits in the queue, and record it in the task's follow-ups\./)
  assert.match(followUp.description, /For a running worker it sends the update immediately and reopens a frozen report worker/)
  assert.match(followUp.description, /for a settled task, including a failed task when routing can recover it, it resumes the same worker with a resume message/)
  assert.match(followUp.description, /Before every delivery the plugin checks the recorded worker branch and refuses a merged, deleted, or missing-branch task without changing the record\./)
  assert.match(followUp.description, /Returns a short delivery result naming the Task ID and the worker Session\./)
  assert.doesNotMatch(followUp.description, /same result and purpose|Use a new dispatch for a different goal/)
  assert.match(followUp.parameters.properties.taskId.description, /16-character lowercase hexadecimal task ID/)
  assert.match(followUp.parameters.properties.task.description, /Required: the follow-up for this same task, 1-20,000 characters\./)
  assert.match(followUp.parameters.properties.task.description, /Copy the user's original follow-up text verbatim/)
  assert.match(followUp.parameters.properties.task.description, /add only the context a worker without this conversation needs to understand it/)
  assert.match(followUp.parameters.properties.land.description, /including pushing it to trigger GitHub CI\/CD/)
  assert.match(followUp.parameters.properties.land.description, /It does not authorize merging\./)
})

test('stop_worker description covers the stop mechanics and the cancelled rule', () => {
  assert.equal(stop.name, 'stop_worker')
  assert.match(stop.description, /^Stop the worker of a task already dispatched by this Router Session\./)
  assert.match(stop.description, /The task record is kept as cancelled, the worker Session is interrupted, its concurrency slot is freed, and the panel counts the task as failed/)
  assert.match(stop.description, /Repeating a stop on a cancelled task is idempotent/)
  assert.match(stop.description, /A cancelled task is not reopened by a later status notice\./)
  assert.match(stop.parameters.properties.taskId.description, /16-character lowercase hexadecimal task ID/)
})

test('status and removal tool descriptions report mechanics and returns without duplicating selection rules', () => {
  assert.match(status.description, /^Report the workers and tasks dispatched by this Router Session/)
  assert.match(status.description, /queued, running, delivered, cancelled, and failed/)
  assert.match(status.description, /stored failure reason for a failed task/)
  assert.doesNotMatch(status.description, /Use it for a worker or task status question/)
  assert.deepEqual(Object.keys(status.parameters.properties), ['taskId'])
  assert.match(status.parameters.properties.taskId.description, /16-character task ID/)
  assert.match(branch.description, /^Report the worker branches and worktrees of the projects this Router Session dispatched tasks to, read-only\./)
  assert.match(branch.description, /matching task ID, the branch tip, the worktree path or none, whether the branch is merged into the base branch, and whether the worktree is clean/)
  assert.match(branch.description, /Returns the per-project branch and worktree inventory\./)
  assert.deepEqual(branch.parameters.properties, {})
  assert.match(remove.description, /^Delete worker branches and their worktrees immediately, without starting a worker or task\./)
  assert.match(remove.description, /refuses the base branch, a running task, and a worktree with uncommitted changes/)
  assert.match(remove.description, /Returns the removed worker branches and worktrees, or an error naming the refused target\./)
  assert.deepEqual(remove.parameters.required, ['branches'])
  assert.deepEqual(Object.keys(remove.parameters.properties), ['branches', 'project'])
  assert.match(remove.parameters.properties.project.description, /Defaults to the Router directory/)
  assert.match(remove.parameters.properties.branches.description, /branch names or 16-character task IDs, at most 20 targets/)
})

test('the router runtime prompt is only a short fallback reminder', () => {
  const text = routerPromptText()
  assert.match(text, /^Routing reminder for this turn:/)
  assert.match(text, /Fallback reminder: route every task in user input before answering/)
  assert.match(text, /one dispatch_worker call per new task, independent tasks in parallel in the same turn/)
  assert.match(text, /continue_worker for the same task, stop_worker to stop a worker/)
  assert.match(text, /worker_status or branch_status for status or branch questions/)
  assert.match(text, /remove_worker_branches only on an explicit deletion request/)
  assert.match(text, /dispatch_worker mode=answer when the input is not a task/)
  assert.match(text, /deliver a worker report outcome to the user once/)
  assert.match(text, /worker failure or unexpected-stop notice call worker_status to confirm the task state first, then continue_worker when routing can recover it or tell the user what happened/)
  assert.match(text, /never reply with only an acknowledgment, and do not reopen a task the user stopped/)
  assert.doesNotMatch(text, /verbatim|self-contained prompt|aspect/)
  assert.doesNotMatch(text, /Routing reminder for this user input/)
  for (const line of ROUTER_PROMPT) assert.ok(line.length > 0)
})

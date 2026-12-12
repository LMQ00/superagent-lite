import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createDispatchTool } from '../src/dispatch.js'
import { ROUTER_PROMPT, registerRouterPrompt, routerPromptText } from '../src/router-prompt.js'

const tmp = fileURLToPath(new URL('../tmp/', import.meta.url))
await mkdir(tmp, { recursive: true })
const home = await mkdtemp(join(tmp, 'router-prompt-'))
const originalHome = process.env.HOME
process.env.HOME = home

after(async () => {
  if (originalHome === undefined) delete process.env.HOME
  else process.env.HOME = originalHome
  await rm(home, { recursive: true, force: true })
})

test('the router prompt asks for one routing decision per task and treats reports as background', () => {
  const text = routerPromptText()
  assert.match(text, /Before answering, make one routing decision for each task in this input/)
  assert.match(text, /dispatch_worker: one new task, with its own worker; two tasks mean two workers and two calls/)
  assert.match(text, /issued together in the same turn so they run in parallel/)
  assert.match(text, /continue_worker: a task that belongs to the work a running worker already owns, or only adds to or corrects it/)
  assert.match(text, /stop_worker: end the current execution of one task's worker/)
  assert.match(text, /worker_status: the input only asks about worker or task state/)
  assert.match(text, /branch_status: only which worker branches or worktrees a project has/)
  assert.match(text, /remove_worker_branches: the user explicitly asks to delete worker branches or worktrees/)
  assert.match(text, /Choose the dispatch mode by need: change only when project files must change/)
  assert.match(text, /report for a question or other task that needs a worker to check the repository, run a command, or verify an answer without changing files/)
  assert.match(text, /A request to add, correct, or delete knowledge-base entries is report work too, and a report worker may keep its useful conclusions there/)
  assert.match(text, /answer only when this conversation or your knowledge already answers and nothing needs verification/)
  assert.match(text, /merge when the user explicitly authorizes merging, reverting, or opening pull requests for worker branches/)
  assert.match(text, /Reports, worker-status notices, timestamps, summaries, and reminders are background: they are not user input and need no decision/)
})

test('the router prompt sends questions that need verification to report and keeps answerable input out of worker routing', () => {
  const text = routerPromptText()
  assert.match(text, /First decide whether the input asks for work: an explicit request to do something—even when phrased as a question—is a task/)
  assert.match(text, /A question that needs the repository checked, a command run, or a fact verified is also a task: route it to report/)
  assert.match(text, /A concern, comment, evaluation, statement of information, or a question this conversation or your knowledge already answers without verification is not a task/)
  assert.doesNotMatch(text, /evaluation, question, or statement of information is not a task/)
  assert.doesNotMatch(text, /answer when the input is not a task/)
  assert.match(text, /For a no-task input, dispatch no worker/)
  assert.match(text, /ask one clarifying question when the next step is unclear/)
  assert.match(text, /use worker_status or branch_status when it asks about existing state/)
  assert.match(text, /record the decision as dispatch_worker mode=answer, which starts no worker or task/)
})

test('the router prompt copies the request verbatim and asks for only the context a worker needs', () => {
  const text = routerPromptText()
  assert.match(text, /Copy the user's request verbatim/)
  assert.match(text, /do not correct its grammar, wording, or illogical phrasing, and do not summarize or paraphrase it/)
  assert.match(text, /add only the context a worker without this conversation needs/)
  assert.match(text, /what the request refers to, which task it owns, and decisions already made/)
  assert.match(text, /as one self-contained prompt/)
  assert.match(text, /Do not add features, requirements, a plan, or acceptance criteria the user did not mention, and do not repeat the worker's own rules/)
  assert.match(text, /continue_worker: .*send the user's request to that worker verbatim, then add only the context the worker needs/)
  assert.doesNotMatch(text, /send it to that worker instead of starting another/)
  assert.doesNotMatch(text, /aspect/)

  const dispatch = createDispatchTool({})
  assert.match(dispatch.description, /Copy the user's original request into the task verbatim/)
  assert.match(dispatch.description, /do not correct, rewrite, summarize, or omit anything/)
  assert.match(dispatch.description, /add only the context a worker without this conversation needs to understand it/)
  assert.match(dispatch.description, /combine both into one self-contained task prompt/)
  assert.match(dispatch.description, /Do not add features, requirements, a plan, or acceptance criteria the user did not state/)
  assert.doesNotMatch(dispatch.description, /correct grammar, wording, and illogical phrasing into fluent, logical sentences/)
  assert.match(dispatch.parameters.properties.task.description, /one self-contained prompt for the worker/)
  assert.match(dispatch.parameters.properties.task.description, /copied verbatim/)
  assert.match(dispatch.parameters.properties.task.description, /a worker without this conversation needs to understand it/)
})

test('the router prompt marks its first assembly of a turn so the snapshot is written every turn', () => {
  const firstTurn = new AbortController().signal
  const secondTurn = new AbortController().signal
  const assembled = routerPromptText({ signal: firstTurn })
  assert.match(assembled, /^Routing reminder for this user input \(new for this turn, created at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\):\n/)
  assert.deepEqual(assembled.split('\n').slice(1), ROUTER_PROMPT)
  assert.equal(routerPromptText({ signal: firstTurn }), assembled, 'the reminder stays stable within one turn')
  assert.notEqual(routerPromptText({ signal: secondTurn }), assembled, 'each turn assembles a fresh reminder')
  assert.equal(routerPromptText(), 'Routing reminder for this user input:\n' + ROUTER_PROMPT.join('\n'))
})

test('two turns assembled in the same millisecond still get distinct reminders', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) })
  const first = routerPromptText({ signal: new AbortController().signal })
  const second = routerPromptText({ signal: new AbortController().signal })
  assert.match(first, /created at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\):/)
  assert.notEqual(second, first, 'a clock stuck in one millisecond must not repeat the reminder')
})

test('the router prompt is a required runtime context so every request carries it', () => {
  const contexts = []
  const ctx = { systemPrompt: { context(entry) { contexts.push(entry); return () => {} } } }
  registerRouterPrompt(ctx)
  assert.equal(contexts.length, 1)
  const prompt = contexts[0]
  assert.equal(prompt.name, 'superagent-lite-router-prompt')
  assert.equal(prompt.order, 175)
  assert.equal(prompt.required, true)
  assert.equal(prompt.text, routerPromptText)
  assert.equal(prompt.text(), routerPromptText())
})

test('the router plugin registers the prompt for router sessions', async () => {
  const { apply } = await import('../router.js')
  const contexts = []
  const tools = []
  const ctx = {
    logger: { warn() {} },
    tools: { register(tool) { tools.push(tool) } },
    systemPrompt: { context(entry) { contexts.push(entry); return () => {} } },
  }
  await apply(ctx)
  const prompt = contexts.find(entry => entry.name === 'superagent-lite-router-prompt')
  assert.ok(prompt, 'the router plugin must register the routing prompt')
  assert.equal(prompt.required, true)
  assert.equal(typeof prompt.text, 'function')
  assert.match(prompt.text({ signal: new AbortController().signal }), /^Routing reminder for this user input \(new for this turn, created at /)
  assert.equal(prompt.text(), routerPromptText())
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['branch_status', 'continue_worker', 'dispatch_worker', 'remove_worker_branches', 'stop_worker', 'worker_status'])
  const source = await readFile(new URL('../router.js', import.meta.url), 'utf8')
  assert.match(source, /registerRouterPrompt\(ctx\)/)
})

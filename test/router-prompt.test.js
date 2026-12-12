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

test('the router prompt describes each worker and when to call it', () => {
  const text = routerPromptText()
  assert.match(text, /dispatch_worker mode=change: a worker that edits project files and delivers code\. Call it for a task that must change files; one call per task, and independent tasks in the same turn run in parallel\./)
  assert.match(text, /dispatch_worker mode=report: a worker that checks the repository, runs commands, or verifies facts without changing project files, and returns a conclusion; it may also add, correct, or delete knowledge-base entries\. Call it for a task that needs an answer verified, or a request to change the knowledge base\./)
  assert.match(text, /dispatch_worker mode=merge: a worker that merges, reverts, or opens pull requests for worker branches after review\. Call it only when the user authorizes landing; it is new work even when it names an existing task\./)
  assert.match(text, /dispatch_worker mode=answer: no worker starts\. Call it when the input is not a task/)
  assert.match(text, /continue_worker: hands a follow-up to the worker whose task owns the same result and purpose\. Call it when the input adds to or corrects that task/)
  assert.match(text, /stop_worker: ends one worker's current execution\. Call it when the user asks to stop, cancel, or terminate that worker\./)
  for (const tool of ['worker_status', 'branch_status', 'remove_worker_branches']) {
    assert.doesNotMatch(text, new RegExp(tool), `${tool} belongs in its tool description, not the routing reminder`)
  }
  assert.doesNotMatch(text, /verbatim|self-contained prompt|aspect/)
})

test('the router prompt no longer carries the task-admission or status-tool catalog', () => {
  const text = routerPromptText()
  assert.doesNotMatch(text, /An explicit request to do something/)
  assert.doesNotMatch(text, /A concern, comment, evaluation, statement of information/)
  assert.doesNotMatch(text, /worker_status|branch_status|remove_worker_branches/)
})

test('the dispatch tool keeps the request verbatim and asks for only the context a worker needs', () => {
  const text = routerPromptText()
  assert.doesNotMatch(text, /verbatim/)
  assert.doesNotMatch(text, /self-contained prompt/)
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

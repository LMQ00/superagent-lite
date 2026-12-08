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

test('the router prompt asks for a routing decision per aspect, makes parallel calls in one turn, and treats reports as background', () => {
  const text = routerPromptText()
  assert.match(text, /Before answering, make the routing decision for each aspect of this input/)
  assert.match(text, /dispatch_worker: one new aspect of the request, or a direct answer/)
  assert.match(text, /Give each new aspect its own dispatch_worker call and its own worker; two aspects mean two workers/)
  assert.match(text, /continue_worker: an aspect that overlaps with the task a working worker already owns, or just adds to or corrects it; send that aspect to that worker instead of starting another/)
  assert.match(text, /stop_worker: directly end the current execution of a task's worker/)
  assert.match(text, /the other management tool for an existing worker/)
  assert.match(text, /worker_status: the input only asks about worker or task state/)
  assert.match(text, /branch_status: the input only asks which worker branches or worktrees a project has/)
  assert.match(text, /remove_worker_branches: the input explicitly asks to delete worker branches or worktrees/)
  assert.match(text, /Each aspect needs its own successful routing call; two aspects need two calls/)
  assert.match(text, /A successful routing call decides its task/)
  assert.match(text, /an input with several independent tasks needs one dispatch_worker call per task/)
  assert.match(text, /issued together in the same turn so they run in parallel/)
  assert.match(text, /Reports, worker-status notices, timestamps, summaries, and reminders are background: they are not user input and need no decision/)
})

test('the router prompt parses the request into aspects and splits them across workers', () => {
  const text = routerPromptText()
  assert.match(text, /Parse the user's words into the distinct aspects of the request/)
  assert.match(text, /Each new aspect gets its own worker: two aspects mean two workers/)
  assert.match(text, /If an aspect overlaps with the task a working worker already owns, or just adds to or corrects it, send that aspect with continue_worker and start no second worker/)
  assert.match(text, /Any task that needs work or verification without changing project files—a query, an investigation, a compile, or a command run—is its own report task, not a direct answer/)
  assert.match(text, /must not be folded into another worker's task/)
  assert.match(text, /Use mode=answer only when the input asks something the conversation or your knowledge already answers and needs no project work or verification/)
})

test('the router prompt keeps the original request verbatim and adds only the context a worker needs', () => {
  const text = routerPromptText()
  assert.match(text, /copy it verbatim/)
  assert.match(text, /do not correct its grammar, wording, or illogical phrasing, and do not summarize or paraphrase it/)
  assert.match(text, /add only the context a worker without this conversation needs to understand it/)
  assert.match(text, /what the request refers to, which part of the input this task owns, and decisions already made/)
  assert.match(text, /combine both into one self-contained prompt/)
  assert.match(text, /Do not add features, requirements, a plan, or acceptance criteria the user did not mention/)
  assert.doesNotMatch(text, /first correct its grammar, wording, and illogical phrasing into fluent, logical sentences/)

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

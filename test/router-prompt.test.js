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

test('the router prompt is a compact fallback reminder of tool selection and notice handling', () => {
  const text = routerPromptText()
  assert.match(text, /^Routing reminder for this turn:/)
  assert.match(text, /Fallback reminder: route every task in user input before answering;/)
  assert.match(text, /one dispatch_worker call per new task, independent tasks in parallel in the same turn/)
  assert.match(text, /continue_worker for the same task, stop_worker to stop a worker/)
  assert.match(text, /worker_status or branch_status for status or branch questions/)
  assert.match(text, /remove_worker_branches only on an explicit deletion request/)
  assert.match(text, /dispatch_worker mode=answer when the input is not a task/)
  assert.match(text, /deliver a worker report outcome to the user once/)
  assert.match(text, /for a worker failure or unexpected-stop notice call worker_status to confirm the task state first, then continue_worker when routing can recover it or tell the user what happened/)
  assert.match(text, /never reply with only an acknowledgment, and do not reopen a task the user stopped/)
  assert.doesNotMatch(text, /verbatim|self-contained prompt|aspect/)
})

test('the dispatch tool keeps mechanics in its description and prompt-building constraints in parameters', () => {
  const dispatch = createDispatchTool({})
  assert.doesNotMatch(routerPromptText(), /verbatim|self-contained prompt/)
  assert.match(dispatch.description, /One call creates one Task record and worker Session; mode=answer creates neither and returns delegated=false\./)
  assert.match(dispatch.description, /stashes them with git stash/)
  assert.match(dispatch.parameters.properties.task.description, /Start with the user's original request copied verbatim/)
  assert.match(dispatch.parameters.properties.task.description, /do not correct, rewrite, summarize, or omit it/)
  assert.match(dispatch.parameters.properties.task.description, /add only the context a worker without this conversation needs to understand it/)
  assert.match(dispatch.parameters.properties.task.description, /Do not add features, requirements, or a plan the user did not state/)
})

test('the router prompt marks its first assembly of a turn so the snapshot is written every turn', () => {
  const firstTurn = new AbortController().signal
  const secondTurn = new AbortController().signal
  const assembled = routerPromptText({ signal: firstTurn })
  assert.match(assembled, /^Routing reminder for this turn \(new for this turn, created at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\):\n/)
  assert.deepEqual(assembled.split('\n').slice(1), ROUTER_PROMPT)
  assert.equal(routerPromptText({ signal: firstTurn }), assembled, 'the reminder stays stable within one turn')
  assert.notEqual(routerPromptText({ signal: secondTurn }), assembled, 'each turn assembles a fresh reminder')
  assert.equal(routerPromptText(), 'Routing reminder for this turn:\n' + ROUTER_PROMPT.join('\n'))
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
  assert.match(prompt.text({ signal: new AbortController().signal }), /^Routing reminder for this turn \(new for this turn, created at /)
  assert.equal(prompt.text(), routerPromptText())
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['branch_status', 'continue_worker', 'dispatch_worker', 'remove_worker_branches', 'stop_worker', 'worker_status'])
  const source = await readFile(new URL('../router.js', import.meta.url), 'utf8')
  assert.match(source, /registerRouterPrompt\(ctx\)/)
})

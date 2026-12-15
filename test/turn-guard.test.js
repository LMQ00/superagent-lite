import assert from 'node:assert/strict'
import test from 'node:test'
import { createDispatchGuard } from '../src/turn-guard.js'

function fixture(preset = 'superagent-lite') {
  const session = { id: 'session-1' }
  const followups = []
  const agent = { id: session.id, status: 'idle', followup: message => followups.push(message) }
  const ctx = {
    agents: { get: id => id === session.id ? agent : undefined },
    agentPresets: { composedPreset: () => preset },
  }
  const guard = createDispatchGuard(ctx)
  const event = (type, data) => ({ type, data })
  return { guard, session, followups, event }
}

const input = { type: 'user/message', data: { id: 'input-1', source: { kind: 'user' } } }
const call = (turn, name = 'dispatch_worker') => ({ type: 'tool/call', data: { turn, step: 1, callId: `${name}-${turn}`, name, arguments: '{}' } })
const result = (turn, name = 'dispatch_worker', isError = false) => ({ type: 'tool/result', data: { turn, step: 1, message: { role: 'tool', toolCallId: `${name}-${turn}`, isError } } })
const end = (turn, kind = 'completed') => ({ type: 'turn/end', data: { turn, reason: { kind } } })

test('a user input followed by a successful dispatch decision is accepted', () => {
  const { guard, session, followups } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, call(1))
  guard.onEvent(session, result(1))
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  assert.equal(followups.length, 0)
})

test('an answer-mode decision records a no-task input without a worker', () => {
  const { guard, session, followups, event } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, event('tool/call', { turn: 1, step: 1, callId: 'answer-1', name: 'dispatch_worker', arguments: '{"mode":"answer"}' }))
  guard.onEvent(session, event('tool/result', {
    turn: 1, step: 1, message: { role: 'tool', toolCallId: 'answer-1', isError: false },
  }))
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  assert.equal(followups.length, 0)
})

test('a follow-up continued on an existing task is a decision too', () => {
  const { guard, session, followups } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, call(1, 'continue_worker'))
  guard.onEvent(session, result(1, 'continue_worker'))
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  assert.equal(followups.length, 0)
})

test('several dispatch calls in one turn count as decisions for one input', () => {
  const { guard, session, followups, event } = fixture()
  guard.onEvent(session, input)
  for (const callId of ['dispatch-one', 'dispatch-two']) {
    guard.onEvent(session, event('tool/call', { turn: 1, step: 1, callId, name: 'dispatch_worker', arguments: '{}' }))
    guard.onEvent(session, event('tool/result', {
      turn: 1, step: 1, message: { role: 'tool', toolCallId: callId, isError: false },
    }))
  }
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  assert.equal(followups.length, 0)
})

test('a worker status query does not satisfy a task input', () => {
  const { guard, session, followups } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, call(1, 'worker_status'))
  guard.onEvent(session, result(1, 'worker_status'))
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  assert.equal(followups.length, 1)
})

test('a status question is satisfied by worker_status or branch_status', () => {
  const statusInput = {
    type: 'user/message',
    data: { id: 'status-1', source: { kind: 'user' }, content: [{ type: 'text', text: "What's the status of the login fix?" }] },
  }
  const branchInput = {
    type: 'user/message',
    data: { id: 'status-2', source: { kind: 'user' }, content: [{ type: 'text', text: 'Which worker branches does this project still have?' }] },
  }
  for (const name of ['worker_status', 'branch_status']) {
    const { guard, session, followups } = fixture()
    guard.onEvent(session, name === 'branch_status' ? branchInput : statusInput)
    guard.onEvent(session, call(1, name))
    guard.onEvent(session, result(1, name))
    guard.onEvent(session, end(1))
    guard.onIdle(session.id)
    assert.equal(followups.length, 0, name)
  }
})

test('a mixed work request with a status question still needs a routing decision', () => {
  const { guard, session, followups } = fixture()
  const mixedInput = {
    type: 'user/message',
    data: { id: 'mixed-1', source: { kind: 'user' }, content: [{ type: 'text', text: 'Fix the login test and tell me the status?' }] },
  }
  guard.onEvent(session, mixedInput)
  guard.onEvent(session, call(1, 'worker_status'))
  guard.onEvent(session, result(1, 'worker_status'))
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  assert.equal(followups.length, 1)
})

test('a task question with status words is not a status query', () => {
  for (const text of [
    'What is the failing test that covers the login status change?',
    'How do I fix the failing status test?',
    'What branches should I merge?',
  ]) {
    const { guard, session, followups } = fixture()
    const taskQuestion = {
      type: 'user/message',
      data: { id: 'task-status-words', source: { kind: 'user' }, content: [{ type: 'text', text }] },
    }
    guard.onEvent(session, taskQuestion)
    guard.onEvent(session, call(1, 'worker_status'))
    guard.onEvent(session, result(1, 'worker_status'))
    guard.onEvent(session, end(1))
    guard.onIdle(session.id)
    assert.equal(followups.length, 1, text)
  }
})

test('an exhausted reminder budget does not carry old requirements into the next input', () => {
  const { guard, session, followups, event } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  assert.equal(followups.length, 1)
  guard.onEvent(session, event('user/message', { id: followups[0].id, source: { kind: 'superagent-lite-reminder' } }))
  guard.onEvent(session, end(2))
  guard.onIdle(session.id)
  assert.equal(followups.length, 2)
  guard.onEvent(session, event('user/message', { id: followups[1].id, source: { kind: 'superagent-lite-reminder' } }))
  guard.onEvent(session, end(3))
  guard.onIdle(session.id)
  assert.equal(followups.length, 2)
  guard.onEvent(session, event('user/message', {
    id: 'next-input', source: { kind: 'user' }, content: [{ type: 'text', text: 'What did we decide about the retry policy?' }],
  }))
  guard.onEvent(session, event('tool/call', {
    turn: 4, step: 1, callId: 'answer-next', name: 'dispatch_worker', arguments: '{"mode":"answer"}',
  }))
  guard.onEvent(session, event('tool/result', {
    turn: 4, step: 1, message: { role: 'tool', toolCallId: 'answer-next', isError: false },
  }))
  guard.onEvent(session, end(4))
  guard.onIdle(session.id)
  assert.equal(followups.length, 2)
})

test('branch removal is a routing decision for an explicit task', () => {
  const { guard, session, followups } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, call(1, 'remove_worker_branches'))
  guard.onEvent(session, result(1, 'remove_worker_branches'))
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  assert.equal(followups.length, 0)
})

test('stopping an existing task\'s worker is a routing decision too', () => {
  const { guard, session, followups } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, call(1, 'stop_worker'))
  guard.onEvent(session, result(1, 'stop_worker'))
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  assert.equal(followups.length, 0)
})

test('started and cancelled worker status notices are background and do not arm an input', () => {
  for (const status of [undefined, 'starting', 'cancelled']) {
    const { guard, session, followups, event } = fixture()
    guard.onEvent(session, event('user/message', {
      source: { kind: 'superagent-lite-worker-status', ...(status ? { status } : {}) },
    }))
    guard.onEvent(session, end(1))
    guard.onIdle(session.id)
    assert.equal(followups.length, 0, status)
  }
})

test('a failed worker notice needs a decision and reminds with the failure rule', () => {
  const { guard, session, followups, event } = fixture()
  guard.onEvent(session, event('user/message', { source: { kind: 'superagent-lite-worker-status', status: 'failed' } }))
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  assert.equal(followups.length, 1)
  const text = followups[0].content[0].text
  assert.match(text, /worker failure needs action/)
  assert.match(text, /Call worker_status to confirm the task state/)
  assert.match(text, /continue_worker on that task/)
  assert.match(text, /tell the user what failed/)
  assert.match(text, /Never reply with only an acknowledgment/)
  assert.ok(text.length <= 300)
})

test('a failed worker notice is satisfied by worker_status or continue_worker', () => {
  for (const name of ['worker_status', 'continue_worker']) {
    const { guard, session, followups, event } = fixture()
    guard.onEvent(session, event('user/message', { source: { kind: 'superagent-lite-worker-status', status: 'failed' } }))
    guard.onEvent(session, call(1, name))
    guard.onEvent(session, result(1, name))
    guard.onEvent(session, end(1))
    guard.onIdle(session.id)
    assert.equal(followups.length, 0, name)
  }
})

test('a completed turn without a decision is reopened once the agent is idle', () => {
  const { guard, session, followups } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, end(1))
  assert.equal(followups.length, 0, 'the reminder must not append inside the turn/end publication')
  guard.onIdle(session.id)
  assert.equal(followups.length, 1)
  assert.equal(followups[0].role, 'user')
  assert.match(followups[0].content[0].text, /dispatch_worker/)
  assert.match(followups[0].content[0].text, /continue_worker/)
  assert.match(followups[0].content[0].text, /stop_worker/)
  assert.match(followups[0].content[0].text, /task or branch status: worker_status or branch_status/)
  assert.match(followups[0].content[0].text, /dispatch_worker once per task/)
  assert.match(followups[0].content[0].text, /independent tasks in parallel/)
  assert.match(followups[0].content[0].text, /no task: answer and record mode=answer/)
  assert.ok(followups[0].content[0].text.length <= 300, 'the reminder stays short')
  assert.doesNotMatch(followups[0].content[0].text, /[\u4e00-\u9fff]/, 'the reminder matches the English prompts')
  assert.equal(followups[0].source.kind, 'superagent-lite-reminder')
})

test('the guard reminds at most twice for one input', () => {
  const { guard, session, followups, event } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  assert.equal(followups.length, 1)
  guard.onEvent(session, event('user/message', { id: followups[0].id, source: { kind: 'superagent-lite-reminder' } }))
  guard.onEvent(session, end(2))
  guard.onIdle(session.id)
  assert.equal(followups.length, 2)
  guard.onEvent(session, event('user/message', { id: followups[1].id, source: { kind: 'superagent-lite-reminder' } }))
  guard.onEvent(session, end(3))
  guard.onIdle(session.id)
  assert.equal(followups.length, 2)
})

test('a reminder echoes as its own source kind and does not count as a new input', () => {
  const { guard, session, followups, event } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  guard.onEvent(session, event('user/message', { source: { kind: 'superagent-lite-reminder' } }))
  guard.onEvent(session, end(2))
  guard.onIdle(session.id)
  assert.equal(followups.length, 2)
})

test('a user message without an id still arms exactly one requirement', () => {
  const { guard, session, followups, event } = fixture()
  guard.onEvent(session, event('user/message', { source: { kind: 'user' } }))
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  assert.equal(followups.length, 1)
})

test('a host already idle at turn/end still receives the reminder', async () => {
  const { guard, session, followups } = fixture()
  guard.onIdle(session.id)
  guard.onEvent(session, input)
  guard.onEvent(session, end(1))
  assert.equal(followups.length, 0)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(followups.length, 1)
})

test('an aborted input is not reminded, but the next input still needs a decision', () => {
  const { guard, session, followups } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, end(1, 'aborted'))
  guard.onIdle(session.id)
  assert.equal(followups.length, 0)
  guard.onEvent(session, input)
  guard.onEvent(session, end(2))
  guard.onIdle(session.id)
  assert.equal(followups.length, 1)
})

test('follow-ups may continue the worker turn after turn without a reminder', () => {
  const { guard, session, followups } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, call(1))
  guard.onEvent(session, result(1))
  guard.onEvent(session, end(1))
  guard.onEvent(session, input)
  guard.onEvent(session, call(2, 'continue_worker'))
  guard.onEvent(session, result(2, 'continue_worker'))
  guard.onEvent(session, end(2))
  guard.onEvent(session, input)
  guard.onEvent(session, call(3, 'continue_worker'))
  guard.onEvent(session, result(3, 'continue_worker', true))
  guard.onEvent(session, end(3))
  guard.onIdle(session.id)
  assert.equal(followups.length, 1)
})

test('idle and the deferred fallback deliver at most once', async () => {
  const { guard, session, followups } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(followups.length, 1)
})

test('a new input restarts the reminder budget', () => {
  const { guard, session, followups, event } = fixture()
  const reminder = { kind: 'superagent-lite-reminder' }
  guard.onEvent(session, input)
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  guard.onEvent(session, event('user/message', { source: reminder }))
  guard.onEvent(session, end(2))
  guard.onIdle(session.id)
  assert.equal(followups.length, 2)
  guard.onEvent(session, event('user/message', { source: reminder }))
  guard.onEvent(session, end(3))
  guard.onIdle(session.id)
  assert.equal(followups.length, 2)
  guard.onEvent(session, input)
  guard.onEvent(session, end(4))
  guard.onIdle(session.id)
  assert.equal(followups.length, 3)
})

test('each new user input needs its own decision', () => {
  const { guard, session, followups } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, call(1))
  guard.onEvent(session, result(1))
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  guard.onEvent(session, input)
  guard.onEvent(session, end(2))
  guard.onIdle(session.id)
  assert.equal(followups.length, 1)
})

test('two inputs in one turn need two decisions', () => {
  const { guard, session, followups } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, input)
  guard.onEvent(session, call(1))
  guard.onEvent(session, result(1))
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  assert.equal(followups.length, 1)
  const covered = fixture()
  covered.guard.onEvent(covered.session, input)
  covered.guard.onEvent(covered.session, input)
  covered.guard.onEvent(covered.session, call(1))
  covered.guard.onEvent(covered.session, result(1))
  covered.guard.onEvent(covered.session, call(1, 'continue_worker'))
  covered.guard.onEvent(covered.session, result(1, 'continue_worker'))
  covered.guard.onEvent(covered.session, end(1))
  covered.guard.onIdle(covered.session.id)
  assert.equal(covered.followups.length, 0)
})

test('a failed decision does not satisfy the requirement', () => {
  const { guard, session, followups } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, call(2))
  guard.onEvent(session, result(2, 'dispatch_worker', true))
  guard.onEvent(session, end(2))
  guard.onIdle(session.id)
  assert.equal(followups.length, 1)
})

test('a failed continue_worker does not satisfy a follow-up either', () => {
  const { guard, session, followups } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, call(3, 'continue_worker'))
  guard.onEvent(session, result(3, 'continue_worker', true))
  guard.onEvent(session, end(3))
  guard.onIdle(session.id)
  assert.equal(followups.length, 1)
})

test('a turn without user input, an aborted turn, and another preset are left alone', () => {
  const unarmed = fixture()
  unarmed.guard.onEvent(unarmed.session, end(1))
  unarmed.guard.onIdle(unarmed.session.id)
  assert.equal(unarmed.followups.length, 0)
  const aborted = fixture()
  aborted.guard.onEvent(aborted.session, input)
  aborted.guard.onEvent(aborted.session, end(1, 'aborted'))
  aborted.guard.onIdle(aborted.session.id)
  assert.equal(aborted.followups.length, 0)
  const other = fixture('standard')
  other.guard.onEvent(other.session, input)
  other.guard.onEvent(other.session, end(1))
  other.guard.onIdle(other.session.id)
  assert.equal(other.followups.length, 0)
})

test('disposal drops the pending requirement and calls', () => {
  const { guard, session, followups } = fixture()
  guard.onEvent(session, input)
  guard.onEvent(session, call(1))
  guard.dispose(session.id)
  guard.onEvent(session, result(1))
  guard.onEvent(session, end(1))
  guard.onIdle(session.id)
  assert.equal(followups.length, 0)
})

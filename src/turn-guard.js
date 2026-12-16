import { randomUUID } from 'node:crypto'
import { WORKER_STATUS_SOURCE } from './worker-status.js'

export const ROUTER_PRESET = 'superagent-lite'
const ACTION_TOOLS = new Set([
  'dispatch_worker', 'continue_worker', 'stop_worker', 'remove_worker_branches',
])
const STATUS_TOOLS = new Set(['worker_status', 'branch_status'])
const DECISION_TOOLS = new Set([...ACTION_TOOLS, ...STATUS_TOOLS])
const MAX_REMINDERS = 2
const REMINDER_SOURCE = 'superagent-lite-reminder'
const REMINDER = '[superagent-lite] Routing reminder, not new user input: no routing decision yet. dispatch_worker once per task (independent tasks in parallel), continue_worker for the same task, stop_worker to stop; task or branch status: worker_status or branch_status; no task: answer and record mode=answer.'
export const FAILURE_REMINDER = '[superagent-lite] Routing reminder, not new user input: a worker failure needs action. Call worker_status to confirm the task state, then continue_worker on that task when routing can recover it or tell the user what failed and what they must decide. Never reply with only an acknowledgment.'

const QUESTION_WORD = /^(?:what|how|which|where|when|who|is|are|do|does|did|any|show|list|tell|display|帮我|请|麻烦|查|看看|看一下|列出|显示|告诉)/i
const WORK_VERB = /\b(?:fix|add|change|update|remove|delete|merge|revert|open|create|implement|write|edit|push|commit|build|compile|run|investigate|diagnose|verify|refactor|test|review)\b|改|修|加|增加|删除|删|合并|回退|撤销|开|提|实现|写|编辑|推送|提交|编译|构建|运行|调查|核实|验证|审查|测试/i
const WORK_START = /^(?:please\s+|帮我|请|麻烦)?(?:fix|add|change|update|remove|delete|merge|revert|open|create|implement|write|edit|push|commit|build|compile|run|investigate|diagnose|verify|refactor|test|review|改|修|加|增加|删除|删|合并|回退|撤销|开|提|实现|写|编辑|推送|提交|编译|构建|运行|调查|核实|验证|审查|测试)/i
const CONJUNCTION = /\b(?:and|then|also)\b|并|然后|而且|同时|，|,/i
const WORK_QUESTION = /\b(?:should|can|could|shall|would)\s+(?:i|we)\b|(?:怎么|如何|要不要|需不需要).{0,6}(?:改|修|加|删|合并|回退|开|提)/i
const STATUS_INQUIRY = new RegExp([
  "\\b(?:what(?:'s| is| are)|how(?:'s| is| are))\\s+(?:the\\s+)?(?:current\\s+)?(?:workers?|tasks?)?\\s*(?:status|state|progress)(?=\\s*(?:\\?|？|$|of\\b|for\\b|now\\b))",
  "\\b(?:tell|show|give)\\s+me\\s+(?:the\\s+)?(?:current\\s+)?(?:workers?|tasks?)?\\s*(?:status|state|progress)(?=\\s*(?:\\?|？|$|of\\b|for\\b|now\\b))",
  "\\b(?:what(?:'s| is| are))\\s+(?:happening|going on)\\b",
  "\\b(?:how(?:'s| is| are))\\b[^?]*\\b(?:going|progress|doing)\\b",
  "\\b(?:which|what|any|list|show|are there|do we have|have any)\\b[^?]*\\b(?:branches?|worktrees?)\\b",
  "\\b(?:which|what|any|list|show|are there|do we have|have any)\\b[^?]*\\b(?:workers?|tasks?)\\b[^?]*\\b(?:running|queued|failed|cancelled|active|pending|done|finished|left|remain|exist|still|doing)\\b",
  "\\b(?:is|are|has|have|do|does|did)\\b[^?]*\\b(?:workers?|tasks?|branches?|worktrees?)\\b[^?]*\\b(?:running|queued|failed|cancelled|active|pending|done|finished|left|remain|exist|still)\\b",
  '(?:状态|进度|情况)(?:如何|怎么样|怎样|是什么|呢|吗)',
  '(?:任务|worker|分支|工作树)[^，。？?]{0,8}(?:状态|进度|情况)',
  '(?:哪些|有哪些|列出|显示|查看)[^，。？?]{0,12}(?:分支|工作树|worker|任务)',
].join('|'), 'i')

function messageText(data) {
  if (typeof data?.text === 'string') return data.text
  if (typeof data?.content === 'string') return data.content
  if (!Array.isArray(data?.content)) return ''
  return data.content
    .map(part => typeof part === 'string' ? part : part?.type === 'text' ? part.text ?? '' : '')
    .join('\n')
}

// Status tools may close a turn only when the input asks about status or
// branches; a request for work needs a real routing decision, not a query.
function isStatusQuery(data) {
  const text = messageText(data).trim()
  if (!text) return false
  if (WORK_START.test(text) || WORK_QUESTION.test(text)) return false
  const question = QUESTION_WORD.test(text) || /[?？]/.test(text) || /(?:如何|怎么样|怎样|哪些|吗|呢)/.test(text)
  if (!question || !STATUS_INQUIRY.test(text)) return false
  if (WORK_VERB.test(text) && CONJUNCTION.test(text)) return false
  return true
}

function emptyCounts() {
  return { work: 0, status: 0, failure: 0 }
}

function countsOf(map, sessionId) {
  let counts = map.get(sessionId)
  if (!counts) map.set(sessionId, counts = emptyCounts())
  return counts
}

export function createDispatchGuard(ctx) {
  const calls = new Map()
  const decisions = new Map()
  const pending = new Map()
  const owed = new Map()
  const missing = new Set()
  const reminders = new Map()
  const deferred = new Map()

  function dropCalls(sessionId, turn) {
    for (const [callId, call] of calls) {
      if (call.sessionId === sessionId && (turn === undefined || call.turn === turn)) calls.delete(callId)
    }
  }

  function forget(sessionId) {
    pending.delete(sessionId)
    owed.delete(sessionId)
    missing.delete(sessionId)
    decisions.delete(sessionId)
    reminders.delete(sessionId)
    for (const handle of deferred.get(sessionId) ?? []) clearImmediate(handle)
    deferred.delete(sessionId)
    dropCalls(sessionId)
  }

  function deliver(sessionId) {
    if (!missing.has(sessionId)) return
    const agent = ctx.agents.get(sessionId)
    if (!agent) return
    missing.delete(sessionId)
    const sent = (reminders.get(sessionId) ?? 0) + 1
    reminders.set(sessionId, sent)
    const text = (owed.get(sessionId)?.failure ?? 0) > 0 ? FAILURE_REMINDER : REMINDER
    try {
      agent.followup({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text }],
        source: { kind: REMINDER_SOURCE },
      })
    } catch (error) {
      reminders.delete(sessionId)
      ctx.logger?.warn(`superagent-lite dispatch reminder: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  function satisfy(required, action, status) {
    let remainingStatus = required.status
    let remainingWork = required.work
    let remainingFailure = required.failure
    const statusUsed = Math.min(remainingStatus, status)
    remainingStatus -= statusUsed
    status -= statusUsed
    const workUsed = Math.min(remainingWork, action)
    remainingWork -= workUsed
    action -= workUsed
    const failureByStatus = Math.min(remainingFailure, status)
    remainingFailure -= failureByStatus
    status -= failureByStatus
    const failureByAction = Math.min(remainingFailure, action)
    remainingFailure -= failureByAction
    return { work: remainingWork, status: remainingStatus, failure: remainingFailure }
  }

  return {
    onEvent(session, event) {
      if (event.type === 'user/message') {
        // DSH user-role message sources are merge-extensible and consumers fall
        // through unknown kinds, so this marker cannot be mistaken for input.
        const source = event.data.source
        if (source?.kind === REMINDER_SOURCE) {
          // A reminder reopens the unresolved requirements until its retry
          // budget runs out.
          if ((reminders.get(session.id) ?? 0) < MAX_REMINDERS) {
            const outstanding = owed.get(session.id)
            if (outstanding) {
              pending.set(session.id, { ...outstanding })
              owed.delete(session.id)
            } else {
              countsOf(pending, session.id).work += 1
            }
            missing.delete(session.id)
          } else {
            owed.delete(session.id)
            missing.delete(session.id)
          }
          return
        }
        // A failed worker notice is background, not input, but it still needs a
        // routing decision: confirm with worker_status, then recover or report.
        if (source?.kind === WORKER_STATUS_SOURCE && (source.status === 'failed' || source.requiresAction === true)) {
          countsOf(pending, session.id).failure += 1
          missing.delete(session.id)
          return
        }
        if (source?.kind === 'user') {
          const current = countsOf(pending, session.id)
          owed.delete(session.id)
          if (isStatusQuery(event.data)) current.status += 1
          else current.work += 1
          missing.delete(session.id)
          reminders.delete(session.id)
        }
        return
      }
      if (event.type === 'tool/call' && DECISION_TOOLS.has(event.data.name)) {
        calls.set(event.data.callId, {
          sessionId: session.id,
          turn: event.data.turn,
          category: ACTION_TOOLS.has(event.data.name) ? 'action' : 'status',
        })
        return
      }
      if (event.type === 'tool/result') {
        const call = calls.get(event.data.message.toolCallId)
        if (!call || call.sessionId !== session.id) return
        calls.delete(event.data.message.toolCallId)
        if (!event.data.message.isError) {
          let counts = decisions.get(session.id)
          if (!counts) decisions.set(session.id, counts = new Map())
          let turnCounts = counts.get(call.turn)
          if (!turnCounts) counts.set(call.turn, turnCounts = { action: 0, status: 0 })
          turnCounts[call.category] += 1
        }
        return
      }
      if (event.type !== 'turn/end') return
      const agent = ctx.agents.get(session.id)
      if (!agent || ctx.agentPresets.composedPreset(agent.ctx) !== ROUTER_PRESET) {
        forget(session.id)
        return
      }
      dropCalls(session.id, event.data.turn)
      if (event.data.reason.kind !== 'completed') {
        forget(session.id)
        return
      }
      const counts = decisions.get(session.id)
      const decided = counts?.get(event.data.turn) ?? { action: 0, status: 0 }
      counts?.delete(event.data.turn)
      const required = pending.get(session.id)
      pending.delete(session.id)
      if (!required) return
      const remaining = satisfy(required, decided.action, decided.status)
      if (remaining.work === 0 && remaining.status === 0 && remaining.failure === 0) {
        owed.delete(session.id)
        missing.delete(session.id)
        reminders.delete(session.id)
        return
      }
      owed.set(session.id, remaining)
      missing.add(session.id)
      // Cover a host that announces idle before turn/end, or does not announce
      // the transition for this turn: settle on the next macrotask if idle.
      const handle = setImmediate(() => {
        deferred.get(session.id)?.delete(handle)
        if (ctx.agents.get(session.id)?.status === 'idle') deliver(session.id)
      })
      let handles = deferred.get(session.id)
      if (!handles) deferred.set(session.id, handles = new Set())
      handles.add(handle)
    },
    // Delivering the reminder inside the turn/end publication would make the
    // inbox append reenter the open Session append, which the Session rejects
    // and the observer containment swallows. The dispatcher calls this after
    // the agent has settled to idle, where a follow-up can wake a fresh turn.
    onIdle(sessionId) {
      deliver(sessionId)
    },
    dispose(sessionId) {
      forget(sessionId)
    },
  }
}

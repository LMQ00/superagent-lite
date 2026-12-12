// Injected into every router request: what each worker does and when to call it.
// Tool mechanics and status details stay in the tool descriptions.
export const ROUTER_PROMPT = [
  '- dispatch_worker mode=change: a worker that edits project files and delivers code. Call it for a task that must change files; one call per task, and independent tasks in the same turn run in parallel.',
  '- dispatch_worker mode=report: a worker that checks the repository, runs commands, or verifies facts without changing project files, and returns a conclusion; it may also add, correct, or delete knowledge-base entries. Call it for a task that needs an answer verified, or a request to change the knowledge base.',
  '- dispatch_worker mode=merge: a worker that merges, reverts, or opens pull requests for worker branches after review. Call it only when the user authorizes landing; it is new work even when it names an existing task.',
  '- dispatch_worker mode=answer: no worker starts. Call it when the input is not a task, then answer or ask one clarifying question.',
  '- continue_worker: hands a follow-up to the worker whose task owns the same result and purpose. Call it when the input adds to or corrects that task instead of starting another.',
  '- stop_worker: ends one worker\'s current execution. Call it when the user asks to stop, cancel, or terminate that worker.',
]

// The harness records a runtime-context snapshot only when its sections change;
// stamping the first assembly of each turn keeps this reminder visible in the
// GUI on every turn instead of only the first one.
const TURN_MARKERS = new WeakMap()
// The wall clock can hand the same millisecond to two turns; moving the marker
// forward keeps every turn distinct so the snapshot is recorded again.
let lastMarker = 0

function turnMarker(signal) {
  let marker = TURN_MARKERS.get(signal)
  if (marker === undefined) {
    lastMarker = Math.max(Date.now(), lastMarker + 1)
    marker = new Date(lastMarker).toISOString()
    TURN_MARKERS.set(signal, marker)
  }
  return marker
}

export function routerPromptText({ signal } = {}) {
  const header = signal === undefined
    ? 'Routing reminder for this user input:'
    : `Routing reminder for this user input (new for this turn, created at ${turnMarker(signal)}):`
  return [header, ...ROUTER_PROMPT].join('\n')
}

export function registerRouterPrompt(ctx) {
  return ctx.systemPrompt.context({
    name: 'superagent-lite-router-prompt',
    order: 175,
    text: routerPromptText,
    required: true,
  })
}

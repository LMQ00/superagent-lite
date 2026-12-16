// Injected into every router request as a short fallback reminder. Tool
// selection lives in the router persona, mechanics and returns in the tool
// descriptions, and field constraints in the parameter descriptions.
export const ROUTER_PROMPT = [
  '- Fallback reminder: route every task in user input before answering; one dispatch_worker call per new task, independent tasks in parallel in the same turn, continue_worker for the same task, stop_worker to stop a worker, worker_status or branch_status for status or branch questions, remove_worker_branches only on an explicit deletion request, and dispatch_worker mode=answer when the input is not a task.',
  '- Worker reports and notices: deliver a worker report outcome to the user once; for a worker failure or unexpected-stop notice call worker_status to confirm the task state first, then continue_worker when routing can recover it or tell the user what happened; never reply with only an acknowledgment, and do not reopen a task the user stopped.',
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
    ? 'Routing reminder for this turn:'
    : `Routing reminder for this turn (new for this turn, created at ${turnMarker(signal)}):`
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

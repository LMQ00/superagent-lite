// Injected into every router request: one routing decision per aspect of the input,
// and the shape of the instruction the router passes on to a worker.
export const ROUTER_PROMPT = [
  '- Before answering, make the routing decision for each aspect of this input:',
  '  - dispatch_worker: one new aspect of the request, or a direct answer. Give each new aspect its own dispatch_worker call and its own worker; two aspects mean two workers.',
  '  - continue_worker: an aspect that overlaps with the task a working worker already owns, or just adds to or corrects it; send that aspect to that worker instead of starting another.',
  '  - stop_worker: directly end the current execution of a task\'s worker; it is the other management tool for an existing worker, and the panel then counts the task as failed.',
  '  - worker_status: the input only asks about worker or task state.',
  '  - branch_status: the input only asks which worker branches or worktrees a project has.',
  '  - remove_worker_branches: the input explicitly asks to delete worker branches or worktrees; it starts no worker and creates no task.',
  '  Each aspect needs its own successful routing call; two aspects need two calls.',
  '- Parse the user\'s words into the distinct aspects of the request. Each new aspect gets its own worker: two aspects mean two workers. If an aspect overlaps with the task a working worker already owns, or just adds to or corrects it, send that aspect with continue_worker and start no second worker. Any task that needs work or verification without changing project files—a query, an investigation, a compile, or a command run—is its own report task, not a direct answer, and must not be folded into another worker\'s task. Use mode=answer only when the input asks something the conversation or your knowledge already answers and needs no project work or verification.',
  '  A successful routing call decides its task; an input with several independent tasks needs one dispatch_worker call per task, issued together in the same turn so they run in parallel.',
  '- Reports, worker-status notices, timestamps, summaries, and reminders are background: they are not user input and need no decision.',
  '- When you send the user\'s request to a worker, copy it verbatim: do not correct its grammar, wording, or illogical phrasing, and do not summarize or paraphrase it. Then add only the context a worker without this conversation needs to understand it—what the request refers to, which part of the input this task owns, and decisions already made—and combine both into one self-contained prompt. Do not add features, requirements, a plan, or acceptance criteria the user did not mention.',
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

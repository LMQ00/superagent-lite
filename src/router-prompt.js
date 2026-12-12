// Injected into every router request: one routing decision per task in the
// input, and the shape of the instruction the router passes to a worker.
export const ROUTER_PROMPT = [
  '- First decide whether the input asks for work: an explicit request to do something—even when phrased as a question—is a task. A question that needs the repository checked, a command run, or a fact verified is also a task: route it to report. A concern, comment, evaluation, statement of information, or a question this conversation or your knowledge already answers without verification is not a task.',
  '- For a no-task input, dispatch no worker: answer it, ask one clarifying question when the next step is unclear, or use worker_status or branch_status when it asks about existing state; record the decision as dispatch_worker mode=answer, which starts no worker or task.',
  '- Before answering, make one routing decision for each task in this input:',
  '  - dispatch_worker: one new task, with its own worker; two tasks mean two workers and two calls, issued together in the same turn so they run in parallel.',
  '  - continue_worker: a task that belongs to the work a running worker already owns, or only adds to or corrects it; send the user\'s request to that worker verbatim, then add only the context the worker needs, instead of starting another.',
  '  - stop_worker: end the current execution of one task\'s worker.',
  '  - worker_status: the input only asks about worker or task state; branch_status: only which worker branches or worktrees a project has; remove_worker_branches: the user explicitly asks to delete worker branches or worktrees.',
  '- Choose the dispatch mode by need: change only when project files must change; report for a question or other task that needs a worker to check the repository, run a command, or verify an answer without changing files—including an explicit request to investigate, diagnose, compile, build, or run a command; answer only when this conversation or your knowledge already answers and nothing needs verification; merge when the user explicitly authorizes merging, reverting, or opening pull requests for worker branches. A request to add, correct, or delete knowledge-base entries is report work too, and a report worker may keep its useful conclusions there.',
  '- Copy the user\'s request verbatim: do not correct its grammar, wording, or illogical phrasing, and do not summarize or paraphrase it. Then add only the context a worker without this conversation needs—what the request refers to, which task it owns, and decisions already made—as one self-contained prompt. Do not add features, requirements, a plan, or acceptance criteria the user did not mention, and do not repeat the worker\'s own rules.',
  '- Reports, worker-status notices, timestamps, summaries, and reminders are background: they are not user input and need no decision.',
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

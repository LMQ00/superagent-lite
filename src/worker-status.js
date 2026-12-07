import { randomUUID } from 'node:crypto'
import { listCancelledTasks, listTasks } from './task-store.js'
import { parseStatusV2, parseWorktrees, tipMergedInto } from './merge.js'
import { runCommand } from './process.js'

const TASK_ID = /^[a-f0-9]{16}$/
const STATUS_SOURCE = 'superagent-lite-worker-status'
const PLUGIN_BRANCH = /^sl-/
const PLUGIN_WORKTREE = '.agents/worktrees/'
const RUNNING = new Set(['starting', 'running', 'resuming'])
const DELIVERED = new Set([
  'review-required', 'awaiting-merge', 'awaiting-ci', 'merge-queued', 'publishing', 'merging', 'merged', 'completed',
])
const GROUPS = ['queued', 'running', 'delivered', 'cancelled', 'failed']
const LABELS = {
  queued: 'Queued',
  running: 'Running',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  failed: 'Failed',
}

export function workerCategory(task) {
  if (task.status === 'queued') return 'queued'
  if (task.status === 'cancelled') return 'cancelled'
  if (RUNNING.has(task.status)) return 'running'
  if (DELIVERED.has(task.status)) return 'delivered'
  return 'failed'
}

function oneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function statusLine(task) {
  const fields = [`- ${task.id} [${task.status}] "${oneLine(task.title) || 'untitled'}"`]
  if (task.projectRoot) fields.push(`project ${task.projectRoot}`)
  if (task.mode) fields.push(`mode ${task.mode}`)
  if (task.workerSessionId) fields.push(`worker ${task.workerSessionId}`)
  const updated = task.updatedAt ?? task.cancelledAt ?? task.createdAt
  if (updated) fields.push(`updated ${updated}`)
  return fields.join('; ')
}

function branchLine(branch) {
  const fields = [`- ${branch.branch}`]
  if (branch.tip) fields.push(`tip ${branch.tip}`)
  fields.push(`worktree ${branch.worktree ?? 'none'}`)
  if (branch.merged === true) fields.push(`merged into ${branch.baseBranch}`)
  else if (branch.merged === false) fields.push(`not merged into ${branch.baseBranch}`)
  else if (branch.baseBranch) fields.push(`base branch ${branch.baseBranch} not found`)
  else fields.push('base branch unknown')
  if (branch.worktree) {
    fields.push(branch.clean === true ? 'worktree clean'
      : branch.clean === false ? 'worktree has uncommitted changes' : 'worktree state unknown')
  }
  return fields.join('; ')
}

// `projects` carries the read-only Git facts gathered by execute(); callers that
// have no Git context still get the task listing grouped by project.
export function workerStatusReport(tasks, cancelled = [], projects = []) {
  const all = [...tasks, ...cancelled]
  if (all.length === 0) return 'No tasks were dispatched by this Router Session.'
  const byProject = new Map()
  for (const task of all) {
    const root = typeof task.projectRoot === 'string' && task.projectRoot ? task.projectRoot : undefined
    if (!byProject.has(root)) byProject.set(root, [])
    byProject.get(root).push(task)
  }
  const facts = new Map(projects.map(project => [project.projectRoot, project]))
  const summary = GROUPS
    .map(category => `${all.filter(task => workerCategory(task) === category).length} ${category}`)
    .join(', ')
  const lines = [`Worker and task status for this Router Session: ${summary}.`]
  for (const [root, rows] of byProject) {
    const project = facts.get(root)
    const header = [`Project ${root ?? '(unassigned)'} (${rows.length} task${rows.length === 1 ? '' : 's'}`]
    if (project?.baseBranch) header[0] += `; base ${project.baseBranch}`
    header[0] += '):'
    lines.push('', header[0])
    const groups = new Map(GROUPS.map(category => [category, []]))
    for (const row of rows) groups.get(workerCategory(row)).push(row)
    for (const category of GROUPS) {
      const entries = groups.get(category)
      lines.push(`${LABELS[category]} (${entries.length}):`)
      if (entries.length === 0) lines.push('- none')
      else lines.push(...entries.map(statusLine))
    }
    if (project?.git === true) {
      lines.push('', `Worker branches and worktrees (${project.branches.length}):`)
      if (project.branches.length === 0) lines.push('- none')
      else lines.push(...project.branches.map(branchLine))
    }
  }
  return lines.join('\n')
}

async function gitOutput(ctx, args, cwd, signal) {
  try {
    return await runCommand(ctx, args, cwd, signal)
  } catch {
    signal?.throwIfAborted()
    return undefined
  }
}

async function projectFacts(ctx, projectRoot, records, signal) {
  if (!ctx) return undefined
  if (records.every(record => record.git === false)) return { projectRoot, git: false, branches: [] }
  const listing = await gitOutput(ctx, ['worktree', 'list', '--porcelain'], projectRoot, signal)
  if (listing === undefined) return { projectRoot, git: false, branches: [] }
  const refs = await gitOutput(ctx, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads/'], projectRoot, signal)
  const tips = new Map()
  for (const line of (refs ?? '').split('\n')) {
    const separator = line.indexOf(' ')
    if (separator > 0) tips.set(line.slice(0, separator), line.slice(separator + 1))
  }
  const root = projectRoot.replace(/[\\/]+$/, '')
  const prefix = `${root}/${PLUGIN_WORKTREE}`
  const worktrees = parseWorktrees(listing)
    .filter(entry => typeof entry.branch === 'string' && PLUGIN_BRANCH.test(entry.branch) && entry.path.startsWith(prefix))
  const names = new Set([...tips.keys()].filter(name => PLUGIN_BRANCH.test(name)))
  for (const worktree of worktrees) names.add(worktree.branch)
  const baseBranch = records.find(record => typeof record.baseBranch === 'string' && record.baseBranch)?.baseBranch
    ?? await gitOutput(ctx, ['symbolic-ref', '--quiet', '--short', 'HEAD'], projectRoot, signal)
  const baseTip = baseBranch ? tips.get(baseBranch) : undefined
  const branches = []
  for (const branch of [...names].sort((left, right) => left.localeCompare(right))) {
    const worktree = worktrees.find(entry => entry.branch === branch)
    let clean
    if (worktree) {
      const status = await gitOutput(
        ctx, ['status', '--porcelain=v2', '--branch', '--untracked-files=all'], worktree.path, signal,
      )
      const facts = status === undefined ? undefined : parseStatusV2(status)
      clean = facts === undefined ? undefined : !facts.dirty
    }
    const tip = tips.get(branch)
    const merged = tip && baseTip ? await tipMergedInto(ctx, projectRoot, tip, baseTip, signal) : undefined
    branches.push({ branch, tip, worktree: worktree?.path, baseBranch, merged, clean })
  }
  return { projectRoot, git: true, baseBranch, branches }
}

async function projectFactsFor(ctx, records, signal) {
  const roots = [...new Set(records
    .map(record => record.projectRoot)
    .filter(root => typeof root === 'string' && root))]
  const facts = []
  for (const root of roots) {
    const project = await projectFacts(ctx, root, records.filter(record => record.projectRoot === root), signal)
    if (project) facts.push(project)
  }
  return facts
}

export function createWorkerStatusTool(ctx) {
  return {
    name: 'worker_status',
    description: 'Report the current workers and tasks dispatched by this Router Session across the projects it manages. It groups queued, running, delivered, cancelled, and failed tasks by project, with each task\'s ID, title, project, mode, worker Session, and lifecycle status; for each Git project it also lists the existing worker branches and worktrees with the branch tip, the worktree path, whether the branch is merged into the base branch, and whether the worktree is clean; pass taskId to inspect one task. Use it for a status question instead of dispatching. A task stopped from the panel and a queued worker that starts also arrive as background worker-status notices.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        taskId: { type: 'string', description: 'Optional 16-character task ID to inspect one task dispatched by this Router Session.' },
      },
    },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute({ taskId } = {}, exec) {
      exec.signal?.throwIfAborted()
      const routerSessionId = exec.agent?.session?.id
      if (!routerSessionId) throw new Error('worker_status requires a Router Session')
      if (taskId !== undefined && !TASK_ID.test(taskId)) {
        throw new TypeError('taskId must be a 16-character lowercase hexadecimal task ID')
      }
      const [tasks, cancelled] = await Promise.all([listTasks(), listCancelledTasks()])
      const active = tasks.filter(task => task.parentSessionId === routerSessionId)
      const currentIds = new Set(active.map(task => task.id))
      const stopped = cancelled.filter(task =>
        task.parentSessionId === routerSessionId && !currentIds.has(task.id))
      if (taskId === undefined) {
        return workerStatusReport(active, stopped, await projectFactsFor(ctx, [...active, ...stopped], exec.signal))
      }
      const task = active.find(record => record.id === taskId) ?? stopped.find(record => record.id === taskId)
      if (!task) throw new Error('Task does not belong to this Router Session')
      return `${LABELS[workerCategory(task)]}:\n${statusLine(task)}`
    },
  }
}

// Status notices use their own user-role source so the dispatch guard does not
// mistake them for a new user input. Injecting keeps the notice for the next
// model step without opening a turn of its own.
export function notifyWorkerStatus(ctx, task, status) {
  const parent = ctx?.agents?.get?.(task?.parentSessionId)
  if (!parent || typeof parent.inject !== 'function') return false
  const title = oneLine(task.title) || 'untitled'
  const outcome = status === 'cancelled'
    ? `task ${task.id} ("${title}") was cancelled; its worker was stopped and its concurrency slot is free`
    : `queued task ${task.id} ("${title}") started and is no longer waiting for a slot`
  const text = [
    `[superagent-lite] Worker status notice: ${outcome}.`,
    'This is background status, not a new user request; call worker_status for the current task state.',
  ].join('\n')
  try {
    parent.inject({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: STATUS_SOURCE },
    })
    return true
  } catch (error) {
    ctx.logger?.warn(`superagent-lite worker status notice: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

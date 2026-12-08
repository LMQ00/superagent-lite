import { listCancelledTasks, listTasks } from './task-store.js'
import { parseStatusV2, parseWorktrees, tipMergedInto } from './merge.js'
import { runCommand } from './process.js'

const PLUGIN_BRANCH = /^sl-/
const PLUGIN_WORKTREE = '.agents/worktrees/'

function branchLine(branch) {
  const fields = [`- ${branch.branch}; task ${branch.taskId ?? 'none'}`]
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

// `projects` carries the read-only Git facts gathered by execute().
export function branchStatusReport(projects = []) {
  const listed = projects.filter(project => project.git === true)
  if (listed.length === 0) return 'No worker branches were found for this Router Session.'
  const lines = ['Worker branches and worktrees for this Router Session:']
  for (const project of listed) {
    lines.push('', `Project ${project.projectRoot} (base ${project.baseBranch ?? 'unknown'}):`)
    if (project.branches.length === 0) lines.push('- none')
    else lines.push(...project.branches.map(branchLine))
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

async function projectBranches(ctx, projectRoot, records, signal) {
  if (records.every(record => record.git === false)) return { projectRoot, git: false }
  const listing = await gitOutput(ctx, ['worktree', 'list', '--porcelain'], projectRoot, signal)
  if (listing === undefined) return { projectRoot, git: false }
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
    const task = records.find(record => record.worktree?.branch === branch)
    branches.push({ branch, taskId: task?.id, tip, worktree: worktree?.path, baseBranch, merged, clean })
  }
  return { projectRoot, git: true, baseBranch, branches }
}

async function projectBranchesFor(ctx, records, signal) {
  const roots = [...new Set(records
    .map(record => record.projectRoot)
    .filter(root => typeof root === 'string' && root))]
  const projects = []
  for (const root of roots) {
    projects.push(await projectBranches(ctx, root, records.filter(record => record.projectRoot === root), signal))
  }
  return projects
}

export function createBranchStatusTool(ctx) {
  return {
    name: 'branch_status',
    description: 'Report the worker branches and worktrees of the projects this Router Session dispatched tasks to, read-only. For each Git project it lists every worker branch with the matching task ID, the branch tip, the worktree path or none, whether the branch is merged into the base branch, and whether the worktree is clean; a branch without a task record shows task none.\n\nUse it for a branch or worktree question instead of dispatching, and call worker_status instead when the input asks about worker or task state.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute(_args, exec) {
      exec.signal?.throwIfAborted()
      const routerSessionId = exec.agent?.session?.id
      if (!routerSessionId) throw new Error('branch_status requires a Router Session')
      const [tasks, cancelled] = await Promise.all([listTasks(), listCancelledTasks()])
      const active = tasks.filter(task => task.parentSessionId === routerSessionId)
      const currentIds = new Set(active.map(task => task.id))
      const stopped = cancelled.filter(task =>
        task.parentSessionId === routerSessionId && !currentIds.has(task.id))
      return branchStatusReport(await projectBranchesFor(ctx, [...active, ...stopped], exec.signal))
    },
  }
}
